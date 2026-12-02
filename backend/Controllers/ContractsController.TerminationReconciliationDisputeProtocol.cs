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
using PayPlanner.Api.Services.Storage;

namespace PayPlanner.Api.Controllers;

public partial class ContractsController
{
    private const string InvalidDisputeFiles = "Выберите доступные PDF или сканы акта и протокола из дел по этому договору.";
    private sealed record DisputeFiles(TerminationEvidence SignedAct, TerminationEvidence Protocol);

    [HttpPost("{id:int}/termination-reconciliation/versions/{versionId:guid}/objection/protocol")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<ActionResult<ContractTerminationReconciliationObjectionDto>> RecordTerminationReconciliationDisputeProtocol(
        int id, Guid versionId, [FromBody] RecordContractTerminationReconciliationDisputeProtocolRequest request, CancellationToken ct)
    {
        if (!ModelState.IsValid) return ValidationProblem(ModelState);
        if (!request.Confirmed || request.SignedAct is not { CaseId: > 0, DocumentId: > 0, DocumentVersion: > 0 } signed
            || request.Protocol is not { CaseId: > 0, DocumentId: > 0, DocumentVersion: > 0 } protocol)
            return BadRequest(new { message = InvalidDisputeFiles });
        var details = request.Details?.Trim();
        if (details is { Length: > 2000 } || !IsValidTerminationDisputedAmount(request.DisputedAmount))
            return BadRequest(new { message = "Проверьте сумму разногласий и комментарий до 2000 символов." });
        if (User.GetUserId() is not int actorId || actorId <= 0) return Unauthorized();
        var access = await ReadTerminationSignatureCaseAccessAsync(write: true, ct);
        if (access is null) return Forbid();
        var (target, error) = await ReadTerminationObjectionTargetAsync(id, request.DraftId, request.DraftVersion, versionId, ct);
        if (target is null) return error ?? NotFound();
        var proofs = await ReadTerminationDisputeFilesAsync(id, target, access, signed, protocol, ct);
        if (proofs is null || !await DisputeFileExistsAsync(proofs.SignedAct, ct)
            || (proofs.SignedAct.Id != proofs.Protocol.Id && !await DisputeFileExistsAsync(proofs.Protocol, ct)))
            return Conflict(new { message = InvalidDisputeFiles });

        return await FinancialSourceLease.RunAsync<ContractTerminationReconciliationObjectionDto>(_db, async lease =>
        {
            await lease.AcquireTerminationDeliveryAsync(id, null, ct);
            await lease.AcquireTerminationEvidenceAsync([signed.CaseId, protocol.CaseId], [signed.DocumentId, protocol.DocumentId], ct);
            var currentAccess = await ReadTerminationSignatureCaseAccessAsync(write: true, ct);
            if (currentAccess is null) return Forbid();
            var (currentTarget, changed) = await ReadTerminationObjectionTargetAsync(id, request.DraftId, request.DraftVersion, versionId, ct);
            if (currentTarget is null) return changed ?? NotFound();
            if (await ReadTerminationDisputeFilesAsync(id, currentTarget, currentAccess, signed, protocol, ct) != proofs)
                return Conflict(new { message = InvalidDisputeFiles });

            var objection = await _db.ContractTerminationReconciliationObjections.Include(item => item.Rejection).Include(item => item.Protocol)
                .SingleOrDefaultAsync(item => item.VersionId == versionId, ct);
            if (objection?.Protocol is { } existing)
            {
                if (signed != new ContractTerminationDisputeDocumentRequest(existing.SignedCaseId, existing.SignedDocumentId, existing.SignedDocumentVersion)
                    || protocol != new ContractTerminationDisputeDocumentRequest(existing.ProtocolCaseId, existing.ProtocolDocumentId, existing.ProtocolDocumentVersion)
                    || (details is { Length: > 0 } && details != objection.Details)
                    || (request.DisputedAmount.HasValue && request.DisputedAmount != objection.DisputedAmount))
                    return Conflict(new { message = "К этой версии уже приложены акт и протокол разногласий." });
                await lease.CommitAsync(ct);
                return Ok(MapTerminationObjection(objection));
            }
            if (objection?.ResolvedAtUtc.HasValue == true || await HasTerminationReconciliationSignatureAsync(versionId, ct))
                return Conflict(new { message = "По этой версии уже приложен акт без разногласий или спор урегулирован." });
            if (objection is not null && ((details is { Length: > 0 } && details != objection.Details)
                || (request.DisputedAmount.HasValue && objection.DisputedAmount.HasValue && request.DisputedAmount != objection.DisputedAmount)))
                return Conflict(new { message = "Комментарий или сумма по этой версии уже зафиксированы." });
            if (objection is null && string.IsNullOrEmpty(details))
                return BadRequest(new { message = "Опишите, с чем не согласен клиент." });

            int[] documentIds = signed.DocumentId == protocol.DocumentId ? [signed.DocumentId] : [signed.DocumentId, protocol.DocumentId];
            if (await _db.ContractTerminationReconciliationDisputeProtocols.AsNoTracking().AnyAsync(item =>
                    documentIds.Contains(item.SignedDocumentId) || documentIds.Contains(item.ProtocolDocumentId), ct)
                || await _db.ContractTerminationReconciliationSignatures.AsNoTracking().AnyAsync(item => documentIds.Contains(item.SignedDocumentId), ct)
                || await _db.ContractTerminationFinalActSignatures.AsNoTracking().AnyAsync(item => documentIds.Contains(item.SignedDocumentId), ct)
                || await _db.ClientReconciliationSignatures.AsNoTracking().AnyAsync(item =>
                    item.SignedDocumentId.HasValue && documentIds.Contains(item.SignedDocumentId.Value), ct))
                return Conflict(new { message = "Один из файлов уже приложен как подтверждение подписи или разногласий по акту сверки." });

            var now = TerminationObjectionTimestamp();
            if (objection is null)
            {
                objection = new ContractTerminationReconciliationObjection
                {
                    VersionId = versionId,
                    Details = details!,
                    RecordedAtUtc = now,
                    RecordedByUserId = actorId,
                };
                _db.ContractTerminationReconciliationObjections.Add(objection);
                AddTerminationObjectionAudit(id, request.DraftId, actorId, objection, resolving: false);
            }
            objection.DisputedAmount ??= request.DisputedAmount;
            _db.ContractTerminationReconciliationDisputeProtocols.Add(new ContractTerminationReconciliationDisputeProtocol
            {
                Objection = objection,
                VersionId = versionId,
                SignedCaseId = signed.CaseId,
                SignedDocumentId = signed.DocumentId,
                SignedDocumentVersion = signed.DocumentVersion,
                ProtocolCaseId = protocol.CaseId,
                ProtocolDocumentId = protocol.DocumentId,
                ProtocolDocumentVersion = protocol.DocumentVersion,
                RecordedAtUtc = now,
                RecordedByUserId = actorId,
            });
            _db.ObjectAuditEvents.Add(new ObjectAuditEvent
            {
                ObjectType = "contract",
                ObjectId = id,
                Action = "TERM_ACT_DISPUTE_PROTOCOL_FILED",
                Description = "Приложен акт сверки, подписанный с протоколом разногласий.",
                ActorUserId = actorId,
                ActorUserName = User.GetDisplayName(),
                CreatedAt = now,
                MetadataJson = JsonSerializer.Serialize(new
                {
                    request.DraftId,
                    VersionId = versionId,
                    SignedAct = signed,
                    Protocol = protocol,
                    objection.DisputedAmount,
                }),
            });
            if (!objection.EscalatedAtUtc.HasValue)
                await TryEscalateTerminationObjectionAsync(id, request.DraftId, actorId, objection, ct);
            await _db.SaveChangesAsync(ct);
            await TerminationReconciliationSignatureTasks.CompleteAsync(_db, versionId, now, signed: false, ct);
            await lease.CommitAsync(ct);
            return Ok(MapTerminationObjection(objection));
        }, ct);
    }

    [HttpGet("{id:int}/termination-reconciliation/versions/{versionId:guid}/objection/protocol")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<ActionResult<ContractTerminationReconciliationDisputeFilesDto>> GetTerminationReconciliationDisputeProtocol(
        int id, Guid versionId, [FromQuery] Guid draftId, CancellationToken ct)
    {
        if (!ModelState.IsValid) return ValidationProblem(ModelState);
        var access = await ReadTerminationSignatureCaseAccessAsync(write: false, ct);
        if (access is null) return Forbid();
        var (target, error) = await FindTerminationSignatureTargetAsync(id, draftId, versionId, ct);
        if (target is null) return error ?? NotFound();
        var saved = await _db.ContractTerminationReconciliationDisputeProtocols.AsNoTracking().SingleOrDefaultAsync(item => item.VersionId == versionId, ct);
        if (saved is null) return NotFound();
        var files = await ReadTerminationDisputeFilesAsync(id, target, access,
            new(saved.SignedCaseId, saved.SignedDocumentId, saved.SignedDocumentVersion),
            new(saved.ProtocolCaseId, saved.ProtocolDocumentId, saved.ProtocolDocumentVersion), ct, requireCurrentLink: false);
        return files is null ? NotFound() : Ok(new ContractTerminationReconciliationDisputeFilesDto(files.SignedAct.ToDto(), files.Protocol.ToDto()));
    }

    private async Task<DisputeFiles?> ReadTerminationDisputeFilesAsync(int id, TerminationSignatureTarget target, DataVisibilityAccess access,
        ContractTerminationDisputeDocumentRequest signed, ContractTerminationDisputeDocumentRequest protocol, CancellationToken ct, bool requireCurrentLink = true)
    {
        var signedProof = await ReadTerminationSignedEvidenceAsync(id, target, access, signed.CaseId, signed.DocumentId, signed.DocumentVersion, ct, requireCurrentLink);
        if (signedProof is null) return null;
        var protocolProof = signed == protocol ? signedProof : await ReadTerminationSignedEvidenceAsync(id, target, access,
            protocol.CaseId, protocol.DocumentId, protocol.DocumentVersion, ct, requireCurrentLink);
        return protocolProof is null ? null : new(signedProof, protocolProof);
    }

    private Task<bool> DisputeFileExistsAsync(TerminationEvidence file, CancellationToken ct)
        => CaseDocumentAvailability.ExistsAsync(file.Id, file.StoragePath, file.FileName, file.ContentType, _caseDocumentStorage, _productStorageReader, ct);
}
