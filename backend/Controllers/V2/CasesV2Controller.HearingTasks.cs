using Microsoft.AspNetCore.Mvc;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Cases;
using PayPlanner.Api.Services.Payments;

namespace PayPlanner.Api.Controllers.V2;

public partial class CasesV2Controller
{
    [HttpGet("court-task-settings")]
    public async Task<ActionResult<CourtTaskSettings>> GetCourtTaskSettings(CancellationToken ct)
    {
        if (!await _db.IsApprovedUserAdminAsync(User, ct)) return Forbid();
        return Ok(await CourtTaskSettings.LoadAsync(_db, ct));
    }

    [HttpPut("court-task-settings")]
    public async Task<ActionResult<CourtTaskSettings>> UpdateCourtTaskSettings(
        [FromBody] CourtTaskSettings? request, CancellationToken ct)
    {
        if (!await _db.IsApprovedUserAdminAsync(User, ct)) return Forbid();
        if (request is not { ValidIntervals: true, Version: not null })
            return BadRequest(new { message = "Укажите для каждого интервала целое число от 1 до 90 дней." });
        var conflict = new { message = "Настройки изменились. Обновите страницу и проверьте значения." };
        try
        {
            await using var transaction = await _db.Database.BeginTransactionAsync(ct);
            if (User.GetUserId() is not int actorId) return Forbid();
            await BalanceApplicationLease.PinActorAsync(_db, actorId, ct);
            if (!await _db.IsApprovedUserAdminAsync(User, ct)) return Forbid();
            if (_db.Database.IsNpgsql())
                await _db.Database.ExecuteSqlInterpolatedAsync(
                    $"SELECT \"Id\" FROM \"SystemSettings\" WHERE \"Key\" = {CourtTaskSettings.Key} FOR UPDATE NOWAIT", ct);
            var current = await CourtTaskSettings.LoadAsync(_db, ct);
            if (request.Version != current.Version) return Conflict(conflict);
            var updated = request with { Version = Guid.NewGuid().ToString("N") };
            await UpsertSystemSettingAsync(CourtTaskSettings.Key, updated.Serialize(), DateTime.UtcNow, ct);
            _db.SetAuditReason("Изменены правила автоматизации судебных задач.");
            await _db.SaveChangesAsync(ct);
            await transaction.CommitAsync(ct);
            return Ok(updated);
        }
        catch (Exception error) when ((error.InnerException ?? error) is
            PostgresException { SqlState: PostgresErrorCodes.LockNotAvailable or PostgresErrorCodes.UniqueViolation }
            or SqliteException { SqliteErrorCode: 5 or 6 } or SqliteException { SqliteExtendedErrorCode: 2067 })
        {
            return Conflict(conflict);
        }
    }

    [HttpGet("{id:int}/hearing-tasks")]
    public Task<ActionResult<HearingTaskReview>> GetHearingTasks(int id, CancellationToken ct)
        => ReviewHearingTasksAsync(id, null, ct);

    [HttpPost("{id:int}/hearing-tasks")]
    public async Task<ActionResult<HearingTaskReview>> ApplyHearingTask(
        int id, [FromBody] HearingTaskDecision? request, CancellationToken ct)
    {
        if (request is null || string.IsNullOrWhiteSpace(request.Key) || request.Key.Length > 100
            || request.Key != "case-assignee" && (request.HearingAt == default || request.DueAt == default)
            || request.Key == "case-assignee" && (request.TaskId.HasValue || !request.RememberAssignee)
            || request.Key != "case-assignee" && request.RememberAssignee && !request.AssigneeUserId.HasValue
            || request.TaskId is <= 0 || request.AssigneeUserId is <= 0 || request.ExpectedDefaultId is <= 0
            || (request.TaskId.HasValue ? request.TaskVersion?.Length != 64 : request.TaskVersion is not null))
            return BadRequest(new { message = "Выберите актуальную задачу предстоящего заседания." });
        return await ReviewHearingTasksAsync(id, request, ct);
    }

