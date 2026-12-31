using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Controllers.V2;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using Xunit;
using RegistryPage = PayPlanner.Api.Controllers.V2.CasesV2Controller.FinanceRegistryPage;
using RegistryQuery = PayPlanner.Api.Controllers.V2.CasesV2Controller.FinanceRegistryQuery;

namespace PayPlanner.Api.Tests;

public partial class CasesV2ControllerTests
{
    private sealed record RegistryCase(User Actor, ClientCase Case, LegalEntity First, LegalEntity Second);

    private static DateTime RegistryDate(int day) => new(2026, 3, day, 0, 0, 0, DateTimeKind.Utc);

    private static async Task<RegistryCase> SeedRegistryCaseAsync(PaymentContext db)
    {
        var actor = await CreateUserAsync(db, "registry@example.test", "Сотрудник", DataVisibilityScope.All);
        actor.IsEmployee = true;
        foreach (var section in new[] { RolePermissionCatalog.Payments, RolePermissionCatalog.Accounts,
            RolePermissionCatalog.Contracts, RolePermissionCatalog.Acts, RolePermissionCatalog.Clients })
        {
            await GrantSectionPermissionAsync(db, actor, section);
        }

        var clientCase = new ClientCase
        {
            Title = "Проверка расчётов",
            Client = new Client { Name = "Клиент", ResponsibleUserId = actor.Id },
            ResponsibleUserId = actor.Id,
        };
        var first = new LegalEntity { ShortName = "Company A" };
        var second = new LegalEntity { ShortName = "Company B" };
        db.AddRange(clientCase, first, second);
        await db.SaveChangesAsync();
        db.SystemSettings.Add(new SystemSetting
        {
            Key = "legalEntities.mainCompanyIds",
            Value = JsonSerializer.Serialize(new[] { first.Id, second.Id }),
        });
        db.UserCompanyAccesses.AddRange(
            new UserCompanyAccess { UserId = actor.Id, LegalEntityId = first.Id },
            new UserCompanyAccess { UserId = actor.Id, LegalEntityId = second.Id });
        await db.SaveChangesAsync();
        return new(actor, clientCase, first, second);
    }

    private static Payment RegistryPayment(RegistryCase seed, int? companyId, decimal amount, decimal paid,
        string description, PaymentType type = PaymentType.Income, int day = 5)
        => new()
        {
            ClientCase = seed.Case,
            Client = seed.Case.Client,
            SellerCompanyId = companyId,
            DocumentKind = DocumentKind.Payment,
            Type = type,
            Date = RegistryDate(day),
            PlannedDate = RegistryDate(day),
            PaidDate = paid > 0 ? RegistryDate(day) : null,
            Status = paid == amount ? PaymentStatus.Completed : PaymentStatus.Pending,
            IsPaid = paid == amount,
            Description = description,
            Amount = amount,
            PaidAmount = paid,
        };

    private static Payment RegistryInvoice(RegistryCase seed, int companyId, decimal amount, decimal paid,
        PaymentType type = PaymentType.Income)
    {
        var header = RegistryPayment(seed, companyId, amount, paid, "Счёт", type);
        header.DocumentKind = DocumentKind.Invoice;
        header.Invoice = new Invoice { Number = "INV-17", Date = RegistryDate(2) };
        header.Account = header.Invoice.Number;
        header.AccountDate = header.Invoice.Date;
        return header;
    }

    private static MoneyAccount RegistryAccount(int companyId)
        => new() { Name = "Банк", CompanyId = companyId, Source = MoneyOperationSource.Bank };

    private static MoneyOperation RegistryOperation(Payment header, decimal amount, MoneyAccount account)
        => new()
        {
            Source = MoneyOperationSource.Bank,
            MoneyAccount = account,
            LinkedInvoice = header.Invoice,
            ResponsibleUserId = header.ClientCase!.ResponsibleUserId,
            AccountingType = MoneyOperationAccountingType.Fact,
            MatchStatus = MoneyOperationMatchStatus.Matched,
            Direction = header.Type == PaymentType.Income ? MoneyOperationDirection.Income : MoneyOperationDirection.Expense,
            Currency = "RUB",
            Date = RegistryDate(6),
            Amount = amount,
        };

    private static async Task<RegistryPage> ReadRegistryAsync(PaymentContext db, RegistryCase seed, RegistryQuery? query = null)
    {
        var result = await CreateController(db, seed.Actor).GetFinanceRegistry(seed.Case.Id, query ?? new());
        return Assert.IsType<RegistryPage>(Assert.IsType<OkObjectResult>(result.Result).Value);
    }

