using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Clients;
using PayPlanner.Api.Services.Invoices;

namespace PayPlanner.Api.Controllers;

public partial class ContractsController
{
    private const string TerminationObjectionProofRequired =
        "Для урегулирования приложите подписанный после получения разногласий экземпляр актуального акта сверки.";

    [HttpPost("{id:int}/termination-reconciliation/versions/{versionId:guid}/objection")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<ActionResult<ContractTerminationReconciliationObjectionDto>> RecordTerminationReconciliationObjection(
        int id, Guid versionId, [FromBody] ContractTerminationReconciliationObjectionRequest request, CancellationToken ct)
    {
        if (!ModelState.IsValid) return ValidationProblem(ModelState);
        var details = request.Details?.Trim();
        if (details is not { Length: > 0 and <= 2000 })
            return BadRequest(new { message = "Опишите разногласия, до 2000 символов." });
        if (!IsValidTerminationDisputedAmount(request.DisputedAmount))
            return BadRequest(new { message = "Укажите сумму разногласий в рублях с точностью до копеек." });
        if (User.GetUserId() is not int actorId || actorId <= 0) return Unauthorized();
        if (await CheckTerminationWriteAccessAsync(id, ct) is { } denied) return denied;

        return await FinancialSourceLease.RunAsync<ContractTerminationReconciliationObjectionDto>(_db, async lease =>
        {
            await lease.AcquireTerminationDeliveryAsync(id, null, ct);
            if (await ReadTerminationSignatureCaseAccessAsync(write: true, ct) is null) return Forbid();
            var (target, error) = await ReadTerminationObjectionTargetAsync(id, request.DraftId, request.DraftVersion, versionId, ct);
            if (target is null) return error ?? NotFound();

            var existing = await _db.ContractTerminationReconciliationObjections.AsNoTracking().Include(item => item.Rejection).Include(item => item.Protocol)
                .SingleOrDefaultAsync(item => item.VersionId == versionId, ct);
            if (existing is not null)
            {
                if (existing.Details != details || existing.DisputedAmount != request.DisputedAmount)
                    return Conflict(new { message = "Разногласия по этой версии уже зафиксированы." });
                await lease.CommitAsync(ct);
                return Ok(MapTerminationObjection(existing));
            }
            if (await HasTerminationReconciliationSignatureAsync(versionId, ct))
                return Conflict(new { message = "По этой версии уже зафиксирована подпись без разногласий." });

            var objection = new ContractTerminationReconciliationObjection
            {
                VersionId = versionId,
                Details = details,
                DisputedAmount = request.DisputedAmount,
                RecordedAtUtc = TerminationObjectionTimestamp(),
                RecordedByUserId = actorId,
            };
            _db.ContractTerminationReconciliationObjections.Add(objection);
            AddTerminationObjectionAudit(id, request.DraftId, actorId, objection, resolving: false);
            await _db.SaveChangesAsync(ct);
            await TerminationReconciliationSignatureTasks.CompleteAsync(_db, versionId, objection.RecordedAtUtc, signed: false, ct);
            await lease.CommitAsync(ct);
            return Ok(MapTerminationObjection(objection));
        }, ct);
    }

    [HttpPost("{id:int}/termination-reconciliation/versions/{versionId:guid}/objection/escalate")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<ActionResult<ContractTerminationReconciliationObjectionDto>> EscalateTerminationReconciliationObjection(
        int id, Guid versionId, [FromBody] EscalateContractTerminationReconciliationObjectionRequest request, CancellationToken ct)
    {
        if (!ModelState.IsValid) return ValidationProblem(ModelState);
        if (User.GetUserId() is not int actorId || actorId <= 0) return Unauthorized();
        if (await CheckTerminationWriteAccessAsync(id, ct) is { } denied) return denied;

        return await FinancialSourceLease.RunAsync<ContractTerminationReconciliationObjectionDto>(_db, async lease =>
        {
            await lease.AcquireTerminationDeliveryAsync(id, null, ct);
            if (await CheckTerminationWriteAccessAsync(id, ct) is { } currentDenied) return currentDenied;
            if (await ReadTerminationSignatureCaseAccessAsync(write: true, ct) is null) return Forbid();
            var (target, error) = await ReadTerminationObjectionTargetAsync(id, request.DraftId, request.DraftVersion, versionId, ct);
            if (target is null) return error ?? NotFound();
            var objection = await _db.ContractTerminationReconciliationObjections.Include(item => item.Rejection).Include(item => item.Protocol)
                .SingleOrDefaultAsync(item => item.VersionId == versionId, ct);
            if (objection is null) return NotFound();
            if (objection.ResolvedAtUtc.HasValue)
                return Conflict(new { message = "Разногласия по этой версии уже урегулированы." });
            if (!objection.EscalatedAtUtc.HasValue)
            {
                if (!await TryEscalateTerminationObjectionAsync(id, request.DraftId, actorId, objection, ct))
                    return Conflict(new { message = "Не найден руководитель или администратор с доступом к этому договору и акту сверки." });
                await _db.SaveChangesAsync(ct);
            }
            await lease.CommitAsync(ct);
            return Ok(MapTerminationObjection(objection));
        }, ct);
    }

    private async Task<bool> TryEscalateTerminationObjectionAsync(int id, Guid draftId, int actorId,
        ContractTerminationReconciliationObjection objection, CancellationToken ct)
    {
        var now = TerminationObjectionTimestamp();
        var task = await TerminationReconciliationSignatureTasks.CreateObjectionEscalationTaskAsync(_db, objection, actorId, now, ct);
        if (task is null) return false;
        objection.EscalatedAtUtc = now;
        objection.EscalationTask = task;
        _db.ObjectAuditEvents.Add(new ObjectAuditEvent
        {
            ObjectType = "contract",
            ObjectId = id,
            Action = "TERMINATION_ACT_DISPUTE_ESCALATED",
            Description = "Разногласия по акту сверки переданы на рассмотрение.",
            ActorUserId = actorId,
            ActorUserName = User.GetDisplayName(),
            CreatedAt = now,
            MetadataJson = JsonSerializer.Serialize(new { DraftId = draftId, objection.VersionId, task.AssigneeUserId }),
        });
        return true;
    }

    [HttpPost("{id:int}/termination-reconciliation/versions/{versionId:guid}/objection/resolve")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<ActionResult<ContractTerminationReconciliationObjectionDto>> ResolveTerminationReconciliationObjection(
        int id, Guid versionId, [FromBody] ResolveContractTerminationReconciliationObjectionRequest request, CancellationToken ct)
    {
        if (!ModelState.IsValid) return ValidationProblem(ModelState);
        if (!request.Confirmed)
            return BadRequest(new { message = "Подтвердите, что клиент снял разногласия и подписал актуальную версию акта." });
        if (User.GetUserId() is not int actorId || actorId <= 0) return Unauthorized();
        if (await ReadTerminationSignatureCaseAccessAsync(write: true, ct) is not { } access) return Forbid();
        var (target, error) = await ReadTerminationObjectionTargetAsync(id, request.DraftId, request.DraftVersion, versionId, ct);
        if (target is null) return error ?? NotFound();
        var existing = await _db.ContractTerminationReconciliationObjections.AsNoTracking().Include(item => item.Rejection).Include(item => item.Protocol)
            .SingleOrDefaultAsync(item => item.VersionId == versionId, ct);
        if (existing is null) return NotFound();
        if (existing.ResolvedAtUtc.HasValue) return Ok(MapTerminationObjection(existing));

        var initial = await ReadTerminationObjectionResolutionProofAsync(id, versionId, request, existing.RecordedAtUtc, access, ct);
        if (initial.Result is { } proofError) return proofError;
        var expected = initial.Value!;
        if (!await IsTerminationClosingFileAvailableAsync(expected.Proof, ct))
            return Conflict(new { message = SignedTerminationActUnavailable });

        return await FinancialSourceLease.RunAsync<ContractTerminationReconciliationObjectionDto>(_db, async lease =>
        {
            await lease.AcquireContractTerminationAsync(id, ct);
            await lease.AcquireTerminationEvidenceAsync(expected.Proof.CaseId, expected.Proof.Id, ct);
            if (await ReadTerminationSignatureCaseAccessAsync(write: true, ct) is not { } currentAccess) return Forbid();
            var (currentTarget, changed) = await ReadTerminationObjectionTargetAsync(id, request.DraftId, request.DraftVersion, versionId, ct);
            if (currentTarget is null) return changed ?? NotFound();
            var objection = await _db.ContractTerminationReconciliationObjections.Include(item => item.Rejection).Include(item => item.Protocol)
                .SingleOrDefaultAsync(item => item.VersionId == versionId, ct);
            if (objection is null) return NotFound();
            if (!objection.ResolvedAtUtc.HasValue)
            {
                var current = await ReadTerminationObjectionResolutionProofAsync(id, versionId, request, objection.RecordedAtUtc, currentAccess, ct);
                if (current.Result is { } currentError) return currentError;
                if (current.Value != expected) return Conflict(new { message = SignedTerminationActChanged });

                var now = TerminationObjectionTimestamp();
                objection.ResolvedAtUtc = now;
                objection.ResolvedByUserId = actorId;
                objection.ResolutionVersionId = expected.VersionId;
                AddTerminationObjectionAudit(id, request.DraftId, actorId, objection, resolving: true);
                await _db.SaveChangesAsync(ct);
                await TerminationReconciliationSignatureTasks.CompleteObjectionEscalationAsync(_db, objection.EscalationTaskId, now, ct);
            }
            await lease.CommitAsync(ct);
            return Ok(MapTerminationObjection(objection));
        }, ct);
    }

    private async Task<(TerminationSignatureTarget? Target, ActionResult? Error)> ReadTerminationObjectionTargetAsync(
        int id, Guid draftId, Guid draftVersion, Guid versionId, CancellationToken ct)
    {
        var (target, error) = await FindTerminationSignatureTargetAsync(id, draftId, versionId, ct);
        if (target is null) return (null, error);
        if (await CheckOpenTerminationSignatureDraftAsync(id, target, draftVersion, ct) is { } closed)
            return (null, closed);
        return (target, null);
    }

    private async Task<ActionResult<TerminationReadinessProof>> ReadTerminationObjectionResolutionProofAsync(
        int id, Guid versionId, ResolveContractTerminationReconciliationObjectionRequest request, DateTime recordedAt,
        DataVisibilityAccess access, CancellationToken ct)
    {
        var draft = await ActiveTerminationDrafts(id).AsNoTracking().SingleOrDefaultAsync(ct);
        if (!MatchesTerminationDraft(draft, request.DraftId, request.DraftVersion))
            return Conflict(new { message = TerminationDraftChanged });
        if (draft?.TerminationDate is not DateTime date)
            return Conflict(new { message = TerminationObjectionProofRequired });
        var contract = await LoadEditableContractDetailAsync(id, ct);
        if (contract is null) return NotFound();
        if (IsTerminationClosed(contract)) return Conflict(new { message = "Договор уже закрыт." });
        var acceptance = await CurrentTerminationAcceptances(versionId).AsNoTracking()
            .Select(item => new { item.Decision, item.ContentSha256 }).SingleOrDefaultAsync(ct);
        if (acceptance is { Decision: null })
            return Conflict(new { message = "Руководитель ещё не рассмотрел пересчёт по позиции клиента." });
        var result = await ResolveCurrentSignedTerminationActAsync(contract, draft, DateOnly.FromDateTime(date), ct, forObjectionResolution: true);
        if (result.Result is { } error) return error;
        var signed = result.Value!;
        if (acceptance is { Decision: ContractTerminationReconciliationAcceptance.Approved }
            && acceptance.ContentSha256 != signed.Fingerprint)
            return Conflict(new { message = AcceptanceCalculationChanged });
        if (acceptance is { Decision: ContractTerminationReconciliationAcceptance.Returned }
            && !await _db.ContractTerminationReconciliationVersions.AsNoTracking()
                .AnyAsync(item => item.Id == versionId && item.ContentSha256 == signed.Fingerprint, ct))
            return Conflict(new { message = "Руководитель вернул запрос. Изменённый расчёт нужно согласовать перед урегулированием." });
        if (!await _db.ContractTerminationReconciliationSignatures.AsNoTracking()
            .AnyAsync(item => item.VersionId == signed.VersionId && item.RecordedAtUtc >= recordedAt, ct))
            return Conflict(new { message = TerminationObjectionProofRequired });
        var proof = await ReadRecordedTerminationSignedEvidenceAsync(id, signed.VersionId, signed.Target, access, ct);
        return proof is null ? Conflict(new { message = SignedTerminationActUnavailable })
            : new TerminationReadinessProof(signed.VersionId, signed.Fingerprint, proof);
    }

    private void AddTerminationObjectionAudit(int id, Guid draftId, int actorId, ContractTerminationReconciliationObjection objection, bool resolving)
        => _db.ObjectAuditEvents.Add(new ObjectAuditEvent
        {
            ObjectType = "contract",
            ObjectId = id,
            Action = resolving ? "TERMINATION_ACT_DISPUTE_RESOLVED" : "TERMINATION_ACT_DISPUTED",
            Description = resolving ? "Зафиксировано урегулирование разногласий по акту сверки." : "Зафиксированы разногласия по акту сверки.",
            ActorUserId = actorId,
            ActorUserName = User.GetDisplayName(),
            CreatedAt = objection.ResolvedAtUtc ?? objection.RecordedAtUtc,
            MetadataJson = JsonSerializer.Serialize(new { DraftId = draftId, objection.VersionId, objection.ResolutionVersionId }),
        });

    private static DateTime TerminationObjectionTimestamp()
    {
        var now = DateTime.UtcNow;
        return now.AddTicks(-(now.Ticks % TimeSpan.TicksPerMicrosecond));
    }

    private static ContractTerminationReconciliationObjectionDto MapTerminationObjection(ContractTerminationReconciliationObjection objection)
        => NormalizeTerminationObjection(new(objection.Details, objection.RecordedAtUtc, objection.ResolvedAtUtc,
            objection.ResolutionVersionId, objection.EscalatedAtUtc, objection.Rejection?.RecordedAtUtc, objection.DisputedAmount,
            objection.Protocol?.RecordedAtUtc));

    private static bool IsValidTerminationDisputedAmount(decimal? amount)
        => amount is null || amount is >= 0 and <= 9999999999999999.99m && decimal.Round(amount.Value, 2) == amount.Value;

    private static ContractTerminationReconciliationObjectionDto NormalizeTerminationObjection(ContractTerminationReconciliationObjectionDto value)
        => value with
        {
            RecordedAtUtc = DateTime.SpecifyKind(value.RecordedAtUtc, DateTimeKind.Utc),
            ResolvedAtUtc = value.ResolvedAtUtc is DateTime resolved ? DateTime.SpecifyKind(resolved, DateTimeKind.Utc) : null,
            EscalatedAtUtc = value.EscalatedAtUtc is DateTime escalated ? DateTime.SpecifyKind(escalated, DateTimeKind.Utc) : null,
            RejectedAtUtc = value.RejectedAtUtc is DateTime rejected ? DateTime.SpecifyKind(rejected, DateTimeKind.Utc) : null,
            ProtocolRecordedAtUtc = value.ProtocolRecordedAtUtc is DateTime protocol ? DateTime.SpecifyKind(protocol, DateTimeKind.Utc) : null,
        };
}
