using System.Net;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using PayPlanner.Api.Data;
using PayPlanner.Api.Services;
using Xunit;

namespace PayPlanner.Api.Tests;

public partial class GoogleCalendarSyncServiceTests
{
    [Theory]
    [InlineData(true, false, false, 204)]
    [InlineData(false, false, false, 204)]
    [InlineData(true, true, false, 204)]
    [InlineData(true, false, true, 204)]
    [InlineData(true, false, false, 202)]
    [InlineData(true, false, false, 207)]
    public async Task Outbox_CancelUnknownOrUpdateActive(bool cancel, bool hidden, bool unrelated, int deleteStatus)
    {
        await using var db = await CreateContextAsync();
        var user = await CreateUserAsync(db, "calendar-edges@synthetic.test", "user");
        await EnableGoogleSettingsAsync(db);
        await SetCalendarSyncSettingsAsync(db, manualFullSyncCooldownMinutes: 10, completedTaskCalendarAction: "hide");
        var connection = await CreateConnectionAsync(db, user.Id);
        await CreateCalendarAsync(db, connection.Id, "replay-test", "Test");
        var task = await CreateTaskAsync(db, user.Id, "Synthetic edge");
        using var remote = new CalendarReplayHandler(false, hidden, false, new RecordingGoogleHandler(), loseResponse: cancel, unrelated: unrelated, deletionResponse: (HttpStatusCode)deleteStatus);
        var service = CreateService(db, new FakeHttpClientFactory(remote));
        await CalendarReplayAssert.RunEdge(db, sp => sp.AddSingleton<IGoogleCalendarSyncService>(service), task,
            () => db.GoogleCalendarTaskLinks.AsNoTracking().Select(link => link.SyncStatus).SingleAsync(),
            remote, cancel, hidden || unrelated, deleteStatus != 204);
    }

    [Theory]
    [InlineData(false, false)]
    [InlineData(true, false)]
    [InlineData(false, true)]
    public async Task Outbox_UsesReservedGoogleIdentityAfterFailure(bool hideExactLookup, bool rejectOnce)
    {
        await using var db = await CreateContextAsync();
        var user = await CreateUserAsync(db, "calendar-replay@synthetic.test", "user");
        await EnableGoogleSettingsAsync(db);
        var connection = await CreateConnectionAsync(db, user.Id);
        await CreateCalendarAsync(db, connection.Id, "replay-test", "Test");
        var task = await CreateTaskAsync(db, user.Id, "Synthetic replay");
        using var recorder = new CalendarReplayHandler(false, hideExactLookup, rejectOnce, new RecordingGoogleHandler());
        var service = CreateService(db, new FakeHttpClientFactory(recorder));
        await CalendarReplayAssert.Run(db, sp => sp.AddSingleton<IGoogleCalendarSyncService>(service), task.Id,
            () => db.GoogleCalendarTaskLinks.AsNoTracking().Select(link => link.SyncStatus).SingleAsync(),
            recorder, ExternalCalendarSyncCoordinator.YandexProvider);
    }
}

public partial class YandexCalendarSyncServiceTests
{
    [Theory]
    [InlineData(true, false, false, 204)]
    [InlineData(false, false, false, 204)]
    [InlineData(true, true, false, 204)]
    [InlineData(true, false, true, 204)]
    [InlineData(true, false, false, 202)]
    [InlineData(true, false, false, 207)]
    public async Task Outbox_CancelUnknownOrUpdateActive(bool cancel, bool hidden, bool unrelated, int deleteStatus)
    {
        await using var db = await CreateContextAsync();
        var user = await CreateUserAsync(db, "calendar-edges@synthetic.test", "user");

        await SetCalendarSyncSettingsAsync(db, manualFullSyncCooldownMinutes: 10, completedTaskCalendarAction: "hide");
        var connection = await CreateConnectionAsync(db, user.Id);
        await CreateCalendarAsync(db, connection.Id, "replay-test", "Test");
        var task = await CreateTaskAsync(db, user.Id, "Synthetic edge");
        using var remote = new CalendarReplayHandler(true, hidden, false, new RecordingYandexHandler(), loseResponse: cancel, unrelated: unrelated, deletionResponse: (HttpStatusCode)deleteStatus);
        var service = CreateService(db, new FakeHttpClientFactory(remote));
        await CalendarReplayAssert.RunEdge(db, sp => sp.AddSingleton<IYandexCalendarSyncService>(service), task,
            () => db.YandexCalendarTaskLinks.AsNoTracking().Select(link => link.SyncStatus).SingleAsync(),
            remote, cancel, hidden || unrelated, deleteStatus != 204);
    }

