using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;

namespace PayPlanner.Api.Services.Tasks;

internal static class TaskModificationPolicy
{
    internal const string RestrictExecutorKey = "tasks.restrictExecutorEditing";

    internal static async Task<bool> RestrictExecutorAsync(PaymentContext db, CancellationToken ct)
    {
        var value = await db.SystemSettings.AsNoTracking().Where(row => row.Key == RestrictExecutorKey)
            .Select(row => row.Value).SingleOrDefaultAsync(ct);
        return !bool.TryParse(value, out var restrict) || restrict;
    }

    internal static bool Allows(TaskJournalItem task, int actorId, bool isAdmin, bool canEditOwn,
        bool canEditOthers, bool restrictExecutor)
    {
        if (isAdmin) return true;
        if (task.AuthorUserId == actorId) return canEditOwn;
        if (TaskDeadlinePolicy.IsExecutor(task, actorId)) return canEditOwn && !restrictExecutor;
        return canEditOthers;
    }
}
