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

public partial class ClientsController
{
    private sealed record ReconciliationSignatureTarget(int ReceiptId, int BasisDocumentId, int? CaseId);
    private sealed record ReconciliationSignedDocument(int Id, int CaseId, int Version, string FileName,
        string StoragePath, string ContentType, long SizeBytes);

    private Task<ReconciliationSignatureTarget?> FindReconciliationSignatureTargetAsync(
        int id, Guid versionId, int companyId, int contractId, ReconciliationScope scope, CancellationToken ct)
        => (from version in QueryReconciliationVersions(id, companyId, contractId, scope)
            join receipt in QueryReconciliationReceipts(id, companyId, scope) on version.ReceiptId equals receipt.Id
            where version.Id == versionId && receipt.RefundId == version.RefundId
            select new ReconciliationSignatureTarget(receipt.Id, receipt.BasisDocumentId, receipt.CaseId)).SingleOrDefaultAsync(ct);

    private IQueryable<ClientCase> QueryReconciliationSignatureCases(
        int clientId, int contractId, ReconciliationSignatureTarget target, DataVisibilityAccess access)
        => _db.ClientCases.AsNoTracking().ApplyClientCaseVisibility(access)
            .Where(item => item.ClientId == clientId && item.LegalEntityId == null
                && (item.Id == target.CaseId || item.ClientCaseContracts.Any(link => link.ContractId == contractId)));

    private async Task<ActionResult<ContractTerminationCasesDto>> ReadReconciliationSignatureCasesAsync(
        int id, Guid versionId, int companyId, int contractId, string? search, int page, CancellationToken ct)
    {
        var (scope, error) = await FindReconciliationVersionScopeAsync(id, companyId, contractId, write: true, ct);
        if (error is not null) return error;
        var access = await _db.ResolveSectionAccessAsync(User, RolePermissionCatalog.Cases, ct, requireApprovedUser: true);
        if (access?.Permission is not { CanView: true, CanEdit: true }) return Forbid();
        var target = await FindReconciliationSignatureTargetAsync(id, versionId, companyId, contractId, scope!, ct);
        if (target is null) return NotFound();
        var cases = QueryReconciliationSignatureCases(id, contractId, target, access.Visibility);
        search = search?.Trim();
        if (search is { Length: > 200 }) return BadRequest(new { message = "Уточните поиск по делу." });
        if (!string.IsNullOrEmpty(search))
            cases = cases.Where(item => item.Title.Contains(search) || item.CaseNumber != null && item.CaseNumber.Contains(search));
        const int pageSize = 30;
        var rows = await cases.OrderByDescending(item => item.Id == target.CaseId).ThenByDescending(item => item.Id)
            .Skip((Math.Clamp(page, 1, 100_000) - 1) * pageSize).Take(pageSize + 1)
            .Select(item => new ContractTerminationCaseDto(item.Id, item.Title, item.CaseNumber, true)).ToListAsync(ct);
        return Ok(new ContractTerminationCasesDto(rows.Take(pageSize).ToArray(), rows.Count > pageSize));
    }

