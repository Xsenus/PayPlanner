using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;

namespace PayPlanner.Api.Services.Notifications;

internal static class TaskReminderDeliveryGuard
{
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
        => tasks.Where(task =>
            task.Status.Trim().ToLower() != "done"
            && task.Status.Trim().ToLower() != "cancelled"
            && (task.AssigneeUserId == recipientUserId
                || task.Participants.Any(participant => participant.UserId == recipientUserId
                    && participant.Role.ToLower() == "assignee")));
}
