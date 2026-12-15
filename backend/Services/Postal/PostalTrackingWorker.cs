using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services.Notifications;

namespace PayPlanner.Api.Services.Postal;

internal sealed class PostalTrackingWorker(IServiceScopeFactory scopes, IOptions<PostalTrackingOptions> options,
    ILogger<PostalTrackingWorker> logger) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        if (!options.Value.IsConfigured) return;
        using var timer = new PeriodicTimer(TimeSpan.FromMinutes(1));
        do
        {
            try
            {
                await using var scope = scopes.CreateAsyncScope();
                await scope.ServiceProvider.GetRequiredService<PostalTrackingProcessor>().PollAsync(stoppingToken);
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested) { break; }
            catch (Exception ex)
            {
                // Provider and persistence errors may include request data. Never log their message or body.
                logger.LogWarning("Postal tracking failed ({ErrorType}). The journal has not been advanced.", ex.GetType().Name);
            }
        } while (await timer.WaitForNextTickAsync(stoppingToken));
    }
}

internal sealed class PostalTrackingProcessor(PaymentContext db, IRussianPostClient client,
    IOptions<PostalTrackingOptions> options, INotificationService notifications, TimeProvider? timeProvider = null)
{
    private const string CursorKey = "postal.tracking.pollCursor";
    private DateTime Now => (timeProvider ?? TimeProvider.System).GetUtcNow().UtcDateTime;

    private sealed record Candidate(int EntryId, int CaseId, int Version, string Number);

    internal async Task PollAsync(CancellationToken ct)
    {
        if (!options.Value.IsConfigured) return;
        var candidate = await ReserveAsync(ct);
        if (candidate == null) return;

        // Never wait for the carrier while holding the case or quota lock.
        var history = await client.GetHistoryAsync(candidate.Number, ct);
        if (history.Count == 0) return;
        await ApplyAsync(candidate, history, ct);
    }

    // Shared round-robin cursor. Charge even failed calls against the account's quota.
    private async Task<Candidate?> ReserveAsync(CancellationToken ct)
    {
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        if (db.Database.IsNpgsql() && !await db.Database.SqlQuery<bool>(
                $"SELECT pg_try_advisory_xact_lock(831035, hashtext({CursorKey})) AS \"Value\"").SingleAsync(ct))
            return null;
        var state = await db.SystemSettings.SingleOrDefaultAsync(x => x.Key == CursorKey, ct);
        var now = Now;
        if (state != null && now < state.UpdatedAt.AddMinutes(options.Value.IntervalMinutes)) return null;
        int.TryParse(state?.Value, NumberStyles.None, CultureInfo.InvariantCulture, out var cursor);
        var candidates = db.CaseJournalRevisions.AsNoTracking()
            .Where(x => x.Entry.Kind == "postal" && x.Entry.CurrentVersion == x.Version
                && x.TrackingNumber != null && x.Entry.NumberKey == x.TrackingNumber && PostalStatuses.Active.Contains(x.Status))
            .OrderBy(x => x.EntryId);
        Task<Candidate?> AfterAsync(int entryId) => candidates.Where(x => x.EntryId > entryId)
            .Select(x => new Candidate(x.EntryId, x.Entry.ClientCaseId, x.Version, x.TrackingNumber!))
            .FirstOrDefaultAsync(ct);
        var next = await AfterAsync(cursor);
        if (next == null && cursor > 0) next = await AfterAsync(0);
        if (next == null) return null;
        if (state == null)
        {
            state = new SystemSetting { Key = CursorKey, CreatedAt = now };
            db.SystemSettings.Add(state);
        }
        state.Value = next.EntryId.ToString(CultureInfo.InvariantCulture);
        state.UpdatedAt = now;
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return next;
    }

    private async Task ApplyAsync(Candidate candidate, IReadOnlyList<PostalOperation> history, CancellationToken ct)
    {
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        if (db.Database.IsNpgsql())
            await db.Database.ExecuteSqlInterpolatedAsync(
                $"SELECT \"Id\" FROM \"ClientCases\" WHERE \"Id\" = {candidate.CaseId} FOR UPDATE NOWAIT", ct);
        var current = await db.CaseJournalRevisions.Include(x => x.Entry).SingleOrDefaultAsync(x =>
            x.EntryId == candidate.EntryId && x.Entry.ClientCaseId == candidate.CaseId && x.Entry.Kind == "postal"
            && x.Version == candidate.Version && x.Version == x.Entry.CurrentVersion
            && x.TrackingNumber == candidate.Number, ct);
        if (current == null || !PostalStatuses.Active.Contains(current.Status)) return;

        // The carrier returns a full timeline, often predating entry creation. Keep the carrier's
        // UTC time on system revisions and the separate CreatedAt audit time. A new opt-in after
        // a manual correction resumes from the current snapshot without replaying the old timeline.
        var previous = await db.CaseJournalRevisions.AsNoTracking()
            .Where(x => x.EntryId == current.EntryId && x.AuthorId == 0)
            .OrderByDescending(x => x.Version).Select(x => new { x.OccurredAt, x.RequestHash }).FirstOrDefaultAsync(ct);
        var now = Now;
        var operations = history.Where(x => x.OccurredAtUtc.Kind == DateTimeKind.Utc && x.OccurredAtUtc <= now
            && PostalStatuses.IsCarrierStatus(x.Status)).OrderBy(x => x.OccurredAtUtc).ToArray();
        if (operations.Length == 0) return;
        var begin = 0;
        if (previous != null)
        {
            if (current.Status == "tracking") begin = operations.Length - 1;
            else
            {
                var last = Array.FindLastIndex(operations, x => Fingerprint(x) == previous.RequestHash);
                begin = last >= 0 ? last + 1 : Array.FindIndex(operations, x => x.OccurredAtUtc > previous.OccurredAt);
                if (begin < 0) return;
            }
        }

        var status = current.Status;
        CaseJournalRevision? latest = null;
        foreach (var operation in operations.Skip(begin))
        {
            if (status == operation.Status || (previous != null && operation.OccurredAtUtc < previous.OccurredAt)) continue;
            if (status == "returning" && operation.Status != "returned") continue;
            status = operation.Status;
            latest = new CaseJournalRevision
            {
                Entry = current.Entry,
                Version = checked(++current.Entry.CurrentVersion),
                AuthorId = 0,
                AuthorName = "Почта России",
                OperationId = Guid.NewGuid(),
                RequestHash = Fingerprint(operation),
                OccurredAt = operation.OccurredAtUtc,
                CreatedAt = now,
                Status = status,
                TrackingNumber = current.TrackingNumber,
                Correspondent = current.Correspondent,
                Direction = current.Direction,
                ItemType = current.ItemType,
                Subject = current.Subject,
                DocumentId = current.DocumentId,
                Note = operation.Description,
                SearchText = string.Join('\n', current.Correspondent, current.TrackingNumber, current.Subject, operation.Description).ToUpperInvariant()
            };
            db.CaseJournalRevisions.Add(latest);
            if (status is "delivered" or "returned") break;
        }
        if (latest == null) return;
        await db.SaveChangesAsync(ct);
        if (latest.Status != current.Status)
            await notifications.NotifyPostalStatusAsync(candidate.CaseId, latest.Id, ct);
        await tx.CommitAsync(ct);
    }

    private static string Fingerprint(PostalOperation operation)
        => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(
            FormattableString.Invariant($"postal:{operation.OccurredAtUtc.Ticks}:{operation.Status}"))));
}
