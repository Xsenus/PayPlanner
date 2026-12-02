using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed class ScopedCancelledInvoiceAdvanceMigrationTests(PostgreSqlMigratedTemplate template) : IClassFixture<PostgreSqlMigratedTemplate>
{
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task UpgradePreservesExistingLedgerAndOnlyAllowsCompanyScopedCancellationCredits(bool postgres)
    {
        await using var database = postgres ? await template.CreateDatabaseAsync("pp_scoped_advance_migration_") : null;
        await using var sqlite = postgres ? null : new SqliteConnection("Data Source=:memory:");
        if (sqlite is not null) await sqlite.OpenAsync();
        await using PaymentContext db = postgres
            ? new PostgreSqlPaymentContext(new DbContextOptionsBuilder<PostgreSqlPaymentContext>().UseNpgsql(database!.ConnectionString).Options)
            : new PaymentContext(new DbContextOptionsBuilder<PaymentContext>().UseSqlite(sqlite!).UsePayPlannerSqliteMigrations().Options);
        var previous = postgres ? "20261201200722_RecordTerminationFinalActDeliveryPostgres" : "20261201200715_RecordTerminationFinalActDelivery";
        await db.Database.MigrateAsync(previous);
        var company = new LegalEntity { ShortName = "Синтетический продавец" };
        var client = new Client { Name = "Синтетический контрагент" };
        db.AddRange(company, client);
        await db.SaveChangesAsync();
        var original = Entry("historical-advance", null, ClientBalanceDirection.Credit);
        db.Add(original);
        await db.SaveChangesAsync();
        if (!postgres)
        {
            await db.Database.ExecuteSqlRawAsync("""UPDATE sqlite_sequence SET seq = 500 WHERE name = 'ClientBalanceTransactions'""");
        }

        await db.Database.MigrateAsync();
        Assert.False(db.Database.HasPendingModelChanges());
        Assert.Equal(original.Id, await db.ClientBalanceTransactions.Select(item => item.Id).SingleAsync());
        var restored = Entry("restored-advance", company.Id, ClientBalanceDirection.Credit);
        db.Add(restored);
        await db.SaveChangesAsync();
        if (!postgres) Assert.True(restored.Id > 500);
        db.Add(Entry("invalid-debit", company.Id, ClientBalanceDirection.Debit));
        await Assert.ThrowsAsync<DbUpdateException>(() => db.SaveChangesAsync());
        db.ChangeTracker.Clear();
        if (postgres)
        {
            var rollback = await Assert.ThrowsAsync<PostgresException>(() => db.Database.MigrateAsync(previous));
            Assert.Equal(PostgresErrorCodes.CheckViolation, rollback.SqlState);
        }
        else
        {
            var rollback = await Assert.ThrowsAsync<SqliteException>(() => db.Database.MigrateAsync(previous));
            Assert.Equal(19, rollback.SqliteErrorCode);
        }
        Assert.Equal(2, await db.ClientBalanceTransactions.CountAsync());
        Assert.Equal(company.Id, await db.ClientBalanceTransactions.Where(item => item.Id == restored.Id).Select(item => item.SellerCompanyId).SingleAsync());

        ClientBalanceTransaction Entry(string key, int? sellerId, ClientBalanceDirection direction) => new()
        {
            ClientId = client.Id,
            Amount = 100.25m,
            Type = ClientBalanceTransactionType.AdvanceFromCancelledInvoice,
            Direction = direction,
            SellerCompanyId = sellerId,
            Description = "Синтетическая запись",
            ExternalKey = key,
            CreatedAt = DateTime.UnixEpoch,
        };
    }
}
