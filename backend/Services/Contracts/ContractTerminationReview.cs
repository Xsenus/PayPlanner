using System.Security.Claims;
using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Responses;

namespace PayPlanner.Api.Services.Contracts;

internal sealed class ContractTerminationReview(PaymentContext db, ClaimsPrincipal user)
{
    internal async Task<Contract?> LoadAsync(int id, CancellationToken ct)
    {
        var visibility = await db.ResolveDataVisibilityAsync(user, RolePermissionCatalog.Contracts, ct);
        if (visibility is null) return null;

        return await BuildContractDetailQuery(db, visibility).AsNoTrackingWithIdentityResolution()
            .FirstOrDefaultAsync(contract => contract.Id == id, ct);
    }

    internal async Task<ContractTerminationCheckDto> PrepareAsync(Contract contract, CancellationToken ct,
        bool includeReferencedInvoices = true)
    {
        var check = Build(contract);
        await RestrictTerminationFinancialDetailsAsync(contract, check, ct, includeReferencedInvoices);
        await CheckPriorTerminationCompensationAsync(contract, check, ct);
        check.FinancialReviewVersion = BuildFinancialReviewVersion(contract, check);
        if (CanCalculateSettlement(check)) check.SettlementVersion = BuildSettlementVersion(contract, check);
        return check;
    }

    internal static bool IsValidAgreedAmount(decimal amount)
        => amount >= 0m && amount <= 9_999_999_999_999m && decimal.Round(amount, 2) == amount;

    internal static decimal DebtToCancel(decimal agreedAmount, decimal paid, decimal currentDebt)
        => Math.Max(0m, currentDebt - Math.Max(0m, agreedAmount - paid));

    internal static int[] GetPaymentIds(Contract contract)
        => GetContractInvoicePayments(contract, includeDirectLegacyInvoices: true)
            .SelectMany(payment => payment.Invoice?.Payments.Select(related => related.Id).Append(payment.Id) ?? [payment.Id])
            .Concat(contract.Payments.Select(payment => payment.Id))
            .Concat(contract.ContractPayments.Select(link => link.PaymentId))
            .Distinct().ToArray();

    internal static IQueryable<Contract> BuildContractDetailQuery(PaymentContext db, DataVisibilityAccess? visibility)
    {
        var query = db.Contracts
            .AsSplitQuery()
            .Include(c => c.ClientContracts).ThenInclude(link => link.Client)
            .Include(c => c.LegalEntityContracts).ThenInclude(link => link.LegalEntity)
            .Include(c => c.ContractActs).ThenInclude(link => link.Act)
            .Include(c => c.ContractInvoices).ThenInclude(link => link.Invoice).ThenInclude(invoice => invoice!.Acts)
            .Include(c => c.ContractInvoices).ThenInclude(link => link.Invoice).ThenInclude(invoice => invoice!.InvoiceClientCases)
            .Include(c => c.ContractInvoices).ThenInclude(link => link.Invoice).ThenInclude(payment => payment.Invoice).ThenInclude(invoice => invoice!.Payments)
            .Include(c => c.ContractPayments).ThenInclude(link => link.Payment)
            .Include(c => c.Payments).ThenInclude(payment => payment.InvoiceClientCases)
            .Include(c => c.Payments).ThenInclude(payment => payment.Acts)
            .Include(c => c.Payments).ThenInclude(payment => payment.Invoice).ThenInclude(invoice => invoice!.Payments);

        return visibility is null ? query : query.ApplyContractVisibility(visibility);
    }

