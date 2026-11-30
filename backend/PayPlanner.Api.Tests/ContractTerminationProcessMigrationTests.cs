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

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task WrittenConfirmationUpgradeRetainsExistingDraftAndProtectsItsDocument(bool postgres)
    {
        await using var database = postgres ? await template.CreateDatabaseAsync("pp_term_evidence_migration_") : null;
        await using var sqlite = postgres ? null : new SqliteConnection("Data Source=:memory:");
        if (sqlite is not null) await sqlite.OpenAsync();
        await using PaymentContext db = postgres
            ? new PostgreSqlPaymentContext(new DbContextOptionsBuilder<PostgreSqlPaymentContext>().UseNpgsql(database!.ConnectionString).Options)
            : new PaymentContext(new DbContextOptionsBuilder<PaymentContext>().UseSqlite(sqlite!).UsePayPlannerSqliteMigrations().Options);
        var previous = postgres ? "20261130180407_AddContractTerminationProcessesPostgreSql" : "20261130180400_AddContractTerminationProcesses";
        // Seed a real previous-schema draft without referencing the new columns.
        await db.Database.MigrateAsync(previous);
        var contract = new Contract { Number = "SYN-EVIDENCE-MIGRATION", Date = new DateTime(2026, 5, 1) };
        db.Add(contract);
        await db.SaveChangesAsync();
        var draftId = Guid.NewGuid();
        await db.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO "ContractTerminationProcesses"
                ("Id", "ContractId", "Version", "Step", "Terms", "SourceSnapshotJson", "CreatedAtUtc", "UpdatedAtUtc")
            VALUES ({draftId}, {contract.Id}, {Guid.NewGuid()}, {"Conditions"}, {"Прежние условия"}, {"{}"}, '1970-01-01 00:00:00', '1970-01-01 00:00:00')
            """);
        await db.Database.MigrateAsync();
        var draft = await db.ContractTerminationProcesses.SingleAsync(item => item.Id == draftId);
        Assert.Equal("Прежние условия", draft.Terms);
        Assert.Null(draft.ConfirmationDocumentId);
        Assert.Null(draft.InstallmentDecisionPlanJson);
        var evidence = await TerminationEvidenceTestData.AddDocumentAsync(db, contract.Id);
        draft.ConfirmationDocumentId = evidence.Id;
        draft.ConfirmationCaseId = evidence.ClientCaseId;
        draft.ConfirmationDocumentVersion = evidence.Version;
        const string plan = """{"Source":"synthetic","Decisions":[{"PaymentId":42,"Action":"Suspend"}]}""";
        draft.InstallmentDecisionPlanJson = plan;
        var pause = new InvoiceInstallmentSuspension
        {
            Id = Guid.NewGuid(),
            InvoiceId = 72,
            RepresentativePaymentId = 42,
            ContractId = contract.Id,
            ProcessId = draft.Id,
            SuspendedAtUtc = DateTime.UnixEpoch,
        };
        db.InvoiceInstallmentSuspensions.Add(pause);
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        if (postgres)
        {
            var deletion = await Assert.ThrowsAsync<PostgresException>(() =>
                db.ClientCaseDocuments.Where(item => item.Id == evidence.Id).ExecuteDeleteAsync());
            Assert.Equal(PostgresErrorCodes.ForeignKeyViolation, deletion.SqlState);
            var revert = await Assert.ThrowsAsync<PostgresException>(() => db.Database.MigrateAsync(previous));
            Assert.Equal(PostgresErrorCodes.CheckViolation, revert.SqlState);
        }
        else
        {
            var deletion = await Assert.ThrowsAsync<SqliteException>(() =>
                db.ClientCaseDocuments.Where(item => item.Id == evidence.Id).ExecuteDeleteAsync());
            Assert.Equal(19, deletion.SqliteErrorCode);
            var revert = await Assert.ThrowsAsync<SqliteException>(() => db.Database.MigrateAsync(previous));
            Assert.Equal(19, revert.SqliteErrorCode);
        }
        Assert.False(db.Database.HasPendingModelChanges());
        var retained = await db.ContractTerminationProcesses.AsNoTracking().SingleAsync();
        Assert.Equal(evidence.Id, retained.ConfirmationDocumentId);
        Assert.Equal(plan, retained.InstallmentDecisionPlanJson);
        Assert.Equal(pause.Id, (await db.InvoiceInstallmentSuspensions.AsNoTracking().SingleAsync()).Id);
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
