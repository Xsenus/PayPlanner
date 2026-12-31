using System.Text;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Responses;
using Xunit;

namespace PayPlanner.Api.Tests;

public partial class MoneyOperationsControllerTests
{
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task JournalScope_UnknownAccountWithOnlyAnImportRowIsNotAManualMovement(bool admin)
    {
        await using var db = await CreateContextAsync();
        var seed = await SeedAccountScopeAsync(db, admin);
        var imported = AddBankProtectionOperation(db, seed, "row");
        var manual = AddBankProtectionOperation(db, seed, "manual");
        imported.MoneyAccountId = manual.MoneyAccountId = null;
        imported.PaymentOrderNumber = "ROW-47";
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        var controller = CreateController(db, seed.Actor.Id, isAdminClaim: admin);
        var result = await controller.GetPaged(null, null, null, null, null);
        var page = Assert.IsType<MoneyOperationsPageResponse>(Assert.IsType<OkObjectResult>(result.Result).Value);
        Assert.Equal(admin ? 2 : 1, page.Total);
        Assert.Equal(admin ? 20m : 10m, page.Summary.Expense);
        Assert.False(Assert.Single(page.Items, row => row.Id == manual.Id).IsBankImportProtected);
        var detail = await controller.GetById(imported.Id, default);
        if (admin)
        {
            Assert.True(Assert.IsType<MoneyOperation>(Assert.IsType<OkObjectResult>(detail).Value).IsBankImportProtected);
        }
        else
        {
            Assert.IsType<NotFoundResult>(detail);
            var filtered = await controller.GetPaged(null, null, null, null, null, search: "ROW-47");
            Assert.Empty(Assert.IsType<MoneyOperationsPageResponse>(Assert.IsType<OkObjectResult>(filtered.Result).Value).Items);
        }
    }

    [Theory]
    [InlineData("own", true)]
    [InlineData("foreign", false)]
    [InlineData("foreign-parent", false)]
    public async Task JournalScope_FileSearchAndExportsRequireReadableImportGraph(string owner, bool readable)
    {
        await using var db = await CreateContextAsync();
        var seed = await SeedAccountScopeAsync(db, admin: false);
        await PrepareManualCompanyAsync(db, seed);
        var permission = await db.RolePermissions.SingleAsync(item => item.RoleId == seed.Actor.RoleId
            && item.Section == RolePermissionCatalog.Payments);
        permission.CanExport = true;
        var imported = AddBankProtectionOperation(db, seed, "batch");
        var batch = imported.BankStatementImportBatch!;
        batch.FileName = "Statement-only.csv";
        batch.ResponsibleUserId = seed.Actor.Id;
        if (owner == "foreign")
        {
            batch.CompanyId = seed.Other.Id;
            batch.MoneyAccountId = seed.Foreign.Id;
        }
        if (owner == "foreign-parent")
        {
            batch.ParentBatch = new BankStatementImportBatch
            {
                CompanyId = seed.Other.Id,
                MoneyAccountId = seed.Foreign.Id,
                ResponsibleUserId = seed.Actor.Id,
                Source = BankStatementImportSources.File,
                FileHash = "foreign-parent",
                FileName = "parent.csv",
            };
        }
        var archived = AddBankProtectionOperation(db, seed, "manual");
        archived.PaymentOrderNumber = "VOID-777";
        await db.SaveChangesAsync();
        db.MoneyOperations.Remove(archived);
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        var controller = CreateController(db, seed.Actor.Id, isAdminClaim: false);

        async Task<MoneyOperationsPageResponse> ReadPage(string? search)
        {
            var result = await controller.GetPaged(null, null, null, null, null, search: search);
            return Assert.IsType<MoneyOperationsPageResponse>(Assert.IsType<OkObjectResult>(result.Result).Value);
        }
        var page = await ReadPage(null);
        Assert.Equal(10m, page.Summary.Expense);
        var entry = Assert.Single(page.Items);
        Assert.True(entry.IsBankImportProtected);
        Assert.Equal(readable ? 1 : 0, entry.AttachmentCount);
        Assert.Equal(readable ? batch.FileName : null, entry.AttachmentSummary);
        var filtered = await ReadPage("statement-only");
        Assert.Equal(readable ? 1 : 0, filtered.Total);
        Assert.Equal(readable ? 10m : 0m, filtered.Summary.Expense);
        Assert.Empty((await ReadPage("VOID-777")).Items);
        var detail = Assert.IsType<MoneyOperation>(Assert.IsType<OkObjectResult>(await controller.GetById(imported.Id, default)).Value);
        Assert.True(detail.IsBankImportProtected);
        Assert.Equal(readable ? batch.Id : (int?)null, detail.BankStatementImportBatchId);
        var export = Assert.IsType<FileContentResult>(await controller.ExportCsv(null, null, null, null, null));
        var csv = Encoding.UTF8.GetString(export.FileContents);
        Assert.Contains("00071", csv);
        Assert.Equal(readable, csv.Contains(batch.FileName, StringComparison.Ordinal));
        Assert.DoesNotContain("VOID-777", csv);
        Assert.Equal(batch.Id, (await db.MoneyOperations.AsNoTracking().SingleAsync()).BankStatementImportBatchId);
    }
}
