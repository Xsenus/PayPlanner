using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.LegalIntegrations;
using PayPlanner.Api.Services.Notifications;

namespace PayPlanner.Api.Controllers.V2;

public partial class CasesV2Controller
{
    public sealed record CourtSchedulerStatusDto(
        string State, int IntervalMinutes, int BatchSize, DateTime? NextBatchAt, DateTime? RunningSince);

    public sealed record CourtMonitoringStatusDto(
        int CaseId, bool MonitoringEnabled, bool CanManage, string SourceState, CourtSchedulerStatusDto Scheduler,
        DateTime? LastAttemptAt, DateTime? LastSuccessAt, DateTime? FailureStartedAt, bool HasError,
        int MyNotifications24Hours, int MyErrorNotifications24Hours);

    public sealed record CourtBatchSummaryDto(
        DateTime StartedAt, int Successful, int SourceErrors, int Skipped, int LinkedSuccessful, int LinkedFailed);

    public sealed record CourtMonitoringTotalsDto(
        int MonitoringEnabled, int Paused, int SourceErrors, int Stalled,
        int Notifications24Hours, int ErrorNotifications24Hours, int PendingNotifications, int BlockedNotifications,
        CourtBatchSummaryDto? LastBatch);

    public sealed record CourtSchedulerOverviewDto(CourtSchedulerStatusDto Scheduler, CourtMonitoringTotalsDto? Totals);

    private bool IsScheduledCourtCheckAllowed(ClientCase clientCase)
        => clientCase.Status == ClientCaseStatus.Open && clientCase.CourtSyncMonitoringEnabled
            && !ClientCaseStageClassifier.IsPretrial(clientCase)
            && ClientCaseCourtSyncSchedulerService.SupportsBackgroundSync(ResolveCourtSyncProvider(clientCase.CourtUrl));

    // The service uses an approved administrator for authorization and audit.
    // A background event is not that person's own action for notification suppression.
    private int CourtNotificationActorId(int? actorId)
        => User.Identity?.AuthenticationType == "CourtSyncScheduler" ? 0 : actorId ?? 0;

