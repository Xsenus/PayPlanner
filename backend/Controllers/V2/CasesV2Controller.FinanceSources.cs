using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Banking;
using PayPlanner.Api.Services.Clients;
using PayPlanner.Api.Services.Invoices;

namespace PayPlanner.Api.Controllers.V2;

public partial class CasesV2Controller
{
    private async Task<(bool Limited, List<int> HeaderIds)> AddFinanceSourcesAsync(
        List<FinanceRegistryRow> rows, int caseId, int? clientId,
        BankStatementImportAccessContext access, IReadOnlyList<Payment> payments, IReadOnlyCollection<Contract> contracts,
        SectionAccessContext? accounts, CancellationToken ct)
    {
        var limited = !access.Visibility.SeesAll || accounts?.Permission?.CanView != true || !accounts.Visibility.SeesAll;
        var invoiceIds = payments.Where(p => p.InvoiceId.HasValue)
            .Select(p => p.InvoiceId!.Value).Distinct().ToArray();
        // Money references Invoice.Id. Acts reference a Payment.Id. Never join either by number.
        var headers = accounts?.Permission?.CanView == true
            ? InvoicePaymentAccess.ScopeHeaders(_db, accounts).ApplyPaymentVisibility(access.Visibility)
            : _db.Payments.Where(_ => false);
        var scopedHeaders = BankStatementImportAccess.ScopePaymentCompanies(_db, headers, access.AllowedCompanyIds);
        var caseHeaders = await scopedHeaders
            .Where(header => header.InvoiceId.HasValue && invoiceIds.Contains(header.InvoiceId.Value))
            .Select(header => new
            {
                header.Id,
                InvoiceId = header.InvoiceId!.Value,
                Parent = new Payment
                {
                    Id = header.Id,
                    Account = header.Account,
                    LegacyAccountNumber = header.LegacyAccountNumber,
                    AccountDate = header.AccountDate,
                    LegacyAccountDate = header.LegacyAccountDate,
                    Date = header.Date,
                    SellerCompanyId = header.SellerCompanyId,
                    Description = header.Description,
                    Type = header.Type,
                    Amount = header.Amount,
                },
                // A receipt belongs to the entire invoice. An instalment shared with
                // another case does not authorize attributing the entire amount here.
                Shared = _db.Payments.Any(p => p.InvoiceId == header.InvoiceId && p.Status != PaymentStatus.Cancelled
                    && (p.ClientCaseId.HasValue && p.ClientCaseId != caseId
                        || p.InvoiceClientCases.Any(link => link.ClientCaseId != caseId)))
            }).ToListAsync(ct);
        // A case may be linked only through its instalments. Show the authorized
        // parent once, without contributing its face value to the case balance.
        var linked = payments.Select(payment => payment.Id).ToHashSet();
        foreach (var header in caseHeaders.Where(h => !linked.Contains(h.Id)))
        {
            var parent = header.Parent;
            if (!Enum.IsDefined(parent.Type))
            {
                limited = true;
                continue;
            }
            rows.Add(new($"invoice:{parent.Id}", "invoice", parent.Id, parent.SellerCompanyId ?? 0,
                FinanceDay(parent.LegacyAccountDate ?? parent.AccountDate ?? parent.Date), ResolveFinanceInvoiceNumber(parent),
                RegistryTitle(parent.Description, "Счёт"), "В составе графика", parent.Type.ToString(), parent.Amount)
            {
                LinkedInvoiceId = header.InvoiceId,
                RelatedPaymentId = parent.Id,
            });
        }
        var exclusiveHeaders = caseHeaders.Where(h => !h.Shared).Select(h => h.Id).ToArray();
        var invoiceNumbers = caseHeaders.Where(h => !h.Shared)
            .GroupBy(h => h.InvoiceId)
            .ToDictionary(g => g.Key, g => ResolveFinanceInvoiceNumber(g.First().Parent));
        limited |= invoiceNumbers.Count != invoiceIds.Length;

        var standalone = payments.Where(p => !p.InvoiceId.HasValue && p.DocumentKind != DocumentKind.Invoice
            && p.Status == PaymentStatus.Completed).ToArray();
        var standaloneIds = standalone.Where(p => (!p.ClientCaseId.HasValue || p.ClientCaseId == caseId)
            && p.InvoiceClientCases.All(link => link.ClientCaseId == caseId)).Select(p => p.Id).ToArray();
        limited |= standaloneIds.Length != standalone.Length;
        limited |= await AddCaseJournalFactsAsync(rows, access, exclusiveHeaders, invoiceNumbers, standaloneIds, ct);

        var headerIds = caseHeaders.Select(h => h.Id).ToList();
        if (accounts?.Permission?.CanView == true)
        {
            var legacyIds = payments.Where(p => p.DocumentKind == DocumentKind.Invoice && !p.InvoiceId.HasValue)
                .Select(p => p.Id).ToArray();
            if (legacyIds.Length != 0)
                headerIds.AddRange(await _db.Payments.AsNoTracking().ApplyPaymentVisibility(accounts.Visibility)
                    .Where(p => legacyIds.Contains(p.Id)).Select(p => p.Id).ToListAsync(ct));
        }
        limited |= await AddCaseActsAsync(rows, caseId, access, headerIds, contracts, ct);
        if (clientId is > 0) limited |= await AddCaseClientPowersAsync(rows, clientId.Value, ct);
        return (limited, headerIds);
    }