    [Theory]
    [InlineData(false, false)]
    [InlineData(true, false)]
    [InlineData(false, true)]
    public async Task Outbox_UsesReservedYandexResourceAfterFailure(bool hideExactLookup, bool rejectOnce)
    {
        await using var db = await CreateContextAsync();
        var user = await CreateUserAsync(db, "calendar-replay@synthetic.test", "user");
        var connection = await CreateConnectionAsync(db, user.Id);
        await CreateCalendarAsync(db, connection.Id, "replay-test", "Test");
        var task = await CreateTaskAsync(db, user.Id, "Synthetic replay");
        using var recorder = new CalendarReplayHandler(true, hideExactLookup, rejectOnce, new RecordingYandexHandler());
        var service = CreateService(db, new FakeHttpClientFactory(recorder));
        await CalendarReplayAssert.Run(db, sp => sp.AddSingleton<IYandexCalendarSyncService>(service), task.Id,
            () => db.YandexCalendarTaskLinks.AsNoTracking().Select(link => link.SyncStatus).SingleAsync(),
            recorder, ExternalCalendarSyncCoordinator.GoogleProvider);
    }
}

internal static class CalendarReplayAssert
{
    internal static async Task RunEdge(PaymentContext db, Action<IServiceCollection> register,
        PayPlanner.Api.Models.TaskJournalItem task, Func<Task<string>> linkStatus,
        CalendarReplayHandler remote, bool cancel, bool ownershipUnconfirmed, bool deletionUnconfirmed)
    {
        var services = new ServiceCollection();
        register(services);
        using var sp = services.BuildServiceProvider();
        var outbox = new ExternalCalendarTaskSyncOutbox(db, new ExternalCalendarTaskSyncWakeSignal());
        var processor = new ExternalCalendarTaskSyncOutboxProcessor(db,
            new ExternalCalendarSyncCoordinator(sp, NullLogger<ExternalCalendarSyncCoordinator>.Instance),
            new ConfigurationBuilder().AddInMemoryCollection().Build(), NullLogger<ExternalCalendarTaskSyncOutboxProcessor>.Instance);

        await outbox.EnqueueAsync(task.Id);
        Assert.Equal(1, await processor.ProcessBatchAsync());
        Assert.Equal(cancel ? "create-pending" : "active", await linkStatus());
        Assert.Equal(1, remote.EventCount);

        if (cancel)
            task.Status = "cancelled";
        else
            task.Title = "Synthetic updated title";
        await db.SaveChangesAsync();
        await outbox.EnqueueAsync(task.Id);
        Assert.Equal(1, await processor.ProcessBatchAsync());

        if (cancel)
        {
            for (var pass = 0; pass <= 6; pass++)
            {
                db.ChangeTracker.Clear();
                var retries = await db.ExternalCalendarTaskSyncRequests.Where(row => row.Status == "queued").ToListAsync();
                if (retries.Count == 0) break;
                foreach (var retry in retries) retry.NextAttemptAt = DateTime.UtcNow.AddSeconds(-1);
                await db.SaveChangesAsync();
                await processor.ProcessBatchAsync();
            }
        }

        Assert.Equal(1, remote.CreateCount);
        if (cancel)
        {
            var mustRetainUnknown = ownershipUnconfirmed || deletionUnconfirmed;
            Assert.Equal(mustRetainUnknown ? 1 : 0, remote.EventCount);
            if (deletionUnconfirmed) Assert.True(remote.DeleteCount > 0);
            else Assert.Equal(ownershipUnconfirmed ? 0 : 1, remote.DeleteCount);
            Assert.Equal(mustRetainUnknown ? "create-pending" : "deleted", await linkStatus());
            if (mustRetainUnknown)
            {
                var terminalRequests = await db.ExternalCalendarTaskSyncRequests.AsNoTracking().ToListAsync();
                Assert.NotEmpty(terminalRequests);
                Assert.All(terminalRequests, row => Assert.Equal("unknown-outcome", row.Status));
            }
            else
            {
                Assert.Empty(await db.ExternalCalendarTaskSyncRequests.AsNoTracking().ToListAsync());
            }
        }
        else
        {
            Assert.Equal(1, remote.UpdateCount);
            Assert.Equal(1, remote.EventCount);
            Assert.Contains("Synthetic updated title", remote.LastUpdateBody);
            Assert.Equal("active", await linkStatus());
            Assert.Empty(await db.ExternalCalendarTaskSyncRequests.ToListAsync());
        }
    }

