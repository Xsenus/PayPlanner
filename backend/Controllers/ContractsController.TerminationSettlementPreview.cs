using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Invoices;

namespace PayPlanner.Api.Controllers;

public partial class ContractsController
{
    private async Task<ActionResult<ContractTerminationSettlementPreviewDto>> PreviewTerminationSettlementAsync(
        int contractId, int paymentId, string version, CancellationToken ct)
    {
        if (!ModelState.IsValid) return ValidationProblem(ModelState);
        if (await CheckTerminationWriteAccessAsync(contractId, ct) is { } denied) return denied;
        var expected = ReadTerminationFingerprint(version);
        if (expected is null) return Conflict(new { message = "Повторно проверьте счета договора." });
        return await FinancialSourceLease.RunAsync<ContractTerminationSettlementPreviewDto>(_db, async lease =>
        {
            await lease.AcquireContractTerminationAsync(contractId, ct);
            var contract = await LoadEditableContractDetailAsync(contractId, ct);
            if (contract is null) return NotFound();
            if (await RequireSectionPermissionAsync(RolePermissionCatalog.Contracts, permission => permission.CanEdit, ct) is { } forbidden)
                return forbidden;
            if (IsTerminationClosed(contract)) return Conflict(new { message = "Договор уже закрыт." });
            var financeAccess = await RequireSectionPermissionAsync(RolePermissionCatalog.Accounts, permission => permission.CanView, ct) is null
                ? await _db.ResolveDataVisibilityAsync(User, RolePermissionCatalog.Accounts, ct) : null;
            var reversals = await ReadTerminationReversalsAsync(contract, ct);
            var reviews = await BuildTerminationInvoiceReviewAsync(contract, financeAccess, reversals, ct);
            if (reviews is null) return Forbid();
            var review = reviews.SingleOrDefault(item => item.PaymentId == paymentId);
            var invoice = GetContractInvoicePayments(contract).SingleOrDefault(item => item.Id == paymentId);
            if (review is null || invoice is null) return NotFound();

            var source = BuildTerminationSnapshot(contract, GetTerminationDebts(contract, reversals), reversals);
            if (!string.Equals(source.Fingerprint, expected, StringComparison.Ordinal))
                return Conflict(new { message = "Счета или взносы изменились. Заново проверьте график перед расчётом сторно." });

            var (acts, actsNeedReview) = await ReadSettlementActsAsync(contract, invoice, review, ct);
            var (calculation, issue) = CalculateTerminationReversal(invoice, review);
            var (canPost, canApprove) = await ReadTerminationReversalAccessAsync(ct);
            string? postingVersion = null;
            string? postingIssue = null;
            if (canPost && calculation is not null)
            {
                var draft = await ActiveTerminationDrafts(contractId).AsNoTracking().SingleOrDefaultAsync(ct);
                postingIssue = await CheckReversalPostingAsync(draft, invoice, review, calculation, acts, actsNeedReview, ct);
                if (postingIssue is null && draft is not null)
                {
                    var evidence = await ReadTerminationEvidenceAsync(contractId, draft.ConfirmationDocumentId, ct);
                    if (evidence is null || draft.ConfirmationDocumentVersion != evidence.Version || draft.ConfirmationCaseId != evidence.CaseId)
                        postingIssue = InvalidTerminationConfirmation;
                    else
                        postingVersion = TerminationReversalProtector().Protect(ReversalFingerprint(draft, invoice, source.Fingerprint));
                }
            }
            await lease.CommitAsync(ct);
            return Ok(new ContractTerminationSettlementPreviewDto(paymentId, review.Number, acts, actsNeedReview, calculation, issue,
                canPost, canApprove, postingVersion, postingIssue));
        }, ct);
    }