    private async Task<bool> AddCaseJournalFactsAsync(List<FinanceRegistryRow> rows,
        BankStatementImportAccessContext access, int[] headerIds, IReadOnlyDictionary<int, string> invoiceNumbers,
        int[] standaloneIds, CancellationToken ct)
    {
        var invoiceIds = invoiceNumbers.Keys.ToArray();
        if (invoiceIds.Length == 0 && standaloneIds.Length == 0) return false;

        // Follow the money journal's own visibility, settlement date and paid-amount
        // rules, including its negative IDs for completed standalone payments.
        var accounts = BankStatementImportAccess.CoherentAccounts(_db,
            BankStatementImportAccess.ScopeAccounts(_db.MoneyAccounts.AsNoTracking(), access, ignoreQueryFilters: false));
        var headers = _db.Payments.AsNoTracking().Where(p => headerIds.Contains(p.Id));
        var direct = _db.MoneyOperations.AsNoTracking().Where(op => op.LinkedInvoiceId.HasValue
            && op.MatchStatus == MoneyOperationMatchStatus.Matched
            && invoiceIds.Contains(op.LinkedInvoiceId.Value)
            && (op.Direction == MoneyOperationDirection.Income || op.Direction == MoneyOperationDirection.Expense)
            && accounts.Any(account => account.Id == op.MoneyAccountId));
        var readable = direct.Where(op => headers.Any(h => h.InvoiceId == op.LinkedInvoiceId
            && h.SellerCompanyId == op.MoneyAccount!.CompanyId
            && h.Type == (op.Direction == MoneyOperationDirection.Expense ? PaymentType.Expense : PaymentType.Income)));
        // A late receipt and its confirmed refund are bank facts, not allocations.
        // Both refer to the original income invoice, even for the outgoing debit.
        var late = from op in _db.MoneyOperations.AsNoTracking()
                   where op.LinkedInvoiceId == null && op.Source == MoneyOperationSource.Bank
                       && op.AccountingType == MoneyOperationAccountingType.Fact && op.SourceMovementKey != null
                       && op.BankStatementImportBatch != null && op.BankStatementImportBatch.MoneyAccountId == op.MoneyAccountId
                       && op.BankStatementImportBatch.CompanyId == op.MoneyAccount!.CompanyId
                       && accounts.Any(account => account.Id == op.MoneyAccountId)
                       && (op.Direction == MoneyOperationDirection.Income && op.LateInvoiceReceipt != null
                           && op.MatchStatus == MoneyOperationMatchStatus.ClarificationRequired
                           || op.Direction == MoneyOperationDirection.Expense && op.ConfirmedLateReceiptRefund != null
                           && op.MatchStatus == MoneyOperationMatchStatus.Matched)
                   let invoiceId = op.Direction == MoneyOperationDirection.Income
                       ? op.LateInvoiceReceipt!.InvoiceId : op.ConfirmedLateReceiptRefund!.InvoiceId
                   where invoiceId.HasValue && invoiceIds.Contains(invoiceId.Value)
                       && headers.Any(h => h.InvoiceId == invoiceId && h.Type == PaymentType.Income
                           && h.SellerCompanyId == op.MoneyAccount!.CompanyId)
                   select new { op.Id, InvoiceId = invoiceId };
        var operations = direct.Concat(_db.MoneyOperations.AsNoTracking().Where(op => late.Any(x => x.Id == op.Id)));
        var standalone = _db.Payments.AsNoTracking().Where(p => standaloneIds.Contains(p.Id));
        var journal = new MoneyJournalQuery(_db, new MoneyJournalQuerySources(operations, standalone, readable,
            PreserveInheritedVisibility: !access.Visibility.SeesAll));
        var facts = journal.Build(null, null, null, null, MoneyOperationAccountingType.Fact, null, null, null, null);
        var visible = await MoneyJournalQuery.ApplyVisibility(facts, access.Visibility)
            .Select(f => new
            {
                f.Id,
                f.RelatedPaymentId,
                LinkedInvoiceId = f.LinkedInvoiceId ?? late.Where(x => x.Id == f.Id).Select(x => x.InvoiceId).FirstOrDefault(),
                f.IsLateInvoiceReceipt,
                f.IsLateReceiptRefundDebit,
                f.CompanyId,
                f.Direction,
                f.Amount,
                f.Currency,
                f.Date,
                f.PaymentOrderNumber,
                f.IsAdvancePayment,
                f.LinkedInvoiceNumber,
                AccountCurrency = _db.MoneyAccounts.Where(a => a.Id == f.MoneyAccountId)
                    .Select(a => a.Currency).FirstOrDefault()
            }).ToListAsync(ct);
        var limited = visible.Count(f => f.RelatedPaymentId.HasValue) != standaloneIds.Length;
        foreach (var fact in visible)
        {
            var currency = fact.Currency?.Trim().ToUpperInvariant();
            if ((!fact.RelatedPaymentId.HasValue && !fact.LinkedInvoiceId.HasValue)
                || currency is not { Length: 3 } || !currency.All(char.IsAsciiLetter)
                || (!fact.RelatedPaymentId.HasValue && !string.Equals(currency, fact.AccountCurrency?.Trim(), StringComparison.OrdinalIgnoreCase)))
            {
                limited = true;
                continue;
            }

            limited |= currency != "RUB";
            var title = fact.Direction == nameof(MoneyOperationDirection.Income) ? "Поступление" : "Расход";
            if (fact.IsLateInvoiceReceipt) title = "Позднее поступление";
            if (fact.IsLateReceiptRefundDebit) title = "Возврат позднего поступления";
            // Late movements have no direct invoice link. Use only the already
            // authorized, unshared header and its displayed number, never bank text.
            var number = fact.LinkedInvoiceNumber;
            if ((fact.IsLateInvoiceReceipt || fact.IsLateReceiptRefundDebit) && fact.LinkedInvoiceId is int id)
                number = invoiceNumbers.GetValueOrDefault(id);
            if (!string.IsNullOrWhiteSpace(number)) title += $" по счёту №{number}";
            rows.Add(new FinanceRegistryRow($"operation:{fact.Id}", "operation", null, fact.CompanyId ?? 0,
                FinanceDay(fact.Date), fact.PaymentOrderNumber, title, fact.IsAdvancePayment ? "Аванс" : "Проведено",
                fact.Direction, fact.Amount, Currency: currency)
            {
                LinkedInvoiceId = fact.LinkedInvoiceId,
                RelatedPaymentId = fact.RelatedPaymentId,
            });
        }
        return limited;
    }