    [Fact]
    public async Task GetFinanceRegistry_ShowsLateCashAndOnlyConfirmedRefundWithoutAllocatingEither()
    {
        await using var db = await CreateContextAsync();
        var seed = await SeedRegistryCaseAsync(db);
        var company = seed.First.Id;
        var header = RegistryInvoice(seed, company, 100m, 0m);
        var bank = RegistryAccount(company);
        var batch = new BankStatementImportBatch { MoneyAccount = bank, CompanyId = company };
        var receipt = RegistryOperation(header, 30m, bank);
        var refund = RegistryOperation(header, 30m, bank);
        foreach (var operation in new[] { receipt, refund })
        {
            operation.LinkedInvoice = null;
            operation.SourceMovementKey = Guid.NewGuid().ToString("N");
            operation.BankStatementImportBatch = batch;
        }
        receipt.MatchStatus = MoneyOperationMatchStatus.ClarificationRequired;
        refund.Direction = MoneyOperationDirection.Expense;
        var late = new BankLateInvoiceReceipt
        {
            MoneyOperation = receipt,
            Invoice = header.Invoice,
            RefundTask = new TaskJournalItem { Title = "Возврат", DueAt = RegistryDate(7) },
        };
        db.AddRange(header, late, refund);
        await db.SaveChangesAsync();

        var pending = await ReadRegistryAsync(db, seed);
        Assert.Equal($"operation:{receipt.Id}", Assert.Single(pending.Items, x => x.Kind == "operation").Key);
        Assert.Equal(0m, Assert.Single(pending.Totals).Expense.Actual);

        late.RefundBankOperation = refund;
        await db.SaveChangesAsync();
        var confirmed = await ReadRegistryAsync(db, seed);
        var totals = Assert.Single(confirmed.Totals);
        Assert.Equal(30m, totals.Income.Actual);
        Assert.Equal(30m, totals.Expense.Actual);
        Assert.Equal(0m, totals.Income.Paid);
        Assert.Equal(2, confirmed.Items.Count(x => x.Kind == "operation"));
        Assert.Contains(confirmed.Items, x => x.Key == $"operation:{refund.Id}" && x.Title == "Возврат позднего поступления по счёту №INV-17");
        var search = new RegistryQuery { Search = "inv-17", Kind = "operation" };
        var byInvoice = await ReadRegistryAsync(db, seed, search);
        Assert.Equal(2, byInvoice.Total);
        Assert.Equal(30m, Assert.Single(byInvoice.Totals).Income.Actual);
        Assert.Equal(30m, Assert.Single(byInvoice.Totals).Expense.Actual);

        await GrantSectionPermissionAsync(db, seed.Actor, RolePermissionCatalog.Payments, viewScope: DataVisibilityScope.Own);
        var colleague = await CreateUserAsync(db, "late-hidden@example.test", "Коллега");
        refund.ResponsibleUserId = colleague.Id;
        await db.SaveChangesAsync();
        var own = await ReadRegistryAsync(db, seed);
        Assert.Equal($"operation:{receipt.Id}", Assert.Single(own.Items, x => x.Kind == "operation").Key);
        Assert.Equal(0m, Assert.Single(own.Totals).Expense.Actual);
        Assert.Equal($"operation:{receipt.Id}", Assert.Single((await ReadRegistryAsync(db, seed, search)).Items).Key);

        batch.CompanyId = seed.Second.Id;
        await db.SaveChangesAsync();
        Assert.DoesNotContain((await ReadRegistryAsync(db, seed)).Items, x => x.Kind == "operation");
    }

