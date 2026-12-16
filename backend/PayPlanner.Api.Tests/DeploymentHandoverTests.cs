using System.Diagnostics;
using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Hosting.Server.Features;
using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using PayPlanner.Deployment;
using Xunit;

namespace PayPlanner.Api.Tests;

internal sealed partial class SyntheticWritableBackendProcess
{
    // Only the owned synthetic fixture may share its DB, signing keys and storage.
    // Neither slot can inherit production settings or enable workers or email.
    internal async Task<Standby> StartStandbyAsync()
    {
        var source = _process.StartInfo;
        var settings = new ConfigurationBuilder().AddConfiguration(Configuration)
            .AddInMemoryCollection(new Dictionary<string, string?>
            {
                [WebHostDefaults.ServerUrlsKey] = source.Environment["ASPNETCORE_URLS"]
            }).Build();
        Assert.True(RestoredConnectionDiagnosticsHostingStartup.ValidateSynthetic(settings, Root));
        Assert.Equal("false", source.Environment["BackgroundServices__Enabled"]);
        Assert.Equal("false", source.Environment["Email__Enabled"]);
        var marker = Path.Combine(Root, "candidate.pending");
        var ticket = RandomNumberGenerator.GetBytes(32);
        await using (var f = File.Open(marker, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            await f.WriteAsync(ticket);
        var start = new ProcessStartInfo(source.FileName)
        {
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            WorkingDirectory = Root
        };
        start.Environment.Clear();
        foreach (var (name, value) in source.Environment) start.Environment[name] = value;
        foreach (var argument in source.ArgumentList) start.ArgumentList.Add(argument);
        // Launch a separate installation of the qualified build, using its own
        // entry point and dependency directory. Never copy settings or secrets.
        var target = Directory.CreateDirectory(Path.Combine(Root, "candidate")).FullName;
        var runtime = Path.GetDirectoryName(start.ArgumentList[^1])!;
        foreach (var path in Directory.EnumerateFiles(runtime))
        {
            if (!(path.EndsWith(".dll", StringComparison.OrdinalIgnoreCase)
                || path.EndsWith(".runtimeconfig.json", StringComparison.Ordinal)
                || path.EndsWith(".deps.json", StringComparison.Ordinal)
                || path.EndsWith(".so", StringComparison.Ordinal))) continue;
            File.Copy(path, Path.Combine(target, Path.GetFileName(path)));
        }
        foreach (var folder in new[] { "runtimes", "AppReleases" })
        {
            var directory = Path.Combine(runtime, folder);
            if (!Directory.Exists(directory)) continue;
            foreach (var path in Directory.EnumerateFiles(directory, "*", SearchOption.AllDirectories))
            {
                var destination = Path.Combine(target, Path.GetRelativePath(runtime, path));
                Directory.CreateDirectory(Path.GetDirectoryName(destination)!);
                File.Copy(path, destination);
            }
        }
        for (var i = 0; i < start.ArgumentList.Count; i++)
            if (Path.IsPathFullyQualified(start.ArgumentList[i]))
                start.ArgumentList[i] = Path.Combine(target, Path.GetFileName(start.ArgumentList[i]));
        start.Environment["Deployment__ValidationMarkerPath"] = marker;
        var standby = new Standby(new Process { StartInfo = start }, marker, ticket);
        try
        {
            await standby.StartAsync();
            Assert.NotEqual(Client.BaseAddress, standby.Endpoint);
            return standby;
        }
        catch
        {
            await standby.DisposeAsync();
            throw;
        }
    }

    internal sealed class Standby(Process process, string marker, byte[] ticket) : IAsyncDisposable
    {
        private readonly TaskCompletionSource<Uri> _bound = new(TaskCreationOptions.RunContinuationsAsynchronously);
        private bool _started;
        public Uri Endpoint { get; private set; } = null!;

        public async Task StartAsync()
        {
            process.OutputDataReceived += (_, args) =>
            {
                var match = Regex.Match(args.Data ?? "", @"Now listening on: (http://127\.0\.0\.1:\d+)");
                if (match.Success) _bound.TrySetResult(new Uri(match.Groups[1].Value));
            };
            process.ErrorDataReceived += (_, _) => { };
            _started = process.Start();
            Assert.True(_started);
            process.BeginOutputReadLine();
            process.BeginErrorReadLine();
            using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(90));
            var done = await Task.WhenAny(_bound.Task, process.WaitForExitAsync(timeout.Token)).WaitAsync(timeout.Token);
            Assert.True(done == _bound.Task, "Candidate exited before binding its private socket.");
            Endpoint = await _bound.Task;
        }

        public void Open()
        {
            Assert.False(process.HasExited);
            Assert.Equal(ticket, File.ReadAllBytes(marker));
            File.Delete(marker);
        }

        public async ValueTask DisposeAsync()
        {
            if (_started && !process.HasExited)
            {
                process.Kill(entireProcessTree: true);
                using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(15));
                await process.WaitForExitAsync(timeout.Token);
            }
            process.Dispose();
        }
    }
}

