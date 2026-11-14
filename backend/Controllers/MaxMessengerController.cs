using System.Globalization;
using System.Security.Claims;
using System.Text.Json;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Notifications;

namespace PayPlanner.Api.Controllers;

[ApiController]
[Route("api/max")]
[Authorize]
public sealed class MaxMessengerController(
    IMaxWebhookService service,
    IMaxOutboxService outbox,
    IMaxCorrespondenceService correspondence,
    PaymentContext db,
    IDataProtectionProvider dataProtectionProvider) : ControllerBase
{
    [HttpGet("link")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<ActionResult<MaxEmployeeLinkStatus>> GetLink(CancellationToken ct)
    {
        if (!int.TryParse(User.FindFirstValue(ClaimTypes.NameIdentifier), out var userId) || userId <= 0) return Unauthorized();
        try { return Ok(await service.GetEmployeeLinkStatusAsync(userId, ct)); }
        catch (MaxLinkUnavailableException error) { return BadRequest(error.Message); }
    }

    [HttpPost("link")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<ActionResult<MaxLinkTokenResult>> CreateLink(CancellationToken ct)
    {
        if (!int.TryParse(User.FindFirstValue(ClaimTypes.NameIdentifier), out var userId) || userId <= 0) return Unauthorized();
        try { return Ok(await service.CreateEmployeeLinkAsync(userId, ct)); }
        catch (MaxLinkUnavailableException error) { return BadRequest(error.Message); }
    }

    [HttpDelete("link")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<IActionResult> OptOut(CancellationToken ct)
    {
        if (!int.TryParse(User.FindFirstValue(ClaimTypes.NameIdentifier), out var userId) || userId <= 0) return Unauthorized();
        await service.OptOutEmployeeAsync(userId, ct);
        return NoContent();
    }

    [HttpPost("messages")]
    [Authorize(Roles = "admin")]
    public async Task<IActionResult> QueueMessage([FromBody] QueueMaxMessageRequest request, CancellationToken ct)
    {
        var message = await outbox.QueueAsync(new MaxQueueRequest(
            request.RecipientUserId,
            request.Scenario,
            request.EventKey,
            request.Text,
            request.ActionText,
            request.ActionUrl,
            request.NotificationType), ct);
        return Accepted(new { message.PublicId, message.Status, message.CreatedAt });
    }

    [HttpGet("messages")]
    [Authorize(Roles = "admin")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<IActionResult> GetMessages([FromQuery] int take = 50, CancellationToken ct = default,
        [FromQuery] int? recipientUserId = null, [FromQuery] int? taskId = null, [FromQuery] string? status = null,
        [FromQuery] DateTimeOffset? sentFrom = null, [FromQuery] DateTimeOffset? sentBefore = null,
        [FromQuery] DateTimeOffset? createdFrom = null, [FromQuery] DateTimeOffset? createdBefore = null,
        [FromQuery] DateTimeOffset? cancelledFrom = null, [FromQuery] DateTimeOffset? cancelledBefore = null,
        [FromQuery] int skip = 0, [FromQuery] string? reminderEventKey = null,
        [FromQuery] string? cancellationCode = null, [FromQuery] string? providerMessageId = null)
    {
        if (recipientUserId is <= 0 || taskId is <= 0)
            return BadRequest(new { message = "Укажите положительный номер сотрудника или задачи." });
        if (skip < 0)
            return BadRequest(new { message = "Номер первой записи журнала MAX не может быть отрицательным." });
        if (providerMessageId is not null)
        {
            providerMessageId = providerMessageId.Trim();
            if (providerMessageId.Length is 0 or > 256)
                return BadRequest(new { message = "Укажите ID сообщения MAX длиной до 256 символов." });
        }
        if (reminderEventKey is not null && (recipientUserId is null || taskId is null
            || reminderEventKey.Length > 64 || ScheduledReminderTaskId(reminderEventKey, taskId) is null))
            return BadRequest(new { message = "Укажите сотрудника, задачу и точный ключ напоминания MAX." });

        if (sentFrom.HasValue && sentBefore.HasValue && sentFrom.Value >= sentBefore.Value)
            return BadRequest(new { message = "Проверьте период отправки MAX." });
        if (createdFrom.HasValue && createdBefore.HasValue && createdFrom.Value >= createdBefore.Value)
            return BadRequest(new { message = "Проверьте период создания записи MAX." });
        if (cancelledFrom.HasValue && cancelledBefore.HasValue && cancelledFrom.Value >= cancelledBefore.Value)
            return BadRequest(new { message = "Проверьте период отмены доставки MAX." });
        if (cancellationCode is not null && (string.IsNullOrWhiteSpace(cancellationCode) || cancellationCode.Length > 128
            || (status is not null && status != MaxOutboxStatuses.Cancelled) || sentFrom.HasValue || sentBefore.HasValue))
            return BadRequest(new { message = "Причина отмены применяется только к отменённым доставкам без фильтра по отправке." });

        var query = db.MaxOutboxMessages.AsNoTracking();
        if (providerMessageId is not null)
            query = query.Where(item => item.Status == MaxOutboxStatuses.Sent && item.SentAt != null
                && item.ProviderMessageId == providerMessageId);
        var filterCancellation = cancelledFrom.HasValue || cancelledBefore.HasValue;
        if (cancellationCode is not null)
            query = query.Where(item => item.Status == MaxOutboxStatuses.Cancelled && item.LastErrorCode == cancellationCode);
        if (filterCancellation)
        {
            if (status is not null && status != MaxOutboxStatuses.Cancelled)
                return BadRequest(new { message = "По дате отмены можно искать только отменённые доставки MAX." });

            query = query.Where(item => item.Status == MaxOutboxStatuses.Cancelled);
            if (cancelledFrom is { } cancelledStart)
                query = query.Where(item => item.UpdatedAt >= cancelledStart.UtcDateTime);
            if (cancelledBefore is { } cancelledEnd)
                query = query.Where(item => item.UpdatedAt < cancelledEnd.UtcDateTime);
        }
        if (sentFrom is { } first)
            query = query.Where(item => item.SentAt >= first.UtcDateTime);
        if (sentBefore is { } last)
            query = query.Where(item => item.SentAt < last.UtcDateTime);
        if (createdFrom is { } createdStart)
            query = query.Where(item => item.CreatedAt >= createdStart.UtcDateTime);
        if (createdBefore is { } createdEnd)
            query = query.Where(item => item.CreatedAt < createdEnd.UtcDateTime);
        if (status is not null)
        {
            if (status is not (MaxOutboxStatuses.Queued or MaxOutboxStatuses.Processing or MaxOutboxStatuses.Sent
                or MaxOutboxStatuses.Failed or MaxOutboxStatuses.Cancelled))
                return BadRequest(new { message = "Неизвестный статус доставки MAX." });

            query = query.Where(item => item.Status == status);
        }
        if (recipientUserId.HasValue)
            query = query.Where(item => item.RecipientUserId == recipientUserId.Value);
        if (taskId.HasValue)
        {
            var taskPrefix = FormattableString.Invariant($"task:{taskId.Value}:");
            query = query.Where(item => item.Scenario == MaxMessengerScenarios.Notifications
                && (item.TaskId == taskId || (item.TaskId == null && item.EventKey.StartsWith(taskPrefix))));
        }
        if (reminderEventKey is not null)
            query = query.Where(item => item.EventKey == reminderEventKey);
        var filterSent = sentFrom.HasValue || sentBefore.HasValue;
        var ordered = filterCancellation ? query.OrderByDescending(item => item.UpdatedAt)
            : filterSent ? query.OrderByDescending(item => item.SentAt)
            : query.OrderByDescending(item => item.CreatedAt);
        var items = await ordered
            .ThenByDescending(item => item.Id)
            .Skip(skip)
            .Take(Math.Clamp(take, 1, 100))
            .Select(item => new
            {
                item.PublicId,
                item.EventKey,
                item.TaskId,
                item.Scenario,
                item.RecipientUserId,
                item.BodyPreview,
                item.Status,
                item.AttemptCount,
                item.MaxAttempts,
                item.NextAttemptAt,
                item.LastErrorCode,
                item.ProtectedText,
                item.CreatedAt,
                item.UpdatedAt,
                item.SentAt,
                ProviderMessageId = item.Status == MaxOutboxStatuses.Sent && item.SentAt != null
                    ? item.ProviderMessageId : null,
            })
            .ToListAsync(ct);
        var reminders = items
            .Where(item => item.Scenario == MaxMessengerScenarios.Notifications && item.RecipientUserId.HasValue)
            .Select(item => (item.EventKey, item.RecipientUserId, TaskId: ScheduledReminderTaskId(item.EventKey, item.TaskId)))
            .Where(item => item.TaskId.HasValue)
            .Distinct()
            .ToDictionary(item => (item.EventKey, item.RecipientUserId), item => item.TaskId!.Value);
        var reminderCounts = new Dictionary<(string EventKey, int? RecipientUserId), (int Total, int Sent)>();
        if (reminders.Count > 0)
        {
            var eventKeys = reminders.Keys.Select(item => item.EventKey).Distinct().ToArray();
            var recipients = reminders.Keys.Select(item => item.RecipientUserId!.Value).Distinct().ToArray();
            var groups = await query
                .Where(item => item.Scenario == MaxMessengerScenarios.Notifications
                    && item.RecipientUserId.HasValue && recipients.Contains(item.RecipientUserId.Value)
                    && eventKeys.Contains(item.EventKey))
                .GroupBy(item => new { item.EventKey, item.RecipientUserId, item.TaskId })
                .Select(group => new
                {
                    group.Key.EventKey,
                    group.Key.RecipientUserId,
                    group.Key.TaskId,
                    Total = group.Count(),
                    Sent = group.Count(item => item.Status == MaxOutboxStatuses.Sent && item.SentAt != null),
                })
                .ToListAsync(ct);
            foreach (var group in groups)
            {
                var key = (group.EventKey, group.RecipientUserId);
                if (!reminders.TryGetValue(key, out var expectedTaskId)
                    || (group.TaskId.HasValue && group.TaskId != expectedTaskId)) continue;
                var previous = reminderCounts.GetValueOrDefault(key);
                reminderCounts[key] = (previous.Total + group.Total, previous.Sent + group.Sent);
            }
        }
        var protector = dataProtectionProvider.CreateProtector(MaxOutboxService.ProtectorPurpose);
        return Ok(items.Select(item => new
        {
            item.PublicId,
            item.EventKey,
            item.TaskId,
            item.Scenario,
            TaskEventLabel = MaxOutboxService.ReadTaskNotificationDefinition(item.Scenario, item.ProtectedText, protector)?.Label,
            item.RecipientUserId,
            ReminderCounts = item.Scenario == MaxMessengerScenarios.Notifications
                && ScheduledReminderTaskId(item.EventKey, item.TaskId).HasValue
                && reminderCounts.TryGetValue((item.EventKey, item.RecipientUserId), out var counts)
                ? new { counts.Total, counts.Sent } : null,
            item.BodyPreview,
            item.Status,
            item.AttemptCount,
            item.MaxAttempts,
            item.NextAttemptAt,
            item.LastErrorCode,
            DeliveryUnconfirmed = item.Status == MaxOutboxStatuses.Failed && MaxOutboxService.HasUnconfirmedDelivery(
                item.Scenario, item.EventKey, item.ProtectedText, item.LastErrorCode, protector),
            CreatedAt = DateTime.SpecifyKind(item.CreatedAt, DateTimeKind.Utc),
            CancelledAt = item.Status == MaxOutboxStatuses.Cancelled
                ? DateTime.SpecifyKind(item.UpdatedAt, DateTimeKind.Utc) : (DateTime?)null,
            SentAt = item.SentAt.HasValue ? DateTime.SpecifyKind(item.SentAt.Value, DateTimeKind.Utc) : (DateTime?)null,
            ProviderMessageId = string.IsNullOrWhiteSpace(item.ProviderMessageId) ? null : item.ProviderMessageId,
        }).ToList());
    }

    private static int? ScheduledReminderTaskId(string eventKey, int? taskId)
    {
        if (!eventKey.StartsWith("task:", StringComparison.Ordinal)) return null;
        var suffix = eventKey.AsSpan("task:".Length);
        var end = suffix.IndexOf(':');
        return end > 0 && int.TryParse(suffix[..end], NumberStyles.None, CultureInfo.InvariantCulture, out var id)
            && id > 0 && (taskId is null || taskId == id) && MaxOutboxService.IsScheduledReminderKey(eventKey, id)
            ? id : null;
    }

    [HttpPost("messages/{publicId:guid}/retry")]
    [Authorize(Roles = "admin")]
    public async Task<IActionResult> RetryMessage(Guid publicId, CancellationToken ct)
    {
        if (!int.TryParse(User.FindFirstValue(ClaimTypes.NameIdentifier), out var userId)) return Unauthorized();
        var actorName = User.FindFirstValue(ClaimTypes.Name) ?? User.Identity?.Name ?? "Администратор";
        try
        {
            return await outbox.RetryAsync(publicId, userId, actorName, ct) ? Accepted() : NotFound();
        }
        catch (InvalidOperationException ex)
        {
            return Conflict(new { message = ex.Message });
        }
    }

    [HttpGet("correspondence")]
    [Authorize(Roles = "admin")]
    public async Task<IActionResult> GetCorrespondence(
        [FromQuery] string? status = null,
        [FromQuery] int take = 50,
        CancellationToken ct = default)
        => Ok(await correspondence.GetAsync(status, take, ct));

    [HttpPost("correspondence/{publicId:guid}/route")]
    [Authorize(Roles = "admin")]
    public async Task<IActionResult> RouteCorrespondence(
        Guid publicId,
        [FromBody] RouteMaxCorrespondenceRequest request,
        CancellationToken ct)
    {
        if (!int.TryParse(User.FindFirstValue(ClaimTypes.NameIdentifier), out var userId)) return Unauthorized();
        try
        {
            return await correspondence.RouteAsync(publicId, request.ClientCaseId, userId, ct)
                ? NoContent()
                : NotFound();
        }
        catch (InvalidOperationException ex)
        {
            return Conflict(new { message = ex.Message });
        }
    }
}

public sealed class RouteMaxCorrespondenceRequest
{
    public int ClientCaseId { get; set; }
}

public sealed class QueueMaxMessageRequest
{
    public int RecipientUserId { get; set; }
    public string Scenario { get; set; } = MaxMessengerScenarios.Notifications;
    public string EventKey { get; set; } = string.Empty;
    public string Text { get; set; } = string.Empty;
    public string? ActionText { get; set; }
    public string? ActionUrl { get; set; }
    public string? NotificationType { get; set; } = UserNotificationTypes.SystemAdminWarning;
}

[ApiController]
[Route("api/integrations/max/webhook")]
[AllowAnonymous]
public sealed class MaxWebhookController(IMaxWebhookService service) : ControllerBase
{
    [HttpPost]
    [EnableRateLimiting(AnonymousIntegrationRateLimitPolicies.Webhook)]
    [RequestSizeLimit(64 * 1024)]
    public async Task<IActionResult> Receive(
        [FromBody] JsonElement update,
        [FromHeader(Name = "X-Max-Bot-Api-Secret")] string? secret,
        CancellationToken ct)
    {
        var result = await service.ProcessAsync(update.GetRawText(), secret, ct);
        if (result.Accepted) return Ok(new { result.Duplicate, result.Status });
        return result.ErrorCode switch
        {
            "invalid-secret" => Unauthorized(),
            "channel-disabled" => StatusCode(StatusCodes.Status503ServiceUnavailable),
            _ => BadRequest(new { result.Status, result.ErrorCode })
        };
    }
}
