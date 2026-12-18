using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;

namespace PayPlanner.Api.Services.Tasks;

internal sealed record TaskCompletionApprovalPolicy(string Mode, IReadOnlySet<int> SelectedUserIds, int? ReviewerUserId, int? BackupUserId)
{
    internal const string LegacyModeKey = "tasks.requireCompletionApproval";
    internal const string ModeKey = "tasks.completionApprovalMode";
    internal const string SelectedUsersKey = "tasks.completionApprovalRequiredUserIds";
    internal const string ReviewerKey = "tasks.completionApprovalReviewerUserId";

    internal const string BackupKey = "tasks.completionApprovalBackupUserId";
    internal const string OrderKey = "tasks.completionApprovalOrder";
    internal const string OnRevisionKey = "tasks.completionApprovalOnRevision";
    internal const string StageOrderKey = "tasks.completionApprovalStageOrder";

    internal static bool IsKnownOrder(string? value) => value is "authorFirst" or "managerFirst" or "managerOnly";
    internal static bool IsKnownOnRevision(string? value) => value is "resume" or "restart";
    internal static bool IsKnownStageOrder(string? value) => value is "keepOrder" or "requiredFirst";

    internal bool Requires(IEnumerable<int> executors) => Mode == "all" || (Mode == "selected" && executors.Any(SelectedUserIds.Contains));

    internal bool Requires(TaskJournalItem task) => Mode == "all" || (Mode == "selected" &&
        (task.AssigneeUserId is int id && SelectedUserIds.Contains(id) ||
         task.Participants.Any(item => item.Role == "assignee" && item.UserId is int participantId && SelectedUserIds.Contains(participantId))));

    internal static string ReadMode(IReadOnlyDictionary<string, string> values)
    {
        var mode = values.GetValueOrDefault(ModeKey);
        return mode is "all" or "selected" or "off"
            ? mode
            : bool.TryParse(values.GetValueOrDefault(LegacyModeKey), out var required) && required ? "all" : "off";
    }

    internal static List<int> ParseUserIds(string? value)
    {
        if (string.IsNullOrWhiteSpace(value)) return [];
        try { return (JsonSerializer.Deserialize<int[]>(value) ?? []).Where(id => id > 0).Distinct().OrderBy(id => id).ToList(); }
        catch (JsonException) { return []; }
    }

    internal static async Task<TaskCompletionApprovalPolicy> ReadAsync(PaymentContext db, CancellationToken ct)
    {
        var values = await db.SystemSettings.AsNoTracking().Where(item => item.Key == LegacyModeKey ||
                item.Key == ModeKey || item.Key == SelectedUsersKey || item.Key == ReviewerKey || item.Key == BackupKey)
            .ToDictionaryAsync(item => item.Key, item => item.Value, ct);
        return new(ReadMode(values), ParseUserIds(values.GetValueOrDefault(SelectedUsersKey)).ToHashSet(),
            int.TryParse(values.GetValueOrDefault(ReviewerKey), out var id) && id > 0 ? id : null,
            int.TryParse(values.GetValueOrDefault(BackupKey), out var backup) && backup > 0 ? backup : null);
    }
}
