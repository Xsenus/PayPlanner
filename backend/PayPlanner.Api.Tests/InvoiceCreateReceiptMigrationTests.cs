using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed class InvoiceCreateReceiptMigrationTests
{
    [Fact]
    public async Task SqliteRoundTripPreservesInvoicesAndEnforcesIndependentReceipts()
    {
        const string previous = "20261227010000_AddPaymentServiceCorrections";
        const string current = "20261227130000_AddInvoiceCreateReceipts";
        await using var connection = new SqliteConnection("Data Source=:memory:;Pooling=False;Foreign Keys=True");
        await connection.OpenAsync();
        await using var db = new PaymentContext(new DbContextOptionsBuilder<PaymentContext>()
            .UseSqlite(connection).UsePayPlannerSqliteMigrations().Options);
        var migrator = db.GetService<IMigrator>();
        await migrator.MigrateAsync(previous);
        var invoice = new Invoice { Number = "СЧ-42", Date = new DateTime(2026, 12, 27) };
        db.Invoices.Add(invoice);
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        // Roll back before the first receipt is recorded.
        await migrator.MigrateAsync(current);
        Assert.Empty(await db.InvoiceCreateReceipts.ToListAsync());
        await migrator.MigrateAsync(previous);
        Assert.DoesNotContain(current, await db.Database.GetAppliedMigrationsAsync());
        await migrator.MigrateAsync(current);
        Assert.Contains(current, await db.Database.GetAppliedMigrationsAsync());
        Assert.Equal(invoice.Number, await db.Invoices.Where(row => row.Id == invoice.Id).Select(row => row.Number).SingleAsync());
        Assert.Empty(db.Model.FindEntityType(typeof(InvoiceCreateReceipt))!.GetForeignKeys());

        InvoiceCreateReceipt Receipt() => new()
        {
            RequestId = Guid.NewGuid(),
            ActorUserId = 17,
            PaymentId = 902,
            InvoiceId = invoice.Id,
            CommandSha256 = new string('A', 64),
            CreatedAtUtc = DateTime.UnixEpoch
        };

        var original = Receipt();
        db.InvoiceCreateReceipts.Add(original);
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        Assert.Equal(1, await db.Invoices.Where(row => row.Id == invoice.Id).ExecuteDeleteAsync());

        async Task RejectAsync(Action<InvoiceCreateReceipt> change, int extendedCode)
        {
            var candidate = Receipt();
            change(candidate);
            db.InvoiceCreateReceipts.Add(candidate);
            var error = await Assert.ThrowsAsync<DbUpdateException>(() => db.SaveChangesAsync());
            Assert.Equal(extendedCode, Assert.IsType<SqliteException>(error.InnerException).SqliteExtendedErrorCode);
            db.ChangeTracker.Clear();
        }

        const int primaryKey = 1555, check = 275, notNull = 1299;
        await RejectAsync(row => { row.ActorUserId++; row.RequestId = original.RequestId; }, primaryKey);
        await RejectAsync(row => row.ActorUserId = 0, check);
        await RejectAsync(row => row.PaymentId = -1, check);
        await RejectAsync(row => row.InvoiceId = 0, check);
        await RejectAsync(row => row.CommandSha256 = new string('A', 63), check);
        await RejectAsync(row => row.CommandSha256 = new string('A', 65), check);
        await RejectAsync(row => row.CommandSha256 = null!, notNull);

        var stored = await db.InvoiceCreateReceipts.AsNoTracking().SingleAsync();
        Assert.Equal(original.RequestId, stored.RequestId);
        Assert.Equal(original.ActorUserId, stored.ActorUserId);
        Assert.Equal(original.PaymentId, stored.PaymentId);
        Assert.Equal(original.InvoiceId, stored.InvoiceId);
        Assert.Equal(original.CommandSha256, stored.CommandSha256);
        Assert.Equal(original.CreatedAtUtc, stored.CreatedAtUtc);
    }

    [Fact]
    public void PostgreSqlGeneratesOnlyTheReceiptTableAndItsRollbackOffline()
    {
        const string previous = "20261227010001_AddPaymentServiceCorrectionsPostgreSql";
        const string current = "20261227130010_AddInvoiceCreateReceiptsPostgreSql";
        using var db = new PostgreSqlPaymentContext(new DbContextOptionsBuilder<PostgreSqlPaymentContext>()
            .UseNpgsql().Options);
        var migrator = db.GetService<IMigrator>();
        var up = migrator.GenerateScript(previous, current);
        var down = migrator.GenerateScript(current, previous);

        Assert.Contains("CREATE TABLE \"InvoiceCreateReceipts\"", up);
        Assert.Contains("\"RequestId\" uuid NOT NULL", up);
        Assert.Contains("PRIMARY KEY (\"RequestId\")", up);
        Assert.Contains("\"CommandSha256\" character varying(64) NOT NULL", up);
        Assert.Contains("\"CreatedAtUtc\" timestamp without time zone NOT NULL", up);
        Assert.Contains("CONSTRAINT \"CK_InvoiceCreateReceipts_Identity\" CHECK", up);
        Assert.Contains("length(\"CommandSha256\") = 64", up);
        foreach (var column in new[] { "ActorUserId", "PaymentId", "InvoiceId" })
        {
            Assert.Contains($"\"{column}\" integer NOT NULL", up);
            Assert.Contains($"\"{column}\" > 0", up);
        }
        Assert.DoesNotContain("FOREIGN KEY", up);
        Assert.DoesNotContain("ALTER TABLE", up);
        Assert.Contains("DROP TABLE \"InvoiceCreateReceipts\"", down);
        Assert.DoesNotContain("DROP TABLE \"Invoices\"", down);
        Assert.DoesNotContain("DROP TABLE \"Payments\"", down);
    }
}
