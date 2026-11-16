using System.Globalization;
using System.Security.Claims;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services;

namespace PayPlanner.Api.Services.Notifications;

internal static class TaskReminderDeliveryGuard
{
    internal static async Task<(string? Title, string? Reminder, string? CancellationCode)> ReadCurrentMaxReminderAsync(PaymentContext context,
        IQueryable<TaskJournalItem> visibleTasks, int taskId, int recipientUserId, string eventKey,
        string? metadataJson, TimeProvider timeProvider, CancellationToken ct)
    {
        var parts = eventKey.Split(':', 6);
        if (parts.Length != 5 || parts[0] != "task" || parts[2] != "reminder"
            || !int.TryParse(parts[1], NumberStyles.None, CultureInfo.InvariantCulture, out var sourceTaskId)
            || sourceTaskId != taskId)
            return (null, null, "task-reminder-schedule-unconfirmed");

        var reminder = parts[3];
        // Read the time zone first so a slow settings query cannot make the final task check stale.
        var zone = await ResolveScheduleTimeZoneAsync(context, recipientUserId, reminder, ct);
        var task = await visibleTasks.Where(item => item.Id == taskId)
            .Select(item => new
            {
                item.Title,
                item.DueAt,
                item.RemindersJson,
                item.ChannelsJson,
                Status = item.Status.Trim().ToLower(),
                IsAssigned = item.AssigneeUserId == recipientUserId
                    || item.Participants.Any(participant => participant.UserId == recipientUserId
                        && participant.Role.ToLower() == "assignee"),
            })
            .SingleOrDefaultAsync(ct);
        if (task is null)
            return (null, null, "task-access-revoked");
        if (task.Status is "done" or "cancelled")
            return (null, null, "task-reminder-task-closed");
        if (!task.IsAssigned)
            return (null, null, "task-reminder-recipient-not-assigned");

        // MAX is queued from the CRM notification created by the task's in-app channel.
        if (!HasInAppChannel(task.ChannelsJson)
            || !ContainsSetting(task.RemindersJson, reminder))
            return (null, null, "task-reminder-settings-changed");

        var originalDueAtMatches = CompareOriginalDueAt(metadataJson, task.DueAt);
        // The daily key identifies the local dispatch day, not the deadline that was already overdue.
        if (reminder == "dailyOverdue" && originalDueAtMatches is null)
            return (null, null, "task-reminder-schedule-unconfirmed");

        return originalDueAtMatches != false
            && MatchesCurrentSchedule(task.DueAt, reminder, parts[4], timeProvider.GetUtcNow().UtcDateTime, zone)
            ? (task.Title, reminder, null)
            : (null, null, "task-reminder-outside-current-schedule");
    }

    internal static async Task<bool> MatchesCurrentScheduleAsync(PaymentContext context, int recipientUserId,
        DateTime taskDueAt, string reminder, string dateKey, DateTime nowUtc, CancellationToken ct)
        => MatchesCurrentSchedule(taskDueAt, reminder, dateKey, nowUtc,
            await ResolveScheduleTimeZoneAsync(context, recipientUserId, reminder, ct));

    private static Task<TimeZoneInfo> ResolveScheduleTimeZoneAsync(PaymentContext context, int recipientUserId,
        string reminder, CancellationToken ct)
        => reminder == "dailyOverdue"
            ? CalendarTimeZoneHelper.ResolveUserTimeZoneAsync(context, recipientUserId, ct)
            : Task.FromResult(TimeZoneInfo.Utc);

    private static bool MatchesCurrentSchedule(DateTime taskDueAt, string reminder, string dateKey, DateTime nowUtc, TimeZoneInfo zone)
    {
        var dueAt = DateTime.SpecifyKind(taskDueAt, DateTimeKind.Utc);
        var expectedKey = reminder == "dailyOverdue"
            ? CalendarTimeZoneHelper.ToUserLocal(nowUtc, zone).ToString("yyyyMMdd", CultureInfo.InvariantCulture)
            : dueAt.ToString("yyyyMMddHHmmss", CultureInfo.InvariantCulture);
        return dateKey == expectedKey
            && TaskJournalReminderNotificationService.IsReminderDue(dueAt, reminder, nowUtc, zone);
    }

    internal static bool MatchesOriginalDueAt(string? metadataJson, DateTime currentDueAt)
        => CompareOriginalDueAt(metadataJson, currentDueAt) != false;

    private static bool HasCurrentOriginalDueAt(string reminder, string? metadataJson, DateTime currentDueAt)
    {
        var matches = CompareOriginalDueAt(metadataJson, currentDueAt);
        // An ordinary key records the deadline, while a daily key records only the local dispatch day.
        return matches is true || (matches is null && reminder != "dailyOverdue");
    }

