using Microsoft.EntityFrameworkCore;
using Npgsql;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;

namespace PayPlanner.Api.Services;

/// <summary>
/// Добавляет изменения задач в сохраняемую очередь внешних календарей.
/// </summary>
public interface IExternalCalendarTaskSyncOutbox
{
    /// <summary>
    /// Фиксирует новое состояние задачи для последующей фоновой передачи.
    /// Метод возвращается после записи в БД и не ожидает внешнюю сеть.
    /// </summary>
    Task EnqueueAsync(
        int taskId,
        string sourceProvider = ExternalCalendarSyncCoordinator.CrmProvider,
        CancellationToken cancellationToken = default);
}

/// <summary>
/// Будит обработчик очереди после появления новой записи.
/// Сигнал не является единственным способом запуска: worker также выполняет
/// периодическую проверку, поэтому перезапуск процесса не теряет поручения.
/// </summary>
public sealed class ExternalCalendarTaskSyncWakeSignal
{
    private readonly object _lock = new();
    private TaskCompletionSource _pending = NewSignal();

    /// <summary>
    /// Завершает текущее ожидание worker и сразу создаёт сигнал для следующего цикла.
    /// </summary>
    public void Pulse()
    {
        lock (_lock)
        {
            _pending.TrySetResult();
            _pending = NewSignal();
        }
    }

    /// <summary>
    /// Ожидает новое поручение либо истечение контрольного интервала.
    /// </summary>
    public Task WaitAsync(TimeSpan fallbackDelay, CancellationToken cancellationToken)
    {
        Task pending;
        lock (_lock)
        {
            pending = _pending.Task;
        }

        return Task.WhenAny(pending, Task.Delay(fallbackDelay, cancellationToken))
            .WaitAsync(cancellationToken);
    }

    private static TaskCompletionSource NewSignal()
        => new(TaskCreationOptions.RunContinuationsAsynchronously);
}

/// <summary>
/// Реализация сохраняемой очереди. Каждое изменение добавляется простой вставкой;
/// повторные записи одной задачи объединяются уже в фоновой порции без запроса
/// на проверку существования в пользовательском HTTP-запросе.
/// </summary>
public sealed class ExternalCalendarTaskSyncOutbox(
    PaymentContext db,
    ExternalCalendarTaskSyncWakeSignal wakeSignal) : IExternalCalendarTaskSyncOutbox
{
    public async Task EnqueueAsync(
        int taskId,
        string sourceProvider = ExternalCalendarSyncCoordinator.CrmProvider,
        CancellationToken cancellationToken = default)
    {
        var now = DateTime.UtcNow;
        db.ExternalCalendarTaskSyncRequests.Add(new ExternalCalendarTaskSyncRequest
        {
            TaskJournalItemId = taskId,
            SourceProvider = NormalizeSourceProvider(sourceProvider),
            Status = ExternalCalendarTaskSyncRequestStatuses.Queued,
            NextAttemptAt = now,
            CreatedAt = now,
            UpdatedAt = now,
        });
        await db.SaveChangesAsync(cancellationToken);
        wakeSignal.Pulse();
    }

    private static string NormalizeSourceProvider(string? sourceProvider)
        => string.IsNullOrWhiteSpace(sourceProvider)
            ? ExternalCalendarSyncCoordinator.CrmProvider
            : sourceProvider.Trim().ToLowerInvariant();
}

/// <summary>
/// Обрабатывает одну ограниченную порцию поручений. Повторные изменения одной
/// задачи объединяются, но запись, появившаяся во время сетевого вызова,
/// остаётся в очереди и будет обработана следующим проходом.
/// </summary>
public interface IExternalCalendarTaskSyncOutboxProcessor
{
    /// <summary>
    /// Обрабатывает одну ограниченную порцию и возвращает число объединённых групп.
    /// </summary>
    Task<int> ProcessBatchAsync(CancellationToken cancellationToken = default);
}

