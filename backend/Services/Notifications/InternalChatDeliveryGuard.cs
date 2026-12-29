using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;

namespace PayPlanner.Api.Services.Notifications;

internal static class InternalChatDeliveryGuard
{
    // ChatTaskCreated points at the new task. Only ObjectId identifies the original conversation.
    private static IQueryable<int> ReadableThreadIds(PaymentContext db, int recipientId, string eventKey, string type)
    {
        var messageId = SourceMessageId(recipientId, eventKey, type);
        return InternalChatAccess.ActiveAuthorizedMembers(db)
            .Where(member => member.UserId == recipientId && ((member.HistoryHiddenThroughMessageId ?? 0) == 0
                || member.Thread.Messages.Any(source => source.Id == messageId
                    && source.Id > member.HistoryHiddenThroughMessageId && source.DeletedAt == null
                    && (type != UserNotificationTypes.ChatNoReplyReminder || source.AuthorUserId == recipientId))))
            .Select(member => member.ThreadId);
    }

    private static int? SourceMessageId(int recipientId, string eventKey, string type)
    {
        var parts = eventKey.Split(':', 4);
        if (parts.Length != 4 || parts[0] != "chat"
            || !int.TryParse(parts[1], out var id) || id <= 0 || parts[1] != FormattableString.Invariant($"{id}"))
            return null;
        if (type == UserNotificationTypes.ChatNoReplyReminder)
            return parts[2] == "no-reply" && parts[3].Length == 12 && parts[3].All(char.IsAsciiDigit) ? id : null;
        if (parts[2] != FormattableString.Invariant($"{recipientId}")) return null;
        return type switch
        {
            UserNotificationTypes.ChatTaskCreated when parts[3] == "task-created" => id,
            UserNotificationTypes.ChatMessage or UserNotificationTypes.ChatMention or UserNotificationTypes.ChatReply
                when parts[3] == type => id,
            _ => null,
        };
    }

    public static Task<bool> CanSendEventAsync(PaymentContext db, int recipientId, int threadId,
        string eventKey, string type, CancellationToken ct)
        => ReadableThreadIds(db, recipientId, eventKey, type).ContainsAsync(threadId, ct);

    public static Task<bool> CanSendAsync(PaymentContext db, UserNotification notification, CancellationToken ct)
    {
        if (!string.Equals(notification.ObjectType, "internalChat", StringComparison.OrdinalIgnoreCase))
            return Task.FromResult(UserNotificationDomains.Resolve(notification.Type) != UserNotificationDomains.Chat);
        if (notification.ObjectId is not int threadId) return Task.FromResult(false);
        return CanSendEventAsync(db, notification.RecipientUserId, threadId, notification.EventKey, notification.Type, ct);
    }

    public static Task<bool> CanSendQueuedChatAsync(
        PaymentContext db, int recipientId, string eventKey, string type, CancellationToken ct)
    {
        var threads = ReadableThreadIds(db, recipientId, eventKey, type);
        return db.UserNotifications.AnyAsync(source => source.RecipientUserId == recipientId
            && source.EventKey == eventKey && source.Type == type && source.ObjectType == "internalChat"
            && source.ObjectId.HasValue && threads.Contains(source.ObjectId.Value), ct);
    }
}
