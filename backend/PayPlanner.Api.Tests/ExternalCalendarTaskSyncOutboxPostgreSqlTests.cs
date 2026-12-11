using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using PayPlanner.Api.Data;
using PayPlanner.Api.Services;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed class ExternalCalendarTaskSyncOutboxPostgreSqlTests(PostgreSqlMigratedTemplate databases)
    : IClassFixture<PostgreSqlMigratedTemplate>
{
    [Fact]
    public async Task ProcessBatchAsync_DoesNotTakeOverExpiredClaimWhileFirstSessionIsLive()
    {
        await using var lease = await databases.CreateDatabaseAsync("pp_calendar_outbox_");
        var options = new DbContextOptionsBuilder<PostgreSqlPaymentContext>().UseNpgsql(lease.ConnectionString).Options;
        await using var firstDb = new PostgreSqlPaymentContext(options, useObjectAuditModel: false);
        await using var secondDb = new PostgreSqlPaymentContext(options, useObjectAuditModel: false);
        var task = new PayPlanner.Api.Models.TaskJournalItem
        {
            ObjectName = "Test",
            Title = "Calendar outbox claim",
            AuthorName = "Test",
            AssigneeName = "Test",
            DueAt = DateTime.UtcNow.AddHours(1),
            Status = "new",
        };
        firstDb.TaskJournalItems.Add(task);
        await firstDb.SaveChangesAsync();

        var entered = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var release = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var first = new Coordinator(async () =>
        {
            entered.TrySetResult();
            await release.Task.WaitAsync(TimeSpan.FromSeconds(15));
        });
        var second = new Coordinator();
        var outbox = new ExternalCalendarTaskSyncOutbox(firstDb, new ExternalCalendarTaskSyncWakeSignal());
        await outbox.EnqueueAsync(task.Id);
        var firstRun = Processor(firstDb, first).ProcessBatchAsync();
        try
        {
            await entered.Task.WaitAsync(TimeSpan.FromSeconds(10));
            var expiresAt = DateTime.UtcNow.AddSeconds(-1);
            await secondDb.ExternalCalendarTaskSyncRequests.Where(row => row.TaskJournalItemId == task.Id)
                .ExecuteUpdateAsync(set => set.SetProperty(row => row.NextAttemptAt, expiresAt));

            Assert.Equal(0, await Processor(secondDb, second).ProcessBatchAsync().WaitAsync(TimeSpan.FromSeconds(10)));
            Assert.Equal(0, second.Calls);
        }
        finally
        {
            release.TrySetResult();
            await firstRun;
        }

        Assert.Equal(1, first.Calls);
        Assert.Empty(await secondDb.ExternalCalendarTaskSyncRequests.AsNoTracking().ToListAsync());
        await outbox.EnqueueAsync(task.Id);
        Assert.Equal(1, await Processor(secondDb, second).ProcessBatchAsync());
        Assert.Equal(1, second.Calls);
    }

    private static ExternalCalendarTaskSyncOutboxProcessor Processor(PaymentContext db, Coordinator coordinator) =>
        new(db, coordinator, new ConfigurationBuilder().AddInMemoryCollection().Build(),
            NullLogger<ExternalCalendarTaskSyncOutboxProcessor>.Instance);

    private sealed class Coordinator(Func<Task>? callback = null) : IExternalCalendarSyncCoordinator
    {
        public int Calls { get; private set; }

        public Task SyncTaskForConnectedUsersAsync(int taskId, string sourceProvider = "crm", CancellationToken cancellationToken = default)
        {
            Calls++;
            return callback?.Invoke() ?? Task.CompletedTask;
        }

        public Task DeleteTaskForConnectedUsersAsync(int taskId, string sourceProvider = "crm", CancellationToken cancellationToken = default)
            => Task.CompletedTask;

        public Task CleanupDeletedUserAsync(int userId, int actorUserId, CancellationToken cancellationToken = default)
            => Task.CompletedTask;

        public Task HandleUserAccessRevokedAsync(int userId, int actorUserId, CancellationToken cancellationToken = default)
            => Task.CompletedTask;
    }
}