public sealed class ExternalCalendarTaskSyncOutboxProcessor(
    PaymentContext db,
    IExternalCalendarSyncCoordinator coordinator,
    IConfiguration configuration,
    ILogger<ExternalCalendarTaskSyncOutboxProcessor> logger)
    : IExternalCalendarTaskSyncOutboxProcessor
{
    internal const int DefaultBatchSize = 100;
    internal const int MaxAttempts = 5;
    // Use existing queue columns for the claim fence and recovery deadline.
    internal static readonly TimeSpan ClaimLifetime = TimeSpan.FromMinutes(5);
    internal const string InterruptedDispatch = "dispatch interrupted; external outcome unconfirmed";
    private const int AdvisoryLockNamespace = 0x5043504C; // Reserved for task calendar dispatch.
    private static readonly SemaphoreSlim[] LocalStripes =
        Enumerable.Range(0, 256).Select(_ => new SemaphoreSlim(1, 1)).ToArray();

    /// <inheritdoc />
    public async Task<int> ProcessBatchAsync(CancellationToken cancellationToken = default)
    {
        var now = DateTime.UtcNow;
        var batchSize = Math.Clamp(
            configuration.GetValue("ExternalCalendarTaskSyncOutbox:BatchSize", DefaultBatchSize), 1, 500);
        var requests = db.ExternalCalendarTaskSyncRequests.AsNoTracking();
        var taskIds = await requests.Where(item => item.NextAttemptAt <= now &&
                (item.Status == ExternalCalendarTaskSyncRequestStatuses.Queued ||
                 item.Status == ExternalCalendarTaskSyncRequestStatuses.Claimed ||
                 item.Status == ExternalCalendarTaskSyncRequestStatuses.Dispatching) &&
                !requests.Any(other => other.TaskJournalItemId == item.TaskJournalItemId &&
                    ((other.Status == ExternalCalendarTaskSyncRequestStatuses.UnknownOutcome && other.LastError == InterruptedDispatch) ||
                    ((other.Status == ExternalCalendarTaskSyncRequestStatuses.Claimed ||
                      other.Status == ExternalCalendarTaskSyncRequestStatuses.Dispatching) && other.NextAttemptAt > now))))
            .GroupBy(item => item.TaskJournalItemId)
            .Select(group => new { TaskId = group.Key, FirstRequest = group.Min(item => item.Id) })
            .OrderBy(item => item.FirstRequest)
            .Select(item => item.TaskId)
            .Take(batchSize * 5)
            .ToListAsync(cancellationToken);

        var processed = 0;
        foreach (var taskId in taskIds)
        {
            if (processed >= batchSize) break;
            await using var taskLock = await TryAcquireTaskLockAsync(taskId, cancellationToken);
            if (taskLock is null) continue;
            if (await ProcessTaskAsync(taskId, cancellationToken)) processed++;
        }
        return processed;
    }

    private async Task<bool> ProcessTaskAsync(int taskId, CancellationToken cancellationToken)
    {
        var requests = db.ExternalCalendarTaskSyncRequests;
        var rows = requests.Where(row => row.TaskJournalItemId == taskId);
        var now = DateTime.UtcNow;
        var inFlight = await rows.AsNoTracking()
            .Where(row => row.Status == ExternalCalendarTaskSyncRequestStatuses.Claimed ||
                          row.Status == ExternalCalendarTaskSyncRequestStatuses.Dispatching)
            .OrderBy(row => row.Id).FirstOrDefaultAsync(cancellationToken);

        if (inFlight is not null && inFlight.NextAttemptAt > now) return false;
        if (inFlight?.Status == ExternalCalendarTaskSyncRequestStatuses.Dispatching)
        {
            // The owner disappeared after dispatch was authorized. The calendar call may
            // still be in flight, so never re-dispatch this job, even if its lock is gone.
            var quarantined = await Match(inFlight.Id, inFlight.Status, inFlight.AttemptCount)
                .ExecuteUpdateAsync(set => set
                    .SetProperty(row => row.Status, ExternalCalendarTaskSyncRequestStatuses.UnknownOutcome)
                    .SetProperty(row => row.LastError, InterruptedDispatch)
                    .SetProperty(row => row.UpdatedAt, now), cancellationToken);
            if (quarantined == 1)
                logger.LogWarning("Calendar dispatch interrupted for task {TaskId}, request {RequestId}; outcome requires reconciliation.",
                    taskId, inFlight.Id);
            return true;
        }

        // A crash mid-dispatch is quarantined. Other queued changes are left untouched
        // until that explicit uncertainty has been resolved, rather than overtaking it.
        if (await rows.AnyAsync(row => row.Status == ExternalCalendarTaskSyncRequestStatuses.UnknownOutcome
            && row.LastError == InterruptedDispatch, cancellationToken)) return false;

        var due = inFlight is null
            ? await rows.AsNoTracking()
                .Where(row => row.NextAttemptAt <= now && row.Status == ExternalCalendarTaskSyncRequestStatuses.Queued)
                .OrderBy(row => row.Id).Take(500).ToArrayAsync(cancellationToken)
            : [inFlight];
        if (due.Length == 0) return false;

        var group = due.Where(row => row.SourceProvider == due[0].SourceProvider).ToArray();
        var newest = group[^1];
        var attempt = newest.AttemptCount + 1;
        var previousStatus = newest.Status;
        if (attempt > MaxAttempts)
        {
            await Match(newest.Id, previousStatus, newest.AttemptCount)
                .ExecuteUpdateAsync(set => set
                    .SetProperty(row => row.Status, ExternalCalendarTaskSyncRequestStatuses.Failed)
                    .SetProperty(row => row.LastError, "calendar claim attempts exhausted before dispatch")
                    .SetProperty(row => row.UpdatedAt, now), cancellationToken);
            return true;
        }

        var claimDeadline = now.Add(ClaimLifetime);
        var claimed = await Match(newest.Id, previousStatus, newest.AttemptCount)
            .ExecuteUpdateAsync(set => set
                .SetProperty(row => row.Status, ExternalCalendarTaskSyncRequestStatuses.Claimed)
                .SetProperty(row => row.AttemptCount, attempt)
                .SetProperty(row => row.NextAttemptAt, claimDeadline)
                .SetProperty(row => row.UpdatedAt, now), cancellationToken);
        if (claimed != 1) return false;

        var fence = Match(newest.Id, ExternalCalendarTaskSyncRequestStatuses.Dispatching, attempt);
        var started = await Match(newest.Id, ExternalCalendarTaskSyncRequestStatuses.Claimed, attempt)
            .ExecuteUpdateAsync(set => set
                .SetProperty(row => row.Status, ExternalCalendarTaskSyncRequestStatuses.Dispatching), cancellationToken);
        if (started != 1) return false;

        IReadOnlyList<CalendarTaskDispatchFailure> failures;
        try
        {
            failures = await coordinator.DispatchTaskForConnectedUsersAsync(
                newest.TaskJournalItemId, newest.SourceProvider, cancellationToken);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            // The coordinator did not return per-provider outcomes. It might already have
            // made a successful write, so fail closed rather than retrying both providers.
            var observedAt = DateTime.UtcNow;
            await fence.ExecuteUpdateAsync(set => set
                .SetProperty(row => row.Status, ExternalCalendarTaskSyncRequestStatuses.UnknownOutcome)
                .SetProperty(row => row.UpdatedAt, observedAt)
                .SetProperty(row => row.LastError, InterruptedDispatch), cancellationToken);
            logger.LogWarning(ex, "Unconfirmed calendar dispatch for task {TaskId}, attempt {Attempt}.", taskId, attempt);
            return true;
        }

        await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken);
        if (await fence.ExecuteDeleteAsync(cancellationToken) != 1) return false;
        await RemoveCoalescedAsync();
        foreach (var failure in failures.GroupBy(failure => failure.Provider).Select(items => items.First()))
        {
            var failedAt = DateTime.UtcNow;
            var status = failure.Kind == CalendarTaskDispatchFailureKind.Permanent || attempt >= MaxAttempts
                ? failure.Kind == CalendarTaskDispatchFailureKind.UnknownOutcome
                    ? ExternalCalendarTaskSyncRequestStatuses.UnknownOutcome
                    : ExternalCalendarTaskSyncRequestStatuses.Failed
                : ExternalCalendarTaskSyncRequestStatuses.Queued;
            requests.Add(new ExternalCalendarTaskSyncRequest
            {
                TaskJournalItemId = taskId,
                // Source is suppressed by the coordinator; the opposite label targets only the failed provider.
                SourceProvider = failure.Provider == ExternalCalendarSyncCoordinator.GoogleProvider
                    ? ExternalCalendarSyncCoordinator.YandexProvider : ExternalCalendarSyncCoordinator.GoogleProvider,
                AttemptCount = attempt,
                Status = status,
                LastError = $"{failure.Provider}: {failure.Kind}",
                NextAttemptAt = failedAt.Add(ResolveRetryDelay(attempt)),
                CreatedAt = newest.CreatedAt,
                UpdatedAt = failedAt,
            });
            logger.LogWarning("Calendar dispatch {Status} for task {TaskId}, provider {Provider}, attempt {Attempt}.",
                status, taskId, failure.Provider, attempt);
        }
        await db.SaveChangesAsync(cancellationToken);
        await transaction.CommitAsync(cancellationToken);
        return true;

        IQueryable<ExternalCalendarTaskSyncRequest> Match(long id, string status, int version) =>
            requests.Where(row => row.Id == id && row.Status == status && row.AttemptCount == version);

        async Task RemoveCoalescedAsync()
        {
            var ids = group.Where(row => row.Id != newest.Id).Select(row => row.Id).ToArray();
            if (ids.Length > 0)
                await rows.Where(row => ids.Contains(row.Id) && row.Status == ExternalCalendarTaskSyncRequestStatuses.Queued)
                    .ExecuteDeleteAsync(cancellationToken);
        }
    }

    private async ValueTask<IAsyncDisposable?> TryAcquireTaskLockAsync(int taskId, CancellationToken cancellationToken)
    {
        if (db.Database.IsNpgsql())
        {
            // A separate physical connection holds only a transaction-scoped advisory lock.
            // Provider reservations must be committed independently on the work connection.
            var connectionString = new NpgsqlConnectionStringBuilder(db.Database.GetConnectionString())
            {
                Multiplexing = false,
                ApplicationName = "PayPlanner calendar outbox lock",
            };
            var connection = new NpgsqlConnection(connectionString.ConnectionString);
            try
            {
                await connection.OpenAsync(cancellationToken);
                var transaction = await connection.BeginTransactionAsync(cancellationToken);
                await using var command = new NpgsqlCommand("SELECT pg_try_advisory_xact_lock(@scope, @task)", connection, transaction);
                command.Parameters.AddWithValue("scope", AdvisoryLockNamespace);
                command.Parameters.AddWithValue("task", taskId);
                if (await command.ExecuteScalarAsync(cancellationToken) is true)
                    return new PostgresTaskLock(connection, transaction);
                await transaction.DisposeAsync();
            }
            catch
            {
                await connection.DisposeAsync();
                throw;
            }
            await connection.DisposeAsync();
            return null;
        }

        if (db.Database.ProviderName != "Microsoft.EntityFrameworkCore.Sqlite")
            throw new NotSupportedException("Calendar task dispatch locking requires PostgreSQL or single-process SQLite.");
        var stripe = LocalStripes[(int)((uint)taskId % (uint)LocalStripes.Length)];
        return await stripe.WaitAsync(0, cancellationToken) ? new LocalTaskLock(stripe) : null;
    }

    private sealed class PostgresTaskLock(NpgsqlConnection connection, NpgsqlTransaction transaction) : IAsyncDisposable
    {
        public async ValueTask DisposeAsync()
        {
            try { await transaction.DisposeAsync(); }
            finally { await connection.DisposeAsync(); }
        }
    }

    private sealed class LocalTaskLock(SemaphoreSlim semaphore) : IAsyncDisposable
    {
        public ValueTask DisposeAsync()
        {
            semaphore.Release();
            return ValueTask.CompletedTask;
        }
    }

    private static TimeSpan ResolveRetryDelay(int attemptCount)
        => TimeSpan.FromSeconds(Math.Min(300, 5 * Math.Pow(2, Math.Max(0, attemptCount - 1))));


}

/// <summary>
/// Постоянно обслуживает очередь синхронизации. При отсутствии работы процесс
/// спит до сигнала либо до контрольной проверки, не создавая активного polling.
/// </summary>
public sealed class ExternalCalendarTaskSyncOutboxWorker(
    IServiceScopeFactory scopeFactory,
    ExternalCalendarTaskSyncWakeSignal wakeSignal,
    ILogger<ExternalCalendarTaskSyncOutboxWorker> logger) : BackgroundService
{
    private static readonly TimeSpan IdleDelay = TimeSpan.FromSeconds(5);

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        while (!stoppingToken.IsCancellationRequested)
        {
            try
            {
                using var scope = scopeFactory.CreateScope();
                var processed = await scope.ServiceProvider
                    .GetRequiredService<IExternalCalendarTaskSyncOutboxProcessor>()
                    .ProcessBatchAsync(stoppingToken);
                if (processed == 0)
                {
                    await wakeSignal.WaitAsync(IdleDelay, stoppingToken);
                }
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                return;
            }
            catch (Exception ex)
            {
                logger.LogError(ex, "External calendar task sync outbox worker failed.");
                await Task.Delay(IdleDelay, stoppingToken);
            }
        }
    }
}
