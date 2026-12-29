using Microsoft.AspNetCore.Mvc;
using PayPlanner.Api.Models;
using Xunit;
using FinanceFilters = PayPlanner.Api.Controllers.V2.CasesV2Controller.CaseFinanceFilters;

namespace PayPlanner.Api.Tests;

public partial class CasesV2ControllerTests
{
    private static Payment JournalReceipt(ClientCase item, string description, decimal amount = 100m)
    {
        var row = FinanceRow(item, description, amount, amount);
        row.Status = PaymentStatus.Completed;
        row.PaidDate = FinanceDay;
        row.IsPaid = true;
        return row;
    }

    [Fact]
    public async Task GetFinance_OperationsApplyJournalVisibilityAndFilterByActualDate()
    {
        await using var db = await CreateContextAsync();
        var (actor, item) = await CreateFinanceCaseAsync(db);
        await GrantSectionPermissionAsync(db, actor, RolePermissionCatalog.Payments, viewScope: DataVisibilityScope.Own);
        await GrantSectionPermissionAsync(db, actor, RolePermissionCatalog.Accounts, canView: false, canExport: false);
        item.Client!.ResponsibleUserId = actor.Id;
        var later = JournalReceipt(item, "Отчёт юриста [pp:invoice-items] [{\"id\":7}]", 123.45m);
        later.LastPaymentDate = FinanceDay.AddDays(1);
        later.PaymentOrderNumber = "  =SUM(1;2)";
        var earlier = JournalReceipt(item, "Отчёт эксперта", 56.78m);
        earlier.Type = PaymentType.Expense;
        earlier.ExpenseClient = item.Client;
        var pending = FinanceRow(item, "Отчёт запланирован");
        var unrelated = JournalReceipt(new ClientCase { Title = "Другое дело", Client = item.Client }, "Чужое дело");
        var forbiddenCompany = JournalReceipt(item, "Компания без доступа");
        var company = new LegalEntity { ShortName = "Другой продавец" };
        db.Add(company);
        await db.SaveChangesAsync();
        forbiddenCompany.SellerCompanyId = company.Id;
        foreach (var payment in new[] { earlier, later, pending, unrelated, forbiddenCompany })
            payment.Responsibles.Add(new PaymentResponsible { UserId = actor.Id });
        // Видимость по клиенту открывает платёж в деле, но не назначает пользователя ответственным в журнале.
        var unassigned = JournalReceipt(item, "Не назначено");
        db.AddRange(later, earlier, pending, unrelated, forbiddenCompany, unassigned);
        await db.SaveChangesAsync();
        var controller = CreateController(db, actor);
        var all = await ReadFilteredFinanceAsync(controller, item.Id);
        Assert.Contains(all.Payments, p => p.Id == unassigned.Id);
        Assert.Empty(all.Operations);

        var filters = new FinanceFilters { Section = "operations" };
        var journal = await ReadFilteredFinanceAsync(controller, item.Id, filters);
        Assert.Equal(new[] { -later.Id, -earlier.Id }, journal.Operations.Select(row => row.Id));
        Assert.Equal(new[] { "Доход", "Расход" }, journal.Operations.Select(row => row.Direction));
        Assert.Equal("Отчёт юриста", journal.Operations[0].Description);
        Assert.Equal("RUB", journal.Operations[0].Currency);
        Assert.Equal(123.45m, journal.Operations[0].Amount);
        Assert.Empty(journal.Payments);
        Assert.Equal(0m, journal.Totals.IncomePaid);
        Assert.True(journal.CanExport);

        filters.Order = "asc";
        filters.Search = "ОТЧЕТ";
        var sorted = await ReadFilteredFinanceAsync(controller, item.Id, filters);
        Assert.Equal(new[] { -earlier.Id, -later.Id }, sorted.Operations.Select(row => row.Id));
        filters.DateFrom = filters.DateTo = "2096-03-01";
        Assert.Equal(-later.Id, Assert.Single((await ReadFilteredFinanceAsync(controller, item.Id, filters)).Operations).Id);
        var csv = await ReadFinanceCsvAsync(controller, item.Id, filters);
        Assert.Contains("Отчёт юриста", csv);
        Assert.Contains("123,45", csv);
        Assert.Contains("'  =SUM(1;2)", csv);
        Assert.DoesNotContain("invoice-items", csv);
        Assert.DoesNotContain("Отчёт эксперта", csv);
        Assert.DoesNotContain("Итоги", csv);
        Assert.DoesNotContain("Не назначено", csv);
        await GrantSectionPermissionAsync(db, actor, RolePermissionCatalog.Payments, canExport: false, viewScope: DataVisibilityScope.Own);
        Assert.IsType<ForbidResult>(await CreateController(db, actor).ExportCaseFinanceCsv(item.Id, default, filters));
    }

