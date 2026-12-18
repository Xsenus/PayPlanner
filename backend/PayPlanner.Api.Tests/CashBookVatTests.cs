using System.Text;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using PayPlanner.Api.Controllers;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Responses;
using Xunit;

namespace PayPlanner.Api.Tests;

public partial class MoneyOperationsControllerTests
{
    private static async Task<MoneyAccount> AddVatCashAccountAsync(PaymentContext db, int companyId, string name = "Касса НДС")
    {
        var cash = new MoneyAccount { CompanyId = companyId, Name = name, Currency = "RUB", Source = MoneyOperationSource.Cash, IsActive = true };
        db.MoneyAccounts.Add(cash);
        await db.SaveChangesAsync();
        return cash;
    }

    private static CashOrder VatOrder(AccountScopeSeed seed, MoneyAccount cash, string number,
        decimal amount = 122m, decimal? rate = 22m, decimal? vat = 22m,
        CashOrderType type = CashOrderType.Incoming, int dayOffset = 0, CashOrderStatus status = CashOrderStatus.Posted)
        => new()
        {
            Number = number,
            Date = BankScopeDate.AddDays(dayOffset),
            Type = type,
            Status = status,
            Amount = amount,
            Currency = cash.Currency,
            Account = cash.Name,
            MoneyAccountId = cash.Id,
            CompanyId = cash.CompanyId,
            CreatedByUserId = seed.Actor.Id,
            MoneyOperation = new MoneyOperation
            {
                Date = BankScopeDate.AddDays(dayOffset),
                Amount = amount,
                Currency = cash.Currency,
                Source = MoneyOperationSource.Cash,
                Direction = type == CashOrderType.Incoming ? MoneyOperationDirection.Income : MoneyOperationDirection.Expense,
                AccountingType = MoneyOperationAccountingType.Fact,
                MoneyAccountId = cash.Id,
                AccountName = cash.Name,
                ResponsibleUserId = seed.Actor.Id,
                VatRate = rate,
                VatAmount = vat,
            },
        };

    private static async Task GrantCashVatExportAsync(PaymentContext db, AccountScopeSeed seed, string scope = DataVisibilityScope.All)
    {
        await db.RolePermissions.Where(row => row.RoleId == seed.Actor.RoleId && row.Section == RolePermissionCatalog.Payments)
            .ExecuteUpdateAsync(setters => setters.SetProperty(row => row.CanExport, true).SetProperty(row => row.ViewScope, scope));
        db.RolePermissions.Add(new RolePermission
        {
            RoleId = seed.Actor.RoleId,
            Section = RolePermissionCatalog.Reports,
            CanView = true,
            CanExport = true,
            ViewScope = scope,
        });
        await db.SaveChangesAsync();
    }

