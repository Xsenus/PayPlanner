using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed class ExternalCalendarTaskSyncOutboxServiceTests
{
    [Fact]
    public async Task EnqueueAsync_PersistsRequestAndWakesWorker()
    {
        await using var db = await CreateContextAsync();
        var task = await CreateTaskAsync(db);
        var signal = new ExternalCalendarTaskSyncWakeSignal();
        var wait = signal.WaitAsync(TimeSpan.FromMinutes(1), CancellationToken.None);
        var outbox = new ExternalCalendarTaskSyncOutbox(db, signal);

        await outbox.EnqueueAsync(task.Id, "CRM", CancellationToken.None);
        await wait.WaitAsync(TimeSpan.FromSeconds(1));

        var request = await db.ExternalCalendarTaskSyncRequests.AsNoTracking().SingleAsync();
        Assert.Equal(task.Id, request.TaskJournalItemId);
        Assert.Equal(ExternalCalendarSyncCoordinator.CrmProvider, request.SourceProvider);
        Assert.Equal(ExternalCalendarTaskSyncRequestStatuses.Queued, request.Status);
        Assert.Equal(0, request.AttemptCount);
    }

    [Fact]
    public async Task ProcessBatchAsync_CoalescesRepeatedTaskChanges()
    {
        await using var db = await CreateContextAsync();
        var task = await CreateTaskAsync(db);
        db.ExternalCalendarTaskSyncRequests.AddRange(
            CreateRequest(task.Id, DateTime.UtcNow.AddSeconds(-3)),
            CreateRequest(task.Id, DateTime.UtcNow.AddSeconds(-2)),
            CreateRequest(task.Id, DateTime.UtcNow.AddSeconds(-1)));
        await db.SaveChangesAsync();
        var coordinator = new RecordingCoordinator();
        var processor = CreateProcessor(db, coordinator);

        var processed = await processor.ProcessBatchAsync();

        Assert.Equal(1, processed);
        Assert.Equal([(task.Id, ExternalCalendarSyncCoordinator.CrmProvider)], coordinator.SyncedTasks);
        Assert.Empty(await db.ExternalCalendarTaskSyncRequests.AsNoTracking().ToListAsync());
    }

    [Fact]
    public async Task ProcessBatchAsync_QuarantinesUnexpectedOutcomeBeforeRetryingNewerWork()
    {
        await using var db = await CreateContextAsync();
        var task = await CreateTaskAsync(db);
        db.ExternalCalendarTaskSyncRequests.AddRange(
            CreateRequest(task.Id, DateTime.UtcNow.AddSeconds(-2)),
            CreateRequest(task.Id, DateTime.UtcNow.AddSeconds(-1)));
        await db.SaveChangesAsync();
        var processor = CreateProcessor(db, new RecordingCoordinator(throwOnSync: true));

        var processed = await processor.ProcessBatchAsync();

        Assert.Equal(1, processed);
        var request = await db.ExternalCalendarTaskSyncRequests.AsNoTracking()
            .SingleAsync(row => row.Status == ExternalCalendarTaskSyncRequestStatuses.UnknownOutcome);
        Assert.Equal(1, request.AttemptCount);
        Assert.NotNull(request.LastError);
        Assert.Equal(0, await processor.ProcessBatchAsync());
        Assert.Equal(2, await db.ExternalCalendarTaskSyncRequests.CountAsync());
    }

    [Theory]
    [InlineData(false, 1, "queued")]
    [InlineData(false, 5, "failed")]
    [InlineData(true, 1, "unknown-outcome")]
    public async Task ProcessBatchAsync_DistinguishesClaimRecoveryFromUncertainDispatch(
        bool dispatching, int attempts, string expectedStatus)
    {
        await using var db = await CreateContextAsync();
        var task = await CreateTaskAsync(db);
        var expired = CreateRequest(task.Id, DateTime.UtcNow.AddMinutes(-10));
        expired.Status = dispatching
            ? ExternalCalendarTaskSyncRequestStatuses.Dispatching : ExternalCalendarTaskSyncRequestStatuses.Claimed;
        expired.AttemptCount = attempts;
        db.ExternalCalendarTaskSyncRequests.Add(expired);
        await db.SaveChangesAsync();

        var coordinator = new RecordingCoordinator();
        var processor = CreateProcessor(db, coordinator);
        Assert.Equal(1, await processor.ProcessBatchAsync());
        var recovered = await db.ExternalCalendarTaskSyncRequests.AsNoTracking().SingleOrDefaultAsync();
        if (expectedStatus == "queued")
        {
            Assert.Null(recovered);
            Assert.Single(coordinator.SyncedTasks);
        }
        else
        {
            Assert.NotNull(recovered);
            Assert.Equal(expectedStatus, recovered.Status);
            Assert.Empty(coordinator.SyncedTasks);
        }
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ProcessBatchAsync_TwoWorkersDoNotDispatchOneRowTwice(bool expireWhileLive)
    {
        await using var shared = new SqliteConnection("DataSource=:memory:");
        await shared.OpenAsync();
        var options = new DbContextOptionsBuilder<PaymentContext>().UseSqlite(shared).Options;
        await using var firstDb = new PaymentContext(options);
        await using var secondDb = new PaymentContext(options);
        await firstDb.Database.EnsureCreatedAsync();
        var task = await CreateTaskAsync(firstDb);
        firstDb.ExternalCalendarTaskSyncRequests.Add(CreateRequest(task.Id, DateTime.UtcNow.AddSeconds(-1)));
        await firstDb.SaveChangesAsync();

        var entered = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var release = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var first = new RecordingCoordinator(onSync: async () => { entered.TrySetResult(); await release.Task; });
        var second = new RecordingCoordinator();
        var firstRun = CreateProcessor(firstDb, first).ProcessBatchAsync();
        try
        {
            await entered.Task.WaitAsync(TimeSpan.FromSeconds(10));
            if (expireWhileLive)
                await secondDb.ExternalCalendarTaskSyncRequests.ExecuteUpdateAsync(set => set
                    .SetProperty(row => row.NextAttemptAt, DateTime.UtcNow.AddSeconds(-1)));
            await CreateProcessor(secondDb, second).ProcessBatchAsync().WaitAsync(TimeSpan.FromSeconds(10));
        }
        finally
        {
            release.TrySetResult();
        }
        var error = await Record.ExceptionAsync(async () => await firstRun);
        Assert.True(second.SyncedTasks.Count == 0 && error is null,
            $"Worker dispatches: {first.SyncedTasks.Count}+{second.SyncedTasks.Count}; first completion: {error?.GetType().Name ?? "OK"}");
    }

    [Fact]
    public async Task ProcessBatchAsync_DoesNotAcknowledgeAChangedFenceOrNewerWork()
    {
        await using var db = await CreateContextAsync();
        var task = await CreateTaskAsync(db);
        var original = CreateRequest(task.Id, DateTime.UtcNow.AddSeconds(-1));
        db.ExternalCalendarTaskSyncRequests.Add(original);
        await db.SaveChangesAsync();

        var coordinator = new RecordingCoordinator(onSync: async () =>
        {
            await db.ExternalCalendarTaskSyncRequests.Where(row => row.Id == original.Id)
                .ExecuteUpdateAsync(set => set
                    .SetProperty(row => row.Status, ExternalCalendarTaskSyncRequestStatuses.UnknownOutcome)
                    .SetProperty(row => row.LastError, "synthetic lost ownership"));
            await new ExternalCalendarTaskSyncOutbox(db, new ExternalCalendarTaskSyncWakeSignal()).EnqueueAsync(task.Id);
        });
        Assert.Equal(0, await CreateProcessor(db, coordinator).ProcessBatchAsync());
        var requests = await db.ExternalCalendarTaskSyncRequests.AsNoTracking().OrderBy(row => row.Id).ToListAsync();
        Assert.Equal(2, requests.Count);
        Assert.Equal(ExternalCalendarTaskSyncRequestStatuses.UnknownOutcome, requests[0].Status);
        Assert.Equal(ExternalCalendarTaskSyncRequestStatuses.Queued, requests[1].Status);
    }

    private static ExternalCalendarTaskSyncOutboxProcessor CreateProcessor(
        PaymentContext db,
        IExternalCalendarSyncCoordinator coordinator)
        => new(
            db,
            coordinator,
            new ConfigurationBuilder().AddInMemoryCollection().Build(),
            NullLogger<ExternalCalendarTaskSyncOutboxProcessor>.Instance);

    private static ExternalCalendarTaskSyncRequest CreateRequest(int taskId, DateTime createdAt)
        => new()
        {
            TaskJournalItemId = taskId,
            SourceProvider = ExternalCalendarSyncCoordinator.CrmProvider,
            Status = ExternalCalendarTaskSyncRequestStatuses.Queued,
            NextAttemptAt = createdAt,
            CreatedAt = createdAt,
            UpdatedAt = createdAt,
        };

    private static async Task<PaymentContext> CreateContextAsync()
    {
        var connection = new SqliteConnection("DataSource=:memory:");
        await connection.OpenAsync();
        var db = new PaymentContext(new DbContextOptionsBuilder<PaymentContext>()
            .UseSqlite(connection)
            .Options);
        await db.Database.EnsureCreatedAsync();
        return db;
    }

    private static async Task<TaskJournalItem> CreateTaskAsync(PaymentContext db)
    {
        var task = new TaskJournalItem
        {
            ObjectName = "Внутренняя задача",
            Title = "Проверить очередь календаря",
            AuthorName = "Автор",
            AssigneeName = "Исполнитель",
            DueAt = DateTime.UtcNow.AddHours(1),
            Status = "new",
        };
        db.TaskJournalItems.Add(task);
        await db.SaveChangesAsync();
        return task;
    }

    private sealed class RecordingCoordinator(bool throwOnSync = false, Func<Task>? onSync = null) : IExternalCalendarSyncCoordinator
    {
        public List<(int TaskId, string SourceProvider)> SyncedTasks { get; } = [];

        public Task SyncTaskForConnectedUsersAsync(
            int taskId,
            string sourceProvider = ExternalCalendarSyncCoordinator.CrmProvider,
            CancellationToken cancellationToken = default)
        {
            SyncedTasks.Add((taskId, sourceProvider));
            return throwOnSync
                ? Task.FromException(new InvalidOperationException("Внешний календарь временно недоступен."))
                : onSync?.Invoke() ?? Task.CompletedTask;
        }

        public Task DeleteTaskForConnectedUsersAsync(int taskId, string sourceProvider = "crm", CancellationToken cancellationToken = default)
            => Task.CompletedTask;

        public Task CleanupDeletedUserAsync(int userId, int actorUserId, CancellationToken cancellationToken = default)
            => Task.CompletedTask;

        public Task HandleUserAccessRevokedAsync(int userId, int actorUserId, CancellationToken cancellationToken = default)
            => Task.CompletedTask;
    }
}
