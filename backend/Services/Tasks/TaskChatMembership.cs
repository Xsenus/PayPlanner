using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;

namespace PayPlanner.Api.Services.Tasks;

internal static class TaskChatMembership
{
    internal static async Task SynchronizeExistingAsync(PaymentContext db,
        IReadOnlyCollection<TaskJournalItem> tasks,
        CancellationToken ct)
    {
        if (tasks.Count == 0) return;
        var taskIds = tasks.Select(task => task.Id).Where(id => id > 0).Distinct().ToList();
        var threads = await db.InternalChatThreads
            .Include(thread => thread.Members)
            .Where(thread => thread.TaskJournalItemId.HasValue && taskIds.Contains(thread.TaskJournalItemId.Value))
            .ToListAsync(ct);
        if (threads.Count == 0) return;

        var tasksById = tasks.ToDictionary(task => task.Id);
        var now = DateTime.UtcNow;
        foreach (var thread in threads)
        {
            if (!thread.TaskJournalItemId.HasValue || !tasksById.TryGetValue(thread.TaskJournalItemId.Value, out var task)) continue;
            var desiredIds = task.Participants
                .Where(participant => participant.UserId.HasValue && !participant.IsObserverSubscription)
                .Select(participant => participant.UserId!.Value)
                .ToHashSet();
            if (task.AuthorUserId.HasValue) desiredIds.Add(task.AuthorUserId.Value);
            if (task.AssigneeUserId.HasValue) desiredIds.Add(task.AssigneeUserId.Value);
            foreach (var member in thread.Members)
            {
                member.IsActive = desiredIds.Contains(member.UserId)
                    || member.Role == "guest" && member.IsActive;
                if (desiredIds.Contains(member.UserId))
                    member.Role = member.UserId == task.AuthorUserId ? "owner" : "member";
                member.UpdatedAt = now;
            }
            foreach (var userId in desiredIds.Where(id => thread.Members.All(member => member.UserId != id)))
                thread.Members.Add(new InternalChatMember
                {
                    UserId = userId,
                    Role = userId == task.AuthorUserId ? "owner" : "member",
                    JoinedAt = now
                });
            thread.Name = task.Title;
            thread.UpdatedAt = now;
        }
        await db.SaveChangesAsync(ct);
    }
}
