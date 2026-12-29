using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Banking;
using PayPlanner.Api.Services.Cases;
using PayPlanner.Api.Services.Invoices;

namespace PayPlanner.Api.Controllers.V2;

public partial class CasesV2Controller
{
    public sealed record CaseFinanceOperationDto(int Id, string Direction, DateTime Date, decimal Amount,
        string Currency, string? Category, string? Number, string? CounterpartyName, string? Description);

    private async Task<bool> AddFinanceOperationsAsync(ClientCaseFinanceDetailDto detail, CaseFinanceSelection selection,
        IReadOnlyList<CaseFinancePayment> balances, SectionAccessContext? accounts, CancellationToken ct)
    {
        if (balances.Count == 0) return true;
        var access = await BankStatementImportAccess.ResolveAsync(_db, User, ct);
        if (access?.Section.Permission is not { CanView: true }) return false;

        var ids = balances.Select(row => row.Source.Id).ToArray();
        var payments = _db.Payments.AsNoTracking().Where(p => ids.Contains(p.Id)).ApplyPaymentVisibility(access.Visibility);
        if (!access.Visibility.IsAdmin)
            payments = BankStatementImportAccess.ScopePaymentCompanies(_db, payments, access.AllowedCompanyIds);

        // Как в MoneyJournalQuery, проекция самостоятельного платежа имеет отрицательный идентификатор.
        // Оплату счёта показывает только фактическое движение, а не ещё и оплаченная сумма документа.
        var journalPayments = payments.Select(p => new MoneyOperationQueryRow
        {
            Id = -p.Id,
            VisibilityResponsibleUserId = null,
            ResponsibleUserId = p.Responsibles.OrderBy(r => r.UserId).Select(r => (int?)r.UserId).FirstOrDefault(),
            CategoryName = p.IncomeType == null ? null : p.IncomeType.Name,
        });
        var visiblePayments = await MoneyJournalQuery.ApplyVisibility(journalPayments, access.Visibility)
            .ToDictionaryAsync(row => -row.Id, row => row.CategoryName, ct);
        var result = new List<CaseFinanceOperationDto>();
        var refunds = new Dictionary<string, Payment>(StringComparer.Ordinal);
        var invoiceIds = new HashSet<int>();
        foreach (var balance in balances)
        {
            var p = balance.Source;
            if (p.InvoiceId is int invoiceId && accounts?.Permission?.CanView == true) invoiceIds.Add(invoiceId);
            if (!visiblePayments.TryGetValue(p.Id, out var category) || p.Status == PaymentStatus.Cancelled) continue;
            if (p.Status == PaymentStatus.Completed && p.DocumentKind != DocumentKind.Invoice && p.InvoiceId is null)
            {
                var fact = new CaseFinanceOperationDto(-p.Id, p.Type == PaymentType.Income ? "Доход" : "Расход",
                    p.LastPaymentDate ?? p.PaidDate ?? p.Date, p.PaidAmount > 0 ? p.PaidAmount : p.Amount,
                    "RUB", category, p.PaymentOrderNumber, p.CounterpartyName, FinanceDescription(p.Description));
                if (Matches(fact)) result.Add(fact);
            }
            if (p.Type != PaymentType.Income) continue;
            if (p.AdvanceReviewStatus == PaymentAdvanceReviewStatus.Refunded)
                refunds[PaymentsController.BuildUnallocatedAdvanceRefundMatchComment(p.Id)] = p;
            // OverpaymentHandling не сохраняется, а оплаченная сумма ограничена номиналом платежа.
            if (p.Status == PaymentStatus.Completed && p.PaidAmount == p.Amount && p.Amount > 0)
                refunds[PaymentsController.BuildPaymentOverpaymentRefundMatchComment(p.Id)] = p;
        }

        var usesInvoice = false;
        if (invoiceIds.Count != 0 || refunds.Count != 0)
        {
            var headers = accounts is null || invoiceIds.Count == 0 ? [] :
                await InvoicePaymentAccess.ScopeHeaders(_db, accounts).ApplyPaymentVisibility(access.Visibility)
                    .Where(p => invoiceIds.Contains(p.InvoiceId!.Value) && (p.ClientCaseId == detail.CaseId
                        || p.InvoiceClientCases.Any(link => link.ClientCaseId == detail.CaseId)))
                    .Select(p => new { p.InvoiceId, p.SellerCompanyId, p.Type }).ToListAsync(ct);
            var readable = headers.Select(h => h.InvoiceId!.Value).ToArray();
            var keys = refunds.Keys.ToArray();
            var moneyAccounts = BankStatementImportAccess.CoherentAccounts(_db,
                BankStatementImportAccess.ScopeAccounts(_db.MoneyAccounts, access, ignoreQueryFilters: false));
            var operations = BankStatementImportAccess.ScopeMoneyOperations(_db, _db.MoneyOperations.AsNoTracking(), access)
                .Where(op => op.AccountingType == MoneyOperationAccountingType.Fact
                    && (op.Direction == MoneyOperationDirection.Income || op.Direction == MoneyOperationDirection.Expense)
                    && (op.LinkedInvoiceId.HasValue && readable.Contains(op.LinkedInvoiceId.Value)
                        && moneyAccounts.Any(a => a.Id == op.MoneyAccountId)
                    || op.Direction == MoneyOperationDirection.Expense && op.MatchStatus == MoneyOperationMatchStatus.Matched
                        && op.CategoryName == "Возврат клиенту" && op.MatchComment != null && keys.Contains(op.MatchComment)))
                .Select(op => new MoneyOperationQueryRow
                {
                    Id = op.Id,
                    VisibilityResponsibleUserId = null,
                    LinkedInvoiceId = op.LinkedInvoiceId,
                    MatchComment = op.MatchComment,
                    MatchStatus = op.MatchStatus == MoneyOperationMatchStatus.Matched ? "Matched" : "",
                    CompanyId = op.MoneyAccount == null ? null : op.MoneyAccount.CompanyId,
                    Direction = op.Direction == MoneyOperationDirection.Income ? "Доход" : "Расход",
                    ResponsibleUserId = op.ResponsibleUserId ?? _db.Payments
                        .Where(p => op.LinkedInvoiceId.HasValue && p.InvoiceId == op.LinkedInvoiceId)
                        .SelectMany(p => p.Responsibles).OrderBy(r => r.UserId).Select(r => (int?)r.UserId).FirstOrDefault(),
                    CategoryName = op.IncomeType == null ? op.CategoryName : op.IncomeType.Name,
                    Currency = op.Currency,
                    Date = op.Date,
                    Amount = op.Amount,
                    Purpose = op.Purpose,
                    CounterpartyName = op.CounterpartyName,
                    PaymentOrderNumber = op.PaymentOrderNumber,
                });
            foreach (var row in await MoneyJournalQuery.ApplyVisibility(operations, access.Visibility).ToListAsync(ct))
            {
                var refund = row.MatchStatus == "Matched" && row.CategoryName == "Возврат клиенту"
                    && row.MatchComment != null && refunds.TryGetValue(row.MatchComment, out var receipt)
                    && receipt.InvoiceId == row.LinkedInvoiceId && row.Direction == "Расход"
                    && (row.CompanyId == null || row.CompanyId == receipt.SellerCompanyId);
                if (row.LinkedInvoiceId.HasValue)
                {
                    if (!headers.Any(h => h.InvoiceId == row.LinkedInvoiceId
                        && (refund && row.CompanyId is null || h.SellerCompanyId == row.CompanyId)
                        && (h.Type == PaymentType.Income ? refund || row.Direction == "Доход" : row.Direction == "Расход"))) continue;
                }
                else if (!refund) continue;
                var operation = new CaseFinanceOperationDto(row.Id, row.Direction, row.Date, row.Amount,
                    NormalizeOptional(row.Currency)?.ToUpperInvariant() ?? "Не указана", row.CategoryName, row.PaymentOrderNumber,
                    row.CounterpartyName, FinanceDescription(row.Purpose));
                if (!Matches(operation)) continue;
                usesInvoice |= row.LinkedInvoiceId.HasValue;
                result.Add(operation);
            }
        }

        bool Matches(CaseFinanceOperationDto row) => selection.IncludesDocument(row.Date, row.Direction,
            row.Currency, row.Category, row.Number, row.CounterpartyName, row.Description);
        detail.Operations = (selection.Filters?.Order == "asc"
            ? result.OrderBy(row => row.Date).ThenBy(row => row.Id)
            : result.OrderByDescending(row => row.Date).ThenByDescending(row => row.Id)).ToList();
        return access.Permission.CanExport && (!usesInvoice || accounts?.Permission?.CanExport == true);
    }
}
