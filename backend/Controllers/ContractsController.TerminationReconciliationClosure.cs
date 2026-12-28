using System.Text.Json;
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
    private const string SignedTerminationActRequired = "Перед закрытием сохраните расчёт на дату расторжения и приложите подписанный акт сверки.";
    private const string SignedTerminationActChanged = "Акт сверки изменился. Пересчитайте его на дату расторжения и приложите подписанный экземпляр актуальной версии.";
    private const string SignedTerminationActUnavailable = "Подписанный акт сверки недоступен. Проверьте файл и доступ к делу.";
    private const string TerminationClosedWithAct = "TERMINATION_CLOSED_WITH_ACT";
    private const string TerminationClosedWithSignatureException = "TERM_CLOSED_SIGNATURE_EXCEPTION";

    private sealed record CurrentTerminationAct(Guid VersionId, string Fingerprint, TerminationSignatureTarget Target,
        ReconciliationPreviewSource Financial, Guid? SignatureExceptionId = null);
    private sealed record TerminationClosingRecord(Guid DraftId, Guid ReconciliationVersionId, DateOnly Date, string ContentSha256,
        Guid? SignatureExceptionId, int DocumentId, int DocumentVersion, int CaseId);

    [HttpGet("{id:int}/termination-reconciliation/readiness")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<ActionResult<ContractTerminationReconciliationReadinessDto>> GetTerminationReconciliationReadiness(
        int id, [FromQuery] Guid draftId, [FromQuery] Guid draftVersion, [FromQuery] DateOnly date, CancellationToken ct)
    {
        if (!ModelState.IsValid) return ValidationProblem(ModelState);
        if (date == default) return ValidationError(nameof(date), "Укажите дату расторжения.");
        if (await CheckTerminationWriteAccessAsync(id, ct) is { } denied) return denied;
        if (await ReadTerminationSignatureCaseAccessAsync(write: false, ct) is not { } access) return Forbid();
        var result = await ReadCurrentTerminationReadinessAsync(id, draftId, draftVersion, date, access, ct);
        if (result.Result is { } blocked) return blocked;
        // The file read is deliberately outside the database transaction.
        var readiness = result.Value!;
        if (!await IsTerminationClosingFileAvailableAsync(readiness.Proof, ct))
            return Conflict(new
            {
                message = readiness.SignatureExceptionId.HasValue
                ? SignatureExceptionFileRequired : SignedTerminationActUnavailable
            });
        return Ok(new ContractTerminationReconciliationReadinessDto(readiness.VersionId, readiness.SignatureExceptionId,
            readiness.InstallmentDebtConfirmed));
    }

    private async Task<ActionResult<TerminationReadinessProof>> ReadCurrentTerminationReadinessAsync(int id, Guid draftId, Guid draftVersion,
        DateOnly date, DataVisibilityAccess access, CancellationToken ct)
    {
        var preparation = await ReadTerminationBalancePreparationAsync(id, draftId, ct);
        return await FinancialSourceLease.RunAsync<TerminationReadinessProof>(_db, async lease =>
        {
            await lease.AcquireContractTerminationAsync(id, preparation?.TargetContractId, ct);
            var contract = await LoadEditableContractDetailAsync(id, ct);
            if (contract is null) return NotFound();
            if (IsTerminationClosed(contract)) return Conflict(new { message = "Договор уже закрыт." });

            var draft = await ActiveTerminationDrafts(id).AsNoTracking().SingleOrDefaultAsync(ct);
            if (draft is null || !MatchesTerminationDraft(draft, draftId, draftVersion))
                return Conflict(new { message = TerminationDraftChanged });
            if (await RequireTerminationServiceActAsync(contract, draft, lease, ct) is { } serviceActError)
                return serviceActError;
            var current = await ResolveCurrentTerminationClosingActAsync(contract, draft, date, ct,
                actLease: draft.WorkReviewJson is null ? lease : null);
            if (current.Result is { } error) return error;
            var act = current.Value!;
            if (await CheckServiceActSignaturesForClosureAsync(act, ct) is { } signatureError) return signatureError;
            var proof = await ReadRecordedTerminationClosingEvidenceAsync(id, act.VersionId, act.Target, access, act.SignatureExceptionId, ct);
            if (proof is null) return Conflict(new
            {
                message = act.SignatureExceptionId.HasValue
                ? SignatureExceptionFileRequired : SignedTerminationActUnavailable
            });
            var work = ReadTerminationPackageJson<SavedTerminationWork>(draft.WorkReviewJson);
            var installmentDebtConfirmed = false;
            if (work?.Result is { Difference: > 0m, ConfirmedAtUtc: not null })
            {
                var reversals = await ReadTerminationReversalsAsync(contract, ct);
                if (await CheckTerminationDebtDispositionAsync(contract, draft, work, act, proof, reversals, ct) is { } debtError)
                    return debtError;
                // Only the decision bound to this draft, signed act and current payment schedule may unlock the form.
                installmentDebtConfirmed = HasOutstandingTerminationInstallments(contract, reversals);
            }

            if (await CheckTerminationOverpaymentAsync(contract, draft, work, act, proof, preparation, post: false, ct) is { } refundError)
                return refundError;
            await lease.CommitAsync(ct);
            return new TerminationReadinessProof(act.VersionId, act.Fingerprint, proof, act.SignatureExceptionId, installmentDebtConfirmed);
        }, ct);
    }

    private sealed record TerminationReadinessProof(Guid VersionId, string Fingerprint, TerminationEvidence Proof,
        Guid? SignatureExceptionId = null, bool InstallmentDebtConfirmed = false);

    private async Task<ActionResult?> CheckServiceActSignaturesForClosureAsync(CurrentTerminationAct act, CancellationToken ct)
    {
        if (!act.Financial.Facts!.HasUnsignedServiceAct
            || !(await GetContractRulesSettingsAsync(ct)).RequireSignedServiceActsOnTermination)
            return null;
        return Conflict(new
        {
            message = "Перед расторжением получите подпись клиента на действующих актах оказанных услуг и отметьте их как подписанные в разделе «Акты».",
        });
    }

    private async Task<ActionResult<CurrentTerminationAct>> ResolveCurrentTerminationClosingActAsync(
        Contract contract, ContractTerminationProcess draft, DateOnly date, CancellationToken ct, FinancialSourceLease? actLease = null)
    {
        var current = await ResolveCurrentSignedTerminationActAsync(contract, draft, date, ct, actLease: actLease);
        if (current.Result is null) return current;
        var approvalId = await ActiveTerminationSignatureExceptions(draft, DateTime.UtcNow)
            .Select(item => (Guid?)item.Id).SingleOrDefaultAsync(ct);
        return approvalId is Guid approved
            ? await ResolveTerminationSignatureExceptionActAsync(contract, draft, date, approved, ct, actLease)
            : current;
    }

    private Task<bool> HasOpenTerminationActObjectionsAsync(Guid draftId, CancellationToken ct)
        => _db.ContractTerminationReconciliationObjections.AsNoTracking()
            .AnyAsync(item => item.Version.ProcessId == draftId && item.ResolvedAtUtc == null, ct);

    private async Task<ActionResult<CurrentTerminationAct>> ResolveCurrentSignedTerminationActAsync(
        Contract contract, ContractTerminationProcess draft, DateOnly date, CancellationToken ct, bool forObjectionResolution = false,
        FinancialSourceLease? actLease = null)
    {
        if (draft.TerminationDate is not DateTime savedDate || DateOnly.FromDateTime(savedDate) != date)
            return Conflict(new { message = "Сохраните черновик с выбранной датой расторжения и проверьте акт сверки." });
        if (!forObjectionResolution && await HasOpenTerminationActObjectionsAsync(draft.Id, ct))
            return Conflict(new { message = "По акту сверки есть открытые разногласия. Зафиксируйте их урегулирование перед закрытием договора." });
        var signed = _db.ContractTerminationReconciliationVersions.AsNoTracking()
            .Where(item => item.ProcessId == draft.Id && item.PeriodTo == date && item.Signature != null);
        if (!await signed.AnyAsync(ct)) return Conflict(new { message = SignedTerminationActRequired });

        var calculation = await CalculateTerminationReconciliationAsync(contract, date, ct, actLease);
        if (calculation.Result is { } error) return error;
        var source = calculation.Value!;
        var fingerprint = HashReconciliationPreview(source);
        var id = await signed.Where(item => item.ContentSha256 == fingerprint && item.CompanyId == source.CompanyId
                && item.ClientId == source.ClientId && item.LegalEntityId == source.LegalEntityId)
            .Select(item => (Guid?)item.Id).SingleOrDefaultAsync(ct);
        if (!id.HasValue) return Conflict(new { message = SignedTerminationActChanged });
        return new CurrentTerminationAct(id.Value, fingerprint, new TerminationSignatureTarget(
            source.ClientId, source.LegalEntityId, draft.ConfirmationCaseId, draft.Version, draft.CompletedAtUtc), source);
    }

    private async Task<TerminationEvidence?> ReadAvailableTerminationClosingProofAsync(
        int id, Guid? draftId, Guid? versionId, Guid? signatureExceptionId, CancellationToken ct)
    {
        if (draftId is not Guid processId || versionId is not Guid archivedId) return null;
        if (await ReadTerminationSignatureCaseAccessAsync(write: false, ct) is not { } access) return null;
        var (target, _) = await FindTerminationSignatureTargetAsync(id, processId, archivedId, ct);
        if (target is null) return null;
        var proof = await ReadRecordedTerminationClosingEvidenceAsync(id, archivedId, target, access, signatureExceptionId, ct);
        return proof is not null && await IsTerminationClosingFileAvailableAsync(proof, ct) ? proof : null;
    }

    private async Task<TerminationEvidence?> ReadRecordedTerminationClosingEvidenceAsync(int id, Guid versionId, TerminationSignatureTarget target,
        DataVisibilityAccess access, Guid? signatureExceptionId, CancellationToken ct)
    {
        if (!signatureExceptionId.HasValue) return await ReadRecordedTerminationSignedEvidenceAsync(id, versionId, target, access, ct);
        var approval = await _db.ContractTerminationReconciliationSignatureExceptions.AsNoTracking().SingleOrDefaultAsync(item =>
            item.Id == signatureExceptionId && item.VersionId == versionId && item.DraftVersion == target.DraftVersion, ct);
        return approval is null ? null : await ReadSignatureExceptionEvidenceAsync(id, target, access, approval, ct);
    }

    private Task<bool> IsTerminationClosingFileAvailableAsync(TerminationEvidence proof, CancellationToken ct)
        => CaseDocumentAvailability.ExistsAsync(proof.Id, proof.StoragePath, proof.FileName, proof.ContentType,
            _caseDocumentStorage, _productStorageReader, ct);

    private void RecordTerminationClosingAct(int id, Guid draftId, DateOnly date, CurrentTerminationAct act, TerminationEvidence proof, DateTime now)
        => _db.ObjectAuditEvents.Add(new ObjectAuditEvent
        {
            ObjectType = "contract",
            ObjectId = id,
            Action = act.SignatureExceptionId.HasValue ? TerminationClosedWithSignatureException : TerminationClosedWithAct,
            Description = act.SignatureExceptionId.HasValue ? "Договор закрыт с актом сверки и перепиской по решению руководителя."
                : "Договор закрыт с подписанным актом сверки на дату расторжения.",
            ActorUserId = User.GetUserId(),
            ActorUserName = User.GetDisplayName(),
            CreatedAt = now,
            MetadataJson = JsonSerializer.Serialize(new TerminationClosingRecord(draftId, act.VersionId, date,
                act.Fingerprint, act.SignatureExceptionId, proof.Id, proof.Version, proof.CaseId)),
        });
}