    private async Task AddTerminationPaymentInvoiceLinksAsync(ContractTerminationCheckDto check, DataVisibilityAccess invoiceVisibility,
        DataVisibilityAccess paymentVisibility, CancellationToken ct)
    {
        var paymentIds = check.StandalonePayments.Where(payment => payment.RequiresInvoiceLinkReview)
            .Select(payment => payment.Id).ToArray();
        if (paymentIds.Length == 0) return;
        var invoices = db.Payments.AsNoTracking().ApplyPaymentVisibility(invoiceVisibility)
            .ApplyUnambiguousInvoiceLinks().ApplyInvoiceRepresentativeFilter(db.Payments)
            .Where(invoice => invoice.DocumentKind == DocumentKind.Invoice && invoice.InvoiceId.HasValue);
        var links = await (from payment in db.Payments.AsNoTracking().ApplyPaymentVisibility(paymentVisibility)
                           where paymentIds.Contains(payment.Id) && payment.InvoiceId.HasValue
                           join invoice in invoices on payment.InvoiceId equals invoice.InvoiceId
                           select new { PaymentId = payment.Id, InvoiceId = invoice.Id, invoice.Type })
            .ToDictionaryAsync(row => row.PaymentId, row => new ContractTerminationPaymentInvoiceDto(row.InvoiceId, row.Type.ToString()), ct);
        if (links.Count > 0)
            check.StandalonePayments = check.StandalonePayments.Select(payment => links.TryGetValue(payment.Id, out var invoice)
                ? payment with { ReferencedInvoice = invoice } : payment).ToList();
    }

    private async Task RestrictTerminationFinancialDetailsAsync(Contract contract, ContractTerminationCheckDto check,
        CancellationToken ct, bool includeReferencedInvoices)
    {
        var invoiceVisibility = await db.ResolveDataVisibilityAsync(user, RolePermissionCatalog.Accounts, ct);
        if (invoiceVisibility is null)
        {
            check.Invoices = [];
        }
        else if (!invoiceVisibility.SeesAll && check.Invoices.Count > 0)
        {
            var payments = GetContractInvoicePayments(contract, includeDirectLegacyInvoices: true);
            var ids = payments.SelectMany(payment => payment.Invoice?.Payments.Select(related => related.Id) ?? [])
                .Concat(payments.Select(payment => payment.Id)).Distinct().ToArray();
            var visibleIds = await db.Payments.AsNoTracking().ApplyPaymentVisibility(invoiceVisibility)
                .Where(payment => ids.Contains(payment.Id)).Select(payment => payment.Id).ToListAsync(ct);
            var visibleSet = visibleIds.ToHashSet();
            var readable = payments.Where(payment => visibleSet.Contains(payment.Id)
                    && (payment.Invoice?.Payments.All(related => visibleSet.Contains(related.Id)) ?? true))
                .Select(payment => payment.Id).ToHashSet();
            check.Invoices = check.Invoices.Where(invoice => readable.Contains(invoice.Id)).ToList();
        }

        if (check.Invoices.Count < check.InvoiceCount)
        {
            // Keep the contract-level requirement for financial terms without exposing unreadable balances.
            var visibleUnpaid = check.Invoices.Where(invoice => invoice.Outstanding > 0m).ToList();
            check.UnpaidInvoiceCount = visibleUnpaid.Count;
            check.UnpaidInvoiceAmount = visibleUnpaid.Sum(invoice => invoice.Outstanding);
        }

        var standalonePaymentCount = check.StandalonePayments.Count;
        if (standalonePaymentCount == 0) return;
        var paymentVisibility = await db.ResolveDataVisibilityAsync(user, RolePermissionCatalog.Payments, ct);
        if (paymentVisibility is null)
        {
            check.StandalonePayments = [];
        }
        else if (!paymentVisibility.SeesAll)
        {
            var ids = check.StandalonePayments.Select(payment => payment.Id).ToArray();
            var visibleIds = await db.Payments.AsNoTracking().ApplyPaymentVisibility(paymentVisibility)
                .Where(payment => ids.Contains(payment.Id)).Select(payment => payment.Id).ToListAsync(ct);
            var visibleSet = visibleIds.ToHashSet();
            check.StandalonePayments = check.StandalonePayments.Where(payment => visibleSet.Contains(payment.Id)).ToList();
        }
        check.HasRestrictedStandalonePayments = check.StandalonePayments.Count < standalonePaymentCount;
        if (includeReferencedInvoices && invoiceVisibility is not null && paymentVisibility is not null)
            await AddTerminationPaymentInvoiceLinksAsync(check, invoiceVisibility, paymentVisibility, ct);
    }

