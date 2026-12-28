using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;

namespace PayPlanner.Api.Services.Tasks;

internal static class TaskCalendarAvailability
{
    private const int MaxMinutes = 8 * 60;

    internal static int NormalizeDuration(int? value)
    {
        var minutes = Math.Clamp(value.GetValueOrDefault(60), 15, MaxMinutes);
        return (int)Math.Round(minutes / 15m, MidpointRounding.AwayFromZero) * 15;
    }

    // The task row alone does not serialize moves of two different tasks. Acquire
    // the executors in a stable order, then take a fresh READ COMMITTED snapshot.
    internal static async Task<bool> CheckAsync(PaymentContext db, IQueryable<TaskJournalItem> visible,
        int taskId, DateTime start, int minutes, IEnumerable<(int? UserId, string Name)> executors, CancellationToken ct)
    {
        var ids = new HashSet<int>();
        var names = new HashSet<string>(StringComparer.Ordinal);
        foreach (var (userId, name) in executors)
        {
            if (userId is > 0) ids.Add(userId.Value);
            else if (!string.IsNullOrWhiteSpace(name)) names.Add(name.Trim().ToLowerInvariant());
        }
        if (ids.Count + names.Count == 0) return false;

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

        var earliest = start.AddMinutes(-MaxMinutes);
        var end = start.AddMinutes(minutes);
        var userIds = ids.ToArray();
        var includeNames = names.Count > 0;
        var candidates = visible.AsNoTracking().Where(task =>
            task.Id != taskId && task.DueAt > earliest && task.DueAt < end &&
            task.Status.ToLower() != "done" && task.Status.ToLower() != "cancelled" &&
            ((task.AssigneeUserId.HasValue && userIds.Contains(task.AssigneeUserId.Value)) ||
             (includeNames && !task.AssigneeUserId.HasValue) ||
             task.Participants.Any(p => p.Role == "assignee" &&
                 (p.UserId.HasValue ? userIds.Contains(p.UserId.Value) : includeNames))));

        // Keep names client-side for the same Unicode comparison on SQLite and
        // PostgreSQL. Never read titles, comments or other details of busy tasks.
        var slots = candidates.Select(task => new
        {
            task.DueAt,
            task.PlannedDurationMinutes,
            task.AssigneeUserId,
            task.AssigneeName,
            Others = task.Participants.Where(p => p.Role == "assignee")
                .Select(p => new { p.UserId, p.DisplayName, p.Email }).ToList(),
        });
        await foreach (var slot in slots.AsAsyncEnumerable().WithCancellation(ct))
        {
            if (slot.DueAt.AddMinutes(NormalizeDuration(slot.PlannedDurationMinutes)) <= start) continue;
            if (slot.AssigneeUserId is int id && ids.Contains(id)) return true;
            if (slot.Others.Any(p => p.UserId is int userId ? ids.Contains(userId)
                : names.Contains((string.IsNullOrEmpty(p.DisplayName) ? p.Email : p.DisplayName).Trim().ToLowerInvariant()))) return true;
            if (slot.AssigneeUserId is null && slot.Others.Count == 0 &&
                names.Contains(slot.AssigneeName.Trim().ToLowerInvariant())) return true;
        }
        return false;
    }
}