public sealed class DeploymentHandoverTests : IClassFixture<PostgreSqlMigratedTemplate>
{
    private const string Boards = "/api/sticky-notes/boards";
    private readonly PostgreSqlMigratedTemplate _schema;

    public DeploymentHandoverTests(PostgreSqlMigratedTemplate schema) => _schema = schema;

    private static HttpClient LocalClient() => new(new SocketsHttpHandler
    {
        UseCookies = false,
        UseProxy = false,
        AllowAutoRedirect = false
    })
    { Timeout = TimeSpan.FromSeconds(30) };

    private static async Task Ready(HttpClient client, Uri origin, bool pending, CancellationToken ct)
    {
        using var response = await client.GetAsync(new Uri(origin, "/api/health"), ct);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal(pending, response.Headers.Contains(DeploymentStartupValidationGuard.ResponseHeader));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ExistingSessionCanReadAndWriteAcrossHandoverAndRollback(bool postgres)
    {
        await using var blue = await SyntheticWritableBackendProcess.StartAsync(postgresTemplate: postgres ? _schema : null);
        using var login = await blue.Client.PostAsJsonAsync("/api/auth/login", new { email = blue.Email, password = blue.Password });
        login.EnsureSuccessStatusCode();
        var auth = await login.Content.ReadFromJsonAsync<LoginResponse>();
        Assert.NotNull(auth);
        using var upstream = LocalClient();
        using var browser = LocalClient();
        browser.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", auth.Token);
        var router = new TrafficSwitch(blue.Client.BaseAddress!, 16);
        var initial = router.Current;
        var entered = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var release = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        using var lifetime = new CancellationTokenSource(TimeSpan.FromMinutes(4));
        var ct = lifetime.Token;

        // One stable loopback address. No arbitrary upstream paths, credentials or retries.
        using var gateway = new WebHostBuilder().UseKestrel(o => o.Listen(IPAddress.Loopback, 0)).Configure(app =>
            app.Run(ctx => router.DispatchAsync(async (slot, token) =>
            {
                Assert.Equal(Boards, ctx.Request.Path.Value);
                using var request = new HttpRequestMessage(new HttpMethod(ctx.Request.Method), new Uri(slot.Endpoint, Boards));
                request.Headers.Authorization = AuthenticationHeaderValue.Parse(ctx.Request.Headers.Authorization.ToString());
                if (ctx.Request.Method == "POST")
                {
                    request.Content = new StreamContent(ctx.Request.Body);
                    request.Content.Headers.ContentType = new MediaTypeHeaderValue("application/json");
                }
                if (ctx.Request.Headers.ContainsKey("X-Hold-Request"))
                {
                    entered.TrySetResult();
                    await release.Task.WaitAsync(token);
                }
                using var response = await upstream.SendAsync(request, token);
                ctx.Response.StatusCode = (int)response.StatusCode;
                ctx.Response.Headers["X-Slot"] = slot.Generation.ToString(System.Globalization.CultureInfo.InvariantCulture);
                await response.Content.CopyToAsync(ctx.Response.Body, token);
            }, ctx.RequestAborted))).Build();
        await gateway.StartAsync(ct);
        var addresses = gateway.Services.GetRequiredService<IServer>().Features.Get<IServerAddressesFeature>();
        browser.BaseAddress = new Uri(Assert.Single(addresses!.Addresses));

        async Task Write(int id, long generation, bool hold = false)
        {
            using var request = new HttpRequestMessage(HttpMethod.Post, Boards)
            {
                Content = JsonContent.Create(new { title = $"handover-{id}" })
            };
            if (hold) request.Headers.Add("X-Hold-Request", "true");
            using var result = await browser.SendAsync(request, ct);
            Assert.Equal(HttpStatusCode.Created, result.StatusCode);
            Assert.Equal(generation.ToString(), Assert.Single(result.Headers.GetValues("X-Slot")));
        }

        async Task Probe(Uri uri, CancellationToken token)
        {
            await Ready(upstream, uri, false, token);
            using var request = new HttpRequestMessage(HttpMethod.Get, new Uri(uri, Boards));
            request.Headers.Authorization = browser.DefaultRequestHeaders.Authorization;
            using var response = await upstream.SendAsync(request, token);
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        }

        try
        {
            using var initialRead = await browser.GetAsync(Boards, ct);
            Assert.Equal(HttpStatusCode.OK, initialRead.StatusCode);
            await Write(0, 0);
            var starting = blue.StartStandbyAsync();
            var probes = 0;
            try
            {
                do
                {
                    using var response = await browser.GetAsync(Boards, ct);
                    Assert.Equal(HttpStatusCode.OK, response.StatusCode);
                    probes++;
                    await Task.WhenAny(starting, Task.Delay(750, ct));
                } while (!starting.IsCompleted);
            }
            catch
            {
                await (await starting).DisposeAsync();
                throw;
            }
            await using var green = await starting;
            Assert.True(probes > 0);
            await Ready(upstream, green.Endpoint, true, ct);
            using var denied = await upstream.PostAsJsonAsync(new Uri(green.Endpoint, Boards), new { title = "handover-denied" }, ct);
            Assert.Equal(HttpStatusCode.ServiceUnavailable, denied.StatusCode);
            await Write(1, 0);
            green.Open();
            var hold = Write(2, 0, true);
            await entered.Task.WaitAsync(ct);
            var move = router.SwitchAsync(initial, green.Endpoint, Probe, ct);
            while (!router.IsDraining && !move.IsCompleted) await Task.Delay(5, ct);
            Assert.False(move.IsCompleted);
            var queued = Write(3, 1);
            while (router.Waiting == 0 && !queued.IsCompleted) await Task.Delay(5, ct);
            Assert.False(queued.IsCompleted);
            release.TrySetResult();
            var next = await move;
            await Task.WhenAll(hold, queued);
            await Write(4, 1);
            using var read = await browser.GetAsync(Boards, ct);
            Assert.Contains("handover-0", await read.Content.ReadAsStringAsync(ct));
            await router.SwitchAsync(next, initial.Endpoint, Probe, ct);
            await Write(5, 2);
            using var rolledBack = await browser.GetAsync(Boards, ct);
            Assert.Contains("handover-4", await rolledBack.Content.ReadAsStringAsync(ct));
            await using var db = blue.OpenDatabase();
            Assert.Equal(Enumerable.Range(0, 6).Select(i => $"handover-{i}"),
                await db.StickyNoteBoards.Where(x => x.Title.StartsWith("handover-")).Select(x => x.Title).OrderBy(x => x).ToArrayAsync(ct));
            Assert.Equal("false", await db.SystemSettings.Where(x => x.Key == "notifications.email.enabled").Select(x => x.Value).SingleAsync(ct));
            Assert.False(await db.SystemSettings.AnyAsync(x => x.Key.Contains("smtp"), ct));
            blue.AssertNoServerErrors();
        }
        finally
        {
            release.TrySetResult();
            await gateway.StopAsync(CancellationToken.None);
        }
    }
}
