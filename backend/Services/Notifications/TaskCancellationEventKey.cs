using PayPlanner.Api.Models;

namespace PayPlanner.Api.Services.Notifications;

internal static class TaskCancellationEventKey
{
    private const string CancelledAction = "отменена";

    internal static string Create(TaskJournalItem task, string action)
    {
        var key = Prefix(task.Id) + action;
        return action == CancelledAction
            && string.Equals(task.Status.Trim(), "cancelled", StringComparison.OrdinalIgnoreCase)
            && Guid.TryParseExact(task.StatusTransitionToken, "N", out _)
            ? key + ":" + task.StatusTransitionToken
            : key;
    }

    internal static string? ReadTransitionToken(int taskId, string eventKey)
    {
        var prefix = Prefix(taskId) + CancelledAction + ":";
        if (!eventKey.StartsWith(prefix, StringComparison.Ordinal)) return null;
        var token = eventKey.AsSpan(prefix.Length);
        return token.Length == 32 && Guid.TryParseExact(token, "N", out _) ? token.ToString() : null;
    }

    private static string Prefix(int taskId) => FormattableString.Invariant($"task:{taskId}:cancelled:");
}
