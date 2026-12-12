using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;

namespace PayPlanner.Api.Services;

internal static class InternalChatAccess
{
    public static IQueryable<InternalChatMember> ActiveAuthorizedMembers(PaymentContext db)
        => db.InternalChatMembers.AsNoTracking().Where(member => member.IsActive
            && (member.Thread.Kind != InternalChatThreadKinds.Task || member.Role == "guest"
                || member.Thread.TaskJournalItem!.AuthorUserId == member.UserId
                || member.Thread.TaskJournalItem.AssigneeUserId == member.UserId
                || member.Thread.TaskJournalItem.Participants.Any(participant => participant.UserId == member.UserId)));
}
