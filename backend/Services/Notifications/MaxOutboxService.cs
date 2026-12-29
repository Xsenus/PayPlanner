using System.Data;
using System.Security.Cryptography;
using System.Security.Claims;
using System.Text;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Clients;
using PayPlanner.Api.Services.Invoices;

using PayPlanner.Api.Services.Tasks;

namespace PayPlanner.Api.Services.Notifications;

public sealed record MaxQueueRequest(
    int? RecipientUserId,
    string Scenario,
    string EventKey,
    string Text,
    string? ActionText = null,
    string? ActionUrl = null,
    string? NotificationType = null,
    int? RecipientPortalAccountId = null,
    int? ObserverTaskId = null);

public interface IMaxOutboxService
{
    Task<MaxOutboxMessage> QueueAsync(MaxQueueRequest request, CancellationToken ct);
    Task<bool> RetryAsync(Guid publicId, int? actorUserId, string actorName, CancellationToken ct);
}

public static class MaxMessageTemplateCatalog
{
    private const string PayloadPrefix = "pp-max-notification:v1:";
    private static readonly IReadOnlyDictionary<string, string[]> LegacyTypesByText = UserNotificationTypes.All
        .Where(definition => !NotificationPriorities.IsSilent(definition.Priority))
        .GroupBy(definition => RenderNotification(definition.Key), StringComparer.Ordinal)
        .ToDictionary(group => group.Key, group => group.Select(definition => definition.Key).ToArray(), StringComparer.Ordinal);

    internal static string CreateNotificationPayload(string notificationType, string? sourceKey = null)
        => PayloadPrefix + notificationType + (sourceKey is { Length: > 64 }
            && (CaseCourtNotificationDeliveryGuard.IsManaged(sourceKey) || CaseCourtLegacyKey.IsCandidate(sourceKey)
                || notificationType is UserNotificationTypes.TaskCompleted or UserNotificationTypes.TaskChanged
                || notificationType == UserNotificationTypes.TaskDeadlineChangeRequested
                || notificationType == UserNotificationTypes.TaskReminder && IsSettlementReminderEvent(sourceKey)) ? "\n" + sourceKey : "");

    private static bool IsSettlementReminderEvent(string sourceKey)
        => TerminationRefundControl.ReadReminderKey(sourceKey) is not null
            || TerminationFinalActTasks.ReadSendControlReminder(sourceKey) is not null;

    internal static bool RequiresCourtSource(string type) => type is UserNotificationTypes.CaseCourtEvent or UserNotificationTypes.CourtHearing
        or UserNotificationTypes.CourtStatusChanged or UserNotificationTypes.CourtDecisionRecorded
        or UserNotificationTypes.CourtDecisionPublished or UserNotificationTypes.CaseProceduralDeadline;

    internal static string? SourceKey(string payload, string storedKey)
    {
        var separator = payload.IndexOf('\n');
        if (separator < 0) return storedKey.StartsWith("sha256:", StringComparison.Ordinal) ? null : storedKey;
        var key = payload[(separator + 1)..];
        return key.Length <= 512 && !string.IsNullOrWhiteSpace(key) && !key.Contains('\n')
            && MaxOutboxService.NormalizeEventKey(key) == storedKey ? key : null;
    }

    internal static string? ResolveNotificationType(string payload, string? sourceType)
    {
        var sourceDefinition = UserNotificationTypes.Find(sourceType);
        if (sourceType is not null && (sourceDefinition is null || NotificationPriorities.IsSilent(sourceDefinition.Priority)))
            return null;

        UserNotificationTypeDefinition? definition;
        if (payload.StartsWith("pp-max-notification:", StringComparison.Ordinal))
        {
            if (!payload.StartsWith(PayloadPrefix, StringComparison.Ordinal)) return null;
            var separator = payload.IndexOf('\n');
            definition = UserNotificationTypes.Find(separator < 0 ? payload[PayloadPrefix.Length..] : payload[PayloadPrefix.Length..separator]);
        }
        else
        {
            // Старые записи содержат только нейтральный шаблон. Не читаем всю
            // историю CRM ради поиска хеша: используем лишь однозначный шаблон
            // либо найденное по короткому ключу исходное уведомление.
            LegacyTypesByText.TryGetValue(payload, out var legacyTypes);
            if (legacyTypes is { Length: > 1 }) return null;
            definition = legacyTypes is { Length: 1 }
                ? UserNotificationTypes.Find(legacyTypes[0])
                : sourceDefinition;
        }

        return definition is null || NotificationPriorities.IsSilent(definition.Priority)
               || (sourceDefinition is not null && sourceDefinition.Key != definition.Key)
            ? null
            : definition.Key;
    }

    public static string RenderNotification(string notificationType)
    {
        var definition = UserNotificationTypes.Find(notificationType);
        if (definition is null || NotificationPriorities.IsSilent(definition.Priority))
            throw new InvalidOperationException("Для события не настроен безопасный шаблон MAX.");

        return definition.Key == UserNotificationTypes.SystemAdminWarning
            ? "В CRM есть критическое системное предупреждение. Откройте CRM, чтобы безопасно посмотреть подробности."
            : $"В CRM новое уведомление: {definition.Label}. Откройте CRM, чтобы безопасно посмотреть подробности.";
    }
}

internal static class MaxNotificationRecipientPolicy
{
    public static Task<bool> HasCoalescedCompletionAsync(PaymentContext db, int userId, string eventKey, CancellationToken ct)
        => db.UserNotifications.AsNoTracking().AnyAsync(notification => notification.RecipientUserId == userId
            && notification.EventKey == eventKey && notification.Type == UserNotificationTypes.TaskCompleted
            && notification.TaskJournalItemId.HasValue
            && db.TaskStatusNotificationOutboxes.Any(entry => entry.EventKey == notification.EventKey
                && entry.TaskJournalItemId == notification.TaskJournalItemId
                && entry.EventType == TaskCompletionNotificationPolicy.CoalescedEventType
                && entry.ActorUserId != notification.RecipientUserId), ct);

    public static async Task<bool> IsMaxEnabledAsync(PaymentContext db, UserNotificationPreferenceSnapshot preferences,
        int userId, string notificationType, bool coalesced, CancellationToken ct)
    {
        var preferenceType = TaskCompletionNotificationPolicy.ResolveChannelPreferenceType(preferences, notificationType, NotificationChannels.Max, coalesced);
        if (preferenceType is null) return false;
        if (!coalesced) return true;
        var rawQuietHours = await db.UserSettings.AsNoTracking()
            .Where(setting => setting.UserId == userId && setting.Key == UserNotificationDoNotDisturbSettings.SettingKey)
            .Select(setting => setting.Value).FirstOrDefaultAsync(ct);
        var quietHours = UserNotificationDoNotDisturbSettings.Parse(rawQuietHours);
        var timeZone = quietHours.Enabled
            ? await CalendarTimeZoneHelper.ResolveUserTimeZoneAsync(db, userId, ct)
            : TimeZoneInfo.Utc;
        var now = DateTime.UtcNow;
        var primary = TaskCompletionNotificationPolicy.ResolveEnabledChannels(
            preferences, notificationType, quietHours, timeZone, now, requireInAppForDelivery: true);
        var fallback = TaskCompletionNotificationPolicy.ResolveEnabledChannels(
            preferences, UserNotificationTypes.TaskChanged, quietHours, timeZone, now, requireInAppForDelivery: true);
        return primary.Contains(NotificationChannels.Max) || fallback.Contains(NotificationChannels.Max);
    }

