using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using Xunit;
using Allocation = PayPlanner.Api.Tests.MoneyInvoiceAllocationBoundaryTests;

namespace PayPlanner.Api.Tests;

public sealed class MoneyOperationEditVersionTests
{
    [Theory]
    [InlineData(true, false, true)]
    [InlineData(true, true, false)]
    [InlineData(false, false, false)]
    [InlineData(false, true, true)]
    public async Task StaleCardCannotUndoAnotherEditOrAllocateItsOldAmount(
        bool startsWithoutTimestamp, bool moveToAnotherAccount, bool linkInvoice)
    {
        await using var db = await SqliteTestContextFactory.CreateAsync();
        var f = await Allocation.SeedAsync(db);
        // Audit normally stamps new rows. Reproduce a historical null and a precise, known older version.
        DateTime? openedAt = startsWithoutTimestamp
            ? null
            : new DateTime(2025, 1, 1, 12, 0, 0, DateTimeKind.Utc).AddTicks(1234567);
        await db.MoneyOperations.Where(o => o.Id == f.OperationId)
            .ExecuteUpdateAsync(set => set.SetProperty(o => o.UpdatedAt, openedAt));
        db.ChangeTracker.Clear();
        var stale = await ReadCardAsync(db, f.OperationId);
        Assert.Equal(openedAt, stale.UpdatedAt);
        stale.Purpose = "Old tab";
        if (linkInvoice)
        {
            stale.LinkedInvoiceId = f.Payment.InvoiceId;
            stale.MatchStatus = MoneyOperationMatchStatus.Matched;
        }

        var options = new DbContextOptionsBuilder<PaymentContext>().UseSqlite(db.Database.GetDbConnection()).Options;
        await using var other = new PaymentContext(options);
        var edit = await ReadCardAsync(other, f.OperationId);
        if (moveToAnotherAccount)
        {
            var account = new MoneyAccount
            {
                CompanyId = f.CompanyId,
                Name = "Second synthetic bank account",
                Source = MoneyOperationSource.Bank,
                Currency = "RUB",
                IsActive = true,
            };
            other.MoneyAccounts.Add(account);
            await other.SaveChangesAsync();
            edit.MoneyAccountId = account.Id;
        }
        else
        {
            edit.Amount = 40m;
        }
        edit.Purpose = "Saved in another tab";
        Assert.IsType<OkObjectResult>(await Allocation.Controller(other, f.Payment.ActorId).Update(f.OperationId, edit));

        var current = await ReadCardAsync(db, f.OperationId);
        Assert.NotNull(current.UpdatedAt);
        Assert.NotEqual(openedAt, current.UpdatedAt);
        Assert.Equal(edit.MoneyAccountId, current.MoneyAccountId);
        Assert.Equal(edit.Amount, current.Amount);
        var before = await Allocation.SnapshotAsync(db);
        var audit = await db.ObjectAuditEvents.CountAsync();

        Assert.IsType<ConflictObjectResult>(await Allocation.Controller(db, f.Payment.ActorId).Update(f.OperationId, stale));
        Assert.Equal(before, await Allocation.SnapshotAsync(db));
        Assert.Equal(audit, await db.ObjectAuditEvents.CountAsync());
        var refreshed = await ReadCardAsync(db, f.OperationId);
        Assert.Equal(current.UpdatedAt, refreshed.UpdatedAt);
        Assert.Equal(edit.Purpose, refreshed.Purpose);

        refreshed.Purpose = "Reviewed after reopening";
        refreshed.LinkedInvoiceId = f.Payment.InvoiceId;
        refreshed.MatchStatus = MoneyOperationMatchStatus.Matched;
        Assert.IsType<OkObjectResult>(await Allocation.Controller(db, f.Payment.ActorId).Update(f.OperationId, refreshed));
        var saved = await ReadCardAsync(db, f.OperationId);
        Assert.Equal(refreshed.Purpose, saved.Purpose);
        Assert.Equal(edit.MoneyAccountId, saved.MoneyAccountId);
        Assert.Equal(f.Payment.InvoiceId, saved.LinkedInvoiceId);
        Assert.Equal(edit.Amount, await db.Payments.AsNoTracking()
            .Where(p => p.Id == f.Payment.ChildId).Select(p => p.PaidAmount).SingleAsync());
    }

    [Fact]
    public async Task LegacyUpdateWithoutVersionFieldCanStillLinkTheOperation()
    {
        await using var db = await SqliteTestContextFactory.CreateAsync();
        var f = await Allocation.SeedAsync(db);
        Assert.NotNull((await ReadCardAsync(db, f.OperationId)).UpdatedAt);
        // The original WriteAsync request never sets UpdatedAt, unlike an explicit JSON null.
        Assert.IsType<OkObjectResult>(await Allocation.WriteAsync(db, f, "update"));
        Assert.Equal(25m, await db.Payments.AsNoTracking()
            .Where(p => p.Id == f.Payment.ChildId).Select(p => p.PaidAmount).SingleAsync());
    }

    private static async Task<MoneyOperation> ReadCardAsync(PaymentContext db, int id)
    {
        var row = await db.MoneyOperations.AsNoTracking().SingleAsync(o => o.Id == id);
        // The editor always sends the property, including updatedAt: null.
        var json = JsonSerializer.Serialize(row, JsonSerializerOptions.Web);
        return JsonSerializer.Deserialize<MoneyOperation>(json, JsonSerializerOptions.Web)!;
    }
}
