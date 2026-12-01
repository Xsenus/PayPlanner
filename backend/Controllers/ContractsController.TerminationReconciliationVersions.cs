using System.Linq.Expressions;
using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services.Clients;
using PayPlanner.Api.Services.Invoices;

namespace PayPlanner.Api.Controllers;

public partial class ContractsController
{
    private const string ReconciliationPreviewChanged = "Расчёт сверки изменился. Рассчитайте акт заново перед сохранением PDF.";
    private const string ReconciliationPdfUnavailable = "Не удалось сформировать PDF акта сверки. Повторите сохранение позже.";

    private static readonly Expression<Func<ContractTerminationReconciliationVersion, ContractTerminationReconciliationVersionDto>>
        TerminationReconciliationVersionProjection = version => new(version.Id, version.PeriodFrom, version.PeriodTo, version.PreparedAtUtc,
            version.EmailDelivery == null ? null : new ClientReconciliationEmailDeliveryDto(version.EmailDelivery.State, version.EmailDelivery.Recipient,
                version.EmailDelivery.RequestedAtUtc, version.EmailDelivery.CheckedAtUtc),
            version.Signature != null ? version.Signature.RecordedAtUtc : null,
            version.Objection != null ? new ContractTerminationReconciliationObjectionDto(version.Objection.Details, version.Objection.RecordedAtUtc,
                version.Objection.ResolvedAtUtc, version.Objection.ResolutionVersionId, version.Objection.EscalatedAtUtc,
                version.Objection.Rejection != null ? version.Objection.Rejection.RecordedAtUtc : null,
                version.Objection.DisputedAmount, version.Objection.Protocol != null ? version.Objection.Protocol.RecordedAtUtc : null) : null,
            version.EmailDelivery != null && version.EmailDelivery.State == ContractTerminationReconciliationEmail.Sent
                && version.EmailDelivery.CheckedAtUtc.HasValue
                ? new ContractTerminationSignatureFollowUpDto(version.EmailDelivery.SignatureDueAtUtc, version.EmailDelivery.EscalatedAtUtc, false)
                : null);

    private sealed record ReconciliationVersionPreparation(
        ReconciliationPreviewSource Source, ContractTerminationReconciliationVersionDto? Existing);

    private IDataProtector ReconciliationPreviewProtector() => TerminationActorProtector().CreateProtector("ReconciliationPreview");