    [Fact]
    public async Task GetFinanceRegistry_ReconcilesTwoSellersWithoutAddingHeadersSchedulesAndCash()
    {
        await using var db = await CreateContextAsync();
        var seed = await SeedRegistryCaseAsync(db);
        var a = seed.First.Id;
        var b = seed.Second.Id;
        var header = RegistryInvoice(seed, a, 120.45m, 45.20m);
        header.InvoiceClientCases.Add(new InvoiceClientCase { ClientCase = seed.Case });
        var schedule = RegistryPayment(seed, a, 120.45m, 45.20m, "Частичная оплата");
        schedule.Invoice = header.Invoice;
        var firstBank = RegistryAccount(a);
        var secondBank = RegistryAccount(b);
        var advance = RegistryOperation(header, 41.20m, firstBank);
        advance.IsAdvancePayment = true;
        var expense = RegistryInvoice(seed, b, 210m, 40.15m, PaymentType.Expense);
        var debit = RegistryOperation(expense, 50.15m, secondBank);
        var standaloneExpense = RegistryPayment(seed, a, 17.30m, 17.30m, "Возврат", PaymentType.Expense);
        var standaloneIncome = RegistryPayment(seed, b, 25.55m, 25.55m, "Разовая оплата");

        var plan = RegistryOperation(header, 500m, firstBank);
        plan.AccountingType = MoneyOperationAccountingType.Plan;
        var transfer = RegistryOperation(header, 600m, firstBank);
        transfer.Direction = MoneyOperationDirection.Transfer;
        var mismatched = RegistryOperation(header, 700m, secondBank);
        var unmatched = RegistryOperation(header, 710m, firstBank);
        unmatched.MatchStatus = MoneyOperationMatchStatus.ClarificationRequired;
        var cancelled = RegistryPayment(seed, a, 800m, 0m, "Отмена");
        cancelled.Status = PaymentStatus.Cancelled;
        var otherCase = RegistryPayment(seed, a, 900m, 900m, "Другое дело");
        otherCase.ClientCase = new ClientCase { Client = seed.Case.Client, Title = "Другое дело" };
        db.AddRange(header, schedule, advance, expense, debit, standaloneExpense, standaloneIncome,
            plan, transfer, mismatched, unmatched, cancelled, otherCase);
        await db.SaveChangesAsync();

        var page = await ReadRegistryAsync(db, seed);
        Assert.Equal(seed.Case.Id, page.CaseId);
        Assert.Equal(2, page.Totals.Count);
        var first = Assert.Single(page.Totals, x => x.CompanyId == a);
        Assert.Equal(seed.First.ShortName, first.CompanyName);
        Assert.Equal(120.45m, first.Income.Accrued);
        Assert.Equal(45.20m, first.Income.Paid);
        Assert.Equal(75.25m, first.Income.Outstanding);
        Assert.Equal(41.20m, first.Income.Actual);
        Assert.Equal(4m, first.Income.Difference);
        Assert.Equal(17.30m, first.Expense.Accrued);
        Assert.Equal(17.30m, first.Expense.Actual);
        Assert.Equal(0m, first.Expense.Difference);
        var second = Assert.Single(page.Totals, x => x.CompanyId == b);
        Assert.Equal(25.55m, second.Income.Paid);
        Assert.Equal(25.55m, second.Income.Actual);
        Assert.Equal(210m, second.Expense.Accrued);
        Assert.Equal(40.15m, second.Expense.Paid);
        Assert.Equal(169.85m, second.Expense.Outstanding);
        Assert.Equal(50.15m, second.Expense.Actual);
        Assert.Equal(-10m, second.Expense.Difference);
        Assert.Equal(page.Total, page.Items.Select(x => x.Key).Distinct().Count());
        Assert.Null(Assert.Single(page.Items, x => x.Kind == "invoice" && x.DocumentId == header.Id).Paid);
        Assert.Equal(40.15m, Assert.Single(page.Items, x => x.Kind == "invoice" && x.DocumentId == expense.Id).Paid);
        Assert.DoesNotContain(page.Items, x => x.Kind == "payment" && (x.DocumentId == cancelled.Id || x.DocumentId == otherCase.Id));

        var operations = await ReadRegistryAsync(db, seed, new() { Kind = "operation", CompanyId = a });
        Assert.Equal(2, operations.Total);
        Assert.All(operations.Items, x =>
        {
            Assert.Equal(a, x.CompanyId);
            Assert.Null(x.DocumentId);
        });
        var receipt = Assert.Single(operations.Items, x => x.Key == $"operation:{advance.Id}");
        Assert.Equal(new DateOnly(2026, 3, 6), receipt.Date);
        Assert.Equal("Аванс", receipt.Status);
        Assert.Contains(operations.Items, x => x.Key == $"operation:{-standaloneExpense.Id}");
        var filtered = Assert.Single(operations.Totals);
        Assert.Equal(0m, filtered.Income.Accrued);
        Assert.Equal(41.20m, filtered.Income.Actual);
        Assert.Equal(17.30m, filtered.Expense.Actual);
    }

    [Fact]
    public async Task GetFinanceRegistry_ExcludesSharedInvoiceCashAndDoesNotConvertForeignCurrencyToRubles()
    {
        await using var db = await CreateContextAsync();
        var seed = await SeedRegistryCaseAsync(db);
        var company = seed.First.Id;
        var shared = RegistryInvoice(seed, company, 500m, 100m);
        var other = new ClientCase { Client = seed.Case.Client, Title = "Соседнее дело" };
        shared.InvoiceClientCases.Add(new InvoiceClientCase { ClientCase = other });
        var ordinary = RegistryInvoice(seed, company, 100m, 10m);
        var rubles = RegistryAccount(company);
        var foreignBank = RegistryAccount(company);
        foreignBank.Currency = "EUR";
        foreignBank.Name = "Счёт в евро";
        var euros = RegistryOperation(ordinary, 1200m, foreignBank);
        euros.Currency = "EUR";
        db.AddRange(shared, ordinary, RegistryOperation(shared, 100m, rubles),
            RegistryOperation(ordinary, 10m, rubles), euros);
        await db.SaveChangesAsync();

        var page = await ReadRegistryAsync(db, seed);
        Assert.True(page.Limited);
        Assert.Equal(10m, Assert.Single(page.Totals).Income.Actual);
        Assert.Single(page.Items, x => x.Kind == "operation" && x.Currency == "RUB" && x.Amount == 10m);
        Assert.Single(page.Items, x => x.Kind == "operation" && x.Currency == "EUR" && x.Amount == 1200m);
        Assert.DoesNotContain(page.Items, x => x.Kind == "operation" && x.Amount == 100m);
    }

