using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Models;

namespace PayPlanner.Api.Extensions;

internal static class InternalChatQueryExtensions
{
    public static IQueryable<InternalChatMember> WhereAuthorizedChatMembership(this IQueryable<InternalChatMember> members)
        => members.AsNoTracking().Where(member => member.IsActive
            && (member.Thread.Kind != InternalChatThreadKinds.Task || member.Role == "guest"
                || member.Thread.TaskJournalItem!.AuthorUserId == member.UserId
                || member.Thread.TaskJournalItem.AssigneeUserId == member.UserId
                || member.Thread.TaskJournalItem.Participants.Any(participant => !participant.IsObserverSubscription && participant.UserId == member.UserId)));

    public static IQueryable<InternalChatMember> VisibleChatThreadsFor(this IQueryable<InternalChatMember> authorizedMembers, int userId)
        => authorizedMembers.Where(member => member.UserId == userId && !member.Thread.IsArchived
            && (member.HiddenAfterMessageId == null || member.Thread.Messages.Any(message => message.Id > member.HiddenAfterMessageId)));

    public static IQueryable<InternalChatMessage> UnreadChatMessagesFor(this IQueryable<InternalChatMessage> messages, int userId)
        => messages.AsNoTracking().Where(message => message.DeletedAt == null && message.AuthorUserId != userId);
}
