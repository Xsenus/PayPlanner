using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services.Banking;
using PayPlanner.Api.Services.Invoices;

namespace PayPlanner.Api.Services.Cases;

internal sealed record CaseFinancePayment(Payment Source, decimal Amount, decimal PaidAmount, decimal OutstandingAmount,
    bool ClosedByReversal = false, bool IsReversedInvoice = false, int? InvoiceDocumentId = null)
{
    public static CaseFinancePayment FromPayment(Payment payment)
        => new(payment, payment.Amount, payment.PaidAmount, Math.Round(Math.Max(0m, payment.Amount - payment.PaidAmount), 2));
}

internal sealed class CaseFinanceAccruals(
    IReadOnlyDictionary<int, PostedInvoiceAccrualReversal> reversals, ILookup<int, Payment> invoicePayments)
{
    public static IQueryable<Payment> ScopeCompanies(PaymentContext db, IQueryable<Payment> query, int[] allowedCompanyIds)
    {
        // A legacy payment without a seller may still belong to an invoice whose
        // header names a company. The missing child seller must not widen access.
        var headers = db.Payments.AsNoTracking().Where(p => p.DocumentKind == DocumentKind.Invoice);
        var allowed = BankStatementImportAccess.ScopePaymentCompanies(db, headers, allowedCompanyIds);
        return BankStatementImportAccess.ScopePaymentCompanies(db, query, allowedCompanyIds)
            .Where(p => p.InvoiceId == null || !headers.Any(header => header.InvoiceId == p.InvoiceId
                && !allowed.Any(visible => visible.Id == header.Id)));
    }

    public static IQueryable<Payment> ScopeSummaryPayments(PaymentContext db, DataVisibilityAccess visibility, int[] allowedCompanyIds)
    {
        var visible = db.Payments.AsNoTracking().ApplyPaymentVisibility(visibility);
        var scoped = ScopeCompanies(db, visible, allowedCompanyIds);
        if (visibility.SeesAll) return scoped.ApplyUnambiguousInvoiceLinks();

        // A hidden payment for another client must not remove the viewer's own
        // invoice from the case total. Count only the standalone header here.
        // Never join a conflicting schedule, seller, branch or second header.
        var consistent = db.Payments.AsNoTracking().ApplyUnambiguousInvoiceLinks();
        return scoped.Where(payment => payment.InvoiceId == null || consistent.Any(row => row.Id == payment.Id)
            || (payment.DocumentKind == DocumentKind.Invoice && payment.Invoice != null
                && !payment.Invoice.Payments.Any(other => other.Id != payment.Id
                    && (other.DocumentKind == DocumentKind.Invoice
                        || (other.SellerCompanyId.HasValue && other.SellerCompanyId != payment.SellerCompanyId)
                        || (other.SellerBranchId.HasValue && other.SellerBranchId != payment.SellerBranchId)
                        || visible.Any(row => row.Id == other.Id)))));
    }

    public static IQueryable<Payment> IncludeCaseAccrualSources(PaymentContext db, IQueryable<Payment> query)
    {
        var reversedInvoiceIds = PostedInvoiceAccrualReversal.InvoiceIds(db);
        return query.Where(payment => payment.Status != PaymentStatus.Cancelled
            || (payment.InvoiceId.HasValue && reversedInvoiceIds.Contains(payment.InvoiceId.Value)));
    }

    public static async Task<CaseFinanceAccruals> ReadAsync(PaymentContext db, IReadOnlyCollection<Payment> payments,
        DataVisibilityAccess visibility, CancellationToken ct, DataVisibilityAccess? additionalVisibility = null,
        int[]? allowedCompanyIds = null)
    {
        var reversals = await PostedInvoiceAccrualReversal.ReadByInvoiceAsync(db,
            payments.Where(payment => payment.InvoiceId.HasValue).Select(payment => payment.InvoiceId!.Value), ct);
        if (reversals.Count == 0)
            return new CaseFinanceAccruals(reversals, Array.Empty<Payment>().ToLookup(payment => payment.Id));

        var invoiceIds = reversals.Keys.ToArray();
        var paymentQuery = db.Payments.AsNoTracking().ApplyPaymentVisibility(visibility).ApplyUnambiguousInvoiceLinks();
        if (allowedCompanyIds is not null)
            paymentQuery = ScopeCompanies(db, paymentQuery, allowedCompanyIds);
        if (additionalVisibility is not null)
            paymentQuery = paymentQuery.ApplyPaymentVisibility(additionalVisibility);
        var authorizedPayments = await paymentQuery
            .Where(payment => payment.InvoiceId.HasValue && invoiceIds.Contains(payment.InvoiceId.Value))
            .Select(payment => new Payment
            {
                Id = payment.Id,
                InvoiceId = payment.InvoiceId,
                Amount = payment.Amount,
                PaidAmount = payment.PaidAmount,
                Status = payment.Status,
                DocumentKind = payment.DocumentKind,
                InvoiceWorkflowStatus = payment.InvoiceWorkflowStatus,
                Date = payment.Date,
                PlannedDate = payment.PlannedDate,
                SystemNotes = payment.SystemNotes,
            }).ToListAsync(ct);
        return new CaseFinanceAccruals(reversals, authorizedPayments.ToLookup(payment => payment.InvoiceId!.Value));
    }

    public ILookup<int, Payment> GroupByCase(IEnumerable<Payment> payments, IReadOnlySet<int> caseIds)
        => SelectCandidates(payments)
            .SelectMany(payment => payment.InvoiceClientCases.Select(link => link.ClientCaseId)
                .Concat(payment.ClientCaseId is int caseId ? [caseId] : []).Where(caseIds.Contains).Distinct()
                .Select(caseId => (CaseId: caseId, Payment: payment)))
            .ToLookup(row => row.CaseId, row => row.Payment);

    public void ApplySummaries(IReadOnlyCollection<Payment> payments, IReadOnlyDictionary<int, ClientCaseFinanceSummaryDto> summaries)
    {
        foreach (var group in GroupByCase(payments, summaries.Keys.ToHashSet()))
        {
            var summary = summaries[group.Key];
            foreach (var payment in Project(group).Payments)
            {
                if (payment.Source.Type == PaymentType.Income)
                {
                    summary.IncomeTotal += payment.Amount;
                    summary.IncomePaid += payment.PaidAmount;
                    summary.IncomeOutstanding += payment.OutstandingAmount;
                    summary.IncomeCount++;
                }
                else
                {
                    summary.ExpenseTotal += payment.Amount;
                    summary.ExpensePaid += payment.PaidAmount;
                    summary.ExpenseOutstanding += payment.OutstandingAmount;
                    summary.ExpenseCount++;
                }
            }
        }
    }

    public IReadOnlyCollection<Payment> SelectCandidates(IEnumerable<Payment> payments)
    {
        var posted = new List<Payment>();
        var ordinary = new List<Payment>();
        foreach (var payment in payments)
        {
            if (payment.InvoiceId is int invoiceId && reversals.ContainsKey(invoiceId))
                posted.Add(payment);
            else if (payment.Status != PaymentStatus.Cancelled)
                ordinary.Add(payment);
        }
        return ordinary.GroupBy(payment => payment.InvoiceId is > 0 ? null : payment.SellerCompanyId)
            .SelectMany(FilterSellerPayments).Concat(posted).ToArray();
    }

    private static IEnumerable<Payment> FilterSellerPayments(IEnumerable<Payment> payments)
    {
        foreach (var invoice in payments.GroupBy(InvoiceManagedPaymentRules.BuildAggregateKey, StringComparer.OrdinalIgnoreCase))
        {
            // A legacy header may predate branch attribution. Match it to a single
            // schedule of that seller, never to another branch's header or schedule.
            var header = invoice.FirstOrDefault(row => row.DocumentKind == DocumentKind.Invoice);
            if (header is null || header.InvoiceId is > 0
                || (header.SellerCompanyId.HasValue && !header.SellerBranchId.HasValue
                    && invoice.Count(row => row.DocumentKind == DocumentKind.Invoice) == 1
                    && invoice.Where(row => row != header).Select(row => row.SellerBranchId).Distinct().Take(2).Count() == 1))
            {
                foreach (var row in InvoiceManagedPaymentRules.FilterVisiblePayments(invoice))
                    yield return row;
                continue;
            }

            foreach (var branch in invoice.GroupBy(row => row.SellerBranchId))
                foreach (var row in InvoiceManagedPaymentRules.FilterVisiblePayments(branch))
                    yield return row;
        }
    }

    public (IReadOnlyList<CaseFinancePayment> Payments, decimal IncomeReduction) Project(IEnumerable<Payment> candidates)
    {
        var result = new List<CaseFinancePayment>();
        var incomeReduction = 0m;
        foreach (var group in candidates.GroupBy(payment => payment.InvoiceId))
        {
            var original = group.Where(payment => payment.Status != PaymentStatus.Cancelled).ToArray();
            if (group.Key is not int invoiceId || !reversals.TryGetValue(invoiceId, out var reversal))
            {
                result.AddRange(original.Select(CaseFinancePayment.FromPayment));
                continue;
            }

            var visible = InvoiceManagedPaymentRules.FilterVisiblePayments(original);
            var representative = original.FirstOrDefault(payment => payment.Id == reversal.InvoicePaymentId);
            var sources = invoicePayments[invoiceId].ToArray();
            var sourceIds = sources.Select(payment => payment.Id).ToHashSet();
            int? invoiceDocumentId = sourceIds.Contains(reversal.InvoicePaymentId) ? reversal.InvoicePaymentId : null;
            if (representative is not null && invoiceDocumentId.HasValue
                && visible.All(payment => payment.Id == representative.Id))
            {
                var (paid, outstanding, _) = InvoicePaymentStateService.ResolveInvoiceAmounts(representative, sources, DateTime.UtcNow);
                var accrual = reversal.Describe(representative.Amount, paid, outstanding);
                var balance = PostedInvoiceAccrualReversal.ResolveOutstanding(accrual, paid);
                result.Add(new(representative, accrual.AdjustedAccrual, paid, balance, balance == 0m, true, invoiceDocumentId));
                if (representative.Type == PaymentType.Income)
                    incomeReduction += Math.Max(0m, representative.Amount - accrual.AdjustedAccrual);
                continue;
            }

            var ordinaryInvoice = reversal.Adjustments.ContainsKey(reversal.InvoicePaymentId);
            foreach (var payment in visible)
            {
                if (!sourceIds.Contains(payment.Id))
                {
                    result.Add(CaseFinancePayment.FromPayment(payment));
                    continue;
                }
                if (reversal.Adjustments.TryGetValue(payment.Id, out var adjustment))
                {
                    var paid = reversal.RecordedPayments[payment.Id];
                    var adjusted = Math.Max(0m, payment.Amount + adjustment);
                    result.Add(new(payment, adjusted, paid, Math.Max(0m, adjusted - paid), adjusted <= paid, true, invoiceDocumentId));
                    if (payment.Type == PaymentType.Income) incomeReduction -= adjustment;
                }
                else
                {
                    var paid = InvoicePaymentStateService.ResolvePaidAmount(payment);
                    var balance = Math.Max(0m, payment.Amount - paid);
                    var closed = ordinaryInvoice && payment.DocumentKind == DocumentKind.Payment && balance > 0m;
                    result.Add(new(payment, closed ? paid : payment.Amount, paid, closed ? 0m : balance, closed, true, invoiceDocumentId));
                }
            }

            if (representative?.Type == PaymentType.Income && sourceIds.Contains(representative.Id)
                && !visible.Any(payment => payment.Id == representative.Id)
                && reversal.Adjustments.TryGetValue(representative.Id, out var invoiceAdjustment))
                incomeReduction -= invoiceAdjustment;

            incomeReduction += group.Where(payment => payment.Type == PaymentType.Income
                    && payment.Status == PaymentStatus.Cancelled && sourceIds.Contains(payment.Id)
                    && InvoiceManagedPaymentRules.IsGeneratedInstallmentPayment(payment))
                .Sum(payment => Math.Max(0m, payment.Amount - InvoicePaymentStateService.ResolvePaidAmount(payment)));
        }
        return (result, incomeReduction);
    }

    public static decimal ResolveCaseDebt(decimal fee, decimal paid, decimal invoiceOutstanding, decimal reduction)
        => fee <= 0m ? invoiceOutstanding : reduction > 0m
            ? Math.Max(invoiceOutstanding, Math.Max(0m, fee - paid - reduction))
            : Math.Max(0m, fee - paid);
}