    private async Task CheckPriorTerminationCompensationAsync(Contract contract, ContractTerminationCheckDto check, CancellationToken ct)
    {
        // Expose only the need for reconciliation, and only to readers who can see the entire invoice set.
        if (check.Invoices.Count == 0 || check.Invoices.Count != check.InvoiceCount) return;
        var invoices = GetContractInvoicePayments(contract, includeDirectLegacyInvoices: true);
        var paymentIds = invoices.Select(invoice => invoice.Id).ToArray();
        var invoiceIds = invoices.Where(invoice => invoice.InvoiceId.HasValue)
            .Select(invoice => invoice.InvoiceId!.Value).Distinct().ToArray();
        check.RequiresSettlementReconciliation = await db.ClientBalanceTransactions.AsNoTracking().AnyAsync(
            entry => entry.Type == ClientBalanceTransactionType.AdvanceFromCancelledInvoice
                && (entry.PaymentId.HasValue && paymentIds.Contains(entry.PaymentId.Value)
                    || entry.InvoiceId.HasValue && invoiceIds.Contains(entry.InvoiceId.Value)), ct)
            || await db.MoneyOperations.AsNoTracking().AnyAsync(operation => operation.LinkedInvoiceId.HasValue
                && invoiceIds.Contains(operation.LinkedInvoiceId.Value)
                && operation.Direction == MoneyOperationDirection.Expense
                && operation.MatchComment == ClientBalanceService.CancelledInvoiceRefundComment, ct);
    }

    private static bool CanCalculateSettlement(ContractTerminationCheckDto check)
        => check.Invoices.Count > 0 && check.Invoices.Count == check.InvoiceCount && !check.HasStandalonePayments && !check.HasStandaloneOutstanding
            && !check.RequiresSettlementReconciliation
            && check.Invoices.All(invoice => invoice.Direction == nameof(PaymentType.Income) && invoice.OwnershipConfirmed);

