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
    private const int SignatureExceptionWaitDays = 14;
    private const string SignatureExceptionUnavailable =
        "Разрешение руководителя доступно, когда после подтверждённой отправки актуального акта прошло больше 14 дней, а клиент не ответил.";
    private const string SignatureExceptionFileRequired = "Приложите PDF или скан полной переписки из дела по этому договору.";

    [HttpGet("{id:int}/termination-reconciliation/versions/{versionId:guid}/signature-exception")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<ActionResult<ContractTerminationReconciliationSignatureExceptionDto>> GetTerminationReconciliationSignatureException(
        int id, Guid versionId, [FromQuery] Guid draftId, CancellationToken ct)
    {
        if (!ModelState.IsValid) return ValidationProblem(ModelState);
        if (await ReadTerminationSignatureCaseAccessAsync(write: false, ct) is not { } access) return Forbid();
        var (target, error) = await FindTerminationSignatureTargetAsync(id, draftId, versionId, ct);
        if (target is null) return error ?? NotFound();
        var waiting = await TerminationReconciliationSignatureTasks.Waiting(_db).AsNoTracking()
            .SingleOrDefaultAsync(item => item.VersionId == versionId, ct);
        var latestApproval = await _db.ContractTerminationReconciliationSignatureExceptions.AsNoTracking()
            .Where(item => item.VersionId == versionId
                && (target.CompletedAtUtc.HasValue || item.DraftVersion == target.DraftVersion))
            .OrderByDescending(item => item.ApprovedAtUtc).ThenByDescending(item => item.Id).FirstOrDefaultAsync(ct);
        var eligibleAfter = waiting?.CheckedAtUtc is DateTime sent
            ? DateTime.SpecifyKind(sent.AddDays(SignatureExceptionWaitDays), DateTimeKind.Utc) : (DateTime?)null;
        var canApprove = eligibleAfter < DateTime.UtcNow && waiting is not null && latestApproval?.SentAttemptId != waiting.AttemptId
            && !await HasOpenTerminationActObjectionsAsync(draftId, ct)
            && User.GetUserId() is int actorId && await ReadTerminationSignatureCaseAccessAsync(write: true, ct) is not null
            && await TerminationReconciliationSignatureTasks.CanOverseeTerminationResponseAsync(_db, waiting.RequestedByUserId, actorId, ct);
        var evidence = latestApproval is null ? null : await ReadSignatureExceptionEvidenceAsync(id, target, access, latestApproval, ct);
        return Ok(new ContractTerminationReconciliationSignatureExceptionDto(eligibleAfter, canApprove, latestApproval?.Id, evidence?.ToDto()));
    }

    [HttpPost("{id:int}/termination-reconciliation/versions/{versionId:guid}/signature-exception")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<ActionResult<ContractTerminationReconciliationSignatureExceptionDto>> ApproveTerminationReconciliationSignatureException(
        int id, Guid versionId, [FromBody] ApproveContractTerminationReconciliationSignatureException request, CancellationToken ct)
    {
        if (!ModelState.IsValid) return ValidationProblem(ModelState);
        if (!request.ConfirmedNoReply || request.CaseId <= 0 || request.DocumentId <= 0 || request.DocumentVersion <= 0)
            return BadRequest(new { message = "Приложите полную переписку и подтвердите отсутствие ответа клиента." });
        if (User.GetUserId() is not int actorId || actorId <= 0) return Unauthorized();
        if (await ReadTerminationSignatureCaseAccessAsync(write: true, ct) is not { } access) return Forbid();
        var (target, denied) = await ReadTerminationObjectionTargetAsync(id, request.DraftId, request.DraftVersion, versionId, ct);
        if (target is null) return denied ?? NotFound();
        var proof = await ReadTerminationSignedEvidenceAsync(id, target, access, request.CaseId, request.DocumentId, request.DocumentVersion, ct);
        if (proof is null || !await IsTerminationClosingFileAvailableAsync(proof, ct))
            return Conflict(new { message = SignatureExceptionFileRequired });

        return await FinancialSourceLease.RunAsync<ContractTerminationReconciliationSignatureExceptionDto>(_db, async lease =>
        {
            await lease.AcquireContractTerminationAsync(id, ct);
            await lease.AcquireTerminationEvidenceAsync(request.CaseId, request.DocumentId, ct);
            if (await ReadTerminationSignatureCaseAccessAsync(write: true, ct) is not { } currentAccess) return Forbid();
            var (currentTarget, changed) = await ReadTerminationObjectionTargetAsync(id, request.DraftId, request.DraftVersion, versionId, ct);
            if (currentTarget is null) return changed ?? NotFound();
            if (await ReadTerminationSignedEvidenceAsync(id, currentTarget, currentAccess,
                    request.CaseId, request.DocumentId, request.DocumentVersion, ct) != proof)
                return Conflict(new { message = SignatureExceptionFileRequired });

            var now = TerminationObjectionTimestamp();
            var delivery = await OverdueSignatureExceptionDeliveries(now).SingleOrDefaultAsync(item => item.VersionId == versionId, ct);
            if (delivery is null || await HasOpenTerminationActObjectionsAsync(request.DraftId, ct))
                return Conflict(new { message = SignatureExceptionUnavailable });
            if (!await TerminationReconciliationSignatureTasks.CanOverseeTerminationResponseAsync(_db, delivery.RequestedByUserId, actorId, ct))
                return Forbid();
            var calculation = await CalculateSavedTerminationReconciliationAsync(id, request.DraftId, request.DraftVersion, ct);
            if (calculation.Result is { } calculationError) return calculationError;
            var fingerprint = HashReconciliationPreview(calculation.Value!);
            if (!await _db.ContractTerminationReconciliationVersions.AsNoTracking()
                .AnyAsync(item => item.Id == versionId && item.ContentSha256 == fingerprint, ct))
                return Conflict(new { message = SignedTerminationActChanged });

            var existing = await _db.ContractTerminationReconciliationSignatureExceptions.AsNoTracking()
                .SingleOrDefaultAsync(item => item.VersionId == versionId && item.DraftVersion == request.DraftVersion
                    && item.SentAttemptId == delivery.AttemptId, ct);
            var eligibleAfter = DateTime.SpecifyKind(delivery.CheckedAtUtc!.Value.AddDays(SignatureExceptionWaitDays), DateTimeKind.Utc);
            if (existing is not null)
            {
                if (existing.CaseId != proof.CaseId || existing.DocumentId != proof.Id || existing.DocumentVersion != proof.Version)
                    return Conflict(new { message = "По этой версии уже сохранено решение руководителя с перепиской." });
                await lease.CommitAsync(ct);
                return Ok(new ContractTerminationReconciliationSignatureExceptionDto(eligibleAfter, false, existing.Id, proof.ToDto()));
            }
            var approval = new ContractTerminationReconciliationSignatureException
            {
                Id = Guid.NewGuid(),
                VersionId = versionId,
                DraftVersion = request.DraftVersion,
                SentAttemptId = delivery.AttemptId,
                CaseId = proof.CaseId,
                DocumentId = proof.Id,
                DocumentVersion = proof.Version,
                ApprovedAtUtc = now,
                ApprovedByUserId = actorId,
            };
            _db.ContractTerminationReconciliationSignatureExceptions.Add(approval);
            _db.ObjectAuditEvents.Add(new ObjectAuditEvent
            {
                ObjectType = "contract",
                ObjectId = id,
                Action = "TERM_ACT_SIGNATURE_EXCEPTION_OK",
                Description = "Руководитель разрешил расторжение без подписи акта сверки. Переписка сохранена.",
                ActorUserId = actorId,
                ActorUserName = User.GetDisplayName(),
                CreatedAt = now,
                MetadataJson = JsonSerializer.Serialize(new
                {
                    request.DraftId,
                    ApprovalId = approval.Id,
                    VersionId = versionId,
                    approval.SentAttemptId,
                    delivery.CheckedAtUtc,
                    approval.CaseId,
                    approval.DocumentId,
                    approval.DocumentVersion,
                }),
            });
            await _db.SaveChangesAsync(ct);
            await lease.CommitAsync(ct);
            return Ok(new ContractTerminationReconciliationSignatureExceptionDto(eligibleAfter, false, approval.Id, proof.ToDto()));
        }, ct);
    }

    private IQueryable<ContractTerminationReconciliationEmail> OverdueSignatureExceptionDeliveries(DateTime now)
    {
        var limit = now.AddDays(-SignatureExceptionWaitDays);
        return TerminationReconciliationSignatureTasks.Waiting(_db).AsNoTracking().Where(item => item.CheckedAtUtc < limit);
    }

    private IQueryable<ContractTerminationReconciliationSignatureException> ActiveTerminationSignatureExceptions(
        ContractTerminationProcess draft, DateTime now)
        => _db.ContractTerminationReconciliationSignatureExceptions.AsNoTracking().Where(approval => approval.DraftVersion == draft.Version
            && OverdueSignatureExceptionDeliveries(now).Any(delivery => delivery.VersionId == approval.VersionId
                && delivery.Version.ProcessId == draft.Id && delivery.AttemptId == approval.SentAttemptId));

    private async Task<ActionResult<CurrentTerminationAct>> ResolveTerminationSignatureExceptionActAsync(
        Contract contract, ContractTerminationProcess draft, DateOnly date, Guid approvalId, CancellationToken ct,
        FinancialSourceLease? actLease = null)
    {
        if (draft.TerminationDate is not DateTime savedDate || DateOnly.FromDateTime(savedDate) != date
            || await HasOpenTerminationActObjectionsAsync(draft.Id, ct))
            return Conflict(new { message = SignatureExceptionUnavailable });
        var approval = await ActiveTerminationSignatureExceptions(draft, DateTime.UtcNow)
            .Where(item => item.Id == approvalId)
            .Join(_db.ContractTerminationReconciliationVersions.AsNoTracking(), item => item.VersionId, version => version.Id,
                (item, version) => new { version.Id, version.ContentSha256, version.PeriodTo }).SingleOrDefaultAsync(ct);
        if (approval is null || approval.PeriodTo != date) return Conflict(new { message = SignatureExceptionUnavailable });
        var calculation = await CalculateTerminationReconciliationAsync(contract, date, ct, actLease);
        if (calculation.Result is { } error) return error;
        var source = calculation.Value!;
        if (approval.ContentSha256 != HashReconciliationPreview(source))
            return Conflict(new { message = "Расчёт акта изменился. Отправьте актуальную версию клиенту." });
        return new CurrentTerminationAct(approval.Id, approval.ContentSha256, new TerminationSignatureTarget(
            source.ClientId, source.LegalEntityId, draft.ConfirmationCaseId, draft.Version, draft.CompletedAtUtc), source, approvalId);
    }

    private Task<TerminationEvidence?> ReadSignatureExceptionEvidenceAsync(int id, TerminationSignatureTarget target,
        DataVisibilityAccess access, ContractTerminationReconciliationSignatureException approval, CancellationToken ct)
        => ReadTerminationSignedEvidenceAsync(id, target, access, approval.CaseId, approval.DocumentId, approval.DocumentVersion,
            ct, requireCurrentLink: false);

    private async Task CompleteTerminationSignatureExceptionAsync(Guid versionId, int caseId, DateTime now, CancellationToken ct)
    {
        var clientCase = await _db.ClientCases.SingleAsync(item => item.Id == caseId, ct);
        var timeZone = await CalendarTimeZoneHelper.ResolveUserTimeZoneAsync(_db, User.GetUserId(), ct);
        CaseDocumentPublicationRecords.AppendEvent(clientCase, "Акт сверки не подписан по вине клиента",
            CalendarTimeZoneHelper.ToUserLocal(now, timeZone));
        await TerminationReconciliationSignatureTasks.CompleteWithoutClientSignatureAsync(_db, versionId, now, ct);
    }
}
