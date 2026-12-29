using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;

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
                })
                .ToListAsync(ct);

            var visiblePayments = InvoiceManagedPaymentRules
                .FilterVisiblePayments(payments)
                .Where(payment => tableScope || !status.HasValue || payment.Status == status.Value)
                .ToList();

            StatsBucket MakeBucket(PaymentType paymentType)
            {
                var byType = visiblePayments
                    .Where(payment => payment.Type == paymentType && payment.Status != PaymentStatus.Cancelled)
                    .ToList();

                var completed = byType.Where(payment => payment.Status == PaymentStatus.Completed).ToList();
                var pending = byType.Where(payment => payment.Status == PaymentStatus.Pending || payment.Status == PaymentStatus.Processing).ToList();
                var overdue = byType.Where(payment => payment.Status == PaymentStatus.Overdue).ToList();

                return new StatsBucket
                {
                    CompletedAmount = completed.Sum(payment => payment.PaidAmount),
                    CompletedCount = completed.Count,
                    PendingAmount = pending.Sum(payment => payment.OutstandingAmount),
                    PendingCount = pending.Count,
                    OverdueAmount = overdue.Sum(payment => payment.OutstandingAmount),
                    OverdueCount = overdue.Count,
                    CollectedAmount = byType.Sum(payment => payment.PaidAmount),
                    TotalAmount = byType.Sum(payment => payment.Amount),
                    TotalCount = byType.Count,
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
