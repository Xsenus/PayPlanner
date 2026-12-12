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
    private const string DetailsTaskUnavailable = "Не удалось назначить задачу по реквизитам. Проверьте доступ к делу и исполнителя.";
    private const string DetailsLetter = "Просим подтвердить банковские реквизиты получателя возврата. Передайте подписанное подтверждение по согласованному защищённому каналу. Не указывайте реквизиты в комментариях к задаче.";

    [HttpPost("{id:int}/termination-refund/details")]
    public Task<ActionResult<ContractTerminationRefundDetailsRequestDto>> RequestRefundDetails(int id,
        [FromBody] RequestTerminationRefundDetails request, CancellationToken ct)
        => EditRefundDetailsAsync(id, request.Version, null, ct);

    [HttpPost("{id:int}/termination-refund/details/confirm")]
    public Task<ActionResult<ContractTerminationRefundDetailsRequestDto>> ConfirmRefundDetails(int id,
        [FromBody] ConfirmTerminationRefundDetails request, CancellationToken ct)
        => EditRefundDetailsAsync(id, request.Version, request, ct);

    private async Task<ActionResult<ContractTerminationRefundDetailsRequestDto>> EditRefundDetailsAsync(int id,
        string version, ConfirmTerminationRefundDetails? confirmation, CancellationToken ct)
    {
        if (User.GetUserId() is not int actor || actor <= 0) return Unauthorized();
        if (await CheckTerminationWriteAccessAsync(id, ct) is { } denied) return denied;
        if (!await CanPrepareTerminationRefundAsync(ct)) return Forbid();
        var token = ReadTerminationWorkToken(version);
        if (token is null) return Conflict(new { message = RefundProofChanged });
        var document = confirmation is null ? null : await ReadAvailableTerminationEvidenceAsync(id, confirmation.DocumentId, ct);
        if (confirmation is not null && (document is null || document.Version != confirmation.DocumentVersion))
            return Conflict(new { message = RefundDetailsRequired });

        return await FinancialSourceLease.RunAsync<ContractTerminationRefundDetailsRequestDto>(_db, async lease =>
        {
            await lease.AcquireContractTerminationAsync(id, null, ct);
            var contract = await LoadEditableContractDetailAsync(id, ct);
            if (contract is null) return NotFound();
            if (await CheckTerminationWriteAccessAsync(id, ct) is { } forbidden) return forbidden;
            if (!await CanPrepareTerminationRefundAsync(ct) || await ResolveTerminationReconciliationAccessAsync(ct) is null)
                return Forbid();
            var draft = await ActiveTerminationDrafts(id).AsNoTracking().SingleOrDefaultAsync(ct);
            if (draft is null || IsTerminationClosed(contract) || await ScopedTerminationRefunds(id).IgnoreQueryFilters().AnyAsync(ct)
                || await ScopedTerminationBalanceCredits(id).IgnoreQueryFilters().AnyAsync(ct))
                return Conflict(new { message = TerminationDraftChanged });
            var read = await ResolveRefundPlanAsync(contract, draft, ct);
            if (read.Result is { } problem) return problem;
            var plan = read.Value!;
            if (token != TerminationRefundToken(draft, plan)) return Conflict(new { message = RefundProofChanged });
            var caseId = plan.Proof.CaseId;
            var financial = plan.Act.Financial;
            if (await ReadWorkDisputeCaseAsync(contract, draft, caseId, financial.ClientId, financial.LegalEntityId, ct) is null)
                return Forbid();
            await lease.AcquireTerminationEvidenceAsync([caseId], [plan.Proof.Id, document?.Id ?? 0], ct);
            if (await ReadTerminationEvidenceAsync(id, plan.Proof.Id, ct) != plan.Proof)
                return Conflict(new { message = RefundProofChanged });
            var currentTaskId = await _db.ContractTerminationRefundDetailsRequests.IgnoreQueryFilters().AsNoTracking()
                .Where(item => item.ProcessId == draft.Id).Select(item => (int?)item.TaskId).SingleOrDefaultAsync(ct);
            if (currentTaskId.HasValue) await lease.AcquireTerminationWorkTasksAsync([currentTaskId.Value], ct);
            var row = await _db.ContractTerminationRefundDetailsRequests.IgnoreQueryFilters().Include(item => item.Task)
                .SingleOrDefaultAsync(item => item.ProcessId == draft.Id, ct);
            var now = DateTime.UtcNow;
            var changed = false;
            if (confirmation is null)
            {
                if (row is null || row.ReconciliationVersionId != plan.Act.VersionId
                    || row.Task.ClientCaseId != caseId || _db.Entry(row.Task).Property<bool>("IsDeleted").CurrentValue || row.Task.Status == "cancelled"
                    || row.Task.Status == "done" && !row.ConfirmedAtUtc.HasValue)
                {
                    var task = await TerminationReconciliationSignatureTasks.CreateRefundDetailsTaskAsync(
                        _db, plan.Act.VersionId, caseId, actor, now, ct);
                    if (task is null) return Conflict(new { message = DetailsTaskUnavailable });
                    if (row is not null)
                        await TerminationRefundControl.FinishDetailsTasksAsync(_db, row, now, false, ct);
                    else
                    {
                        row = new ContractTerminationRefundDetailsRequest { ProcessId = draft.Id };
                        _db.ContractTerminationRefundDetailsRequests.Add(row);
                    }
                    row.Task = task;
                    row.ReconciliationVersionId = plan.Act.VersionId;
                    row.EscalationTaskId = null;
                    row.RequestedAtUtc = now;
                    row.ConfirmedDocumentId = row.ConfirmedDocumentVersion = row.ConfirmedByUserId = null;
                    row.ConfirmedAtUtc = null;
                    changed = true;
                }
            }
            else
            {
                if (row is null || row.TaskId != confirmation.TaskId || row.ReconciliationVersionId != plan.Act.VersionId
                    || _db.Entry(row.Task).Property<bool>("IsDeleted").CurrentValue || row.Task.Status == "cancelled" || row.Task.ClientCaseId != caseId
                    || row.Task.AssigneeUserId != actor) return Forbid();
                if (document is null || document.CaseId != caseId || document.Id == plan.Proof.Id
                    || await ReadTerminationEvidenceAsync(id, document.Id, ct) != document)
                    return Conflict(new { message = RefundDetailsRequired });
                if (row.ConfirmedDocumentId != document.Id || row.ConfirmedDocumentVersion != document.Version)
                {
                    if (row.ConfirmedDocumentId is int priorId
                        && await ReadTerminationEvidenceAsync(id, priorId, ct) is { } previous
                        && previous.Version == row.ConfirmedDocumentVersion)
                        return Conflict(new { message = RefundProofChanged });
                    row.ConfirmedDocumentId = document.Id;
                    row.ConfirmedDocumentVersion = document.Version;
                    row.ConfirmedAtUtc = now;
                    row.ConfirmedByUserId = actor;
                    await TerminationRefundControl.FinishDetailsTasksAsync(_db, row, now, true, ct);
                    changed = true;
                }
            }
            if (changed)
            {
                await _db.SaveChangesAsync(ct);
                _db.ObjectAuditEvents.Add(new ObjectAuditEvent
                {
                    ObjectType = "contract",
                    ObjectId = id,
                    Action = confirmation is null ? "TERM_REFUND_DETAILS_REQUESTED" : "TERM_REFUND_DETAILS_CONFIRMED",
                    Description = confirmation is null ? "Назначен запрос реквизитов для возврата." : "Подтверждён документ с реквизитами для возврата.",
                    ActorUserId = actor,
                    CreatedAt = now,
                    MetadataJson = System.Text.Json.JsonSerializer.Serialize(new { row.TaskId, row.ReconciliationVersionId, row.ConfirmedDocumentId, row.ConfirmedDocumentVersion }),
                });
                await _db.SaveChangesAsync(ct);
            }
            var view = await ReadRefundDetailsAsync(id, row, plan, ct);
            if (view is null) return Conflict(new { message = DetailsTaskUnavailable });
            await lease.CommitAsync(ct);
            return Ok(view);
        }, ct);
    }

    private async Task<ContractTerminationRefundDetailsRequestDto?> ReadRefundDetailsAsync(int id,
        ContractTerminationRefundDetailsRequest? row, RefundPlan plan, CancellationToken ct)
    {
        if (row is null || row.ReconciliationVersionId != plan.Act.VersionId
            || row.Task.Status == "cancelled" || row.Task.ClientCaseId != plan.Proof.CaseId
            || row.Task.Status == "done" && !row.ConfirmedAtUtc.HasValue) return null;
        var access = await _db.ResolveSectionAccessAsync(User, RolePermissionCatalog.Tasks, ct, requireApprovedUser: true);
        if (access?.Permission?.CanView != true || !await _db.TaskJournalItems.AsNoTracking()
                .ApplyTaskVisibility(access.Visibility, _db).AnyAsync(item => item.Id == row.TaskId, ct)) return null;
        var proof = row.ConfirmedDocumentId is int documentId ? await ReadTerminationEvidenceAsync(id, documentId, ct) : null;
        var confirmed = proof is not null && proof.Version == row.ConfirmedDocumentVersion && proof.CaseId == plan.Proof.CaseId;
        return new(row.TaskId, plan.Proof.CaseId, row.Task.AssigneeName, row.Task.DueAt, row.RequestedAtUtc, DetailsLetter,
            confirmed ? proof!.ToDto() : null, !confirmed && row.Task.AssigneeUserId == User.GetUserId(),
            !confirmed && row.RequestedAtUtc <= DateTime.UtcNow.AddDays(-5));
    }
}
