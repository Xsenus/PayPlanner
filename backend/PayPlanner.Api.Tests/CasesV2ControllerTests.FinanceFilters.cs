using System.Text;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Infrastructure;
using PayPlanner.Api.Controllers.V2;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using Xunit;
using FinanceFilters = PayPlanner.Api.Controllers.V2.CasesV2Controller.CaseFinanceFilters;

namespace PayPlanner.Api.Tests;

public partial class CasesV2ControllerTests
{
    private static readonly DateTime FinanceDay = new(2096, 2, 29, 0, 0, 0, DateTimeKind.Utc);

    private static async Task<(User Actor, ClientCase Case)> CreateFinanceCaseAsync(PaymentContext db)
    {
        var actor = await CreateUserAsync(db, "finance-filter@example.test", "Юрист");
        foreach (var section in new[] { RolePermissionCatalog.Payments, RolePermissionCatalog.Accounts, RolePermissionCatalog.Contracts })
            await GrantSectionPermissionAsync(db, actor, section);
        var item = new ClientCase
        {
            Client = new Client { Name = "Заказчик", IsActive = true },
            ResponsibleUserId = actor.Id,
            Title = "Сопровождение",
            FeeAmount = 5000m,
        };
        db.Add(item);
        await db.SaveChangesAsync();
        return (actor, item);
    }

    private static Payment FinanceRow(ClientCase item, string description, decimal amount = 100m, decimal paid = 0m)
        => new()
        {
            ClientCase = item,
            Client = item.Client,
            Description = description,
            Date = FinanceDay,
            PlannedDate = FinanceDay,
            Amount = amount,
            PaidAmount = paid,
            DocumentKind = DocumentKind.Payment,
            Type = PaymentType.Income,
            Status = PaymentStatus.Pending,
        };

    private static async Task<CasesV2Controller.ClientCaseFinanceDetailDto> ReadFilteredFinanceAsync(
        CasesV2Controller controller, int caseId, FinanceFilters? filters = null)
        => Assert.IsType<CasesV2Controller.ClientCaseFinanceDetailDto>(
            Assert.IsType<OkObjectResult>((await controller.GetFinance(caseId, default, filters)).Result).Value);

    private static async Task<string> ReadFinanceCsvAsync(CasesV2Controller controller, int caseId, FinanceFilters? filters = null)
    {
        var file = Assert.IsType<FileContentResult>(await controller.ExportCaseFinanceCsv(caseId, default, filters));
        Assert.True(file.FileContents.AsSpan().StartsWith(Encoding.UTF8.Preamble));
        return Encoding.UTF8.GetString(file.FileContents, 3, file.FileContents.Length - 3);
    }

    [Fact]
    public async Task GetFinance_FiltersAfterInvoiceDeduplicationAndUsesIndependentDocumentDates()
    {
        await using var db = await CreateContextAsync();
        var (actor, item) = await CreateFinanceCaseAsync(db);
        var invoice = FinanceRow(item, "Только представитель");
        invoice.DocumentKind = DocumentKind.Invoice;
        var payment = FinanceRow(item, "Оплата услуг [pp:invoice-items] [{\"id\":42}]", 100m, 100m);
        payment.Date = FinanceDay.AddHours(23);
        payment.PlannedDate = FinanceDay.AddDays(-1);
        payment.PaidDate = FinanceDay.AddDays(1);
        payment.Status = PaymentStatus.Completed;
        payment.Contract = new Contract { Number = "Ф-21", Date = FinanceDay.AddDays(1), Title = "Договор услуг" };
        invoice.Account = payment.Account = "С-12";
        invoice.AccountDate = payment.AccountDate = FinanceDay.AddDays(-1);
        db.AddRange(invoice, payment);
        await db.SaveChangesAsync();
        var controller = CreateController(db, actor);

        var document = await ReadFilteredFinanceAsync(controller, item.Id, new() { DateFrom = "2096-02-29", DateTo = "2096-02-29" });
        Assert.Equal(payment.Id, Assert.Single(document.Payments).Id);
        Assert.Empty(document.Contracts);
        Assert.Empty(document.Invoices);
        Assert.Equal("document", document.Filters!.DateField);
        Assert.Equal("Оплата услуг", document.Payments[0].Description);
        var planned = await ReadFilteredFinanceAsync(controller, item.Id, new() { DateTo = "2096-02-28", DateField = "planned" });
        Assert.Equal(payment.Id, Assert.Single(planned.Payments).Id);
        Assert.Equal("С-12", Assert.Single(planned.Invoices).Number);
        Assert.Empty(planned.Contracts);
        var paid = await ReadFilteredFinanceAsync(controller, item.Id, new() { DateFrom = "2096-03-01", DateField = "paid" });
        Assert.Equal(payment.Id, Assert.Single(paid.Payments).Id);
        Assert.Equal("Ф-21", Assert.Single(paid.Contracts).Number);
        Assert.Empty(paid.Invoices);
        var hidden = await ReadFilteredFinanceAsync(controller, item.Id, new() { Search = "представитель" });
        Assert.Empty(hidden.Payments);
        Assert.Equal(0m, hidden.Totals.IncomeTotal);
        Assert.Empty((await ReadFilteredFinanceAsync(controller, item.Id, new() { Search = "invoice-items" })).Payments);
        Assert.DoesNotContain("invoice-items", await ReadFinanceCsvAsync(controller, item.Id));
    }

