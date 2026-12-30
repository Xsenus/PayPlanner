using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services.Invoices;

namespace PayPlanner.Api.Services
{
    /// <summary>
    /// Сервис расчёта сводной статистики по платежам.
    /// Выполняет агрегирование по платежам за выбранный период, предварительно
    /// убирая представительские счета, которые дублируют график рассрочки.
    /// </summary>
    public class StatsSummaryService
    {
        private readonly PaymentContext _db;

        /// <summary>
        /// Создаёт экземпляр сервиса сводной статистики.
        /// </summary>
        /// <param name="db">EF Core контекст с таблицей платежей.</param>
        public StatsSummaryService(PaymentContext db) => _db = db;

        /// <summary>
        /// Рассчитать сводную статистику по платежам с фильтрами.
        /// </summary>
        public async Task<StatsSummary> GetAsync(int? clientId, int? caseId, DateTime? from, DateTime? to,
            string? period, PaymentType? type, PaymentStatus? status, string? q, string? clientRole,
            DataVisibilityAccess visibility, CancellationToken ct,
            string? timeZoneId = null, DateTime? nowUtc = null,
            int? contractId = null, int? invoiceId = null, int? actId = null, string? filterScope = null,
            bool partialOnly = false)
        {
            // A table passes both dates exactly as queried. In particular, an inverted
            // range must stay empty, while legacy callers retain the period resolver.
            var tableScope = filterScope is "calendar" or "payments";
            var tableRange = tableScope && from.HasValue && to.HasValue;
            var (f, t) = tableRange
                ? (from!.Value.Date, to!.Value.Date)
                : PeriodHelper.Resolve(from, to, period, tzId: timeZoneId, nowUtc: nowUtc);
            var visibleQuery = _db.Payments.AsNoTracking().ApplyPaymentVisibility(visibility);
            var qry = visibleQuery.ExcludeInstallmentParentInvoices(_db)
                .ApplyPaymentDocumentFilters(_db, visibleQuery, contractId, invoiceId, actId);

            if (!tableRange)
                qry = qry.Where(x => x.Date >= f && x.Date <= t);

            if (tableScope)
            {
                qry = qry.ApplyPaymentFilters(tableRange ? from : null, tableRange ? to : null,
                    clientId, caseId, filterScope == "payments" ? q : null, clientRole);
                if (filterScope == "calendar" && !string.IsNullOrWhiteSpace(q))
                    qry = ApplyCalendarSearch(qry, q);
            }
            else
            {
                qry = ApplyLegacyFilters(qry, clientId, caseId, clientRole, q);
            }

            if (type.HasValue)
            {
                qry = qry.Where(x => x.Type == type.Value);
            }

            // A receipt excluded by the table must not hide its still outstanding invoice.
            if (tableScope && status.HasValue)
                qry = qry.Where(payment => payment.Status == status.Value);
            if (partialOnly)
                qry = qry.OnlyPartiallyPaid();

            var payments = await qry
                .Select(x => new Payment
                {
                    Id = x.Id,
                    InvoiceId = x.InvoiceId,
                    Account = x.Account,
                    AccountDate = x.AccountDate,
                    LegacyAccountNumber = x.LegacyAccountNumber,
                    LegacyAccountDate = x.LegacyAccountDate,
                    Amount = x.Amount,
                    PaidAmount = x.PaidAmount,
                    Date = x.Date,
                    ClientId = x.ClientId,
                    ExpenseClientId = x.ExpenseClientId,
                    ClientCaseId = x.ClientCaseId,
                    Type = x.Type,
                    Status = x.Status,
                    DocumentKind = x.DocumentKind,
                    SystemNotes = x.SystemNotes,
                    LegalEntityId = x.LegalEntityId,
                    ExpenseLegalEntityId = x.ExpenseLegalEntityId,
                    InvoiceWorkflowStatus = x.InvoiceWorkflowStatus,
                    InvoiceCancelledAt = x.InvoiceCancelledAt,
                })
                .ToListAsync(ct);

            var visiblePayments = InvoiceManagedPaymentRules
                .FilterVisiblePayments(payments)
                .Where(payment => tableScope || !status.HasValue || payment.Status == status.Value)
                .ToList();

            // A plain invoice and its receipts are two kinds of rows in the list, but
            // represent the same money. Do not change the shared invoice or ledger rules.
            var linked = tableScope && !status.HasValue && !partialOnly && visiblePayments.Count < payments.Count
                ? await GetOrdinaryBalancesAsync(payments, visibleQuery, visibility.SeesAll, ct)
                : new List<InvoiceBalance>();

            StatsBucket MakeBucket(PaymentType paymentType)
            {
                var byType = visiblePayments
                    .Where(payment => payment.Type == paymentType && payment.Status != PaymentStatus.Cancelled)
                    .ToList();

                var completed = byType.Where(payment => payment.Status == PaymentStatus.Completed).ToList();
                var pending = byType.Where(payment => payment.Status == PaymentStatus.Pending || payment.Status == PaymentStatus.Processing).ToList();
                var overdue = byType.Where(payment => payment.Status == PaymentStatus.Overdue).ToList();

                var balances = linked.Where(item => item.Invoice.Type == paymentType).ToList();
                var adjustment = balances.Sum(item => item.PaidAdjustment);
                var directPaid = balances.Sum(item => item.DirectPaid);
                var due = balances.Where(item => item.Invoice.Status != PaymentStatus.Overdue).ToList();
                var late = balances.Where(item => item.Invoice.Status == PaymentStatus.Overdue).ToList();

                return new StatsBucket
                {
                    HasInvoicePaymentMismatch = balances.Any(item => item.PaidAdjustment != 0m),
                    CompletedAmount = completed.Sum(payment => payment.PaidAmount) + adjustment,
                    CompletedCount = completed.Count,
                    PendingAmount = pending.Sum(payment => payment.OutstandingAmount) + due.Sum(item => item.Invoice.OutstandingAmount),
                    PendingCount = pending.Count + due.Count,
                    OverdueAmount = overdue.Sum(payment => payment.OutstandingAmount) + late.Sum(item => item.Invoice.OutstandingAmount),
                    OverdueCount = overdue.Count + late.Count,
                    CollectedAmount = byType.Sum(payment => payment.PaidAmount) + adjustment + directPaid,
                    TotalAmount = byType.Sum(payment => payment.Amount) + balances.Sum(item => item.Invoice.OutstandingAmount) + adjustment + directPaid,
                    TotalCount = byType.Count + balances.Count,
                };
            }

            var income = (!type.HasValue || type == PaymentType.Income) ? MakeBucket(PaymentType.Income) : new StatsBucket();
            var expense = (!type.HasValue || type == PaymentType.Expense) ? MakeBucket(PaymentType.Expense) : new StatsBucket();

            return new StatsSummary
            {
                IsPartial = !visibility.SeesAll,
                From = f,
                To = t,
                ClientId = clientId,
                CaseId = caseId,
                Income = income,
                Expense = expense
            };
        }

