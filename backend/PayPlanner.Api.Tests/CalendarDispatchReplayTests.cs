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
using PayPlanner.Api.Models;
using PayPlanner.Api.Services;
using Xunit;

namespace PayPlanner.Api.Tests;

public partial class GoogleCalendarSyncServiceTests
{
    [Theory]
    [InlineData("missing")]
    [InlineData("weak")]
    [InlineData("wildcard")]
    [InlineData("mismatch")]
    [InlineData("precondition")]
    [InlineData("rate-limit")]
    [InlineData("body")]
    public async Task Outbox_GoogleReplayRequiresExactStrongVersion(string scenario)
    {
        await using var db = await CreateContextAsync();
        var user = await CreateUserAsync(db, "conditional-replay@synthetic.test", "user");
        await EnableGoogleSettingsAsync(db);
        var connection = await CreateConnectionAsync(db, user.Id);
        await CreateCalendarAsync(db, connection.Id, "conditional", "Test");
        var task = await CreateTaskAsync(db, user.Id, "Conditional recovery");
        using var remote = new CalendarReplayHandler(false, false, false, new RecordingGoogleHandler())
        {
            ExactRead = (read, body) =>
            {
                var document = JsonNode.Parse(body)!.AsObject();
                if (scenario is "body" or "mismatch") document["etag"] = "\"body-version\"";
                if (scenario == "wildcard") document["etag"] = "*";
                var response = new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent(document.ToJsonString()) };
                if (scenario is not ("missing" or "body" or "wildcard"))
                    response.Headers.ETag = new EntityTagHeaderValue($"\"version-{read}\"", isWeak: scenario == "weak");
                return response;
            },
            UpdateFailure = attempt => scenario switch
            {
                "rate-limit" when attempt == 1 => CalendarReplayAssert.Rejection(HttpStatusCode.TooManyRequests),
                "precondition" => CalendarReplayAssert.Rejection(HttpStatusCode.PreconditionFailed),
                _ => null,
            },
        };
        var service = CreateService(db, new FakeHttpClientFactory(remote));
        var unconfirmed = scenario is not ("body" or "rate-limit");
        await CalendarReplayAssert.Run(db, sp => sp.AddSingleton<IGoogleCalendarSyncService>(service), task.Id,
            () => db.GoogleCalendarTaskLinks.AsNoTracking().Select(link => link.SyncStatus).SingleAsync(),
            remote, ExternalCalendarSyncCoordinator.YandexProvider, unconfirmed);