    [Fact]
    public async Task GetFinance_ExportUsesAllMatchingPaymentsAndKeepsIncomeAndExpensesSeparate()
    {
        await using var db = await CreateContextAsync();
        var (actor, item) = await CreateFinanceCaseAsync(db);
        var income = Enumerable.Range(1, 12).Select(i => FinanceRow(item, $"Услуга {i}", 10.25m, 1.25m)).ToArray();
        income[0].PaymentOrderNumber = "=SUM(2;3)";
        var expense = FinanceRow(item, "Услуга эксперта", 20.50m, 5m);
        expense.Type = PaymentType.Expense;
        expense.Status = PaymentStatus.Overdue;
        expense.ExpenseClient = item.Client;
        var outside = FinanceRow(item, "Услуга вне периода");
        outside.Date = FinanceDay.AddDays(-1);
        var cancelled = FinanceRow(item, "Услуга отменена");
        cancelled.Status = PaymentStatus.Cancelled;
        var anotherCase = new ClientCase { Client = item.Client, Title = "Другое дело", ResponsibleUserId = actor.Id };
        db.Payments.AddRange(income);
        db.AddRange(expense, outside, cancelled, FinanceRow(item, "Поставка"), FinanceRow(anotherCase, "Услуга по другому делу"));
        await db.SaveChangesAsync();
        var controller = CreateController(db, actor);
        var filters = new FinanceFilters { Search = "УСЛУГА", DateFrom = "2096-02-29", DateTo = "2096-02-29" };
        var result = await ReadFilteredFinanceAsync(controller, item.Id, filters);

        Assert.True(result.CanExport);
        Assert.Equal(filters.DateFrom, result.Filters!.DateFrom);
        Assert.Equal(filters.DateTo, result.Filters.DateTo);
        Assert.Equal(filters.Search, result.Filters.Search);
        Assert.Equal(income.Append(expense).Select(p => p.Id).Order(), result.Payments.Select(p => p.Id).Order());
        Assert.Equal(0m, result.Totals.FeeAmount);
        Assert.Equal(12, result.Totals.IncomeCount);
        Assert.Equal(123m, result.Totals.IncomeTotal);
        Assert.Equal(15m, result.Totals.IncomePaid);
        Assert.Equal(108m, result.Totals.IncomeOutstanding);
        Assert.Equal(108m, result.Totals.IncomePlanned);
        Assert.Equal(0m, result.Totals.IncomeOverdue);
        Assert.Equal(108m, result.Totals.OutstandingBalance);
        Assert.Equal(1, result.Totals.ExpenseCount);
        Assert.Equal(20.50m, result.Totals.ExpenseTotal);
        Assert.Equal(15.50m, result.Totals.ExpenseOutstanding);
        Assert.Equal(15.50m, result.Totals.ExpenseOverdue);
        Assert.Equal(0m, result.Totals.ExpensePlanned);
        Assert.Equal(10m, result.Totals.PaidMargin);
        Assert.Equal(13, result.Calendar.PaymentCount);
        Assert.Equal(143.50m, result.Calendar.PlanTotal);
        Assert.Equal(15.50m, result.Calendar.OverdueTotal);
        Assert.Equal(12, result.Calendar.PlannedCount);
        var csv = await ReadFinanceCsvAsync(controller, item.Id, filters);
        var lines = csv.Split("\r\n", StringSplitOptions.RemoveEmptyEntries);
        Assert.Equal(result.Payments.Count, lines.Count(line => line.StartsWith("\"Платежи\";", StringComparison.Ordinal)));
        Assert.Contains("\"123,00\";\"15,00\";\"108,00\";\"12\"", Assert.Single(lines, line => line.StartsWith("\"Итоги\";\"Доходы\"", StringComparison.Ordinal)));
        Assert.Contains("\"20,50\";\"5,00\";\"15,50\";\"1\"", Assert.Single(lines, line => line.StartsWith("\"Итоги\";\"Расходы\"", StringComparison.Ordinal)));
        Assert.Contains("\"'=SUM(2;3)\"", csv);
        Assert.DoesNotContain("Долг по делу", csv);
        Assert.DoesNotContain("Гонорар", csv);
        Assert.DoesNotContain("другому делу", csv);
        Assert.DoesNotContain("вне периода", csv);
        Assert.DoesNotContain("Поставка", csv);
        var noPaidDate = await ReadFilteredFinanceAsync(controller, item.Id, new() { DateTo = "2096-02-29", DateField = "paid" });
        Assert.Empty(noPaidDate.Payments);
    }

