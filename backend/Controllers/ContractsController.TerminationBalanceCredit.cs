using System.Text.Json;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Banking;
using PayPlanner.Api.Services.Clients;
using PayPlanner.Api.Services.Invoices;

namespace PayPlanner.Api.Controllers;

public partial class ContractsController
{
    private const string TerminationConsentRequired =
        "Приложите доступное письменное согласие клиента на зачисление этой суммы на баланс.";
    private const string TerminationBalanceCreditChanged =
        "Переплата, акт сверки или согласие изменились. Проверьте зачисление заново.";
    private const string TerminationBalanceCreditSelected =
        "Выбрано зачисление на баланс. Переплата поступит на баланс при закрытии договора.";
    private const string TerminationBalanceCreditPosted = "Переплата зачислена на баланс клиента.";
    private const string TerminationOffsetConsentRequired =
        "Приложите доступное письменное согласие клиента на зачёт этой суммы по выбранному договору.";
    private const string TerminationOffsetSelected = "Выбран зачёт по другому договору. CRM проведёт его при закрытии договора.";
    private const string TerminationOffsetPosted = "Переплата зачтена по другому договору клиента.";

    [HttpGet("{id:int}/termination-balance-credit")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<ActionResult<ContractTerminationBalanceCreditDto>> GetTerminationBalanceCredit(int id, CancellationToken ct,
        [FromQuery] string? targetSearch = null, [FromQuery] bool offsetTargets = false)
    {
        if (await CheckTerminationWriteAccessAsync(id, ct) is { } denied) return denied;
        return await FinancialSourceLease.RunAsync<ContractTerminationBalanceCreditDto>(_db, async lease =>
        {
            await lease.AcquireContractTerminationAsync(id, ct);
            var contract = await LoadEditableContractDetailAsync(id, ct);
            if (contract is null) return NotFound();
            var money = await ResolveTerminationReconciliationAccessAsync(ct);
            if (money is null) return Forbid();
            var credit = await ScopedTerminationBalanceCredits(id).AsNoTracking().SingleOrDefaultAsync(ct);
            if (credit is not null && !money.AllowedCompanyIds.Contains(credit.CompanyId)) return Forbid();
            var consent = credit is null ? null : await ReadTerminationEvidenceAsync(id, credit.ConsentDocumentId, ct);
            if (credit is not null && consent is null) return Forbid();
            var receipt = credit is null ? null : MapTerminationBalanceCredit(credit, consent, Guid.Empty) with
            {
                TargetContractId = null,
                TargetInvoicePaymentId = null,
            };
            if (IsTerminationClosed(contract))
            {
                if (credit?.BalanceTransactionId is null) return NotFound();
                await lease.CommitAsync(ct);
                return Ok(new ContractTerminationBalanceCreditDto(null, receipt,
                    credit.TargetContractId.HasValue ? TerminationOffsetPosted : TerminationBalanceCreditPosted));
            }
            var refund = await ScopedTerminationRefunds(id).AsNoTracking().Include(item => item.RefundTask).SingleOrDefaultAsync(ct);
            if (refund is not null && credit is null)
                return Conflict(new { message = "По переплате уже оформлена задача денежного возврата." });
            if (!await CanPrepareTerminationRefundAsync(ct)) return Forbid();
            var draft = await ActiveTerminationDrafts(id).AsNoTracking().SingleOrDefaultAsync(ct);
            if (draft is null) return NotFound();
            var resolved = await ResolveRefundPlanAsync(contract, draft, ct);
            if (resolved.Result is { } invalid) return invalid;
            var plan = resolved.Value!;
            var amount = plan.Amount - (refund?.AmountMinor ?? 0) / 100m;
            if (refund is not null && await CheckTerminationSplitRemainderAsync(contract, draft, plan, refund, credit!, ct) is { } splitError)
                return splitError;
            var accountants = await TerminationRefundPolicy.Accountants(_db, plan.Act.Financial.CompanyId)
                .OrderBy(item => item.FullName).ThenBy(item => item.Id)
                .Select(item => new ContractTerminationRefundOptionDto(item.Id, item.FullName)).ToArrayAsync(ct);
            var targets = offsetTargets || targetSearch is not null
                ? await ReadTerminationOffsetTargetsAsync(id, plan with { Amount = amount }, targetSearch, ct)
                : (Targets: Array.Empty<ContractTerminationOffsetTargetDto>(), HasMore: false);
            var offer = new ContractTerminationBalanceCreditOfferDto(amount, plan.Act.VersionId,
                plan.Act.SignatureExceptionId, accountants, TerminationWorkProtector().Protect(TerminationRefundToken(draft, plan)),
                targets.Targets, targets.HasMore);
            await lease.CommitAsync(ct);
            if (receipt is not null)
            {
                var targetVisible = targets.Targets.Any(item => item.ContractId == credit!.TargetContractId
                    && item.InvoicePaymentId == credit.TargetInvoicePaymentId);
                receipt = targetVisible ? MapTerminationBalanceCredit(credit!, consent, draft.Version)
                    : receipt with { DraftVersion = draft.Version };
            }
            return Ok(new ContractTerminationBalanceCreditDto(offer, receipt,
                refund is not null ? "Здесь можно изменить только распоряжение остатком. Сумма денежного возврата уже зафиксирована."
                : receipt is null ? TerminationConsentRequired : receipt.Consent is null ? TerminationBalanceCreditChanged
                : credit!.TargetContractId.HasValue ? TerminationOffsetSelected : TerminationBalanceCreditSelected));
        }, ct);
    }

    [HttpPost("{id:int}/termination-balance-credit")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<ActionResult<ContractTerminationBalanceCreditReceiptDto>> PrepareTerminationBalanceCredit(int id,
        [FromBody] RequestTerminationBalanceCredit request, CancellationToken ct)
    {
        if (!ModelState.IsValid) return ValidationProblem(ModelState);
        if (User.GetUserId() is not int actor || actor <= 0) return Unauthorized();
        if (await CheckTerminationWriteAccessAsync(id, ct) is { } denied) return denied;
        if (!await CanPrepareTerminationRefundAsync(ct)) return Forbid();
        if (request.TargetContractId.HasValue != request.TargetInvoicePaymentId.HasValue || request.TargetContractId == id)
            return BadRequest(new { message = TerminationOffsetTargetChanged });
        var consentRequired = request.TargetContractId.HasValue ? TerminationOffsetConsentRequired : TerminationConsentRequired;
        if (!request.ConfirmedConsent) return BadRequest(new { message = consentRequired });
        var expected = ReadTerminationWorkToken(request.Version);
        var consent = await ReadAvailableTerminationEvidenceAsync(id, request.ConsentDocumentId, ct);
        if (consent is null || consent.Version != request.ConsentDocumentVersion)
            return Conflict(new { message = consentRequired });
        var proof = await ReadAvailableTerminationClosingProofAsync(id, request.DraftId, request.ReconciliationVersionId,
            request.SignatureExceptionId, ct);
        if (proof is null) return Conflict(new { message = SignedTerminationActUnavailable });

        return await FinancialSourceLease.RunAsync<ContractTerminationBalanceCreditReceiptDto>(_db, async lease =>
        {
            await lease.AcquireContractTerminationAsync(id, request.TargetContractId, ct);
            await lease.AcquireTerminationEvidenceAsync([proof.CaseId, consent.CaseId], [proof.Id, consent.Id], ct);
            var contract = await LoadEditableContractDetailAsync(id, ct);
            if (contract is null) return NotFound();
            if (!await CanPrepareTerminationRefundAsync(ct)) return Forbid();
            if (await ReadTerminationEvidenceAsync(id, consent.Id, ct) != consent)
                return Conflict(new { message = consentRequired });
            var draft = await ActiveTerminationDrafts(id).SingleOrDefaultAsync(ct);
            if (draft is null || draft.Id != request.DraftId || IsTerminationClosed(contract))
                return Conflict(new { message = TerminationDraftChanged });
            var refund = await ScopedTerminationRefunds(id).AsNoTracking().Include(item => item.RefundTask).SingleOrDefaultAsync(ct);
            var money = await ResolveTerminationReconciliationAccessAsync(ct);
            if (money is null) return Forbid();
            var credit = await ScopedTerminationBalanceCredits(id).SingleOrDefaultAsync(ct);
            if (credit is not null && !money.AllowedCompanyIds.Contains(credit.CompanyId)) return Forbid();
            if (refund is not null && credit is null)
                return Conflict(new { message = "По переплате уже оформлена задача денежного возврата." });
            if (credit?.ProcessId == draft.Id && credit.ReconciliationVersionId == request.ReconciliationVersionId
                && credit.SignatureExceptionId == request.SignatureExceptionId && credit.ClosingDocumentId == proof.Id
                && credit.ClosingDocumentVersion == proof.Version && credit.ConsentDocumentId == consent.Id
                && credit.ConsentDocumentVersion == consent.Version && credit.AssigneeId == request.AssigneeId
                && credit.TargetContractId == request.TargetContractId && credit.TargetInvoicePaymentId == request.TargetInvoicePaymentId)
            {
                await lease.CommitAsync(ct);
                return Ok(MapTerminationBalanceCredit(credit, consent, draft.Version));
            }
            if (!MatchesTerminationDraft(draft, request.DraftId, request.DraftVersion)
                || credit is not null && (credit.ProcessId != draft.Id || credit.BalanceTransactionId.HasValue))
                return Conflict(new { message = TerminationDraftChanged });
            if (await RequireTerminationServiceActAsync(contract, draft, lease, ct) is { } serviceActError)
                return serviceActError;
            var resolved = await ResolveRefundPlanAsync(contract, draft, ct);
            if (resolved.Result is { } invalid) return invalid;
            var plan = resolved.Value!;
            if (expected != TerminationRefundToken(draft, plan) || plan.Proof != proof
                || plan.Act.VersionId != request.ReconciliationVersionId || plan.Act.SignatureExceptionId != request.SignatureExceptionId)
                return Conflict(new { message = TerminationBalanceCreditChanged });
            var financial = plan.Act.Financial;
            if (refund is not null && await CheckTerminationSplitRemainderAsync(contract, draft, plan, refund, credit!, ct) is { } splitError)
                return splitError;
            var amount = plan.Amount - (refund?.AmountMinor ?? 0) / 100m;
            if (!await TerminationRefundPolicy.Accountants(_db, financial.CompanyId).AnyAsync(item => item.Id == request.AssigneeId, ct))
                return Conflict(new { message = "Выберите бухгалтера с доступом к платежам, счетам и делу." });
            var destination = await ValidateTerminationCreditDestinationAsync(contract, draft, financial, consent, amount,
                request.TargetContractId, request.TargetInvoicePaymentId, ct);
            if (destination.Error is { } targetError) return targetError;

            credit = SetTerminationBalanceCredit(credit, draft, plan, consent, request.AssigneeId, amount, destination.Target);
            var now = TerminationObjectionTimestamp();
            if (!await AdvanceTerminationOverpaymentDraftAsync(draft, plan.Act, actor, now, ct))
                return Conflict(new { message = TerminationBalanceCreditChanged });
            RecordTerminationBalanceCredit(id, credit, "TERM_BALANCE_CREDIT_SELECTED",
                destination.Target is null ? TerminationBalanceCreditSelected : TerminationOffsetSelected, now);
            await _db.SaveChangesAsync(ct);
            await lease.CommitAsync(ct);
            return Ok(MapTerminationBalanceCredit(credit, consent, draft.Version));
        }, ct);
    }

    private async Task<ActionResult?> CheckTerminationSplitRemainderAsync(Contract contract, ContractTerminationProcess draft,
        RefundPlan plan, ContractTerminationRefund refund, ContractTerminationBalanceCredit credit, CancellationToken ct)
    {
        if (credit.ProcessId != draft.Id || credit.BalanceTransactionId.HasValue
            || (credit.AmountMinor / 100m + refund.AmountMinor / 100m) != plan.Amount)
            return Conflict(new { message = SplitAmountInvalid });
        return await CheckTerminationRefundProofAsync(contract, draft, plan.Act, plan.Proof, refund, ct);
    }

    private async Task<(OffsetPlan? Target, ActionResult? Error)> ValidateTerminationCreditDestinationAsync(Contract contract,
        ContractTerminationProcess draft, ReconciliationPreviewSource financial, TerminationEvidence consent, decimal amount,
        int? targetContractId, int? targetInvoicePaymentId, CancellationToken ct)
    {
        if (await ReadWorkDisputeCaseAsync(contract, draft, consent.CaseId, financial.ClientId, financial.LegalEntityId, ct) is null)
            return (null, Conflict(new { message = targetContractId.HasValue ? TerminationOffsetConsentRequired : TerminationConsentRequired }));
        if (targetContractId is not int other || targetInvoicePaymentId is not int invoice) return (null, null);
        var target = await ReadTerminationOffsetPlanAsync(contract.Id, other, invoice, financial, amount, tracking: false, ct);
        return target is null ? (null, Conflict(new { message = TerminationOffsetTargetChanged })) : (target, null);
    }

    private ContractTerminationBalanceCredit SetTerminationBalanceCredit(ContractTerminationBalanceCredit? credit,
        ContractTerminationProcess draft, RefundPlan plan, TerminationEvidence consent, int assigneeId, decimal amount, OffsetPlan? target)
    {
        if (credit is null)
        {
            credit = new ContractTerminationBalanceCredit { ProcessId = draft.Id };
            _db.ContractTerminationBalanceCredits.Add(credit);
        }
        credit.ReconciliationVersionId = plan.Act.VersionId;
        credit.SignatureExceptionId = plan.Act.SignatureExceptionId;
        credit.ClosingDocumentId = plan.Proof.Id;
        credit.ClosingDocumentVersion = plan.Proof.Version;
        credit.ConsentDocumentId = consent.Id;
        credit.ConsentDocumentVersion = consent.Version;
        credit.CompanyId = plan.Act.Financial.CompanyId;
        credit.AssigneeId = assigneeId;
        credit.AmountMinor = decimal.ToInt64(amount * 100m);
        credit.TargetContractId = target?.Header.ContractId;
        credit.TargetInvoicePaymentId = target?.Header.HeaderId;
        credit.TargetFingerprint = target is null ? null : TerminationOffsetFingerprint(target.Header);
        return credit;
    }

    private IQueryable<ContractTerminationBalanceCredit> ScopedTerminationBalanceCredits(int contractId)
        => _db.ContractTerminationBalanceCredits.Where(credit => _db.ContractTerminationProcesses
            .Any(process => process.ContractId == contractId && process.Id == credit.ProcessId));

    private async Task<bool> AdvanceTerminationOverpaymentDraftAsync(ContractTerminationProcess draft, CurrentTerminationAct act,
        int actor, DateTime now, CancellationToken ct)
    {
        var next = Guid.NewGuid();
        // The verified financial snapshot and correspondence stay valid when only the disposition changes.
        if (act.SignatureExceptionId is Guid approval
            && await _db.ContractTerminationReconciliationSignatureExceptions
                .Where(item => item.Id == approval && item.VersionId == act.VersionId && item.DraftVersion == draft.Version)
                .ExecuteUpdateAsync(set => set.SetProperty(item => item.DraftVersion, next), ct) != 1)
            return false;
        draft.Version = next;
        draft.UpdatedAtUtc = now;
        draft.UpdatedByUserId = actor;
        return true;
    }

    private static ContractTerminationBalanceCreditReceiptDto MapTerminationBalanceCredit(ContractTerminationBalanceCredit credit,
        TerminationEvidence? consent, Guid draftVersion)
        => new(credit.AmountMinor / 100m, credit.AssigneeId, consent?.Version == credit.ConsentDocumentVersion ? consent.ToDto() : null,
            credit.BalanceTransactionId, credit.FollowUpTaskId, draftVersion, credit.TargetContractId, credit.TargetInvoicePaymentId);

    private void RecordTerminationBalanceCredit(int contractId, ContractTerminationBalanceCredit credit, string action, string message, DateTime now)
        => _db.ObjectAuditEvents.Add(new ObjectAuditEvent
        {
            ObjectType = "contract",
            ObjectId = contractId,
            Action = action,
            Description = message,
            ActorUserId = User.GetUserId(),
            ActorUserName = User.GetDisplayName(),
            CreatedAt = now,
            MetadataJson = JsonSerializer.Serialize(new
            {
                credit.ProcessId,
                credit.ReconciliationVersionId,
                credit.SignatureExceptionId,
                credit.ClosingDocumentId,
                credit.ClosingDocumentVersion,
                credit.ConsentDocumentId,
                credit.ConsentDocumentVersion,
                credit.CompanyId,
                credit.AssigneeId,
                credit.AmountMinor,
                credit.TargetContractId,
                credit.TargetInvoicePaymentId,
                credit.BalanceTransactionId,
                credit.FollowUpTaskId,
            }),
        });
}