    private async Task<(IReadOnlyList<ContractTerminationClosingActDto>? Acts, bool NeedsReview)> ReadSettlementActsAsync(
        Contract contract, Payment invoice, ContractTerminationInvoiceDto review, CancellationToken ct)
    {
        const int rowLimit = 200;
        var actAccess = await RequireSectionPermissionAsync(RolePermissionCatalog.Acts, permission => permission.CanView, ct) is null
            ? await _db.ResolveDataVisibilityAsync(User, RolePermissionCatalog.Acts, ct) : null;
        if (actAccess is null) return (null, true);

        var paymentIds = review.NeedsVerification ? [invoice.Id]
            : (invoice.Invoice?.Payments ?? []).Select(item => item.Id).Append(invoice.Id).Distinct().ToArray();
        var directActs = contract.ContractActs.Select(link => link.ActId).Distinct().ToArray();
        var invoiceNumber = review.Number;
        var uppercaseNumber = invoiceNumber?.ToUpperInvariant();
        // A correction made from an issued act normally inherits its invoice. Include
        // historical unlinked corrections through their explicit original-act link.
        var candidates = _db.Acts.AsNoTracking().Where(act =>
            (act.InvoiceId.HasValue && paymentIds.Contains(act.InvoiceId.Value))
            || (!act.InvoiceId.HasValue && (directActs.Contains(act.Id)
                || (invoiceNumber != null && act.InvoiceNumber != null
                    && (act.InvoiceNumber.Trim() == invoiceNumber || act.InvoiceNumber.Trim().ToUpper() == uppercaseNumber)
                    && (!act.ClientId.HasValue || act.ClientId == invoice.ClientId)
                    && (!act.LegalEntityId.HasValue || act.LegalEntityId == invoice.LegalEntityId))
                || (act.OriginalAct != null && act.OriginalAct.InvoiceId.HasValue && paymentIds.Contains(act.OriginalAct.InvoiceId.Value)))));
        var visible = candidates.ApplyActVisibility(actAccess).Where(act =>
            (!act.ClientId.HasValue || act.ClientId == invoice.ClientId)
            && (!act.LegalEntityId.HasValue || act.LegalEntityId == invoice.LegalEntityId)
            && (!act.SellerCompanyId.HasValue || act.SellerCompanyId == invoice.SellerCompanyId)
            && (!act.SellerBranchId.HasValue || act.SellerBranchId == invoice.SellerBranchId));
        var rows = await visible.OrderBy(act => act.Date).ThenBy(act => act.Id).Take(rowLimit).Select(act => new
        {
            act.Id,
            act.Number,
            act.Date,
            act.Amount,
            act.WorkflowStatus,
            act.Status,
            act.SignedAt,
            act.SentForSigningAt,
            act.CancelledAt,
            act.OriginalActId,
            LinkedToInvoice = act.InvoiceId.HasValue || (act.OriginalAct != null && act.OriginalAct.InvoiceId.HasValue
                && paymentIds.Contains(act.OriginalAct.InvoiceId.Value)),
        }).ToArrayAsync(ct);
        var rowIds = rows.Select(item => item.Id).ToArray();
        var incomplete = await candidates.AnyAsync(act => !rowIds.Contains(act.Id), ct);
        var acts = rows.Select(item =>
        {
            var workflow = ActWorkflowStatus.Normalize(item.WorkflowStatus) ?? ActWorkflowStatus.FromActStatus(item.Status);
            var signed = item.SignedAt.HasValue || item.Status == ActStatus.Signed || workflow == ActWorkflowStatus.Signed;
            if (item.CancelledAt.HasValue || item.Status == ActStatus.Terminated) workflow = ActWorkflowStatus.Cancelled;
            else if (workflow != ActWorkflowStatus.Cancelled && signed) workflow = ActWorkflowStatus.Signed;
            else if (workflow == ActWorkflowStatus.Draft && (item.SentForSigningAt.HasValue || item.Status == ActStatus.Transferred))
                workflow = ActWorkflowStatus.OnSigning;
            var requiresReview = workflow != ActWorkflowStatus.Cancelled
                && (!item.LinkedToInvoice || workflow == ActWorkflowStatus.Signed || workflow == ActWorkflowStatus.OnSigning
                    || item.SentForSigningAt.HasValue);
            return new ContractTerminationClosingActDto(item.Id, item.Number, item.Date.Date, item.Amount,
                workflow, item.OriginalActId.HasValue, item.LinkedToInvoice, requiresReview);
        }).ToArray();
        return (acts, review.NeedsVerification || incomplete || acts.Any(item => item.RequiresDocumentReview));
    }

    private static (ContractTerminationReversalPreviewDto? Calculation, string? Issue) CalculateTerminationReversal(
        Payment invoice, ContractTerminationInvoiceDto review)
    {
        if (review.NeedsVerification || review.PaidAmount is not decimal paid || review.OutstandingAmount is not decimal outstanding)
            return (null, "Проверьте связи счёта и платежей в разделе «Счета».");
        if (review.AccrualReversal is not null)
            return (null, "Сторно по этому счёту уже проведено.");
        if (review.Status == nameof(PaymentStatus.Cancelled) || outstanding <= 0m)
            return (null, "По счёту нет неоплаченного остатка.");

        var sources = invoice.Invoice?.Payments.Where(item => item.Id != invoice.Id).ToArray() ?? [];
        if (review.Installments.Count == 0)
        {
            if (invoice.Invoice is null || invoice.PaidAmount < 0m || invoice.PaidAmount > paid
                || (invoice.IsPaid && paid < review.Amount) || paid + outstanding != review.Amount
                || sources.Any(item => item.DocumentKind != DocumentKind.Payment || item.Status == PaymentStatus.Cancelled
                    || item.Amount <= 0m || item.PaidAmount < 0m || item.PaidAmount > item.Amount
                    || (item.IsPaid && InvoicePaymentStateService.ResolvePaidAmount(item) != item.Amount)
                    || (item.Status == PaymentStatus.Completed && item.PaidAmount > 0m && item.PaidAmount < item.Amount)))
                return (null, "Связи и суммы счёта требуют отдельной сверки перед расчётом сторно.");

            return (new ContractTerminationReversalPreviewDto(review.Amount, review.Amount, -outstanding, paid, paid, 0m, []), null);
        }

        var hasMixedPayments = sources.Any(item => !InvoiceManagedPaymentRules.IsGeneratedInstallmentPayment(item)
                && (item.Status != PaymentStatus.Cancelled || item.PaidAmount > 0m))
            || sources.Any(item => item.Status == PaymentStatus.Cancelled && (item.PaidAmount > 0m || item.IsPaid));
        var active = review.Installments.Where(item => item.Status != nameof(PaymentStatus.Cancelled)).ToArray();
        if (hasMixedPayments || review.Installments.Sum(item => item.Amount) != review.Amount
            || active.Sum(item => item.PaidAmount) != paid || active.Sum(item => item.OutstandingAmount) != outstanding
            || active.Any(item => item.Amount <= 0m || item.PaidAmount + item.OutstandingAmount != item.Amount))
            return (null, "Суммы счёта и графика требуют отдельной сверки перед расчётом сторно.");

        var items = active.Where(item => item.OutstandingAmount > 0m)
            .Select(item => new ContractTerminationReversalLineDto(item.PaymentId, item.DueDate, item.Amount, item.PaidAmount,
                -item.OutstandingAmount)).ToArray();
        var accrued = paid + outstanding;
        var adjustment = items.Sum(item => item.Adjustment);
        return (new ContractTerminationReversalPreviewDto(review.Amount, accrued, adjustment, accrued + adjustment, paid,
            accrued + adjustment - paid, items), null);
    }
}