    private async Task<bool> AddCaseActsAsync(List<FinanceRegistryRow> rows, int caseId,
        BankStatementImportAccessContext access, List<int> headerIds, IReadOnlyCollection<Contract> contracts,
        CancellationToken ct)
    {
        var section = await _db.ResolveSectionAccessAsync(User, RolePermissionCatalog.Acts, ct, requireApprovedUser: true);
        if (section?.Permission?.CanView != true) return true;
        var companyActs = BankStatementImportAccess.ScopeKnownDocumentCompanies(_db, _db.Acts.AsNoTracking(),
            access.AllowedCompanyIds);
        var contractIds = contracts.Select(c => c.Id).ToArray();
        var workOrderItems = await _db.ClientCaseWorkOrderItems.AsNoTracking()
            .Where(item => item.WorkOrder.ClientCaseId == caseId)
            .Select(item => new { item.ClientCaseWorkOrderId, item.Id }).ToListAsync(ct);
        var sourceKeys = workOrderItems.Select(item => BuildWorkOrderActLineSourceKey(item.ClientCaseWorkOrderId, item.Id)).ToArray();
        var acts = await _db.Acts.AsNoTracking().ApplyActVisibility(section.Visibility)
            .Where(act => !act.SellerCompanyId.HasValue && !act.SellerBranchId.HasValue
                || companyActs.Any(allowed => allowed.Id == act.Id))
            .Where(act => act.InvoiceId.HasValue
                ? headerIds.Contains(act.InvoiceId.Value) && act.Invoice != null
                    && (!act.ClientId.HasValue || act.ClientId == act.Invoice.ClientId)
                    && (!act.LegalEntityId.HasValue || act.LegalEntityId == act.Invoice.LegalEntityId)
                    && (!act.SellerCompanyId.HasValue || act.SellerCompanyId == act.Invoice.SellerCompanyId)
                    && (!act.SellerBranchId.HasValue || act.SellerBranchId == act.Invoice.SellerBranchId)
                : act.ContractActs.Any(link => contractIds.Contains(link.ContractId)
                    && link.Contract.SellerCompanyId == act.SellerCompanyId
                    && link.Contract.ClientCaseContracts.Any(current => current.ClientCaseId == caseId)
                    && !link.Contract.ClientCaseContracts.Any(other => other.ClientCaseId != caseId))
                    || _db.ActCreateReceipts.Any(receipt => receipt.ActId == act.Id && receipt.CaseId == caseId
                        && receipt.Operation == "work-order" && receipt.PublishedDocumentId.HasValue)
                    || _db.GeneratedFinancialDocumentAttempts.Any(attempt => attempt.Kind == "act" && attempt.EntityId == act.Id
                        && attempt.ClientCaseId == caseId && attempt.PublishedDocumentId.HasValue)
                    || act.LineItems.Any(item => sourceKeys.Contains(item.SourceKey)))
            .Select(act => new { act.Id, act.Number, act.Title, act.Date, act.Amount, act.Status, act.SellerCompanyId })
            .ToListAsync(ct);
        foreach (var act in acts)
        {
            var status = act.Status switch
            {
                ActStatus.Created => "Создан",
                ActStatus.Transferred => "Передан",
                ActStatus.Signed => "Подписан",
                ActStatus.Terminated => "Отменён",
                _ => null
            };
            rows.Add(new FinanceRegistryRow($"act:{act.Id}", "act", act.Id, act.SellerCompanyId ?? 0,
                FinanceDay(act.Date), act.Number, RegistryTitle(act.Title, "Акт"),
                status, null, act.Amount));
        }
        return !section.Visibility.SeesAll;
    }