        Assert.Equal(1, remote.CreateCount);
        Assert.Equal(unconfirmed ? 4 : 1, remote.ReadCount);
        string[] expected = scenario switch
        {
            "rate-limit" => ["\"version-1\"", "\"version-1\""],
            "precondition" => ["\"version-1\"", "\"version-2\"", "\"version-3\"", "\"version-4\""],
            "body" => ["\"body-version\""],
            _ => [],
        };
        Assert.Equal(expected, remote.UpdateVersions);
        var link = await db.GoogleCalendarTaskLinks.AsNoTracking().SingleAsync();
        if (unconfirmed)
        {
            Assert.NotNull(CalendarCreateReservation.Parse(link.LastError));
            Assert.Null(link.LastSyncedAt);
        }
        else Assert.Null(link.LastError);
    }

    [Theory]
    [InlineData("transient")]
    [InlineData("exhausted")]
    [InlineData("forbidden")]
    [InlineData("missing")]
    [InlineData("gone")]
    [InlineData("quota")]
    public async Task Outbox_ActiveDeleteRetryClassification(string scenario)
    {
        await using var db = await CreateContextAsync();
        var user = await CreateUserAsync(db, "delete-retry@synthetic.test", "user");
        await EnableGoogleSettingsAsync(db);
        var connection = await CreateConnectionAsync(db, user.Id);
        await CreateCalendarAsync(db, connection.Id, "delete-retry", "Test");
        var task = await CreateTaskAsync(db, user.Id, "Synthetic cleanup");
        await CalendarReplayAssert.RunActiveDelete(db, task, user, scenario, false, new RecordingGoogleHandler(),
            (services, remote) => services.AddSingleton<IGoogleCalendarSyncService>(CreateService(db, new FakeHttpClientFactory(remote))),
            () => db.GoogleCalendarTaskLinks.AsNoTracking().Select(link => link.SyncStatus).SingleAsync());
    }

    [Theory]
    [InlineData("deny")]
    [InlineData("unapproved")]
    [InlineData("reassigned")]
    [InlineData("subscriber")]
    [InlineData("participant")]
    [InlineData("all")]
    [InlineData("not-found")]
    [InlineData("foreign")]
    [InlineData("accepted")]
    [InlineData("rejected-create")]
    [InlineData("active")]
    public async Task Outbox_RechecksAccessBeforeReplayingCalendarWrite(string change)
    {
        await using var db = await CreateContextAsync();
        var owner = await CreateUserAsync(db, "previous-owner@synthetic.test", "user");
        var next = await CreateUserAsync(db, "next-owner@synthetic.test", "replacement");
        await EnableGoogleSettingsAsync(db);
        var connection = await CreateConnectionAsync(db, owner.Id);
        await CreateCalendarAsync(db, connection.Id, "replay-test", "Test");
        var task = await CreateTaskAsync(db, owner.Id, "Synthetic access change");
        using var remote = CalendarReplayAssert.AccessHandler(false, change, new RecordingGoogleHandler());
        var service = CreateService(db, new FakeHttpClientFactory(remote));
        await CalendarReplayAssert.RunAccessChange(db, sp => sp.AddSingleton<IGoogleCalendarSyncService>(service),
            owner, next, task, change, remote, async () =>
            {
                var link = await db.GoogleCalendarTaskLinks.AsNoTracking().SingleAsync();
                var lastSync = await db.GoogleCalendarConnections.AsNoTracking().Select(item => item.LastIncrementalSyncAt).SingleAsync();
                return (link.SyncStatus, link.LastError, lastSync);
            });
    }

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
    [InlineData("transient")]
    [InlineData("exhausted")]
    [InlineData("forbidden")]
    [InlineData("missing")]
    [InlineData("gone")]
    public async Task Outbox_ActiveDeleteRetryClassification(string scenario)
    {
        await using var db = await CreateContextAsync();
        var user = await CreateUserAsync(db, "delete-retry@synthetic.test", "user");
        var connection = await CreateConnectionAsync(db, user.Id);
        await CreateCalendarAsync(db, connection.Id, "delete-retry", "Test");
        var task = await CreateTaskAsync(db, user.Id, "Synthetic cleanup");
        await CalendarReplayAssert.RunActiveDelete(db, task, user, scenario, true, new RecordingYandexHandler(),
            (services, remote) => services.AddSingleton<IYandexCalendarSyncService>(CreateService(db, new FakeHttpClientFactory(remote))),
            () => db.YandexCalendarTaskLinks.AsNoTracking().Select(link => link.SyncStatus).SingleAsync());
    }

    [Theory]
    [InlineData("deny")]
    [InlineData("unapproved")]
    [InlineData("reassigned")]
    [InlineData("subscriber")]
    [InlineData("participant")]
    [InlineData("all")]
    [InlineData("not-found")]
    [InlineData("foreign")]
    [InlineData("accepted")]
    [InlineData("rejected-create")]
    [InlineData("active")]
    public async Task Outbox_RechecksAccessBeforeReplayingCalendarWrite(string change)
    {
        await using var db = await CreateContextAsync();
        var owner = await CreateUserAsync(db, "previous-owner@synthetic.test", "user");
        var next = await CreateUserAsync(db, "next-owner@synthetic.test", "replacement");
        var connection = await CreateConnectionAsync(db, owner.Id);
        await CreateCalendarAsync(db, connection.Id, "replay-test", "Test");
        var task = await CreateTaskAsync(db, owner.Id, "Synthetic access change");
        using var remote = CalendarReplayAssert.AccessHandler(true, change, new RecordingYandexHandler());
        var service = CreateService(db, new FakeHttpClientFactory(remote));
        await CalendarReplayAssert.RunAccessChange(db, sp => sp.AddSingleton<IYandexCalendarSyncService>(service),
            owner, next, task, change, remote, async () =>
            {
                var link = await db.YandexCalendarTaskLinks.AsNoTracking().SingleAsync();
                var lastSync = await db.YandexCalendarConnections.AsNoTracking().Select(item => item.LastIncrementalSyncAt).SingleAsync();
                return (link.SyncStatus, link.LastError, lastSync);
            });
    }

    [Fact]
    public async Task Outbox_ReassignmentDoesNotDeleteAnImportedPersonalYandexEvent()
    {
        await using var db = await CreateContextAsync();
        var owner = await CreateUserAsync(db, "native-owner@synthetic.test", "user");
        var next = await CreateUserAsync(db, "next-owner@synthetic.test", "replacement");
        var connection = await CreateConnectionAsync(db, owner.Id);
        var calendar = await CreateCalendarAsync(db, connection.Id, "personal", "Test");
        var task = await CreateTaskAsync(db, next.Id, "Reassigned personal event");
        db.YandexCalendarTaskLinks.Add(new YandexCalendarTaskLink
        {
            ConnectionId = connection.Id,
            CalendarSyncCalendarId = calendar.Id,
            TaskJournalItemId = task.Id,
            YandexCalendarId = calendar.YandexCalendarId,
            YandexEventId = "native-uid",
            YandexEventUrl = calendar.CalendarUrl + "native-uid.ics",
            LastCrmHash = "native:synthetic",
        });
        await db.SaveChangesAsync();

        var remote = new RecordingYandexHandler();
        var service = CreateService(db, new FakeHttpClientFactory(remote));
        Assert.Null(await service.DispatchTaskForConnectedUsersAsync(task.Id));
        Assert.Empty(remote.Requests);
        Assert.Equal("active", (await db.YandexCalendarTaskLinks.AsNoTracking().SingleAsync()).SyncStatus);
    }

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
    internal static HttpResponseMessage Rejection(HttpStatusCode status, string body = "")
        => new(status)
        {
            Content = new StringContent(body),
            Headers = { RetryAfter = new RetryConditionHeaderValue(TimeSpan.Zero) },
        };

    internal static async Task RunActiveDelete(PaymentContext db, TaskJournalItem task, User user,
        string scenario, bool yandex, HttpMessageHandler fallback,
        Action<IServiceCollection, HttpMessageHandler> register, Func<Task<string>> linkStatus)
    {
        // Google performs up to two local retries before reporting a failure to the outbox.
        var perDispatch = yandex ? 1 : 3;
        using var remote = new CalendarReplayHandler(yandex, false, false, fallback, loseResponse: false)
        {
            DeleteFailure = attempt => scenario switch
            {
                "transient" when attempt <= perDispatch => Rejection(HttpStatusCode.ServiceUnavailable),
                "quota" when attempt <= perDispatch => Rejection(HttpStatusCode.Forbidden, "{\"reason\":\"rateLimitExceeded\"}"),
                "exhausted" => Rejection(HttpStatusCode.TooManyRequests),
                "forbidden" => Rejection(HttpStatusCode.Forbidden),
                "missing" => Rejection(HttpStatusCode.NotFound),
                "gone" => Rejection(HttpStatusCode.Gone),
                _ => null,
            },
        };
        var services = new ServiceCollection();
        register(services, remote);
        using var sp = services.BuildServiceProvider();
        var outbox = new ExternalCalendarTaskSyncOutbox(db, new ExternalCalendarTaskSyncWakeSignal());
        var processor = new ExternalCalendarTaskSyncOutboxProcessor(db,
            new ExternalCalendarSyncCoordinator(sp, NullLogger<ExternalCalendarSyncCoordinator>.Instance),
            new ConfigurationBuilder().AddInMemoryCollection().Build(), NullLogger<ExternalCalendarTaskSyncOutboxProcessor>.Instance);

        await outbox.EnqueueAsync(task.Id);
        Assert.Equal(1, await processor.ProcessBatchAsync());
        Assert.Equal("active", await linkStatus());
        await db.Users.Where(item => item.Id == user.Id).ExecuteUpdateAsync(set => set.SetProperty(item => item.IsApproved, false));
        await outbox.EnqueueAsync(task.Id);
        Assert.Equal(1, await processor.ProcessBatchAsync());

        var attempts = scenario switch
        {
            "exhausted" => ExternalCalendarTaskSyncOutboxProcessor.MaxAttempts,
            "transient" or "quota" => 2,
            _ => 1,
        };
        for (var i = 1; i < attempts; i++)
        {
            var retry = await db.ExternalCalendarTaskSyncRequests.AsNoTracking().SingleAsync();
            Assert.Equal("queued", retry.Status);
            Assert.Equal(i, retry.AttemptCount);
            Assert.True(retry.NextAttemptAt > retry.UpdatedAt);
            Assert.Equal("active", await linkStatus());
            Assert.Equal(perDispatch * i, remote.DeleteCount);
            Assert.Equal(1, await db.ExternalCalendarTaskSyncRequests.Where(row => row.Id == retry.Id)
                .ExecuteUpdateAsync(set => set.SetProperty(row => row.NextAttemptAt, DateTime.UtcNow.AddSeconds(-1))));
            Assert.Equal(1, await processor.ProcessBatchAsync());
        }
        if (scenario is "forbidden" or "exhausted")
        {
            var failed = await db.ExternalCalendarTaskSyncRequests.AsNoTracking().SingleAsync();
            Assert.Equal("failed", failed.Status);
            Assert.Equal(attempts, failed.AttemptCount);
            Assert.Equal("active", await linkStatus());
            Assert.Equal(0, await processor.ProcessBatchAsync());
        }
        else
        {
            Assert.Empty(await db.ExternalCalendarTaskSyncRequests.AsNoTracking().ToArrayAsync());
            Assert.Equal("deleted", await linkStatus());
        }
        Assert.Equal(1, remote.CreateCount);
        Assert.Equal(0, remote.UpdateCount);
        Assert.Equal(scenario == "exhausted" ? perDispatch * attempts : perDispatch * (attempts - 1) + 1, remote.DeleteCount);
    }

    internal static CalendarReplayHandler AccessHandler(bool yandex, string change, HttpMessageHandler fallback)
        => new(yandex, change == "not-found", change == "rejected-create", fallback, loseResponse: change != "active",
            unrelated: change == "foreign", deletionResponse: change == "accepted" ? HttpStatusCode.Accepted : HttpStatusCode.NoContent);

    internal static async Task RunAccessChange(PaymentContext db, Action<IServiceCollection> register,
        User owner, User next, TaskJournalItem task, string change, CalendarReplayHandler remote,
        Func<Task<(string Status, string? Intent, DateTime? LastSync)>> state)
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
        var before = await state();
        Assert.Equal(change == "active" ? "active" : "create-pending", before.Status);
        Assert.Equal(change == "rejected-create" ? 0 : 1, remote.EventCount);

        // Keep the first task tracked to exercise a retry in the same service after a
        // different writer has changed the assignment or the connection owner's rights.
        if (change is "deny" or "all")
        {
            db.RolePermissions.Add(new RolePermission
            {
                RoleId = owner.RoleId,
                Section = RolePermissionCatalog.Calendar,
                CanView = change == "all",
                ViewScope = change == "all" ? DataVisibilityScope.All : DataVisibilityScope.Own,
            });
        }
        if (change == "unapproved")
            await db.Users.Where(item => item.Id == owner.Id).ExecuteUpdateAsync(set => set.SetProperty(item => item.IsApproved, false));
        if (change is not ("deny" or "unapproved"))
            await db.TaskJournalItems.Where(item => item.Id == task.Id)
                .ExecuteUpdateAsync(set => set.SetProperty(item => item.AssigneeUserId, next.Id));
        if (change is "subscriber" or "participant")
        {
            db.Set<TaskJournalParticipant>().Add(new TaskJournalParticipant
            {
                TaskJournalItemId = task.Id,
                UserId = owner.Id,
                DisplayName = "Previous owner",
                Role = "observer",
                IsObserverSubscription = change == "subscriber",
            });
        }
        await db.SaveChangesAsync();
        if (change == "active") await outbox.EnqueueAsync(task.Id);

        var uncertain = change is "not-found" or "foreign" or "accepted";
        var remainingAttempts = uncertain ? ExternalCalendarTaskSyncOutboxProcessor.MaxAttempts - 1 : 1;
        for (var pass = 0; pass < remainingAttempts; pass++)
        {
            Assert.Equal(1, await db.ExternalCalendarTaskSyncRequests.Where(row => row.Status == "queued")
                .ExecuteUpdateAsync(set => set.SetProperty(row => row.NextAttemptAt, DateTime.UtcNow.AddSeconds(-1))));
            Assert.Equal(1, await processor.ProcessBatchAsync());
        }

        var after = await state();
        var visible = change is "participant" or "all";
        Assert.Equal(1, remote.CreateCount);
        Assert.Equal(visible ? 1 : 0, remote.UpdateCount);
        Assert.Equal(visible || uncertain ? 1 : 0, remote.EventCount);
        Assert.Equal(visible ? "active" : uncertain ? "create-pending" : "deleted", after.Status);
        Assert.Equal(change switch
        {
            "accepted" => remainingAttempts,
            "not-found" or "foreign" or "rejected-create" or "participant" or "all" => 0,
            _ => 1,
        }, remote.DeleteCount);
        if (uncertain)
        {
            Assert.NotNull(before.Intent);
            Assert.Equal(before, after);
            var terminal = await db.ExternalCalendarTaskSyncRequests.AsNoTracking().SingleAsync();
            Assert.Equal("unknown-outcome", terminal.Status);
            Assert.Equal(ExternalCalendarTaskSyncOutboxProcessor.MaxAttempts, terminal.AttemptCount);
            Assert.Equal(0, await processor.ProcessBatchAsync());
        }
        else
        {
            Assert.Null(after.Intent);
            Assert.Empty(await db.ExternalCalendarTaskSyncRequests.AsNoTracking().ToArrayAsync());
        }
    }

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
        Func<Task<string>> linkStatus, CalendarReplayHandler remote, string retrySource, bool unconfirmed = false)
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

        var unknown = remote.Hidden || unconfirmed;
        for (var attempt = 2; attempt <= (unknown ? 5 : 2); attempt++)
        {
            retry = await db.ExternalCalendarTaskSyncRequests.SingleAsync();
            retry.NextAttemptAt = DateTime.UtcNow.AddSeconds(-1);
            await db.SaveChangesAsync();
            Assert.Equal(1, await processor.ProcessBatchAsync());
            db.ChangeTracker.Clear();
        }

        Assert.Equal(1, remote.EventCount);
        Assert.Single(remote.WriteIdentities.Distinct());
        Assert.Equal(unknown ? "create-pending" : "active", await linkStatus());
        if (unknown)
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
    public int ReadCount { get; private set; }
    public List<string> UpdateVersions { get; } = [];
    public Func<int, string, HttpResponseMessage>? ExactRead { get; init; }
    public Func<int, HttpResponseMessage?>? UpdateFailure { get; init; }
    public Func<int, HttpResponseMessage?>? DeleteFailure { get; init; }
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
            {
                ReadCount++;
                if (ExactRead is not null) return ExactRead(ReadCount, _body!);
                return hidden ? Reply(HttpStatusCode.NotFound, "") : Reply(HttpStatusCode.OK,
                    unrelated ? (yandex ? "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:unrelated\r\nEND:VEVENT\r\nEND:VCALENDAR" : "{\"id\":\"unrelated\"}") : _body!);
            }

            if (req.Method == HttpMethod.Delete)
            {
                if (loseResponse) Assert.Contains(new EntityTagHeaderValue("\"fake\""), req.Headers.IfMatch);
                DeleteCount++;
                if (DeleteFailure?.Invoke(DeleteCount) is { } rejected) return rejected;
                if (deletionResponse != HttpStatusCode.NoContent) return Reply(deletionResponse, "");
                EventCount--;
                _path = null;
                return Reply(HttpStatusCode.NoContent, "");
            }

            if (req.Method == HttpMethod.Put)
            {
                if (yandex) Assert.Contains(new EntityTagHeaderValue("\"fake\""), req.Headers.IfMatch);
                UpdateCount++;
                UpdateVersions.Add(req.Headers.IfMatch.ToString());
                if (UpdateFailure?.Invoke(UpdateCount) is { } rejected) return rejected;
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
