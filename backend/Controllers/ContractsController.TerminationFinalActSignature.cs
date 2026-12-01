using System.Globalization;
using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.AspNetCore.DataProtection;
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
    private const string FinalSignatureChanged = "Итоговый акт изменился. Сверьте расчёт и заново откройте прикрепление подписи.";
    private sealed record FinalSignatureReview(Guid ProcessId, int CompanyId, int? ClientId, int? LegalEntityId, int? ConfirmationCaseId, string ContentSha256)
    {
        public TerminationSignatureTarget ToTarget() => new(ClientId, LegalEntityId, ConfirmationCaseId, Guid.Empty, null);
    }

    private ITimeLimitedDataProtector FinalSignatureProtector(int id)
        => TerminationActorProtector().CreateProtector("termination-final-signature.v1", id.ToString(CultureInfo.InvariantCulture))
            .ToTimeLimitedDataProtector();

    [HttpGet("{id:int}/termination-final-act/signature")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<ActionResult<ContractTerminationFinalActSignatureDto>> GetTerminationFinalActSignature(int id, CancellationToken ct)
    {
        var access = await ReadTerminationSignatureCaseAccessAsync(write: false, ct);
        if (access is null) return Forbid();
        var visibility = await ResolveContractsVisibilityAsync(ct);
        if (visibility is null) return MissingContractsVisibilityResult();
        if (!await _db.Contracts.AsNoTracking().ApplyContractVisibility(visibility).AnyAsync(item => item.Id == id, ct))
            return NotFound();
        return await FinancialSourceLease.RunAsync<ContractTerminationFinalActSignatureDto>(_db, async lease =>
        {
            await lease.AcquireTerminationDeliveryAsync(id, null, ct);
            var signed = await _db.ContractTerminationFinalActSignatures.AsNoTracking()
                .SingleOrDefaultAsync(item => item.Process.ContractId == id, ct);
            if (signed is not null)
            {
                var stored = await ReadFinalSignatureDtoAsync(id, signed, access, ct);
                if (stored.Result is null) await lease.CommitAsync(ct);
                return stored.Result is { } blocked ? blocked : Ok(stored.Value);
            }
            var final = await ReadFinalActSourceAsync(lease, id, ct);
            if (final.Result is { } error) return error;
            var review = await PrepareFinalSignatureAsync(final.Value!, ct);
            if (review.Result is { } unavailable) return unavailable;
            var period = final.Value!.Reconciliation.Preview;
            var canRecord = await ReadTerminationSignatureCaseAccessAsync(write: true, ct) is not null
                && await CheckTerminationWriteAccessAsync(id, ct) is null;
            var token = canRecord
                ? FinalSignatureProtector(id).Protect(JsonSerializer.Serialize(review.Value), TimeSpan.FromMinutes(30)) : null;
            await lease.CommitAsync(ct);
            return Ok(new ContractTerminationFinalActSignatureDto(token, period.From, period.Through));
        }, ct);
    }

    [HttpGet("{id:int}/termination-final-act/signature-cases")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<ActionResult<ContractTerminationCasesDto>> GetTerminationFinalActSignatureCases(int id,
        [FromQuery] string reviewVersion, [FromQuery] string? search, CancellationToken ct, [FromQuery] int page = 1)
    {
        if (!ModelState.IsValid) return ValidationProblem(ModelState);
        if (await CheckTerminationWriteAccessAsync(id, ct) is { } denied) return denied;
        var access = await ReadTerminationSignatureCaseAccessAsync(write: true, ct);
        if (access is null) return Forbid();
        var review = ReadFinalSignatureReview(id, reviewVersion);
        if (review is null || !await _db.ContractTerminationProcesses.AsNoTracking()
                .AnyAsync(item => item.Id == review.ProcessId && item.ContractId == id && item.CompletedAtUtc.HasValue, ct))
            return Conflict(new { message = FinalSignatureChanged });
        if (!await CanReadFinalSignaturePartyAsync(review.CompanyId, review.ClientId, review.LegalEntityId, ct))
            return Forbid();
        search = search?.Trim();
        if (search is { Length: > 200 }) return BadRequest(new { message = "Уточните поиск по делу." });
        var cases = QueryTerminationSignatureCases(id, review.ToTarget(), access);
        if (!string.IsNullOrEmpty(search))
            cases = cases.Where(item => item.Title.Contains(search) || item.CaseNumber != null && item.CaseNumber.Contains(search));
        const int pageSize = 30;
        var rows = await cases.OrderByDescending(item => item.Id == review.ConfirmationCaseId).ThenByDescending(item => item.Id)
            .Skip((Math.Clamp(page, 1, 100_000) - 1) * pageSize).Take(pageSize + 1)
            .Select(item => new ContractTerminationCaseDto(item.Id, item.Title, item.CaseNumber, true)).ToArrayAsync(ct);
        return Ok(new ContractTerminationCasesDto(rows.Take(pageSize).ToArray(), rows.Length > pageSize));
    }

    [HttpPost("{id:int}/termination-final-act/signature")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<ActionResult<ContractTerminationFinalActSignatureDto>> RecordTerminationFinalActSignature(int id,
        [FromBody] RecordContractTerminationFinalActSignature request, CancellationToken ct)
    {
        if (!ModelState.IsValid) return ValidationProblem(ModelState);
        if (!request.ConfirmedSigned || request.CaseId <= 0 || request.DocumentId <= 0 || request.DocumentVersion <= 0)
            return BadRequest(new { message = "Приложите подписанный итоговый акт и подтвердите его версию." });
        if (User.GetUserId() is not int actor || actor <= 0) return Unauthorized();
        if (await CheckTerminationWriteAccessAsync(id, ct) is { } denied) return denied;
        var access = await ReadTerminationSignatureCaseAccessAsync(write: true, ct);
        if (access is null) return Forbid();
        var review = ReadFinalSignatureReview(id, request.ReviewVersion);
        if (review is null) return Conflict(new { message = FinalSignatureChanged });
        if (!await CanReadFinalSignaturePartyAsync(review.CompanyId, review.ClientId, review.LegalEntityId, ct))
            return Forbid();
        var proof = await ReadTerminationSignedEvidenceAsync(id, review.ToTarget(), access,
            request.CaseId, request.DocumentId, request.DocumentVersion, ct);
        if (proof is null || !await CaseDocumentAvailability.ExistsAsync(proof.Id, proof.StoragePath, proof.FileName, proof.ContentType,
                _caseDocumentStorage, _productStorageReader, ct))
            return Conflict(new { message = InvalidTerminationSignedAct });

        return await FinancialSourceLease.RunAsync<ContractTerminationFinalActSignatureDto>(_db, async lease =>
        {
            await lease.AcquireTerminationDeliveryAsync(id, null, ct);
            if (await CheckTerminationWriteAccessAsync(id, ct) is { } blocked) return blocked;
            var currentAccess = await ReadTerminationSignatureCaseAccessAsync(write: true, ct);
            if (currentAccess is null) return Forbid();
            var prior = await _db.ContractTerminationFinalActSignatures.AsNoTracking()
                .SingleOrDefaultAsync(item => item.ProcessId == review.ProcessId, ct);
            if (prior is not null)
            {
                if (prior.SignedDocumentId != proof.Id || prior.SignedDocumentVersion != proof.Version || prior.CaseId != proof.CaseId
                    || prior.ContentSha256 != review.ContentSha256)
                    return Conflict(new { message = "К итоговому акту уже приложен подписанный экземпляр." });
                var view = await ReadFinalSignatureDtoAsync(id, prior, currentAccess, ct);
                if (view.Result is { } priorBlocked) return priorBlocked;
                await lease.CommitAsync(ct);
                return Ok(view.Value);
            }
            var final = await ReadFinalActSourceAsync(lease, id, ct);
            if (final.Result is { } error) return error;
            var current = await PrepareFinalSignatureAsync(final.Value!, ct);
            if (current.Result is { } pending) return pending;
            if (current.Value != review) return Conflict(new { message = FinalSignatureChanged });

            await lease.AcquireTerminationEvidenceAsync(proof.CaseId, proof.Id, ct);
            if (await ReadTerminationSignedEvidenceAsync(id, review.ToTarget(), currentAccess, proof.CaseId, proof.Id, proof.Version, ct) != proof)
                return Conflict(new { message = InvalidTerminationSignedAct });
            if (await _db.ContractTerminationReconciliationSignatures.AsNoTracking().AnyAsync(item => item.SignedDocumentId == proof.Id, ct)
                || await _db.ClientReconciliationSignatures.AsNoTracking().AnyAsync(item => item.SignedDocumentId == proof.Id, ct)
                || await _db.ContractTerminationFinalActSignatures.AsNoTracking().AnyAsync(item => item.SignedDocumentId == proof.Id, ct)
                || await _db.ContractTerminationReconciliationDisputeProtocols.AsNoTracking().AnyAsync(item =>
                    item.SignedDocumentId == proof.Id || item.ProtocolDocumentId == proof.Id, ct))
                return Conflict(new { message = "Этот экземпляр уже приложен к другому акту сверки." });

            var now = DateTime.UtcNow;
            var signed = new ContractTerminationFinalActSignature
            {
                ProcessId = review.ProcessId,
                CompanyId = review.CompanyId,
                ClientId = review.ClientId,
                LegalEntityId = review.LegalEntityId,
                ContentSha256 = review.ContentSha256,
                CaseId = proof.CaseId,
                SignedDocumentId = proof.Id,
                SignedDocumentVersion = proof.Version,
                RecordedAtUtc = now.AddTicks(-(now.Ticks % TimeSpan.TicksPerMicrosecond)),
                RecordedByUserId = actor,
            };
            var contract = await _db.Contracts.AsNoTracking().SingleAsync(item => item.Id == id, ct);
            signed.ReviewTask = await TerminationReconciliationSignatureTasks.RecordFinalActSignatureAsync(
                _db, contract, signed, final.Value!.FollowUpTaskId, signed.RecordedAtUtc, ct);
            await TerminationFinalActTasks.CompleteSendEscalationAsync(
                _db, signed.ProcessId, "Приложен подписанный итоговый акт сверки.", signed.RecordedAtUtc, ct);
            _db.ContractTerminationFinalActSignatures.Add(signed);
            await _db.SaveChangesAsync(ct);
            _db.ObjectAuditEvents.Add(new ObjectAuditEvent
            {
                ObjectType = "contract",
                ObjectId = id,
                Action = "TERM_FINAL_ACT_SIGNED",
                Description = "Приложен подписанный итоговый акт сверки.",
                ActorUserId = actor,
                ActorUserName = User.GetDisplayName(),
                CreatedAt = signed.RecordedAtUtc,
                MetadataJson = JsonSerializer.Serialize(new
                {
                    signed.ProcessId,
                    signed.ContentSha256,
                    proof.CaseId,
                    DocumentId = proof.Id,
                    DocumentVersion = proof.Version,
                    signed.ReviewTaskId,
                }),
            });
            await _db.SaveChangesAsync(ct);
            var saved = await ReadFinalSignatureDtoAsync(id, signed, currentAccess, ct);
            if (saved.Result is { } rejected) return rejected;
            await lease.CommitAsync(ct);
            return Ok(saved.Value);
        }, ct);
    }

    private async Task<ActionResult<FinalSignatureReview>> PrepareFinalSignatureAsync(FinalActSource source, CancellationToken ct)
    {
        if (source.Reconciliation.Preview.Balance != 0m)
            return Conflict(new { message = "Итоговый акт можно подписать после завершения расчётов." });
        var fingerprint = HashReconciliationPreview(source.Reconciliation);
        var delivery = await _db.ContractTerminationFinalActDeliveries.AsNoTracking()
            .Where(item => item.ProcessId == source.ProcessId)
            .Select(item => new { item.State, item.RequestedAtUtc, item.ContentSha256 }).SingleOrDefaultAsync(ct);
        if (delivery is not null && delivery.State != ContractTerminationReconciliationEmail.Unavailable)
        {
            if (delivery.ContentSha256 != fingerprint) return Conflict(new { message = FinalSignatureChanged });
            if (delivery.State == ContractTerminationReconciliationEmail.Sending
                && DateTime.UtcNow <= delivery.RequestedAtUtc.Add(ReconciliationSendTimeout + ReconciliationReceiptTimeout))
                return Conflict(new { message = "Дождитесь окончания отправки итогового акта." });
        }
        var confirmationCaseId = await _db.ContractTerminationProcesses.AsNoTracking()
            .Where(item => item.Id == source.ProcessId).Select(item => item.ConfirmationCaseId).SingleAsync(ct);
        return new FinalSignatureReview(source.ProcessId, source.Reconciliation.CompanyId, source.Reconciliation.ClientId,
            source.Reconciliation.LegalEntityId, confirmationCaseId, fingerprint);
    }

    private FinalSignatureReview? ReadFinalSignatureReview(int id, string? token)
    {
        if (token is not { Length: > 0 and <= 4096 }) return null;
        try { return JsonSerializer.Deserialize<FinalSignatureReview>(FinalSignatureProtector(id).Unprotect(token)); }
        catch (Exception error) when (error is CryptographicException or JsonException) { return null; }
    }

    private async Task<ActionResult<ContractTerminationFinalActSignatureDto>> ReadFinalSignatureDtoAsync(
        int id, ContractTerminationFinalActSignature signed, DataVisibilityAccess access, CancellationToken ct)
    {
        if (!await CanReadFinalSignaturePartyAsync(signed.CompanyId, signed.ClientId, signed.LegalEntityId, ct)) return Forbid();
        var proof = await ReadArchivedFinalSignatureEvidenceAsync(id, signed, access, ct);
        var taskAccess = signed.ReviewTaskId is not null
            ? await _db.ResolveDataVisibilityAsync(User, RolePermissionCatalog.Tasks, ct) : null;
        var visibleTaskId = taskAccess is not null && await _db.TaskJournalItems.AsNoTracking().ApplyTaskVisibility(taskAccess, _db)
            .AnyAsync(item => item.Id == signed.ReviewTaskId, ct) ? signed.ReviewTaskId : null;
        return new ContractTerminationFinalActSignatureDto(SignedAtUtc: DateTime.SpecifyKind(signed.RecordedAtUtc, DateTimeKind.Utc),
            Document: proof?.ToDto(), ManagerAssigned: signed.ReviewTaskId.HasValue, ReviewTaskId: visibleTaskId);
    }

    private Task<TerminationEvidence?> ReadArchivedFinalSignatureEvidenceAsync(int id,
        ContractTerminationFinalActSignature signed, DataVisibilityAccess access, CancellationToken ct)
        => ReadTerminationSignedEvidenceAsync(id,
            new TerminationSignatureTarget(signed.ClientId, signed.LegalEntityId, null, Guid.Empty, null),
            access, signed.CaseId, signed.SignedDocumentId, signed.SignedDocumentVersion, ct, requireCurrentLink: false);

    private async Task<bool> CanReadFinalSignaturePartyAsync(int companyId, int? clientId, int? legalEntityId, CancellationToken ct)
    {
        var money = await ResolveTerminationReconciliationAccessAsync(ct);
        if (money?.AllowedCompanyIds.Contains(companyId) != true) return false;
        var access = await _db.ResolveDataVisibilityAsync(User,
            clientId.HasValue ? RolePermissionCatalog.Clients : RolePermissionCatalog.LegalEntities, ct);
        if (access is null) return false;
        return clientId.HasValue
            ? await _db.Clients.AsNoTracking().ApplyClientVisibility(access).AnyAsync(item => item.Id == clientId, ct)
            : await _db.LegalEntities.AsNoTracking().ApplyLegalEntityVisibility(access).AnyAsync(item => item.Id == legalEntityId, ct);
    }
}
