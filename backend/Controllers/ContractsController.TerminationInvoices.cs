using System.Globalization;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Invoices;

namespace PayPlanner.Api.Controllers;

public partial class ContractsController
{
    private static bool HasConflictingTerminationSources(Payment invoice, IEnumerable<Payment> relatedPayments)
        => relatedPayments.Any(payment =>
            (payment.ClientId.HasValue && payment.ClientId != invoice.ClientId)
            || (payment.LegalEntityId.HasValue && payment.LegalEntityId != invoice.LegalEntityId)
            || (payment.SellerCompanyId.HasValue && payment.SellerCompanyId != invoice.SellerCompanyId)
            || (payment.SellerBranchId.HasValue && payment.SellerBranchId != invoice.SellerBranchId)
            || (payment.DocumentKind == DocumentKind.Invoice
                && (payment.ClientId != invoice.ClientId || payment.LegalEntityId != invoice.LegalEntityId
                    || payment.Type != invoice.Type || payment.SellerCompanyId != invoice.SellerCompanyId
                    || payment.SellerBranchId != invoice.SellerBranchId)));

    private async Task<IReadOnlyList<ContractTerminationInvoiceDto>?> BuildTerminationInvoiceReviewAsync(
        Contract contract, DataVisibilityAccess? access, IReadOnlyDictionary<int, PostedInvoiceAccrualReversal> reversals, CancellationToken ct)
    {
        if (access is null) return null;
        var invoices = GetContractInvoicePayments(contract);
        if (!access.SeesAll)
        {
            var paymentIds = invoices.SelectMany(invoice => (invoice.Invoice?.Payments ?? []).Select(payment => payment.Id)
                    .Append(invoice.Id)).Distinct().ToArray();
            if (!await CanReadTerminationPaymentsAsync(access, paymentIds, ct)) return null;
        }

        return invoices.GroupBy(invoice => (invoice.InvoiceId, LegacyId: invoice.InvoiceId.HasValue ? 0 : invoice.Id))
            .Select(group =>
            {
                var invoice = group.OrderBy(item => item.Id).First();
                var payments = invoice.Invoice?.Payments;
                var ambiguous = group.Skip(1).Any() || (payments is not null &&
                    (HasConflictingTerminationSources(invoice, payments) || payments.Any(payment => payment.Type != invoice.Type)));
                var (paid, outstanding, status) = ambiguous
                    ? ResolveTerminationInvoiceFallback(invoice)
                    : ResolveTerminationInvoiceAmounts(invoice);
                var reversal = MatchTerminationReversal(invoice, reversals);
                var accrual = ambiguous ? null : reversal?.Describe(invoice.Amount, paid, outstanding);
                if (accrual is not null)
                    outstanding = PostedInvoiceAccrualReversal.ResolveOutstanding(accrual, paid);
                var installments = ambiguous || payments is null ? Array.Empty<ContractTerminationInstallmentDto>() : payments
                    .Where(payment => payment.Id != invoice.Id && InvoiceManagedPaymentRules.IsGeneratedInstallmentPayment(payment))
                    .OrderBy(InvoicePaymentStateService.EffectivePlannedDate).ThenBy(payment => payment.Id)
                    .Select(payment =>
                    {
                        var adjustment = reversal?.Adjustments.GetValueOrDefault(payment.Id) ?? 0m;
                        return new ContractTerminationInstallmentDto(payment.Id,
                            InvoicePaymentStateService.EffectivePlannedDate(payment), (payment.LastPaymentDate ?? payment.PaidDate)?.Date,
                            payment.Amount, InvoicePaymentStateService.ResolvePaidAmount(payment),
                            Math.Max(0m, InvoicePaymentStateService.ResolveOutstandingAmount(payment) + adjustment), payment.Status.ToString())
                        {
                            AccrualAdjustment = adjustment == 0m ? null : adjustment,
                        };
                    })
                    .ToArray();
                return new ContractTerminationInvoiceDto(invoice.Id,
                    Normalize(invoice.Invoice?.Number) ?? Normalize(invoice.Account) ?? Normalize(invoice.LegacyAccountNumber),
                    (invoice.Invoice?.Date ?? invoice.AccountDate ?? invoice.LegacyAccountDate ?? invoice.Date).Date,
                    invoice.Amount, ambiguous ? null : paid, ambiguous ? null : outstanding, status.ToString(), ambiguous, installments)
                {
                    AccrualReversal = accrual,
                };
            })
            .OrderBy(invoice => invoice.Date).ThenBy(invoice => invoice.PaymentId).ToArray();
    }