    private async Task<ActionResult<HearingTaskReview>> ReviewHearingTasksAsync(
        int id, HearingTaskDecision? request, CancellationToken ct)
    {
        var cases = await _db.ResolveSectionAccessAsync(User, RolePermissionCatalog.Cases, ct, requireApprovedUser: true);
        if (cases?.Permission?.CanView != true || request is not null && !cases.Permission.CanEdit) return Forbid();
        var visibleCases = _db.ClientCases.AsNoTracking().ApplyClientCaseVisibility(cases.Visibility);
        var tasks = await _db.ResolveSectionAccessAsync(User, RolePermissionCatalog.Tasks, ct, requireApprovedUser: true);
        if (request is not null)
        {
            if (!CanWriteHearingTask(tasks, request)) return Forbid();
            if (!await visibleCases.AnyAsync(item => item.Id == id, ct)) return NotFound();
        }

        HearingTaskReview? result = null;
        ClientCaseDeadlineTaskSyncService.HearingAssignment? assignment = null;
        var committed = false;
        var denied = false;
        async Task<bool> ReviewAsync()
        {
            // The checks above avoid locking hidden cases. Only the permissions read
            // inside the write transaction may authorize a change.
            if (request is not null)
            {
                denied = true;
                if (User.GetUserId() is not int actorId) return false;
                await BalanceApplicationLease.PinActorAsync(_db, actorId, ct);
                cases = await _db.ResolveSectionAccessAsync(User, RolePermissionCatalog.Cases, ct, requireApprovedUser: true);
                if (cases?.Permission is not { CanView: true, CanEdit: true }) return false;
                tasks = await _db.ResolveSectionAccessAsync(User, RolePermissionCatalog.Tasks, ct, requireApprovedUser: true);
                if (!CanWriteHearingTask(tasks, request)) return false;
                visibleCases = _db.ClientCases.AsNoTracking().ApplyClientCaseVisibility(cases.Visibility);
                denied = false;
            }
            var settings = await CourtTaskSettings.LoadAsync(_db, ct);
            if (tasks?.Permission?.CanView != true)
            {
                if (await visibleCases.AnyAsync(item => item.Id == id, ct))
                    result = new HearingTaskReview(id, settings.ShowHearingWizard, settings.SuggestHigherCourt, []);
                return false;
            }
            var clientCase = await visibleCases.Include(item => item.Client).Include(item => item.LegalEntity)
                .Include(item => item.CourtEvents).Include(item => item.ProceduralDeadlines)
                .AsSplitQuery().SingleOrDefaultAsync(item => item.Id == id, ct);
            if (clientCase is null) return false;
            var outcome = await ClientCaseDeadlineTaskSyncService.ReviewHearingsAsync(
                _db, clientCase, settings, tasks, cases.Permission.CanEdit, User.GetDisplayName(), request, ct);
            result = outcome.Review;
            assignment = outcome.Assignment;
            return outcome.Changed;
        }

        try
        {
            if (request is null) await ReviewAsync();
            else committed = await CaseTaskSyncScope.RunAsync(_db, id, ReviewAsync, ct);
        }
        catch (Exception error) when (CaseTaskSyncScope.IsRolledBackConflict(error))
        {
            return Conflict(new { message = "Заседание или задача изменились. Обновите список и проверьте выбор." });
        }
        if (denied) return Forbid();
        if (committed)
        {
            await _realtimePublisher.PublishTaskJournalChangedAsync(ct);
            if (_notificationService is not null && assignment is not null && User.GetUserId() is int actorId)
            {
                if (assignment.Created)
                    await _notificationService.NotifyTaskAssignedAsync(assignment.Task, User.GetDisplayName(), actorId, ct);
                else
                    await _notificationService.NotifyTaskReassignedAsync(assignment.Task, assignment.PreviousUserId,
                        assignment.PreviousName, ["Исполнитель"], User.GetDisplayName(), actorId, cancellationToken: ct);
            }
        }
        return result is null ? NotFound() : Ok(result);
    }

    private static bool CanWriteHearingTask(SectionAccessContext? tasks, HearingTaskDecision request)
        => tasks?.Permission is { CanView: true } permission
            && (!request.RememberAssignee || permission.CanCreate && (permission.CanEdit || permission.CanEditOthers))
            && (request.TaskId.HasValue ? permission.CanEdit || permission.CanEditOthers : permission.CanCreate);
}