    private async Task<ActionResult<ClientReconciliationSignatureDto>> RecordReconciliationSignatureAsync(
        int id, Guid versionId, RecordClientReconciliationSignature request,
        ICaseDocumentStorage localStorage, IProductStorageReader? productStorage, CancellationToken ct)
    {
        if (!request.ConfirmedSigned || request.CaseId <= 0 || request.DocumentId <= 0 || request.DocumentVersion <= 0)
            return BadRequest(new { message = "Выберите подписанный экземпляр и подтвердите, что клиент подписал эту версию без разногласий." });
        var (scope, error) = await FindReconciliationVersionScopeAsync(id, request.CompanyId, request.ContractId, write: true, ct);
        if (error is not null) return error;
        var target = await FindReconciliationSignatureTargetAsync(id, versionId, request.CompanyId, request.ContractId, scope!, ct);
        if (target is null) return NotFound();
        var (evidence, documentError) = await ReadReconciliationSignedDocumentAsync(id, request, target, ct);
        if (documentError is not null) return documentError;
        if (evidence is null || !await CaseDocumentAvailability.ExistsAsync(evidence.Id, evidence.StoragePath, evidence.FileName,
                evidence.ContentType, localStorage, productStorage, ct))
            return Conflict(new { message = "Файл подписанного акта сейчас недоступен. Проверьте документы дела." });

        return await FinancialSourceLease.RunAsync<ClientReconciliationSignatureDto>(_db, async lease =>
        {
            await lease.AcquireTerminationDeliveryAsync(request.ContractId, request.CaseId, ct);
            await lease.AcquireTerminationEvidenceAsync(request.CaseId, request.DocumentId, ct);
            var (currentScope, accessChanged) = await FindReconciliationVersionScopeAsync(id, request.CompanyId, request.ContractId, write: true, ct);
            if (accessChanged is not null) return accessChanged;
            var currentTarget = await FindReconciliationSignatureTargetAsync(id, versionId, request.CompanyId, request.ContractId, currentScope!, ct);
            if (currentTarget is null) return NotFound();
            var (currentEvidence, evidenceError) = await ReadReconciliationSignedDocumentAsync(id, request, currentTarget, ct);
            if (evidenceError is not null) return evidenceError;
            if (currentEvidence != evidence) return Conflict(new { message = "Версия файла изменилась. Заново выберите подписанный акт." });

            var signature = await _db.ClientReconciliationSignatures.Include(item => item.Task)
                .SingleOrDefaultAsync(item => item.VersionId == versionId, ct);
            if (signature?.SignedDocumentId.HasValue == true)
            {
                if (signature.SignedDocumentId == request.DocumentId && signature.SignedDocumentVersion == request.DocumentVersion)
                    return Ok(ToReconciliationSignatureDto(signature, request.CaseId));
                return Conflict(new { message = "К этой версии уже приложен подписанный экземпляр." });
            }
            if (await _db.ClientReconciliationSignatures.AsNoTracking().AnyAsync(item => item.SignedDocumentId == request.DocumentId, ct)
                || await _db.ContractTerminationReconciliationSignatures.AsNoTracking().AnyAsync(item => item.SignedDocumentId == request.DocumentId, ct)
                || await _db.ContractTerminationFinalActSignatures.AsNoTracking().AnyAsync(item => item.SignedDocumentId == request.DocumentId, ct)
                || await _db.ContractTerminationReconciliationDisputeProtocols.AsNoTracking().AnyAsync(item =>
                    item.SignedDocumentId == request.DocumentId || item.ProtocolDocumentId == request.DocumentId, ct))
                return Conflict(new { message = "Этот экземпляр уже приложен к другой версии акта сверки." });
            if (signature is null)
            {
                signature = new ClientReconciliationSignature { VersionId = versionId };
                _db.ClientReconciliationSignatures.Add(signature);
            }
            var now = DateTime.UtcNow;
            signature.SignedDocumentId = evidence.Id;
            signature.SignedDocumentVersion = evidence.Version;
            signature.RecordedByUserId = currentScope!.Client.Visibility.UserId;
            signature.RecordedAtUtc = now;
            await ReconciliationSignatureTasks.CloseTasksAsync(_db, signature.TaskId, signature.EscalationTaskId, now, ct);
            _db.ObjectAuditEvents.Add(new ObjectAuditEvent
            {
                ObjectType = "moneyOperation",
                ObjectId = currentTarget.ReceiptId,
                Action = "RECONCILIATION_SIGNED",
                Description = ReconciliationSignatureTasks.SignedResult,
                ActorUserId = signature.RecordedByUserId,
                ActorUserName = User.GetDisplayName(),
                CreatedAt = now,
                MetadataJson = JsonSerializer.Serialize(new { versionId, DocumentId = evidence.Id, evidence.Version, evidence.CaseId, signature.TaskId }),
            });
            await _db.SaveChangesAsync(ct);
            await lease.CommitAsync(ct);
            return Ok(ToReconciliationSignatureDto(signature, evidence.CaseId));
        }, ct);
    }

    private async Task<(ReconciliationSignedDocument? Document, ActionResult? Error)> ReadReconciliationSignedDocumentAsync(
        int id, RecordClientReconciliationSignature request, ReconciliationSignatureTarget target, CancellationToken ct)
    {
        var access = await _db.ResolveSectionAccessAsync(User, RolePermissionCatalog.Cases, ct, requireApprovedUser: true);
        if (access?.Permission is not { CanView: true, CanEdit: true }) return (null, Forbid());
        var cases = QueryReconciliationSignatureCases(id, request.ContractId, target, access.Visibility);
        var evidence = await (from document in _db.ClientCaseDocuments.AsNoTracking()
                              join item in cases on document.ClientCaseId equals item.Id
                              where item.Id == request.CaseId && document.Id == request.DocumentId && document.Id != target.BasisDocumentId
                                  && document.Version == request.DocumentVersion && document.SizeBytes > 0
                                  && (document.ContentType == "application/pdf" || document.ContentType == "image/png"
                                      || document.ContentType == "image/jpeg" || document.ContentType == "image/tiff")
                              select new ReconciliationSignedDocument(document.Id, item.Id, document.Version, document.OriginalFileName,
                                  document.StoragePath, document.ContentType, document.SizeBytes)).SingleOrDefaultAsync(ct);
        return evidence is null
            ? (null, Conflict(new { message = "Выберите PDF или скан подписанного акта из дела по этому договору." }))
            : (evidence, null);
    }

    private static ClientReconciliationSignatureDto ToReconciliationSignatureDto(ClientReconciliationSignature signature, int? caseId)
        => NormalizeReconciliationSignature(new(signature.TaskId, signature.Task?.DueAt, signature.SignedDocumentId,
            signature.SignedDocumentVersion, caseId, signature.RecordedAtUtc, signature.EscalatedAtUtc));

    private static ClientReconciliationSignatureDto NormalizeReconciliationSignature(ClientReconciliationSignatureDto signature)
        => signature with
        {
            DueAtUtc = signature.DueAtUtc is DateTime due ? DateTime.SpecifyKind(due, DateTimeKind.Utc) : null,
            RecordedAtUtc = signature.RecordedAtUtc is DateTime recorded ? DateTime.SpecifyKind(recorded, DateTimeKind.Utc) : null,
            EscalatedAtUtc = signature.EscalatedAtUtc is DateTime escalated ? DateTime.SpecifyKind(escalated, DateTimeKind.Utc) : null,
        };
}
