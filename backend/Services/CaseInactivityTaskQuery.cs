using System.Text.Json;
using PayPlanner.Api.Models;

namespace PayPlanner.Api.Services;

internal static class CaseInactivityTaskQuery
{
    // The persisted cycle survives edits to the task's display tags. Older tasks
    // have no cycle yet. Match a whole JSON string, both literal and Web-encoded,
    // including lower-case hexadecimal escapes in imported legacy arrays.
    private const string LiteralTag = "\"" + CaseInactivityAutomationQuery.AutomationTag + "\"";
    private static readonly string EscapedTag = JsonSerializer.Serialize(CaseInactivityAutomationQuery.AutomationTag)
        .ToLowerInvariant();

    internal sealed class MarkedTask
    {
        public required TaskJournalItem Task { get; init; }
        public bool IsControl { get; init; }
    }

    internal static IQueryable<MarkedTask> WithCaseControlMarker(this IQueryable<TaskJournalItem> tasks)
        => tasks.Select(task => new MarkedTask
        {
            Task = task,
            IsControl = task.InactivityControlCycleNumber.HasValue
                || task.TagsJson.Contains(LiteralTag)
                || task.TagsJson.ToLower().Contains(EscapedTag),
        });

    internal static IQueryable<TaskJournalItem> WithoutCaseControls(this IQueryable<TaskJournalItem> tasks)
        => tasks.WithCaseControlMarker().Where(row => !row.IsControl).Select(row => row.Task);

    internal static IQueryable<TaskJournalComment> NonControlComments(this IQueryable<TaskJournalItem> tasks)
        => tasks.WithoutCaseControls().SelectMany(task => task.Comments);
}
