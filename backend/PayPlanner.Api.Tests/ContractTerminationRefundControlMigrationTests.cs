using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services.Clients;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed class ContractTerminationRefundControlMigrationTests(PostgreSqlMigratedTemplate template) : IClassFixture<PostgreSqlMigratedTemplate>
{
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task UpgradePreservesExistingRefundAndRollbackRetainsRegisteredControlTask(bool postgres)
    {
        await using var database = postgres ? await template.CreateDatabaseAsync("pp_refund_control_migration_") : null;
        await using var sqlite = postgres ? null : new SqliteConnection("Data Source=:memory:");
        if (sqlite is not null) await sqlite.OpenAsync();
        await using PaymentContext db = postgres
            ? new PostgreSqlPaymentContext(new DbContextOptionsBuilder<PostgreSqlPaymentContext>().UseNpgsql(database!.ConnectionString).Options)
            : new PaymentContext(new DbContextOptionsBuilder<PaymentContext>().UseSqlite(sqlite!).UsePayPlannerSqliteMigrations().Options);
        var previous = postgres ? "20261201210502_RecordTerminationFinalActSignaturePostgres" : "20261201210454_RecordTerminationFinalActSignature";
        await db.Database.MigrateAsync(previous);
        await using var seed = HistoricalAuditSeed.Open(db);
        const int actorId = 641;
        await TerminationEvidenceTestData.EnableCaseAccessAsync(seed, actorId);
        var now = DateTime.UtcNow;
        var refundTask = new TaskJournalItem
        {
            Title = "Синтетический возврат",
            AssigneeUserId = actorId,
            DueAt = now.AddDays(10),
        };
        await TaskMigrationTestData.InsertHistoricalTaskAsync(seed, refundTask);
        var refund = await TerminationRefundTestData.PrepareAsync(seed, refundTask, legacyProcess: true);
        refund.RequestedAtUtc = now;
        await db.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO "ContractTerminationRefunds" (
                "ProcessId", "ReconciliationVersionId", "ClosingDocumentId", "ClosingDocumentVersion",
                "DetailsDocumentId", "DetailsDocumentVersion", "CompanyId", "MoneyAccountId", "RecipientAccountKey",
                "RecipientAccountTail", "RecipientName", "AmountMinor", "Purpose", "RefundTaskId", "RequestedAtUtc")
            VALUES ({refund.ProcessId}, {refund.ReconciliationVersionId}, {refund.ClosingDocumentId}, {refund.ClosingDocumentVersion},
                {refund.DetailsDocumentId}, {refund.DetailsDocumentVersion}, {refund.CompanyId}, {refund.MoneyAccountId},
                {refund.RecipientAccountKey}, {refund.RecipientAccountTail}, {refund.RecipientName}, {refund.AmountMinor},
                {refund.Purpose}, {refund.RefundTaskId}, {refund.RequestedAtUtc})
            """);
        await db.Database.MigrateAsync();
        Assert.False(db.Database.HasPendingModelChanges());
        var upgraded = await db.ContractTerminationRefunds.SingleAsync();
        Assert.Equal(refund.ProcessId, upgraded.ProcessId);
        Assert.Equal(refund.AmountMinor, upgraded.AmountMinor);
        Assert.Equal(refund.RefundTaskId, upgraded.RefundTaskId);
        Assert.Null(upgraded.EscalationTaskId);
        Assert.Empty(await db.ContractTerminationRefundOrders.ToArrayAsync());
        Assert.True((await TerminationRefundControl.SyncAsync(db, now, 0, default)).Changed);
        Assert.False((await TerminationRefundControl.SyncAsync(db, now, 0, default)).Changed);
        var order = await db.ContractTerminationRefundOrders.Include(item => item.Task).SingleAsync();
        Assert.Equal(upgraded.ProcessId, order.ProcessId);
        Assert.Equal(actorId, order.Task.AssigneeUserId);
        Assert.NotEqual(upgraded.RefundTaskId, order.TaskId);
        Assert.Null(order.Number);
        await Assert.ThrowsAnyAsync<System.Data.Common.DbException>(() => db.ContractTerminationRefundOrders
            .ExecuteUpdateAsync(set => set.SetProperty(item => item.Number, "0001")));
        var beforeOrderEscalation = postgres ? "20261201230331_PrepareTerminationRefundOrderPostgres" : "20261201230321_PrepareTerminationRefundOrder";
        await db.Database.MigrateAsync(beforeOrderEscalation);
        var registeredOn = DateOnly.FromDateTime(now);
        await db.Database.ExecuteSqlInterpolatedAsync($"""
            UPDATE "ContractTerminationRefundOrders" SET
                "Number" = '0001', "OrderDate" = {registeredOn}, "RecordedAtUtc" = {now}, "RecordedByUserId" = {actorId}
            WHERE "ProcessId" = {refund.ProcessId}
            """);
        await db.Database.MigrateAsync();
        db.ChangeTracker.Clear();
        var savedOrder = await db.ContractTerminationRefundOrders.SingleAsync();
        Assert.Equal(order.TaskId, savedOrder.TaskId);
        Assert.Equal("0001", savedOrder.Number);
        Assert.Equal(registeredOn, savedOrder.OrderDate);
        Assert.Null(savedOrder.EscalationTaskId);
        // A completed review retains its association after an order is registered.
        var preparationReview = new TaskJournalItem { Title = "Синтетическая проверка поручения", DueAt = now, Status = "done" };
        savedOrder.EscalationTask = preparationReview;
        await db.SaveChangesAsync();
        await Assert.ThrowsAnyAsync<System.Data.Common.DbException>(() =>
            db.TaskJournalItems.Where(item => item.Id == preparationReview.Id).ExecuteDeleteAsync());
        if (postgres)
        {
            var rollback = await Assert.ThrowsAsync<PostgresException>(() => db.Database.MigrateAsync(beforeOrderEscalation));
            Assert.Equal(PostgresErrorCodes.CheckViolation, rollback.SqlState);
        }
        else
        {
            var rollback = await Assert.ThrowsAsync<SqliteException>(() => db.Database.MigrateAsync(beforeOrderEscalation));
            Assert.True(rollback.SqliteErrorCode == 19, rollback.Message);
        }
        Assert.Equal(preparationReview.Id, await db.ContractTerminationRefundOrders.Select(item => item.EscalationTaskId).SingleAsync());
        await db.ContractTerminationRefundOrders.ExecuteUpdateAsync(set => set.SetProperty(item => item.EscalationTaskId, (int?)null));
        var beforeOrder = postgres ? "20261201223912_TrackFinalActSendEscalationPostgres" : "20261201223904_TrackFinalActSendEscalation";
        if (postgres)
        {
            var rollback = await Assert.ThrowsAsync<PostgresException>(() => db.Database.MigrateAsync(beforeOrder));
            Assert.Equal(PostgresErrorCodes.CheckViolation, rollback.SqlState);
        }
        else
        {
            var rollback = await Assert.ThrowsAsync<SqliteException>(() => db.Database.MigrateAsync(beforeOrder));
            Assert.True(rollback.SqliteErrorCode == 19, rollback.Message);
        }
        Assert.Equal(order.TaskId, await db.ContractTerminationRefundOrders.Select(item => item.TaskId).SingleAsync());
        // Remove only this synthetic registration to exercise the earlier rollback separately.
        await db.ContractTerminationRefundOrders.ExecuteDeleteAsync();
        db.ChangeTracker.Clear();
        // SQLite may already have removed columns from later migrations before the guarded Down failed.
        await db.Database.MigrateAsync();
        var control = new TaskJournalItem { Title = "Синтетический контроль", DueAt = DateTime.UnixEpoch };
        (await db.ContractTerminationRefunds.SingleAsync()).EscalationTask = control;
        await db.SaveChangesAsync();
        await Assert.ThrowsAnyAsync<System.Data.Common.DbException>(() =>
            db.TaskJournalItems.Where(item => item.Id == control.Id).ExecuteDeleteAsync());
        if (postgres)
        {
            var rollback = await Assert.ThrowsAsync<PostgresException>(() => db.Database.MigrateAsync(previous));
            Assert.Equal(PostgresErrorCodes.CheckViolation, rollback.SqlState);
        }
        else
        {
            var rollback = await Assert.ThrowsAsync<SqliteException>(() => db.Database.MigrateAsync(previous));
            Assert.True(rollback.SqliteErrorCode == 19, rollback.Message);
        }
        Assert.Equal(control.Id, await db.ContractTerminationRefunds.Select(item => item.EscalationTaskId).SingleAsync());
    }
}
