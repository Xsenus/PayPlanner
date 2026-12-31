using System.Text.Json;

namespace PayPlanner.Api.Services.Notifications;

internal static class MaxTaskReminderSchedule
{
    // Recognize only scheduler keys. Other task notifications and contract controls have separate rules.
    internal static string? ReadKey(string eventKey)
    {
        if (!eventKey.StartsWith("task:", StringComparison.Ordinal)) return null;
        var parts = eventKey.Split(':', 5);
        return parts.Length >= 4 && parts[2] == "reminder"
            && parts[3] is "before7d" or "before3d" or "before1d" or "before12h" or "before1h" or "before15m" or "atDue" or "dailyOverdue"
            ? parts[3] : null;
    }

    internal static bool IsCurrent(string reminder, string eventKey, MaxTaskNotificationPresentation.TaskData task,
        string? metadata, TimeZoneInfo zone, DateTime nowUtc)
    {
        var due = CalendarTimeZoneHelper.NormalizeUtcInstant(task.DueAt);
        if (reminder != "dailyOverdue")
            return eventKey == FormattableString.Invariant($"task:{task.Id}:reminder:{reminder}:{due:yyyyMMddHHmmss}");

        // A daily key identifies a recipient's day, so only the original inbox entry can prove the deadline.
        var today = CalendarTimeZoneHelper.ToUserLocal(nowUtc, zone).Date;
        if (eventKey != FormattableString.Invariant($"task:{task.Id}:reminder:dailyOverdue:{today:yyyyMMdd}")
            || CalendarTimeZoneHelper.ToUserLocal(due, zone).Date >= today
            || metadata is not { Length: > 0 and <= MaxTaskNotificationPresentation.MaximumMetadataCharacters })
            return false;

        try
        {
            using var json = JsonDocument.Parse(metadata);
            var root = json.RootElement;
            return root.ValueKind == JsonValueKind.Object
                && root.TryGetProperty("reminderKey", out var key) && key.ValueKind == JsonValueKind.String
                && key.GetString() == reminder
                && root.TryGetProperty("dueAt", out var date) && date.ValueKind == JsonValueKind.String
                && date.TryGetDateTime(out var originalDue)
                && CalendarTimeZoneHelper.NormalizeUtcInstant(originalDue) == due;
        }
        catch (JsonException)
        {
            return false;
        }
    }
}
