using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;

namespace PayPlanner.Api.Services;

public sealed class CalendarSyncLogRetentionService : BackgroundService
{
    public const string EnabledSettingKey = "calendar.syncLogRetention.enabled";
    public const string RetentionDaysSettingKey = "calendar.syncLogRetention.retentionDays";
    public const string IntervalHoursSettingKey = "calendar.syncLogRetention.intervalHours";
    public const string BatchSizeSettingKey = "calendar.syncLogRetention.batchSize";

    public const int DefaultRetentionDays = 90;
    public const int DefaultIntervalHours = 24;
    public const int DefaultBatchSize = 5000;

    private const int DeleteChunkSize = 500;
    private static readonly TimeSpan StartupDelay = TimeSpan.FromMinutes(5);

    private readonly IServiceScopeFactory _scopeFactory;
    private readonly IConfiguration _configuration;
    private readonly ILogger<CalendarSyncLogRetentionService> _logger;
    private readonly ISystemJobRunStateService? _jobRunState;
    private readonly SemaphoreSlim _runLock = new(1, 1);

    public CalendarSyncLogRetentionService(
        IServiceScopeFactory scopeFactory,
        IConfiguration configuration,
        ILogger<CalendarSyncLogRetentionService> logger,
        ISystemJobRunStateService? jobRunState = null)
    {
        _scopeFactory = scopeFactory;
        _configuration = configuration;
        _logger = logger;
        _jobRunState = jobRunState;
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        try
        {
            await Task.Delay(StartupDelay, stoppingToken);
        }
        catch (TaskCanceledException)
        {
            return;
        }

        while (!stoppingToken.IsCancellationRequested)
        {
            var settings = new CalendarSyncLogRetentionSettings(true, DefaultRetentionDays, DefaultIntervalHours, DefaultBatchSize);
            try
            {
                settings = await ResolveSettingsAsync(stoppingToken);
                if (settings.Enabled)
                {
                    await RunOnceAsync(settings, DateTime.UtcNow, stoppingToken);
                }
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                _logger.LogError(ex, "Calendar sync log retention job failed.");
                if (_jobRunState is not null)
                {
                    await _jobRunState.RecordFailureAsync(
                        SystemJobKeys.CalendarSyncLogRetention,
                        DateTime.UtcNow,
                        ex,
                        "Очистка журналов синхронизации календарей завершилась с ошибкой.",
                        stoppingToken);
                }
            }

            try
            {
                await Task.Delay(TimeSpan.FromHours(settings.IntervalHours), stoppingToken);
            }
            catch (TaskCanceledException)
            {
            }
        }
    }

    public async Task<CalendarSyncLogRetentionResult> RunOnceAsync(CancellationToken cancellationToken = default)
    {
        var startedAt = DateTime.UtcNow;
        var settings = await ResolveSettingsAsync(cancellationToken);
        return await RunOnceAsync(settings, startedAt, cancellationToken);
    }

    private async Task<CalendarSyncLogRetentionResult> RunOnceAsync(
        CalendarSyncLogRetentionSettings settings,
        DateTime startedAt,
        CancellationToken cancellationToken)
    {
        if (!settings.Enabled)
        {
            await RecordSuccessAsync(startedAt, 0, "Очистка журналов синхронизации календарей выключена в настройках.", cancellationToken);
            return new CalendarSyncLogRetentionResult(0, 0, false);
        }

        await _runLock.WaitAsync(cancellationToken);
        try
        {
            var result = await DeleteExpiredLogsAsync(settings, cancellationToken);
            await RecordSuccessAsync(
                startedAt,
                result.TotalDeletedCount,
                result.TotalDeletedCount > 0
                    ? $"Удалено устаревших записей синхронизации календарей: Google — {result.GoogleDeletedCount}, Яндекс — {result.YandexDeletedCount}."
                    : "Срок хранения журналов синхронизации календарей проверен, удаление не требовалось.",
                cancellationToken);
            return result;
        }
        finally
        {
            _runLock.Release();
        }
    }

