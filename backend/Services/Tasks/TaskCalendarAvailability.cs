using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;

namespace PayPlanner.Api.Services.Tasks;

internal static class TaskCalendarAvailability
{
    private const int MaxMinutes = 8 * 60;

    // Both providers export the stored minutes with a 15-minute minimum. Only a new
    // duration entered in the CRM is rounded to the editor grid and capped at eight hours.
    internal static int StoredDuration(int value) => Math.Max(15, value);

    internal static int NormalizeDuration(int? value)
    {
        var minutes = Math.Clamp(value.GetValueOrDefault(60), 15, MaxMinutes);
        return (int)Math.Round(minutes / 15m, MidpointRounding.AwayFromZero) * 15;
    }

    internal static HashSet<(int? UserId, string Name)> Executors(TaskJournalItem task) =>
        Executors(task.AssigneeUserId, task.AssigneeName, task.Participants
            .Where(p => string.Equals(p.Role, "assignee", StringComparison.OrdinalIgnoreCase))
            .Select(p => (p.UserId, p.DisplayName, p.Email)));

    internal static HashSet<(int? UserId, string Name)> Executors(int? primaryId, string primaryName,
        IEnumerable<(int? UserId, string DisplayName, string Email)> assignees)
    {
        var keys = new HashSet<(int? UserId, string Name)>();
        foreach (var (id, name, email) in assignees)
        {
            if (id is > 0) keys.Add((id, string.Empty));
            else
            {
                var label = string.IsNullOrWhiteSpace(name) ? email : name;
                if (!string.IsNullOrWhiteSpace(label)) keys.Add((null, label.Trim().ToLowerInvariant()));
            }
        }
        if (primaryId is > 0) keys.Add((primaryId, string.Empty));
        else if (!string.IsNullOrWhiteSpace(primaryName))
            keys.Add((null, primaryName.Trim().ToLowerInvariant()));
        return keys;
    }

    // Bound ordinary rows by start time. Imported events can run for days. Keep a one-second
    // SQLite rounding margin and check the exact half-open interval after materialization.
    internal static IQueryable<TaskJournalItem> OverlapCandidates(
        IQueryable<TaskJournalItem> query, DateTime start, DateTime end)
    {
        var earliest = new DateTime(Math.Max(0, start.Ticks - TimeSpan.FromMinutes(MaxMinutes).Ticks), start.Kind);
        var threshold = new DateTime(Math.Max(0, start.Ticks - TimeSpan.TicksPerSecond), start.Kind);
        return query.Where(task => task.DueAt < end && (task.DueAt >= earliest ||
            task.PlannedDurationMinutes > MaxMinutes && task.DueAt.AddMinutes(task.PlannedDurationMinutes) >= threshold));
    }

    // Lock executors in a stable order before reading the next READ COMMITTED snapshot.
    internal static async Task<IReadOnlyList<TaskJournalItem>> FindConflictsAsync(
        PaymentContext db, IQueryable<TaskJournalItem> visible, int taskId, DateTime start, int minutes,
        HashSet<(int? UserId, string Name)> executors, CancellationToken ct)
    {
        if (executors.Count == 0) return [];
        var ids = executors.Where(key => key.UserId.HasValue).Select(key => key.UserId!.Value).ToArray();
        var names = executors.Where(key => !key.UserId.HasValue).Select(key => key.Name).ToArray();
        if (db.Database.IsNpgsql())
        {
            if (db.Database.CurrentTransaction is null)
                throw new InvalidOperationException("Calendar changes require a transaction.");
            var keys = ids.Select(id => FormattableString.Invariant($"user:{id}"))
                .Concat(names.Select(name => $"name:{name}")).ToArray();
            await db.Database.ExecuteSqlInterpolatedAsync($"""
                SELECT pg_advisory_xact_lock(831037, lock_id)
                FROM (SELECT DISTINCT hashtext(executor) AS lock_id FROM unnest({keys}) AS executor ORDER BY lock_id) locks
                """, ct);
        }

        var candidates = OverlapCandidates(visible.AsNoTracking(), start, start.AddMinutes(minutes));
        var includeNames = names.Length > 0;
        candidates = candidates.Where(task =>
            task.Id != taskId &&
            task.Status.ToLower() != "done" && task.Status.ToLower() != "cancelled" &&
            ((task.AssigneeUserId.HasValue && ids.Contains(task.AssigneeUserId.Value)) ||
             (includeNames && !task.AssigneeUserId.HasValue) ||
             task.Participants.Any(p => p.Role.ToLower() == "assignee" &&
                 (p.UserId.HasValue ? ids.Contains(p.UserId.Value) : includeNames))));

        // Keep names client-side for the same Unicode comparison on SQLite and
        // PostgreSQL. Never read titles, comments or other details of busy tasks.
        var slots = candidates.OrderBy(task => task.DueAt).ThenBy(task => task.Id).Select(task => new
        {
            task.Id,
            task.DueAt,
            task.PlannedDurationMinutes,
            task.AssigneeUserId,
            task.AssigneeName,
            Others = task.Participants.Where(p => p.Role.ToLower() == "assignee")
                .Select(p => new { p.UserId, p.DisplayName, p.Email }).ToList(),
        });
        var matches = new List<TaskJournalItem>();
        await foreach (var slot in slots.AsAsyncEnumerable().WithCancellation(ct))
        {
            if (start - slot.DueAt >= TimeSpan.FromMinutes(StoredDuration(slot.PlannedDurationMinutes))) continue;
            var otherKeys = Executors(slot.AssigneeUserId, slot.AssigneeName,
                slot.Others.Select(p => (p.UserId, p.DisplayName, p.Email)));
            if (!executors.Overlaps(otherKeys)) continue;

            // The notification service uses at most five slots. Its recipients may not share
            // the actor's visibility. Pass no titles, bindings or private task details.
            matches.Add(new TaskJournalItem { Id = slot.Id, DueAt = slot.DueAt, Title = "Другая задача" });
            if (matches.Count == 5) break;
        }
        return matches;
    }
}
