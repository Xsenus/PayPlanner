using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;

namespace PayPlanner.Api.Services.Security;

public sealed class SecurityMaintenance(
    IServiceScopeFactory scopes, TimeProvider clock, ILogger<SecurityMaintenance> logger) : BackgroundService
{
    private const int BatchSize = 500;

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromMinutes(5), clock);
        try
        {
            while (await timer.WaitForNextTickAsync(stoppingToken))
            {
                try
                {
                    await using var scope = scopes.CreateAsyncScope();
                    var db = scope.ServiceProvider.GetRequiredService<PaymentContext>();
                    await RunOnceAsync(db, clock.GetUtcNow().UtcDateTime, stoppingToken);
                }
                catch (Exception error) when (!stoppingToken.IsCancellationRequested)
                {
                    logger.LogWarning("Не удалось обслужить журнал безопасности ({Type}). Следующая попытка через 5 минут.",
                        error.GetType().Name);
                }
            }
        }
        catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
        {
        }
    }

    internal static async Task RunOnceAsync(PaymentContext db, DateTime now, CancellationToken ct)
    {
        var days = await db.SecurityPolicies.AsNoTracking().Where(policy => policy.Id == 1)
            .Select(policy => (int?)policy.RetentionDays).SingleOrDefaultAsync(ct);
        var cutoff = now.AddDays(-(days is >= 30 and <= 730 ? days.Value : 180));

        await db.SecurityChallenges.Where(item => item.ExpiresAt <= now).ExecuteDeleteAsync(ct);
        await db.SecurityTotps.Where(item => item.EnabledAt == null && item.SetupExpiresAt <= now
            && (item.LockedUntil == null || item.LockedUntil <= now)).ExecuteDeleteAsync(ct);

        // Limit the work per tick after a long outage. Keep the terminal time of a session,
        // not its start time or the last client heartbeat, as the retention boundary.
        for (var batch = 0; batch < 10; batch++)
        {
            var deletedEvents = await db.SecurityEvents.Where(item => item.At < cutoff)
                .OrderBy(item => item.At).ThenBy(item => item.Id).Take(BatchSize).ExecuteDeleteAsync(ct);
            var deletedSessions = await db.SecuritySessions.Where(item =>
                    item.EndedAt < cutoff || item.EndedAt == null && item.ExpiresAt < cutoff)
                .OrderBy(item => item.ExpiresAt).ThenBy(item => item.Id).Take(BatchSize).ExecuteDeleteAsync(ct);
            var expired = await RecordExpirationsAsync(db, cutoff, now, ct);
            if (deletedEvents < BatchSize && deletedSessions < BatchSize && expired < BatchSize) break;
        }
    }

    private static async Task<int> RecordExpirationsAsync(PaymentContext db, DateTime cutoff, DateTime now, CancellationToken ct)
    {
        // Locked sessions can still be unlocked by PIN. Only absolute expiry ends a session here.
        var due = db.SecuritySessions.AsNoTracking().Where(item =>
            item.EndedAt == null && item.ExpiresAt >= cutoff && item.ExpiresAt <= now);
        var batch = await due.OrderBy(item => item.ExpiresAt).ThenBy(item => item.Id).Take(BatchSize)
            .Select(item => new { item.Id, item.UserId, item.DeviceId, item.ExpiresAt, item.Ip, item.Browser }).ToListAsync(ct);
        if (batch.Count == 0) return 0;

        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        var ids = batch.Select(item => item.Id).ToArray();
        var changed = await due.Where(item => ids.Contains(item.Id)).ExecuteUpdateAsync(update => update
            .SetProperty(item => item.EndedAt, item => item.ExpiresAt)
            .SetProperty(item => item.Reason, "expired"), ct);
        if (changed != batch.Count)
        {
            // A logout, refresh or another worker won the race. Retry a fresh batch on the next tick.
            await transaction.RollbackAsync(ct);
            return 0;
        }

        var events = batch.Select(item => new SecurityEvent
        {
            At = item.ExpiresAt,
            Kind = "expired",
            UserId = item.UserId,
            SessionId = item.Id,
            DeviceId = item.DeviceId,
            Ip = item.Ip,
            Browser = item.Browser,
        }).ToArray();
        db.SecurityEvents.AddRange(events);
        await db.SaveChangesAsync(ct);
        await transaction.CommitAsync(ct);
        foreach (var item in events) db.Entry(item).State = EntityState.Detached;
        return changed;
    }
}