    public static async Task<IReadOnlyDictionary<int, UserNotificationPreferenceSnapshot>> LoadAsync(
        PaymentContext db, IReadOnlyCollection<int> userIds, CancellationToken ct)
    {
        if (userIds.Count == 0)
            return new Dictionary<int, UserNotificationPreferenceSnapshot>();

        var users = await db.Users.AsNoTracking()
            .Where(user => userIds.Contains(user.Id) && user.IsActive && user.IsApproved)
            .Select(user => new
            {
                user.Id,
                user.RoleId,
                RoleName = user.Role != null ? user.Role.Name : string.Empty,
                Preference = db.UserSettings
                    .Where(setting => setting.UserId == user.Id && setting.Key == UserNotificationPreferenceSettings.SettingKey)
                    .Select(setting => setting.Value)
                    .FirstOrDefault(),
            })
            .ToListAsync(ct);
        var roleSetting = users.Any(user => user.Preference is null)
            ? await db.SystemSettings.AsNoTracking()
                .Where(setting => setting.Key == RoleNotificationPreferenceSettings.SettingKey)
                .Select(setting => setting.Value)
                .FirstOrDefaultAsync(ct)
            : null;

        return users.ToDictionary(
            user => user.Id,
            user => user.Preference is not null
                ? UserNotificationPreferenceSettings.Parse(user.Preference)
                : RoleNotificationPreferenceSettings.ParseForRole(roleSetting, user.RoleId)
                    ?? RoleNotificationPreferenceDefaults.Resolve(user.RoleName).Preferences);
    }
}

internal static class DeadlineReviewerMaxDelivery
{
    internal static string EventKey(int taskId, int requestId, int reviewerId, DateTime? updatedAt)
        => FormattableString.Invariant($"task:{taskId}:deadline-change-request:{requestId}:reviewer:{reviewerId}:{updatedAt?.Ticks ?? 0}");

    // Only an absent suffix can represent a pre-upgrade message. An invalid suffix
    // must not fall back to a plausible digest or a neutral legacy notification.
    internal static bool HasInvalidSource(string? type, string payload, string? sourceKey)
        => type == UserNotificationTypes.TaskDeadlineChangeRequested && payload.Contains('\n')
            && (sourceKey is null || sourceKey != sourceKey.Trim());

    internal static bool MayBeAssignment(string key)
        => key.StartsWith("sha256:", StringComparison.Ordinal)
            || key.StartsWith("task:", StringComparison.Ordinal) && key.Contains(":deadline-change-request:", StringComparison.Ordinal)
                && key.Contains(":reviewer:", StringComparison.Ordinal);

    internal static async Task<bool> IsCurrentAsync(PaymentContext db, string? type, string key,
        int? recipientId, Uri? taskLink, CancellationToken ct)
    {
        // The initial ":requested" notice also goes to observers and is not a reassignment.
        if (type != UserNotificationTypes.TaskDeadlineChangeRequested || !MayBeAssignment(key)) return true;
        // Legacy neutral messages have no task link. Reassignment producers always attach one.
        if (taskLink is null && key.StartsWith("sha256:", StringComparison.Ordinal)) return true;
        if (recipientId is not int reviewerId || taskLink is null || taskLink.Scheme != Uri.UriSchemeHttps
            || !MaxTaskNotificationPresentation.TryReadTaskPath(taskLink, out var taskId)) return false;

        // Long keys in existing rows have only a digest. Rebuild it from this task's pending
        // request, including the assignment timestamp so returning to the same reviewer is distinct.
        var current = await db.TaskJournalDeadlineChangeRequests.AsNoTracking()
            .Where(item => item.TaskJournalItemId == taskId && item.Status == "pending" && item.ReviewerUserId == reviewerId)
            .Select(item => new { item.Id, item.UpdatedAt }).SingleOrDefaultAsync(ct);
        if (current is null) return false;
        var expected = EventKey(taskId, current.Id, reviewerId, current.UpdatedAt);
        return key == expected || key == MaxOutboxService.NormalizeEventKey(expected);
    }
}