        private sealed record InvoiceBalance(Payment Invoice, decimal PaidAdjustment, decimal DirectPaid = 0m);

        private async Task<List<InvoiceBalance>> GetOrdinaryBalancesAsync(
            List<Payment> payments, IQueryable<Payment> visible, bool seesAll, CancellationToken ct)
        {
            var result = new List<InvoiceBalance>();
            var candidates = payments.Where(p => p.InvoiceId > 0)
                .GroupBy(p => p.InvoiceId!.Value)
                .Where(group => group.Count() > 1 && group.Count(p => p.DocumentKind == DocumentKind.Invoice) == 1)
                .Select(group => new
                {
                    InvoiceId = group.Key,
                    Header = group.Single(p => p.DocumentKind == DocumentKind.Invoice),
                    Rows = group.Where(p => p.DocumentKind != DocumentKind.Invoice).ToList(),
                })
                .Where(group => (group.Header.HasPartialPayment
                        || (group.Header.PaidAmount == 0m && group.Header.Amount > 0m
                            && group.Rows.All(row => row.Status == PaymentStatus.Cancelled)))
                    && group.Header.Status is PaymentStatus.Processing or PaymentStatus.Pending or PaymentStatus.Overdue
                    && group.Header.InvoiceCancelledAt == null
                    && group.Header.InvoiceWorkflowStatus != InvoiceWorkflowStatus.Cancelled
                    && !PaymentRemainderTransferRules.IsPartialRemainderSourcePayment(group.Header)
                    && group.Rows.All(row => IsOrdinaryReceipt(group.Header, row)))
                .ToList();
            if (candidates.Count == 0) return result;

            // A single extra query for all candidate invoices. Read only identities and
            // classification, never amounts outside the selected date range or search.
            var ids = candidates.Select(group => group.InvoiceId).ToArray();
            var reversed = PostedInvoiceAccrualReversal.InvoiceIds(_db);
            var related = await visible.Where(p => p.InvoiceId.HasValue && ids.Contains(p.InvoiceId.Value))
                .Select(p => new
                {
                    p.Id,
                    InvoiceId = p.InvoiceId!.Value,
                    Active = p.Status != PaymentStatus.Cancelled,
                    Special = reversed.Contains(p.InvoiceId.Value)
                        || _db.TerminationRemainderInvoices.Any(t => t.InvoiceId == p.InvoiceId)
                        || _db.PaymentRemainderTransfers.Any(t => t.SourcePaymentId == p.Id || t.RemainderPaymentId == p.Id)
                        || (p.SystemNotes != null && (p.SystemNotes.Contains(InvoiceManagedPaymentRules.InstallmentPaymentMarker)
                            || p.SystemNotes.Contains(PaymentRemainderTransferRules.PartialRemainderMarker)
                            || p.SystemNotes.Contains(PaymentRemainderTransferRules.PartialRemainderSourceMarker))),
                }).ToListAsync(ct);
            var groups = related.ToLookup(row => row.InvoiceId);
            foreach (var group in candidates)
            {
                var allRows = groups[group.InvoiceId];
                if (allRows.Any(row => row.Special) || !allRows.Any(row => row.Id == group.Header.Id && row.Active))
                    continue;

                var paid = group.Rows.Where(row => row.Status == PaymentStatus.Completed).ToList();
                if (paid.Count == 0)
                {
                    // A payment recorded directly on the invoice is not a completed receipt.
                    // A separate active receipt may instead lie outside this selection.
                    var hasOtherActiveRows = allRows.Any(row => row.Active && row.Id != group.Header.Id);
                    if (!hasOtherActiveRows || group.Header.HasPartialPayment)
                        result.Add(new InvoiceBalance(group.Header, 0m, hasOtherActiveRows ? 0m : group.Header.PaidAmount));
                    continue;
                }

                // Only reconcile a complete group. Otherwise the selection contains
                // just its visible receipts and the invoice's remaining balance.
                var complete = seesAll && allRows.Where(row => row.Active).Select(row => row.Id)
                    .ToHashSet().SetEquals(paid.Select(row => row.Id).Append(group.Header.Id));
                var adjustment = complete ? group.Header.PaidAmount - paid.Sum(row => row.PaidAmount) : 0m;
                result.Add(new InvoiceBalance(group.Header, adjustment));
            }

            return result;
        }

