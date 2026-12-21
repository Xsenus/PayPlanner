using System.Data.Common;
using System.Net;
using System.Text.Json;
using System.Text;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Http;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Storage;
using PayPlanner.Api.Services.LegalIntegrations;
using PayPlanner.Api.Services.LegalIntegrations.Models;

[assembly: HostingStartup(typeof(PayPlanner.Api.Tests.SyntheticYandexHostingStartup))]

namespace PayPlanner.Api.Tests;

// Providers and the worker are activated only by the owned child test process.
// No endpoint override or worker route is published with the application.
public sealed class SyntheticYandexHostingStartup : IHostingStartup
{
    internal const string EnabledKey = "PAYPLANNER_SYNTHETIC_YANDEX_ENABLED";
    internal const string EndpointKey = "PAYPLANNER_SYNTHETIC_YANDEX_ENDPOINT";
    internal const string WorkerKey = "PAYPLANNER_SYNTHETIC_WORKER_SECRET";
    internal const string WorkerPath = "/__owned-yandex/process-storage";
    internal const string WorkerHeader = "X-Owned-Worker";
    internal const string CourtKey = "PAYPLANNER_SYNTHETIC_COURT_ENABLED";
    internal const string CourtUrl = "https://owned--test.sudrf.ru/modules.php?name=sud_delo&name_op=case&delo_id=42";
    internal const string CourtFile = "owned-court-source.json";
    internal const string LocalFaultKey = "PAYPLANNER_SYNTHETIC_LOCAL_ACK_FAULT";
    internal const string LocalFaultFile = "owned-local-drop-next-put";
    internal const string LocalPutFile = "owned-local-put-count";
    internal const string LocalPutPausedFile = "owned-local-put-paused";

    internal const string PublicationCommitFaultFile = "owned-publication-commit-fault";
    internal const string PublicationCommitPausedFile = "owned-publication-commit-paused";

    public void Configure(IWebHostBuilder builder)
    {
        builder.ConfigureServices((context, services) =>
        {
            var configuration = context.Configuration;
            var enabled = configuration[EnabledKey];
            if (enabled is null or "false")
            {
                if (new[] { EndpointKey, WorkerKey, CourtKey, LocalFaultKey }.Any(key => configuration[key] is not null))
                    throw new InvalidOperationException("Synthetic Yandex configuration requires explicit activation.");
                return;
            }
            if (enabled != "true")
                throw new InvalidOperationException("Synthetic Yandex activation must be true or false.");
            var root = Path.GetFullPath(context.HostingEnvironment.ContentRootPath);
            var name = Path.GetFileName(root);
            const string prefix = SyntheticWritableBackendProcess.RootPrefix;
            var connection = configuration["ConnectionStrings:Default"]
                ?? throw new InvalidOperationException("Missing synthetic database configuration.");
            if (!name.StartsWith(prefix, StringComparison.Ordinal)
                || !Guid.TryParseExact(name[prefix.Length..], "N", out _)
                || !string.Equals(Path.GetDirectoryName(root), Path.GetFullPath(Path.GetTempPath()).TrimEnd(Path.DirectorySeparatorChar), StringComparison.OrdinalIgnoreCase)
                || !HasOwnedDatabase(configuration, root, connection)
                || configuration["Email:Enabled"] != "false" || configuration["BackgroundServices:Enabled"] != "false"
                || !Uri.TryCreate(configuration[EndpointKey], UriKind.Absolute, out var endpoint)
                || endpoint.Scheme != "http" || endpoint.Host != "127.0.0.1" || endpoint.Port <= 0
                || endpoint.AbsolutePath != "/" || endpoint.Query.Length != 0 || endpoint.UserInfo.Length != 0
                || configuration[WorkerKey] is not { Length: 64 } secret)
                throw new InvalidOperationException("Synthetic Yandex startup requires an owned isolated database and endpoint.");

            services.AddHttpClient<IYandexDiskService, YandexDiskService>()
                .ConfigurePrimaryHttpMessageHandler(() => new OwnedYandexTransport(endpoint));
            services.AddSingleton<IStartupFilter>(new OwnedWorkerFilter(secret));
            var publicationCommit = new OwnedPublicationCommitPause(root);
            if (configuration["Database:Provider"] == "postgresql")
                services.ConfigureDbContext<PostgreSqlPaymentContext>(options => options.AddInterceptors(publicationCommit));
            else
                services.ConfigureDbContext<PaymentContext>(options => options.AddInterceptors(publicationCommit));
            if (configuration[LocalFaultKey] == "true")
                // Hosting startup runs before Program registers its registry.
                // Resolve the final provider descriptors lazily; an explicit
                // enumerable survives those later ordinary registrations.
                services.AddScoped<IEnumerable<IStorageProvider>>(provider => services
                    .Where(descriptor => descriptor.ServiceType == typeof(IStorageProvider))
                    .Select(descriptor =>
                    {
                        var storage = (IStorageProvider)(descriptor.ImplementationInstance
                            ?? descriptor.ImplementationFactory?.Invoke(provider)
                            ?? ActivatorUtilities.CreateInstance(provider, descriptor.ImplementationType!));
                        return storage is LocalStorageProvider local
                            ? (IStorageProvider)new OwnedLocalResponseLoss(local, root) : storage;
                    }).ToArray());
            if (configuration[CourtKey] == "true")
            {
                var court = services.AddHttpClient<ISudrfCourtSyncService, SudrfCourtSyncService>();
                services.AddSingleton<IHttpMessageHandlerBuilderFilter>(
                    new OwnedCourtFilter(court.Name, Path.Combine(root, CourtFile)));
            }
        });
    }