    private static bool? CompareOriginalDueAt(string? metadataJson, DateTime currentDueAt)
    {
        if (string.IsNullOrWhiteSpace(metadataJson)) return null;
        try
        {
            using var metadata = JsonDocument.Parse(metadataJson);
            if (metadata.RootElement.ValueKind != JsonValueKind.Object) return false;
            if (!metadata.RootElement.TryGetProperty("dueAt", out var dueAt)) return null;
            return dueAt.ValueKind == JsonValueKind.String && dueAt.TryGetDateTime(out var originalDueAt)
                && CalendarTimeZoneHelper.NormalizeUtcInstant(originalDueAt)
                    == CalendarTimeZoneHelper.NormalizeUtcInstant(currentDueAt);
        }
        catch (JsonException)
        {
            return false;
        }
    }

    private static bool ContainsSetting(string? json, string value)
    {
        if (string.IsNullOrWhiteSpace(json)) return false;
        try { return JsonSerializer.Deserialize<string[]>(json)?.Contains(value, StringComparer.OrdinalIgnoreCase) == true; }
        catch (JsonException) { return false; }
    }

    internal static bool HasInAppChannel(string? channelsJson)
        => ContainsSetting(channelsJson, NotificationChannels.InApp);

    internal static async Task<bool> CanSendWebPushAsync(PaymentContext context, UserNotification notification,
        TimeProvider timeProvider, CancellationToken ct)
    {
        if (notification.Type != UserNotificationTypes.TaskReminder)
            return true;

        if (notification.ObjectType == "task" && notification.ObjectId.HasValue
            && notification.TaskJournalItemId.HasValue && notification.ObjectId != notification.TaskJournalItemId)
            return false;

        // Older inbox entries may have only the generic task reference.
        var taskId = notification.TaskJournalItemId
            ?? (notification.ObjectType == "task" ? notification.ObjectId : null);
        if (taskId is not > 0) return false;

        var parts = notification.EventKey.Split(':', 6);
        if (parts.Length != 5 || parts[0] != "task" || parts[2] != "reminder"
            || !int.TryParse(parts[1], NumberStyles.None, CultureInfo.InvariantCulture, out var sourceTaskId)
            || sourceTaskId != taskId)
            return false;

        var recipientId = notification.RecipientUserId;
        var preferences = await MaxNotificationRecipientPolicy.LoadAsync(context, [recipientId], ct);
        if (!preferences.TryGetValue(recipientId, out var preference)
            || !UserNotificationPreferenceSettings.IsChannelEnabled(preference, notification.Type, NotificationChannels.WebPush))
            return false;

        var principal = new ClaimsPrincipal(new ClaimsIdentity(
            [new Claim(ClaimTypes.NameIdentifier, recipientId.ToString(CultureInfo.InvariantCulture))], "WebPush"));
        // Task reads also allow own visibility for legacy roles without any configured permissions.
        var access = await context.ResolveSectionAccessAsync(principal, RolePermissionCatalog.Tasks, ct, requireApprovedUser: true);
        if (access is null) return false;

        var reminder = parts[3];
        var zone = await ResolveScheduleTimeZoneAsync(context, recipientId, reminder, ct);
        var task = await context.TaskJournalItems.AsNoTracking()
            .ForCurrentAssignee(recipientId)
            .Where(item => item.Id == taskId)
            .ApplyTaskVisibility(access.Visibility, context)
            .Select(item => new { item.DueAt, item.RemindersJson, item.ChannelsJson })
            .SingleOrDefaultAsync(ct);
        return task is not null && HasInAppChannel(task.ChannelsJson)
            && ContainsSetting(task.RemindersJson, reminder)
            && HasCurrentOriginalDueAt(reminder, notification.MetadataJson, task.DueAt)
            && MatchesCurrentSchedule(task.DueAt, reminder, parts[4], timeProvider.GetUtcNow().UtcDateTime, zone);
    }

    internal static IQueryable<TaskJournalItem> ForCurrentAssignee(
        this IQueryable<TaskJournalItem> tasks, int recipientUserId)
        => tasks.WhereOpenForTaskNotification().Where(task =>
            task.AssigneeUserId == recipientUserId
                || task.Participants.Any(participant => participant.UserId == recipientUserId
                    && participant.Role.ToLower() == "assignee"));

    internal static IQueryable<TaskJournalItem> WhereOpenForTaskNotification(
        this IQueryable<TaskJournalItem> tasks, string? sameTransitionToken = null)
        => tasks.Where(task => (task.Status.Trim().ToLower() != "done"
                && task.Status.Trim().ToLower() != "cancelled")
            || (sameTransitionToken != null && task.StatusTransitionToken == sameTransitionToken));
}
