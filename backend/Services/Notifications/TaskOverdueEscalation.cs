using System.Security.Claims;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services.Tasks;

namespace PayPlanner.Api.Services.Notifications;

public sealed class TaskOverdueEscalation(
    PaymentContext db,
    IRealtimeNotificationPublisher realtime,
    TimeProvider clock,
    ILogger<TaskOverdueEscalation> logger)
{
    public const string SettingKey = "tasks.overdueEscalation";
    internal const string FirstEvent = "overdueEscalation";
    internal const string RepeatEvent = "overdueEscalationRepeat";
    private const string InitialCycle = "initial";
    private const int PageSize = 50;
    private static readonly TimeSpan Delay = TimeSpan.FromHours(24);
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);

    internal static bool IsEvent(string type) => type is FirstEvent or RepeatEvent;

    public sealed record Route(TaskOverdueEscalationSettingsDto Settings, string Token);
    public sealed record Cursor(DateTime DueAt, int TaskId);
    private sealed record Candidate(int Id, DateTime DueAt, string? Cycle, bool Visible);

    public static Route? ReadRoute(string? value)
    {
        if (string.IsNullOrWhiteSpace(value)) return null;
        try
        {
            var route = JsonSerializer.Deserialize<Route>(value, JsonOptions);
            return route?.Settings is not null && Guid.TryParseExact(route.Token, "N", out _) ? route : null;
        }
        catch (JsonException) { return null; }
    }

    public static string WriteRoute(TaskOverdueEscalationSettingsDto settings)
        => JsonSerializer.Serialize(new Route(settings, Guid.NewGuid().ToString("N")), JsonOptions);

    public static async Task<DataVisibilityAccess?> ResolveRecipientAsync(
        PaymentContext db, TaskOverdueEscalationSettingsDto settings, CancellationToken ct)
    {
        if (!settings.Enabled || settings.RecipientUserId is not int userId || userId <= 0
            || settings.RecipientMode is not ("employee" or "department")) return null;
        if (settings.RecipientMode == "department"
            && (settings.DepartmentId is not int departmentId
                || !await db.Users.AsNoTracking().AnyAsync(user => user.Id == userId && user.DepartmentId == departmentId
                    && db.Departments.Any(department => department.Id == departmentId && department.IsActive), ct)))
            return null;

        var principal = new ClaimsPrincipal(new ClaimsIdentity(
            [new Claim(ClaimTypes.NameIdentifier, userId.ToString())], "task-overdue-escalation"));
        var access = await db.ResolveSectionAccessAsync(principal, RolePermissionCatalog.Tasks, ct, requireApprovedUser: true);
        return access?.Permission?.CanView == true ? access.Visibility : null;
    }

    private IQueryable<TaskJournalItem> ActiveTasks()
        => db.TaskJournalItems.Where(task => task.Status == "new" || task.Status == "inProgress" || task.Status == "waiting"
            || task.Status == "onApproval" || task.Status == "approved" || task.Status == "revision" || task.Status == "overdueApproval");

    private IQueryable<SystemSetting> RouteSetting() => db.SystemSettings.Where(setting => setting.Key == SettingKey);

    private async Task<Route?> LoadLockedEnabledRouteAsync(CancellationToken ct)
    {
        // The settings row serializes staging and delivery with route changes across workers.
        var current = await RouteSetting().Select(setting => setting.Value).SingleOrDefaultAsync(ct);
        if (ReadRoute(current)?.Settings.Enabled != true) return null;
        await RouteSetting().ExecuteUpdateAsync(update => update.SetProperty(setting => setting.UpdatedAt, setting => setting.UpdatedAt), ct);
        var route = ReadRoute(await RouteSetting().Select(setting => setting.Value).SingleOrDefaultAsync(ct));
        return route?.Settings.Enabled == true ? route : null;
    }

    public async Task<Cursor?> StageBatchAsync(Cursor? cursor, CancellationToken ct)
    {
        // Skip writing a transaction for the default disabled setting.
        if (ReadRoute(await RouteSetting().Select(setting => setting.Value).SingleOrDefaultAsync(ct))?.Settings.Enabled != true)
            return null;
        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        var route = await LoadLockedEnabledRouteAsync(ct);
        if (route is null) return null;
        var now = clock.GetUtcNow().UtcDateTime;
        var cutoff = now - Delay;
        var tasks = ActiveTasks().Where(task => task.DueAt <= cutoff);
        var recipient = await ResolveRecipientAsync(db, route.Settings, ct);
        if (recipient is null)
        {
            if (await tasks.AnyAsync(ct)) logger.LogWarning("Overdue task escalation has no active route with task viewing rights.");
            return null;
        }

        var stagedRounds = db.TaskStatusNotificationOutboxes.IgnoreQueryFilters()
            .Where(item => (item.EventType == FirstEvent || item.EventType == RepeatEvent)
                && (item.CompletedAt == null || item.OverdueEscalationDeliveredAt != null));
        var repeatCutoff = cutoff - Delay;
        tasks = tasks.Where(task =>
            !stagedRounds.Any(item => item.TaskJournalItemId == task.Id && item.EventType == FirstEvent
                && item.StatusTransitionToken == (task.OverdueEscalationCycleToken ?? InitialCycle))
            || (task.DueAt <= repeatCutoff
                && stagedRounds.Any(item => item.TaskJournalItemId == task.Id && item.EventType == FirstEvent
                    && item.StatusTransitionToken == (task.OverdueEscalationCycleToken ?? InitialCycle)
                    && item.OverdueEscalationDeliveredAt <= cutoff)
                && !stagedRounds.Any(item => item.TaskJournalItemId == task.Id && item.EventType == RepeatEvent
                    && item.StatusTransitionToken == (task.OverdueEscalationCycleToken ?? InitialCycle))));

        if (cursor is not null)
            tasks = tasks.Where(task => task.DueAt > cursor.DueAt || (task.DueAt == cursor.DueAt && task.Id > cursor.TaskId));
        var visible = ActiveTasks().ApplyTaskVisibility(recipient, db);
        var candidates = await tasks.OrderBy(task => task.DueAt).ThenBy(task => task.Id)
            .Select(task => new Candidate(task.Id, task.DueAt, task.OverdueEscalationCycleToken, visible.Any(item => item.Id == task.Id)))
            .Take(PageSize).ToArrayAsync(ct);
        if (candidates.Length == 0) return null;

        var keys = candidates.Where(task => task.Visible)
            .SelectMany(task => new[] { EventKey(task, FirstEvent), EventKey(task, RepeatEvent) }).ToArray();
        var events = keys.Length == 0 ? new Dictionary<string, TaskStatusNotificationOutbox>()
            : await db.TaskStatusNotificationOutboxes.Where(item => keys.Contains(item.EventKey))
                .ToDictionaryAsync(item => item.EventKey, ct);
        foreach (var candidate in candidates.Where(task => task.Visible))
        {
            var first = events.GetValueOrDefault(EventKey(candidate, FirstEvent));
            if (first?.OverdueEscalationDeliveredAt is not { } firstDeliveredAt)
                StageRound(candidate, FirstEvent, route.Token, first, now);
            else if (firstDeliveredAt <= cutoff && candidate.DueAt <= cutoff - Delay)
                StageRound(candidate, RepeatEvent, route.Token, events.GetValueOrDefault(EventKey(candidate, RepeatEvent)), now);
        }
        var hiddenCount = candidates.Count(task => !task.Visible);
        if (hiddenCount > 0)
            logger.LogDebug("Overdue escalation was skipped for {Count} tasks outside the configured recipient's visibility.", hiddenCount);

        await db.SaveChangesAsync(ct);
        await transaction.CommitAsync(ct);
        var last = candidates[^1];
        return candidates.Length == PageSize ? new Cursor(last.DueAt, last.Id) : null;
    }

    private static string EventKey(Candidate candidate, string type)
        => $"task-overdue:{candidate.Id}:{candidate.Cycle ?? InitialCycle}:{type}";

    private void StageRound(Candidate task, string type, string routeToken, TaskStatusNotificationOutbox? existing, DateTime now)
    {
        if (existing is null)
        {
            db.TaskStatusNotificationOutboxes.Add(new TaskStatusNotificationOutbox
            {
                TaskJournalItemId = task.Id,
                EventKey = EventKey(task, type),
                EventType = type,
                StatusTransitionToken = task.Cycle ?? InitialCycle,
                OverdueEscalationRouteToken = routeToken,
                CreatedAt = now
            });
        }
        else if (existing.CompletedAt.HasValue && !existing.OverdueEscalationDeliveredAt.HasValue)
        {
            // A skipped delivery does not consume the business round if a valid route becomes available again.
            existing.OverdueEscalationRouteToken = routeToken;
            existing.CompletedAt = null;
            existing.Attempts = 0;
        }
    }

    internal async Task<bool> DeliverClaimAsync(long id, string leaseToken, CancellationToken ct)
    {
        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        var route = await LoadLockedEnabledRouteAsync(ct);
        var now = clock.GetUtcNow().UtcDateTime;
        var owned = db.TaskStatusNotificationOutboxes.IgnoreQueryFilters().Where(item => item.Id == id && item.CompletedAt == null
            && item.LeaseToken == leaseToken && item.LeaseUntil > now);
        if (await owned.ExecuteUpdateAsync(update => update.SetProperty(item => item.LeaseToken, item => item.LeaseToken), ct) != 1)
            return false;
        var item = await owned.SingleAsync(ct);
        UserNotification? notification = null;
        var cutoff = now - Delay;
        if (route is not null && route.Token == item.OverdueEscalationRouteToken
            && route.Settings.RecipientUserId is int userId)
        {
            if (db.Database.IsNpgsql())
            {
                await TaskDeadlineRequestLease.LockTaskAccessOnPostgresAsync(db, userId, item.TaskJournalItemId, ct);
                if (route.Settings.DepartmentId is int departmentId)
                    await db.Database.ExecuteSqlInterpolatedAsync(
                        $"SELECT \"Id\" FROM \"Departments\" WHERE \"Id\" = {departmentId} FOR SHARE NOWAIT", ct);
            }
            var task = ActiveTasks().Where(task => task.Id == item.TaskJournalItemId && task.DueAt <= cutoff
                && (task.OverdueEscalationCycleToken ?? InitialCycle) == item.StatusTransitionToken);
            var recipient = await ResolveRecipientAsync(db, route.Settings, ct);
            if (recipient is not null && await task.ApplyTaskVisibility(recipient, db).AnyAsync(ct))
            {
                var envelope = new NotificationEventEnvelope(
                    recipient.UserId,
                    UserNotificationTypes.TaskOverdueEscalation,
                    item.EventKey,
                    item.EventType == RepeatEvent ? "Задача всё ещё просрочена" : "Задача просрочена",
                    "Откройте карточку, чтобы посмотреть актуальный срок и статус задачи.",
                    "task",
                    item.TaskJournalItemId,
                    item.TaskJournalItemId);
                notification = NotificationService.StageInboxNotification(db, envelope, envelope.EffectiveType, clock.GetUtcNow().UtcDateTime);
                item.OverdueEscalationDeliveredAt = notification.CreatedAt;
            }
            else logger.LogDebug("Overdue escalation event {EventId} is obsolete or has no eligible recipient.", id);
        }
        item.CompletedAt = clock.GetUtcNow().UtcDateTime;
        item.LeaseToken = null;
        item.LeaseUntil = null;
        // The inbox notification and the successful business round commit together.
        await db.SaveChangesAsync(ct);
        await transaction.CommitAsync(ct);
        if (notification is not null)
        {
            try { await realtime.PublishUserNotificationAsync(notification, toastEnabled: false, cancellationToken: ct); }
            catch (Exception error) { logger.LogWarning(error, "Overdue escalation event {EventId} is in the inbox; live refresh failed.", id); }
        }
        return true;
    }
}