    private static bool HasOwnedDatabase(IConfiguration configuration, string root, string connection)
    {
        if (configuration["Database:Provider"] == "postgresql")
            return RestoredConnectionDiagnosticsHostingStartup.ValidateSynthetic(configuration, root);
        var database = new SqliteConnectionStringBuilder(connection).DataSource;
        return string.Equals(Path.GetFullPath(database), Path.Combine(root, "synthetic.db"), StringComparison.OrdinalIgnoreCase);
    }

    // Only registered after the existing owned-root, loopback and mail-off guard.
    private sealed class OwnedLocalResponseLoss(LocalStorageProvider inner, string root)
        : IStorageProvider, IStorageCapacityProvider, IStorageRepairDestinationProvider
    {
        public string Key => inner.Key;
        public StorageProviderCapabilities Capabilities => inner.Capabilities;
        public async Task<StorageWriteResult> PutAsync(StorageWriteRequest request, CancellationToken ct)
        {
            var result = await inner.PutAsync(request, ct);
            if (result.Status != StorageOperationStatus.Succeeded) return result;
            await File.AppendAllTextAsync(Path.Combine(root, LocalPutFile), "put\n", ct);
            var fault = Path.Combine(root, LocalFaultFile);
            if (!File.Exists(fault)) return result;
            if (await File.ReadAllTextAsync(fault, ct) == "pause-before-ack")
            {
                File.Move(fault, Path.Combine(root, LocalPutPausedFile));
                await Task.Delay(Timeout.InfiniteTimeSpan, ct);
            }
            File.Delete(fault);
            return result with { Status = StorageOperationStatus.Unknown, Error = "Owned local response lost after successful file persistence." };
        }
        public Task<StorageObjectMetadata> HeadAsync(string locator, CancellationToken ct) => inner.HeadAsync(locator, ct);
        public Task<StorageReadResult> OpenReadAsync(string locator, CancellationToken ct) => inner.OpenReadAsync(locator, ct);
        public Task<StorageDeleteResult> DeleteAsync(string locator, CancellationToken ct) => inner.DeleteAsync(locator, ct);
        public Task<StorageCapacityResource> ObserveCapacityAsync(string key, string? connection, long minimum, CancellationToken ct)
            => inner.ObserveCapacityAsync(key, connection, minimum, ct);
        public string CreateRepairLocator(string original, Guid generation, string key) => inner.CreateRepairLocator(original, generation, key);
    }

    private sealed class OwnedPublicationCommitPause(string root) : DbTransactionInterceptor
    {
        public override async ValueTask<InterceptionResult> TransactionCommittingAsync(DbTransaction transaction,
            TransactionEventData eventData, InterceptionResult result, CancellationToken cancellationToken = default)
        {
            await PauseAsync(eventData, "before-commit", cancellationToken);
            return result;
        }

        public override Task TransactionCommittedAsync(DbTransaction transaction, TransactionEndEventData eventData,
            CancellationToken cancellationToken = default)
            => PauseAsync(eventData, "after-commit", cancellationToken);

        private async Task PauseAsync(DbContextEventData eventData, string boundary, CancellationToken ct)
        {
            var fault = Path.Combine(root, PublicationCommitFaultFile);
            if (!File.Exists(fault) || eventData.Context?.ChangeTracker.Entries<ClientCaseDocument>().Any() != true
                || await File.ReadAllTextAsync(fault, ct) != boundary) return;

            File.Move(fault, Path.Combine(root, PublicationCommitPausedFile));
            await Task.Delay(Timeout.InfiniteTimeSpan, ct);
        }
    }

    // HostingStartup runs before Program. Apply the fixture after all primary
    // handler settings, including the application's redirect restrictions.
    private sealed class OwnedCourtFilter(string courtClient, string path) : IHttpMessageHandlerBuilderFilter
    {
        public Action<HttpMessageHandlerBuilder> Configure(Action<HttpMessageHandlerBuilder> next) => builder =>
        {
            next(builder);
            if (builder.Name == courtClient)
            {
                builder.PrimaryHandler.Dispose();
                builder.PrimaryHandler = new OwnedCourtTransport(path);
            }
            else
            {
                // A renamed or unnamed client must not send the fixture URL to the public site.
                builder.AdditionalHandlers.Insert(0, new RejectCourtRequests());
            }
        };
    }