    [Fact]
    public async Task GetFinanceRegistry_RestrictsMoneyFactsByResponsibleEvenForAVisibleCaseAndCompany()
    {
        await using var db = await CreateContextAsync();
        var seed = await SeedRegistryCaseAsync(db);
        var colleague = await CreateUserAsync(db, "journal-other@example.test", "Коллега");
        await GrantSectionPermissionAsync(db, seed.Actor, RolePermissionCatalog.Payments, viewScope: DataVisibilityScope.Own);
        var company = seed.First.Id;
        var header = RegistryInvoice(seed, company, 50m, 30m);
        var bank = RegistryAccount(company);
        var visible = RegistryOperation(header, 5m, bank);
        var hidden = RegistryOperation(header, 25m, bank);
        hidden.ResponsibleUserId = colleague.Id;
        hidden.PaymentOrderNumber = "PRIVATE-FACT";
        db.AddRange(header, visible, hidden);
        await db.SaveChangesAsync();

        var page = await ReadRegistryAsync(db, seed);
        Assert.True(page.Limited);
        Assert.Equal(5m, Assert.Single(page.Totals).Income.Actual);
        Assert.Equal($"operation:{visible.Id}", Assert.Single(page.Items, x => x.Kind == "operation").Key);
        Assert.DoesNotContain("PRIVATE-FACT", JsonSerializer.Serialize(page));
    }

    [Fact]
    public async Task GetFinanceRegistry_ResolvesLinkedDocumentsOnceAndRechecksEachSection()
    {
        await using var db = await CreateContextAsync();
        var seed = await SeedRegistryCaseAsync(db);
        var a = seed.First.Id;
        var header = RegistryInvoice(seed, a, 150.25m, 30.15m);
        var contract = new Contract { SellerCompanyId = a, Number = "CON-7", Amount = 9900m, Date = RegistryDate(1) };
        header.Contract = contract;
        var act = new Act { Invoice = header, SellerCompanyId = a, Number = "ACT-3", Amount = 800m, Date = RegistryDate(2) };
        var power = new PowerOfAttorney { ClientId = seed.Case.ClientId!.Value, Number = "POA-4", IssuedAt = RegistryDate(3) };
        var unlinked = new Act
        {
            Client = seed.Case.Client,
            SellerCompanyId = a,
            InvoiceNumber = header.Account,
            Number = "UNLINKED",
            Date = RegistryDate(3),
        };
        var wrongContract = new Contract { SellerCompanyId = seed.Second.Id, Number = "WRONG-CON", Date = RegistryDate(1) };
        db.Add(new ContractInvoice { Contract = wrongContract, Invoice = header });
        var wrongSeller = new Act { Invoice = header, SellerCompanyId = seed.Second.Id, Number = "WRONG-SELLER", Date = RegistryDate(3) };
        db.AddRange(header, contract, act, unlinked, wrongSeller, power, RegistryOperation(header, 30.15m, RegistryAccount(a)),
            new ClientCaseContract { ClientCase = seed.Case, Contract = contract },
            new ContractInvoice { Contract = contract, Invoice = header });
        await db.SaveChangesAsync();

        var page = await ReadRegistryAsync(db, seed);
        Assert.Single(page.Items, x => x.Kind == "contract" && x.DocumentId == contract.Id);
        Assert.DoesNotContain(page.Items, x => x.Kind == "contract" && x.DocumentId == wrongContract.Id);
        Assert.DoesNotContain(page.Totals, total => total.CompanyId == 0);
        Assert.Single(page.Items, x => x.Kind == "act" && x.DocumentId == act.Id);
        Assert.DoesNotContain(page.Items, x => x.Number == unlinked.Number || x.Number == wrongSeller.Number);
        var clientPower = Assert.Single(page.Items, x => x.Kind == "powerOfAttorney");
        Assert.Equal(0, clientPower.CompanyId);
        Assert.Null(clientPower.DocumentId);
        Assert.Equal(power.Number, clientPower.Number);
        Assert.Equal(150.25m, Assert.Single(page.Totals, x => x.CompanyId == a).Income.Accrued);

        foreach (var section in new[] { RolePermissionCatalog.Accounts, RolePermissionCatalog.Clients,
            RolePermissionCatalog.Contracts, RolePermissionCatalog.Acts })
        {
            await GrantSectionPermissionAsync(db, seed.Actor, section, canView: false);
        }
        var denied = await ReadRegistryAsync(db, seed);
        Assert.DoesNotContain(denied.Items, x => x.Kind is "act" or "contract" or "invoice" or "powerOfAttorney" or "operation");
        var json = JsonSerializer.Serialize(denied);
        foreach (var marker in new[] { contract.Number, act.Number, power.Number, header.Account! })
        {
            Assert.DoesNotContain(marker, json);
        }
    }

