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
    private const string InvalidTerminationSignedAct = "Выберите доступный PDF или скан подписанного акта из дела по этому договору.";
    private sealed record TerminationSignatureTarget(int? ClientId, int? LegalEntityId, int? ConfirmationCaseId, Guid DraftVersion, DateTime? CompletedAtUtc);

    [HttpGet("{id:int}/termination-reconciliation/versions/{versionId:guid}/signature-cases")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<ActionResult<ContractTerminationCasesDto>> GetTerminationReconciliationSignatureCases(
        int id, Guid versionId, [FromQuery] Guid draftId, [FromQuery] string? search, CancellationToken ct, [FromQuery] int page = 1)
    {
        if (!ModelState.IsValid) return ValidationProblem(ModelState);
        var access = await ReadTerminationSignatureCaseAccessAsync(write: true, ct);
        if (access is null) return Forbid();
        var (target, error) = await FindTerminationSignatureTargetAsync(id, draftId, versionId, ct);
        if (target is null) return error ?? NotFound();
        if (await CheckOpenTerminationSignatureDraftAsync(id, target, target.DraftVersion, ct) is { } closed) return closed;
        search = search?.Trim();
        if (search is { Length: > 200 }) return BadRequest(new { message = "Уточните поиск по делу." });

        var cases = QueryTerminationSignatureCases(id, target, access);
        if (!string.IsNullOrEmpty(search))
            cases = cases.Where(item => item.Title.Contains(search) || item.CaseNumber != null && item.CaseNumber.Contains(search));
        const int pageSize = 30;
        var rows = await cases.OrderByDescending(item => item.Id == target.ConfirmationCaseId).ThenByDescending(item => item.Id)
            .Skip((Math.Clamp(page, 1, 100_000) - 1) * pageSize).Take(pageSize + 1)
            .Select(item => new ContractTerminationCaseDto(item.Id, item.Title, item.CaseNumber, true)).ToArrayAsync(ct);
        return Ok(new ContractTerminationCasesDto(rows.Take(pageSize).ToArray(), rows.Length > pageSize));
    }

    [HttpPost("{id:int}/termination-reconciliation/versions/{versionId:guid}/signature")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<ActionResult<ContractTerminationReconciliationSignatureDto>> RecordTerminationReconciliationSignature(
        int id, Guid versionId, [FromBody] RecordContractTerminationReconciliationSignature request, CancellationToken ct)
    {
        if (!ModelState.IsValid) return ValidationProblem(ModelState);
        if (!request.ConfirmedSigned || request.DraftId == Guid.Empty || request.DraftVersion == Guid.Empty
            || request.CaseId <= 0 || request.DocumentId <= 0 || request.DocumentVersion <= 0)
            return BadRequest(new { message = "Выберите подписанный экземпляр и подтвердите подпись именно этой версии без разногласий." });
        if (User.GetUserId() is not int actorId || actorId <= 0) return Unauthorized();

        var access = await ReadTerminationSignatureCaseAccessAsync(write: true, ct);
        if (access is null) return Forbid();
        var (target, error) = await FindTerminationSignatureTargetAsync(id, request.DraftId, versionId, ct);
        if (target is null) return error ?? NotFound();
        if (await CheckOpenTerminationSignatureDraftAsync(id, target, request.DraftVersion, ct) is { } closed) return closed;

        var proof = await ReadTerminationSignedEvidenceAsync(id, target, access, request.CaseId, request.DocumentId, request.DocumentVersion, ct);
        if (proof is null || !await CaseDocumentAvailability.ExistsAsync(proof.Id, proof.StoragePath, proof.FileName, proof.ContentType,
                _caseDocumentStorage, _productStorageReader, ct))
            return Conflict(new { message = InvalidTerminationSignedAct });

        return await FinancialSourceLease.RunAsync<ContractTerminationReconciliationSignatureDto>(_db, async lease =>
        {
            await lease.AcquireTerminationDeliveryAsync(id, request.CaseId, ct);
            await lease.AcquireTerminationEvidenceAsync(request.CaseId, request.DocumentId, ct);
            var currentAccess = await ReadTerminationSignatureCaseAccessAsync(write: true, ct);
            if (currentAccess is null) return Forbid();
            var (currentTarget, changed) = await FindTerminationSignatureTargetAsync(id, request.DraftId, versionId, ct);
            if (currentTarget is null) return changed ?? NotFound();
            if (await CheckOpenTerminationSignatureDraftAsync(id, currentTarget, request.DraftVersion, ct) is { } closedNow) return closedNow;
            var currentProof = await ReadTerminationSignedEvidenceAsync(id, currentTarget, currentAccess, request.CaseId,
                request.DocumentId, request.DocumentVersion, ct);
            if (currentProof != proof) return Conflict(new { message = InvalidTerminationSignedAct });

            var existing = await _db.ContractTerminationReconciliationSignatures.AsNoTracking().SingleOrDefaultAsync(item => item.VersionId == versionId, ct);
            if (existing is not null)
            {
                if (existing.SignedDocumentId != proof.Id || existing.SignedDocumentVersion != proof.Version || existing.CaseId != proof.CaseId)
                    return Conflict(new { message = "К этой версии акта уже приложен подписанный экземпляр." });
                await lease.CommitAsync(ct);
                return Ok(new ContractTerminationReconciliationSignatureDto(DateTime.SpecifyKind(existing.RecordedAtUtc, DateTimeKind.Utc)));
            }
            if (await _db.ContractTerminationReconciliationSignatures.AsNoTracking().AnyAsync(item => item.SignedDocumentId == proof.Id, ct)
                || await _db.ContractTerminationFinalActSignatures.AsNoTracking().AnyAsync(item => item.SignedDocumentId == proof.Id, ct)
                || await _db.ClientReconciliationSignatures.AsNoTracking().AnyAsync(item => item.SignedDocumentId == proof.Id, ct)
                || await _db.ContractTerminationReconciliationDisputeProtocols.AsNoTracking().AnyAsync(item =>
                    item.SignedDocumentId == proof.Id || item.ProtocolDocumentId == proof.Id, ct))
                return Conflict(new { message = "Этот экземпляр уже приложен к другой версии акта сверки." });

            var now = DateTime.UtcNow;
            var recorded = now.AddTicks(-(now.Ticks % TimeSpan.TicksPerMicrosecond));
            _db.ContractTerminationReconciliationSignatures.Add(new ContractTerminationReconciliationSignature
            {
                VersionId = versionId,
                CaseId = proof.CaseId,
                SignedDocumentId = proof.Id,
                SignedDocumentVersion = proof.Version,
                RecordedAtUtc = recorded,
                RecordedByUserId = actorId,
            });
            _db.ObjectAuditEvents.Add(new ObjectAuditEvent
            {
                ObjectType = "contract",
                ObjectId = id,
                Action = "TERMINATION_ACT_SIGNED",
                Description = "Приложен подписанный экземпляр акта сверки при расторжении.",
                ActorUserId = actorId,
                ActorUserName = User.GetDisplayName(),
                CreatedAt = recorded,
                MetadataJson = JsonSerializer.Serialize(new { VersionId = versionId, request.DraftId, proof.CaseId, DocumentId = proof.Id, DocumentVersion = proof.Version }),
            });
            await _db.SaveChangesAsync(ct);
            await TerminationReconciliationSignatureTasks.CompleteAsync(_db, versionId, recorded, signed: true, ct);
            await lease.CommitAsync(ct);
            return Ok(new ContractTerminationReconciliationSignatureDto(recorded));
        }, ct);
    }

    [HttpGet("{id:int}/termination-reconciliation/versions/{versionId:guid}/signature")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<ActionResult<ContractTerminationConfirmationDto>> GetTerminationReconciliationSignature(
        int id, Guid versionId, [FromQuery] Guid draftId, CancellationToken ct)
    {
        if (!ModelState.IsValid) return ValidationProblem(ModelState);
        var access = await ReadTerminationSignatureCaseAccessAsync(write: false, ct);
        if (access is null) return Forbid();
        var (target, error) = await FindTerminationSignatureTargetAsync(id, draftId, versionId, ct);
        if (target is null) return error ?? NotFound();
        var proof = await ReadRecordedTerminationSignedEvidenceAsync(id, versionId, target, access, ct);
        return proof is null ? NotFound() : Ok(proof.ToDto());
    }

    private async Task<TerminationEvidence?> ReadRecordedTerminationSignedEvidenceAsync(
        int id, Guid versionId, TerminationSignatureTarget target, DataVisibilityAccess access, CancellationToken ct)
    {
        var signature = await _db.ContractTerminationReconciliationSignatures.AsNoTracking().SingleOrDefaultAsync(item => item.VersionId == versionId, ct);
        return signature is null ? null
            : await ReadTerminationSignedEvidenceAsync(id, target, access, signature.CaseId, signature.SignedDocumentId,
                signature.SignedDocumentVersion, ct, requireCurrentLink: false);
    }

    private Task<bool> HasTerminationReconciliationSignatureAsync(Guid versionId, CancellationToken ct)
        => _db.ContractTerminationReconciliationSignatures.AsNoTracking().AnyAsync(item => item.VersionId == versionId, ct);

    private async Task<DataVisibilityAccess?> ReadTerminationSignatureCaseAccessAsync(bool write, CancellationToken ct)
    {
        if (write && await RequireSectionPermissionAsync(RolePermissionCatalog.Acts, permission => permission.CanEdit, ct) is not null)
            return null;
        var access = await _db.ResolveSectionAccessAsync(User, RolePermissionCatalog.Cases, ct, requireApprovedUser: true);
        return access?.Permission?.CanView == true && (!write || access.Permission.CanEdit) ? access.Visibility : null;
    }

    private async Task<(TerminationSignatureTarget? Target, ActionResult? Error)> FindTerminationSignatureTargetAsync(
        int id, Guid draftId, Guid versionId, CancellationToken ct)
    {
        var (scope, error) = await ScopeTerminationReconciliationVersionsAsync(id, draftId, ct);
        if (error is not null) return (null, error);
        var target = await scope!.Where(item => item.Id == versionId)
            .Select(item => new TerminationSignatureTarget(item.ClientId, item.LegalEntityId, item.Process.ConfirmationCaseId,
                item.Process.Version, item.Process.CompletedAtUtc)).SingleOrDefaultAsync(ct);
        return target is null ? (null, NotFound()) : (target, null);
    }

    private async Task<ActionResult?> CheckOpenTerminationSignatureDraftAsync(
        int id, TerminationSignatureTarget target, Guid expectedDraftVersion, CancellationToken ct)
    {
        if (target.DraftVersion != expectedDraftVersion) return Conflict(new { message = TerminationDraftChanged });
        if (target.CompletedAtUtc.HasValue || !await _db.Contracts.AsNoTracking().AnyAsync(item => item.Id == id
            && item.Status != ContractStatus.Terminated && item.Status != ContractStatus.Cancelled, ct))
            return Conflict(new { message = "Договор уже закрыт." });
        return null;
    }

    private IQueryable<ClientCase> QueryTerminationSignatureCases(
        int id, TerminationSignatureTarget target, DataVisibilityAccess access, bool requireCurrentLink = true)
    {
        var ownedCases = _db.ClientCases.AsNoTracking().ApplyClientCaseVisibility(access)
            .Where(item => item.ClientId == target.ClientId && item.LegalEntityId == target.LegalEntityId);
        return requireCurrentLink
            ? ownedCases.Where(item => item.Id == target.ConfirmationCaseId || item.ClientCaseContracts.Any(link => link.ContractId == id))
            : ownedCases;
    }

    private Task<TerminationEvidence?> ReadTerminationSignedEvidenceAsync(int id, TerminationSignatureTarget target,
        DataVisibilityAccess access, int caseId, int documentId, int documentVersion, CancellationToken ct, bool requireCurrentLink = true)
        => (from document in _db.ClientCaseDocuments.AsNoTracking()
            join item in QueryTerminationSignatureCases(id, target, access, requireCurrentLink) on document.ClientCaseId equals item.Id
            where item.Id == caseId && document.Id == documentId && document.Version == documentVersion && document.SizeBytes > 0
                && (document.ContentType == "application/pdf" || document.ContentType == "image/png"
                    || document.ContentType == "image/jpeg" || document.ContentType == "image/tiff")
            select new TerminationEvidence(document.Id, item.Id, item.Title, document.OriginalFileName,
                document.Version, document.StoragePath, document.ContentType, document.SizeBytes)).SingleOrDefaultAsync(ct);
}