    [Fact]
    public async Task GetFinance_OperationsRequireExactSystemKeysForActualRefunds()
    {
        await using var db = await CreateContextAsync();
        var (actor, item) = await CreateFinanceCaseAsync(db);
        var advance = FinanceRow(item, "Аванс", 100m, 15m);
        advance.Status = PaymentStatus.Processing;
        advance.AdvanceReviewStatus = PaymentAdvanceReviewStatus.Refunded;
        var overpaid = JournalReceipt(item, "Оплата");
        overpaid.SystemNotes = "Переплата 15,00 ₽ оформлена к возврату клиенту.";
        var outside = JournalReceipt(new ClientCase { Title = "Другое дело", Client = item.Client }, "Аванс");
        outside.AdvanceReviewStatus = PaymentAdvanceReviewStatus.Refunded;
        db.AddRange(advance, overpaid, outside);
        await db.SaveChangesAsync();

        static string AdvanceKey(Payment p)
            => $"Возврат нераспределенного аванса по платежу #{p.Id}. payment-unallocated-advance-refund-operation:{p.Id}";
        MoneyOperation Refund(string key, string purpose) => new()
        {
            Direction = MoneyOperationDirection.Expense,
            AccountingType = MoneyOperationAccountingType.Fact,
            Source = MoneyOperationSource.Bank,
            Currency = "RUB",
            Amount = 15m,
            PaidAmount = 15m,
            CategoryName = "Возврат клиенту",
            MatchStatus = MoneyOperationMatchStatus.Matched,
            MatchComment = key,
            Purpose = purpose,
            Date = FinanceDay,
            MatchedAt = FinanceDay,
        };
        var returned = Refund(AdvanceKey(advance), "Возврат аванса");
        var excess = Refund($"Возврат переплаты по платежу #{overpaid.Id}. payment-overpayment-refund:{overpaid.Id}",
            "Возврат переплаты");
        var planned = Refund(AdvanceKey(advance), "План");
        planned.AccountingType = MoneyOperationAccountingType.Plan;
        var ignored = Refund(AdvanceKey(advance), "Не подтверждено");
        ignored.MatchStatus = MoneyOperationMatchStatus.Ignored;
        db.AddRange(returned, excess, planned, ignored, Refund(AdvanceKey(outside), "Чужой аванс"),
            Refund(AdvanceKey(overpaid), "Нет решения об авансе"),
            Refund(AdvanceKey(advance) + "0", "Похожий ключ"), Refund("Текст", AdvanceKey(advance)));
        await db.SaveChangesAsync();
        var controller = CreateController(db, actor);
        var facts = await ReadFilteredFinanceAsync(controller, item.Id, new() { Section = "operations" });
        Assert.DoesNotContain(facts.Operations, row => row.Id == -advance.Id);
        Assert.Contains(facts.Operations, row => row.Id == returned.Id);
        var filters = new FinanceFilters { Section = "operations", Search = "возврат клиенту" };
        var journal = await ReadFilteredFinanceAsync(controller, item.Id, filters);
        Assert.Equal(new[] { returned.Id, excess.Id }.Order(), journal.Operations.Select(row => row.Id).Order());
        Assert.All(journal.Operations, row => Assert.Equal("Расход", row.Direction));
        var csv = await ReadFinanceCsvAsync(controller, item.Id, filters);
        Assert.Contains("Возврат аванса", csv);
        Assert.Contains("Возврат переплаты", csv);
        Assert.DoesNotContain("payment-", csv);
        Assert.DoesNotContain("Похожий ключ", csv);
        Assert.DoesNotContain("Чужой аванс", csv);
        filters.Search = "payment-unallocated";
        Assert.Empty((await ReadFilteredFinanceAsync(controller, item.Id, filters)).Operations);
    }