    private sealed class RejectCourtRequests : DelegatingHandler
    {
        private static void Check(HttpRequestMessage request)
        {
            var host = request.RequestUri?.IdnHost.TrimEnd('.');
            if (host == "sudrf.ru" || host?.EndsWith(".sudrf.ru", StringComparison.OrdinalIgnoreCase) == true)
                throw new InvalidOperationException("Synthetic court transport forbids external requests.");
        }

        protected override HttpResponseMessage Send(HttpRequestMessage request, CancellationToken ct)
        {
            Check(request);
            return base.Send(request, ct);
        }

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            Check(request);
            return base.SendAsync(request, ct);
        }
    }

    private sealed class OwnedCourtTransport(string path) : HttpMessageHandler
    {
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            if (request.Method != HttpMethod.Get || request.RequestUri?.AbsoluteUri != new Uri(CourtUrl).AbsoluteUri)
                throw new InvalidOperationException("Synthetic court transport forbids external requests.");
            await using var file = File.OpenRead(path);
            if (file.Length > 256 * 1024) throw new InvalidOperationException("Synthetic court source exceeds its limit.");
            var source = await JsonSerializer.DeserializeAsync<SudrfCourtCaseData>(file, cancellationToken: ct)
                ?? throw new InvalidOperationException("Missing synthetic court source.");
            if (source.SourceUrl != CourtUrl || source.CourtActs.Any(a => a.SourceUrl != CourtUrl))
                throw new InvalidOperationException("Synthetic court source requires its exact owned identity.");
            static string Encode(string value) => WebUtility.HtmlEncode(value);
            var rows = string.Join("", source.CourtActs.Select(a => $"<tr><td>Вынесено {Encode(a.Title.ToLowerInvariant())}</td><td>{a.ActDate:dd.MM.yyyy}</td><td></td><td></td><td>{Encode(a.Result)}</td><td>{Encode(a.Summary)}</td><td>{a.ActDate:dd.MM.yyyy}</td></tr>"));
            var html = $"<html><head><meta charset=\"utf-8\"><title>{Encode(source.CourtName)} - Судебное делопроизводство</title></head><body><h1>ДЕЛО № 33-42/2026</h1><table class=\"cont3\"><tr><th>Наименование события</th><th>Дата</th><th>Время</th><th>Место</th><th>Результат события</th><th>Основания</th><th>Дата размещения</th></tr>{rows}</table></body></html>";
            await File.WriteAllTextAsync(path + ".read", "owned-court-transport", ct);
            return new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent(html, Encoding.UTF8, "text/html"), RequestMessage = request };
        }
    }

    private sealed class OwnedYandexTransport(Uri endpoint)
        : DelegatingHandler(new HttpClientHandler { UseProxy = false, AllowAutoRedirect = false })
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            var uri = request.RequestUri ?? throw new InvalidOperationException("Missing synthetic request URI.");
            if (uri.Scheme == "https" && uri.Host == "cloud-api.yandex.net"
                && (uri.AbsolutePath == "/v1/disk" || uri.AbsolutePath.StartsWith("/v1/disk/", StringComparison.Ordinal)))
                request.RequestUri = new Uri(endpoint, uri.PathAndQuery);
            else if (uri.Scheme != "http" || uri.GetLeftPart(UriPartial.Authority) != endpoint.GetLeftPart(UriPartial.Authority))
                throw new InvalidOperationException("Synthetic Yandex transport forbids external requests.");
            return base.SendAsync(request, ct);
        }
    }

    private sealed class OwnedWorkerFilter(string secret) : IStartupFilter
    {
        public Action<IApplicationBuilder> Configure(Action<IApplicationBuilder> next) => app =>
        {
            app.Use(async (context, remaining) =>
            {
                if (context.Request.Path != WorkerPath) { await remaining(context); return; }
                if (!HttpMethods.IsPost(context.Request.Method)
                    || context.Connection.RemoteIpAddress is not { } address || !IPAddress.IsLoopback(address)
                    || context.Request.Headers[WorkerHeader] != secret)
                { context.Response.StatusCode = 403; return; }
                await using var scope = app.ApplicationServices.CreateAsyncScope();
                var db = scope.ServiceProvider.GetRequiredService<PaymentContext>();
                if (await db.SystemSettings.Where(s => s.Key == "notifications.email.enabled")
                    .Select(s => s.Value).SingleAsync(context.RequestAborted) != "false")
                    throw new InvalidOperationException("Synthetic worker requires database email isolation.");
                await scope.ServiceProvider.GetRequiredService<GeneratedFinancialAttemptRecovery>()
                    .ProcessBatchAsync(context.RequestAborted);
                var result = await scope.ServiceProvider.GetRequiredService<IStorageOperationProcessor>()
                    .ProcessBatchAsync("owned-yandex-wire", context.RequestAborted);
                await context.Response.WriteAsJsonAsync(result, context.RequestAborted);
            });
            next(app);
        };
    }
}
