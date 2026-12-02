using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Invoices;
using PayPlanner.Api.Services.Payments;

namespace PayPlanner.Api.Controllers;

public partial class ContractsController
{
    private const string TerminationOffsetTargetChanged =
        "Проверьте договор и счёт для зачёта. Счёт должен относиться к действующему договору с тем же контрагентом и продавцом, а остатка должно хватать на всю переплату.";
    private const int OffsetTargetPageSize = 30;
    private const int MaximumOffsetSourcePayments = 2000;

    private sealed class OffsetHeader
    {
        public int ContractId { get; init; }
        public required string ContractNumber { get; init; }
        public int InvoiceId { get; init; }
        public int HeaderId { get; init; }
        public required string InvoiceNumber { get; init; }
        public int? SellerBranchId { get; init; }
        public decimal Amount { get; init; }
        public DateTime InvoiceDate { get; init; }
    }

    private sealed record OffsetPlan(OffsetHeader Header, IReadOnlyList<Payment> Sources, decimal Outstanding)
    {
        public ContractTerminationOffsetTargetDto ToDto() => new(Header.ContractId, Header.ContractNumber, Header.HeaderId,
            Header.InvoiceNumber, Outstanding);
    }

    private async Task<IQueryable<OffsetHeader>?> TerminationOffsetHeadersAsync(int sourceContractId,
        ReconciliationPreviewSource source, DateTime today, CancellationToken ct)
    {
        var contractsAccess = await ResolveContractsVisibilityAsync(ct);
        var accountsAccess = await _db.ResolveSectionAccessAsync(User, RolePermissionCatalog.Accounts, ct, requireApprovedUser: true);
        if (contractsAccess is null || accountsAccess?.Permission is not { CanView: true, CanEdit: true }) return null;

        var contracts = _db.Contracts.AsNoTracking().ApplyContractVisibility(contractsAccess)
            .Where(contract => contract.Id != sourceContractId && contract.Status == ContractStatus.Concluded
                && (!contract.ValidUntil.HasValue || contract.ValidUntil >= today)
                && (!contract.SellerCompanyId.HasValue || contract.SellerCompanyId == source.CompanyId)
                && contract.ClientContracts.Count + contract.LegalEntityContracts.Count == 1
                && (source.ClientId.HasValue
                    ? contract.ClientContracts.Any(link => link.ClientId == source.ClientId)
                    : contract.LegalEntityContracts.Any(link => link.LegalEntityId == source.LegalEntityId)));
        var allPayments = _db.Payments.AsNoTracking();
        var holders = InvoiceInstallmentSuspensions.Active(_db);
        var protectedPayments = PaymentCreditInvariantScope.CancellationProtectedPayments(_db);
        var headers = InvoicePaymentAccess.ScopeHeaders(_db, accountsAccess, source.CompanyId)
            .Where(header => header.Type == PaymentType.Income && header.ClientId == source.ClientId
                && header.LegalEntityId == source.LegalEntityId && header.InvoiceWorkflowStatus != InvoiceWorkflowStatus.Cancelled
                && !holders.Any(hold => hold.InvoiceId == header.InvoiceId)
                && !protectedPayments.Any(payment => payment.Id == header.Id)
                && !allPayments.Any(other => other.Id != header.Id && other.InvoiceId == header.InvoiceId
                    && other.DocumentKind == DocumentKind.Invoice));
        var linkedContracts = allPayments.Where(payment => payment.ContractId.HasValue)
            .Select(payment => new { PaymentId = payment.Id, ContractId = payment.ContractId!.Value })
            .Union(_db.ContractInvoices.Select(link => new { PaymentId = link.InvoiceId, link.ContractId }))
            .Union(_db.ContractPayments.Select(link => new { link.PaymentId, link.ContractId }));
        return from link in linkedContracts
               join header in headers on link.PaymentId equals header.Id
               join target in contracts on link.ContractId equals target.Id
               where (!target.SellerBranchId.HasValue || target.SellerBranchId == header.SellerBranchId)
                   && !allPayments.Any(related => related.InvoiceId == header.InvoiceId
                   && ((related.ContractId.HasValue && related.ContractId != target.Id)
                       || _db.ContractInvoices.Any(link => link.InvoiceId == related.Id && link.ContractId != target.Id)
                       || _db.ContractPayments.Any(link => link.PaymentId == related.Id && link.ContractId != target.Id)))
               select new OffsetHeader
               {
                   ContractId = target.Id,
                   ContractNumber = target.Number,
                   InvoiceId = header.InvoiceId!.Value,
                   HeaderId = header.Id,
                   InvoiceNumber = header.Invoice!.Number,
                   SellerBranchId = header.SellerBranchId,
                   Amount = header.Amount,
                   InvoiceDate = header.Invoice.Date,
               };
    }

