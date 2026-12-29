using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using PayPlanner.Api.Data;
using PayPlanner.Api.Services.Tasks;

namespace PayPlanner.Api.Services.Notifications;

/// <summary>Delivers the current reassigned reviewer notification with an expiring, owned claim.</summary>
public sealed class TaskDeadlineReviewerDispatchProcessor(
    PaymentContext db,
    INotificationService notifications,
    TimeProvider? timeProvider = null,
    ILogger<TaskDeadlineReviewerDispatchProcessor>? logger = null)
{
    private TimeProvider Clock => timeProvider ?? TimeProvider.System;
    private ILogger Log => logger ?? NullLogger<TaskDeadlineReviewerDispatchProcessor>.Instance;

    public async Task<int> RefreshRoutesAsync(int afterId, CancellationToken ct)
    {
        var policy = await TaskDeadlinePolicy.ReadAsync(db, ct);
        var requests = await db.TaskJournalDeadlineChangeRequests.AsNoTracking()
            .Where(item => item.Id > afterId && item.Status == "pending" && item.RequestedByUserId.HasValue &&
                (policy.Restrict || item.CreatedComment != null && item.CreatedComment.MetadataJson.Contains(TaskDeadlinePolicy.IndependentReviewerMarker)
                    || item.UpdatedAt.HasValue && item.ReviewerUserId != item.TaskJournalItem.AuthorUserId))
            .OrderBy(item => item.Id).Take(25)
            .Include(item => item.TaskJournalItem).ThenInclude(task => task.Participants)
            .Include(item => item.CreatedComment)
            .ToListAsync(ct);
        var independent = requests.Where(policy.RequiresIndependentReviewer).ToList();
        var reviewers = await policy.ResolveReviewersAsync(db, independent
            .Select(request => (request.Id, request.TaskJournalItem, request.RequestedByUserId)).ToList(), ct);
        foreach (var request in requests)
        {
            var reviewer = reviewers.GetValueOrDefault(request.Id);
            if (!policy.RequiresIndependentReviewer(request))
            {
                if (!TaskDeadlinePolicy.HasReassignedReviewer(request, request.TaskJournalItem.AuthorUserId)) continue;
                reviewer = TaskDeadlinePolicy.AuthorReviewer(request.TaskJournalItem);
            }
            if (request.ReviewerUserId == reviewer?.Id) continue;
            await using var lease = await TaskDeadlineRequestLease.TryAcquireAsync(
                db, request.RequestedByUserId!.Value, request.TaskJournalItemId, ct);
            if (lease is null) continue;
            var latest = await db.TaskJournalDeadlineChangeRequests.AsNoTracking()
                .Include(item => item.TaskJournalItem).ThenInclude(task => task.Participants)
                .Include(item => item.CreatedComment)
                .SingleOrDefaultAsync(item => item.Id == request.Id && item.Status == "pending", ct);
            var currentPolicy = await TaskDeadlinePolicy.ReadAsync(db, ct);
            if (latest is null) continue;
            if (currentPolicy.RequiresIndependentReviewer(latest))
                reviewer = await currentPolicy.ResolveReviewerAsync(db, latest.TaskJournalItem, ct, latest.RequestedByUserId);
            else if (TaskDeadlinePolicy.HasReassignedReviewer(latest, latest.TaskJournalItem.AuthorUserId))
                reviewer = TaskDeadlinePolicy.AuthorReviewer(latest.TaskJournalItem);
            else
                continue;
            if (latest.ReviewerUserId == reviewer?.Id) continue;
            var id = reviewer?.Id;
            var name = reviewer?.Name ?? string.Empty;
            var now = TaskDeadlinePolicy.NextReviewerAssignmentTime(latest.UpdatedAt, Clock.GetUtcNow().UtcDateTime);
            await db.TaskJournalDeadlineChangeRequests.Where(item => item.Id == latest.Id && item.Status == "pending")
                .ExecuteUpdateAsync(set => set.SetProperty(item => item.ReviewerUserId, id)
                    .SetProperty(item => item.ReviewerName, name)
                    .SetProperty(item => item.UpdatedAt, (DateTime?)now)
                    .SetProperty(item => item.ReviewerDispatchPending, id.HasValue)
                    .SetProperty(item => item.ReviewerDispatchLeaseToken, (string?)null)
                    .SetProperty(item => item.ReviewerDispatchLeaseUntil, (DateTime?)null)
                    .SetProperty(item => item.ReviewerDispatchAttempts, 0), ct);
            await lease.CommitAsync(ct);
        }
        return requests.Count == 0 ? 0 : requests[^1].Id;
    }

    public async Task<int> ProcessBatchAsync(CancellationToken ct)
    {
        if (db.Database.CurrentTransaction is not null || db.ChangeTracker.HasChanges())
            throw new InvalidOperationException("Deadline reviewer recovery requires a clean, committed context.");
        var now = Clock.GetUtcNow().UtcDateTime;
        var ids = await db.TaskJournalDeadlineChangeRequests.AsNoTracking()
            .Where(item => item.ReviewerDispatchPending && (item.ReviewerDispatchLeaseUntil == null || item.ReviewerDispatchLeaseUntil <= now))
            .OrderBy(item => item.ReviewerDispatchLeaseUntil).ThenBy(item => item.Id)
            .Select(item => item.Id).Take(50).ToArrayAsync(ct);
        var completed = 0;
        foreach (var id in ids)
        {
            try { if (await ProcessAsync(id, ct)) completed++; }
            finally { db.ChangeTracker.Clear(); }
        }
        return completed;
    }

    public async Task<bool> ProcessAsync(int id, CancellationToken ct)
    {
        if (db.Database.CurrentTransaction is not null)
            throw new InvalidOperationException("Deadline reviewer notifications require a committed transaction.");
        var now = Clock.GetUtcNow().UtcDateTime;
        var previousAttempts = await db.TaskJournalDeadlineChangeRequests.AsNoTracking()
            .Where(item => item.Id == id && item.ReviewerDispatchPending
                && (item.ReviewerDispatchLeaseUntil == null || item.ReviewerDispatchLeaseUntil <= now))
            .Select(item => (int?)item.ReviewerDispatchAttempts).SingleOrDefaultAsync(ct);
        if (!previousAttempts.HasValue) return false;
        var token = Guid.NewGuid().ToString("N");
        var retryMinutes = Math.Min(60, 2 * (1 << Math.Clamp(previousAttempts.Value, 0, 5)));
        var leaseUntil = now.AddMinutes(retryMinutes);
        var claimed = await db.TaskJournalDeadlineChangeRequests
            .Where(item => item.Id == id && item.ReviewerDispatchPending && item.ReviewerDispatchAttempts == previousAttempts.Value
                && (item.ReviewerDispatchLeaseUntil == null || item.ReviewerDispatchLeaseUntil <= now))
            .ExecuteUpdateAsync(setters => setters.SetProperty(item => item.ReviewerDispatchLeaseToken, token)
                .SetProperty(item => item.ReviewerDispatchLeaseUntil, (DateTime?)leaseUntil)
                .SetProperty(item => item.ReviewerDispatchAttempts, item => item.ReviewerDispatchAttempts < 30 ? item.ReviewerDispatchAttempts + 1 : 30), ct);
        if (claimed != 1) return false;

        try
        {
            var request = await db.TaskJournalDeadlineChangeRequests.AsNoTracking()
                .Include(item => item.TaskJournalItem).ThenInclude(task => task.Participants)
                .Include(item => item.CreatedComment)
                .SingleOrDefaultAsync(item => item.Id == id && item.ReviewerDispatchPending && item.ReviewerDispatchLeaseToken == token, ct);
            if (request is null) return false;
            // A delivery can be claimed before this page is visited by RefreshRoutesAsync.
            var obsoleteFallback = TaskDeadlinePolicy.HasReassignedReviewer(request, request.TaskJournalItem.AuthorUserId)
                && !(await TaskDeadlinePolicy.ReadAsync(db, ct)).RequiresIndependentReviewer(request);
            if (!obsoleteFallback && string.Equals(request.Status, "pending", StringComparison.OrdinalIgnoreCase) && request.ReviewerUserId is > 0)
            {
                using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
                timeout.CancelAfter(TimeSpan.FromSeconds(90));
                await notifications.NotifyTaskDeadlineReviewerAssignedAsync(request.TaskJournalItem, request, timeout.Token);
            }

            var finishedAt = Clock.GetUtcNow().UtcDateTime;
            using var settleTimeout = new CancellationTokenSource(TimeSpan.FromSeconds(5));
            var settled = await db.TaskJournalDeadlineChangeRequests
                .Where(item => item.Id == id && item.ReviewerDispatchPending && item.ReviewerDispatchLeaseToken == token
                    && item.ReviewerDispatchLeaseUntil > finishedAt)
                .ExecuteUpdateAsync(setters => setters.SetProperty(item => item.ReviewerDispatchPending, false)
                    .SetProperty(item => item.ReviewerDispatchLeaseToken, (string?)null)
                    .SetProperty(item => item.ReviewerDispatchLeaseUntil, (DateTime?)null), settleTimeout.Token);
            return settled == 1;
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested) { throw; }
        catch (Exception error)
        {
            Log.LogWarning(error, "Deadline reviewer notification for request {RequestId} remains queued.", id);
            return false;
        }
    }
}

public sealed class TaskDeadlineReviewerDispatchWorker(IServiceScopeFactory scopes,
    ILogger<TaskDeadlineReviewerDispatchWorker> logger) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(15));
        var routeCursor = 0;
        do
        {
            try
            {
                await using var scope = scopes.CreateAsyncScope();
                var processor = scope.ServiceProvider.GetRequiredService<TaskDeadlineReviewerDispatchProcessor>();
                routeCursor = await processor.RefreshRoutesAsync(routeCursor, stoppingToken);
                await processor.ProcessBatchAsync(stoppingToken);
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested) { break; }
            catch (Exception error) { logger.LogWarning(error, "Deadline reviewer notifications will be retried."); }
        } while (await timer.WaitForNextTickAsync(stoppingToken));
    }
}