    [Fact]
    public async Task GetFinance_IdenticalLegacyNumbersAreGroupedWithinSellerAndBranch()
    {
        await using var db = await CreateContextAsync();
        var (actor, item) = await CreateFinanceCaseAsync(db);
        var first = new LegalEntity { ShortName = "Компания А" };
        var second = new LegalEntity { ShortName = "Компания Б" };
        var office = new CompanyBranch { LegalEntity = first, Name = "Отделение" };
        db.AddRange(first, second, office);
        await db.SaveChangesAsync();
        foreach (var (company, branch, amount) in new (int, int?, decimal)[]
            { (first.Id, null, 10m), (first.Id, null, 2m), (first.Id, office.Id, 20m), (second.Id, null, 30m) })
        {
            var payment = FinanceRow(item, "Взнос", amount);
            payment.SellerCompanyId = company;
            payment.SellerBranchId = branch;
            payment.LegacyAccountNumber = "С-77";
            payment.LegacyAccountDate = FinanceDay;
            db.Add(payment);
        }
        await db.SaveChangesAsync();
        var denied = await ReadFilteredFinanceAsync(CreateController(db, actor), item.Id, new() { Search = "С-77" });
        Assert.Empty(denied.Invoices);
        Assert.Empty(denied.Payments);

        actor.IsEmployee = true;
        db.SystemSettings.Add(new SystemSetting
        {
            Key = "legalEntities.mainCompanyIds",
            Value = System.Text.Json.JsonSerializer.Serialize(new[] { first.Id, second.Id }),
        });
        db.UserCompanyAccesses.AddRange(
            new UserCompanyAccess { UserId = actor.Id, LegalEntityId = first.Id },
            new UserCompanyAccess { UserId = actor.Id, LegalEntityId = second.Id });
        await db.SaveChangesAsync();
        var result = await ReadFilteredFinanceAsync(CreateController(db, actor), item.Id, new() { Search = "С-77" });
        Assert.Equal(new[] { 12m, 20m, 30m }, result.Invoices.Select(i => i.Amount).Order());
        Assert.Equal(62m, result.Totals.IncomeTotal);
    }