    private async Task<(ContractTerminationOffsetTargetDto[] Targets, bool HasMore)> ReadTerminationOffsetTargetsAsync(
        int sourceContractId, RefundPlan plan, string? search, CancellationToken ct)
    {
        var headers = await TerminationOffsetHeadersAsync(sourceContractId, plan.Act.Financial, DateTime.UtcNow.Date, ct);
        if (headers is null) return ([], false);
        var term = Normalize(search);
        if (term is not null)
        {
            var needle = term[..Math.Min(term.Length, 120)];
            var lower = needle.ToLowerInvariant();
            var upper = needle.ToUpperInvariant();
            headers = headers.Where(header => header.ContractNumber.Contains(needle) || header.InvoiceNumber.Contains(needle)
                || header.ContractNumber.ToLower().Contains(lower) || header.InvoiceNumber.ToLower().Contains(lower)
                || header.ContractNumber.Contains(upper) || header.InvoiceNumber.Contains(upper));
        }
        var page = await headers.Where(header => header.Amount >= plan.Amount)
            .OrderByDescending(header => header.ContractId).ThenByDescending(header => header.HeaderId)
            .Take(OffsetTargetPageSize + 1).ToArrayAsync(ct);
        var invoiceIds = page.Select(header => header.InvoiceId).Distinct().ToArray();
        var payments = await _db.Payments.AsNoTracking()
            .Where(payment => payment.InvoiceId.HasValue && invoiceIds.Contains(payment.InvoiceId.Value))
            .OrderBy(payment => payment.Id).Take(MaximumOffsetSourcePayments + 1).ToArrayAsync(ct);
        if (payments.Length > MaximumOffsetSourcePayments) return ([], true);
        var grouped = payments.ToLookup(payment => payment.InvoiceId!.Value);
        return (page.Take(OffsetTargetPageSize)
            .Select(header => BuildTerminationOffsetPlan(header, grouped[header.InvoiceId].ToArray(), plan.Act.Financial, plan.Amount))
            .OfType<OffsetPlan>().Select(plan => plan.ToDto()).ToArray(), page.Length > OffsetTargetPageSize);
    }

    private async Task<OffsetPlan?> ReadTerminationOffsetPlanAsync(int sourceContractId, int targetContractId, int invoicePaymentId,
        ReconciliationPreviewSource source, decimal amount, bool tracking, CancellationToken ct)
    {
        var headers = await TerminationOffsetHeadersAsync(sourceContractId, source, DateTime.UtcNow.Date, ct);
        if (headers is null) return null;
        var header = await headers.SingleOrDefaultAsync(item => item.ContractId == targetContractId && item.HeaderId == invoicePaymentId, ct);
        if (header is null) return null;
        var payments = await (tracking ? _db.Payments.AsTracking() : _db.Payments.AsNoTracking())
            .Where(payment => payment.InvoiceId == header.InvoiceId).OrderBy(payment => payment.Id)
            .Take(MaximumOffsetSourcePayments + 1).ToArrayAsync(ct);
        return payments.Length > MaximumOffsetSourcePayments ? null : BuildTerminationOffsetPlan(header, payments, source, amount);
    }

    private static OffsetPlan? BuildTerminationOffsetPlan(OffsetHeader header, IReadOnlyCollection<Payment> payments,
        ReconciliationPreviewSource source, decimal amount)
    {
        var document = payments.SingleOrDefault(payment => payment.Id == header.HeaderId);
        if (document is null || header.InvoiceDate.Date > DateTime.UtcNow.Date || document.IsPaid) return null;
        var sources = InvoicePaymentStateService.SelectStatusSourcePayments(payments, header.HeaderId, header.Amount);
        if (sources.Count == 0 || sources.Any(payment => payment.ClientId != source.ClientId || payment.LegalEntityId != source.LegalEntityId
                || payment.SellerCompanyId != source.CompanyId || payment.SellerBranchId != header.SellerBranchId))
            return null;
        var outstanding = Math.Min(header.Amount - sources.Sum(InvoicePaymentStateService.ResolvePaidAmount),
            sources.Sum(InvoicePaymentStateService.ResolveOutstandingAmount));
        return outstanding >= amount ? new OffsetPlan(header, sources, outstanding) : null;
    }

    private static string TerminationOffsetFingerprint(OffsetHeader target)
        => HashTerminationWork(new
        {
            target.ContractId,
            target.ContractNumber,
            target.HeaderId,
            target.InvoiceId,
            target.InvoiceNumber,
            target.SellerBranchId,
        });
}