    public async Task<CalendarSyncLogRetentionCounts> CountEligibleLogsAsync(CancellationToken cancellationToken = default)
    {
        var settings = await ResolveSettingsAsync(cancellationToken);
        if (!settings.Enabled)
        {
            return new CalendarSyncLogRetentionCounts(0, 0);
        }

        using var scope = _scopeFactory.CreateScope();
        var context = scope.ServiceProvider.GetRequiredService<PaymentContext>();
        var cutoff = DateTime.UtcNow.AddDays(-settings.RetentionDays);
        var counts = await context.Database
            .SqlQuery<CalendarSyncLogRetentionCountSnapshot>($$"""
                SELECT
                    CAST((SELECT COUNT(*) FROM "GoogleCalendarSyncLogs" WHERE "CreatedAt" < {{cutoff}}
                        AND ("Status" <> 'pending' OR "Operation" <> 'review-external-change'
                            OR "CalendarSyncCalendarId" IS NULL OR "TaskJournalItemId" IS NULL OR "ConnectionId" IS NULL)) AS INTEGER) AS "GoogleCount",
                    CAST((SELECT COUNT(*) FROM "YandexCalendarSyncLogs" WHERE "CreatedAt" < {{cutoff}}
                        AND ("Status" <> 'pending' OR "Operation" <> 'review-external-change'
                            OR "CalendarSyncCalendarId" IS NULL OR "TaskJournalItemId" IS NULL OR "ConnectionId" IS NULL)) AS INTEGER) AS "YandexCount"
                """)
            .SingleAsync(cancellationToken);
        return new CalendarSyncLogRetentionCounts(counts.GoogleCount, counts.YandexCount);
    }

    private async Task<CalendarSyncLogRetentionResult> DeleteExpiredLogsAsync(
        CalendarSyncLogRetentionSettings settings,
        CancellationToken cancellationToken)
    {
        using var scope = _scopeFactory.CreateScope();
        var context = scope.ServiceProvider.GetRequiredService<PaymentContext>();
        var sqliteMaintenanceService = scope.ServiceProvider.GetService<ISqliteMaintenanceService>();
        var cutoff = DateTime.UtcNow.AddDays(-settings.RetentionDays);

        // Recheck eligibility when deleting each chunk in case the review state changed.
        var eligibleGoogle = context.GoogleCalendarSyncLogs
            .AsNoTracking()
            .Where(item => item.CreatedAt < cutoff && (item.Status != "pending" || item.Operation != "review-external-change"
                || item.CalendarSyncCalendarId == null || item.TaskJournalItemId == null || item.ConnectionId == null));
        var eligibleYandex = context.YandexCalendarSyncLogs
            .AsNoTracking()
            .Where(item => item.CreatedAt < cutoff && (item.Status != "pending" || item.Operation != "review-external-change"
                || item.CalendarSyncCalendarId == null || item.TaskJournalItemId == null || item.ConnectionId == null));
        var googleCandidates = eligibleGoogle
            .OrderBy(item => item.CreatedAt)
            .ThenBy(item => item.Id)
            .Select(item => new { Provider = "google", item.Id })
            .Take(settings.BatchSize);
        var yandexCandidates = eligibleYandex
            .OrderBy(item => item.CreatedAt)
            .ThenBy(item => item.Id)
            .Select(item => new { Provider = "yandex", item.Id })
            .Take(settings.BatchSize);
        var candidates = await googleCandidates
            .Concat(yandexCandidates)
            .ToListAsync(cancellationToken);
        var googleIds = candidates
            .Where(item => item.Provider == "google")
            .Select(item => item.Id)
            .ToList();
        var yandexIds = candidates
            .Where(item => item.Provider == "yandex")
            .Select(item => item.Id)
            .ToList();

        var googleDeleted = await DeleteGoogleLogsAsync(eligibleGoogle, googleIds, cancellationToken);
        var yandexDeleted = await DeleteYandexLogsAsync(eligibleYandex, yandexIds, cancellationToken);
        if (googleDeleted + yandexDeleted > 0)
        {
            await (sqliteMaintenanceService?.CheckpointAsync(cancellationToken) ?? Task.CompletedTask);
            _logger.LogInformation(
                "Deleted calendar sync technical logs older than {CutoffUtc}: Google {GoogleDeleted}, Yandex {YandexDeleted} (retention {RetentionDays} days).",
                cutoff,
                googleDeleted,
                yandexDeleted,
                settings.RetentionDays);
        }

        return new CalendarSyncLogRetentionResult(googleDeleted, yandexDeleted, true);
    }

