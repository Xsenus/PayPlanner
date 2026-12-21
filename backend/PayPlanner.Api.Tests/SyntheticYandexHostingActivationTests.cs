using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using PayPlanner.Api.Services.LegalIntegrations;
using PayPlanner.Api.Services.LegalIntegrations.Models;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed class SyntheticYandexHostingActivationTests
{
    [Fact]
    public async Task CourtFixtureOverridesLaterPrimaryHandlerAndRejectsOtherClientsWithoutNetwork()
    {
        var root = Path.Combine(Path.GetTempPath(), SyntheticWritableBackendProcess.RootPrefix + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(root);
        var file = Path.Combine(root, SyntheticYandexHostingStartup.CourtFile);
        var url = SyntheticYandexHostingStartup.CourtUrl;
        var fallbackCalls = 0;
        try
        {
            var settings = new Dictionary<string, string>
            {
                [SyntheticYandexHostingStartup.EnabledKey] = "true",
                [SyntheticYandexHostingStartup.CourtKey] = "true",
                ["ConnectionStrings:Default"] = new Microsoft.Data.Sqlite.SqliteConnectionStringBuilder
                { DataSource = Path.Combine(root, "synthetic.db") }.ToString(),
                [SyntheticYandexHostingStartup.EndpointKey] = "http://127.0.0.1:12345/",
                [SyntheticYandexHostingStartup.WorkerKey] = new string('a', 64),
            };
            await File.WriteAllTextAsync(file, System.Text.Json.JsonSerializer.Serialize(
                new SudrfCourtCaseData { SourceUrl = url, CourtName = "Синтетический суд" }));
            using var host = await Host(settings, root).ConfigureServices((_, services) =>
            {
                // Exercise the same ordering as Program without ever installing a network fallback.
                services.AddHttpClient<ISudrfCourtSyncService, SudrfCourtSyncService>()
                    .ConfigurePrimaryHttpMessageHandler(() => new Tripwire(() => fallbackCalls++));
                services.AddHttpClient("unexpected-court-client")
                    .ConfigurePrimaryHttpMessageHandler(() => new Tripwire(() => fallbackCalls++));
            }).StartAsync();
            var provider = new SudrfCourtSyncProvider(host.Services.GetRequiredService<ISudrfCourtSyncService>());
            var result = Assert.Single(await provider.SearchCasesAsync(new(url, Instance: "appeal"), default));
            Assert.Equal("Синтетический суд", result.CourtName);
            Assert.Equal("owned-court-transport", await File.ReadAllTextAsync(file + ".read"));
            var mismatch = await Assert.ThrowsAsync<SudrfCourtSyncException>(() => provider.SearchCasesAsync(
                new(url, JudicialUid: "54RS0001-01-2026-000001-01", Instance: "appeal"), default));
            Assert.Contains("не подтверждает указанный УИД", mismatch.Message);

            using var other = host.Services.GetRequiredService<IHttpClientFactory>().CreateClient("unexpected-court-client");
            await Assert.ThrowsAsync<InvalidOperationException>(() => other.GetAsync(url));
            using var request = new HttpRequestMessage(HttpMethod.Get, url);
            Assert.Throws<InvalidOperationException>(() => other.Send(request));
            Assert.Equal(0, fallbackCalls);
        }
        finally
        {
            File.Delete(file + ".read");
            File.Delete(file);
            Directory.Delete(root);
        }
    }

    private sealed class Tripwire(Action called) : HttpMessageHandler
    {
        protected override HttpResponseMessage Send(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            called();
            throw new InvalidOperationException("Unexpected fallback transport.");
        }

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
            => Task.FromResult(Send(request, cancellationToken));
    }

    [Theory]
    [InlineData(null)]
    [InlineData("false")]
    public async Task OrdinaryTestHostStartsWithoutSyntheticDatabaseOrProviders(string? activation)
    {
        var settings = new Dictionary<string, string>();
        if (activation is not null) settings[SyntheticYandexHostingStartup.EnabledKey] = activation;
        using var host = await Host(settings).StartAsync();
        Assert.Equal("ordinary-host", await host.GetTestClient().GetStringAsync("/"));
        Assert.Null(host.Services.GetService(typeof(PayPlanner.Api.Services.IYandexDiskService)));
    }

    [Theory]
    [InlineData("TRUE")]
    [InlineData("invalid")]
    public async Task InvalidActivationDoesNotSilentlyStartAnOrdinaryHost(string activation)
    {
        var error = await Assert.ThrowsAnyAsync<Exception>(() => Host(new()
        { [SyntheticYandexHostingStartup.EnabledKey] = activation }).StartAsync());
        Assert.Contains("Synthetic Yandex activation must be true or false.", error.ToString());
    }

    [Theory]
    [InlineData(null, SyntheticYandexHostingStartup.EndpointKey)]
    [InlineData(null, SyntheticYandexHostingStartup.WorkerKey)]
    [InlineData(null, SyntheticYandexHostingStartup.CourtKey)]
    [InlineData(null, SyntheticYandexHostingStartup.LocalFaultKey)]
    [InlineData("false", SyntheticYandexHostingStartup.EndpointKey)]
    [InlineData("false", SyntheticYandexHostingStartup.WorkerKey)]
    [InlineData("false", SyntheticYandexHostingStartup.CourtKey)]
    [InlineData("false", SyntheticYandexHostingStartup.LocalFaultKey)]
    public async Task SyntheticSettingsWithoutActivationFailBeforeRegisteringTransports(string? activation, string key)
    {
        var settings = new Dictionary<string, string> { [key] = "invalid-owned-setting" };
        if (activation is not null) settings[SyntheticYandexHostingStartup.EnabledKey] = activation;
        var error = await Assert.ThrowsAnyAsync<Exception>(() => Host(settings).StartAsync());
        Assert.Contains("Synthetic Yandex configuration requires explicit activation.", error.ToString());
    }

    [Fact]
    public async Task ExplicitActivationStillRejectsMissingDatabase()
    {
        var error = await Assert.ThrowsAnyAsync<Exception>(() => Host(new()
        { [SyntheticYandexHostingStartup.EnabledKey] = "true" }).StartAsync());
        Assert.Contains("Missing synthetic database configuration.", error.ToString());
    }

    [Theory]
    [InlineData("root")]
    [InlineData("email")]
    [InlineData("background")]
    [InlineData("endpoint")]
    public async Task ExplicitActivationRetainsOwnedRootMailAndLoopbackGuards(string boundary)
    {
        var root = Path.Combine(Path.GetTempPath(), (boundary == "root" ? "pp_unowned_" : "pp_task_upload_browser_") + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(root);
        try
        {
            var settings = new Dictionary<string, string>
            {
                [SyntheticYandexHostingStartup.EnabledKey] = "true",
                ["ConnectionStrings:Default"] = new Microsoft.Data.Sqlite.SqliteConnectionStringBuilder
                { DataSource = Path.Combine(root, "synthetic.db") }.ToString(),
                [SyntheticYandexHostingStartup.EndpointKey] = "http://127.0.0.1:12345/",
                [SyntheticYandexHostingStartup.WorkerKey] = new string('a', 64)
            };
            if (boundary == "email") settings["Email:Enabled"] = "true";
            if (boundary == "background") settings["BackgroundServices:Enabled"] = "true";
            if (boundary == "endpoint") settings[SyntheticYandexHostingStartup.EndpointKey] = "https://127.0.0.1:12345/";
            var error = await Assert.ThrowsAnyAsync<Exception>(() => Host(settings, root).StartAsync());
            Assert.Contains("Synthetic Yandex startup requires an owned isolated database and endpoint.", error.ToString());
            Assert.Empty(Directory.EnumerateFileSystemEntries(root));
        }
        finally { Directory.Delete(root); }
    }

    private static IHostBuilder Host(Dictionary<string, string> settings, string? root = null)
        => new HostBuilder().ConfigureWebHost(webHost =>
        {
            if (root is not null) webHost.UseContentRoot(root);
            webHost.UseTestServer();
            webHost.UseSetting(WebHostDefaults.ApplicationKey, typeof(SyntheticYandexHostingStartup).Assembly.GetName().Name!);
            webHost.UseSetting("Email:Enabled", "false");
            webHost.UseSetting("BackgroundServices:Enabled", "false");
            foreach (var setting in settings) webHost.UseSetting(setting.Key, setting.Value);
            webHost.Configure(app => app.Run(context => context.Response.WriteAsync("ordinary-host")));
        });
}
