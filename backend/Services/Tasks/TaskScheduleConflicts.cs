using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;

namespace PayPlanner.Api.Services.Tasks;

internal static class TaskScheduleConflicts
{
    internal const int MaxNotifiedConflicts = 5;
    internal static readonly string[] ActiveTaskStatuses =
    [
        "new", "inProgress", "waiting", "onApproval", "approved", "revision", "overdueApproval"
    ];

    internal static int NormalizeTaskDuration(int? value)
    {
        var minutes = Math.Clamp(value.GetValueOrDefault(60), 15, 8 * 60);
        return (int)Math.Round(minutes / 15m, MidpointRounding.AwayFromZero) * 15;
    }

    internal static async Task<IReadOnlyList<TaskJournalItem>> FindAsync(
        PaymentContext db, TaskJournalItem task, CancellationToken ct)
    {
        var (assigneeIds, assigneeNames) = ReadAssignees(task);
        if (assigneeIds.Count == 0 && assigneeNames.Count == 0) return [];

        var end = EndAt(task);
        var windowStart = task.DueAt.Date == DateTime.MinValue.Date ? DateTime.MinValue : task.DueAt.Date.AddDays(-1);
        var windowEnd = end.Date == DateTime.MaxValue.Date ? DateTime.MaxValue : end.Date.AddDays(1);

        var candidates = await db.TaskJournalItems.AsNoTracking().Include(candidate => candidate.Participants)
            .Where(candidate => candidate.Id != task.Id && ActiveTaskStatuses.Contains(candidate.Status)
                && candidate.DueAt >= windowStart && candidate.DueAt < windowEnd)
            .ToListAsync(ct);

        return candidates.Where(candidate => Overlaps(task, candidate, end, assigneeIds, assigneeNames))
            .OrderBy(candidate => candidate.DueAt).ThenBy(candidate => candidate.Id).ToList();
    }

    internal static bool HasOverlap(TaskJournalItem task, IEnumerable<TaskJournalItem> candidates)
    {
        var (assigneeIds, assigneeNames) = ReadAssignees(task);
        if (assigneeIds.Count == 0 && assigneeNames.Count == 0) return false;

        var end = EndAt(task);
        return candidates.Any(candidate => candidate.Id != task.Id
            && Overlaps(task, candidate, end, assigneeIds, assigneeNames));
    }

    private static bool Overlaps(TaskJournalItem task, TaskJournalItem candidate, DateTime end,
        HashSet<int> assigneeIds, HashSet<string> assigneeNames)
        => candidate.DueAt < end && task.DueAt < EndAt(candidate)
            && SharesAssignee(candidate, assigneeIds, assigneeNames);

    private static (HashSet<int> Ids, HashSet<string> Names) ReadAssignees(TaskJournalItem task)
    {
        var ids = new HashSet<int>();
        var names = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        Add(task.AssigneeUserId, task.AssigneeName);
        foreach (var participant in task.Participants.Where(participant => participant.Role == "assignee"))
            Add(participant.UserId, participant.DisplayName);
        return (ids, names);

        void Add(int? userId, string? name)
        {
            if (userId is > 0) ids.Add(userId.Value);
            if (!string.IsNullOrWhiteSpace(name)) names.Add(name.Trim());
        }
    }

    private static bool SharesAssignee(TaskJournalItem candidate, HashSet<int> assigneeIds, HashSet<string> assigneeNames)
    {
        return Matches(candidate.AssigneeUserId, candidate.AssigneeName)
            || candidate.Participants.Any(participant => participant.Role == "assignee"
                && Matches(participant.UserId, participant.DisplayName));

        bool Matches(int? userId, string? name) => userId is > 0 && assigneeIds.Contains(userId.Value)
            || !string.IsNullOrWhiteSpace(name) && assigneeNames.Contains(name.Trim());
    }

    private static DateTime EndAt(TaskJournalItem task)
    {
        var duration = TimeSpan.FromMinutes(NormalizeTaskDuration(task.PlannedDurationMinutes));
        return DateTime.MaxValue - task.DueAt < duration ? DateTime.MaxValue : task.DueAt + duration;
    }
}