    private async Task<bool> AddCaseClientPowersAsync(List<FinanceRegistryRow> rows, int clientId, CancellationToken ct)
    {
        // Powers belong to the client, not to an inferred company, invoice or case.
        var (access, failure) = await ClientPowerOfAttorneyTransaction.ResolveAsync(_db, User, ClientPowerOperation.View, ct);
        if (failure is not null || access is null) return true;
        var client = _db.Clients.AsNoTracking().ApplyClientVisibility(access.Visibility).Where(c => c.Id == clientId);
        var powers = await client.SelectMany(c => c.PowersOfAttorney)
            .Select(p => new { p.Id, p.Number, p.IssuedAt, p.ValidUntil, p.IsActive }).ToListAsync(ct);
        if (powers.Count == 0) return !access.Visibility.SeesAll;
        var today = (await ResolveCaseStatusClockAsync(ct)).TodayDate;
        foreach (var power in powers)
        {
            var status = !power.IsActive ? "Неактивна"
                : power.ValidUntil?.Date < today ? "Срок истёк"
                : power.IssuedAt.Date > today ? "Ещё не действует" : "Активна";
            rows.Add(new FinanceRegistryRow($"powerOfAttorney:{power.Id}", "powerOfAttorney", null, 0,
                FinanceDay(power.IssuedAt), power.Number, "Доверенность клиента", status, null, null));
        }
        return !access.Visibility.SeesAll;
    }
}
