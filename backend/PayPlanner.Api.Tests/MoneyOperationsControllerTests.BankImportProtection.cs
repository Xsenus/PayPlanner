using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Responses;
using Xunit;

namespace PayPlanner.Api.Tests;

public partial class MoneyOperationsControllerTests
{
    private static MoneyOperation AddBankProtectionOperation(PaymentContext db, AccountScopeSeed seed,
        string origin, string? order = "00071", string? currency = "RUB")
    {
        var operation = ManualCompanyOperation(seed, seed.Own.Id);
        operation.AccountName = seed.Own.Name;
        operation.PaymentOrderNumber = order;
        operation.Purpose = "Исходное назначение";
        operation.Currency = currency;
        var batch = new BankStatementImportBatch
        {
            CompanyId = seed.Company.Id,
            MoneyAccountId = seed.Own.Id,
            Source = BankStatementImportSources.File,
            FileName = "synthetic.csv",
            FileHash = "synthetic-" + origin,
            RowsRead = 1,
            CreatedRows = 1,
        };
        switch (origin)
        {
            case "row":
                db.BankStatementImportRows.Add(new BankStatementImportRow
                {
                    Batch = batch,
                    MoneyOperation = operation,
                    RowNumber = 1,
                    ImportKey = "synthetic-row",
                    Status = BankStatementImportRowStatus.Created,
                    Date = operation.Date,
                    Amount = operation.Amount,
                    Currency = currency,
                    Direction = operation.Direction,
                    PaymentOrderNumber = order,
                    Purpose = operation.Purpose,
                });
                break;
            case "batch": operation.BankStatementImportBatch = batch; break;
            case "key": operation.SourceMovementKey = "synthetic-movement"; break;
            case "manual": break;
            default: throw new ArgumentOutOfRangeException(nameof(origin));
        }
        db.MoneyOperations.Add(operation);
        return operation;
    }

    private static async Task<string> CaptureBankProtectionAsync(PaymentContext db) => JsonSerializer.Serialize(new
    {
        Ledger = await CaptureManualCompanyAsync(db),
        Details = await db.MoneyOperations.IgnoreQueryFilters().AsNoTracking().OrderBy(op => op.Id)
            .Select(op => new { op.Id, op.PaymentOrderNumber, op.Purpose, op.UpdatedAt }).ToArrayAsync(),
        Rows = await db.BankStatementImportRows.AsNoTracking().OrderBy(row => row.Id)
            .Select(row => new
            {
                row.Id,
                row.BatchId,
                row.MoneyOperationId,
                row.Status,
                row.Amount,
                row.Currency,
                row.Direction,
                row.Date,
                row.PaymentOrderNumber,
                row.Purpose,
            }).ToArrayAsync(),
    });

    [Theory]
    [InlineData("amount", false)]
    [InlineData("amount", true)]
    [InlineData("date", false)]
    [InlineData("direction", false)]
    [InlineData("accounting", false)]
    [InlineData("account", false)]
    [InlineData("currency", false)]
    public async Task BankImportProtection_ReverseRowAloneProtectsMoneyFacts(string field, bool admin)
    {
        await using var db = await CreateContextAsync();
        var seed = await SeedAccountScopeAsync(db, admin);
        var cash = await PrepareManualCompanyAsync(db, seed);
        var original = AddBankProtectionOperation(db, seed, "row", currency: field == "currency" ? null : "RUB");
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        Assert.Null(original.BankStatementImportBatchId);
        Assert.Null(original.SourceMovementKey);
        Assert.Equal(original.Id, (await db.BankStatementImportRows.AsNoTracking().SingleAsync()).MoneyOperationId);
        var before = await CaptureBankProtectionAsync(db);
        var request = ManualCompanyOperation(seed, field == "account" ? cash.Id : seed.Own.Id);
        request.PaymentOrderNumber = original.PaymentOrderNumber;
        request.Purpose = "Изменение вместе с запрещённой правкой";
        if (field == "amount") request.Amount += 0.01m;
        if (field == "date") request.Date = request.Date.AddDays(1);
        if (field == "direction") request.Direction = MoneyOperationDirection.Income;
        if (field == "accounting") request.AccountingType = MoneyOperationAccountingType.Plan;
        // The currency case attempts to replace an unknown historical value with RUB.
        var result = await CreateController(db, seed.Actor.Id, isAdminClaim: admin).Update(original.Id, request);

        Assert.IsType<BadRequestObjectResult>(result);
        Assert.Equal(before, await CaptureBankProtectionAsync(db));
    }