    internal static async Task Run(PaymentContext db, Action<IServiceCollection> register, int taskId,
        Func<Task<string>> linkStatus, CalendarReplayHandler remote, string retrySource)
    {
        var services = new ServiceCollection();
        register(services);
        using var sp = services.BuildServiceProvider();
        var outbox = new ExternalCalendarTaskSyncOutbox(db, new ExternalCalendarTaskSyncWakeSignal());
        var processor = new ExternalCalendarTaskSyncOutboxProcessor(db,
            new ExternalCalendarSyncCoordinator(sp, NullLogger<ExternalCalendarSyncCoordinator>.Instance),
            new ConfigurationBuilder().AddInMemoryCollection().Build(), NullLogger<ExternalCalendarTaskSyncOutboxProcessor>.Instance);

        await outbox.EnqueueAsync(taskId);
        Assert.Equal(1, await processor.ProcessBatchAsync());
        db.ChangeTracker.Clear();
        var retry = await db.ExternalCalendarTaskSyncRequests.SingleAsync();
        Assert.Equal(retrySource, retry.SourceProvider);
        Assert.Equal(1, retry.AttemptCount);
        Assert.True(retry.NextAttemptAt > DateTime.UtcNow);
        Assert.Equal("queued", retry.Status);
        Assert.Equal("create-pending", await linkStatus());
        Assert.Equal(remote.RejectOnce ? 0 : 1, remote.EventCount);

        for (var attempt = 2; attempt <= (remote.Hidden ? 5 : 2); attempt++)
        {
            retry = await db.ExternalCalendarTaskSyncRequests.SingleAsync();
            retry.NextAttemptAt = DateTime.UtcNow.AddSeconds(-1);
            await db.SaveChangesAsync();
            Assert.Equal(1, await processor.ProcessBatchAsync());
            db.ChangeTracker.Clear();
        }

        Assert.Equal(1, remote.EventCount);
        Assert.Single(remote.WriteIdentities.Distinct());
        Assert.Equal(remote.Hidden ? "create-pending" : "active", await linkStatus());
        if (remote.Hidden)
        {
            var pending = await db.ExternalCalendarTaskSyncRequests.SingleAsync();
            Assert.Equal("unknown-outcome", pending.Status);
            Assert.Equal(5, pending.AttemptCount);
            Assert.Equal(0, await processor.ProcessBatchAsync());
        }
        else
        {
            Assert.Empty(await db.ExternalCalendarTaskSyncRequests.ToListAsync());
        }
    }
}

