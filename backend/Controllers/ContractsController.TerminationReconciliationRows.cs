using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Invoices;

namespace PayPlanner.Api.Controllers;

public partial class ContractsController
{
    private const string ReviewReconciliationDates = "Проверьте даты оплат и аннулирования. По одной или нескольким строкам нельзя подтвердить расчёт на выбранную дату.";
    private const string ReviewReconciliationPayments = "Сверьте поступления в разделе «Деньги» с оплатами по счетам. Сейчас их суммы или основания расходятся.";

    private static (IReadOnlyList<ContractTerminationReconciliationRowDto>? Rows, string? Issue) BuildTerminationReconciliationRows(
        IReadOnlyList<Payment> invoices, IReadOnlyList<Payment> payments, IReadOnlyList<Act> acts,
        IReadOnlyList<InvoiceActQueryExtensions.AcceptedActVersion> versions, HashSet<int> currentIds,
        DateOnly from,
        IReadOnlyList<ReconciliationMovement> movements, IReadOnlyList<ClientBalanceTransaction> clientBalance,
        IReadOnlyDictionary<int, PostedInvoiceAccrualReversal> reversals, IReadOnlySet<int> remainderIds,
        IReadOnlySet<int> retiredScheduleIds, DateOnly through,
        out IReadOnlyDictionary<int, decimal> effectiveInvoiceAccruals, out bool hasUnsignedServiceAct)
    {
        effectiveInvoiceAccruals = new Dictionary<int, decimal>();
        hasUnsignedServiceAct = false;
        var rows = new List<ContractTerminationReconciliationRowDto>();
        var recordedCredits = new HashSet<int>();
        var paymentsByInvoice = payments.ToLookup(item => item.InvoiceId);
        var appliedByPayment = clientBalance.Where(item => item.Type == ClientBalanceTransactionType.CreditApplied
            && item.Direction == ClientBalanceDirection.Debit && item.Amount > 0m).ToLookup(item => item.PaymentId);
        var operationsByInvoice = movements.ToLookup(item => item.InvoiceId);
        var balanceByInvoice = clientBalance.ToLookup(item => item.InvoiceId);
        var invoicePaymentIds = invoices.Select(item => item.Id).ToHashSet();

        foreach (var invoice in invoices)
        {
            var related = invoice.InvoiceId.HasValue ? paymentsByInvoice[invoice.InvoiceId].ToArray() : [invoice];
            var invoiceDate = InvoiceReconciliationDate(invoice);
            var number = invoice.Invoice?.Number ?? invoice.Account ?? invoice.LegacyAccountNumber;
            if (!remainderIds.Contains(invoice.Id))
                Add(invoiceDate, "invoice", invoice.Id, number, invoice.Amount, invoice.Amount, 0);
            var reversal = MatchTerminationReversal(invoice, reversals);
            var cancelled = invoice.Status == PaymentStatus.Cancelled
                || InvoiceWorkflowStatus.Normalize(invoice.InvoiceWorkflowStatus) == InvoiceWorkflowStatus.Cancelled;
            if (reversal is not null)
            {
                var adjustment = reversal.Adjustments.Values.Sum();
                if (adjustment < -invoice.Amount) return (null, ReviewReconciliationLinks);
                Add(reversal.EffectiveDate, "adjustment", invoice.Id, number, -adjustment, adjustment, 0);
            }
            else if (cancelled && DateOnly.FromDateTime(invoiceDate) <= through)
            {
                if (invoice.InvoiceCancelledAt is not DateTime cancelledAt || cancelledAt.Date < invoiceDate.Date)
                    return (null, ReviewReconciliationDates);
                Add(cancelledAt, "adjustment", invoice.Id, number, invoice.Amount, -invoice.Amount, 0);
            }

            if (!cancelled && DateOnly.FromDateTime(invoiceDate) <= through)
            {
                var cancelledInstallments = related.Where(item => InvoiceManagedPaymentRules.IsGeneratedInstallmentPayment(item)
                    && item.Status == PaymentStatus.Cancelled && !retiredScheduleIds.Contains(item.Id)
                    && (reversal is null || !reversal.Adjustments.ContainsKey(item.Id))).ToArray();
                if (cancelledInstallments.Any(item => item.InvoiceCancelledAt is not DateTime cancelledAt
                        || cancelledAt.Date < invoiceDate.Date || item.Amount <= 0 || item.PaidAmount != 0m || item.IsPaid
                        || item.PaidDate.HasValue || item.LastPaymentDate.HasValue))
                    return (null, ReviewReconciliationDates);

                var removedByDate = cancelledInstallments.GroupBy(item => DateOnly.FromDateTime(item.InvoiceCancelledAt!.Value))
                    .Where(group => group.Key <= through).OrderBy(group => group.Key)
                    .Select(group => (Date: group.Key, Amount: group.Sum(item => item.Amount))).ToArray();
                var adjusted = reversal is not null && DateOnly.FromDateTime(reversal.EffectiveDate) <= through
                    ? reversal.Adjustments.Values.Sum() : 0m;
                if (removedByDate.Sum(item => item.Amount) - adjusted > invoice.Amount)
                    return (null, ReviewReconciliationLinks);
                foreach (var removal in removedByDate)
                    Add(removal.Date.ToDateTime(TimeOnly.MinValue), "adjustment", invoice.Id, number, removal.Amount, -removal.Amount, 0);
            }

            var sources = InvoicePaymentStateService.SelectStatusSourcePayments(related, invoice.Id, invoice.Amount);
            var receipts = operationsByInvoice[invoice.InvoiceId ?? 0].Where(item => !item.LateReceipt && !item.Refund).ToArray();
            if (receipts.Length == 0)
            {
                foreach (var source in sources)
                    if (!AddRecordedPayment(source, number)) return (null, ReviewReconciliationDates);
                continue;
            }

            var paidFromBalance = sources.SelectMany(item => appliedByPayment[item.Id]).ToArray();
            var overpayments = balanceByInvoice[invoice.InvoiceId].Where(item => item.Type == ClientBalanceTransactionType.Overpayment
                && item.Direction == ClientBalanceDirection.Credit).ToDictionary(item => item.ExternalKey ?? $"unlinked:{item.Id}");
            var deposited = 0m;
            foreach (var movement in receipts)
            {
                if (movement.Direction != MoneyOperationDirection.Income || !IsRubleFact(movement)
                    || movement.Status != MoneyOperationMatchStatus.Matched) return (null, ReviewReconciliationPayments);
                Add(movement.Date, "receipt", movement.Id, movement.Number ?? number, movement.Amount, 0, movement.Amount);
                if (!overpayments.TryGetValue(FormattableString.Invariant($"money-operation-overpayment:{movement.Id}"), out var credit)) continue;
                if (credit.Amount <= 0m || credit.Amount > movement.Amount) return (null, ReviewReconciliationPayments);
                Add(credit.CreatedAt, "creditTransfer", credit.Id, number, credit.Amount, credit.Amount, 0);
                deposited += credit.Amount;
                recordedCredits.Add(credit.Id);
            }
            if (receipts.Sum(item => item.Amount) - deposited + paidFromBalance.Sum(item => item.Amount)
                != sources.Sum(InvoicePaymentStateService.ResolvePaidAmount)) return (null, ReviewReconciliationPayments);
            foreach (var credit in paidFromBalance) AddAppliedCredit(credit, number);
        }

        var invoiceAccruals = rows.Where(row => row.Kind is "invoice" or "adjustment")
            .GroupBy(row => row.SourceId).ToDictionary(group => group.Key, group => group.Sum(row => row.Debit));
        effectiveInvoiceAccruals = invoiceAccruals;
        var invoiceHeaders = invoices.Where(invoice => invoice.InvoiceId.HasValue)
            .ToDictionary(invoice => invoice.InvoiceId!.Value, invoice => invoice.Id);
        foreach (var item in payments.Where(item => !item.InvoiceId.HasValue && !invoicePaymentIds.Contains(item.Id)))
        {
            if (item.DocumentKind == DocumentKind.Accrual)
            {
                if (item.Status == PaymentStatus.Cancelled && DateOnly.FromDateTime(item.Date) <= through)
                    return (null, ReviewReconciliationDates);
                Add(item.Date, "accrual", item.Id, item.Account, item.Amount, item.Amount, 0);
            }
            if (!AddRecordedPayment(item, item.Account)) return (null, ReviewReconciliationDates);
        }

        var byPaymentId = payments.ToDictionary(item => item.Id);
        var families = versions.OrderByDescending(v => v.DecisionId).ThenByDescending(v => v.Rank)
            .ThenByDescending(v => v.Act.Id).ToLookup(v => v.Act.OriginalActId!.Value);
        foreach (var original in acts.Where(a => !a.OriginalActId.HasValue))
        {
            var workflow = ActWorkflowStatus.Normalize(original.WorkflowStatus);
            var cancelled = original.Status == ActStatus.Terminated || workflow == ActWorkflowStatus.Cancelled;
            var issued = original.Status is ActStatus.Signed or ActStatus.Transferred || original.SignedAt.HasValue
                || original.SentForSigningAt.HasValue || workflow is ActWorkflowStatus.Approved or ActWorkflowStatus.Signed or ActWorkflowStatus.OnSigning;
            var family = families[original.Id];
            var lastDay = through.ToDateTime(TimeOnly.MinValue);
            Act ActiveOn(DateTime day) => family.FirstOrDefault(v => v.Since.Date <= day
                && (v.Act.CancelledAt == null || v.Act.CancelledAt.Value.Date > day))?.Act ?? original;

            var current = ActiveOn(lastDay);
            var activeOnLastDay = !cancelled || original.CancelledAt?.Date > lastDay;
            // Unissued originals (including RequiresClientSignature) have no financial row.
            // ActiveOn already applies the effective and cancellation dates of accepted corrections.
            if (activeOnLastDay
                && current.Status != ActStatus.Signed && current.SignedAt is null
                && ActWorkflowStatus.Normalize(current.WorkflowStatus) != ActWorkflowStatus.Signed)
                hasUnsignedServiceAct = true;
            // Approval can issue a replacement even when its original stayed a draft.
            if ((issued || current.Id != original.Id) && activeOnLastDay)
                currentIds.Add(current.Id);
            if (!issued && !family.Any()) continue;
            if (original.InvoiceId is int reference && byPaymentId.TryGetValue(reference, out var linked))
            {
                if (currentIds.Contains(current.Id))
                {
                    var invoiceId = invoicePaymentIds.Contains(reference) ? reference : invoiceHeaders.GetValueOrDefault(linked.InvoiceId ?? 0);
                    if (invoiceId == 0 || invoiceAccruals.GetValueOrDefault(invoiceId) < current.Amount)
                        return (null, "Сверьте связанный акт со счётом. Начисление по счёту на выбранную дату не покрывает сумму акта.");
                    Add(current.Date, "linkedAct", current.Id, current.Number, current.Amount, 0, 0);
                }
                continue;
            }

            // Only the change in the accepted amount is chargeable. Replay the actual
            // decision and cancellation days so a later report keeps every earlier balance.
            if (issued) Add(original.Date, "act", original.Id, original.Number, original.Amount, original.Amount, 0);
            var previous = original;
            var previousAmount = issued ? original.Amount : 0m;
            var days = family.Select(v => v.Since.Date)
                .Concat(family.Where(v => v.Act.CancelledAt.HasValue).Select(v => v.Act.CancelledAt!.Value.Date))
                .Where(day => day <= lastDay).Distinct().Order();
            foreach (var day in days)
            {
                if (cancelled && original.CancelledAt?.Date <= day) break;
                var version = ActiveOn(day);
                if (version.Id == previous.Id) continue;
                if (day < original.Date.Date) return (null, ReviewReconciliationDates);
                var restored = previous.CancelledAt?.Date == day;
                var backdated = DateOnly.FromDateTime(version.Date) < from && DateOnly.FromDateTime(day) >= from;
                var amount = version.Id == original.Id && !issued ? 0m : version.Amount;
                var adjustment = restored || backdated;
                var documentDate = DateOnly.FromDateTime(version.Date);
                var includeDocument = (version.Id != original.Id || issued)
                    && (adjustment || day != version.Date.Date);
                Add(day, adjustment ? "adjustment" : "act", version.Id, version.Number,
                    amount, amount - previousAmount, 0, includeDocument ? documentDate : null);
                previous = version;
                previousAmount = amount;
            }
            if (cancelled)
            {
                if (original.CancelledAt is not DateTime cancelledAt || cancelledAt.Date < original.Date.Date)
                    return (null, ReviewReconciliationDates);
                if (previousAmount != 0m)
                    Add(cancelledAt, "adjustment", original.Id, original.Number, previousAmount, -previousAmount, 0);
            }
        }

        var balanceById = clientBalance.ToDictionary(item => item.Id);
        foreach (var movement in movements.Where(item => (item.Refund || item.LateReceipt) && DateOnly.FromDateTime(item.Date) <= through))
        {
            if (!movement.BankFact || !IsRubleFact(movement)
                || movement.Refund && (movement.Direction != MoneyOperationDirection.Expense || movement.Status != MoneyOperationMatchStatus.Matched)
                || movement.LateReceipt && movement.Direction != MoneyOperationDirection.Income)
                return (null, ReviewReconciliationPayments);
            Add(movement.Date, movement.Refund ? "refund" : "lateReceipt", movement.Id, movement.Number,
                movement.Amount, movement.Refund ? movement.Amount : 0, movement.Refund ? 0 : movement.Amount);
            if (movement.BalanceTransactionId is not int id) continue;
            if (!balanceById.TryGetValue(id, out var credit) || credit.Type != ClientBalanceTransactionType.LateReceiptCredit
                || credit.Direction != ClientBalanceDirection.Credit || credit.InvoiceId != movement.InvoiceId
                || credit.Amount != movement.Amount || credit.CreatedAt.Date < movement.Date.Date)
                return (null, ReviewReconciliationPayments);
            Add(credit.CreatedAt, "creditTransfer", credit.Id, movement.Number, credit.Amount, credit.Amount, 0);
            recordedCredits.Add(credit.Id);
        }

        if (clientBalance.Any(item => DateOnly.FromDateTime(item.CreatedAt) <= through && !recordedCredits.Contains(item.Id)))
            return (null, ReviewReconciliationPayments);
        return (rows, null);

        bool AddRecordedPayment(Payment item, string? number)
        {
            var credits = appliedByPayment[item.Id].ToArray();
            var cash = InvoicePaymentStateService.ResolvePaidAmount(item) - credits.Sum(credit => credit.Amount);
            if (cash < 0m) return false;
            foreach (var credit in credits) AddAppliedCredit(credit, number);
            if (cash == 0m) return true;
            // A payment row stores a running total and the most recent date, not
            // the dates of each cash movement in that total.
            if ((item.LastPaymentDate ?? item.PaidDate) is not DateTime received || DateOnly.FromDateTime(received) > through)
                return false;
            Add(received, "payment", item.Id, item.PaymentOrderNumber ?? number, cash, 0, cash);
            return true;
        }

        void AddAppliedCredit(ClientBalanceTransaction credit, string? number)
        {
            var kind = credit.ExternalKey?.StartsWith("termination-credit-application:", StringComparison.Ordinal) == true
                ? "offsetApplied" : "creditApplied";
            Add(credit.CreatedAt, kind, credit.Id, number, credit.Amount, 0, credit.Amount);
            recordedCredits.Add(credit.Id);
        }

        void Add(DateTime date, string kind, int id, string? number, decimal amount, decimal debit, decimal credit,
            DateOnly? actDocumentDate = null)
        {
            var day = DateOnly.FromDateTime(date);
            if (day <= through) rows.Add(new(day, kind, id, number, amount, debit, credit) { ActDocumentDate = actDocumentDate });
        }
    }

    private static bool IsRubleFact(ReconciliationMovement movement)
        => movement.Amount > 0m && string.Equals(movement.Currency?.Trim(), "RUB", StringComparison.OrdinalIgnoreCase);

    private static DateTime InvoiceReconciliationDate(Payment invoice)
        => invoice.Invoice?.Date ?? invoice.AccountDate ?? invoice.LegacyAccountDate ?? invoice.Date;
}
