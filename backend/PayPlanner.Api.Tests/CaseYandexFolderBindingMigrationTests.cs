using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed class CaseYandexFolderBindingMigrationTests(PostgreSqlMigratedTemplate postgresTemplate, SqliteMigratedTemplate sqliteTemplate)
    : IClassFixture<PostgreSqlMigratedTemplate>, IClassFixture<SqliteMigratedTemplate>
{
    [Theory]
    [InlineData(false, false)]
    [InlineData(false, true)]
    [InlineData(true, false)]
    [InlineData(true, true)]
    public async Task MigrationKeepsOldCasesUnboundAndProtectsBindingVersion(bool postgres, bool upgrade)
    {
        if (postgres) Assert.False(string.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable("PAYPLANNER_TEST_POSTGRES")));
        await using var pgLease = postgres ? await postgresTemplate.CreateDatabaseAsync("pp_case_yandex_") : null;
        await using var sqliteLease = postgres ? null : await sqliteTemplate.CreateDatabaseAsync();
        await using var db = CreateContext();
        var migrations = db.Database.GetMigrations().ToArray();
        var folderMigration = Assert.Single(migrations, name => name.Contains("AddCaseYandexFolderBindings", StringComparison.Ordinal));
        var migrator = db.GetService<IMigrator>();
        if (upgrade) await migrator.MigrateAsync(migrations.TakeWhile(name => name != folderMigration).Last());

        var caseItem = new ClientCase { Client = new Client { Name = "Синтетический клиент" }, Title = "Существующее дело" };
        await using var previousSchema = upgrade ? HistoricalAuditSeed.Open(db) : null;
        var seed = previousSchema ?? db;
        seed.ClientCases.Add(caseItem);
        await seed.SaveChangesAsync();

        await migrator.MigrateAsync();
        Assert.Contains(folderMigration, await db.Database.GetAppliedMigrationsAsync());
        Assert.False(db.Database.HasPendingModelChanges());
        Assert.Equal(caseItem.Title, (await db.ClientCases.AsNoTracking().SingleAsync(item => item.Id == caseItem.Id)).Title);
        Assert.Empty(await db.CaseYandexFolderBindings.AsNoTracking().ToListAsync());

        var binding = new CaseYandexFolderBinding
        {
            ClientCaseId = caseItem.Id,
            ConnectionId = "synthetic-connection",
            AccountUid = "39284461",
            FolderPath = "disk:/Work/ExistingFolder",
            Version = Guid.NewGuid(),
        };
        db.CaseYandexFolderBindings.Add(binding);
        await db.SaveChangesAsync();

        await using var stale = CreateContext();
        var prior = await stale.CaseYandexFolderBindings.SingleAsync(item => item.ClientCaseId == caseItem.Id);
        Assert.Equal(binding.Version, prior.Version);
        binding.Version = Guid.NewGuid();
        await db.SaveChangesAsync();
        prior.Version = Guid.NewGuid();
        await Assert.ThrowsAsync<DbUpdateConcurrencyException>(() => stale.SaveChangesAsync());

        PaymentContext CreateContext() => postgres
            ? new PostgreSqlPaymentContext(new DbContextOptionsBuilder<PostgreSqlPaymentContext>().UseNpgsql(pgLease!.ConnectionString).Options)
            : new PaymentContext(new DbContextOptionsBuilder<PaymentContext>().UseSqlite(sqliteLease!.Connection).UsePayPlannerSqliteMigrations().Options);
    }
}