internal sealed class CalendarReplayHandler(bool yandex, bool hidden, bool rejectOnce, HttpMessageHandler fallback, bool loseResponse = true, bool unrelated = false, HttpStatusCode deletionResponse = HttpStatusCode.NoContent)
    : HttpMessageHandler
{
    private readonly HttpMessageInvoker _fallback = new(fallback);
    private string? _path;
    private string? _body;
    public bool Hidden => hidden;
    public bool RejectOnce => rejectOnce;
    public int EventCount { get; private set; }
    public int CreateCount { get; private set; }
    public int UpdateCount { get; private set; }
    public int DeleteCount { get; private set; }
    public string LastUpdateBody { get; private set; } = "";
    public List<string> WriteIdentities { get; } = [];

    protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage req, CancellationToken ct)
    {
        var path = req.RequestUri!.AbsolutePath;
        var isCreate = yandex ? req.Method == HttpMethod.Put && path.EndsWith(".ics", StringComparison.Ordinal)
                                  && req.Headers.IfNoneMatch.Contains(EntityTagHeaderValue.Any)
            : req.Method == HttpMethod.Post && path.EndsWith("/events", StringComparison.Ordinal);
        if (isCreate)
        {
            CreateCount++;
            var body = await req.Content!.ReadAsStringAsync(ct);
            var document = yandex ? null : JsonNode.Parse(body)!.AsObject();
            var id = yandex ? path.Split('/').Last()[..^4] : document!["id"]!.GetValue<string>();
            WriteIdentities.Add(id);
            if (rejectOnce && WriteIdentities.Count == 1) return Reply(HttpStatusCode.TooManyRequests, "");
            var resource = yandex ? path : path + "/" + id;
            if (_path == resource) return Reply(yandex ? HttpStatusCode.PreconditionFailed : HttpStatusCode.Conflict, "");
            EventCount++;
            _path = resource;
            if (!yandex) document!["status"] = "confirmed";
            _body = yandex ? body : document!.ToJsonString();
            if (loseResponse && !rejectOnce && WriteIdentities.Count == 1)
                throw new HttpRequestException("synthetic response lost after server committed event");

            return Reply(yandex ? HttpStatusCode.Created : HttpStatusCode.OK, _body);
        }
        if (_path is not null && path == _path)
        {
            if (req.Method == HttpMethod.Get)
                return hidden ? Reply(HttpStatusCode.NotFound, "") : Reply(HttpStatusCode.OK,
                    unrelated ? (yandex ? "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:unrelated\r\nEND:VEVENT\r\nEND:VCALENDAR" : "{\"id\":\"unrelated\"}") : _body!);

            if (req.Method == HttpMethod.Delete)
            {
                Assert.Contains(new EntityTagHeaderValue("\"fake\""), req.Headers.IfMatch);
                DeleteCount++;
                if (deletionResponse != HttpStatusCode.NoContent) return Reply(deletionResponse, "");
                EventCount--;
                _path = null;
                return Reply(HttpStatusCode.NoContent, "");
            }

            if (req.Method == HttpMethod.Put)
            {
                if (yandex) Assert.Contains(new EntityTagHeaderValue("\"fake\""), req.Headers.IfMatch);
                UpdateCount++;
                LastUpdateBody = await req.Content!.ReadAsStringAsync(ct);
                WriteIdentities.Add(path.Split('/').Last().Replace(".ics", "", StringComparison.Ordinal));
                return Reply(HttpStatusCode.OK, _body!);
            }
        }
        if (!yandex && req.Method == HttpMethod.Get && path.EndsWith("/events", StringComparison.Ordinal))
            return Reply(HttpStatusCode.OK, JsonSerializer.Serialize(new { items = Array.Empty<object>() }));
        // Intentionally never rely on search/REPORT seeing the committed event.
        return await _fallback.SendAsync(req, ct);
    }

    private static HttpResponseMessage Reply(HttpStatusCode status, string body) => new(status)
    {
        Content = new StringContent(body, Encoding.UTF8, "application/json"),
        Headers = { ETag = new EntityTagHeaderValue("\"fake\"") },
    };

    protected override void Dispose(bool disposing)
    {
        if (disposing) _fallback.Dispose();
        base.Dispose(disposing);
    }
}