    private static async Task<int> DeleteGoogleLogsAsync(IQueryable<GoogleCalendarSyncLog> eligible, IReadOnlyList<int> ids, CancellationToken cancellationToken)
    {
        var deleted = 0;
        foreach (var chunk in ids.Chunk(DeleteChunkSize))
        {
            deleted += await eligible.Where(item => chunk.Contains(item.Id)).ExecuteDeleteAsync(cancellationToken);
        }

        return deleted;
    }

    private static async Task<int> DeleteYandexLogsAsync(IQueryable<YandexCalendarSyncLog> eligible, IReadOnlyList<int> ids, CancellationToken cancellationToken)
    {
        var deleted = 0;
        foreach (var chunk in ids.Chunk(DeleteChunkSize))
        {
            deleted += await eligible.Where(item => chunk.Contains(item.Id)).ExecuteDeleteAsync(cancellationToken);
        }

        return deleted;
    }

    private async Task<CalendarSyncLogRetentionSettings> ResolveSettingsAsync(CancellationToken cancellationToken)
    {
        using var scope = _scopeFactory.CreateScope();
        var context = scope.ServiceProvider.GetRequiredService<PaymentContext>();
        var settings = await context.SystemSettings
            .AsNoTracking()
            .Where(item => item.Key == EnabledSettingKey || item.Key == RetentionDaysSettingKey || item.Key == IntervalHoursSettingKey || item.Key == BatchSizeSettingKey)
            .ToDictionaryAsync(item => item.Key, item => item.Value, cancellationToken);

        return new CalendarSyncLogRetentionSettings(
            ParseBool(settings.GetValueOrDefault(EnabledSettingKey), _configuration.GetValue("CalendarSync:LogRetention:Enabled", true)),
            NormalizeRetentionDays(ParseInt(settings.GetValueOrDefault(RetentionDaysSettingKey), _configuration.GetValue("CalendarSync:LogRetention:RetentionDays", DefaultRetentionDays))),
            NormalizeIntervalHours(ParseInt(settings.GetValueOrDefault(IntervalHoursSettingKey), _configuration.GetValue("CalendarSync:LogRetention:IntervalHours", DefaultIntervalHours))),
            NormalizeBatchSize(ParseInt(settings.GetValueOrDefault(BatchSizeSettingKey), _configuration.GetValue("CalendarSync:LogRetention:BatchSize", DefaultBatchSize))));
    }

    private async Task RecordSuccessAsync(DateTime startedAt, int deletedCount, string summary, CancellationToken cancellationToken)
    {
        if (_jobRunState is not null)
        {
            await _jobRunState.RecordSuccessAsync(SystemJobKeys.CalendarSyncLogRetention, startedAt, deletedCount, null, summary, cancellationToken);
        }
    }

    private static bool ParseBool(string? value, bool fallback) => bool.TryParse(value, out var parsed) ? parsed : fallback;
    private static int ParseInt(string? value, int fallback) => int.TryParse(value, out var parsed) ? parsed : fallback;

    public static int NormalizeRetentionDays(int value) => Math.Clamp(value, 30, 3650);
    public static int NormalizeIntervalHours(int value) => Math.Clamp(value, 1, 168);
    public static int NormalizeBatchSize(int value) => Math.Clamp(value, 100, 10000);

    private readonly record struct CalendarSyncLogRetentionSettings(bool Enabled, int RetentionDays, int IntervalHours, int BatchSize);

    private sealed class CalendarSyncLogRetentionCountSnapshot
    {
        public int GoogleCount { get; init; }
        public int YandexCount { get; init; }
    }
}

public sealed record CalendarSyncLogRetentionCounts(int GoogleCount, int YandexCount)
{
    public int TotalCount => GoogleCount + YandexCount;
}

public sealed record CalendarSyncLogRetentionResult(int GoogleDeletedCount, int YandexDeletedCount, bool Enabled)
{
    public int TotalDeletedCount => GoogleDeletedCount + YandexDeletedCount;
}