    [Fact]
    public async Task GetFinanceRegistry_RevokedCompanyCannotLeakThroughSearchOptionsTotalsOrExistingFinanceTab()
    {
        await using var db = await CreateContextAsync();
        var seed = await SeedRegistryCaseAsync(db);
        var hidden = RegistryPayment(seed, seed.Second.Id, 999m, 999m, "PRIVATE-SELLER");
        var inaccessibleHeader = RegistryInvoice(seed, seed.Second.Id, 80m, 20m);
        var unassignedChild = RegistryPayment(seed, null, 80m, 20m, "PRIVATE-INSTALLMENT");
        unassignedChild.Invoice = inaccessibleHeader.Invoice;
        db.AddRange(inaccessibleHeader, unassignedChild);
        var branch = new CompanyBranch { LegalEntityId = seed.Second.Id, Name = "Second office" };
        db.AddRange(hidden, branch, RegistryPayment(seed, seed.First.Id, 17m, 0m, "Visible"),
            RegistryPayment(seed, null, 3m, 0m, "Legacy"));
        await db.SaveChangesAsync();
        var contradiction = RegistryPayment(seed, seed.First.Id, 50m, 0m, "PRIVATE-BRANCH");
        contradiction.SellerBranchId = branch.Id;
        db.Payments.Add(contradiction);
        await db.SaveChangesAsync();
        Assert.Contains((await ReadRegistryAsync(db, seed)).Items, x => x.CompanyId == seed.Second.Id);

        await db.UserCompanyAccesses.Where(x => x.UserId == seed.Actor.Id && x.LegalEntityId == seed.Second.Id).ExecuteDeleteAsync();
        var page = await ReadRegistryAsync(db, seed);
        Assert.True(page.Limited);
        Assert.DoesNotContain(page.Companies, x => x.CompanyId == seed.Second.Id);
        Assert.DoesNotContain(page.Totals, x => x.CompanyId == seed.Second.Id);
        Assert.Equal(17m, Assert.Single(page.Totals, x => x.CompanyId == seed.First.Id).Income.Accrued);
        Assert.DoesNotContain("PRIVATE-", JsonSerializer.Serialize(page));
        Assert.DoesNotContain(seed.Second.ShortName, JsonSerializer.Serialize(page));
        var legacy = await ReadRegistryAsync(db, seed, new() { CompanyId = 0 });
        Assert.Equal(3m, Assert.Single(legacy.Totals).Income.Accrued);
        Assert.Equal(0, Assert.Single(legacy.Items).CompanyId);
        foreach (var query in new RegistryQuery[]
        {
            new() { Search = "PRIVATE-" }, new() { CompanyId = seed.Second.Id }, new() { CompanyId = int.MaxValue },
        })
        {
            var empty = await ReadRegistryAsync(db, seed, query);
            Assert.Equal(0, empty.Total);
            Assert.Empty(empty.Totals);
            Assert.Empty(empty.Items);
        }

        var result = await CreateController(db, seed.Actor).GetFinance(seed.Case.Id, default);
        var oldTab = Assert.IsType<CasesV2Controller.ClientCaseFinanceDetailDto>(Assert.IsType<OkObjectResult>(result.Result).Value);
        Assert.DoesNotContain("PRIVATE-", JsonSerializer.Serialize(oldTab));
        Assert.Equal(20m, oldTab.Totals.IncomeTotal);
        Assert.False(oldTab.HasCompletePaymentVisibility);

        var detail = Assert.IsType<ClientCase>(Assert.IsType<OkObjectResult>(
            await CreateController(db, seed.Actor).GetById(seed.Case.Id, default)).Value);
        Assert.False(detail.HasCompletePaymentVisibility);
        Assert.Equal(20m, detail.IncomeTotal);
        Assert.Equal(2, detail.Payments.Count);
        Assert.DoesNotContain(detail.Payments, payment => payment.Description.Contains("PRIVATE-"));
        var summary = Assert.IsType<CasesV2Controller.ClientCaseSummaryDto>(Assert.IsType<OkObjectResult>(
            (await CreateController(db, seed.Actor).GetSummary(seed.Case.Id, default)).Result).Value);
        Assert.False(summary.HasCompletePaymentVisibility);
        Assert.Equal(0m, summary.PaidAmount);
    }

    [Fact]
    public async Task GetFinanceSummary_KeepsOnlyAnIsolatedVisibleHeaderForAnotherClientsHiddenPayment()
    {
        await using var db = await CreateContextAsync();
        var seed = await SeedRegistryCaseAsync(db);
        await GrantSectionPermissionAsync(db, seed.Actor, RolePermissionCatalog.Payments, viewScope: DataVisibilityScope.Own);
        var other = await CreateUserAsync(db, "outside@example.test", "Другой отдел");
        var header = RegistryInvoice(seed, seed.First.Id, 20m, 0m);
        var hidden = RegistryPayment(seed, seed.First.Id, 10m, 10m, "PRIVATE-INSTALMENT");
        hidden.Invoice = header.Invoice;
        hidden.ClientCase = null;
        hidden.Client = new Client { Name = "Чужой клиент", ResponsibleUserId = other.Id };
        db.Payments.AddRange(header, hidden);
        await db.SaveChangesAsync();

        async Task<ClientCase> DetailAsync() => Assert.IsType<ClientCase>(Assert.IsType<OkObjectResult>(
            await CreateController(db, seed.Actor).GetById(seed.Case.Id, default)).Value);
        var own = await DetailAsync();
        Assert.False(own.HasCompletePaymentVisibility);
        Assert.Equal(20m, own.IncomeTotal);
        Assert.Equal(0m, own.IncomePaid);
        Assert.Equal(20m, own.IncomeOutstanding);
        Assert.Equal(header.Id, Assert.Single(own.Payments).Id);
        Assert.Empty((await ReadRegistryAsync(db, seed)).Items);

        hidden.SellerCompanyId = seed.Second.Id;
        await db.SaveChangesAsync();
        Assert.Equal(0m, (await DetailAsync()).IncomeTotal);

        hidden.SellerCompanyId = seed.First.Id;
        hidden.Client.ResponsibleUserId = seed.Actor.Id;
        await db.SaveChangesAsync();
        Assert.Equal(0m, (await DetailAsync()).IncomeTotal);
    }