    [Theory]
    [InlineData("row", "00071", "71")]
    [InlineData("row", "00071", "")]
    [InlineData("row", null, "71")]
    [InlineData("batch", "00071", "72")]
    [InlineData("key", "00071", "72")]
    public async Task BankImportProtection_ExplicitOrderChangeDoesNotSaveDescription(
        string origin, string? stored, string requested)
    {
        await using var db = await CreateContextAsync();
        var seed = await SeedAccountScopeAsync(db, admin: false);
        await PrepareManualCompanyAsync(db, seed);
        var original = AddBankProtectionOperation(db, seed, origin, stored);
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        var before = await CaptureBankProtectionAsync(db);
        var request = ManualCompanyOperation(seed, seed.Own.Id);
        request.PaymentOrderNumber = requested;
        request.Purpose = "Новое назначение";
        var result = await CreateController(db, seed.Actor.Id, isAdminClaim: false).Update(original.Id, request);

        Assert.IsType<BadRequestObjectResult>(result);
        Assert.Equal(before, await CaptureBankProtectionAsync(db));
    }

    [Theory]
    [InlineData("row", null, null)]
    [InlineData("row", "00071", "RUB")]
    [InlineData("batch", null, "RUB")]
    [InlineData("key", null, "RUB")]
    public async Task BankImportProtection_DescriptionRetainsOriginalNumberAndCurrency(
        string origin, string? suppliedOrder, string? storedCurrency)
    {
        await using var db = await CreateContextAsync();
        var seed = await SeedAccountScopeAsync(db, admin: false);
        await PrepareManualCompanyAsync(db, seed);
        var original = AddBankProtectionOperation(db, seed, origin, currency: storedCurrency);
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        var before = await CaptureManualCompanyAsync(db);
        var request = ManualCompanyOperation(seed, seed.Own.Id);
        request.PaymentOrderNumber = suppliedOrder;
        request.Currency = null;
        request.Purpose = "Уточнённое назначение";
        var result = await CreateController(db, seed.Actor.Id, isAdminClaim: false).Update(original.Id, request);

        var response = Assert.IsType<MoneyOperation>(Assert.IsType<OkObjectResult>(result).Value);
        Assert.True(response.IsBankImportProtected);
        Assert.Equal("00071", response.PaymentOrderNumber);
        var stored = await db.MoneyOperations.AsNoTracking().SingleAsync();
        Assert.Equal(request.Purpose, stored.Purpose);
        Assert.Equal("00071", stored.PaymentOrderNumber);
        Assert.Equal(storedCurrency, stored.Currency);
        Assert.Equal(before, await CaptureManualCompanyAsync(db));
        if (origin == "row")
        {
            var row = await db.BankStatementImportRows.AsNoTracking().SingleAsync();
            Assert.Equal(original.Id, row.MoneyOperationId);
            Assert.Equal("Исходное назначение", row.Purpose);
            Assert.Equal("00071", row.PaymentOrderNumber);
        }
    }

    [Fact]
    public async Task BankImportProtection_JournalAndDetailUseExactOriginAndManualTwinIsEditable()
    {
        await using var db = await CreateContextAsync();
        var seed = await SeedAccountScopeAsync(db, admin: false);
        await PrepareManualCompanyAsync(db, seed);
        var imported = new[] { "row", "batch", "key" }
            .Select(origin => AddBankProtectionOperation(db, seed, origin)).ToArray();
        var manual = AddBankProtectionOperation(db, seed, "manual");
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        var controller = CreateController(db, seed.Actor.Id, isAdminClaim: false);
        var page = await controller.GetPaged(null, null, MoneyOperationSource.Bank, null, null);
        var journal = Assert.IsType<MoneyOperationsPageResponse>(Assert.IsType<OkObjectResult>(page.Result).Value);
        Assert.Equal(4, journal.Total);
        foreach (var operation in imported.Append(manual))
        {
            var entry = Assert.Single(journal.Items, item => item.Id == operation.Id);
            Assert.Equal(operation != manual, entry.IsBankImportProtected);
            Assert.False(entry.IsReadonly);
            var result = await controller.GetById(operation.Id, default);
            var detail = Assert.IsType<MoneyOperation>(Assert.IsType<OkObjectResult>(result).Value);
            Assert.Equal(entry.IsBankImportProtected, detail.IsBankImportProtected);
        }

        var request = ManualCompanyOperation(seed, seed.Own.Id);
        request.Amount = 11m;
        request.PaymentOrderNumber = "72";
        Assert.IsType<OkObjectResult>(await controller.Update(manual.Id, request));
        var stored = await db.MoneyOperations.AsNoTracking().SingleAsync(item => item.Id == manual.Id);
        Assert.Equal(11m, stored.Amount);
        Assert.Equal("72", stored.PaymentOrderNumber);
        Assert.Equal(3, await db.MoneyOperations.CountAsync(item => item.Id != manual.Id
            && item.Amount == 10m && item.PaymentOrderNumber == "00071"));
    }
}
