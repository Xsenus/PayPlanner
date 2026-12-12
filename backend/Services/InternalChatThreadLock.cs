using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;

namespace PayPlanner.Api.Services;

/// <summary>Serializes chat publication and history boundaries within an existing transaction.</summary>
internal static class InternalChatThreadLock
{
    public static async Task<bool> AcquireAsync(PaymentContext db, int threadId, CancellationToken ct)
    {
        if (db.Database.CurrentTransaction is null)
            throw new InvalidOperationException("Chat thread admission requires an active transaction.");
        return await db.InternalChatThreads.Where(item => item.Id == threadId)
            .ExecuteUpdateAsync(set => set.SetProperty(item => item.UpdatedAt, item => item.UpdatedAt), ct) == 1;
    }

    // Call after taking the thread lock. SQLite already holds the write lock.
    public static async Task<int?> ReadCaseForPublicationAsync(PaymentContext db, int threadId, CancellationToken ct)
    {
        if (db.Database.CurrentTransaction is null)
            throw new InvalidOperationException("Chat case attribution requires an active transaction.");

        var taskId = await db.InternalChatThreads.AsNoTracking()
            .Where(thread => thread.Id == threadId && thread.Kind == InternalChatThreadKinds.Task)
            .Select(thread => thread.TaskJournalItemId).SingleOrDefaultAsync(ct);
        if (!taskId.HasValue) return null;

        if (db.Database.IsNpgsql())
            await db.Database.ExecuteSqlInterpolatedAsync(
                $"SELECT \"Id\" FROM \"TaskJournalItems\" WHERE \"Id\" = {taskId.Value} FOR SHARE", ct);

        return await db.TaskJournalItems.AsNoTracking().Where(task => task.Id == taskId.Value)
            .Select(task => task.ClientCaseId).SingleOrDefaultAsync(ct);
    }
}
