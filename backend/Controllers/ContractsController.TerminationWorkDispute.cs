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
    private const string ActiveWorkDispute = "Клиент оспаривает объём работ. Зафиксируйте решение в черновике расторжения.";
    private const string WorkDisputeProofRequired = "Приложите актуальную переписку или документ из выбранного дела, подтверждающий согласие клиента с расчётом.";
    private sealed record TerminationWorkDispute(Guid Id, string Action, string Details, int CaseId, string CaseTitle,
        int TaskId, DateTime OpenedAtUtc, string BasisFingerprint,
        string? DeliveryState = null, DateTime? EmailAttemptAtUtc = null, DateTime? ResolvedAtUtc = null,
        string? ResolutionNote = null, int? EvidenceId = null, int? EvidenceVersion = null, string? ResolutionFingerprint = null);
    private sealed record WorkDisputeCase(int Id, string Title, int? ClientId, int? LegalEntityId);

    [HttpPost("{id:int}/termination-work/dispute")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<ActionResult<ContractTerminationWorkDisputeMutationDto>> RecordTerminationWorkDispute(int id,
        [FromBody] RecordContractTerminationWorkDisputeRequest request, CancellationToken ct)
    {
        if (!ModelState.IsValid) return ValidationProblem(ModelState);
        if (User.GetUserId() is not int actor || actor <= 0) return Unauthorized();
        var details = Normalize(request.Details);
        if (details is not { Length: <= 2000 } || request.CaseId <= 0 || request.Action is not ("details" or "meeting" or "manager"))
            return BadRequest(new { message = "Опишите, что оспаривает клиент, выберите дело и способ урегулирования." });
        if (await CheckTerminationWriteAccessAsync(id, ct) is { } denied) return denied;

        TaskJournalItem? notificationTask = null;
        var result = await FinancialSourceLease.RunAsync<ContractTerminationWorkDisputeMutationDto>(_db, async lease =>
        {
            await lease.AcquireContractTerminationAsync(id, ct);
            await lease.AcquireTerminationEvidenceAsync([request.CaseId], [], ct);
            var contract = await LoadEditableContractDetailAsync(id, ct);
            if (contract is null) return NotFound();
            if (await RequireSectionPermissionAsync(RolePermissionCatalog.Contracts, permission => permission.CanEdit, ct) is { } noEdit)
                return noEdit;
            if (await RequireSectionPermissionAsync(RolePermissionCatalog.Tasks, permission => permission.CanCreate, ct) is { } noTask)
                return noTask;
            var draft = await ActiveTerminationDrafts(id).SingleOrDefaultAsync(ct);
            if (IsTerminationClosed(contract) || draft is null || draft.Id != request.DraftId)
                return Conflict(new { message = TerminationDraftChanged });
            var saved = ReadTerminationPackageJson<SavedTerminationWork>(draft.WorkReviewJson);
            if (saved?.Result.ConfirmedAtUtc is null) return Conflict(new { message = "Сначала подтвердите расчёт работ." });
            if (saved.Dispute is { ResolvedAtUtc: null } existing)
            {
                if (existing.Action != request.Action || existing.Details != details || existing.CaseId != request.CaseId)
                    return Conflict(new { message = ActiveWorkDispute });
                await lease.CommitAsync(ct);
                return Ok(new ContractTerminationWorkDisputeMutationDto(draft.Version, ToWorkDisputeDto(existing)));
            }
            if (draft.Version != request.DraftVersion) return Conflict(new { message = TerminationDraftChanged });
            var read = await ReadTerminationWorkSourceAsync(contract, draft, ct);
            if (read.Result is { } workError) return workError;
            await lease.AcquireTerminationWorkTasksAsync(read.Value!.Tasks.Select(task => task.Id), ct);
            read = await ReadTerminationWorkSourceAsync(contract, draft, ct);
            if (read.Result is { } workChanged) return workChanged;
            var source = read.Value!;
            if (source.Fingerprint != saved.SourceFingerprint) return Conflict(new { message = TerminationWorkChanged });
            var party = source.Financial;
            var disputeCase = await ReadWorkDisputeCaseAsync(contract, draft, request.CaseId, party.ClientId, party.LegalEntityId, ct);
            if (disputeCase is null) return BadRequest(new { message = "Выберите доступное дело, связанное с договором." });

            var now = TerminationObjectionTimestamp();
            var task = request.Action == "manager"
                ? await TerminationReconciliationSignatureTasks.CreateWorkDisputeEscalationTaskAsync(_db, contract,
                    party.CompanyId, disputeCase.ClientId, disputeCase.LegalEntityId, disputeCase.Id, actor, now, ct)
                : await BuildWorkDisputeFollowUpAsync(contract, disputeCase, request.Action, actor, now, ct);
            if (task is null) return Conflict(new { message = "Не найден руководитель с доступом к расчёту и делу." });
            _db.TaskJournalItems.Add(task);
            await _db.SaveChangesAsync(ct);
            var dispute = new TerminationWorkDispute(Guid.NewGuid(), request.Action, details, disputeCase.Id, disputeCase.Title,
                task.Id, now, TerminationWorkCalculationKey(saved));
            WriteWorkDispute(draft, saved, dispute, now, changeVersion: true);
            AddWorkDisputeAudit(draft, dispute, "TERMINATION_WORK_DISPUTE_OPENED", "Зафиксирован спор по объёму оказанных услуг.", now);
            await _db.SaveChangesAsync(ct);
            await lease.CommitAsync(ct);
            if (request.Action == "manager") notificationTask = task;
            return Ok(new ContractTerminationWorkDisputeMutationDto(draft.Version, ToWorkDisputeDto(dispute)));
        }, ct);
        if (notificationTask is not null && _notificationService is not null)
        {
            using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(15));
            try { await _notificationService.NotifyTaskAssignedAsync(notificationTask, User.GetDisplayName(), actor, timeout.Token); }
            catch (Exception failure)
            {
                HttpContext.RequestServices?.GetService<ILogger<ContractsController>>()
                    ?.LogWarning(failure, "Could not notify about work dispute task {TaskId}", notificationTask.Id);
            }
        }
        return result;
    }

    [HttpPost("{id:int}/termination-work/dispute/resolve")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<ActionResult<ContractTerminationWorkDisputeMutationDto>> ResolveTerminationWorkDispute(int id,
        [FromBody] ResolveContractTerminationWorkDisputeRequest request, CancellationToken ct)
    {
        if (!ModelState.IsValid) return ValidationProblem(ModelState);
        if (User.GetUserId() is not > 0) return Unauthorized();
        if (await CheckTerminationWriteAccessAsync(id, ct) is { } denied) return denied;
        var note = Normalize(request.Note);
        if (!request.Confirmed || note is not { Length: <= 2000 })
            return BadRequest(new { message = "Подтвердите согласие клиента с актуальным расчётом и запишите принятое решение." });
        var evidence = await ReadAvailableTerminationEvidenceAsync(id, request.DocumentId, ct);
        if (evidence is null || evidence.Version != request.DocumentVersion)
            return Conflict(new { message = WorkDisputeProofRequired });

        return await FinancialSourceLease.RunAsync<ContractTerminationWorkDisputeMutationDto>(_db, async lease =>
        {
            await lease.AcquireContractTerminationAsync(id, ct);
            if (!await PinTerminationEvidenceAsync(lease, id, evidence, ct))
                return Conflict(new { message = WorkDisputeProofRequired });
            var contract = await LoadEditableContractDetailAsync(id, ct);
            if (contract is null) return NotFound();
            if (await RequireSectionPermissionAsync(RolePermissionCatalog.Contracts, permission => permission.CanEdit, ct) is { } noEdit)
                return noEdit;
            var draft = await ActiveTerminationDrafts(id).SingleOrDefaultAsync(ct);
            if (IsTerminationClosed(contract) || draft is null || draft.Id != request.DraftId)
                return Conflict(new { message = TerminationDraftChanged });
            var saved = ReadTerminationPackageJson<SavedTerminationWork>(draft.WorkReviewJson);
            if (saved?.Dispute is not { } dispute || dispute.Id != request.DisputeId) return NotFound();
            if (dispute.ResolvedAtUtc.HasValue)
            {
                if (dispute.EvidenceId != evidence.Id || dispute.EvidenceVersion != evidence.Version || dispute.ResolutionNote != note)
                    return Conflict(new { message = "Решение по этому спору уже сохранено." });
                await lease.CommitAsync(ct);
                return Ok(new ContractTerminationWorkDisputeMutationDto(draft.Version, ToWorkDisputeDto(dispute, evidence.ToDto())));
            }
            if (draft.Version != request.DraftVersion) return Conflict(new { message = TerminationDraftChanged });
            if (ReadWorkDisputeDeliveryState(dispute) == ContractTerminationConfirmationRequest.Sending)
                return Conflict(new { message = "Дождитесь результата отправки детализации." });
            if (saved.Result.ConfirmedAtUtc is null) return Conflict(new { message = "Снова подтвердите расчёт работ." });
            var read = await ReadTerminationWorkSourceAsync(contract, draft, ct);
            if (read.Result is { } workError) return workError;
            await lease.AcquireTerminationWorkTasksAsync(read.Value!.Tasks.Select(task => task.Id), ct);
            read = await ReadTerminationWorkSourceAsync(contract, draft, ct);
            if (read.Result is { } workChanged) return workChanged;
            if (read.Value!.Fingerprint != saved.SourceFingerprint) return Conflict(new { message = TerminationWorkChanged });
            var party = read.Value.Financial;
            if (dispute.CaseId != evidence.CaseId
                || await ReadWorkDisputeCaseAsync(contract, draft, dispute.CaseId, party.ClientId, party.LegalEntityId, ct) is null
                || !await _db.ClientCaseDocuments.AsNoTracking().AnyAsync(document => document.Id == evidence.Id
                    && document.UploadedAt >= dispute.OpenedAtUtc
                    && !_db.ClientCaseDocuments.Any(newer => newer.ClientCaseId == document.ClientCaseId
                        && newer.DocumentKey == document.DocumentKey && newer.Version > document.Version), ct))
                return Conflict(new { message = WorkDisputeProofRequired });

            var now = TerminationObjectionTimestamp();
            var resolved = dispute with
            {
                ResolvedAtUtc = now,
                ResolutionNote = note,
                EvidenceId = evidence.Id,
                EvidenceVersion = evidence.Version,
                ResolutionFingerprint = TerminationWorkCalculationKey(saved),
            };
            WriteWorkDispute(draft, saved, resolved, now, changeVersion: true);
            AddWorkDisputeAudit(draft, resolved, "TERMINATION_WORK_DISPUTE_RESOLVED", "Подтверждено согласие клиента с расчётом работ.", now);
            await TerminationReconciliationSignatureTasks.CompleteWorkDisputeAsync(_db, dispute.TaskId, now, ct);
            await _db.SaveChangesAsync(ct);
            await lease.CommitAsync(ct);
            return Ok(new ContractTerminationWorkDisputeMutationDto(draft.Version, ToWorkDisputeDto(resolved, evidence.ToDto())));
        }, ct);
    }

    private async Task<WorkDisputeCase?> ReadWorkDisputeCaseAsync(Contract contract, ContractTerminationProcess draft, int caseId,
        int? clientId, int? legalEntityId, CancellationToken ct)
    {
        var access = await _db.ResolveSectionAccessAsync(User, RolePermissionCatalog.Cases, ct, requireApprovedUser: true);
        if (access?.Permission is not { CanView: true, CanEdit: true }) return null;
        return await EligibleTerminationCases(contract.Id, access.Visibility)
            .Where(item => item.Id == caseId && item.ClientId == clientId && item.LegalEntityId == legalEntityId
                && (item.Id == draft.ConfirmationCaseId || item.ClientCaseContracts.Any(link => link.ContractId == contract.Id)))
            .Select(item => new WorkDisputeCase(item.Id, item.Title, item.ClientId, item.LegalEntityId)).SingleOrDefaultAsync(ct);
    }

    private async Task<TaskJournalItem> BuildWorkDisputeFollowUpAsync(Contract contract, WorkDisputeCase disputeCase,
        string action, int actor, DateTime now, CancellationToken ct)
    {
        var due = await WorkingDayDeadline.CalculateAsync(_db, now, actor, days: 3, ct);
        var label = $"Договор № {contract.Number} · {disputeCase.Title}";
        var meeting = action == "meeting";
        return new TaskJournalItem
        {
            Title = meeting ? "Согласовать с клиентом объём работ" : "Получить ответ клиента по объёму работ",
            ObjectName = label[..Math.Min(label.Length, 300)],
            Description = meeting
                ? "Назначьте созвон или встречу. После согласования приложите письменное подтверждение клиента в черновике расторжения."
                : "Отправьте клиенту детализацию из черновика расторжения. После ответа приложите подтверждение согласованного расчёта.",
            ClientCaseId = disputeCase.Id,
            ClientId = disputeCase.ClientId,
            LegalEntityId = disputeCase.LegalEntityId,
            AssigneeUserId = actor,
            AssigneeName = User.GetDisplayName(),
            AuthorUserId = actor,
            AuthorName = User.GetDisplayName(),
            DueAt = due,
            Type = "control",
            ClientBillingClassification = TaskClientBillingClassification.Internal,
            BillingDecisionAt = now,
            ChannelsJson = """["inApp"]""",
            CreatedAt = now,
        };
    }

    private async Task<ContractTerminationWorkDisputeDto> MapTerminationWorkDisputeAsync(Contract contract,
        ContractTerminationProcess draft, SavedTerminationWork saved, TerminationWorkSource source, CancellationToken ct)
    {
        var dispute = saved.Dispute!;
        var evidence = await ReadTerminationEvidenceAsync(contract.Id, dispute.EvidenceId, ct);
        var letter = source.Fingerprint == saved.SourceFingerprint
            ? await BuildWorkDisputeLetterAsync(contract, draft, saved, source, ct) : null;
        return ToWorkDisputeDto(dispute, evidence?.Version == dispute.EvidenceVersion ? evidence?.ToDto() : null, letter);
    }

    private async Task<ActionResult?> CheckWorkDisputeResolutionAsync(int id, SavedTerminationWork saved,
        FinancialSourceLease lease, CancellationToken ct)
    {
        if (saved.Dispute is not { } dispute) return null;
        if (dispute.ResolvedAtUtc is null) return Conflict(new { message = ActiveWorkDispute });
        if (dispute.ResolutionFingerprint != TerminationWorkCalculationKey(saved))
            return Conflict(new { message = "После урегулирования расчёт изменился. Зафиксируйте согласие клиента с новым итогом." });
        var evidence = await ReadTerminationEvidenceAsync(id, dispute.EvidenceId, ct);
        if (evidence is null || evidence.CaseId != dispute.CaseId || evidence.Version != dispute.EvidenceVersion
            || !await PinTerminationEvidenceAsync(lease, id, evidence, ct))
            return Conflict(new { message = WorkDisputeProofRequired });
        return null;
    }

    private static string TerminationWorkCalculationKey(SavedTerminationWork saved)
        => HashTerminationWork(new { saved.SourceFingerprint, Result = saved.Result with { ConfirmedAtUtc = null } });

    private void WriteWorkDispute(ContractTerminationProcess draft, SavedTerminationWork saved, TerminationWorkDispute dispute,
        DateTime now, bool changeVersion)
    {
        draft.WorkReviewJson = JsonSerializer.Serialize(saved with { Dispute = dispute });
        draft.Step = dispute.ResolvedAtUtc is null ? ContractTerminationProcess.WorkDisputeStep : ContractTerminationProcess.ConditionsStep;
        if (changeVersion) draft.Version = Guid.NewGuid();
        draft.UpdatedAtUtc = now;
        draft.UpdatedByUserId = User.GetUserId();
    }

    private void AddWorkDisputeAudit(ContractTerminationProcess draft, TerminationWorkDispute dispute, string action, string description, DateTime now)
        => _db.ObjectAuditEvents.Add(new ObjectAuditEvent
        {
            ObjectType = "contract",
            ObjectId = draft.ContractId,
            Action = action,
            Description = description,
            ActorUserId = User.GetUserId(),
            ActorUserName = User.GetDisplayName(),
            CreatedAt = now,
            MetadataJson = JsonSerializer.Serialize(new { DraftId = draft.Id, draft.Version, Dispute = dispute }),
        });

    private static bool HasActiveWorkDispute(ContractTerminationProcess? draft)
        => draft?.Step == ContractTerminationProcess.WorkDisputeStep;

    private static string? ReadWorkDisputeDeliveryState(TerminationWorkDispute dispute)
        => dispute.DeliveryState == ContractTerminationConfirmationRequest.Sending
           && dispute.EmailAttemptAtUtc is DateTime attempt && DateTime.UtcNow > attempt.Add(ConfirmationDeliveryTimeout)
            ? ContractTerminationConfirmationRequest.Uncertain : dispute.DeliveryState;

    private static ContractTerminationWorkDisputeDto ToWorkDisputeDto(TerminationWorkDispute dispute,
        ContractTerminationConfirmationDto? evidence = null, ContractTerminationWorkDetailsDto? letter = null)
        => new(dispute.Id, dispute.Action, dispute.Details, dispute.CaseId, dispute.CaseTitle, dispute.TaskId, dispute.OpenedAtUtc,
            ReadWorkDisputeDeliveryState(dispute), dispute.ResolvedAtUtc, dispute.ResolutionNote, evidence, letter);
}