    [Fact]
    public async Task GetFinance_SearchAndExportExcludeHiddenPaymentsContractsAndCases()
    {
        await using var db = await CreateContextAsync();
        var (actor, item) = await CreateFinanceCaseAsync(db);
        await GrantSectionPermissionAsync(db, actor, RolePermissionCatalog.Payments, viewScope: DataVisibilityScope.Own);
        await GrantSectionPermissionAsync(db, actor, RolePermissionCatalog.Contracts, canView: false, canExport: false);
        var visible = FinanceRow(item, "Видимый взнос");
        visible.Client = new Client { Name = "Мой плательщик", ResponsibleUserId = actor.Id, IsActive = true };
        visible.Contract = new Contract { Number = "Закрытый-97", Title = "Закрытый договор", Date = FinanceDay };
        var hiddenCase = new ClientCase { Title = "Чужое дело", Client = item.Client };
        db.AddRange(visible, hiddenCase, FinanceRow(item, "Скрытая операция", 9753m));
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        var controller = CreateController(db, actor);

        foreach (var term in new[] { "Скрытая", "Закрытый" })
        {
            var empty = await ReadFilteredFinanceAsync(controller, item.Id, new() { Search = term });
            Assert.Empty(empty.Payments);
            Assert.Empty(empty.Contracts);
            Assert.Equal(0m, empty.Totals.IncomeTotal);
        }
        var result = await ReadFilteredFinanceAsync(controller, item.Id);
        Assert.False(result.HasCompletePaymentVisibility);
        Assert.True(result.CanExport);
        Assert.Null(Assert.Single(result.Payments).ContractNumber);
        var byName = await ReadFilteredFinanceAsync(controller, item.Id, new() { Search = "  ПЛАТЕЛЬЩИК  " });
        Assert.Equal(visible.Id, Assert.Single(byName.Payments).Id);
        Assert.Equal(100m, result.Totals.IncomeTotal);
        var csv = await ReadFinanceCsvAsync(controller, item.Id);
        Assert.Contains("Суммы рассчитаны по доступным платежам", csv);
        Assert.DoesNotContain("Закрытый", csv);
        Assert.DoesNotContain("Скрытая", csv);
        Assert.DoesNotContain("9753,00", csv);
        Assert.IsType<NotFoundResult>((await controller.GetFinance(hiddenCase.Id, default)).Result);
        Assert.IsType<NotFoundResult>(await controller.ExportCaseFinanceCsv(hiddenCase.Id, default));
    }

    [Theory]
    [InlineData(RolePermissionCatalog.Cases)]
    [InlineData(RolePermissionCatalog.Payments)]
    [InlineData(RolePermissionCatalog.Contracts)]
    [InlineData(RolePermissionCatalog.Accounts)]
    public async Task GetFinance_ExportRechecksEveryRequiredPermission(string section)
    {
        await using var db = await CreateContextAsync();
        var (actor, item) = await CreateFinanceCaseAsync(db);
        var row = FinanceRow(item, "Платёж");
        row.Account = "А-91";
        row.Contract = new Contract { Number = "К-8", Title = "Услуги", Date = FinanceDay };
        db.Add(row);
        await db.SaveChangesAsync();
        var controller = CreateController(db, actor);
        Assert.True((await ReadFilteredFinanceAsync(controller, item.Id)).CanExport);
        var csv = await ReadFinanceCsvAsync(controller, item.Id);
        Assert.Contains("\"Договоры\";\"Договор\";\"\";\"К-8\"", csv);
        Assert.Contains("\"Счета\";\"Счёт\";\"\";\"А-91\"", csv);

        await GrantSectionPermissionAsync(db, actor, section, canExport: false);
        controller = CreateController(db, actor);
        Assert.False((await ReadFilteredFinanceAsync(controller, item.Id)).CanExport);
        Assert.IsType<ForbidResult>(await controller.ExportCaseFinanceCsv(item.Id, default));
    }

    [Fact]
    public async Task GetFinance_InvoiceScopeAppliesBeforeSearchAndExportWithoutHidingVisiblePayments()
    {
        await using var db = await CreateContextAsync();
        var (actor, item) = await CreateFinanceCaseAsync(db);
        await GrantSectionPermissionAsync(db, actor, RolePermissionCatalog.Accounts, viewScope: DataVisibilityScope.Own);
        var own = FinanceRow(item, "Доступная строка");
        own.Client = new Client { Name = "Свой клиент", ResponsibleUserId = actor.Id };
        var other = FinanceRow(item, "Чужая строка");
        own.Account = other.Account = "Д-777";
        db.AddRange(own, other);
        await db.SaveChangesAsync();
        var controller = CreateController(db, actor);
        var filters = new FinanceFilters { Search = "Д-777" };
        var detail = await ReadFilteredFinanceAsync(controller, item.Id, filters);
        Assert.Equal(100m, Assert.Single(detail.Invoices).Amount);
        Assert.False(detail.Invoices[0].CanOpen);
        Assert.Equal(own.Id, Assert.Single(detail.Payments).Id);
        Assert.Equal(100m, detail.Totals.IncomeTotal);
        Assert.DoesNotContain("Чужая строка", await ReadFinanceCsvAsync(controller, item.Id, filters));
        var all = await ReadFilteredFinanceAsync(controller, item.Id);
        Assert.Equal(200m, all.Totals.IncomeTotal);
        Assert.Null(Assert.Single(all.Payments, row => row.Id == other.Id).InvoiceNumber);

        await GrantSectionPermissionAsync(db, actor, RolePermissionCatalog.Accounts, canView: false);
        controller = CreateController(db, actor);
        var denied = await ReadFilteredFinanceAsync(controller, item.Id, filters);
        Assert.Empty(denied.Invoices);
        Assert.Empty(denied.Payments);
        Assert.DoesNotContain("Д-777", await ReadFinanceCsvAsync(controller, item.Id));
        Assert.IsType<ForbidResult>(await controller.ExportCaseFinanceCsv(item.Id, default, new() { Section = "invoices" }));
    }