public sealed class MaxOutboxService(
    PaymentContext db,
    IMaxNotificationService settingsService,
    IDataProtectionProvider dataProtectionProvider,
    TimeProvider timeProvider) : IMaxOutboxService
{
    internal const string ProtectorPurpose = "PayPlanner.Notifications.Max.Outbox.v1";
    internal const string TaskEndWaitingForQuota = "task-end-waiting-for-quota";
    private readonly IDataProtector _protector = dataProtectionProvider.CreateProtector(ProtectorPurpose);
    private readonly ContractExpirationNotificationPolicy _contractExpiration = new(db, timeProvider);

    internal static async Task<bool> IsTaskClosedAsync(PaymentContext context, int taskId, CancellationToken ct)
    {
        var status = await context.TaskJournalItems.AsNoTracking().Where(item => item.Id == taskId)
            .Select(item => item.Status).SingleOrDefaultAsync(ct);
        return status is not null && MaxTaskNotificationPresentation.IsClosed(status);
    }

    public async Task<MaxOutboxMessage> QueueAsync(MaxQueueRequest request, CancellationToken ct)
    {
        if (request.RecipientUserId.HasValue == request.RecipientPortalAccountId.HasValue)
            throw new InvalidOperationException("Укажите ровно одного получателя MAX: сотрудника или аккаунт клиентского портала.");
        var runtime = await settingsService.GetRuntimeSettingsAsync(ct);
        if (!runtime.Ready) throw new InvalidOperationException("Канал MAX выключен или настроен не полностью.");
        var scenario = request.Scenario?.Trim().ToLowerInvariant() ?? string.Empty;
        if (!IsScenarioEnabled(runtime, scenario)) throw new InvalidOperationException("Сценарий MAX выключен администратором.");
        string? notificationType = null;
        if (scenario == MaxMessengerScenarios.Notifications)
        {
            if (!request.RecipientUserId.HasValue)
                throw new InvalidOperationException("Системные уведомления MAX доступны только сотрудникам.");
            notificationType = UserNotificationTypes.Find(request.NotificationType)?.Key;
            if (notificationType is null
                || NotificationPriorities.IsSilent(UserNotificationTypes.Find(notificationType)?.Priority))
                throw new InvalidOperationException("Событие пока не разрешено для MAX.");
            if (!await IsNotificationAllowedForRecipientAsync(request.RecipientUserId.Value, notificationType!, request.EventKey, ct))
                throw new InvalidOperationException("Получатель отключил это уведомление MAX.");
            if (!await _contractExpiration.CanSendAsync(request.EventKey, request.RecipientUserId, ct))
                throw new InvalidOperationException("Уведомление об окончании договора устарело или больше не разрешено получателю.");
        }
        var text = notificationType is null
            ? request.Text?.Trim() ?? string.Empty
            : MaxMessageTemplateCatalog.RenderNotification(notificationType);
        if (text.Length is 0 or > MaxApiClient.MaxTextLength) throw new InvalidOperationException("Текст MAX должен содержать от 1 до 4000 символов.");
        Uri? actionUri = null;
        if (!string.IsNullOrWhiteSpace(request.ActionUrl))
        {
            if (!Uri.TryCreate(request.ActionUrl.Trim(), UriKind.Absolute, out actionUri)
                || actionUri.Scheme != Uri.UriSchemeHttps)
                throw new InvalidOperationException("Ссылка MAX должна использовать HTTPS.");
        }
        if (scenario is MaxMessengerScenarios.Notifications or MaxMessengerScenarios.Documents or MaxMessengerScenarios.Confirmations && actionUri is null)
            throw new InvalidOperationException("Для уведомления, документа или подтверждения обязательна защищённая HTTPS-ссылка.");

        var link = await db.MaxRecipientLinks.AsNoTracking()
            .Where(item => item.UserId == request.RecipientUserId
                           && item.ClientPortalAccountId == request.RecipientPortalAccountId
                           && item.Status == MaxRecipientLinkStatuses.Verified
                           && item.MaxUserId != null)
            .OrderByDescending(item => item.VerifiedAt)
            .FirstOrDefaultAsync(ct)
            ?? throw new InvalidOperationException("Получатель не привязал MAX или отозвал согласие.");

        var normalizedEventKey = NormalizeEventKey(request.EventKey);
        var idempotencyKey = Sha256($"{normalizedEventKey}|{scenario}|{link.Id}|{Sha256(text)}|{actionUri?.AbsoluteUri}");
        var existing = await db.MaxOutboxMessages.FirstOrDefaultAsync(item => item.IdempotencyKey == idempotencyKey, ct);
        if (existing is not null) return existing;

        var now = timeProvider.GetUtcNow().UtcDateTime;
        var timeZone = TimeZoneInfo.FindSystemTimeZoneById(runtime.QuietHoursTimeZone);
        var localNow = TimeZoneInfo.ConvertTimeFromUtc(now, timeZone);
        var nextAttemptAt = now;
        if (runtime.QuietHoursEnabled && IsWithinQuietHours(TimeOnly.FromDateTime(localNow), runtime.QuietHoursStart, runtime.QuietHoursEnd))
        {
            if (scenario != MaxMessengerScenarios.Notifications)
                throw new InvalidOperationException("Сообщение MAX не создано: действуют тихие часы.");
            nextAttemptAt = NextQuietHoursEndUtc(localNow, runtime.QuietHoursStart, runtime.QuietHoursEnd, timeZone);
        }
        var scheduledLocal = TimeZoneInfo.ConvertTimeFromUtc(nextAttemptAt, timeZone);
        var localDayStart = DateTime.SpecifyKind(scheduledLocal.Date, DateTimeKind.Unspecified);
        var dayStartUtc = TimeZoneInfo.ConvertTimeToUtc(localDayStart, timeZone);
        var dayEndUtc = TimeZoneInfo.ConvertTimeToUtc(localDayStart.AddDays(1), timeZone);
        var sentToday = await db.MaxOutboxMessages.AsNoTracking()
            .CountAsync(item => item.RecipientLinkId == link.Id
                && ((item.NextAttemptAt >= dayStartUtc && item.NextAttemptAt < dayEndUtc
                        && item.Status != MaxOutboxStatuses.Cancelled)
                    || (item.SentAt >= dayStartUtc && item.SentAt < dayEndUtc)
                    || item.Status == MaxOutboxStatuses.Processing), ct);
        var deferTaskEnd = false;
        if (sentToday >= runtime.DailyLimitPerRecipient)
        {
            if (scenario != MaxMessengerScenarios.Notifications)
                throw new InvalidOperationException("Достигнут дневной лимит MAX для получателя.");
            // Уведомление CRM уже сохранено и не будет создано повторно. Сохраняем
            // доставку MAX до следующих суток, а worker проверит свободный лимит.
            deferTaskEnd = notificationType is UserNotificationTypes.TaskCompleted or UserNotificationTypes.TaskCancelled;
            nextAttemptAt = NextQuotaDayUtc(scheduledLocal, runtime, timeZone);
        }

        var overdue = PaymentOverdueMaxDelivery.IsPaymentNotification(notificationType)
            ? PaymentOverdueMaxDelivery.ReadSource(request.EventKey, request.RecipientUserId) : null;
        var message = new MaxOutboxMessage
        {
            EventKey = normalizedEventKey,
            Scenario = scenario,
            RecipientLinkId = link.Id,
            RecipientUserId = request.RecipientUserId,
            ObserverTaskId = request.ObserverTaskId,
            OverduePaymentId = overdue?.PaymentId,
            OverdueTransitionToken = overdue?.TransitionToken,
            ProtectedText = _protector.Protect(notificationType is null
                ? text
                : MaxMessageTemplateCatalog.CreateNotificationPayload(notificationType, request.EventKey)),
            ProtectedActionUrl = actionUri is null ? null : _protector.Protect(actionUri.AbsoluteUri),
            ActionText = string.IsNullOrWhiteSpace(request.ActionText) ? null : request.ActionText.Trim()[..Math.Min(request.ActionText.Trim().Length, 128)],
            IdempotencyKey = idempotencyKey,
            Status = MaxOutboxStatuses.Queued,
            NextAttemptAt = nextAttemptAt,
            LastErrorCode = deferTaskEnd ? TaskEndWaitingForQuota : null,
            CreatedAt = now,
            UpdatedAt = now
        };
        if (!await DeadlineReviewerMaxDelivery.IsCurrentAsync(db, notificationType, request.EventKey.Trim(), request.RecipientUserId, actionUri, ct))
            throw new InvalidOperationException("Запрос переноса уже обработан или согласующий изменился.");
        // Do not reserve the recipient's daily quota for an already closed task.
        if (notificationType == UserNotificationTypes.TaskChanged && !runtime.ClosedTaskChangesEnabled
            && actionUri is not null && MaxTaskNotificationPresentation.TryReadTaskPath(actionUri, out var changedTaskId)
            && await IsTaskClosedAsync(db, changedTaskId, ct))
        {
            message.Status = MaxOutboxStatuses.Cancelled;
            message.LastErrorCode = "task-no-longer-active";
        }
        db.MaxOutboxMessages.Add(message);
        try
        {
            await db.SaveChangesAsync(ct);
            return message;
        }
        catch (DbUpdateException)
        {
            db.Entry(message).State = EntityState.Detached;
            var concurrent = await db.MaxOutboxMessages.FirstOrDefaultAsync(item => item.IdempotencyKey == idempotencyKey, ct);
            if (concurrent is not null) return concurrent;
            throw;
        }
    }

    public async Task<bool> RetryAsync(Guid publicId, int? actorUserId, string actorName, CancellationToken ct)
    {
        var message = await db.MaxOutboxMessages
            .Include(item => item.RecipientLink)
            .FirstOrDefaultAsync(item => item.PublicId == publicId, ct);
        if (message is null) return false;
        if (message.Status != MaxOutboxStatuses.Failed || message.AttemptCount >= message.MaxAttempts)
            throw new InvalidOperationException("Повтор доступен только для неокончательной ошибки MAX с оставшимися попытками.");
        if (message.RecipientLink.Status != MaxRecipientLinkStatuses.Verified || !message.RecipientLink.MaxUserId.HasValue)
            throw new InvalidOperationException("Получатель MAX больше не привязан.");

        if (message.Scenario == MaxMessengerScenarios.Notifications && DeadlineReviewerMaxDelivery.MayBeAssignment(message.EventKey))
        {
            var payload = _protector.Unprotect(message.ProtectedText);
            var type = MaxMessageTemplateCatalog.ResolveNotificationType(payload, null);
            if (type == UserNotificationTypes.TaskDeadlineChangeRequested)
            {
                var link = message.ProtectedActionUrl is null ? null : new Uri(_protector.Unprotect(message.ProtectedActionUrl));
                var sourceKey = MaxMessageTemplateCatalog.SourceKey(payload, message.EventKey);
                if (DeadlineReviewerMaxDelivery.HasInvalidSource(type, payload, sourceKey))
                    throw new InvalidOperationException("Не удалось подтвердить источник уведомления о переносе срока.");
                if (!await DeadlineReviewerMaxDelivery.IsCurrentAsync(db, type, sourceKey ?? message.EventKey, message.RecipientUserId, link, ct))
                    throw new InvalidOperationException("Запрос переноса уже обработан или согласующий изменился.");
            }
        }

        var now = timeProvider.GetUtcNow().UtcDateTime;
        message.Status = MaxOutboxStatuses.Queued;
        message.NextAttemptAt = now;
        message.LastErrorCode = null;
        message.UpdatedAt = now;
        db.ObjectAuditEvents.Add(new ObjectAuditEvent
        {
            ObjectType = "max-outbox-message",
            ObjectId = message.Id,
            Action = "Retried",
            Description = "Администратор повторно поставил доставку MAX в очередь.",
            ActorUserId = actorUserId,
            ActorUserName = actorName,
            MetadataJson = System.Text.Json.JsonSerializer.Serialize(new
            {
                message.PublicId,
                message.EventKey,
                message.Scenario,
                previousAttempts = message.AttemptCount
            }),
            CreatedAt = now
        });
        await db.SaveChangesAsync(ct);
        return true;
    }

    internal static bool IsScenarioEnabled(MaxRuntimeSettings settings, string scenario) => scenario switch
    {
        MaxMessengerScenarios.Notifications => settings.NotificationsEnabled,
        MaxMessengerScenarios.Documents => settings.DocumentsEnabled,
        MaxMessengerScenarios.Correspondence => settings.CorrespondenceEnabled,
        MaxMessengerScenarios.Confirmations => settings.ConfirmationsEnabled,
        _ => false
    };

    internal static string NormalizeEventKey(string? value)
    {
        var normalized = value?.Trim() ?? string.Empty;
        if (normalized.Length == 0) throw new InvalidOperationException("Event key MAX обязателен.");
        return normalized.Length <= 64 ? normalized : $"sha256:{Sha256(normalized)[..57]}";
    }

    private static string Sha256(string value) =>
        Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(value))).ToLowerInvariant();

    internal static bool IsWithinQuietHours(TimeOnly now, TimeOnly start, TimeOnly end)
        => start == end ? false : start < end ? now >= start && now < end : now >= start || now < end;

    internal static DateTime NextQuietHoursEndUtc(DateTime localNow, TimeOnly start, TimeOnly end, TimeZoneInfo timeZone)
    {
        var endDate = start > end && TimeOnly.FromDateTime(localNow) >= start
            ? localNow.Date.AddDays(1)
            : localNow.Date;
        var localEnd = endDate.Add(end.ToTimeSpan());
        while (timeZone.IsInvalidTime(localEnd))
            localEnd = localEnd.AddMinutes(1);
        return TimeZoneInfo.ConvertTimeToUtc(localEnd, timeZone);
    }

    internal static DateTime NextQuotaDayUtc(DateTime localNow, MaxRuntimeSettings settings, TimeZoneInfo timeZone)
    {
        var nextDay = DateTime.SpecifyKind(localNow.Date.AddDays(1), DateTimeKind.Unspecified);
        while (timeZone.IsInvalidTime(nextDay))
            nextDay = nextDay.AddMinutes(1);
        return settings.QuietHoursEnabled
               && IsWithinQuietHours(TimeOnly.FromDateTime(nextDay), settings.QuietHoursStart, settings.QuietHoursEnd)
            ? NextQuietHoursEndUtc(nextDay, settings.QuietHoursStart, settings.QuietHoursEnd, timeZone)
            : TimeZoneInfo.ConvertTimeToUtc(nextDay, timeZone);
    }

    private async Task<bool> IsNotificationAllowedForRecipientAsync(int userId, string notificationType, string eventKey, CancellationToken ct)
    {
        var preferences = await MaxNotificationRecipientPolicy.LoadAsync(db, [userId], ct);
        return preferences.TryGetValue(userId, out var recipientPreferences)
            && await MaxNotificationRecipientPolicy.IsMaxEnabledAsync(db, recipientPreferences, userId, notificationType,
                notificationType == UserNotificationTypes.TaskCompleted
                    && await MaxNotificationRecipientPolicy.HasCoalescedCompletionAsync(db, userId, eventKey, ct), ct);
    }
}

