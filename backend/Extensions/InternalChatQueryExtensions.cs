using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;

namespace PayPlanner.Api.Extensions;

internal static class InternalChatQueryExtensions
{
    public static IQueryable<InternalChatMessage> DirectRepliesFromOthers(this IQueryable<InternalChatMessage> messages)
        => messages.Where(reply => reply.ReplyToMessageId.HasValue && reply.DeletedAt == null
            && reply.Kind == InternalChatMessageKinds.User && reply.AuthorUserId.HasValue
            && reply.ThreadId == reply.ReplyToMessage!.ThreadId
            && reply.AuthorUserId != reply.ReplyToMessage!.AuthorUserId);

    public static IQueryable<InternalChatMember> WhereAuthorizedChatMembership(this IQueryable<InternalChatMember> members, PaymentContext db)
    {
        var readers = db.SalesRequestReaders();
        return members.AsNoTracking().Where(member => member.IsActive
            && (member.Thread.Kind != InternalChatThreadKinds.Task
                || (member.Thread.TaskJournalItem != null
                    && (member.Role == "guest" || member.Thread.TaskJournalItem.AuthorUserId == member.UserId
                        || member.Thread.TaskJournalItem.AssigneeUserId == member.UserId
                        || member.Thread.TaskJournalItem.Participants.Any(participant =>
                            !participant.IsObserverSubscription && participant.UserId == member.UserId))
                    && (member.Thread.TaskJournalItem.SalesRequestId == null || readers.Any(reader =>
                        reader.UserId == member.UserId && reader.RequestId == member.Thread.TaskJournalItem.SalesRequestId)))));
    }

    public static IQueryable<InternalChatMember> VisibleChatThreadsFor(this IQueryable<InternalChatMember> authorizedMembers, int userId)
        => authorizedMembers.Where(member => member.UserId == userId && !member.Thread.IsArchived
            && (member.HiddenAfterMessageId == null || member.Thread.Messages.Any(message => message.Id > member.HiddenAfterMessageId)));

    public static IQueryable<InternalChatMessage> UnreadChatMessagesFor(this IQueryable<InternalChatMessage> messages, int userId)
        => messages.AsNoTracking().Where(message => message.DeletedAt == null && message.AuthorUserId != userId);
}
