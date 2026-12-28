using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Npgsql;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using Xunit;

namespace PayPlanner.Api.Tests;

public class PaymentContractCorrectionMigrationTests(PostgreSqlMigratedTemplate databases)
    : IClassFixture<PostgreSqlMigratedTemplate>
{
    [Fact]
    public async Task PostgreSql_EnforcesBothReviewsOnMigratedSchemaAndRecreatesTheirTables()
    {
        await using var lease = await databases.CreateDatabaseAsync("pp_invoice_review_");
        await using var db = new PostgreSqlPaymentContext(new DbContextOptionsBuilder<PostgreSqlPaymentContext>()
            .UseNpgsql(lease.ConnectionString).Options);
        lease.AssertUsesValidatedModel(db);
        var ids = db.Database.GetMigrations().ToList();
        var payment = ids.Single(name => name.EndsWith("_AddPaymentContractCorrectionsPostgreSql", StringComparison.Ordinal));
        var service = ids.Single(name => name.EndsWith("_AddInvoiceServiceChangesPostgreSql", StringComparison.Ordinal));
        var before = ids.TakeWhile(id => id != payment).Last();
        var migrator = db.GetService<IMigrator>();

        await VerifyPaymentReviewAsync(db);
        await VerifyServiceReviewAsync(db);
        await VerifyReceiptServiceAsync(db);
        db.ChangeTracker.Clear();
        await migrator.MigrateAsync(payment);
        Assert.DoesNotContain(service, await db.Database.GetAppliedMigrationsAsync());
        Assert.Equal(2, await db.PaymentContractCorrections.CountAsync());
        await migrator.MigrateAsync(before);
        Assert.DoesNotContain(payment, await db.Database.GetAppliedMigrationsAsync());
        await db.Database.MigrateAsync();
        Assert.Empty(await db.Database.GetPendingMigrationsAsync());
        Assert.Empty(await db.PaymentContractCorrections.AsNoTracking().ToListAsync());
        Assert.Empty(await db.InvoiceServiceChanges.AsNoTracking().ToListAsync());
        Assert.Empty(await db.PaymentServiceCorrections.AsNoTracking().ToListAsync());
    }

    [Fact]
    public async Task Sqlite_PaymentServiceReview_MigrateRevertAndReapply()
    {
        await using var connection = new SqliteConnection("Data Source=:memory:");
        await connection.OpenAsync();
        await using var db = new PaymentContext(new DbContextOptionsBuilder<PaymentContext>()
            .UseSqlite(connection).UsePayPlannerSqliteMigrations().Options);
        Assert.False(db.Database.HasPendingModelChanges());
        var ids = db.Database.GetMigrations().ToList();
        var step = ids.Single(name => name.EndsWith("_AddPaymentServiceCorrections", StringComparison.Ordinal));
        var previous = ids.TakeWhile(id => id != step).Last();
        var migrator = db.GetService<IMigrator>();
        await migrator.MigrateAsync(step);
        await VerifyReceiptServiceAsync(db);
        db.ChangeTracker.Clear();
        await migrator.MigrateAsync(previous);
        Assert.DoesNotContain(step, await db.Database.GetAppliedMigrationsAsync());
        await migrator.MigrateAsync(step);
        Assert.Empty(await db.PaymentServiceCorrections.AsNoTracking().ToListAsync());
    }

    private static async Task VerifyReceiptServiceAsync(PaymentContext db)
    {
        PaymentServiceCorrection New(int revision) => new()
        {
            Id = Guid.NewGuid(),
            Revision = revision,
            PaymentId = 70,
            PaymentCreatedAt = DateTime.UtcNow,
            TargetServiceId = 1,
            TargetName = "Новая",
            SourceVersion = new string('x', 64),
            Reason = "Проверка",
            RequestedAt = DateTime.UtcNow,
            RequestedByUserId = 1
        };

        db.PaymentServiceCorrections.Add(New(1));
        await db.SaveChangesAsync();
        db.PaymentServiceCorrections.Add(New(2));
        await AssertViolationAsync(db, PostgresErrorCodes.UniqueViolation);
        db.ChangeTracker.Clear();
        var row = await db.PaymentServiceCorrections.SingleAsync();
        row.Status = "approved";
        row.DecisionByUserId = row.RequestedByUserId;
        row.DecidedAt = DateTime.UtcNow;
        await AssertViolationAsync(db, PostgresErrorCodes.CheckViolation);
        row.DecisionByUserId = 2;
        await db.SaveChangesAsync();
        db.PaymentServiceCorrections.Add(New(1));
        await AssertViolationAsync(db, PostgresErrorCodes.UniqueViolation);
        db.ChangeTracker.Clear();
        db.PaymentServiceCorrections.Add(New(2));
        await db.SaveChangesAsync();
        Assert.Equal(2, await db.PaymentServiceCorrections.CountAsync());
    }

    private static async Task AssertViolationAsync(PaymentContext db, string expectedState)
    {
        var ex = await Assert.ThrowsAsync<DbUpdateException>(() => db.SaveChangesAsync());
        if (db.Database.IsNpgsql())
            Assert.Equal(expectedState, Assert.IsType<PostgresException>(ex.InnerException).SqlState);
        else
            Assert.Equal(19, Assert.IsType<SqliteException>(ex.InnerException).SqliteErrorCode);
    }

    [Fact]
    public async Task ServiceChange_EnforcesDecisionAndSingleOpenRequest()
    {
        await using var connection = new SqliteConnection("Data Source=:memory:");
        await connection.OpenAsync();
        await using var db = new PaymentContext(new DbContextOptionsBuilder<PaymentContext>()
            .UseSqlite(connection).UsePayPlannerSqliteMigrations().Options);
        var step = db.Database.GetMigrations().Single(name => name.EndsWith("_AddInvoiceServiceChanges", StringComparison.Ordinal));
        await db.GetService<IMigrator>().MigrateAsync(step);
        await VerifyServiceReviewAsync(db);
    }

    private static async Task VerifyServiceReviewAsync(PaymentContext db)
    {
        InvoiceServiceChange New() => new()
        {
            Id = Guid.NewGuid(),
            InvoiceId = 2,
            InvoicePaymentId = 3,
            LineId = 4,
            RequestedByUserId = 1,
            RequestedAt = DateTime.UtcNow,
            SourceName = "А",
            TargetName = "Б",
            SourceVersion = new string('x', 64),
            Reason = "Проверка"
        };
        var pending = New();
        db.InvoiceServiceChanges.Add(pending);
        await db.SaveChangesAsync();
        db.InvoiceServiceChanges.Add(New());
        await AssertViolationAsync(db, PostgresErrorCodes.UniqueViolation);
        db.ChangeTracker.Clear();
        var row = await db.InvoiceServiceChanges.SingleAsync();
        row.DecisionByUserId = row.RequestedByUserId;
        row.DecidedAt = DateTime.UtcNow;
        row.Status = "approved";
        await AssertViolationAsync(db, PostgresErrorCodes.CheckViolation);
        row.DecisionByUserId = 2;
        await db.SaveChangesAsync();
        db.InvoiceServiceChanges.Add(New());
        await db.SaveChangesAsync();
        Assert.Equal(2, await db.InvoiceServiceChanges.CountAsync());
    }

    [Fact]
    public async Task Sqlite_ProtectsIndependentDecisionsAndOnlyOneOpenOrAcceptedCorrection()
    {
        await using var connection = new SqliteConnection("Data Source=:memory:");
        await connection.OpenAsync();
        await using var db = new PaymentContext(new DbContextOptionsBuilder<PaymentContext>()
            .UseSqlite(connection).UsePayPlannerSqliteMigrations().Options);
        Assert.False(db.Database.HasPendingModelChanges());
        var ids = db.Database.GetMigrations().ToList();
        var step = ids.Single(name => name.EndsWith("_AddPaymentContractCorrections", StringComparison.Ordinal));
        var before = ids.TakeWhile(id => id != step).LastOrDefault() ?? Migration.InitialDatabase;
        var migrator = db.GetService<IMigrator>();
        await migrator.MigrateAsync(step);

        await VerifyPaymentReviewAsync(db);
        await migrator.MigrateAsync(before);
        await migrator.MigrateAsync(step);
        Assert.Empty(await db.PaymentContractCorrections.ToListAsync());
    }

    private static async Task VerifyPaymentReviewAsync(PaymentContext db)
    {
        PaymentContractCorrection New() => new()
        {
            Id = Guid.NewGuid(),
            InvoicePaymentId = 4,
            InvoiceId = 8,
            PaymentId = 6,
            SourceContractId = 9,
            TargetContractId = 10,
            TargetContractNumber = "B",
            SourceVersion = new string('a', 64),
            TargetVersion = new string('b', 64),
            Reason = "Проверка",
            RequestedAt = DateTime.UtcNow,
            RequestedByUserId = 1
        };

        async Task Denied(PaymentContractCorrection record, string expectedState = PostgresErrorCodes.UniqueViolation)
        {
            db.PaymentContractCorrections.Add(record);
            await AssertViolationAsync(db, expectedState);
            db.ChangeTracker.Clear();
        }

        var self = New();
        self.Status = PaymentContractCorrection.Approved;
        self.DecisionByUserId = self.RequestedByUserId;
        self.DecidedAt = DateTime.UtcNow;
        await Denied(self, PostgresErrorCodes.CheckViolation);
        var original = New();
        db.PaymentContractCorrections.Add(original);
        await db.SaveChangesAsync();
        await Denied(New());
        var current = await db.PaymentContractCorrections.SingleAsync();
        current.Status = PaymentContractCorrection.Rejected;
        current.DecisionByUserId = 2;
        current.DecidedAt = DateTime.UtcNow;
        await db.SaveChangesAsync();
        var accepted = New();
        accepted.Status = PaymentContractCorrection.Approved;
        accepted.DecisionByUserId = 2;
        accepted.DecidedAt = DateTime.UtcNow;
        db.PaymentContractCorrections.Add(accepted);
        await db.SaveChangesAsync();
        await Denied(New());
        Assert.Equal(2, await db.PaymentContractCorrections.CountAsync());
    }

    [Fact]
    public void PostgreSql_ModelMatchesSnapshotAndGeneratesReviewGuardsOffline()
    {
        using var db = new PostgreSqlPaymentContext(new DbContextOptionsBuilder<PostgreSqlPaymentContext>()
            .UseNpgsql("Host=127.0.0.1;Database=offline_model_only").Options);
        Assert.False(db.Database.HasPendingModelChanges());
        var ids = db.Database.GetMigrations().ToList();
        var step = ids.Single(name => name.EndsWith("_AddPaymentContractCorrectionsPostgreSql", StringComparison.Ordinal));
        var before = ids.TakeWhile(id => id != step).LastOrDefault() ?? Migration.InitialDatabase;
        var migrator = db.GetService<IMigrator>();
        var service = ids.Single(name => name.EndsWith("_AddInvoiceServiceChangesPostgreSql", StringComparison.Ordinal));
        var receipt = ids.Single(name => name.EndsWith("_AddPaymentServiceCorrectionsPostgreSql", StringComparison.Ordinal));
        var receiptSql = migrator.GenerateScript(service, receipt);
        Assert.Contains("CK_PaymentServiceCorrections_Decision", receiptSql);
        Assert.Contains("WHERE \"Status\" = 'pending'", receiptSql);
        Assert.Contains("DROP TABLE \"PaymentServiceCorrections\"", migrator.GenerateScript(receipt, service));
        var serviceSql = migrator.GenerateScript(step, service);
        Assert.Contains("CK_InvoiceServiceChanges_Decision", serviceSql);
        Assert.Contains("WHERE \"Status\" = 'pending'", serviceSql);
        Assert.Contains("DROP TABLE \"InvoiceServiceChanges\"", migrator.GenerateScript(service, step));
        var sql = migrator.GenerateScript(before, step);
        Assert.Contains("CREATE UNIQUE INDEX", sql);
        Assert.Contains("CK_PaymentContractCorrections_Decision", sql);
        Assert.Contains("WHERE \"Status\" IN ('pending', 'approved')", sql);
        Assert.Contains("DROP TABLE \"PaymentContractCorrections\"", migrator.GenerateScript(step, before));
    }
}