    [Fact]
    public async Task GetFinanceRegistry_CountsInstalmentOnceAndRequiresConfirmedSellerForInvoiceAndCash()
    {
        await using var db = await CreateContextAsync();
        var seed = await SeedRegistryCaseAsync(db);
        var header = RegistryInvoice(seed, seed.Second.Id, 80m, 20m);
        var child = RegistryPayment(seed, null, 80m, 20m, "Платёж из графика");
        child.Invoice = header.Invoice;
        db.AddRange(header, child, RegistryOperation(header, 20m, RegistryAccount(seed.Second.Id)));
        await db.SaveChangesAsync();

        // InvoicePaymentAccess requires the same confirmed seller on every row.
        // An unknown instalment cannot silently inherit a company or expose its cash.
        var partial = await ReadRegistryAsync(db, seed);
        Assert.True(partial.Limited);
        Assert.Equal(0, Assert.Single(partial.Companies).CompanyId);
        Assert.Equal($"payment:{child.Id}", Assert.Single(partial.Items).Key);
        var unknown = Assert.Single(partial.Totals);
        Assert.Equal(0, unknown.CompanyId);
        Assert.Equal(80m, unknown.Income.Accrued);
        Assert.Equal(20m, unknown.Income.Paid);
        Assert.Equal(60m, unknown.Income.Outstanding);
        Assert.Equal(0m, unknown.Income.Actual);
        Assert.Equal(20m, unknown.Income.Difference);
        var result = await CreateController(db, seed.Actor).GetFinance(seed.Case.Id, default);
        var finance = Assert.IsType<CasesV2Controller.ClientCaseFinanceDetailDto>(Assert.IsType<OkObjectResult>(result.Result).Value);
        Assert.Equal(80m, finance.Totals.IncomeTotal);

        child.SellerCompanyId = seed.Second.Id;
        await db.SaveChangesAsync();
        var page = await ReadRegistryAsync(db, seed);
        Assert.Equal(3, page.Total);
        Assert.All(page.Items, row => Assert.Equal(seed.Second.Id, row.CompanyId));
        var totals = Assert.Single(page.Totals);
        Assert.Equal(80m, totals.Income.Accrued);
        Assert.Equal(20m, totals.Income.Paid);
        Assert.Equal(60m, totals.Income.Outstanding);
        Assert.Equal(20m, totals.Income.Actual);
        Assert.Equal(0m, totals.Income.Difference);
    }

    [Fact]
    public async Task GetFinanceRegistry_BranchInstalmentReplacesLegacyHeaderInSummaryAndRegister()
    {
        await using var db = await CreateContextAsync();
        var seed = await SeedRegistryCaseAsync(db);
        var branch = new CompanyBranch { LegalEntityId = seed.First.Id, Name = "First office" };
        db.Add(branch);
        await db.SaveChangesAsync();
        var header = RegistryInvoice(seed, seed.First.Id, 80m, 0m);
        header.Invoice = null;
        var instalment = RegistryPayment(seed, null, 50m, 20m, "Платёж филиала");
        instalment.SellerBranchId = branch.Id;
        instalment.Account = header.Account;
        instalment.AccountDate = header.AccountDate;
        db.AddRange(header, instalment);
        await db.SaveChangesAsync();

        var detail = Assert.IsType<ClientCase>(Assert.IsType<OkObjectResult>(
            await CreateController(db, seed.Actor).GetById(seed.Case.Id, default)).Value);
        var company = Assert.Single((await ReadRegistryAsync(db, seed)).Totals);
        Assert.Equal(seed.First.Id, company.CompanyId);
        Assert.Equal(50m, company.Income.Accrued);
        var finance = await ReadFilteredFinanceAsync(CreateController(db, seed.Actor), seed.Case.Id, new() { Section = "payments" });
        Assert.Equal(company.Income.Accrued, finance.Totals.IncomeTotal);
        Assert.Equal(instalment.Id, Assert.Single(finance.Payments).Id);
        Assert.Equal(company.Income.Accrued, detail.IncomeTotal);
        Assert.Equal(20m, detail.IncomePaid);
        Assert.Equal(30m, detail.IncomeOutstanding);
    }