    private static string BuildFinancialReviewVersion(Contract contract, ContractTerminationCheckDto check)
        // Hash the same projected rows and flags the employee could review in the dialog.
        => Convert.ToHexString(SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(new
        {
            contract.Id,
            contract.Status,
            contract.UpdatedAt,
            check.InvoiceCount,
            check.HasUnpaidInvoices,
            check.Invoices,
            check.HasStandalonePayments,
            check.HasStandaloneOutstanding,
            check.HasRestrictedStandalonePayments,
            check.StandalonePayments,
            check.RequiresSettlementReconciliation,
        })));

    private static string BuildSettlementVersion(Contract contract, ContractTerminationCheckDto check)
        => Convert.ToHexString(SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(new
        {
            contract.Id,
            contract.Status,
            contract.UpdatedAt,
            check.Invoices,
        })));

    internal static ContractTerminationCheckDto Build(Contract contract)
    {
        var now = DateTime.UtcNow;
        var invoicePayments = GetContractInvoicePayments(contract, includeDirectLegacyInvoices: true);
        var invoices = invoicePayments
            .OrderBy(payment => payment.Date).ThenBy(payment => payment.Id)
            .Select(payment =>
            {
                var (paid, outstanding, confirmed) = GetTerminationInvoiceAmounts(payment, contract.Id, now);
                var (cancellable, closable) = confirmed && outstanding > 0m ? GetCancellableInstallmentAmounts(payment) : (0m, 0m);
                var direct = confirmed && payment.Invoice?.Payments.All(item => item.Id == payment.Id || InvoiceManagedPaymentRules.IsDirectInvoiceRemainder(item)) == true
                    && InvoiceManagedPaymentRules.CanCloseDirectInvoiceRemainder(payment) ? outstanding : 0m;
                IReadOnlyList<ContractTerminationInstallmentDto> installments = confirmed ? GetTerminationInstallments(payment) : [];
                var cancelled = confirmed && payment.Status != PaymentStatus.Cancelled
                    && payment.InvoiceWorkflowStatus != InvoiceWorkflowStatus.Cancelled
                    ? installments.Sum(item => item.CancelledAmount) + (payment.Invoice?.Payments
                        .Where(InvoiceManagedPaymentRules.IsDirectInvoiceRemainder).Sum(item => item.Amount) ?? 0m)
                    : 0m;
                return new ContractTerminationInvoiceDto(payment.Id, payment.Invoice?.Number ?? payment.Account,
                    payment.Type.ToString(), payment.Amount, paid, outstanding, confirmed, cancellable,
                    installments,
                    (cancellable > 0m || closable > 0m || direct > 0m) && payment.Invoice is not null
                        ? InvoiceManagedPaymentRules.GetInstallmentCancellationVersion(payment, payment.Invoice.Payments
                            .Where(item => item.Id != payment.Id && (InvoiceManagedPaymentRules.IsGeneratedInstallmentPayment(item)
                                || InvoiceManagedPaymentRules.IsDirectInvoiceRemainder(item))))
                        : null, closable, direct, cancelled);
            })
            .ToList();
        var unpaidInvoices = invoices.Where(invoice => invoice.Outstanding > 0m).ToList();
        var invoiceIds = invoicePayments.Where(payment => payment.InvoiceId.HasValue)
            .Select(payment => payment.InvoiceId!.Value).ToHashSet();
        var standaloneSources = contract.Payments.Concat(contract.ContractPayments.Select(link => link.Payment))
            .Where(payment => payment is not null && payment.DocumentKind != DocumentKind.Invoice
                && (!payment.InvoiceId.HasValue || !invoiceIds.Contains(payment.InvoiceId.Value)))
            .DistinctBy(payment => payment.Id).ToList();
        var standalone = standaloneSources.Where(payment => payment.DocumentKind == DocumentKind.Payment)
            .OrderBy(InvoicePaymentStateService.EffectivePlannedDate).ThenBy(payment => payment.Id)
            .Select(payment =>
            {
                var paid = InvoicePaymentStateService.ResolvePaidAmount(payment);
                var lastPaidDate = payment.LastPaymentDate is { } latest && latest != default ? latest : payment.PaidDate;
                return new ContractTerminationPaymentDto(payment.Id, Normalize(payment.Description) ?? Normalize(payment.Account), payment.Type.ToString(),
                    DateOnly.FromDateTime(InvoicePaymentStateService.EffectivePlannedDate(payment)),
                    paid, InvoicePaymentStateService.ResolveOutstandingAmount(payment),
                    payment.InvoiceId.HasValue || !string.IsNullOrWhiteSpace(payment.Account)
                        || !string.IsNullOrWhiteSpace(payment.LegacyAccountNumber) || InvoiceManagedPaymentRules.IsInvoiceManagedPayment(payment))
                {
                    LastPaidDate = paid > 0m && lastPaidDate is { } date && date != default ? DateOnly.FromDateTime(date) : null,
                };
            })
            .Where(payment => payment.Paid > 0m || payment.Outstanding > 0m)
            .ToList();

        return new ContractTerminationCheckDto
        {
            ContractId = contract.Id,
            ContractStatus = contract.Status,
            HasUnpaidInvoices = unpaidInvoices.Count > 0,
            UnpaidInvoiceCount = unpaidInvoices.Count,
            UnpaidInvoiceAmount = unpaidInvoices.Sum(invoice => invoice.Outstanding),
            Invoices = invoices,
            InvoiceCount = invoices.Count,
            HasStandalonePayments = standaloneSources.Any(payment => InvoicePaymentStateService.ResolvePaidAmount(payment) > 0m),
            HasStandaloneOutstanding = standalone.Any(payment => payment.Outstanding > 0m),
            StandalonePayments = standalone,
        };
    }

    private static (decimal Unpaid, decimal Closable) GetCancellableInstallmentAmounts(Payment invoice)
    {
        if (invoice.DocumentKind != DocumentKind.Invoice || invoice.Invoice is null) return (0m, 0m);
        var payments = invoice.Invoice.Payments
            .Where(payment => payment.Id != invoice.Id && payment.Status != PaymentStatus.Cancelled)
            .ToList();
        if (payments.Any(payment => payment.DocumentKind != DocumentKind.Payment
                || !InvoiceManagedPaymentRules.IsGeneratedInstallmentPayment(payment))
            || !payments.Any(InvoiceManagedPaymentRules.HasReceivedMoney)) return (0m, 0m);
        var unpaid = payments.Where(payment => !InvoiceManagedPaymentRules.HasReceivedMoney(payment))
            .Sum(InvoicePaymentStateService.ResolveOutstandingAmount);
        var partial = payments.Where(payment => InvoiceManagedPaymentRules.HasReceivedMoney(payment)
            && InvoicePaymentStateService.ResolveOutstandingAmount(payment) > 0m).ToList();
        return (unpaid, partial.Count > 0 && partial.All(InvoiceManagedPaymentRules.CanClosePartiallyPaidInstallment)
            ? unpaid + partial.Sum(InvoicePaymentStateService.ResolveOutstandingAmount) : 0m);
    }

    private static IReadOnlyList<ContractTerminationInstallmentDto> GetTerminationInstallments(Payment invoice)
    {
        if (invoice.Invoice is null) return [];
        return invoice.Invoice.Payments
            .Where(payment => payment.Id != invoice.Id && InvoiceManagedPaymentRules.IsGeneratedInstallmentPayment(payment))
            .OrderBy(InvoicePaymentStateService.EffectivePlannedDate).ThenBy(payment => payment.Id)
            .Select(payment =>
            {
                var paid = InvoicePaymentStateService.ResolvePaidAmount(payment);
                var cancelled = InvoiceManagedPaymentRules.GetCancelledInstallmentAmount(payment);
                return new ContractTerminationInstallmentDto(payment.Id,
                    DateOnly.FromDateTime(InvoicePaymentStateService.EffectivePlannedDate(payment)), payment.Amount,
                    paid, InvoicePaymentStateService.ResolveOutstandingAmount(payment), cancelled,
                    InvoiceManagedPaymentRules.HasReceivedMoney(payment));
            }).ToList();
    }

    private static (decimal Paid, decimal Outstanding, bool OwnershipConfirmed) GetTerminationInvoiceAmounts(Payment invoice, int contractId, DateTime now)
    {
        var payments = invoice.Invoice?.Payments;
        var ambiguous = payments?.Any(payment => !InvoiceManagedPaymentRules.BelongsToContractInvoice(payment, invoice, contractId)) == true;
        var cancelled = invoice.Status == PaymentStatus.Cancelled || invoice.InvoiceWorkflowStatus == InvoiceWorkflowStatus.Cancelled;
        if (payments is null || payments.Count == 0 || ambiguous || cancelled)
            return (InvoicePaymentStateService.ResolvePaidAmount(invoice),
                cancelled ? 0m : InvoicePaymentStateService.ResolveOutstandingAmount(invoice), !ambiguous);

        var sources = InvoicePaymentStateService.SelectStatusSourcePayments(payments.ToList(), invoice.Id, invoice.Amount);
        // A cancelled installment may retain a recorded partial payment.
        var paid = sources.Sum(InvoicePaymentStateService.ResolvePaidAmount);
        var cancelledPaid = payments.Where(payment => payment.Id != invoice.Id && payment.Status == PaymentStatus.Cancelled)
            .Except(sources).Sum(InvoicePaymentStateService.ResolvePaidAmount);
        paid = sources.Any(payment => payment.Id == invoice.Id) ? Math.Max(paid, cancelledPaid) : paid + cancelledPaid;
        var outstanding = sources.Sum(InvoicePaymentStateService.ResolveOutstandingAmount);
        var status = InvoicePaymentStateService.DeriveInvoiceStatus(sources, invoice.Amount, invoice.Status, invoice.Date, now);
        var effectiveOutstanding = InvoicePaymentStateService.ResolveEffectiveOutstandingAmount(invoice.Amount, paid, status,
            outstanding, payments.Any(payment => payment.Status == PaymentStatus.Cancelled));
        return (paid, Math.Max(0m, effectiveOutstanding
            - payments.Where(InvoiceManagedPaymentRules.IsDirectInvoiceRemainder).Sum(payment => payment.Amount)), true);
    }

    internal static List<Payment> GetContractInvoicePayments(Contract contract, bool includeDirectLegacyInvoices = false)
    {
        var legacyInvoices = contract.ContractInvoices
            .Where(link => link.Invoice != null)
            .Select(link => link.Invoice!);
        var canonicalInvoices = contract.Payments
            .Where(payment => payment.DocumentKind == DocumentKind.Invoice
                && (payment.InvoiceId.HasValue || includeDirectLegacyInvoices));

        return legacyInvoices
            .Concat(canonicalInvoices)
            .GroupBy(payment => payment.Id)
            .Select(group => group.First())
            .ToList();
    }

    private static string? Normalize(string? value) => string.IsNullOrWhiteSpace(value) ? null : value.Trim();
}
