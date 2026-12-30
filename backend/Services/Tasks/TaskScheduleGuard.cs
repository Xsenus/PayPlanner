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

    private static string[] Assignees(TaskJournalItem task) =>
        TaskCalendarAvailability.Executors(task)
            .Select(person => person.UserId is int id ? FormattableString.Invariant($"user:{id}") : $"name:{person.Name}")
            .Order(StringComparer.Ordinal).ToArray();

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
        var ids = proposed.Participants.Where(item => string.Equals(item.Role, "assignee", StringComparison.OrdinalIgnoreCase)).Select(item => item.UserId)
            .Append(proposed.AssigneeUserId).Where(id => id is > 0).Select(id => id!.Value).Distinct().ToArray();
        var hasName = keys.Any(key => key.StartsWith("name:", StringComparison.Ordinal));
        var start = proposed.DueAt;
        var end = new DateTime(Math.Min(DateTime.MaxValue.Ticks,
            start.Ticks + TimeSpan.FromMinutes(TaskCalendarAvailability.StoredDuration(proposed.PlannedDurationMinutes)).Ticks), start.Kind);
        var candidates = TaskCalendarAvailability.OverlapCandidates(db.TaskJournalItems.AsNoTracking().AsSingleQuery(), start, end)
            .Where(item => item.Id != proposed.Id && activeStatuses.Contains(item.Status)
                && (hasName || (item.AssigneeUserId.HasValue && ids.Contains(item.AssigneeUserId.Value))
                    || item.Participants.Any(person => person.Role.ToLower() == "assignee" && person.UserId.HasValue
                        && ids.Contains(person.UserId.Value))))
            .OrderBy(item => item.DueAt).ThenBy(item => item.Id)
            .Select(item => new TaskJournalItem
            {
                Id = item.Id,
                Title = item.Title,
                DueAt = item.DueAt,
                PlannedDurationMinutes = item.PlannedDurationMinutes,
                AssigneeUserId = item.AssigneeUserId,
                AssigneeName = item.AssigneeName,
                UpdatedAt = item.UpdatedAt,
                CreatedAt = item.CreatedAt,
                Status = item.Status,
                SalesRequestId = item.SalesRequestId,
                Participants = item.Participants.Where(person => person.Role.ToLower() == "assignee")
                    .Select(person => new TaskJournalParticipant
                    {
                        UserId = person.UserId,
                        Role = person.Role,
                        DisplayName = person.DisplayName,
                        Email = person.Email
                    }).ToList()
            });
        var matches = new List<TaskJournalItem>();
        await foreach (var item in candidates.AsAsyncEnumerable().WithCancellation(ct))
        {
            if (start - item.DueAt < TimeSpan.FromMinutes(TaskCalendarAvailability.StoredDuration(item.PlannedDurationMinutes))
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
            item.Id,
            Start = item.DueAt.Ticks,
            Duration = TaskCalendarAvailability.StoredDuration(item.PlannedDurationMinutes),
            Version = (item.UpdatedAt ?? item.CreatedAt).Ticks,
            item.Status,
            People = Assignees(item)
        };
        var fingerprint = SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(new
        {
            actorId,
            Current = Snapshot(current),
            Start = proposed.DueAt.Ticks,
            proposed.PlannedDurationMinutes,
            proposed.Status,
            People = Assignees(proposed),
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
