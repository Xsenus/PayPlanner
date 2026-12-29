using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;

namespace PayPlanner.Api.Services.Tasks;

internal sealed class TaskScheduleGuard(PaymentContext db, IDataProtectionProvider? protectionProvider)
{
    // Controllers constructed directly (including tests) do not have the application's key ring.
    private static readonly IDataProtectionProvider Fallback = new EphemeralDataProtectionProvider();
    private readonly ITimeLimitedDataProtector _confirmations = (protectionProvider ?? Fallback)
        .CreateProtector("PayPlanner.TaskSchedule.Confirmation.v1").ToTimeLimitedDataProtector();

    internal const int MaxMinutes = 480;

    internal static int Duration(int? value)
    {
        var minutes = Math.Clamp(value ?? 60, 15, MaxMinutes);
        return (int)Math.Round(minutes / 15m, MidpointRounding.AwayFromZero) * 15;
    }

    private static string[] Assignees(TaskJournalItem task)
    {
        var keys = new HashSet<string>(StringComparer.Ordinal);
        if (task.AssigneeUserId is > 0) keys.Add($"user:{task.AssigneeUserId}");
        foreach (var participant in task.Participants.Where(item => item.Role == "assignee"))
        {
            if (participant.UserId is > 0) keys.Add($"user:{participant.UserId}");
            else if (!string.IsNullOrWhiteSpace(participant.DisplayName))
                keys.Add("name:" + participant.DisplayName.Trim().ToLowerInvariant());
        }
        if (keys.Count == 0 && !string.IsNullOrWhiteSpace(task.AssigneeName))
            keys.Add("name:" + task.AssigneeName.Trim().ToLowerInvariant());
        return keys.Order(StringComparer.Ordinal).ToArray();
    }

    // The task row lock alone cannot serialize two different tasks moved onto the same employee.
    // Fail fast inside the existing write transaction. Read occupancy in a subsequent statement.
    internal async Task<bool> TryReserveAsync(TaskJournalItem proposed, CancellationToken ct)
    {
        if (!db.Database.IsNpgsql()) return true;
        var keys = Assignees(proposed);
        if (keys.Length == 0) return true;
        return await db.Database.SqlQuery<bool>($"""
            SELECT bool_and(pg_try_advisory_xact_lock(831038, hashtext(k))) AS "Value"
            FROM unnest({keys}::text[]) AS executor(k)
            """).SingleAsync(ct);
    }

    internal async Task<IReadOnlyList<TaskJournalItem>> FindConflictsAsync(
        TaskJournalItem proposed, string[] activeStatuses, CancellationToken ct)
    {
        var keys = Assignees(proposed);
        if (keys.Length == 0) return [];
        var ids = proposed.Participants.Where(item => item.Role == "assignee").Select(item => item.UserId)
            .Append(proposed.AssigneeUserId).Where(id => id is > 0).Select(id => id!.Value).Distinct().ToArray();
        var hasName = keys.Any(key => key.StartsWith("name:", StringComparison.Ordinal));
        var start = proposed.DueAt;
        var end = new DateTime(Math.Min(DateTime.MaxValue.Ticks,
            start.Ticks + TimeSpan.FromMinutes(Duration(proposed.PlannedDurationMinutes)).Ticks), start.Kind);
        var earliest = new DateTime(Math.Max(0, start.Ticks - TimeSpan.FromMinutes(MaxMinutes).Ticks), start.Kind);
        // Adjacent intervals do not overlap. Bound the query by time and known assignee ids.
        var candidates = db.TaskJournalItems.AsNoTracking().AsSingleQuery()
            .Where(item => item.Id != proposed.Id && activeStatuses.Contains(item.Status)
                && item.DueAt >= earliest && item.DueAt < end
                && (hasName || (item.AssigneeUserId.HasValue && ids.Contains(item.AssigneeUserId.Value))
                    || item.Participants.Any(person => person.Role == "assignee" && person.UserId.HasValue
                        && ids.Contains(person.UserId.Value))))
            .OrderBy(item => item.DueAt).ThenBy(item => item.Id)
            .Select(item => new TaskJournalItem
            {
                Id = item.Id, Title = item.Title, DueAt = item.DueAt, PlannedDurationMinutes = item.PlannedDurationMinutes,
                AssigneeUserId = item.AssigneeUserId, AssigneeName = item.AssigneeName, UpdatedAt = item.UpdatedAt,
                CreatedAt = item.CreatedAt, Status = item.Status, SalesRequestId = item.SalesRequestId,
                Participants = item.Participants.Where(person => person.Role == "assignee")
                    .Select(person => new TaskJournalParticipant
                    {
                        UserId = person.UserId, Role = person.Role, DisplayName = person.DisplayName
                    }).ToList()
            });
        var matches = new List<TaskJournalItem>();
        await foreach (var item in candidates.AsAsyncEnumerable().WithCancellation(ct))
        {
            if (start - item.DueAt < TimeSpan.FromMinutes(Duration(item.PlannedDurationMinutes))
                && Assignees(item).Intersect(keys, StringComparer.Ordinal).Any())
                matches.Add(item);
        }
        return matches;
    }

    // The client needs only a short-lived acknowledgement. Other tasks' IDs and titles stay on the server.
    internal string? RequiredConfirmation(int actorId, TaskJournalItem current, TaskJournalItem proposed,
        IReadOnlyList<TaskJournalItem> conflicts, string? supplied)
    {
        static object Snapshot(TaskJournalItem item) => new
        {
            item.Id, Start = item.DueAt.Ticks, Duration = Duration(item.PlannedDurationMinutes),
            Version = (item.UpdatedAt ?? item.CreatedAt).Ticks, item.Status, People = Assignees(item)
        };
        var fingerprint = SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(new
        {
            actorId, Current = Snapshot(current), Start = proposed.DueAt.Ticks,
            proposed.PlannedDurationMinutes, proposed.Status, People = Assignees(proposed),
            Conflicts = conflicts.Select(Snapshot)
        }));
        if (supplied is { Length: > 0 and <= 1024 })
        {
            try
            {
                var approved = _confirmations.Unprotect(Convert.FromBase64String(supplied), out _);
                if (CryptographicOperations.FixedTimeEquals(approved, fingerprint)) return null;
            }
            catch (Exception error) when (error is FormatException or CryptographicException)
            {
                // Expired or malformed acknowledgements require a new decision.
            }
        }
        return Convert.ToBase64String(_confirmations.Protect(fingerprint, TimeSpan.FromMinutes(5)));
    }
}