    [Fact]
    public async Task GetFinanceRegistry_ShowsParentOnceThroughInstalmentsWithoutCountingItsFaceValue()
    {
        await using var db = await CreateContextAsync();
        var seed = await SeedRegistryCaseAsync(db);
        var seller = seed.First.Id;
        var header = RegistryInvoice(seed, seller, 100m, 20m);
        header.ClientCase = null;
        var first = RegistryPayment(seed, seller, 35m, 20m, "Первая часть");
        var second = RegistryPayment(seed, seller, 15m, 0m, "Вторая часть");
        first.Invoice = second.Invoice = header.Invoice;
        db.AddRange(header, first, second);
        await db.SaveChangesAsync();

        var full = await ReadRegistryAsync(db, seed);
        var income = Assert.Single(full.Totals).Income;
        Assert.Equal(50m, income.Accrued);
        Assert.Equal(20m, income.Paid);
        Assert.Equal(30m, income.Outstanding);
        var invoices = new RegistryQuery { Kind = "invoice" };
        var filtered = await ReadRegistryAsync(db, seed, invoices);
        var row = Assert.Single(filtered.Items);
        Assert.Equal(header.Id, row.DocumentId);
        Assert.Equal(header.Account, row.Number);
        Assert.Equal(100m, row.Amount);
        Assert.Null(row.Paid);
        Assert.Null(row.Outstanding);
        Assert.Empty(filtered.Totals); // A document without a posting creates no reconciliation group.
        var workbook = await ReadFinanceWorkbookAsync(db, seed, invoices);
        Assert.Equal(row.Key, FinanceCell(Assert.Single(workbook.Registry.Rows), "M")!.Value);

        await GrantSectionPermissionAsync(db, seed.Actor, RolePermissionCatalog.Accounts, canView: false);
        Assert.Empty((await ReadRegistryAsync(db, seed, invoices)).Items);
    }

    [Fact]
    public async Task GetFinanceRegistry_ReportsLabelPartialAmountsWhenAllUsersButOnlyOneSellerIsVisible()
    {
        await using var db = await CreateContextAsync();
        var seed = await SeedRegistryCaseAsync(db);
        await GrantSectionPermissionAsync(db, seed.Actor, RolePermissionCatalog.Cases);
        await db.UserCompanyAccesses.Where(x => x.UserId == seed.Actor.Id && x.LegalEntityId == seed.Second.Id).ExecuteDeleteAsync();
        db.Payments.AddRange(RegistryPayment(seed, seed.First.Id, 10m, 5m, "Доступно"),
            RegistryPayment(seed, seed.Second.Id, 999m, 999m, "Скрыто"));
        await db.SaveChangesAsync();
        var pdf = new FakeInvoiceDocumentPdfService("pdf");
        using var server = CourtSearchServer(db, seed.Actor, new CourtSearchProvider(() => Task.CompletedTask), pdf);
        using var client = server.CreateClient();
        client.DefaultRequestHeaders.Add("X-Court-Search-User", seed.Actor.Id.ToString(System.Globalization.CultureInfo.InvariantCulture));
        foreach (var route in new[] { "export.csv", "export.xls", "print", "print?printColumns=incomePaid", "export.pdf" })
        {
            var content = await client.GetStringAsync("/api/v2/cases/" + route);
            var report = route == "export.pdf" ? pdf.LastHtml : content;
            Assert.Contains("Оплачено (доступные платежи)", report);
            if (route != "export.csv") Assert.Contains("могут быть неполными", report);
        }
    }

    [Fact]
    public async Task GetFinanceRegistry_DoesNotMergeSameNumberLegacyInvoiceAcrossSellers()
    {
        await using var db = await CreateContextAsync();
        var seed = await SeedRegistryCaseAsync(db);
        var header = RegistryInvoice(seed, seed.First.Id, 111m, 21m);
        header.Invoice = null;
        var unrelated = RegistryPayment(seed, seed.Second.Id, 45.50m, 45.50m, "Другой продавец");
        unrelated.Account = header.Account;
        unrelated.AccountDate = header.AccountDate;
        db.AddRange(header, unrelated);
        await db.SaveChangesAsync();

        var page = await ReadRegistryAsync(db, seed);
        Assert.Equal(111m, Assert.Single(page.Totals, x => x.CompanyId == seed.First.Id).Income.Accrued);
        Assert.Equal(45.50m, Assert.Single(page.Totals, x => x.CompanyId == seed.Second.Id).Income.Actual);
        Assert.Single(page.Items, x => x.Kind == "invoice" && x.DocumentId == header.Id);
    }

