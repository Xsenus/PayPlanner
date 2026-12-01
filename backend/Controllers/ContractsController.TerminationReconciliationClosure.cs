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

    private sealed record CurrentTerminationAct(Guid VersionId, string Fingerprint, TerminationSignatureTarget Target);

    [HttpGet("{id:int}/termination-reconciliation/readiness")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<ActionResult<ContractTerminationReconciliationReadinessDto>> GetTerminationReconciliationReadiness(
        int id, [FromQuery] Guid draftId, [FromQuery] Guid draftVersion, [FromQuery] DateOnly date, CancellationToken ct)
    {
        if (!ModelState.IsValid) return ValidationProblem(ModelState);
        if (date == default) return ValidationError(nameof(date), "Укажите дату расторжения.");
        if (await CheckTerminationWriteAccessAsync(id, ct) is { } denied) return denied;
        if (await ReadTerminationSignatureCaseAccessAsync(write: false, ct) is not { } access) return Forbid();
        var result = await FinancialSourceLease.RunAsync<TerminationReadinessProof>(_db, async lease =>
        {
            await lease.AcquireContractTerminationAsync(id, ct);
            var contract = await LoadEditableContractDetailAsync(id, ct);
            if (contract is null) return NotFound();
            if (IsTerminationClosed(contract)) return Conflict(new { message = "Договор уже закрыт." });

            var draft = await ActiveTerminationDrafts(id).AsNoTracking().SingleOrDefaultAsync(ct);
            if (draft is null || !MatchesTerminationDraft(draft, draftId, draftVersion))
                return Conflict(new { message = TerminationDraftChanged });
            var current = await ResolveCurrentSignedTerminationActAsync(contract, draft, date, ct);
            if (current.Result is { } error) return error;
            var signed = current.Value!;
            var proof = await ReadRecordedTerminationSignedEvidenceAsync(id, signed.VersionId, signed.Target, access, ct);
            if (proof is null) return Conflict(new { message = SignedTerminationActUnavailable });

            await lease.CommitAsync(ct);
            return new TerminationReadinessProof(signed.VersionId, proof);
        }, ct);
        if (result.Result is { } blocked) return blocked;
        // The file read is deliberately outside the database transaction.
        var readiness = result.Value!;
        if (!await IsTerminationClosingFileAvailableAsync(readiness.Proof, ct))
            return Conflict(new { message = SignedTerminationActUnavailable });
        return Ok(new ContractTerminationReconciliationReadinessDto(readiness.VersionId));
    }

    private sealed record TerminationReadinessProof(Guid VersionId, TerminationEvidence Proof);

    private async Task<ActionResult<CurrentTerminationAct>> ResolveCurrentSignedTerminationActAsync(
        Contract contract, ContractTerminationProcess draft, DateOnly date, CancellationToken ct, bool forObjectionResolution = false)
    {
        if (draft.TerminationDate is not DateTime savedDate || DateOnly.FromDateTime(savedDate) != date)
            return Conflict(new { message = "Сохраните черновик с выбранной датой расторжения и проверьте акт сверки." });
        if (!forObjectionResolution && await _db.ContractTerminationReconciliationObjections.AsNoTracking()
            .AnyAsync(item => item.Version.ProcessId == draft.Id && item.ResolvedAtUtc == null, ct))
            return Conflict(new { message = "По акту сверки есть открытые разногласия. Зафиксируйте их урегулирование перед закрытием договора." });
        var signed = _db.ContractTerminationReconciliationVersions.AsNoTracking()
            .Where(item => item.ProcessId == draft.Id && item.PeriodTo == date && item.Signature != null);
        if (!await signed.AnyAsync(ct)) return Conflict(new { message = SignedTerminationActRequired });

        var calculation = await CalculateTerminationReconciliationAsync(contract, date, ct);
        if (calculation.Result is { } error) return error;
        var source = calculation.Value!;
        var fingerprint = HashReconciliationPreview(source);
        var id = await signed.Where(item => item.ContentSha256 == fingerprint && item.CompanyId == source.CompanyId
                && item.ClientId == source.ClientId && item.LegalEntityId == source.LegalEntityId)
            .Select(item => (Guid?)item.Id).SingleOrDefaultAsync(ct);
        if (!id.HasValue) return Conflict(new { message = SignedTerminationActChanged });
        return new CurrentTerminationAct(id.Value, fingerprint, new TerminationSignatureTarget(
            source.ClientId, source.LegalEntityId, draft.ConfirmationCaseId, draft.Version, draft.CompletedAtUtc));
    }

    private async Task<TerminationEvidence?> ReadAvailableTerminationClosingProofAsync(
        int id, Guid? draftId, Guid? versionId, CancellationToken ct)
    {
        if (draftId is not Guid processId || versionId is not Guid archivedId) return null;
        if (await ReadTerminationSignatureCaseAccessAsync(write: false, ct) is not { } access) return null;
        var (target, _) = await FindTerminationSignatureTargetAsync(id, processId, archivedId, ct);
        if (target is null) return null;
        var proof = await ReadRecordedTerminationSignedEvidenceAsync(id, archivedId, target, access, ct);
        return proof is not null && await IsTerminationClosingFileAvailableAsync(proof, ct) ? proof : null;
    }

    private Task<bool> IsTerminationClosingFileAvailableAsync(TerminationEvidence proof, CancellationToken ct)
        => CaseDocumentAvailability.ExistsAsync(proof.Id, proof.StoragePath, proof.FileName, proof.ContentType,
            _caseDocumentStorage, _productStorageReader, ct);

    private void RecordTerminationClosingAct(int id, Guid draftId, DateOnly date, CurrentTerminationAct act, TerminationEvidence proof, DateTime now)
        => _db.ObjectAuditEvents.Add(new ObjectAuditEvent
        {
            ObjectType = "contract",
            ObjectId = id,
            Action = "TERMINATION_CLOSED_WITH_ACT",
            Description = "Договор закрыт с подписанным актом сверки на дату расторжения.",
            ActorUserId = User.GetUserId(),
            ActorUserName = User.GetDisplayName(),
            CreatedAt = now,
            MetadataJson = JsonSerializer.Serialize(new
            {
                DraftId = draftId,
                ReconciliationVersionId = act.VersionId,
                Date = date,
                ContentSha256 = act.Fingerprint,
                DocumentId = proof.Id,
                DocumentVersion = proof.Version,
                proof.CaseId,
            }),
        });
}
