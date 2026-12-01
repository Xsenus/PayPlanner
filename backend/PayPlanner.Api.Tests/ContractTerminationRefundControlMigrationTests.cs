using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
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
        var refund = await TerminationRefundTestData.PrepareAsync(db, new TaskJournalItem
        {
            Title = "Синтетический возврат",
            DueAt = DateTime.UnixEpoch,
        }, legacyProcess: true);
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
        var control = new TaskJournalItem { Title = "Синтетический контроль", DueAt = DateTime.UnixEpoch };
        upgraded.EscalationTask = control;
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
