using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed class ContractTerminationProcessMigrationTests(PostgreSqlMigratedTemplate template) : IClassFixture<PostgreSqlMigratedTemplate>
{
    [Theory]
    [InlineData(false, false)]
    [InlineData(false, true)]
    [InlineData(true, false)]
    [InlineData(true, true)]
    public async Task CleanAndUpgradeEnforceOneActiveDraftAndPreserveHistory(bool postgres, bool upgrade)
    {
        await using var database = postgres ? await template.CreateDatabaseAsync("pp_term_process_migration_") : null;
        await using var sqlite = postgres ? null : new SqliteConnection("Data Source=:memory:");
        if (sqlite is not null) await sqlite.OpenAsync();
        await using PaymentContext db = postgres
            ? new PostgreSqlPaymentContext(new DbContextOptionsBuilder<PostgreSqlPaymentContext>().UseNpgsql(database!.ConnectionString).Options)
            : new PaymentContext(new DbContextOptionsBuilder<PaymentContext>().UseSqlite(sqlite!).UsePayPlannerSqliteMigrations().Options);
        var previous = postgres ? "20261111140010_AddActAnnualNumberingPostgreSql" : "20261111140000_AddActAnnualNumbering";
        if (upgrade) await db.Database.MigrateAsync(previous);
        else await db.Database.MigrateAsync();

        var contract = new Contract
        {
            Number = "SYN-TERM-PROCESS",
            Date = new DateTime(2026, 5, 1),
            Status = ContractStatus.Concluded,
            Amount = 100_000m,
        };
        db.Contracts.Add(contract);
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        if (upgrade) await db.Database.MigrateAsync();

        Assert.False(db.Database.HasPendingModelChanges());
        var preserved = await db.Contracts.AsNoTracking().SingleAsync(item => item.Id == contract.Id);
        Assert.Equal(ContractStatus.Concluded, preserved.Status);
        Assert.Equal(100_000m, preserved.Amount);
        Assert.Empty(await db.ContractTerminationProcesses.ToArrayAsync());

        var first = Draft(contract.Id, "Условия первого черновика");
        db.Add(first);
        await db.SaveChangesAsync();
        db.Add(Draft(contract.Id, "Дубликат активного черновика"));
        await Assert.ThrowsAsync<DbUpdateException>(() => db.SaveChangesAsync());
        db.ChangeTracker.Clear();

        var completed = await db.ContractTerminationProcesses.SingleAsync();
        completed.CompletedAtUtc = DateTime.UnixEpoch.AddDays(1);
        await db.SaveChangesAsync();
        db.Add(Draft(contract.Id, "Новый черновик после завершения"));
        await db.SaveChangesAsync();
        if (postgres)
        {
            var error = await Assert.ThrowsAsync<PostgresException>(() => db.Database.MigrateAsync(previous));
            Assert.Equal(PostgresErrorCodes.CheckViolation, error.SqlState);
        }
        else
        {
            var error = await Assert.ThrowsAsync<SqliteException>(() => db.Database.MigrateAsync(previous));
            Assert.Equal(19, error.SqliteErrorCode);
        }
        db.ChangeTracker.Clear();
        Assert.False(db.Database.HasPendingModelChanges());
        var rows = await db.ContractTerminationProcesses.AsNoTracking().ToArrayAsync();
        Assert.Equal(2, rows.Length);
        Assert.Equal(first.Id, Assert.Single(rows, row => row.CompletedAtUtc.HasValue).Id);
        Assert.Equal("Новый черновик после завершения", Assert.Single(rows, row => row.CompletedAtUtc == null).Terms);
    }

    private static ContractTerminationProcess Draft(int contractId, string terms)
        => new()
        {
            Id = Guid.NewGuid(),
            Version = Guid.NewGuid(),
            ContractId = contractId,
            Terms = terms,
            SourceSnapshotJson = "{}",
            CreatedAtUtc = DateTime.UnixEpoch,
            UpdatedAtUtc = DateTime.UnixEpoch,
        };
}