    private static Task<IActionResult> CashVatCsvAsync(PaymentContext db, CashOrdersController controller)
        => new ReportsController(db, NullLogger<ReportsController>.Instance) { ControllerContext = controller.ControllerContext }
            .ExportManagementReportCsv("cash", BankScopeDate, BankScopeDate,
                null, "Касса НДС", null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, default);

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task CashBookVat_IncludesTheWholeLastDayButNotTheFollowingMidnight(bool postgres)
    {
        await using var fixture = await CreateModelDatabaseAsync(postgres);
        var db = fixture.Db;
        var seed = await SeedAccountScopeAsync(db, admin: false);
        await GrantCashVatExportAsync(db, seed);
        var cash = await AddVatCashAccountAsync(db, seed.Company.Id);
        var last = VatOrder(seed, cash, "ПОЗДНИЙ", 610m, 22m, 110m);
        last.MoneyOperation!.Date = last.Date = BankScopeDate.AddDays(1).AddSeconds(-1);
        db.CashOrders.AddRange(last, VatOrder(seed, cash, "ПОЛНОЧЬ", 120m, 20m, 20m, dayOffset: 1));
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        var controller = CompanyCashController(db, seed.Actor.Id);
        var result = await controller.GetCashBook(BankScopeDate, BankScopeDate, cash.Name);
        var book = Assert.IsType<CashBookResponseDto>(Assert.IsType<OkObjectResult>(result.Result).Value);
        Assert.Equal(610m, Assert.Single(book.Days).Income);
        Assert.Equal(610m, book.ClosingBalance);
        Assert.Equal(110m, Assert.Single(Assert.IsType<CashBookVatSummaryDto>(book.VatSummary).Rates).IncomeVat);
        var html = Assert.IsType<ContentResult>(await controller.PrintCashBook(BankScopeDate, BankScopeDate, cash.Name)).Content;
        Assert.Contains("610,00 руб.", html);
        Assert.Contains("110,00 руб.", html);
        Assert.DoesNotContain(">20%<", html);
        var csv = Encoding.UTF8.GetString(Assert.IsType<FileContentResult>(await CashVatCsvAsync(db, controller)).FileContents);
        Assert.Contains("610.00", csv);
        Assert.Contains("110.00", csv);
        Assert.DoesNotContain("20%", csv);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task CashBookVat_OnlyAnApprovedAdminControlsTheOptionalBreakdown(bool postgres)
    {
        await using var fixture = await CreateModelDatabaseAsync(postgres);
        var db = fixture.Db;
        var seed = await SeedAccountScopeAsync(db, admin: false);
        await GrantCashVatExportAsync(db, seed);
        var cash = await AddVatCashAccountAsync(db, seed.Company.Id);
        db.CashOrders.AddRange(VatOrder(seed, cash, "СТАВКА"), VatOrder(seed, cash, "ПУСТО", 100, null, null));
        await db.SaveChangesAsync();
        var admin = await CreateUserAsync(db, "cash-book-admin@example.test", "Администратор кассовой книги", roleName: "admin");
        db.ChangeTracker.Clear();
        var controller = CompanyCashController(db, admin.Id);
        // The reader also has an admin claim, but the database role is not admin.
        var reader = CompanyCashController(db, seed.Actor.Id);
        Assert.IsType<ForbidResult>((await reader.GetCashBookSettings(default)).Result);
        Assert.IsType<ForbidResult>((await reader.UpdateCashBookSettings(new(false), default)).Result);
        Assert.IsType<BadRequestObjectResult>((await controller.UpdateCashBookSettings(new(ShowVatSummary: null), default)).Result);

        async Task<bool> ReadSettingAsync()
            => Assert.IsType<CashOrdersController.CashBookSettingsDto>(
                Assert.IsType<OkObjectResult>((await controller.GetCashBookSettings(default)).Result).Value).ShowVatSummary;
        async Task<CashBookResponseDto> ReadBookAsync()
            => Assert.IsType<CashBookResponseDto>(Assert.IsType<OkObjectResult>(
                (await reader.GetCashBook(BankScopeDate, BankScopeDate, cash.Name)).Result).Value);

        Assert.True(await ReadSettingAsync());
        var before = await ReadBookAsync();
        Assert.Equal(22m, Assert.Single(Assert.IsType<CashBookVatSummaryDto>(before.VatSummary).Rates).IncomeVat);
        Assert.IsType<OkObjectResult>((await controller.UpdateCashBookSettings(new(false), default)).Result);
        Assert.False(await ReadSettingAsync());
        var after = await ReadBookAsync();
        Assert.Null(after.VatSummary);
        Assert.Equal(before.Income, after.Income);
        Assert.Equal(before.ClosingBalance, after.ClosingBalance);
        Assert.Equal(2, Assert.Single(after.Days).IncomingCount);
        var html = Assert.IsType<ContentResult>(await reader.PrintCashBook(BankScopeDate, BankScopeDate, cash.Name)).Content;
        Assert.Contains("222,00 руб.", html);
        Assert.DoesNotContain("НДС по ставкам", html);
        Assert.DoesNotContain("Ордеров без НДС", html);
        Assert.DoesNotContain(">22%<", html);
        var csv = Encoding.UTF8.GetString(Assert.IsType<FileContentResult>(await CashVatCsvAsync(db, reader)).FileContents);
        Assert.Contains("222.00", csv);
        Assert.DoesNotContain("НДС по ставкам", csv);
        Assert.DoesNotContain("Ордера вне разбивки", csv);
        Assert.DoesNotContain("22%", csv);

        Assert.IsType<OkObjectResult>((await controller.UpdateCashBookSettings(new(true), default)).Result);
        Assert.True(await ReadSettingAsync());
        Assert.Equal(22m, Assert.Single(Assert.IsType<CashBookVatSummaryDto>((await ReadBookAsync()).VatSummary).Rates).IncomeVat);
        await db.Users.Where(user => user.Id == admin.Id).ExecuteUpdateAsync(setters => setters.SetProperty(user => user.IsApproved, false));
        Assert.IsType<ForbidResult>((await controller.GetCashBookSettings(default)).Result);
        Assert.IsType<ForbidResult>((await controller.UpdateCashBookSettings(new(false), default)).Result);
        Assert.NotNull((await ReadBookAsync()).VatSummary);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task CashBookVat_UsesOnlyPostedPeriodRowsInGetPrintAndExport(bool postgres)
    {
        await using var fixture = await CreateModelDatabaseAsync(postgres);
        var db = fixture.Db;
        var seed = await SeedAccountScopeAsync(db, admin: false);
        await GrantCashVatExportAsync(db, seed);
        var cash = await AddVatCashAccountAsync(db, seed.Company.Id);
        var other = await AddVatCashAccountAsync(db, seed.Company.Id, "Иная касса");
        var foreign = await AddVatCashAccountAsync(db, seed.Other.Id);
        db.CashOrders.AddRange(
            VatOrder(seed, cash, "БЫЛО", 120, 20, 20, dayOffset: -1),
            VatOrder(seed, cash, "ПОТОМ", 120, 20, 20, dayOffset: 1),
            VatOrder(seed, other, "ДРУГАЯ", 120, 20, 20),
            VatOrder(seed, foreign, "ЧУЖАЯ", 120, 20, 20),
            VatOrder(seed, cash, "ЧЕРНОВИК", 120, 20, 20, status: CashOrderStatus.Draft),
            VatOrder(seed, cash, "ОТМЕНА", 120, 20, 20, status: CashOrderStatus.Cancelled),
            VatOrder(seed, cash, "ПКО-1"),
            VatOrder(seed, cash, "ПКО-2", 61, 22, 11),
            VatOrder(seed, cash, "РКО-1", 244, 22, 44, CashOrderType.Outgoing),
            VatOrder(seed, cash, "ПКО-3", 110, 10, 10),
            VatOrder(seed, cash, "ПКО-4", 50, 0, 0),
            VatOrder(seed, cash, "ПКО-5", 30, null, null));
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        var controller = CompanyCashController(db, seed.Actor.Id);
        var result = await controller.GetCashBook(BankScopeDate, BankScopeDate, moneyAccountId: cash.Id);
        var book = Assert.IsType<CashBookResponseDto>(Assert.IsType<OkObjectResult>(result.Result).Value);
        Assert.Equal(120m, book.OpeningBalance);
        Assert.Equal(373m, book.Income);
        Assert.Equal(244m, book.Expense);
        Assert.Equal(249m, book.ClosingBalance);
        var summary = Assert.IsType<CashBookVatSummaryDto>(book.VatSummary);
        Assert.Equal(1, summary.WithoutRateCount);
        Assert.Equal(0, summary.UnconfirmedCount);
        Assert.Equal(new[] { 0m, 10m, 22m }, summary.Rates.Select(row => row.Rate));
        Assert.Equal(1, summary.Rates[0].IncomingCount);
        Assert.Equal(0m, summary.Rates[0].IncomeVat);
        Assert.Equal(10m, summary.Rates[1].IncomeVat);
        var standard = summary.Rates[2];
        Assert.Equal(2, standard.IncomingCount);
        Assert.Equal(1, standard.OutgoingCount);
        Assert.Equal(33m, standard.IncomeVat);
        Assert.Equal(44m, standard.ExpenseVat);

        var html = Assert.IsType<ContentResult>(await controller.PrintCashBook(BankScopeDate, BankScopeDate, cash.Name)).Content;
        Assert.Contains("НДС по ставкам", html);
        Assert.Contains("22%", html);
        Assert.Contains("33,00 руб.", html);
        Assert.Contains("44,00 руб.", html);
        Assert.DoesNotContain(">20%<", html);
        var csv = Encoding.UTF8.GetString(Assert.IsType<FileContentResult>(await CashVatCsvAsync(db, controller)).FileContents);
        Assert.Contains("НДС по ставкам", csv);
        Assert.Contains("22%", csv);
        Assert.Contains("33.00", csv);
        Assert.Contains("44.00", csv);
        Assert.Contains("Без НДС или ставка не указана", csv);
        Assert.DoesNotContain("20%", csv);
        Assert.False(db.ChangeTracker.HasChanges());
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task CashBookVat_RejectsAmbiguousLinksAndIncompleteOrInconsistentTax(bool postgres)
    {
        await using var fixture = await CreateModelDatabaseAsync(postgres);
        var db = fixture.Db;
        var seed = await SeedAccountScopeAsync(db, admin: false);
        var cash = await AddVatCashAccountAsync(db, seed.Company.Id);
        var other = await AddVatCashAccountAsync(db, seed.Company.Id, "Иная касса");
        var orders = Enumerable.Range(1, 13).Select(id => VatOrder(seed, cash, $"TEST-{id}")).ToArray();
        orders[0].MoneyOperation = null;
        orders[1].MoneyOperation!.VatAmount = null;
        orders[2].MoneyOperation!.VatRate = null;
        orders[3].MoneyOperation!.VatAmount = 21;
        orders[4].MoneyOperation!.Currency = "USD";
        orders[5].MoneyOperation!.Amount = 244;
        orders[6].MoneyOperation!.Date = BankScopeDate.AddDays(-1);
        orders[7].MoneyOperation!.Direction = MoneyOperationDirection.Expense;
        orders[8].MoneyOperation!.AccountingType = MoneyOperationAccountingType.Plan;
        orders[9].MoneyOperation!.Source = MoneyOperationSource.Bank;
        orders[10].MoneyOperation!.MoneyAccountId = other.Id;
        orders[11].MoneyAccountId = orders[11].CompanyId = null;
        var duplicate = VatOrder(seed, cash, "ДУБЛЬ", dayOffset: -1);
        duplicate.MoneyOperation = orders[12].MoneyOperation;
        db.CashOrders.AddRange(orders);
        db.CashOrders.Add(duplicate);
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        var controller = CompanyCashController(db, seed.Actor.Id);
        var result = await controller.GetCashBook(BankScopeDate, BankScopeDate, cash.Name);
        var book = Assert.IsType<CashBookResponseDto>(Assert.IsType<OkObjectResult>(result.Result).Value);
        Assert.Equal(orders.Length, book.IncomingCount);
        Assert.Equal(orders.Length * 122m, book.Income);
        var vat = Assert.IsType<CashBookVatSummaryDto>(book.VatSummary);
        Assert.Empty(vat.Rates);
        Assert.Equal(0, vat.WithoutRateCount);
        Assert.Equal(orders.Length, vat.UnconfirmedCount);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task CashBookVat_SeparatesOrderVisibilityFromOperationAndExportPermissions(bool postgres)
    {
        await using var fixture = await CreateModelDatabaseAsync(postgres);
        var db = fixture.Db;
        var seed = await SeedAccountScopeAsync(db, admin: false);
        var cash = await AddVatCashAccountAsync(db, seed.Company.Id);
        var hidden = VatOrder(seed, cash, "НЕДОСТУПЕН");
        hidden.MoneyOperation!.ResponsibleUserId = null;
        var manual = VatOrder(seed, cash, "РУЧНОЙ");
        manual.MoneyOperation = null;
        db.CashOrders.AddRange(hidden, manual, VatOrder(seed, cash, "ВИДЕН", 110, 10, 10));
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        var controller = CompanyCashController(db, seed.Actor.Id);
        Assert.IsType<ForbidResult>(await controller.PrintCashBook(BankScopeDate, BankScopeDate));
        Assert.IsType<ForbidResult>(await CashVatCsvAsync(db, controller));
        await GrantCashVatExportAsync(db, seed, DataVisibilityScope.Own);

        var result = await controller.GetCashBook(BankScopeDate, BankScopeDate, cash.Name);
        var book = Assert.IsType<CashBookResponseDto>(Assert.IsType<OkObjectResult>(result.Result).Value);
        Assert.Equal(3, book.IncomingCount);
        var vat = Assert.IsType<CashBookVatSummaryDto>(book.VatSummary);
        Assert.Equal(10m, Assert.Single(vat.Rates).Rate);
        Assert.Equal(2, vat.UnconfirmedCount);
        Assert.Equal(0, vat.WithoutRateCount);
        var html = Assert.IsType<ContentResult>(await controller.PrintCashBook(BankScopeDate, BankScopeDate)).Content;
        Assert.DoesNotContain(">22%<", html);
        var csv = Encoding.UTF8.GetString(Assert.IsType<FileContentResult>(await CashVatCsvAsync(db, controller)).FileContents);
        Assert.DoesNotContain("22%", csv);

        await db.RolePermissions.Where(row => row.RoleId == seed.Actor.RoleId && row.Section == RolePermissionCatalog.Payments)
            .ExecuteUpdateAsync(setters => setters.SetProperty(row => row.CanView, false));
        Assert.IsType<ForbidResult>((await controller.GetCashBook(BankScopeDate, BankScopeDate)).Result);
        Assert.IsType<ForbidResult>(await CashVatCsvAsync(db, controller));
        var exportOnly = await controller.PrintCashBook(BankScopeDate, BankScopeDate);
        if (exportOnly is ContentResult print)
            Assert.DoesNotContain("НДС по ставкам", print.Content);
        else
            Assert.IsType<ForbidResult>(exportOnly);
    }
}