public interface IMaxOutboxProcessor
{
    /// <summary>
    /// Забирает готовую порцию сообщений MAX, фиксирует их начальное состояние одним
    /// сохранением и затем последовательно отправляет допустимые сообщения провайдеру.
    /// </summary>
    /// <returns>Количество записей, рассмотренных в текущем проходе.</returns>
    Task<int> ProcessBatchAsync(CancellationToken ct);
}

public sealed class MaxOutboxProcessor(
    PaymentContext db,
    IMaxNotificationService settingsService,
    IMaxApiClient apiClient,
    IDataProtectionProvider dataProtectionProvider,
    TimeProvider timeProvider,
    ILogger<MaxOutboxProcessor> logger,
    IConfiguration? configuration = null) : IMaxOutboxProcessor
{
    private const string UnknownDeliveryError = "delivery-outcome-unknown";
    private readonly IDataProtector _protector = dataProtectionProvider.CreateProtector(MaxOutboxService.ProtectorPurpose);
    private readonly ContractExpirationNotificationPolicy _contractExpiration = new(db, timeProvider);

    public async Task<int> ProcessBatchAsync(CancellationToken ct)
    {
        var settings = await settingsService.GetRuntimeSettingsAsync(ct);
        if (!settings.Ready) return 0;
        var now = timeProvider.GetUtcNow().UtcDateTime;
        var stale = now.AddMinutes(-5);
        var timeZone = TimeZoneInfo.FindSystemTimeZoneById(settings.QuietHoursTimeZone);
        var localNow = TimeZoneInfo.ConvertTimeFromUtc(now, timeZone);
        var quietHoursActive = settings.QuietHoursEnabled
            && MaxOutboxService.IsWithinQuietHours(TimeOnly.FromDateTime(localNow), settings.QuietHoursStart, settings.QuietHoursEnd);
        var quietHoursEndUtc = quietHoursActive
            ? MaxOutboxService.NextQuietHoursEndUtc(localNow, settings.QuietHoursStart, settings.QuietHoursEnd, timeZone)
            : now;
        List<MaxOutboxMessage> messages;
        var lastSendByRecipient = new Dictionary<long, DateTime>();
        var processableMessages = new List<(MaxOutboxMessage Message, long RecipientId, string? NotificationType, string SourceKey, bool Coalesced)>();
        var taskNotificationMetadata = new Dictionary<(int RecipientUserId, string EventKey), (int? TaskId, string Json)>();
        try
        {
            await using var leaseTransaction = await db.Database.BeginTransactionAsync(IsolationLevel.Serializable, ct);
            var heldPayments = InvoiceInstallmentSuspensions.PaymentsOnHold(db);
            messages = await db.MaxOutboxMessages
                .Include(item => item.RecipientLink)
                .Where(item => (item.AttemptCount < item.MaxAttempts
                                && (item.Status == MaxOutboxStatuses.Queued || item.Status == MaxOutboxStatuses.Failed)
                                && item.NextAttemptAt <= now)
                               || (item.Status == MaxOutboxStatuses.Processing && item.UpdatedAt < stale))
                .Where(item => !item.OverduePaymentId.HasValue || !heldPayments.Any(payment => payment.Id == item.OverduePaymentId.Value))
                .OrderBy(item => item.NextAttemptAt)
                .ThenBy(item => item.Id)
                .Take(20)
                .ToListAsync(ct);
            processableMessages.Capacity = messages.Count;
            var notificationMessages = messages
                .Where(message => message.Scenario == MaxMessengerScenarios.Notifications && message.RecipientUserId.HasValue)
                .ToArray();
            var notificationRecipientIds = notificationMessages
                .Select(message => message.RecipientUserId!.Value)
                .Distinct()
                .ToArray();
            var recipientPreferences = await MaxNotificationRecipientPolicy.LoadAsync(db, notificationRecipientIds, ct);
            var eventKeys = notificationMessages.Select(message => message.EventKey).Distinct().ToArray();
            var notificationTypes = new Dictionary<(int RecipientUserId, string EventKey), string>();
            var coalescedKeys = new HashSet<(int RecipientUserId, string EventKey)>();
            if (eventKeys.Length > 0)
            {
                var notificationRows = await db.UserNotifications.AsNoTracking()
                    .Where(notification => notificationRecipientIds.Contains(notification.RecipientUserId)
                        && eventKeys.Contains(notification.EventKey))
                    .Select(notification => new
                    {
                        notification.RecipientUserId,
                        notification.EventKey,
                        notification.Type,
                        TaskId = notification.TaskJournalItemId ?? (notification.ObjectType == "task" ? notification.ObjectId : null),
                        MetadataJson = (notification.Type == UserNotificationTypes.TaskChanged
                                || notification.Type == UserNotificationTypes.TaskReminder && notification.EventKey.Contains(":reminder:dailyOverdue:"))
                            && notification.MetadataJson.Length <= MaxTaskNotificationPresentation.MaximumMetadataCharacters
                                ? notification.MetadataJson : string.Empty,
                        Coalesced = notification.Type == UserNotificationTypes.TaskCompleted && notification.TaskJournalItemId.HasValue
                            && db.TaskStatusNotificationOutboxes.Any(entry => entry.EventKey == notification.EventKey
                                && entry.TaskJournalItemId == notification.TaskJournalItemId
                                && entry.EventType == TaskCompletionNotificationPolicy.CoalescedEventType
                                && entry.ActorUserId != notification.RecipientUserId)
                    }).ToListAsync(ct);
                foreach (var notification in notificationRows)
                {
                    var key = (notification.RecipientUserId, notification.EventKey);
                    if (notificationTypes.TryAdd(key, notification.Type) && notification.TaskId.HasValue
                        && notification.Type is UserNotificationTypes.TaskChanged or UserNotificationTypes.TaskReminder)
                        taskNotificationMetadata.TryAdd(key, (notification.TaskId, notification.MetadataJson));
                    if (notification.Coalesced) coalescedKeys.Add(key);
                }
            }
            var localDayStart = DateTime.SpecifyKind(localNow.Date, DateTimeKind.Unspecified);
            var dayStartUtc = TimeZoneInfo.ConvertTimeToUtc(localDayStart, timeZone);
            var dayEndUtc = TimeZoneInfo.ConvertTimeToUtc(localDayStart.AddDays(1), timeZone);
            var linkIds = messages.Select(message => message.RecipientLinkId).Distinct().ToArray();
            var leasedIds = messages.Select(message => message.Id).ToArray();
            // Одна агрегатная выборка на порцию. Processing резервирует место до
            // ответа провайдера, включая отправки другого worker через полночь.
            // Последние прерванные попытки резервируются до обработки всей порции.
            var dailyUsage = quietHoursActive || linkIds.Length == 0
                ? new Dictionary<int, int>()
                : await db.MaxOutboxMessages.AsNoTracking()
                    .Where(item => linkIds.Contains(item.RecipientLinkId)
                        && ((item.SentAt >= dayStartUtc && item.SentAt < dayEndUtc)
                            || (item.Status == MaxOutboxStatuses.Processing
                                && (!leasedIds.Contains(item.Id) || item.AttemptCount >= item.MaxAttempts))
                            || (item.Status == MaxOutboxStatuses.Failed && item.LastErrorCode == UnknownDeliveryError
                                && item.UpdatedAt >= dayStartUtc && item.UpdatedAt < dayEndUtc)))
                    .GroupBy(item => item.RecipientLinkId)
                    .Select(group => new { LinkId = group.Key, Count = group.Count() })
                    .ToDictionaryAsync(item => item.LinkId, item => item.Count, ct);
            foreach (var message in messages)
            {
                if (message.Status == MaxOutboxStatuses.Processing && message.AttemptCount >= message.MaxAttempts)
                {
                    // Последняя попытка могла дойти до провайдера до обрыва worker.
                    // Не повторяем её и сохраняем резерв только на сутки восстановления.
                    MarkFailed(message, UnknownDeliveryError, false, now);
                    message.UpdatedAt = now;
                    continue;
                }

                if (message.RecipientLink.Status != MaxRecipientLinkStatuses.Verified
                    || message.RecipientLink.MaxUserId is not long recipientId)
                {
                    message.Status = MaxOutboxStatuses.Cancelled;
                    message.LastErrorCode = "recipient-unlinked";
                    message.UpdatedAt = now;
                    continue;
                }

                string? resolvedNotificationType = null;
                var sourceEventKey = message.EventKey;
                var coalesced = false;
                if (message.Scenario == MaxMessengerScenarios.Notifications)
                {
                    if (message.RecipientUserId is not int userId
                        || !recipientPreferences.TryGetValue(userId, out var preferences))
                    {
                        message.Status = MaxOutboxStatuses.Cancelled;
                        message.LastErrorCode = "recipient-preference-disabled";
                        message.UpdatedAt = now;
                        continue;
                    }

                    try
                    {
                        var payload = _protector.Unprotect(message.ProtectedText);
                        notificationTypes.TryGetValue((userId, message.EventKey), out var sourceType);
                        var notificationType = MaxMessageTemplateCatalog.ResolveNotificationType(payload, sourceType);
                        var originalSourceKey = MaxMessageTemplateCatalog.SourceKey(payload, message.EventKey);
                        if (DeadlineReviewerMaxDelivery.HasInvalidSource(notificationType, payload, originalSourceKey))
                        {
                            message.Status = MaxOutboxStatuses.Cancelled;
                            message.LastErrorCode = "deadline-source-invalid";
                            message.UpdatedAt = now;
                            continue;
                        }
                        sourceEventKey = originalSourceKey ?? message.EventKey;
                        if (notificationType == UserNotificationTypes.TaskChanged && originalSourceKey is not null && originalSourceKey != message.EventKey)
                        {
                            var boundTask = await db.UserNotifications.AsNoTracking()
                                .Where(item => item.RecipientUserId == userId && item.EventKey == originalSourceKey
                                    && item.Type == UserNotificationTypes.TaskChanged)
                                .Select(item => new
                                {
                                    TaskId = item.TaskJournalItemId ?? (item.ObjectType == "task" ? item.ObjectId : null),
                                    Json = item.MetadataJson.Length <= MaxTaskNotificationPresentation.MaximumMetadataCharacters
                                        ? item.MetadataJson : string.Empty,
                                }).FirstOrDefaultAsync(ct);
                            if (boundTask?.TaskId is int boundId)
                                taskNotificationMetadata[(userId, message.EventKey)] = (boundId, boundTask.Json);
                        }
                        var linkedCoalesced = coalescedKeys.Contains((userId, message.EventKey));
                        if (notificationType == UserNotificationTypes.TaskCompleted && originalSourceKey is not null && originalSourceKey != message.EventKey)
                        {
                            var source = await db.UserNotifications.AsNoTracking()
                                .Where(notification => notification.RecipientUserId == userId && notification.EventKey == originalSourceKey)
                                .Select(notification => new
                                {
                                    notification.Type,
                                    Coalesced = notification.Type == UserNotificationTypes.TaskCompleted && notification.TaskJournalItemId.HasValue
                                        && db.TaskStatusNotificationOutboxes.Any(entry => entry.EventKey == notification.EventKey
                                            && entry.TaskJournalItemId == notification.TaskJournalItemId
                                            && entry.EventType == TaskCompletionNotificationPolicy.CoalescedEventType
                                            && entry.ActorUserId != notification.RecipientUserId)
                                }).FirstOrDefaultAsync(ct);
                            sourceType = source?.Type ?? sourceType;
                            notificationType = MaxMessageTemplateCatalog.ResolveNotificationType(payload, sourceType);
                            linkedCoalesced |= source?.Coalesced == true;
                        }
                        coalesced = notificationType == UserNotificationTypes.TaskCompleted
                            && linkedCoalesced;
                        if (notificationType is null
                            || TaskCompletionNotificationPolicy.ResolveChannelPreferenceType(preferences, notificationType, NotificationChannels.Max, coalesced) is null)
                        {
                            message.Status = MaxOutboxStatuses.Cancelled;
                            message.LastErrorCode = notificationType is null ? "notification-type-unresolved" : "recipient-preference-disabled";
                            message.UpdatedAt = now;
                            continue;
                        }
                        resolvedNotificationType = notificationType;
                        if (originalSourceKey is null && MaxMessageTemplateCatalog.RequiresCourtSource(notificationType))
                        {
                            message.Status = MaxOutboxStatuses.Cancelled;
                            message.LastErrorCode = "court-source-unresolved";
                            message.UpdatedAt = now;
                            continue;
                        }
                        if (CaseCourtLegacyKey.IsCandidate(sourceEventKey) && (message.Status == MaxOutboxStatuses.Processing
                            || message.LastErrorCode is UnknownDeliveryError or "provider-timeout"))
                        {
                            MarkFailed(message, UnknownDeliveryError, false, now);
                            message.UpdatedAt = now;
                            continue;
                        }
                        var typedPayload = MaxMessageTemplateCatalog.CreateNotificationPayload(notificationType, sourceEventKey);
                        if (payload != typedPayload)
                            message.ProtectedText = _protector.Protect(typedPayload);
                    }
                    catch (CryptographicException error)
                    {
                        logger.LogError("MAX outbox message {MessageId} has invalid protected payload ({ExceptionType}).", message.Id, error.GetType().Name);
                        MarkFailed(message, "protected-payload-invalid", false, now);
                        message.UpdatedAt = now;
                        continue;
                    }
                }

                if (!MaxOutboxService.IsScenarioEnabled(settings, message.Scenario))
                {
                    message.Status = MaxOutboxStatuses.Cancelled;
                    message.LastErrorCode = "scenario-disabled";
                    message.UpdatedAt = now;
                    continue;
                }

                if (quietHoursActive)
                {
                    message.Status = MaxOutboxStatuses.Queued;
                    message.NextAttemptAt = quietHoursEndUtc;
                    message.UpdatedAt = now;
                    continue;
                }

                var used = dailyUsage.GetValueOrDefault(message.RecipientLinkId);
                if (used >= settings.DailyLimitPerRecipient)
                {
                    message.Status = MaxOutboxStatuses.Queued;
                    message.NextAttemptAt = MaxOutboxService.NextQuotaDayUtc(localNow, settings, timeZone);
                    if (message.AttemptCount == 0 && resolvedNotificationType is UserNotificationTypes.TaskCompleted or UserNotificationTypes.TaskCancelled)
                        message.LastErrorCode = MaxOutboxService.TaskEndWaitingForQuota;
                    message.UpdatedAt = now;
                    continue;
                }
                dailyUsage[message.RecipientLinkId] = used + 1;
                message.Status = MaxOutboxStatuses.Processing;
                message.AttemptCount++;
                message.UpdatedAt = now;
                processableMessages.Add((message, recipientId, resolvedNotificationType, sourceEventKey, coalesced));
            }

            if (messages.Count > 0)
            {
                // Захват порции и перевод в processing коммитятся атомарно. При
                // параллельном worker второй экземпляр не сможет отправить ту же запись.
                await db.SaveChangesAsync(ct);
            }
            await leaseTransaction.CommitAsync(ct);
        }
        catch (Exception exception) when (FinancialConcurrencyGuard.IsSerializationFailure(exception))
        {
            db.ChangeTracker.Clear();
            return 0;
        }

        var taskRecipientTimeZones = await CalendarTimeZoneHelper.ResolveUserTimeZonesAsync(db,
            processableMessages.Where(item => UserNotificationDomains.Resolve(item.NotificationType) == UserNotificationDomains.Task)
                .Select(item => item.Message.RecipientUserId!.Value), ct);
        foreach (var (message, recipientId, notificationType, sourceEventKey, coalesced) in processableMessages)
        {
            try
            {
                if (lastSendByRecipient.TryGetValue(recipientId, out var lastSend))
                {
                    var remaining = TimeSpan.FromMilliseconds(500) - (timeProvider.GetUtcNow().UtcDateTime - lastSend);
                    if (remaining > TimeSpan.Zero) await Task.Delay(remaining, ct);
                }
                string? taskHtml = null;
                var text = notificationType is null ? _protector.Unprotect(message.ProtectedText)
                    : MaxMessageTemplateCatalog.RenderNotification(notificationType);
                var actionUrl = string.IsNullOrWhiteSpace(message.ProtectedActionUrl)
                    ? null
                    : new Uri(_protector.Unprotect(message.ProtectedActionUrl));
                // Порция могла ждать провайдера: запрет, отвязку и доступ проверяем
                // свежими запросами после ожидания, а не по отслеживаемым сущностям.
                var linkValid = await db.MaxRecipientLinks.AsNoTracking().AnyAsync(link => link.Id == message.RecipientLinkId
                    && link.Status == MaxRecipientLinkStatuses.Verified && link.MaxUserId == recipientId
                    && link.UserId == message.RecipientUserId, ct);
                if (!linkValid)
                {
                    await CancelAsync(message, "recipient-unlinked", ct);
                    continue;
                }
                if (message.ObserverTaskId is int observedTaskId && (message.RecipientUserId is not int observerId
                    || !await TaskObserverAccess.CanDeliverAsync(db, observedTaskId, observerId, ct)))
                {
                    await CancelAsync(message, "observer-access-revoked", ct);
                    continue;
                }

                if (notificationType is not null)
                {
                    var current = await MaxNotificationRecipientPolicy.LoadAsync(db, [message.RecipientUserId!.Value], ct);
                    var currentCoalesced = coalesced && await MaxNotificationRecipientPolicy.HasCoalescedCompletionAsync(
                        db, message.RecipientUserId.Value, sourceEventKey, ct);
                    if (!current.TryGetValue(message.RecipientUserId.Value, out var preference)
                        || !await MaxNotificationRecipientPolicy.IsMaxEnabledAsync(db, preference, message.RecipientUserId.Value,
                            notificationType, currentCoalesced, ct))
                    {
                        await CancelAsync(message, "recipient-preference-disabled", ct);
                        continue;
                    }
                    var domain = UserNotificationDomains.Resolve(notificationType);
                    if (domain == UserNotificationDomains.Chat && !await InternalChatDeliveryGuard.CanSendQueuedChatAsync(
                        db, message.RecipientUserId.Value, sourceEventKey, notificationType, ct))
                    {
                        await CancelAsync(message, "chat-access-revoked", ct);
                        continue;
                    }
                    if (domain == UserNotificationDomains.Task)
                    {
                        var frontend = MaxTaskNotificationPresentation.FrontendUri(configuration);
                        var refundReminder = notificationType == UserNotificationTypes.TaskReminder
                            ? TerminationRefundControl.ReadReminderKey(sourceEventKey) : null;
                        var finalSendReminder = notificationType == UserNotificationTypes.TaskReminder
                            ? TerminationFinalActTasks.ReadSendControlReminder(sourceEventKey) : null;
                        var scheduledReminder = notificationType == UserNotificationTypes.TaskReminder
                            ? MaxTaskReminderSchedule.ReadKey(sourceEventKey) : null;
                        if (actionUrl?.AbsolutePath.StartsWith("/tasks", StringComparison.OrdinalIgnoreCase) == true)
                        {
                            if (!MaxTaskNotificationPresentation.TryTaskId(actionUrl, frontend, out var taskId))
                            {
                                await CancelAsync(message, "task-link-invalid", ct);
                                continue;
                            }
                            var principal = new ClaimsPrincipal(new ClaimsIdentity(
                                [new Claim(ClaimTypes.NameIdentifier, message.RecipientUserId.Value.ToString(System.Globalization.CultureInfo.InvariantCulture))], "MAX"));
                            var access = await db.ResolveSectionAccessAsync(principal, RolePermissionCatalog.Tasks, ct, requireApprovedUser: true);
                            var recipientUserId = message.RecipientUserId.Value;
                            var row = access?.Permission?.CanView == true
                                ? await db.TaskJournalItems.AsNoTracking().Where(task => task.Id == taskId)
                                    .ApplyTaskVisibility(access.Visibility, db)
                                    .Select(task => new
                                    {
                                        Task = new MaxTaskNotificationPresentation.TaskData(task.Id, task.Title, task.DueAt,
                                            task.Status, task.Priority, task.AssigneeName, task.ClientId),
                                        IsAssignee = scheduledReminder != null && (task.AssigneeUserId == recipientUserId
                                            || task.Participants.Any(p => p.UserId == recipientUserId && p.Role.ToLower() == "assignee")),
                                        Reminders = scheduledReminder != null ? task.RemindersJson : null,
                                        Channels = scheduledReminder != null ? task.ChannelsJson : null,
                                    }).SingleOrDefaultAsync(ct) : null;
                            if (row is null)
                            {
                                await CancelAsync(message, "task-access-revoked", ct);
                                continue;
                            }
                            var currentTask = row.Task;
                            if (MaxTaskNotificationPresentation.IsClosed(currentTask.Status)
                                && (notificationType == UserNotificationTypes.TaskReminder
                                    || notificationType == UserNotificationTypes.TaskChanged && !await ClosedTaskChangesAllowedAsync(ct)))
                            {
                                await CancelAsync(message, "task-no-longer-active", ct);
                                continue;
                            }
                            if (refundReminder is not null && !await TerminationRefundControl.CanNotifyAsync(db, taskId,
                                    message.RecipientUserId.Value, refundReminder, sourceEventKey, timeProvider.GetUtcNow().UtcDateTime, ct))
                            {
                                await CancelAsync(message, "refund-reminder-no-longer-current", ct);
                                continue;
                            }
                            var taskReminder = notificationType == UserNotificationTypes.TaskReminder
                                ? TerminationFinalActTasks.ReadReminderKey(taskId, sourceEventKey) : null;
                            var finalSignatureDays = taskReminder is not null
                                ? TerminationFinalActTasks.ReadSignatureReminderDays(taskReminder) : null;
                            if (taskReminder == "atDue" && await TerminationFinalActTasks.IsSendReminderHeldAsync(db, taskId, ct)
                                || finalSignatureDays is int days && (sourceEventKey != FormattableString.Invariant($"task:{taskId}:reminder:{taskReminder}")
                                    || !await TerminationFinalActTasks.CanNotifySignatureAsync(db, taskId, message.RecipientUserId.Value,
                                        days, timeProvider.GetUtcNow().UtcDateTime, ct))
                                || finalSendReminder is not null && !await TerminationFinalActTasks.CanNotifySendControlAsync(db, taskId,
                                    message.RecipientUserId.Value, finalSendReminder, sourceEventKey, timeProvider.GetUtcNow().UtcDateTime, ct))
                            {
                                await CancelAsync(message, "final-act-reminder-no-longer-current", ct);
                                continue;
                            }
                            var metadata = taskNotificationMetadata.GetValueOrDefault((recipientUserId, message.EventKey));
                            var taskMetadata = metadata.TaskId == taskId ? metadata.Json : null;
                            var recipientZone = taskRecipientTimeZones[recipientUserId];
                            if (scheduledReminder is not null && (!row.IsAssignee
                                || !TaskJournalReminderNotificationService.IsInboxReminderEnabled(row.Reminders, row.Channels, scheduledReminder)
                                || !MaxTaskReminderSchedule.IsCurrent(scheduledReminder, sourceEventKey, currentTask,
                                    taskMetadata, recipientZone, timeProvider.GetUtcNow().UtcDateTime)))
                            {
                                await CancelAsync(message, "task-reminder-no-longer-current", ct);
                                continue;
                            }
                            // An assignment can remain visible after access to its client is revoked.
                            string? visibleClientName = null;
                            if (currentTask.ClientId is int clientId)
                            {
                                var clientAccess = await db.ResolveSectionAccessAsync(principal, RolePermissionCatalog.Clients, ct, requireApprovedUser: true);
                                if (clientAccess?.Permission?.CanView == true)
                                    visibleClientName = await db.Clients.AsNoTracking().ApplyClientVisibility(clientAccess.Visibility)
                                        .Where(client => client.Id == clientId && client.LegalEntityId == null && client.Company == "")
                                        .Select(client => client.Name).SingleOrDefaultAsync(ct);
                            }
                            var delivery = MaxTaskNotificationPresentation.Render(currentTask, notificationType, actionUrl!, recipientZone, taskMetadata,
                                message.ActionText, refundReminder ?? finalSendReminder, finalSignatureDays, visibleClientName);
                            text = delivery.PlainText;
                            taskHtml = delivery.Html;
                        }
                        else
                        {
                            if (scheduledReminder is not null || refundReminder is not null || finalSendReminder is not null || notificationType == UserNotificationTypes.TaskReminder
                                && sourceEventKey.Contains($":reminder:{TerminationFinalActTasks.SignatureReminderPrefix}", StringComparison.Ordinal))
                            {
                                await CancelAsync(message, "task-link-invalid", ct);
                                continue;
                            }
                            // A legacy entry may have a task reference only in the notification row.
                            if (notificationType == UserNotificationTypes.TaskChanged)
                            {
                                var legacy = taskNotificationMetadata.GetValueOrDefault((message.RecipientUserId.Value, message.EventKey));
                                var reference = legacy.TaskId ?? message.ObserverTaskId;
                                if (reference is null && message.EventKey.StartsWith("sha256:", StringComparison.Ordinal))
                                {
                                    var legacyLookup = await FindLegacyTaskAsync(message.RecipientUserId.Value, message.EventKey, ct);
                                    if (legacyLookup.Incomplete && !await ClosedTaskChangesAllowedAsync(ct))
                                    {
                                        await CancelAsync(message, "task-source-unresolved", ct);
                                        continue;
                                    }
                                    reference = legacyLookup.TaskId;
                                }
                                if (reference is int legacyTaskId)
                                {
                                    var status = await db.TaskJournalItems.AsNoTracking().Where(item => item.Id == legacyTaskId)
                                        .Select(item => item.Status).SingleOrDefaultAsync(ct);
                                    if (status is null || MaxTaskNotificationPresentation.IsClosed(status) && !await ClosedTaskChangesAllowedAsync(ct))
                                    {
                                        await CancelAsync(message, "task-no-longer-active", ct);
                                        continue;
                                    }
                                }
                            }
                            // Короткий контекст даёт нейтральное сообщение и прежний
                            // разрешённый вход в CRM без поиска по всей истории.
                            if (frontend is not null) actionUrl = frontend;
                            text = MaxTaskNotificationPresentation.RenderNeutral(notificationType, actionUrl, message.ActionText);
                        }
                    }
                }
                if (CaseCourtLegacyKey.IsCandidate(sourceEventKey)
                    && !await db.CaseCourtNotificationOutboxes.AsNoTracking().AnyAsync(row => row.EventKey == sourceEventKey, ct))
                {
                    var currentId = await CaseCourtCurrentStateRecovery.AdoptAsync(db, sourceEventKey, message.RecipientUserId ?? 0,
                        "max:" + message.PublicId.ToString("N"), timeProvider.GetUtcNow().UtcDateTime, ct, message.Id);
                    await CancelAsync(message, currentId.HasValue ? "court-replaced-with-current-state" : "court-current-state-not-permitted", ct);
                    continue;
                }
                if (!await CaseCourtNotificationDeliveryGuard.CanSendAsync(db, sourceEventKey, message.RecipientUserId,
                    NotificationChannels.Max, ct))
                {
                    await CancelAsync(message, "court-event-no-longer-deliverable", ct);
                    continue;
                }
                if (!await _contractExpiration.CanSendAsync(sourceEventKey, message.RecipientUserId, ct))
                {
                    await CancelAsync(message, "contract-expiration-no-longer-deliverable", ct);
                    continue;
                }
                if (text.Length > MaxApiClient.MaxTextLength)
                {
                    await CancelAsync(message, "message-too-long", ct);
                    continue;
                }
                if (PaymentOverdueMaxDelivery.IsPaymentNotification(notificationType))
                {
                    var overdue = message.OverduePaymentId is int paymentId && message.OverdueTransitionToken is string token
                        ? new PaymentOverdueMaxDelivery.Source(paymentId, token)
                        : PaymentOverdueMaxDelivery.ReadSource(sourceEventKey, message.RecipientUserId);
                    if (overdue is not null || message.EventKey.StartsWith("sha256:", StringComparison.Ordinal))
                    {
                        var (paused, current) = await PaymentOverdueMaxDelivery.CheckAsync(db, message.Id, overdue, ct);
                        if (paused)
                        {
                            message.Status = MaxOutboxStatuses.Queued;
                            message.AttemptCount--;
                            message.UpdatedAt = timeProvider.GetUtcNow().UtcDateTime;
                            await db.SaveChangesAsync(ct);
                            continue;
                        }
                        if (!current)
                        {
                            await CancelAsync(message, "overdue-payment-no-longer-current", ct);
                            continue;
                        }
                    }
                }
                if (!await DeadlineReviewerMaxDelivery.IsCurrentAsync(db, notificationType, sourceEventKey,
                    message.RecipientUserId, message.ProtectedActionUrl is null ? null : actionUrl, ct))
                {
                    await CancelAsync(message, "deadline-reviewer-changed", ct);
                    continue;
                }
                var result = taskHtml is not null && apiClient is IMaxTaskHtmlSender taskSender
                    ? await taskSender.SendTaskHtmlAsync(recipientId, taskHtml, settings.BotToken, ct)
                    : await apiClient.SendTextAsync(recipientId, text, settings.BotToken, message.ActionText, actionUrl, ct);
                lastSendByRecipient[recipientId] = timeProvider.GetUtcNow().UtcDateTime;
                if (result.Success)
                {
                    message.Status = MaxOutboxStatuses.Sent;
                    message.ProviderMessageId = result.ExternalMessageId;
                    message.LastErrorCode = null;
                    message.SentAt = timeProvider.GetUtcNow().UtcDateTime;
                }
                else
                {
                    MarkFailed(message, result.ErrorCode ?? "provider-error", result.IsTransient, now);
                }
            }
            catch (OperationCanceledException) when (!ct.IsCancellationRequested)
            {
                MarkFailed(message, "provider-timeout", true, now);
            }
            catch (Exception error) when (error is CryptographicException or UriFormatException)
            {
                logger.LogError("MAX outbox message {MessageId} has invalid protected payload ({ExceptionType}).", message.Id, error.GetType().Name);
                MarkFailed(message, "protected-payload-invalid", false, now);
            }
            message.UpdatedAt = timeProvider.GetUtcNow().UtcDateTime;
            await db.SaveChangesAsync(ct);
        }
        return messages.Count;
    }

    // Old opaque links can lack the original event key. Only an exact, recipient-bound
    // match supplies a task ID. An unbound template keeps its original neutral text.
    private async Task<(int? TaskId, bool Incomplete)> FindLegacyTaskAsync(int recipientId, string key, CancellationToken ct)
    {
        const int limit = 32;
        var recent = await db.UserNotifications.AsNoTracking()
            .Where(item => item.RecipientUserId == recipientId && item.Type == UserNotificationTypes.TaskChanged
                && item.EventKey.Length > 64 && (item.TaskJournalItemId.HasValue || item.ObjectType == "task" && item.ObjectId.HasValue))
            .OrderByDescending(item => item.Id).Take(limit + 1)
            .Select(item => new { item.EventKey, TaskId = item.TaskJournalItemId ?? (item.ObjectType == "task" ? item.ObjectId : null) })
            .ToListAsync(ct);
        var match = recent.FirstOrDefault(item => !string.IsNullOrWhiteSpace(item.EventKey) && MaxOutboxService.NormalizeEventKey(item.EventKey) == key);
        return (match?.TaskId, match is null && recent.Count > limit);
    }

    // A batch may wait on previous deliveries. Refresh only the relevant setting.
    private async Task<bool> ClosedTaskChangesAllowedAsync(CancellationToken ct)
    {
        var value = await db.SystemSettings.AsNoTracking()
            .Where(item => item.Key == SystemMaxNotificationService.ClosedTaskChangesEnabledKey)
            .Select(item => item.Value).SingleOrDefaultAsync(ct);
        return bool.TryParse(value, out var enabled) && enabled;
    }

    private async Task CancelAsync(MaxOutboxMessage message, string code, CancellationToken ct)
    {
        message.Status = MaxOutboxStatuses.Cancelled;
        message.LastErrorCode = code;
        message.UpdatedAt = timeProvider.GetUtcNow().UtcDateTime;
        if (code is "task-no-longer-active" or "task-source-unresolved")
        {
            // Only wake a first delivery explicitly deferred for quota. The worker
            // still checks quiet hours, recipient preferences and actual usage.
            var waiting = await db.MaxOutboxMessages
                .Where(item => item.RecipientLinkId == message.RecipientLinkId
                    && item.Status == MaxOutboxStatuses.Queued && item.AttemptCount == 0
                    && item.LastErrorCode == MaxOutboxService.TaskEndWaitingForQuota && item.NextAttemptAt > message.UpdatedAt)
                .OrderBy(item => item.NextAttemptAt).ThenBy(item => item.Id).FirstOrDefaultAsync(ct);
            if (waiting is not null)
            {
                waiting.NextAttemptAt = message.UpdatedAt;
                waiting.UpdatedAt = message.UpdatedAt;
                waiting.LastErrorCode = null;
            }
        }
        await db.SaveChangesAsync(ct);
    }

    private static void MarkFailed(MaxOutboxMessage message, string code, bool retry, DateTime now)
    {
        message.Status = MaxOutboxStatuses.Failed;
        message.LastErrorCode = code[..Math.Min(code.Length, 128)];
        if (!retry || message.AttemptCount >= message.MaxAttempts)
        {
            message.AttemptCount = message.MaxAttempts;
            message.NextAttemptAt = now;
            return;
        }
        var minutes = message.AttemptCount switch { 1 => 1, 2 => 5, 3 => 30, _ => 180 };
        message.NextAttemptAt = now.AddMinutes(minutes);
    }
}

public sealed class MaxOutboxWorker(
    IServiceScopeFactory scopeFactory,
    ILogger<MaxOutboxWorker> logger) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromMinutes(1));
        while (!stoppingToken.IsCancellationRequested)
        {
            try
            {
                using var scope = scopeFactory.CreateScope();
                await scope.ServiceProvider.GetRequiredService<IMaxOutboxProcessor>().ProcessBatchAsync(stoppingToken);
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested) { }
            catch (Exception error)
            {
                logger.LogError("MAX outbox worker failed with {ExceptionType}.", error.GetType().Name);
            }
            if (!await timer.WaitForNextTickAsync(stoppingToken)) break;
        }
    }
}
