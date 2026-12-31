using System.Globalization;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using static PayPlanner.Api.Models.ExternalCalendarTaskSyncRequestStatuses;
using static PayPlanner.Api.Services.ExternalCalendarSyncCoordinator;

namespace PayPlanner.Api.Controllers;

public sealed partial class CalendarSyncController
{
    private const int QueuePageSize = 20;

    [HttpGet("queue")]
    [Authorize(Roles = "admin")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<ActionResult<CalendarSyncQueuePageDto>> GetQueue(
        [FromQuery] long? beforeId = null, CancellationToken ct = default)
    {
        if (!await _db.IsApprovedUserAdminAsync(User, ct)) return Forbid();
        if (beforeId is <= 0) return BadRequest();

        var rows = _db.ExternalCalendarTaskSyncRequests.AsNoTracking();
        var pending = await rows.CountAsync(row =>
            row.Status == Queued || row.Status == Claimed || row.Status == Dispatching, ct);
        var now = DateTime.UtcNow;
        var retryable = RetryableRequests(await GetSettingsAsync(ct), now);
        var stopped = rows.Where(row => row.Status == Failed || row.Status == UnknownOutcome);
        if (beforeId.HasValue) stopped = stopped.Where(row => row.Id < beforeId.Value);

        var page = await stopped.OrderByDescending(row => row.Id).Take(QueuePageSize + 1)
            .Select(row => new
            {
                row.Id,
                row.TaskJournalItemId,
                row.Status,
                row.AttemptCount,
                row.UpdatedAt,
                Provider = row.SourceProvider == YandexProvider ? GoogleProvider :
                    row.SourceProvider == GoogleProvider ? YandexProvider : null,
                CanRetry = retryable.Any(candidate => candidate.Id == row.Id),
                Waiting = row.NextAttemptAt > now || row.UpdatedAt > now.AddMinutes(-1),
                Temporary = row.LastError == GoogleProvider + ": Temporary" ||
                    row.LastError == YandexProvider + ": Temporary"
            })
            .ToListAsync(ct);

        var items = page.Take(QueuePageSize).Select(row => new CalendarSyncQueueEntryDto(
            row.Id.ToString(CultureInfo.InvariantCulture), row.TaskJournalItemId, row.Provider,
            row.Status, row.AttemptCount, row.UpdatedAt, row.CanRetry,
            row.Status == UnknownOutcome
                ? "Календарь мог принять изменение. Сначала сверьте событие с задачей."
                : row.CanRetry
                    ? row.Temporary
                        ? "Попытки исчерпаны. Проверьте доступность календаря перед повтором."
                        : "Календарь отклонил операцию. Проверьте подключение и права перед повтором."
                    : row.Waiting
                        ? "Повтор пока недоступен. Обновите очередь через несколько минут."
                        : "Повтор недоступен. Проверьте задачу, подключение и более поздние отправки."
        )).ToArray();
        return Ok(new CalendarSyncQueuePageDto(items, page.Count > QueuePageSize ? items[^1].Id : null, pending));
    }

    [HttpPost("queue/{id:long}/retry")]
    [Authorize(Roles = "admin")]
    public async Task<IActionResult> RetryRequest(
        long id, [FromServices] ExternalCalendarTaskSyncWakeSignal signal, CancellationToken ct = default)
    {
        if (!await _db.IsApprovedUserAdminAsync(User, ct)) return Forbid();
        if (id <= 0) return BadRequest();

        var now = DateTime.UtcNow;
        var userId = User.GetUserId()!.Value;
        // Compare and update the original failed row once. The processor owns the
        // bounded retry cycle and creates a different ID on any subsequent failure.
        var changed = await RetryableRequests(await GetSettingsAsync(ct), now)
            .Where(row => row.Id == id && _db.Users.Any(user => user.Id == userId && user.IsActive &&
                user.IsApproved && user.Role != null && user.Role.Name == "admin"))
            .ExecuteUpdateAsync(set => set
                .SetProperty(row => row.Status, Queued)
                .SetProperty(row => row.AttemptCount, 0)
                .SetProperty(row => row.LastError, (string?)null)
                .SetProperty(row => row.NextAttemptAt, now)
                .SetProperty(row => row.UpdatedAt, now), ct);
        if (changed != 1) return Conflict();
        signal.Pulse();
        return NoContent();
    }

    private IQueryable<ExternalCalendarTaskSyncRequest> RetryableRequests(CalendarSyncSettingsDto settings, DateTime now)
    {
        var rows = _db.ExternalCalendarTaskSyncRequests;
        var earliest = now.AddMinutes(-1);
        // SourceProvider is the provider the coordinator SKIPS. Fail closed on
        // legacy rows, a mismatched failure, or any unconfirmed write for the task.
        return rows.Where(row => row.Status == Failed && row.AttemptCount > 0 &&
            row.NextAttemptAt <= now && row.UpdatedAt <= earliest &&
            ((settings.GoogleCalendarSyncEnabled == true && row.SourceProvider == YandexProvider &&
              (row.LastError == GoogleProvider + ": Permanent" || row.LastError == GoogleProvider + ": Temporary") &&
              _db.GoogleCalendarConnections.Any(item => item.IsEnabled && item.SyncEnabled && item.RefreshTokenProtected != null)) ||
             (settings.YandexCalendarSyncEnabled == true && row.SourceProvider == GoogleProvider &&
              (row.LastError == YandexProvider + ": Permanent" || row.LastError == YandexProvider + ": Temporary") &&
              _db.YandexCalendarConnections.Any(item => item.IsEnabled && item.SyncEnabled && item.AccessTokenProtected != null))) &&
            _db.TaskJournalItems.Any(task => task.Id == row.TaskJournalItemId) &&
            !rows.Any(other => other.TaskJournalItemId == row.TaskJournalItemId &&
                (other.Status == UnknownOutcome || other.Status == Queued || other.Status == Claimed ||
                 other.Status == Dispatching || (other.SourceProvider == row.SourceProvider && other.Id > row.Id))));
    }
}
