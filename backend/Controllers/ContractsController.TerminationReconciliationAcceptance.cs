using System.Text.Json;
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
    private const string AcceptanceCalculationChanged = "Расчёт изменился. Подготовьте новый запрос на согласование позиции клиента.";
    private IQueryable<ContractTerminationReconciliationAcceptance> CurrentTerminationAcceptances(Guid versionId)
        => _db.ContractTerminationReconciliationAcceptances.Where(item => item.ObjectionVersionId == versionId && item.SupersededAtUtc == null);

    [HttpGet("{id:int}/termination-reconciliation/versions/{versionId:guid}/objection/acceptance")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<ActionResult<ContractTerminationReconciliationAcceptanceStateDto>> GetTerminationReconciliationAcceptance(
        int id, Guid versionId, [FromQuery] Guid draftId, CancellationToken ct)
    {
        if (!ModelState.IsValid) return ValidationProblem(ModelState);
        var (scope, error) = await ScopeTerminationReconciliationVersionsAsync(id, draftId, ct);
        if (error is not null) return error;
        var objection = await scope!.Where(item => item.Id == versionId && item.Objection != null)
            .Select(item => new { item.Objection!.RecordedByUserId, item.Objection!.ResolvedAtUtc }).SingleOrDefaultAsync(ct);
        if (objection is null) return NotFound();
        var proposal = await CurrentTerminationAcceptances(versionId).AsNoTracking().SingleOrDefaultAsync(ct);
        if (proposal is null) return Ok(new ContractTerminationReconciliationAcceptanceStateDto(null));
        var canDecide = proposal.Decision is null && !objection.ResolvedAtUtc.HasValue
            && User.GetUserId() is int actorId && await ReadTerminationSignatureCaseAccessAsync(write: true, ct) is not null
            && await TerminationReconciliationSignatureTasks.CanDecideObjectionAcceptanceAsync(
                _db, objection.RecordedByUserId, proposal.RequestedByUserId, actorId, ct);
        var detail = MapTerminationAcceptance(proposal, canDecide);
        return detail is null ? Conflict(new { message = AcceptanceCalculationChanged })
            : Ok(new ContractTerminationReconciliationAcceptanceStateDto(detail));
    }

    [HttpPost("{id:int}/termination-reconciliation/versions/{versionId:guid}/objection/acceptance")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<ActionResult<ContractTerminationReconciliationAcceptanceDto>> RequestTerminationReconciliationAcceptance(
        int id, Guid versionId, [FromBody] RequestContractTerminationReconciliationAcceptance request, CancellationToken ct)
    {
        if (!ModelState.IsValid) return ValidationProblem(ModelState);
        var reason = request.Reason?.ReplaceLineEndings("\n").Trim();
        if (reason is not { Length: > 0 and <= 2000 })
            return BadRequest(new { message = "Укажите, почему расчёт изменился по замечаниям клиента, до 2000 символов." });
        if (User.GetUserId() is not int actorId || actorId <= 0) return Unauthorized();
        if (await ReadTerminationSignatureCaseAccessAsync(write: true, ct) is null) return Forbid();
        var (target, denied) = await ReadTerminationObjectionTargetAsync(id, request.DraftId, request.DraftVersion, versionId, ct);
        if (target is null) return denied ?? NotFound();

        return await FinancialSourceLease.RunAsync<ContractTerminationReconciliationAcceptanceDto>(_db, async lease =>
        {
            await lease.AcquireContractTerminationAsync(id, ct);
            if (await ReadTerminationSignatureCaseAccessAsync(write: true, ct) is null) return Forbid();
            var (currentTarget, changed) = await ReadTerminationObjectionTargetAsync(id, request.DraftId, request.DraftVersion, versionId, ct);
            if (currentTarget is null) return changed ?? NotFound();
            var objection = await _db.ContractTerminationReconciliationObjections.SingleOrDefaultAsync(item => item.VersionId == versionId, ct);
            if (objection is null) return NotFound();
            if (objection.ResolvedAtUtc.HasValue) return Conflict(new { message = "Разногласия по этой версии уже урегулированы." });
            var archive = await _db.ContractTerminationReconciliationVersions.AsNoTracking().Where(item => item.Id == versionId)
                .Select(item => new { item.SnapshotJson, item.ContentSha256 }).SingleAsync(ct);
            var archivedSource = DecodeTerminationReconciliationSnapshot(archive.SnapshotJson, archive.ContentSha256);
            if (archivedSource is null) return Conflict(new { message = "Сохранённый спорный акт недоступен для сверки." });
            var calculation = await CalculateSavedTerminationReconciliationAsync(id, request.DraftId, request.DraftVersion, ct);
            if (calculation.Result is { } error) return error;
            var source = calculation.Value!;
            var checksum = HashReconciliationPreview(source);
            var previous = await CurrentTerminationAcceptances(versionId).SingleOrDefaultAsync(ct);
            if (previous is null && checksum == archive.ContentSha256)
                return Conflict(new { message = "Расчёт по документам пока не изменился. Уточните операции, которые оспаривает клиент." });
            if (previous is not null && previous.RequestedByUserId == actorId && previous.ContentSha256 == checksum
                && previous.Reason == reason && previous.Decision != ContractTerminationReconciliationAcceptance.Returned)
            {
                var existing = MapTerminationAcceptance(previous, canDecide: false);
                if (existing is null) return Conflict(new { message = AcceptanceCalculationChanged });
                await lease.CommitAsync(ct);
                return Ok(existing);
            }
            if (previous?.Id != request.PreviousId)
                return Conflict(new { message = "Запрос уже изменился. Обновите его перед отправкой." });

            var now = TerminationObjectionTimestamp();
            if (previous is not null)
            {
                previous.SupersededAtUtc = now;
                await _db.SaveChangesAsync(ct);
            }
            var proposal = new ContractTerminationReconciliationAcceptance
            {
                Id = Guid.NewGuid(),
                ObjectionVersionId = versionId,
                ContentSha256 = checksum,
                SnapshotJson = JsonSerializer.Serialize(source),
                ArchivedBalance = archivedSource.Preview.Balance,
                ProposedBalance = source.Preview.Balance,
                Reason = reason,
                RequestedByUserId = actorId,
                RequestedAtUtc = now,
            };
            var detail = MapTerminationAcceptance(proposal, canDecide: false);
            if (detail is null) return Conflict(new { message = AcceptanceCalculationChanged });
            _db.ContractTerminationReconciliationAcceptances.Add(proposal);
            AddTerminationAcceptanceAudit(id, request.DraftId, actorId, proposal, previous?.Id);
            if (!objection.EscalatedAtUtc.HasValue)
                await TryEscalateTerminationObjectionAsync(id, request.DraftId, actorId, objection, ct);
            await _db.SaveChangesAsync(ct);
            await lease.CommitAsync(ct);
            return Ok(detail);
        }, ct);
    }

    [HttpPost("{id:int}/termination-reconciliation/versions/{versionId:guid}/objection/acceptance/decision")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<ActionResult<ContractTerminationReconciliationAcceptanceDto>> DecideTerminationReconciliationAcceptance(
        int id, Guid versionId, [FromBody] DecideContractTerminationReconciliationAcceptance request, CancellationToken ct)
    {
        if (!ModelState.IsValid) return ValidationProblem(ModelState);
        var comment = request.Comment?.ReplaceLineEndings("\n").Trim();
        if (comment is { Length: > 2000 } || !request.Approve && string.IsNullOrEmpty(comment))
            return BadRequest(new { message = "Укажите причину возврата, до 2000 символов." });
        if (User.GetUserId() is not int actorId || actorId <= 0) return Unauthorized();
        if (await ReadTerminationSignatureCaseAccessAsync(write: true, ct) is null) return Forbid();
        var (target, denied) = await ReadTerminationObjectionTargetAsync(id, request.DraftId, request.DraftVersion, versionId, ct);
        if (target is null) return denied ?? NotFound();

        return await FinancialSourceLease.RunAsync<ContractTerminationReconciliationAcceptanceDto>(_db, async lease =>
        {
            await lease.AcquireContractTerminationAsync(id, ct);
            if (await ReadTerminationSignatureCaseAccessAsync(write: true, ct) is null) return Forbid();
            var (currentTarget, changed) = await ReadTerminationObjectionTargetAsync(id, request.DraftId, request.DraftVersion, versionId, ct);
            if (currentTarget is null) return changed ?? NotFound();
            var objection = await _db.ContractTerminationReconciliationObjections.AsNoTracking()
                .SingleOrDefaultAsync(item => item.VersionId == versionId, ct);
            if (objection is null) return NotFound();
            if (objection.ResolvedAtUtc.HasValue) return Conflict(new { message = "Разногласия по этой версии уже урегулированы." });
            var proposal = await CurrentTerminationAcceptances(versionId).SingleOrDefaultAsync(ct);
            if (proposal is null || proposal.Id != request.AcceptanceId)
                return Conflict(new { message = "Запрос уже изменился. Откройте его заново." });
            if (!await TerminationReconciliationSignatureTasks.CanDecideObjectionAcceptanceAsync(
                _db, objection.RecordedByUserId, proposal.RequestedByUserId, actorId, ct)) return Forbid();

            var decision = request.Approve ? ContractTerminationReconciliationAcceptance.Approved : ContractTerminationReconciliationAcceptance.Returned;
            comment = string.IsNullOrEmpty(comment) ? null : comment;
            if (proposal.Decision is not null)
            {
                if (proposal.Decision != decision || proposal.DecidedByUserId != actorId || proposal.DecisionComment != comment)
                    return Conflict(new { message = "По запросу уже принято решение." });
                var existing = MapTerminationAcceptance(proposal, canDecide: false);
                if (existing is null) return Conflict(new { message = AcceptanceCalculationChanged });
                await lease.CommitAsync(ct);
                return Ok(existing);
            }
            if (request.Approve)
            {
                var calculation = await CalculateSavedTerminationReconciliationAsync(id, request.DraftId, request.DraftVersion, ct);
                if (calculation.Result is { } error) return error;
                if (HashReconciliationPreview(calculation.Value!) != proposal.ContentSha256)
                    return Conflict(new { message = AcceptanceCalculationChanged });
            }
            proposal.Decision = decision;
            proposal.DecisionComment = comment;
            proposal.DecidedAtUtc = TerminationObjectionTimestamp();
            proposal.DecidedByUserId = actorId;
            var detail = MapTerminationAcceptance(proposal, canDecide: false);
            if (detail is null) return Conflict(new { message = AcceptanceCalculationChanged });
            AddTerminationAcceptanceAudit(id, request.DraftId, actorId, proposal);
            await _db.SaveChangesAsync(ct);
            await lease.CommitAsync(ct);
            return Ok(detail);
        }, ct);
    }

    private async Task<ActionResult<ReconciliationPreviewSource>> CalculateSavedTerminationReconciliationAsync(
        int id, Guid draftId, Guid draftVersion, CancellationToken ct)
    {
        var draft = await ActiveTerminationDrafts(id).AsNoTracking().SingleOrDefaultAsync(ct);
        if (!MatchesTerminationDraft(draft, draftId, draftVersion) || draft?.TerminationDate is not DateTime savedDate)
            return Conflict(new { message = TerminationDraftChanged });
        var contract = await LoadEditableContractDetailAsync(id, ct);
        if (contract is null) return NotFound();
        return await CalculateTerminationReconciliationAsync(contract, DateOnly.FromDateTime(savedDate), ct);
    }

    private static ContractTerminationReconciliationAcceptanceDto? MapTerminationAcceptance(
        ContractTerminationReconciliationAcceptance proposal, bool canDecide)
    {
        var snapshot = DecodeTerminationReconciliationSnapshot(proposal.SnapshotJson, proposal.ContentSha256);
        return snapshot is null ? null : new(proposal.Id, proposal.ArchivedBalance, proposal.ProposedBalance, proposal.Reason,
            DateTime.SpecifyKind(proposal.RequestedAtUtc, DateTimeKind.Utc), proposal.Decision, proposal.DecisionComment,
            proposal.DecidedAtUtc is DateTime decided ? DateTime.SpecifyKind(decided, DateTimeKind.Utc) : null, canDecide,
            snapshot.Preview with { ReviewVersion = null });
    }

    private void AddTerminationAcceptanceAudit(int id, Guid draftId, int actorId, ContractTerminationReconciliationAcceptance proposal, Guid? previousId = null)
        => _db.ObjectAuditEvents.Add(new ObjectAuditEvent
        {
            ObjectType = "contract",
            ObjectId = id,
            Action = proposal.Decision switch
            {
                ContractTerminationReconciliationAcceptance.Approved => "TERMINATION_ACT_ACCEPTANCE_APPROVED",
                ContractTerminationReconciliationAcceptance.Returned => "TERMINATION_ACT_ACCEPTANCE_RETURNED",
                _ => "TERMINATION_ACT_ACCEPTANCE_REQUESTED",
            },
            Description = proposal.Decision switch
            {
                ContractTerminationReconciliationAcceptance.Approved => "Руководитель подтвердил принятие позиции клиента по акту сверки.",
                ContractTerminationReconciliationAcceptance.Returned => "Руководитель вернул расчёт по разногласиям на уточнение.",
                _ => "Пересчитанный акт по позиции клиента передан руководителю.",
            },
            ActorUserId = actorId,
            ActorUserName = User.GetDisplayName(),
            CreatedAt = proposal.DecidedAtUtc ?? proposal.RequestedAtUtc,
            MetadataJson = JsonSerializer.Serialize(new
            {
                DraftId = draftId,
                proposal.ObjectionVersionId,
                AcceptanceId = proposal.Id,
                proposal.ContentSha256,
                proposal.ArchivedBalance,
                proposal.ProposedBalance,
                PreviousId = previousId,
            }),
        });
}
