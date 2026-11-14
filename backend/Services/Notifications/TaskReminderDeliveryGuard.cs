using System.Globalization;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services;

namespace PayPlanner.Api.Services.Notifications;

internal static class TaskReminderDeliveryGuard
{
    internal static async Task<string?> ReadCurrentMaxTitleAsync(PaymentContext context,
        IQueryable<TaskJournalItem> visibleTasks, int taskId, int recipientUserId, string eventKey, DateTime nowUtc,
        CancellationToken ct)
    {
        var parts = eventKey.Split(':', 6);
        if (parts.Length != 5 || parts[0] != "task" || parts[2] != "reminder"
            || !int.TryParse(parts[1], NumberStyles.None, CultureInfo.InvariantCulture, out var sourceTaskId)
            || sourceTaskId != taskId)
            return null;

        var task = await visibleTasks.ForCurrentAssignee(recipientUserId)
            .Where(item => item.Id == taskId)
            .Select(item => new { item.Title, item.DueAt, item.RemindersJson, item.ChannelsJson })
            .SingleOrDefaultAsync(ct);
        // MAX is queued from the CRM notification created by the task's in-app channel.
        if (task is null || !ContainsSetting(task.ChannelsJson, NotificationChannels.InApp)
            || !ContainsSetting(task.RemindersJson, parts[3]))
            return null;

        return await MatchesCurrentScheduleAsync(context, recipientUserId, task.DueAt, parts[3], parts[4], nowUtc, ct)
            ? task.Title : null;
    }

    internal static async Task<bool> MatchesCurrentScheduleAsync(PaymentContext context, int recipientUserId,
        DateTime taskDueAt, string reminder, string dateKey, DateTime nowUtc, CancellationToken ct)
    {
        var dueAt = DateTime.SpecifyKind(taskDueAt, DateTimeKind.Utc);
        var zone = reminder == "dailyOverdue"
            ? await CalendarTimeZoneHelper.ResolveUserTimeZoneAsync(context, recipientUserId, ct)
            : TimeZoneInfo.Utc;
        var expectedKey = reminder == "dailyOverdue"
            ? CalendarTimeZoneHelper.ToUserLocal(nowUtc, zone).ToString("yyyyMMdd", CultureInfo.InvariantCulture)
            : dueAt.ToString("yyyyMMddHHmmss", CultureInfo.InvariantCulture);
        return dateKey == expectedKey
            && TaskJournalReminderNotificationService.IsReminderDue(dueAt, reminder, nowUtc, zone);
    }

    private static bool ContainsSetting(string? json, string value)
    {
        if (string.IsNullOrWhiteSpace(json)) return false;
        try { return JsonSerializer.Deserialize<string[]>(json)?.Contains(value, StringComparer.OrdinalIgnoreCase) == true; }
        catch (JsonException) { return false; }
    }

    internal static Task<bool> CanSendAsync(PaymentContext context, UserNotification notification, CancellationToken ct)
    {
        if (notification.Type != UserNotificationTypes.TaskReminder)
            return Task.FromResult(true);

        if (notification.ObjectType == "task" && notification.ObjectId.HasValue
            && notification.TaskJournalItemId.HasValue && notification.ObjectId != notification.TaskJournalItemId)
            return Task.FromResult(false);

        // Older inbox entries may have only the generic task reference.
        var taskId = notification.TaskJournalItemId
            ?? (notification.ObjectType == "task" ? notification.ObjectId : null);
        return taskId is > 0
            ? context.TaskJournalItems.AsNoTracking().ForCurrentAssignee(notification.RecipientUserId)
                .AnyAsync(task => task.Id == taskId, ct)
            : Task.FromResult(false);
    }

    internal static IQueryable<TaskJournalItem> ForCurrentAssignee(
        this IQueryable<TaskJournalItem> tasks, int recipientUserId)
        => tasks.WhereOpenForTaskNotification().Where(task =>
            task.AssigneeUserId == recipientUserId
                || task.Participants.Any(participant => participant.UserId == recipientUserId
                    && participant.Role.ToLower() == "assignee"));

    internal static IQueryable<TaskJournalItem> WhereOpenForTaskNotification(this IQueryable<TaskJournalItem> tasks)
        => tasks.Where(task => task.Status.Trim().ToLower() != "done"
            && task.Status.Trim().ToLower() != "cancelled");
}