    private Task<IReadOnlyDictionary<int, PostedInvoiceAccrualReversal>> ReadTerminationReversalsAsync(Contract contract, CancellationToken ct)
        => PostedInvoiceAccrualReversal.ReadAsync(_db,
            GetContractInvoicePayments(contract).Where(invoice => invoice.InvoiceId.HasValue).Select(invoice => invoice.Id), ct);

    private static PostedInvoiceAccrualReversal? MatchTerminationReversal(Payment invoice,
        IReadOnlyDictionary<int, PostedInvoiceAccrualReversal> reversals)
        => reversals.TryGetValue(invoice.Id, out var reversal) && reversal.InvoiceId == invoice.InvoiceId ? reversal : null;

    private static object BuildTerminationInvoiceSnapshot(Contract contract)
        => GetContractInvoicePayments(contract).OrderBy(invoice => invoice.Id).Select(invoice => new
        {
            Representative = SnapshotPayment(invoice),
            Number = invoice.Invoice?.Number ?? invoice.Account ?? invoice.LegacyAccountNumber,
            InvoiceDate = (invoice.Invoice?.Date ?? invoice.AccountDate ?? invoice.LegacyAccountDate ?? invoice.Date).Date.Ticks,
            Workflow = invoice.InvoiceWorkflowStatus,
            Payments = invoice.Invoice?.Payments is { } payments && !HasConflictingTerminationSources(invoice, payments)
                ? payments.Where(payment => payment.Id != invoice.Id).OrderBy(payment => payment.Id).Select(SnapshotPayment).ToArray()
                : [],
        }).ToArray();

    private static object SnapshotPayment(Payment payment)
        => new
        {
            payment.Id,
            payment.Status,
            payment.Type,
            payment.DocumentKind,
            payment.IsPaid,
            Installment = InvoiceManagedPaymentRules.IsGeneratedInstallmentPayment(payment),
            Amount = payment.Amount.ToString("G29", CultureInfo.InvariantCulture),
            Paid = payment.PaidAmount.ToString("G29", CultureInfo.InvariantCulture),
            Planned = InvoicePaymentStateService.EffectivePlannedDate(payment).Ticks,
            PaidDate = (payment.LastPaymentDate ?? payment.PaidDate)?.Date.Ticks,
        };

    private static (decimal Paid, decimal Outstanding, PaymentStatus Status) ResolveTerminationInvoiceFallback(Payment invoice)
        => (InvoicePaymentStateService.ResolvePaidAmount(invoice),
            invoice.InvoiceWorkflowStatus == InvoiceWorkflowStatus.Cancelled ? 0m : InvoicePaymentStateService.ResolveOutstandingAmount(invoice),
            invoice.InvoiceWorkflowStatus == InvoiceWorkflowStatus.Cancelled ? PaymentStatus.Cancelled : invoice.Status);

    private static (decimal Paid, decimal Outstanding, PaymentStatus Status) ResolveTerminationInvoiceAmounts(Payment invoice)
    {
        var payments = invoice.Invoice?.Payments;
        if (invoice.InvoiceWorkflowStatus == InvoiceWorkflowStatus.Cancelled || payments is null || payments.Count == 0
            || HasConflictingTerminationSources(invoice, payments))
            return ResolveTerminationInvoiceFallback(invoice);

        var sources = InvoicePaymentStateService.SelectStatusSourcePayments(payments.ToArray(), invoice.Id, invoice.Amount);
        var paid = sources.Sum(InvoicePaymentStateService.ResolvePaidAmount);
        var sourceOutstanding = sources.Sum(InvoicePaymentStateService.ResolveOutstandingAmount);
        var status = InvoicePaymentStateService.DeriveInvoiceStatus(sources, invoice.Amount, invoice.Status, invoice.Date, DateTime.UtcNow);
        var outstanding = InvoicePaymentStateService.ResolveEffectiveOutstandingAmount(invoice.Amount, paid, status,
            sourceOutstanding, payments.Any(payment => payment.Status == PaymentStatus.Cancelled));
        return (paid, outstanding, status);
    }
}
