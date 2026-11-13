using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed class ContractCommentMigrationTests
{
    [Fact]
    public async Task Sqlite_UpgradePreservesExistingContractsAndProtectsSavedComments()
    {
        const string previous = "20261105070000_AddCaseCourtNotificationOutbox";
        await using var connection = new SqliteConnection("Data Source=:memory:");
        await connection.OpenAsync();
        await using var db = new PaymentContext(new DbContextOptionsBuilder<PaymentContext>()
            .UseSqlite(connection).UsePayPlannerSqliteMigrations().Options);
        await db.Database.MigrateAsync(previous);
        var contract = new Contract { Number = "COMMENTS-MIGRATION", Date = new DateTime(2026, 11, 13) };
        db.Contracts.Add(contract);
        await db.SaveChangesAsync();

        await db.Database.MigrateAsync();
        Assert.False(db.Database.HasPendingModelChanges());
        Assert.Empty(await db.ContractComments.ToArrayAsync());
        Assert.Empty(await db.ContractAttachments.ToArrayAsync());
        db.ContractComments.Add(new ContractComment
        {
            ContractId = contract.Id,
            AuthorName = "Автор",
            Text = "Согласовано",
            CreatedAt = DateTime.UnixEpoch,
        });
        await db.SaveChangesAsync();

        var attachment = new ContractAttachment
        {
            ContractId = contract.Id,
            UploadKey = Guid.NewGuid(),
            FileName = "contract.pdf",
            Sha256 = new string('a', 64),
            UploadedBy = "Автор",
            UploadedAt = DateTime.UnixEpoch,
            SizeBytes = 3,
            Bytes = [1, 2, 3],
        };
        db.ContractAttachments.Add(attachment);
        await db.SaveChangesAsync();
        var attachmentRollback = await Assert.ThrowsAsync<SqliteException>(() =>
            db.Database.MigrateAsync("20261113121000_AddContractComments"));
        Assert.Equal(19, attachmentRollback.SqliteErrorCode);
        Assert.Equal(new byte[] { 1, 2, 3 }, (await db.ContractAttachments.AsNoTracking().SingleAsync()).Bytes);
        await db.ContractAttachments.ExecuteDeleteAsync();

        var error = await Assert.ThrowsAsync<SqliteException>(() => db.Database.MigrateAsync(previous));
        Assert.Equal(19, error.SqliteErrorCode);
        Assert.Equal("Согласовано", (await db.ContractComments.AsNoTracking().SingleAsync()).Text);
        Assert.Equal(contract.Number, (await db.Contracts.AsNoTracking().SingleAsync()).Number);
    }
}