    private static string HashReconciliationPreview(ReconciliationPreviewSource source)
        => Convert.ToHexString(SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(source)));

    [HttpPost("{id:int}/termination-reconciliation/versions")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<ActionResult<ContractTerminationReconciliationVersionDto>> SaveTerminationReconciliationVersion(
        int id, [FromBody] SaveContractTerminationReconciliationVersionRequest request,
        [FromServices] IInvoiceDocumentPdfService pdf, CancellationToken ct)
    {
        if (!ModelState.IsValid) return ValidationProblem(ModelState);
        if (!request.Reviewed || request.Date == default || request.DraftId == Guid.Empty || request.DraftVersion == Guid.Empty)
            return BadRequest(new { message = "Сохраните черновик с датой расторжения и подтвердите расчёт акта сверки." });
        if (request.ReviewVersion is not { Length: > 0 and <= 1024 })
            return Conflict(new { message = ReconciliationPreviewChanged });
        if (User.GetUserId() is not int actorId || actorId <= 0) return Unauthorized();
        if (await CheckTerminationWriteAccessAsync(id, ct) is { } denied) return denied;

        string reviewed;
        try { reviewed = ReconciliationPreviewProtector().Unprotect(request.ReviewVersion); }
        catch (CryptographicException) { return Conflict(new { message = ReconciliationPreviewChanged }); }

        var candidate = await FinancialSourceLease.RunAsync<ReconciliationVersionPreparation>(_db, async lease =>
        {
            var result = await PrepareTerminationReconciliationVersionAsync(lease, id, request, reviewed, ct);
            if (result.Result is null) await lease.CommitAsync(ct);
            return result;
        }, ct);
        if (candidate.Result is { } candidateError) return candidateError;
        if (candidate.Value!.Existing is { } existing) return Ok(NormalizeTerminationReconciliationVersion(existing));

        byte[] bytes;
        try
        {
            var source = candidate.Value.Source;
            bytes = await pdf.RenderAsync(ReviewedReconciliationAct.RenderTermination(source.Preview, source.ContractNumber), ct);
        }
        catch (InvalidOperationException) when (!ct.IsCancellationRequested)
        {
            return StatusCode(503, new { message = ReconciliationPdfUnavailable });
        }
        if (bytes.Length > ReviewedReconciliationAct.MaxPdfBytes || !bytes.AsSpan().StartsWith("%PDF-"u8))
            return StatusCode(503, new { message = ReconciliationPdfUnavailable });

        return await FinancialSourceLease.RunAsync<ContractTerminationReconciliationVersionDto>(_db, async lease =>
        {
            var current = await PrepareTerminationReconciliationVersionAsync(lease, id, request, reviewed, ct);
            if (current.Result is { } error) return error;
            if (current.Value!.Existing is { } replay)
            {
                await lease.CommitAsync(ct);
                return Ok(NormalizeTerminationReconciliationVersion(replay));
            }

            var source = current.Value.Source;
            var now = DateTime.UtcNow;
            var version = new ContractTerminationReconciliationVersion
            {
                Id = Guid.NewGuid(),
                ProcessId = request.DraftId,
                CompanyId = source.CompanyId,
                ClientId = source.ClientId,
                LegalEntityId = source.LegalEntityId,
                PeriodFrom = source.Preview.From,
                PeriodTo = source.Preview.Through,
                ContentSha256 = reviewed,
                SnapshotJson = JsonSerializer.Serialize(source),
                Pdf = bytes,
                PreparedByUserId = actorId,
                PreparedAtUtc = now.AddTicks(-(now.Ticks % TimeSpan.TicksPerMicrosecond)),
            };
            _db.AddRange(version, new ObjectAuditEvent
            {
                ObjectType = "contract",
                ObjectId = id,
                Action = "TERMINATION_ACT_VERSION_SAVED",
                Description = "Сохранена проверенная версия предварительного акта сверки.",
                ActorUserId = actorId,
                ActorUserName = User.GetDisplayName(),
                CreatedAt = version.PreparedAtUtc,
                MetadataJson = JsonSerializer.Serialize(new { version.Id, version.ProcessId, version.PeriodFrom, version.PeriodTo }),
            });
            await _db.SaveChangesAsync(ct);
            await lease.CommitAsync(ct);
            return Ok(new ContractTerminationReconciliationVersionDto(version.Id, version.PeriodFrom, version.PeriodTo, version.PreparedAtUtc));
        }, ct);
    }

    private async Task<ActionResult<ReconciliationVersionPreparation>> PrepareTerminationReconciliationVersionAsync(
        FinancialSourceLease lease, int id, SaveContractTerminationReconciliationVersionRequest request, string reviewed, CancellationToken ct)
    {
        await lease.AcquireContractTerminationAsync(id, ct);
        if (await RequireSectionPermissionAsync(RolePermissionCatalog.Contracts, permission => permission.CanEdit, ct) is { } forbidden)
            return forbidden;
        var contract = await LoadEditableContractDetailAsync(id, ct);
        if (contract is null) return NotFound();
        if (IsTerminationClosed(contract)) return Conflict(new { message = "Договор уже закрыт." });
        var draft = await ActiveTerminationDrafts(id).AsNoTracking().SingleOrDefaultAsync(ct);
        if (HasActiveWorkDispute(draft)) return Conflict(new { message = ActiveWorkDispute });
        if (!MatchesTerminationDraft(draft, request.DraftId, request.DraftVersion)
            || draft?.TerminationDate is not DateTime date || DateOnly.FromDateTime(date) != request.Date)
            return Conflict(new { message = "Сохраните черновик с выбранной датой расторжения и пересчитайте акт." });

        var result = await CalculateTerminationReconciliationAsync(contract, request.Date, ct);
        if (result.Result is { } error) return error;
        var source = result.Value!;
        if (!string.Equals(HashReconciliationPreview(source), reviewed, StringComparison.Ordinal))
            return Conflict(new { message = ReconciliationPreviewChanged });
        var existing = await _db.ContractTerminationReconciliationVersions.AsNoTracking()
            .Where(item => item.ProcessId == request.DraftId && item.ContentSha256 == reviewed)
            .Select(TerminationReconciliationVersionProjection).SingleOrDefaultAsync(ct);
        return new ReconciliationVersionPreparation(source, existing);
    }

    [HttpGet("{id:int}/termination-reconciliation/versions")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<ActionResult<ContractTerminationReconciliationVersionsDto>> GetTerminationReconciliationVersions(
        int id, [FromQuery] Guid draftId, CancellationToken ct, [FromQuery] int page = 1)
    {
        if (!ModelState.IsValid) return ValidationProblem(ModelState);
        var (query, error) = await ScopeTerminationReconciliationVersionsAsync(id, draftId, ct);
        if (error is not null) return error;
        const int pageSize = 30;
        var rows = await query!.OrderByDescending(item => item.PreparedAtUtc).ThenByDescending(item => item.Id)
            .Skip((Math.Clamp(page, 1, 100_000) - 1) * pageSize).Take(pageSize + 1)
            .Select(TerminationReconciliationVersionProjection).ToArrayAsync(ct);
        var sentIds = rows.Take(pageSize).Where(item => item.SignatureFollowUp != null && item.SignatureRecordedAtUtc == null && item.Objection == null)
            .Select(item => item.Id).ToArray();
        var waiting = sentIds.Length == 0 ? [] : await TerminationReconciliationSignatureTasks.Waiting(_db).AsNoTracking()
            .Where(item => sentIds.Contains(item.VersionId)).Select(item => item.VersionId).ToHashSetAsync(ct);
        return Ok(new ContractTerminationReconciliationVersionsDto(
            rows.Take(pageSize).Select(item => NormalizeTerminationReconciliationVersion(waiting.Contains(item.Id) && item.SignatureFollowUp is { } followUp
                ? item with { SignatureFollowUp = followUp with { Waiting = true } } : item)).ToArray(), rows.Length > pageSize));
    }

    [HttpGet("{id:int}/termination-reconciliation/versions/{versionId:guid}/pdf")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<IActionResult> DownloadTerminationReconciliationVersion(int id, Guid versionId, [FromQuery] Guid draftId, CancellationToken ct)
    {
        if (!ModelState.IsValid) return ValidationProblem(ModelState);
        var (query, error) = await ScopeTerminationReconciliationVersionsAsync(id, draftId, ct);
        if (error is not null) return error;
        var bytes = await query!.Where(item => item.Id == versionId).Select(item => item.Pdf).SingleOrDefaultAsync(ct);
        return bytes is null ? NotFound() : File(bytes, "application/pdf", TerminationReconciliationFileName(versionId));
    }

    [HttpGet("{id:int}/termination-reconciliation/versions/{versionId:guid}/snapshot")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<ActionResult<ContractTerminationReconciliationDto>> GetTerminationReconciliationVersionSnapshot(
        int id, Guid versionId, [FromQuery] Guid draftId, CancellationToken ct)
    {
        if (!ModelState.IsValid) return ValidationProblem(ModelState);
        var (query, error) = await ScopeTerminationReconciliationVersionsAsync(id, draftId, ct);
        if (error is not null) return error;
        var version = await query!.Where(item => item.Id == versionId)
            .Select(item => new { item.SnapshotJson, item.ContentSha256 }).SingleOrDefaultAsync(ct);
        if (version is null) return NotFound();

        const string unavailable = "Не удалось прочитать строки сохранённой версии акта сверки.";
        var snapshot = DecodeTerminationReconciliationSnapshot(version.SnapshotJson, version.ContentSha256);
        return snapshot is null ? Conflict(new { message = unavailable }) : Ok(snapshot.Preview with { ReviewVersion = null });
    }

    private static ReconciliationPreviewSource? DecodeTerminationReconciliationSnapshot(string json, string checksum)
    {
        ReconciliationPreviewSource? snapshot;
        try
        {
            snapshot = JsonSerializer.Deserialize<ReconciliationPreviewSource>(json);
        }
        catch (JsonException)
        {
            return null;
        }
        return snapshot?.Preview?.Rows is not null
            && string.Equals(HashReconciliationPreview(snapshot), checksum, StringComparison.Ordinal) ? snapshot : null;
    }

    private async Task<(IQueryable<ContractTerminationReconciliationVersion>? Query, ActionResult? Error)>
        ScopeTerminationReconciliationVersionsAsync(int id, Guid draftId, CancellationToken ct)
    {
        if (await CheckTerminationWriteAccessAsync(id, ct) is { } denied) return (null, denied);
        var money = await ResolveTerminationReconciliationAccessAsync(ct);
        if (money is null) return (null, Forbid());
        var visibility = await ResolveContractsVisibilityAsync(ct);
        if (visibility is null) return (null, MissingContractsVisibilityResult());
        var contract = await _db.Contracts.AsNoTracking().ApplyContractVisibility(visibility)
            .Include(item => item.ClientContracts).Include(item => item.LegalEntityContracts).AsSplitQuery()
            .SingleOrDefaultAsync(item => item.Id == id, ct);
        if (contract is null) return (null, NotFound());
        var (party, partyError) = await ResolveTerminationReconciliationPartyAsync(contract, ct);
        if (partyError is not null) return (null, partyError);
        if (!await _db.ContractTerminationProcesses.AsNoTracking().AnyAsync(item => item.Id == draftId && item.ContractId == id, ct))
            return (null, NotFound());
        return (_db.ContractTerminationReconciliationVersions.AsNoTracking().Where(item => item.ProcessId == draftId
            && item.Process.ContractId == id && item.ClientId == party!.ClientId && item.LegalEntityId == party.LegalEntityId
            && money.AllowedCompanyIds.Contains(item.CompanyId)), null);
    }

    private static ContractTerminationReconciliationVersionDto NormalizeTerminationReconciliationVersion(
        ContractTerminationReconciliationVersionDto value)
        => value with
        {
            PreparedAtUtc = DateTime.SpecifyKind(value.PreparedAtUtc, DateTimeKind.Utc),
            EmailDelivery = value.EmailDelivery is { } delivery ? NormalizeTerminationReconciliationEmail(delivery) : null,
            SignatureRecordedAtUtc = value.SignatureRecordedAtUtc is DateTime signedAt ? DateTime.SpecifyKind(signedAt, DateTimeKind.Utc) : null,
            Objection = value.Objection is { } objection ? NormalizeTerminationObjection(objection) : null,
            SignatureFollowUp = value.SignatureFollowUp is { } followUp ? followUp with
            {
                DueAtUtc = followUp.DueAtUtc is DateTime dueAt ? DateTime.SpecifyKind(dueAt, DateTimeKind.Utc) : null,
                EscalatedAtUtc = followUp.EscalatedAtUtc is DateTime escalated ? DateTime.SpecifyKind(escalated, DateTimeKind.Utc) : null,
            } : null,
        };
}
