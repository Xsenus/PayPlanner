using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed class ContractTerminationFinalActSignatureMigrationTests(PostgreSqlMigratedTemplate template) : IClassFixture<PostgreSqlMigratedTemplate>
{
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task UpgradeRetainsClosedProcessAndRollbackPreservesSignedEvidence(bool postgres)
    {
        await using var database = postgres ? await template.CreateDatabaseAsync("pp_final_signature_migration_") : null;
        await using var sqlite = postgres ? null : new SqliteConnection("Data Source=:memory:");
        if (sqlite is not null) await sqlite.OpenAsync();
        await using PaymentContext db = postgres
            ? new PostgreSqlPaymentContext(new DbContextOptionsBuilder<PostgreSqlPaymentContext>().UseNpgsql(database!.ConnectionString).Options)
            : new PaymentContext(new DbContextOptionsBuilder<PaymentContext>().UseSqlite(sqlite!).UsePayPlannerSqliteMigrations().Options);
        var previous = postgres ? "20261201204531_AllowScopedCancelledInvoiceAdvancePostgres" : "20261201204523_AllowScopedCancelledInvoiceAdvance";
        await db.Database.MigrateAsync(previous);
        var company = new LegalEntity { ShortName = "Синтетический продавец" };
        var client = new Client { Name = "Синтетический клиент" };
        var contract = new Contract { Number = "SYN-FINAL-ACT-SIGNED", Date = new DateTime(2026, 6, 1), Status = ContractStatus.Terminated };
        await using var seed = HistoricalAuditSeed.Open(db);
        seed.AddRange(company, client, contract);
        await seed.SaveChangesAsync();
        var process = new ContractTerminationProcess
        {
            Id = Guid.NewGuid(),
            Version = Guid.NewGuid(),
            ContractId = contract.Id,
            CompletedAtUtc = DateTime.UnixEpoch.AddDays(1),
            CreatedAtUtc = DateTime.UnixEpoch,
            UpdatedAtUtc = DateTime.UnixEpoch,
        };
        await TerminationEvidenceTestData.InsertLegacyProcessAsync(seed, process);
        var proof = await TerminationEvidenceTestData.AddDocumentAsync(seed, contract.Id);
        await db.Database.MigrateAsync();
        Assert.False(db.Database.HasPendingModelChanges());
        Assert.Equal(process.Id, await db.ContractTerminationProcesses.Select(item => item.Id).SingleAsync());
        Assert.Empty(await db.ContractTerminationFinalActSignatures.ToArrayAsync());
        db.Add(new ContractTerminationFinalActSignature
        {
            ProcessId = process.Id,
            CompanyId = company.Id,
            ClientId = client.Id,
            ContentSha256 = new string('A', 64),
            CaseId = proof.ClientCaseId,
            SignedDocumentId = proof.Id,
            SignedDocumentVersion = proof.Version,
            RecordedAtUtc = DateTime.UnixEpoch.AddDays(2),
            RecordedByUserId = 1,
        });
        await db.SaveChangesAsync();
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
        Assert.Equal(proof.Id, await db.ContractTerminationFinalActSignatures.Select(item => item.SignedDocumentId).SingleAsync());
    }
}