    [Fact]
    public async Task GetFinance_OperationsOnlyIncludeMovementsForAnAuthorizedInvoiceOfTheSameSeller()
    {
        await using var db = await CreateContextAsync();
        var (actor, item) = await CreateFinanceCaseAsync(db);
        actor.IsEmployee = true;
        var first = new LegalEntity { ShortName = "Первый продавец" };
        var second = new LegalEntity { ShortName = "Второй продавец" };
        db.AddRange(first, second);
        await db.SaveChangesAsync();
        db.AddRange(new SystemSetting { Key = "legalEntities.mainCompanyIds", Value = $"[{first.Id},{second.Id}]" },
            new UserCompanyAccess { UserId = actor.Id, LegalEntityId = first.Id },
            new UserCompanyAccess { UserId = actor.Id, LegalEntityId = second.Id });
        var bank = new MoneyAccount { Name = "Первый счёт", Source = MoneyOperationSource.Bank, Company = first, Currency = "EUR" };
        var wrongBank = new MoneyAccount { Name = "Другой счёт", Source = MoneyOperationSource.Bank, Company = second, Currency = "EUR" };
        var invoice = new Invoice { Number = "С-42", Date = FinanceDay };
        var header = JournalReceipt(item, "Счёт");
        header.DocumentKind = DocumentKind.Invoice;
        var paid = JournalReceipt(item, "Учтено по счёту");
        header.Invoice = paid.Invoice = invoice;
        header.SellerCompanyId = paid.SellerCompanyId = first.Id;
        MoneyOperation Movement(string text, MoneyAccount account, Invoice? link) => new()
        {
            LinkedInvoice = link,
            PaidInvoiceNumber = invoice.Number,
            MoneyAccount = account,
            CounterpartyName = item.Client!.Name,
            Amount = 100m,
            Currency = "EUR",
            Purpose = text,
            Date = FinanceDay,
            Source = MoneyOperationSource.Bank,
            Direction = MoneyOperationDirection.Income,
            AccountingType = MoneyOperationAccountingType.Fact,
            MatchStatus = MoneyOperationMatchStatus.Matched,
        };
        var actual = Movement("Поступление по счёту", bank, invoice);
        var otherDirection = Movement("Другое направление", bank, invoice);
        otherDirection.Direction = MoneyOperationDirection.Expense;
        db.AddRange(header, paid, actual, otherDirection, Movement("Другой продавец", wrongBank, invoice),
            Movement("Совпадение номера", bank, null),
            Movement("То же имя", bank, new Invoice { Number = invoice.Number, Date = FinanceDay }));
        await db.SaveChangesAsync();
        var filters = new FinanceFilters { Section = "operations" };
        var controller = CreateController(db, actor);
        var detail = await ReadFilteredFinanceAsync(controller, item.Id, filters);
        var operation = Assert.Single(detail.Operations);
        Assert.Equal(actual.Id, operation.Id);
        Assert.Equal("EUR", operation.Currency);
        Assert.Equal(100m, operation.Amount);
        Assert.True(detail.CanExport);
        var csv = await ReadFinanceCsvAsync(controller, item.Id, filters);
        Assert.Contains("Поступление по счёту", csv);
        Assert.Contains("EUR", csv);
        Assert.DoesNotContain("Учтено по счёту", csv);
        Assert.DoesNotContain("Другой продавец", csv);

        await GrantSectionPermissionAsync(db, actor, RolePermissionCatalog.Accounts, canExport: false);
        controller = CreateController(db, actor);
        Assert.False((await ReadFilteredFinanceAsync(controller, item.Id, filters)).CanExport);
        Assert.IsType<ForbidResult>(await controller.ExportCaseFinanceCsv(item.Id, default, filters));
        await GrantSectionPermissionAsync(db, actor, RolePermissionCatalog.Accounts, viewScope: DataVisibilityScope.Own);
        Assert.Empty((await ReadFilteredFinanceAsync(CreateController(db, actor), item.Id, filters)).Operations);
    }
}