        private static bool IsOrdinaryReceipt(Payment header, Payment row) =>
            row.DocumentKind == DocumentKind.Payment && row.Type == header.Type
            && row.ClientId == header.ClientId && row.ExpenseClientId == header.ExpenseClientId
            && row.LegalEntityId == header.LegalEntityId && row.ExpenseLegalEntityId == header.ExpenseLegalEntityId
            && (row.Status == PaymentStatus.Cancelled
                || (row.Status == PaymentStatus.Completed && row.PaidAmount > 0m && row.Amount == row.PaidAmount));

        // Calendar.tsx searches the six displayed text fields and the original enum names.
        // Match the names before building the query so both providers compare enum values in SQL.
        private static IQueryable<Payment> ApplyCalendarSearch(IQueryable<Payment> qry, string search)
        {
            var term = search.Trim().ToLowerInvariant();
            var types = Enum.GetValues<PaymentType>()
                .Where(value => value.ToString().Contains(term, StringComparison.OrdinalIgnoreCase)).ToArray();
            var statuses = Enum.GetValues<PaymentStatus>()
                .Where(value => value.ToString().Contains(term, StringComparison.OrdinalIgnoreCase)).ToArray();

            return qry.Where(p =>
                types.Contains(p.Type) || statuses.Contains(p.Status) ||
                CaseSearchText.Lower(p.Description)!.Contains(term) ||
                CaseSearchText.Lower(p.Notes)!.Contains(term) ||
                (p.Client != null && CaseSearchText.Lower(p.Client.Name)!.Contains(term)) ||
                (p.DealType != null && CaseSearchText.Lower(p.DealType.Name)!.Contains(term)) ||
                (p.IncomeType != null && CaseSearchText.Lower(p.IncomeType.Name)!.Contains(term)) ||
                (p.PaymentSource != null && CaseSearchText.Lower(p.PaymentSource.Name)!.Contains(term)));
        }

        private static IQueryable<Payment> ApplyLegacyFilters(IQueryable<Payment> qry,
            int? clientId, int? caseId, string? clientRole, string? q)
        {
            if (clientId.HasValue)
            {
                var selectedClientId = clientId.Value;
                var normalizedClientRole = QueryExtensions.NormalizeClientRole(clientRole);
                qry = normalizedClientRole switch
                {
                    "counterparty" => qry.Where(x => x.ClientId == selectedClientId),
                    "expenseClient" => qry.Where(x => x.ExpenseClientId == selectedClientId),
                    _ => qry.Where(x =>
                        (x.Type == PaymentType.Income && x.ClientId == selectedClientId) ||
                        (x.Type == PaymentType.Expense &&
                            (x.ExpenseClientId == selectedClientId ||
                             (x.ExpenseClientId == null && x.ClientId == selectedClientId)))),
                };
            }

            if (caseId.HasValue)
            {
                qry = qry.Where(x =>
                    x.ClientCaseId == caseId.Value ||
                    x.InvoiceClientCases.Any(link => link.ClientCaseId == caseId.Value));
            }

            if (!string.IsNullOrWhiteSpace(q))
            {
                var s = q.Trim().ToLower();

                qry = qry.Where(p =>
                    (p.Description ?? "").ToLower().Contains(s) ||
                    (p.Notes ?? "").ToLower().Contains(s) ||
                    (p.Client != null && (p.Client.Name ?? "").ToLower().Contains(s)) ||
                    (p.DealType != null && (p.DealType.Name ?? "").ToLower().Contains(s)) ||
                    (p.IncomeType != null && (p.IncomeType.Name ?? "").ToLower().Contains(s)) ||
                    (p.PaymentSource != null && (p.PaymentSource.Name ?? "").ToLower().Contains(s))
                );
            }

            return qry;
        }
    }
}