    [HttpGet("{id:int}/court-sync/status")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<ActionResult<CourtMonitoringStatusDto>> GetCourtMonitoringStatus(
        int id, CancellationToken ct, [FromServices] ClientCaseCourtSyncSchedulerService? scheduler = null)
    {
        if (!await HasCurrentCourtCheckActorAsync(ct)) return Unauthorized();
        var access = await ResolveCasesAccessAsync(ct);
        if (access?.Permission?.CanView != true) return Forbid();

        var item = await _db.ClientCases.AsNoTracking().ApplyClientCaseVisibility(access.Visibility)
            .Where(row => row.Id == id)
            .Select(row => new
            {
                row.Id,
                row.Status,
                row.Stage,
                row.CaseType,
                row.CourtUrl,
                row.CourtSyncMonitoringEnabled,
                row.CourtSyncLastAttemptAt,
                row.CourtSyncLastSuccessAt,
                row.CourtSyncFailureStartedAt,
                HasError = row.CourtSyncLastError != string.Empty
            }).SingleOrDefaultAsync(ct);
        if (item is null) return NotFound();

        var hasSource = !string.IsNullOrWhiteSpace(item.CourtUrl);
        var supported = hasSource && ClientCaseCourtSyncSchedulerService.SupportsBackgroundSync(ResolveCourtSyncProvider(item.CourtUrl));
        var sourceState = item.Status != ClientCaseStatus.Open ? "not-open"
            : ClientCaseStageClassifier.IsPretrial(item.Stage, item.CaseType) ? "pretrial"
            : !hasSource ? "unbound"
            : !supported ? "unsupported" : "ready";
        var canManage = access.Permission.CanEdit && access.Visibility.SeesAll && item.Status == ClientCaseStatus.Open
            && hasSource && (item.CourtSyncMonitoringEnabled || supported);
        var userId = User.GetUserId();
        var notifications = await CountCourtNotificationsAsync(_db.UserNotifications.AsNoTracking()
            .Where(row => row.RecipientUserId == userId && row.ObjectId == id), ct);

        return Ok(new CourtMonitoringStatusDto(item.Id, item.CourtSyncMonitoringEnabled, canManage, sourceState,
            await ReadCourtSchedulerStatusAsync(scheduler?.CurrentSchedule, ct),
            item.CourtSyncLastAttemptAt, item.CourtSyncLastSuccessAt, item.CourtSyncFailureStartedAt, item.HasError,
            notifications.Total, notifications.Errors));
    }

    [HttpGet("court-sync/status")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<ActionResult<CourtSchedulerOverviewDto>> GetCourtSchedulerOverview(
        CancellationToken ct, [FromServices] ClientCaseCourtSyncSchedulerService? scheduler = null)
    {
        if (!await HasCurrentCourtCheckActorAsync(ct)) return Unauthorized();
        var access = await ResolveCasesAccessAsync(ct);
        if (access?.Permission?.CanView != true) return Forbid();

        var schedule = scheduler?.CurrentSchedule;
        var status = await ReadCourtSchedulerStatusAsync(schedule, ct);
        if (!access.Visibility.IsAdmin) return Ok(new CourtSchedulerOverviewDto(status, null));

        var cutoff = DateTime.UtcNow.AddDays(-1);
        var visible = _db.ClientCases.AsNoTracking().ApplyClientCaseVisibility(access.Visibility);
        var cases = await visible.Where(row => row.Status == ClientCaseStatus.Open && row.CourtUrl != string.Empty)
            .GroupBy(_ => 1)
            .Select(group => new
            {
                MonitoringEnabled = group.Count(row => row.CourtSyncMonitoringEnabled),
                Paused = group.Count(row => !row.CourtSyncMonitoringEnabled),
                Errors = group.Count(row => row.CourtSyncMonitoringEnabled && row.CourtSyncLastError != string.Empty),
                Stalled = group.Count(row => row.CourtSyncMonitoringEnabled && row.CourtSyncLastError != string.Empty
                    && row.CourtSyncFailureStartedAt <= cutoff)
            }).SingleOrDefaultAsync(ct);

        var notifications = await CountCourtNotificationsAsync(_db.UserNotifications.AsNoTracking()
            .Where(row => visible.Any(item => item.Id == row.ObjectId)), ct);
        var queue = await _db.CaseCourtNotificationOutboxes.AsNoTracking()
            .Where(row => row.CompletedAt == null && row.NotificationCompletedAt == null
                && row.Kind != "journal" && row.Kind != "hearing-marker" && row.Kind != "decision-marker")
            .Where(row => visible.Any(item => item.Id == row.ClientCaseId))
            .GroupBy(_ => 1)
            .Select(group => new
            {
                Pending = group.Count(row => row.BlockedAt == null),
                Blocked = group.Count(row => row.BlockedAt != null)
            }).SingleOrDefaultAsync(ct);

        var batch = schedule?.LastBatch;
        var totals = new CourtMonitoringTotalsDto(cases?.MonitoringEnabled ?? 0, cases?.Paused ?? 0,
            cases?.Errors ?? 0, cases?.Stalled ?? 0, notifications.Total, notifications.Errors,
            queue?.Pending ?? 0, queue?.Blocked ?? 0,
            batch is null || batch.MissingAdmin ? null : new CourtBatchSummaryDto(batch.StartedAt, batch.Successful,
                batch.SourceErrors, batch.Skipped, batch.LinkedSuccessful, batch.LinkedFailed));
        return Ok(new CourtSchedulerOverviewDto(status, totals));
    }

    private async Task<CourtSchedulerStatusDto> ReadCourtSchedulerStatusAsync(
        ClientCaseCourtSyncSchedulerService.Schedule? schedule, CancellationToken ct)
    {
        var settings = await ResolveCourtSyncSettingsAsync(ct);
        var background = _configuration.GetValue("BackgroundServices:Enabled", true);
        var enabled = background && settings.IsEnabled && settings.FeatureFlagEnabled;
        var state = !background ? "background-off"
            : !settings.IsEnabled ? "disabled"
            : !settings.FeatureFlagEnabled ? "feature-off"
            : schedule?.RunningSince is not null ? "running"
            : schedule?.NextAt is null ? "unavailable"
            : schedule.Failed ? "failed"
            : schedule.LastBatch?.MissingAdmin == true ? "no-admin" : "scheduled";
        // The system job records successful wakeups even when the switch is off.
        // Only the worker's current timer and real batches describe court checks.
        return new(state, settings.IntervalMinutes, settings.BatchSize, enabled ? schedule?.NextAt : null,
            enabled ? schedule?.RunningSince : null);
    }

    private static async Task<(int Total, int Errors)> CountCourtNotificationsAsync(
        IQueryable<UserNotification> query, CancellationToken ct)
    {
        var since = DateTime.UtcNow.AddDays(-1);
        var counts = await query.Where(row => row.CreatedAt >= since && row.DeletedAt == null && row.ObjectType == "case")
            .Where(row => row.Type == UserNotificationTypes.CaseCourtEvent || row.Type == UserNotificationTypes.CourtHearing
                || row.Type == UserNotificationTypes.CourtStatusChanged || row.Type == UserNotificationTypes.CourtDecisionRecorded
                || row.Type == UserNotificationTypes.CourtDecisionPublished || row.Type == UserNotificationTypes.CourtSyncFailed
                || row.Type == UserNotificationTypes.CaseProceduralDeadline
                || (row.Type == UserNotificationTypes.SystemAdminWarning && row.EventKey.Contains(":court-sync-stalled:")))
            .GroupBy(_ => 1)
            .Select(group => new
            {
                Total = group.Count(),
                Errors = group.Count(row => row.Type == UserNotificationTypes.CourtSyncFailed || row.Type == UserNotificationTypes.SystemAdminWarning)
            }).SingleOrDefaultAsync(ct);
        return (counts?.Total ?? 0, counts?.Errors ?? 0);
    }
}