    [Fact]
    public async Task GetFinance_PartialInvoiceKeepsItsOwnDateAndStatusAcrossSortOrders()
    {
        await using var db = await CreateContextAsync();
        var (actor, item) = await CreateFinanceCaseAsync(db);
        var invoice = FinanceRow(item, "Заголовок", 200m);
        invoice.DocumentKind = DocumentKind.Invoice;
        invoice.Date = FinanceDay.AddDays(-3);
        var pending = FinanceRow(item, "Ожидаемый взнос");
        var paid = FinanceRow(item, "Внесённый взнос", 100m, 100m);
        paid.Date = FinanceDay.AddDays(1);
        paid.PaidDate = FinanceDay.AddDays(-1);
        paid.Status = PaymentStatus.Completed;
        invoice.Account = pending.Account = paid.Account = "Г-007";
        db.AddRange(invoice, pending, paid);
        await db.SaveChangesAsync();
        var controller = CreateController(db, actor);

        var ascending = new FinanceFilters { Order = "asc" };
        var detail = await ReadFilteredFinanceAsync(controller, item.Id, ascending);
        Assert.Equal(new[] { pending.Id, paid.Id }, detail.Payments.Select(row => row.Id));
        Assert.Equal(item.FeeAmount, detail.Totals.FeeAmount);
        Assert.Equal(200m, detail.Totals.IncomeTotal);
        var partial = Assert.Single(detail.Invoices);
        Assert.Equal(invoice.Id, partial.Id);
        Assert.True(partial.CanOpen);
        Assert.Equal(invoice.Date, partial.Date);
        Assert.Equal(100m, partial.OutstandingAmount);
        Assert.Equal("Pending", partial.Status);
        var file = await ReadFinanceCsvAsync(controller, item.Id, ascending);
        Assert.Contains("Гонорар", file);
        Assert.True(file.IndexOf("Ожидаемый взнос", StringComparison.Ordinal) < file.IndexOf("Внесённый взнос", StringComparison.Ordinal));

        var period = new FinanceFilters { DateTo = "2096-02-26", Search = "ожидает", Section = "invoices" };
        var selected = await ReadFilteredFinanceAsync(controller, item.Id, period);
        Assert.Equal(invoice.Id, Assert.Single(selected.Invoices).Id);
        Assert.Empty(selected.Payments);
        Assert.Equal(0m, selected.Totals.IncomeTotal);
        var csv = await ReadFinanceCsvAsync(controller, item.Id, period);
        Assert.Contains("Г-007", csv);
        Assert.DoesNotContain("Внесённый взнос", csv);
        Assert.DoesNotContain("Календарь", csv);
        period.Search = "оплачен";
        Assert.Empty((await ReadFilteredFinanceAsync(controller, item.Id, period)).Invoices);
    }

    [Fact]
    public async Task GetFinance_InvalidFiltersRejectReadAndExport()
    {
        await using var db = await CreateContextAsync();
        var (actor, item) = await CreateFinanceCaseAsync(db);
        var controller = CreateController(db, actor);
        foreach (var filters in new FinanceFilters[]
        {
            new() { DateFrom = "2095-02-29" }, new() { DateTo = "29.02.2096" },
            new() { DateFrom = "2096-03-01", DateTo = "2096-02-29" },
            new() { Order = "wrong" }, new() { Section = "all" }, new() { Search = "a\rb" },
            new() { DateField = "unknown" }, new() { Search = new string('я', 201) },
        })
        {
            var read = await controller.GetFinance(item.Id, default, filters);
            Assert.Equal(400, Assert.IsAssignableFrom<IStatusCodeActionResult>(read.Result).StatusCode);
            var export = await controller.ExportCaseFinanceCsv(item.Id, default, filters);
            Assert.Equal(400, Assert.IsAssignableFrom<IStatusCodeActionResult>(export).StatusCode);
        }
    }
}