    [Fact]
    public async Task GetFinanceRegistry_FiltersBeforeStablePagingAndIncludesBothDateBoundaries()
    {
        await using var db = await CreateContextAsync();
        var seed = await SeedRegistryCaseAsync(db);
        var company = seed.First.Id;
        db.Payments.AddRange(
            RegistryPayment(seed, company, 12.35m, 1.15m, "MATCH-1", day: 2),
            RegistryPayment(seed, company, 2.50m, 0m, "MATCH-2", day: 2),
            RegistryPayment(seed, company, 2.50m, 0m, "MATCH-3", day: 4),
            RegistryPayment(seed, company, 100m, 0m, "MATCH-4", day: 5),
            RegistryPayment(seed, company, 200m, 0m, "OTHER", day: 3));
        await db.SaveChangesAsync();

        RegistryQuery Query(int page) => new()
        {
            Page = page,
            PageSize = 2,
            Kind = "payment",
            Search = "match-",
            From = "2026-03-02",
            To = "2026-03-04",
            Sort = "amountDesc",
        };
        var first = await ReadRegistryAsync(db, seed, Query(1));
        var second = await ReadRegistryAsync(db, seed, Query(2));
        foreach (var page in new[] { first, second })
        {
            Assert.Equal(3, page.Total);
            Assert.Equal(2, page.PageSize);
            var totals = Assert.Single(page.Totals);
            Assert.Equal(17.35m, totals.Income.Accrued);
            Assert.Equal(1.15m, totals.Income.Paid);
            Assert.Equal(16.20m, totals.Income.Outstanding);
        }
        Assert.Equal(2, second.Page);
        var rows = first.Items.Concat(second.Items).ToArray();
        Assert.Equal(new decimal?[] { 12.35m, 2.50m, 2.50m }, rows.Select(x => x.Amount));
        Assert.Equal(3, rows.Select(x => x.Key).Distinct().Count());
        Assert.Contains(rows, x => x.Date == new DateOnly(2026, 3, 4));
        Assert.Equal(second.Items.Select(x => x.Key), (await ReadRegistryAsync(db, seed, Query(2))).Items.Select(x => x.Key));
    }

    [Fact]
    public async Task GetFinanceRegistry_SelectsAccrualByPlannedDayAndNeverSearchesServiceMetadata()
    {
        await using var db = await CreateContextAsync();
        var seed = await SeedRegistryCaseAsync(db);
        var accrual = RegistryPayment(seed, seed.First.Id, 80m, 0m, """{"service":"INTERNAL-ONLY"}""");
        accrual.DocumentKind = DocumentKind.Accrual;
        accrual.PlannedDate = RegistryDate(15);
        db.Payments.Add(accrual);
        await db.SaveChangesAsync();

        var page = await ReadRegistryAsync(db, seed, new() { Kind = "accrual", From = "2026-03-15", To = "2026-03-15" });
        var row = Assert.Single(page.Items);
        Assert.Equal(accrual.Id, row.DocumentId);
        Assert.Equal(80m, Assert.Single(page.Totals).Income.Outstanding);
        Assert.DoesNotContain("INTERNAL-ONLY", JsonSerializer.Serialize(page));
        Assert.Empty((await ReadRegistryAsync(db, seed, new() { Search = "INTERNAL-ONLY" })).Items);
    }

    [Fact]
    public async Task GetFinanceRegistry_RejectsInvalidPaginationFiltersAndDates()
    {
        await using var db = await CreateContextAsync();
        var seed = await SeedRegistryCaseAsync(db);
        var controller = CreateController(db, seed.Actor);
        foreach (var query in new RegistryQuery[]
        {
            new() { Page = 0 }, new() { Page = int.MaxValue }, new() { PageSize = 0 }, new() { PageSize = 101 },
            new() { Kind = "unknown" }, new() { Sort = "unknown" }, new() { CompanyId = -1 },
            new() { Search = new string('x', 101) }, new() { From = "2026-02-29" },
            new() { From = "2026-03-05", To = "2026-03-04" },
        })
        {
            var result = await controller.GetFinanceRegistry(seed.Case.Id, query);
            Assert.IsType<BadRequestObjectResult>(result.Result);
        }
    }

    [Fact]
    public async Task GetFinanceRegistry_DeniesMissingPermissionsAndUnownedCasesEvenWithAnAdminClaim()
    {
        await using var db = await CreateContextAsync();
        var seed = await SeedRegistryCaseAsync(db);
        var outsider = await CreateUserAsync(db, "registry-other@example.test", "Другой сотрудник");
        await GrantSectionPermissionAsync(db, outsider, RolePermissionCatalog.Payments);
        var notVisible = await CreateController(db, outsider, includeAdminRoleClaim: true).GetFinanceRegistry(seed.Case.Id, new());
        Assert.IsType<NotFoundResult>(notVisible.Result);
        foreach (var section in new[] { RolePermissionCatalog.Payments, RolePermissionCatalog.Cases })
        {
            await GrantSectionPermissionAsync(db, seed.Actor, section, canView: false);
            var denied = await CreateController(db, seed.Actor, includeAdminRoleClaim: true).GetFinanceRegistry(seed.Case.Id, new());
            Assert.IsType<ForbidResult>(denied.Result);
            await GrantSectionPermissionAsync(db, seed.Actor, section);
        }
    }
}
