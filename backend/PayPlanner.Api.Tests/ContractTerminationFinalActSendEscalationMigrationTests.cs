using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed class ContractTerminationFinalActSendEscalationMigrationTests(PostgreSqlMigratedTemplate template)
    : IClassFixture<PostgreSqlMigratedTemplate>
{
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task UpgradeKeepsExistingTasksAndRollbackProtectsRecordedEscalation(bool postgres)
    {
        await using var database = postgres ? await template.CreateDatabaseAsync("pp_final_act_send_control_") : null;
        await using var sqlite = postgres ? null : new SqliteConnection("Data Source=:memory:");
        if (sqlite is not null) await sqlite.OpenAsync();
        await using PaymentContext db = postgres
            ? new PostgreSqlPaymentContext(new DbContextOptionsBuilder<PostgreSqlPaymentContext>().UseNpgsql(database!.ConnectionString).Options)
            : new PaymentContext(new DbContextOptionsBuilder<PaymentContext>().UseSqlite(sqlite!).UsePayPlannerSqliteMigrations().Options);
        var previous = postgres ? "20261201220403_TrackTerminationFinalActSignatureDeadlinePostgres" : "20261201220355_TrackTerminationFinalActSignatureDeadline";
        await db.Database.MigrateAsync(previous);
        var completed = DateTime.UnixEpoch.AddDays(1);
        var contract = new Contract { Number = "SYN-FINAL-ACT-SEND-CONTROL", Date = DateTime.UnixEpoch, Status = ContractStatus.Terminated };
        var send = new TaskJournalItem { Title = "Синтетическая отправка", DueAt = completed.AddDays(1) };
        db.Add(contract);
        await db.SaveChangesAsync();
        await TaskMigrationTestData.InsertHistoricalTaskAsync(db, send);
        var process = new ContractTerminationProcess
        {
            Id = Guid.NewGuid(),
            Version = Guid.NewGuid(),
            ContractId = contract.Id,
            CompletedAtUtc = completed,
            FinalActSendDueAtUtc = send.DueAt,
            CreatedAtUtc = completed,
            UpdatedAtUtc = completed,
        };
        db.Add(process);
        await db.SaveChangesAsync();
        await db.Database.MigrateAsync();
        Assert.False(db.Database.HasPendingModelChanges());
        Assert.Empty(await db.ContractTerminationFinalActSendEscalations.ToArrayAsync());
        await db.Database.MigrateAsync(previous);
        await db.Database.MigrateAsync();
        Assert.Equal(send.Id, await db.TaskJournalItems.Select(item => item.Id).SingleAsync());
        Assert.Equal(send.DueAt, await db.ContractTerminationProcesses.Select(item => item.FinalActSendDueAtUtc).SingleAsync());

        var control = new ContractTerminationFinalActSendEscalation
        {
            ProcessId = process.Id,
            SendTaskId = send.Id,
            ReviewTask = new TaskJournalItem { Title = "Синтетическая просрочка", DueAt = send.DueAt.AddDays(7) },
        };
        db.Add(control);
        await db.SaveChangesAsync();
        await Assert.ThrowsAnyAsync<System.Data.Common.DbException>(() =>
            db.TaskJournalItems.Where(item => item.Id == send.Id || item.Id == control.ReviewTaskId).ExecuteDeleteAsync());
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
        Assert.Equal(control.ReviewTaskId, await db.ContractTerminationFinalActSendEscalations.Select(item => item.ReviewTaskId).SingleAsync());
    }
}
