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

    [HttpGet("{id:int}/termination-balance-credit")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<ActionResult<ContractTerminationBalanceCreditDto>> GetTerminationBalanceCredit(int id, CancellationToken ct)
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
            var receipt = credit is null ? null : MapTerminationBalanceCredit(credit, consent, Guid.Empty);
            if (IsTerminationClosed(contract))
            {
                if (credit?.BalanceTransactionId is null) return NotFound();
                await lease.CommitAsync(ct);
                return Ok(new ContractTerminationBalanceCreditDto(null, receipt, TerminationBalanceCreditPosted));
            }
            if (await ScopedTerminationRefunds(id).AnyAsync(ct))
                return Conflict(new { message = "По переплате уже оформлена задача денежного возврата." });
            if (!await CanPrepareTerminationRefundAsync(ct)) return Forbid();
            var draft = await ActiveTerminationDrafts(id).AsNoTracking().SingleOrDefaultAsync(ct);
            if (draft is null) return NotFound();
            var resolved = await ResolveRefundPlanAsync(contract, draft, ct);
            if (resolved.Result is { } invalid) return invalid;
            var plan = resolved.Value!;
            var accountants = await TerminationRefundPolicy.Accountants(_db, plan.Act.Financial.CompanyId)
                .OrderBy(item => item.FullName).ThenBy(item => item.Id)
                .Select(item => new ContractTerminationRefundOptionDto(item.Id, item.FullName)).ToArrayAsync(ct);
            var offer = new ContractTerminationBalanceCreditOfferDto(plan.Amount, plan.Act.VersionId,
                plan.Act.SignatureExceptionId, accountants, TerminationWorkProtector().Protect(TerminationRefundToken(draft, plan)));
            await lease.CommitAsync(ct);
            return Ok(new ContractTerminationBalanceCreditDto(offer,
                receipt is null ? null : receipt with { DraftVersion = draft.Version },
                receipt is null ? TerminationConsentRequired : receipt.Consent is null ? TerminationBalanceCreditChanged : TerminationBalanceCreditSelected));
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
        if (!request.ConfirmedConsent) return BadRequest(new { message = TerminationConsentRequired });
        var expected = ReadTerminationWorkToken(request.Version);
        var consent = await ReadAvailableTerminationEvidenceAsync(id, request.ConsentDocumentId, ct);
        if (consent is null || consent.Version != request.ConsentDocumentVersion)
            return Conflict(new { message = TerminationConsentRequired });
        var proof = await ReadAvailableTerminationClosingProofAsync(id, request.DraftId, request.ReconciliationVersionId,
            request.SignatureExceptionId, ct);
        if (proof is null) return Conflict(new { message = SignedTerminationActUnavailable });

        return await FinancialSourceLease.RunAsync<ContractTerminationBalanceCreditReceiptDto>(_db, async lease =>
        {
            await lease.AcquireContractTerminationAsync(id, ct);
            await lease.AcquireTerminationEvidenceAsync([proof.CaseId, consent.CaseId], [proof.Id, consent.Id], ct);
            var contract = await LoadEditableContractDetailAsync(id, ct);
            if (contract is null) return NotFound();
            if (!await CanPrepareTerminationRefundAsync(ct)) return Forbid();
            if (await ReadTerminationEvidenceAsync(id, consent.Id, ct) != consent)
                return Conflict(new { message = TerminationConsentRequired });
            var draft = await ActiveTerminationDrafts(id).SingleOrDefaultAsync(ct);
            if (draft is null || draft.Id != request.DraftId || IsTerminationClosed(contract))
                return Conflict(new { message = TerminationDraftChanged });
            if (await ScopedTerminationRefunds(id).AnyAsync(ct))
                return Conflict(new { message = "По переплате уже оформлена задача денежного возврата." });
            var money = await ResolveTerminationReconciliationAccessAsync(ct);
            if (money is null) return Forbid();
            var credit = await ScopedTerminationBalanceCredits(id).SingleOrDefaultAsync(ct);
            if (credit is not null && !money.AllowedCompanyIds.Contains(credit.CompanyId)) return Forbid();
            if (credit?.ProcessId == draft.Id && credit.ReconciliationVersionId == request.ReconciliationVersionId
                && credit.SignatureExceptionId == request.SignatureExceptionId && credit.ClosingDocumentId == proof.Id
                && credit.ClosingDocumentVersion == proof.Version && credit.ConsentDocumentId == consent.Id
                && credit.ConsentDocumentVersion == consent.Version && credit.AssigneeId == request.AssigneeId)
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
            if (await ReadWorkDisputeCaseAsync(contract, draft, consent.CaseId, financial.ClientId, financial.LegalEntityId, ct) is null)
                return Conflict(new { message = TerminationConsentRequired });
            if (!await TerminationRefundPolicy.Accountants(_db, financial.CompanyId).AnyAsync(item => item.Id == request.AssigneeId, ct))
                return Conflict(new { message = "Выберите бухгалтера с доступом к платежам, счетам и делу." });

            if (credit is null)
            {
                credit = new ContractTerminationBalanceCredit { ProcessId = draft.Id };
                _db.ContractTerminationBalanceCredits.Add(credit);
            }
            credit.ReconciliationVersionId = plan.Act.VersionId;
            credit.SignatureExceptionId = plan.Act.SignatureExceptionId;
            credit.ClosingDocumentId = proof.Id;
            credit.ClosingDocumentVersion = proof.Version;
            credit.ConsentDocumentId = consent.Id;
            credit.ConsentDocumentVersion = consent.Version;
            credit.CompanyId = financial.CompanyId;
            credit.AssigneeId = request.AssigneeId;
            credit.AmountMinor = decimal.ToInt64(plan.Amount * 100m);
            var now = TerminationObjectionTimestamp();
            if (!await AdvanceTerminationOverpaymentDraftAsync(draft, plan.Act, actor, now, ct))
                return Conflict(new { message = TerminationBalanceCreditChanged });
            RecordTerminationBalanceCredit(id, credit, "TERM_BALANCE_CREDIT_SELECTED", TerminationBalanceCreditSelected, now);
            await _db.SaveChangesAsync(ct);
            await lease.CommitAsync(ct);
            return Ok(MapTerminationBalanceCredit(credit, consent, draft.Version));
        }, ct);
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
            credit.BalanceTransactionId, credit.FollowUpTaskId, draftVersion);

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
                credit.BalanceTransactionId,
                credit.FollowUpTaskId,
            }),
        });
}
