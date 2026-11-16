using System.Data;
using System.Globalization;
using System.Security.Cryptography;
using System.Security.Claims;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services;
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
    int? TaskId = null);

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
    {
        var key = sourceKey?.Trim();
        var retainKey = key is { Length: > 64 and <= 512 } && !key.Contains('\n')
            && (CaseCourtNotificationDeliveryGuard.IsManaged(key) || CaseCourtLegacyKey.IsCandidate(key)
                || (UserNotificationDomains.Resolve(notificationType) == UserNotificationDomains.Task
                    && key.StartsWith("task:", StringComparison.Ordinal)));
        return PayloadPrefix + notificationType + (retainKey ? "\n" + key : "");
    }

    internal static bool RequiresCourtSource(string type) => type is UserNotificationTypes.CaseCourtEvent or UserNotificationTypes.CourtHearing
        or UserNotificationTypes.CourtStatusChanged or UserNotificationTypes.CourtDecisionRecorded
        or UserNotificationTypes.CourtDecisionPublished or UserNotificationTypes.CaseProceduralDeadline;

    internal static string? SourceKey(string payload, string storedKey)
    {
        var separator = payload.IndexOf('\n');
        if (separator < 0) return storedKey.StartsWith("sha256:", StringComparison.Ordinal) ? null : storedKey;
        var key = payload[(separator + 1)..];
        return key.Length > 0 && key.Length <= 512 && !key.Contains('\n') && MaxOutboxService.NormalizeEventKey(key) == storedKey ? key : null;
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

public sealed class MaxOutboxService(
    PaymentContext db,
    IMaxNotificationService settingsService,
    IDataProtectionProvider dataProtectionProvider,
    TimeProvider timeProvider,
    IConfiguration? configuration = null) : IMaxOutboxService
{
    internal const string ProtectorPurpose = "PayPlanner.Notifications.Max.Outbox.v1";
    internal const string UnknownDeliveryError = "delivery-outcome-unknown";
    internal const string TaskDeliveryNotStarted = "task-delivery-not-started";
    internal const string DuplicateTaskReminder = "task-reminder-duplicate";
    internal const string DuplicateTaskCompletion = "task-completion-duplicate";
    internal const string DuplicateTaskCancellation = "task-cancellation-duplicate";
    internal const string DuplicateTaskAssignment = "task-assignment-duplicate";
    internal const string DuplicateTaskDueAtChange = "task-due-at-duplicate";
    internal const string DuplicateTaskComment = "task-comment-duplicate";
    internal const string ReassignmentStampFormat = "yyyyMMddHHmmssfff";
    private static readonly string[] AmbiguousProviderErrors =
        [UnknownDeliveryError, "provider-timeout", "invalid-response", "provider-error", "service-unavailable"];
    private readonly IDataProtector _protector = dataProtectionProvider.CreateProtector(ProtectorPurpose);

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
            if (!await IsNotificationAllowedForRecipientAsync(request.RecipientUserId.Value, notificationType!, ct))
                throw new InvalidOperationException("Получатель отключил это уведомление MAX.");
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
        var taskId = request.TaskId.GetValueOrDefault();
        var taskDeliveryScope = taskId > 0
            && MaxTaskNotificationPresentation.TryTaskId(actionUri, MaxTaskNotificationPresentation.FrontendUri(configuration), out var linkedTaskId)
            && linkedTaskId == taskId
            ? TaskDeliveryScope(notificationType, request.EventKey.Trim(), taskId, request.RecipientUserId)
            : null;
        var legacyIdempotencyKey = Sha256($"{normalizedEventKey}|{scenario}|{link.Id}|{Sha256(text)}|{actionUri?.AbsoluteUri}");
        var idempotencyKey = taskDeliveryScope is not null ? Sha256($"{taskDeliveryScope}|{link.Id}|{normalizedEventKey}") : legacyIdempotencyKey;
        var existing = await db.MaxOutboxMessages.FirstOrDefaultAsync(item => item.IdempotencyKey == idempotencyKey, ct);
        if (existing is not null)
        {
            if (taskDeliveryScope is not null && existing.Status == MaxOutboxStatuses.Queued && existing.AttemptCount == 0)
            {
                // A queued event can follow the new address until the worker claims it.
                var previousUrl = existing.ProtectedActionUrl;
                var currentUrl = actionUri!.AbsoluteUri;
                if (previousUrl is null || !MatchesProtectedUrl(previousUrl, currentUrl))
                {
                    var protectedUrl = _protector.Protect(currentUrl);
                    await db.MaxOutboxMessages.Where(item => item.Id == existing.Id
                            && item.Status == MaxOutboxStatuses.Queued && item.AttemptCount == 0
                            && item.ProtectedActionUrl == previousUrl)
                        .ExecuteUpdateAsync(set => set.SetProperty(item => item.ProtectedActionUrl, protectedUrl), ct);
                    await db.Entry(existing).ReloadAsync(ct);
                }
            }
            return existing;
        }

        if (taskDeliveryScope is not null)
        {
            existing = await db.MaxOutboxMessages.FirstOrDefaultAsync(item => item.IdempotencyKey == legacyIdempotencyKey, ct);
            if (existing is not null) return existing;

            // A change of CRM address or MAX link must not repeat an event that may have reached this employee.
            var previousDeliveries = await PriorTaskDeliveries(db, request.RecipientUserId, normalizedEventKey, link.Id)
                .OrderByDescending(item => item.Status == MaxOutboxStatuses.Sent)
                .ThenBy(item => item.Id)
                .ToListAsync(ct);
            existing = previousDeliveries.FirstOrDefault(message => MatchesPreviousTaskDelivery(message, taskId, notificationType!, _protector));
            if (existing is not null) return existing;
        }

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
        var isNotification = scenario == MaxMessengerScenarios.Notifications;
        var reservedSlots = await db.MaxOutboxMessages.AsNoTracking()
            .CountAsync(item => item.RecipientLinkId == link.Id
                && ((!isNotification && item.NextAttemptAt >= dayStartUtc && item.NextAttemptAt < dayEndUtc
                        && item.Status != MaxOutboxStatuses.Cancelled)
                    || (item.SentAt >= dayStartUtc && item.SentAt < dayEndUtc)
                    || (item.Status == MaxOutboxStatuses.Processing
                        && (!isNotification || item.LastErrorCode != TaskDeliveryNotStarted))
                    || (isNotification && item.Status == MaxOutboxStatuses.Failed && item.LastErrorCode == UnknownDeliveryError
                        && item.UpdatedAt >= dayStartUtc && item.UpdatedAt < dayEndUtc)), ct);
        if (reservedSlots >= runtime.DailyLimitPerRecipient)
        {
            if (!isNotification)
                throw new InvalidOperationException("Достигнут дневной лимит MAX для получателя.");
            // Уведомление CRM уже сохранено и не будет создано повторно. Сохраняем
            // доставку MAX до следующих суток, а worker проверит свободный лимит.
            nextAttemptAt = NextQuotaDayUtc(scheduledLocal, runtime, timeZone);
        }

        var message = new MaxOutboxMessage
        {
            EventKey = normalizedEventKey,
            TaskId = notificationType is not null && UserNotificationDomains.Resolve(notificationType) == UserNotificationDomains.Task
                && request.TaskId is > 0 ? request.TaskId : null,
            Scenario = scenario,
            RecipientLinkId = link.Id,
            RecipientUserId = request.RecipientUserId,
            ProtectedText = _protector.Protect(notificationType is null
                ? text
                : MaxMessageTemplateCatalog.CreateNotificationPayload(notificationType, request.EventKey)),
            ProtectedActionUrl = actionUri is null ? null : _protector.Protect(actionUri.AbsoluteUri),
            ActionText = string.IsNullOrWhiteSpace(request.ActionText) ? null : request.ActionText.Trim()[..Math.Min(request.ActionText.Trim().Length, 128)],
            IdempotencyKey = idempotencyKey,
            Status = MaxOutboxStatuses.Queued,
            NextAttemptAt = nextAttemptAt,
            CreatedAt = now,
            UpdatedAt = now
        };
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
            .AsNoTracking()
            .Include(item => item.RecipientLink)
            .FirstOrDefaultAsync(item => item.PublicId == publicId, ct);
        if (message is null) return false;
        if (message.Status != MaxOutboxStatuses.Failed || message.AttemptCount >= message.MaxAttempts)
            throw new InvalidOperationException("Повтор доступен только для неокончательной ошибки MAX с оставшимися попытками.");
        if (HasUnconfirmedDelivery(message.Scenario, message.EventKey, message.ProtectedText, message.LastErrorCode, _protector))
            throw new InvalidOperationException("MAX мог доставить сообщение. Повтор может создать дубликат.");
        if (message.RecipientLink.Status != MaxRecipientLinkStatuses.Verified || !message.RecipientLink.MaxUserId.HasValue)
            throw new InvalidOperationException("Получатель MAX больше не привязан.");

        var now = timeProvider.GetUtcNow().UtcDateTime;
        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        var updated = await db.MaxOutboxMessages.Where(item => item.Id == message.Id
                && item.Status == MaxOutboxStatuses.Failed && item.AttemptCount == message.AttemptCount
                && item.UpdatedAt == message.UpdatedAt && item.LastErrorCode == message.LastErrorCode)
            .ExecuteUpdateAsync(set => set.SetProperty(item => item.Status, MaxOutboxStatuses.Queued)
                .SetProperty(item => item.NextAttemptAt, now).SetProperty(item => item.LastErrorCode, (string?)null)
                .SetProperty(item => item.UpdatedAt, now), ct);
        if (updated == 0)
            throw new InvalidOperationException("Состояние доставки MAX уже изменилось. Обновите список доставок.");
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
        await transaction.CommitAsync(ct);
        var tracked = db.MaxOutboxMessages.Local.FirstOrDefault(item => item.Id == message.Id);
        if (tracked is not null)
            await db.Entry(tracked).ReloadAsync(ct);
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

    internal static bool HasAmbiguousProviderError(string? code) => code is not null && AmbiguousProviderErrors.Contains(code);

    internal static bool HasUnconfirmedDelivery(string scenario, string eventKey, string protectedText,
        string? errorCode, IDataProtector protector)
        => errorCode == UnknownDeliveryError || (HasAmbiguousProviderError(errorCode)
            && IsTaskDelivery(scenario, eventKey, protectedText, protector));

    internal static bool IsTaskDelivery(MaxOutboxMessage message, IDataProtector protector)
        => IsTaskDelivery(message.Scenario, message.EventKey, message.ProtectedText, protector);

    private static bool IsTaskDelivery(string scenario, string eventKey, string protectedText, IDataProtector protector)
    {
        if (scenario != MaxMessengerScenarios.Notifications) return false;
        if (eventKey.StartsWith("task:", StringComparison.Ordinal)) return true;
        return ReadTaskNotification(scenario, protectedText, protector) is not null;
    }

    internal static string? ReadTaskEventLabel(string scenario, string eventKey, int? taskId,
        string protectedText, IDataProtector protector)
    {
        if (ReadTaskNotification(scenario, protectedText, protector) is not { } notification) return null;
        var sourceKey = MaxMessageTemplateCatalog.SourceKey(notification.Payload, eventKey);
        if (sourceKey is not null && MaxTaskNotificationPresentation.TaskIdFromEventKey(sourceKey) is int sourceTaskId
            && (taskId is null || taskId == sourceTaskId))
        {
            return MaxTaskNotificationPresentation.ReadSpecificEventLabel(notification.Definition.Key, sourceTaskId, sourceKey)
                ?? notification.Definition.Label;
        }
        return notification.Definition.Label;
    }

    private static (UserNotificationTypeDefinition Definition, string Payload)? ReadTaskNotification(
        string scenario, string protectedText, IDataProtector protector)
    {
        if (scenario != MaxMessengerScenarios.Notifications) return null;
        try
        {
            var payload = protector.Unprotect(protectedText);
            var type = MaxMessageTemplateCatalog.ResolveNotificationType(payload, null);
            var definition = UserNotificationTypes.Find(type);
            return definition?.Domain == UserNotificationDomains.Task ? (definition, payload) : null;
        }
        catch (Exception exception) when (exception is CryptographicException or FormatException)
        {
            return null;
        }
    }

    internal static string NormalizeEventKey(string? value)
    {
        var normalized = value?.Trim() ?? string.Empty;
        if (normalized.Length == 0) throw new InvalidOperationException("Event key MAX обязателен.");
        return normalized.Length <= 64 ? normalized : $"sha256:{Sha256(normalized)[..57]}";
    }

    internal static string? TaskDeliveryScope(string? notificationType, string eventKey, int taskId, int? recipientId)
        => notificationType switch
        {
            UserNotificationTypes.TaskReminder when IsScheduledReminderKey(eventKey, taskId) => "task-reminder:v1",
            UserNotificationTypes.TaskCompleted when IsTaskCompletionKey(eventKey, taskId) => "task-completion:v1",
            UserNotificationTypes.TaskCancelled when TaskCancellationEventKey.ReadTransitionToken(taskId, eventKey) is not null
                => "task-cancellation:v1",
            UserNotificationTypes.TaskAssigned when IsTaskAssignmentKey(eventKey, taskId, recipientId) => "task-assignment:v1",
            UserNotificationTypes.TaskChanged when MaxTaskNotificationPresentation.TryReadDueAtChange(eventKey,
                MaxTaskNotificationPresentation.DueAtPrefix(taskId), out _, out _, out _) => "task-due-at:v1",
            UserNotificationTypes.TaskComment when MaxTaskNotificationPresentation.TryReadCommentId(eventKey, taskId, out _) => "task-comment:v1",
            _ => null,
        };

    private static bool IsTaskAssignmentKey(string eventKey, int taskId, int? recipientId)
        => eventKey == FormattableString.Invariant($"task:{taskId}:assigned")
            || (recipientId is > 0 && ReadReassignmentStamp(eventKey,
                FormattableString.Invariant($"{MaxTaskNotificationPresentation.ReassignedToPrefix(taskId)}{recipientId}:")) is not null);

    internal static DateTime? ReadReassignmentStamp(string eventKey, string prefix)
        => eventKey.StartsWith(prefix, StringComparison.Ordinal)
            && DateTime.TryParseExact(eventKey.AsSpan(prefix.Length), ReassignmentStampFormat,
                CultureInfo.InvariantCulture, DateTimeStyles.None, out var stamp)
            ? stamp : null;

    internal static bool IsScheduledReminderKey(string key, int taskId)
    {
        var parts = key.Split(':', 6);
        return parts.Length == 5 && parts[0] == "task" && parts[1] == taskId.ToString(CultureInfo.InvariantCulture)
            && parts[2] == "reminder" && (parts[3] switch
            {
                "dailyOverdue" => DateOnly.TryParseExact(parts[4], "yyyyMMdd", CultureInfo.InvariantCulture, DateTimeStyles.None, out _),
                "before7d" or "before3d" or "before1d" or "before1h" or "before15m" or "atDue" =>
                    DateTime.TryParseExact(parts[4], "yyyyMMddHHmmss", CultureInfo.InvariantCulture, DateTimeStyles.None, out _),
                _ => false
            });
    }

    internal static bool IsTaskCompletionKey(string key, int taskId)
    {
        var prefix = FormattableString.Invariant($"task:{taskId}:");
        if (!key.StartsWith(prefix, StringComparison.Ordinal)) return false;
        var kind = key.AsSpan(prefix.Length);
        return kind.Equals("completed", StringComparison.Ordinal)
            || (kind.StartsWith("status:", StringComparison.Ordinal) && kind.Length > "status:".Length);
    }

    private bool MatchesProtectedUrl(string protectedUrl, string url)
    {
        try { return string.Equals(_protector.Unprotect(protectedUrl), url, StringComparison.Ordinal); }
        catch (CryptographicException) { return false; }
    }

    internal static IQueryable<MaxOutboxMessage> PriorTaskDeliveries(PaymentContext db, int? recipientUserId,
        string eventKey, int? includeClaimedForLink = null)
        => db.MaxOutboxMessages.Where(item => item.RecipientUserId == recipientUserId
            && item.Scenario == MaxMessengerScenarios.Notifications && item.EventKey == eventKey
            && (item.Status == MaxOutboxStatuses.Sent
                || (item.Status == MaxOutboxStatuses.Processing
                    && (item.RecipientLinkId == includeClaimedForLink || item.LastErrorCode != TaskDeliveryNotStarted))
                || (item.LastErrorCode != null && AmbiguousProviderErrors.Contains(item.LastErrorCode))));

    internal static bool MatchesPreviousTaskDelivery(MaxOutboxMessage message, int taskId, string notificationType, IDataProtector protector)
    {
        if (message.TaskId is int recordedTaskId && recordedTaskId != taskId) return false;
        try
        {
            return MaxMessageTemplateCatalog.ResolveNotificationType(protector.Unprotect(message.ProtectedText), null)
                == notificationType;
        }
        catch (CryptographicException)
        {
            // The caller already matched the employee, canonical event key and delivery state.
            // The stored task ID can still corroborate the event after loss of a protection key.
            return message.TaskId == taskId;
        }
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

    private async Task<bool> IsNotificationAllowedForRecipientAsync(int userId, string notificationType, CancellationToken ct)
    {
        var preferences = await MaxNotificationRecipientPolicy.LoadAsync(db, [userId], ct);
        return preferences.TryGetValue(userId, out var recipientPreferences)
            && UserNotificationPreferenceSettings.IsChannelEnabled(recipientPreferences, notificationType, NotificationChannels.Max);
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
    private readonly IDataProtector _protector = dataProtectionProvider.CreateProtector(MaxOutboxService.ProtectorPurpose);

    private sealed record NotificationSource(
        string Type, string ObjectType, int? ObjectId, int? TaskJournalItemId, string? ChangeMetadata)
    {
        public int? TaskId => TaskJournalItemId ?? (ObjectType == "task" ? ObjectId : null);

        public bool HasConflictingTaskReference =>
            (!string.IsNullOrEmpty(ObjectType) && ObjectType != "task")
            || TaskJournalItemId is <= 0
            || (ObjectType == "task" && ObjectId is <= 0)
            || (TaskJournalItemId.HasValue && ObjectId.HasValue && TaskJournalItemId != ObjectId);
    }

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
        var processableMessages = new List<(MaxOutboxMessage Message, long RecipientId, string? NotificationType, string SourceKey, NotificationSource? Source)>();
        try
        {
            await using var leaseTransaction = await db.Database.BeginTransactionAsync(IsolationLevel.Serializable, ct);
            messages = await db.MaxOutboxMessages
                .Include(item => item.RecipientLink)
                .Where(item => (item.AttemptCount < item.MaxAttempts
                                && (item.Status == MaxOutboxStatuses.Queued || item.Status == MaxOutboxStatuses.Failed)
                                && item.NextAttemptAt <= now)
                               || (item.Status == MaxOutboxStatuses.Processing && item.UpdatedAt < stale))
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
            var sourceKeys = notificationMessages.ToDictionary(message => message.Id, ReadNotificationSourceKey);
            var eventKeys = sourceKeys.Values.OfType<string>().Distinct().ToArray();
            var notificationSources = eventKeys.Length == 0
                ? new Dictionary<(int RecipientUserId, string EventKey), NotificationSource>()
                : (await db.UserNotifications.AsNoTracking()
                    .Where(notification => notificationRecipientIds.Contains(notification.RecipientUserId)
                        && eventKeys.Contains(notification.EventKey))
                    .Select(notification => new
                    {
                        notification.RecipientUserId, notification.EventKey, notification.Type,
                        notification.ObjectType, notification.ObjectId, notification.TaskJournalItemId,
                        ChangeMetadata = notification.Type == UserNotificationTypes.TaskChanged
                            || notification.Type == UserNotificationTypes.TaskComment
                            || notification.Type == UserNotificationTypes.TaskReminder
                            || notification.Type == UserNotificationTypes.TaskAssigned
                            || notification.Type == UserNotificationTypes.TaskApprovalOverdue
                            || notification.Type == UserNotificationTypes.TaskApproved
                            || notification.Type == UserNotificationTypes.TaskRevisionRequested ? notification.MetadataJson : null,
                    })
                    .ToListAsync(ct))
                    .GroupBy(notification => (notification.RecipientUserId, notification.EventKey))
                    .ToDictionary(group => group.Key, group =>
                    {
                        var source = group.First();
                        return new NotificationSource(
                            source.Type, source.ObjectType, source.ObjectId, source.TaskJournalItemId, source.ChangeMetadata);
                    });
            var localDayStart = DateTime.SpecifyKind(localNow.Date, DateTimeKind.Unspecified);
            var dayStartUtc = TimeZoneInfo.ConvertTimeToUtc(localDayStart, timeZone);
            var dayEndUtc = TimeZoneInfo.ConvertTimeToUtc(localDayStart.AddDays(1), timeZone);
            var linkIds = messages.Select(message => message.RecipientLinkId).Distinct().ToArray();
            var leasedIds = messages.Select(message => message.Id).ToArray();
            var uncertainTaskIds = messages.Where(message =>
                    MaxOutboxService.HasUnconfirmedDelivery(message.Scenario, message.EventKey, message.ProtectedText,
                        message.LastErrorCode, _protector)
                    || (message.Status == MaxOutboxStatuses.Processing
                        && message.LastErrorCode != MaxOutboxService.TaskDeliveryNotStarted
                        && MaxOutboxService.IsTaskDelivery(message, _protector)))
                .Select(message => message.Id).ToHashSet();
            var uncertainQuotaIds = uncertainTaskIds.ToArray();
            // Одна агрегатная выборка на порцию. Processing резервирует место до
            // ответа провайдера, включая отправки другого worker через полночь.
            // Попытки с неизвестным исходом резервируются до обработки всей порции.
            var dailyUsage = new Dictionary<int, (int Used, int ProvisionalTasks)>();
            if (!quietHoursActive && linkIds.Length > 0)
            {
                var usage = await db.MaxOutboxMessages.AsNoTracking()
                    .Where(item => linkIds.Contains(item.RecipientLinkId)
                        && ((item.SentAt >= dayStartUtc && item.SentAt < dayEndUtc)
                            || (item.Status == MaxOutboxStatuses.Processing
                                && (!leasedIds.Contains(item.Id) || (item.AttemptCount >= item.MaxAttempts
                                    && item.LastErrorCode != MaxOutboxService.TaskDeliveryNotStarted)))
                            || uncertainQuotaIds.Contains(item.Id)
                            || (item.Status == MaxOutboxStatuses.Failed && item.LastErrorCode == MaxOutboxService.UnknownDeliveryError
                                && item.UpdatedAt >= dayStartUtc && item.UpdatedAt < dayEndUtc)))
                    .GroupBy(item => item.RecipientLinkId)
                    .Select(group => new
                    {
                        LinkId = group.Key,
                        Count = group.Count(),
                        ProvisionalTasks = group.Count(item => item.Status == MaxOutboxStatuses.Processing
                            && item.LastErrorCode == MaxOutboxService.TaskDeliveryNotStarted),
                    })
                    .ToListAsync(ct);
                foreach (var item in usage)
                    dailyUsage[item.LinkId] = (item.Count, item.ProvisionalTasks);
            }
            foreach (var message in messages)
            {
                if (uncertainTaskIds.Contains(message.Id))
                {
                    MarkFailed(message, MaxOutboxService.UnknownDeliveryError, false, now);
                    message.UpdatedAt = now;
                    continue;
                }

                if (message.Status == MaxOutboxStatuses.Processing && message.LastErrorCode == MaxOutboxService.TaskDeliveryNotStarted)
                {
                    message.AttemptCount = Math.Max(0, message.AttemptCount - 1);
                    message.LastErrorCode = null;
                }

                if (message.Status == MaxOutboxStatuses.Processing && message.AttemptCount >= message.MaxAttempts)
                {
                    // Последняя попытка могла дойти до провайдера до обрыва worker.
                    // Не повторяем её и сохраняем резерв только на сутки восстановления.
                    MarkFailed(message, MaxOutboxService.UnknownDeliveryError, false, now);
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
                NotificationSource? source = null;
                var sourceEventKey = message.EventKey;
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
                        var originalSourceKey = MaxMessageTemplateCatalog.SourceKey(payload, message.EventKey);
                        if (originalSourceKey is not null)
                            notificationSources.TryGetValue((userId, originalSourceKey), out source);
                        var notificationType = MaxMessageTemplateCatalog.ResolveNotificationType(payload, source?.Type);
                        if (notificationType is null
                            || !UserNotificationPreferenceSettings.IsChannelEnabled(preferences, notificationType, NotificationChannels.Max))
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
                        if (originalSourceKey is null && message.TaskId.HasValue
                            && (IsTaskDeadlineChangeNotification(notificationType)
                                || notificationType is UserNotificationTypes.TaskAssigned or UserNotificationTypes.TaskCompleted
                                or UserNotificationTypes.TaskReminder or UserNotificationTypes.TaskApprovalRequested
                                or UserNotificationTypes.TaskApprovalOverdue or UserNotificationTypes.TaskApproved
                                or UserNotificationTypes.TaskRevisionRequested or UserNotificationTypes.TaskCancelled))
                        {
                            message.Status = MaxOutboxStatuses.Cancelled;
                            message.LastErrorCode = "task-source-unresolved";
                            message.UpdatedAt = now;
                            continue;
                        }
                        sourceEventKey = originalSourceKey ?? message.EventKey;
                        if (CaseCourtLegacyKey.IsCandidate(sourceEventKey) && (message.Status == MaxOutboxStatuses.Processing
                            || message.LastErrorCode is MaxOutboxService.UnknownDeliveryError or "provider-timeout"))
                        {
                            MarkFailed(message, MaxOutboxService.UnknownDeliveryError, false, now);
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

                var (used, provisionalTasks) = dailyUsage.GetValueOrDefault(message.RecipientLinkId);
                if (used >= settings.DailyLimitPerRecipient)
                {
                    message.Status = MaxOutboxStatuses.Queued;
                    var nextQuotaDay = MaxOutboxService.NextQuotaDayUtc(localNow, settings, timeZone);
                    // Task claims that have not reached MAX may be cancelled without using a slot.
                    var nextPoll = now.AddMinutes(1);
                    message.NextAttemptAt = used - provisionalTasks < settings.DailyLimitPerRecipient && nextPoll < nextQuotaDay
                        ? nextPoll : nextQuotaDay;
                    message.UpdatedAt = now;
                    continue;
                }
                message.Status = MaxOutboxStatuses.Processing;
                var isTask = UserNotificationDomains.Resolve(resolvedNotificationType) == UserNotificationDomains.Task;
                if (isTask)
                    message.LastErrorCode = MaxOutboxService.TaskDeliveryNotStarted;
                dailyUsage[message.RecipientLinkId] = (used + 1, isTask ? provisionalTasks + 1 : provisionalTasks);
                message.AttemptCount++;
                message.UpdatedAt = now;
                processableMessages.Add((message, recipientId, resolvedNotificationType, sourceEventKey, source));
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

        foreach (var (message, recipientId, notificationType, sourceEventKey, source) in processableMessages)
        {
            var taskDeliveryStarted = false;
            try
            {
                int? validatedTaskId = null;
                if (lastSendByRecipient.TryGetValue(recipientId, out var lastSend))
                {
                    var remaining = TimeSpan.FromMilliseconds(500) - (timeProvider.GetUtcNow().UtcDateTime - lastSend);
                    if (remaining > TimeSpan.Zero) await Task.Delay(remaining, ct);
                }
                var text = notificationType is null ? _protector.Unprotect(message.ProtectedText)
                    : MaxMessageTemplateCatalog.RenderNotification(notificationType);
                var actionUrl = string.IsNullOrWhiteSpace(message.ProtectedActionUrl)
                    ? null
                    : new Uri(_protector.Unprotect(message.ProtectedActionUrl));
                // Порция могла ждать провайдера: запрет, отвязку и доступ проверяем
                // свежими запросами после ожидания, а не по отслеживаемым сущностям.
                if (await ReadRecipientCancellationAsync(message, recipientId, notificationType, ct) is { } recipientCancellation)
                {
                    await CancelAsync(message, recipientCancellation, ct);
                    continue;
                }
                if (notificationType is not null)
                {
                    if (UserNotificationDomains.Resolve(notificationType) == UserNotificationDomains.Task)
                    {
                        var frontend = MaxTaskNotificationPresentation.FrontendUri(configuration);
                        var keyTaskId = MaxTaskNotificationPresentation.TaskIdFromEventKey(sourceEventKey);
                        var sourceTaskId = source?.TaskId;
                        var expectedTaskId = message.TaskId ?? keyTaskId ?? sourceTaskId;
                        var hasTaskLink = MaxTaskNotificationPresentation.TryTaskId(actionUrl, frontend, out var linkedTaskId);
                        if (source is { HasConflictingTaskReference: true }
                            || (expectedTaskId is int expected
                                && ((keyTaskId.HasValue && keyTaskId != expected)
                                    || (sourceTaskId.HasValue && sourceTaskId != expected)
                                    || (hasTaskLink && linkedTaskId != expected))))
                        {
                            await CancelAsync(message, "task-link-invalid", ct);
                            continue;
                        }
                        // Older rows could use the CRM home page even with a known task event.
                        // Rebuild only the link to the verified task on the configured CRM origin.
                        if (!hasTaskLink && message.TaskId is null && expectedTaskId is int legacyTaskId && frontend is not null
                            && actionUrl?.AbsoluteUri == frontend.AbsoluteUri
                            && (IsTaskDeadlineChangeNotification(notificationType)
                                || notificationType is UserNotificationTypes.TaskAssigned or UserNotificationTypes.TaskChanged
                                or UserNotificationTypes.TaskComment or UserNotificationTypes.TaskScheduleConflict))
                        {
                            actionUrl = MaxTaskNotificationPresentation.TaskUri(frontend, legacyTaskId);
                            hasTaskLink = true;
                        }
                        if (message.TaskId.HasValue && !hasTaskLink)
                        {
                            await CancelAsync(message, "task-link-invalid", ct);
                            continue;
                        }
                        if (notificationType == UserNotificationTypes.TaskReminder
                            && !hasTaskLink)
                        {
                            await CancelAsync(message, "task-reminder-link-invalid", ct);
                            continue;
                        }
                        if ((IsTaskDeadlineChangeNotification(notificationType) || notificationType is UserNotificationTypes.TaskChanged
                                or UserNotificationTypes.TaskApprovalRequested or UserNotificationTypes.TaskApprovalOverdue
                                or UserNotificationTypes.TaskApproved or UserNotificationTypes.TaskRevisionRequested)
                            && !hasTaskLink)
                        {
                            await CancelAsync(message, "task-link-invalid", ct);
                            continue;
                        }
                        if (notificationType == UserNotificationTypes.TaskCompleted
                            && sourceEventKey.StartsWith("task:", StringComparison.Ordinal)
                            && !hasTaskLink)
                        {
                            await CancelAsync(message, "task-completion-link-invalid", ct);
                            continue;
                        }
                        if (!hasTaskLink)
                        {
                            var hasTaskReference = expectedTaskId.HasValue
                                || actionUrl?.AbsolutePath.StartsWith("/tasks", StringComparison.OrdinalIgnoreCase) == true;
                            await CancelAsync(message, hasTaskReference ? "task-link-invalid" : "task-source-unresolved", ct);
                            continue;
                        }
                        var taskId = expectedTaskId ?? linkedTaskId;
                        var current = await ReadCurrentTaskNotificationAsync(taskId, message.RecipientUserId!.Value,
                            notificationType, sourceEventKey, source, ct);
                        if (current.CancellationCode is { } cancellationCode)
                        {
                            await CancelAsync(message, cancellationCode, ct);
                            continue;
                        }
                        validatedTaskId = taskId;
                        text = MaxTaskNotificationPresentation.Render(current.Title!, notificationType, actionUrl!, taskId, sourceEventKey,
                            source?.TaskId == taskId ? source?.ChangeMetadata : null, current.Reminder);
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
                if (text.Length > MaxApiClient.MaxTextLength)
                {
                    await CancelAsync(message, "message-too-long", ct);
                    continue;
                }
                if (UserNotificationDomains.Resolve(notificationType) == UserNotificationDomains.Task)
                {
                    // Отдельно фиксируем начало запроса. Ожидавшие своей очереди записи можно восстановить.
                    var startedAt = timeProvider.GetUtcNow().UtcDateTime;
                    var deduplicatedTaskId = validatedTaskId is int validatedId
                        && (notificationType == UserNotificationTypes.TaskReminder
                            || MaxOutboxService.TaskDeliveryScope(notificationType, sourceEventKey, validatedId, message.RecipientUserId) is not null)
                        ? validatedTaskId : null;
                    if (!await TryStartTaskDeliveryAsync(message, deduplicatedTaskId, notificationType!, startedAt, ct)) continue;
                    var entry = db.Entry(message);
                    var updatedAt = entry.Property(item => item.UpdatedAt);
                    updatedAt.OriginalValue = updatedAt.CurrentValue = startedAt;
                    updatedAt.IsModified = false;
                    var errorCode = entry.Property(item => item.LastErrorCode);
                    errorCode.OriginalValue = errorCode.CurrentValue = MaxOutboxService.UnknownDeliveryError;
                    errorCode.IsModified = false;
                    if (validatedTaskId is int currentTaskId)
                    {
                        // The lease write can wait behind another transaction. Recheck the task
                        // and rebuild its text after the write, immediately before calling MAX.
                        if (await ReadRecipientCancellationAsync(message, recipientId, notificationType, ct) is { } lateRecipientCancellation)
                        {
                            await CancelAsync(message, lateRecipientCancellation, ct);
                            continue;
                        }
                        var current = await ReadCurrentTaskNotificationAsync(currentTaskId, message.RecipientUserId!.Value,
                            notificationType!, sourceEventKey, source, ct);
                        if (current.CancellationCode is { } cancellationCode)
                        {
                            await CancelAsync(message, cancellationCode, ct);
                            continue;
                        }
                        text = MaxTaskNotificationPresentation.Render(current.Title!, notificationType!, actionUrl!, currentTaskId, sourceEventKey,
                            source?.TaskId == currentTaskId ? source?.ChangeMetadata : null, current.Reminder);
                        if (text.Length > MaxApiClient.MaxTextLength)
                        {
                            await CancelAsync(message, "message-too-long", ct);
                            continue;
                        }
                    }
                    taskDeliveryStarted = true;
                }
                var result = await apiClient.SendTextAsync(
                    recipientId, text, settings.BotToken, message.ActionText, actionUrl, ct);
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
                    var code = result.ErrorCode ?? "provider-error";
                    if (taskDeliveryStarted && MaxOutboxService.HasAmbiguousProviderError(code))
                        MarkFailed(message, MaxOutboxService.UnknownDeliveryError, false, now);
                    else
                        MarkFailed(message, code, result.IsTransient, now);
                }
            }
            catch (Exception error) when (taskDeliveryStarted && !ct.IsCancellationRequested
                && error is OperationCanceledException or HttpRequestException or IOException)
            {
                MarkFailed(message, MaxOutboxService.UnknownDeliveryError, false, now);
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

    private async Task<bool> TryStartTaskDeliveryAsync(MaxOutboxMessage message, int? deduplicatedTaskId,
        string notificationType, DateTime startedAt, CancellationToken ct)
    {
        var claimed = db.MaxOutboxMessages.Where(item => item.Id == message.Id
            && item.Status == MaxOutboxStatuses.Processing && item.AttemptCount == message.AttemptCount
            && item.UpdatedAt == message.UpdatedAt && item.LastErrorCode == MaxOutboxService.TaskDeliveryNotStarted);
        // The history read and start marker must commit together when two workers own different rows.
        try
        {
            await using var transaction = deduplicatedTaskId.HasValue
                ? await db.Database.BeginTransactionAsync(IsolationLevel.Serializable, ct) : null;
            var duplicate = false;
            if (deduplicatedTaskId is int taskId)
            {
                var previous = await MaxOutboxService.PriorTaskDeliveries(db, message.RecipientUserId, message.EventKey)
                    .AsNoTracking().Where(item => item.Id != message.Id).ToListAsync(ct);
                duplicate = previous.Any(item => MaxOutboxService.MatchesPreviousTaskDelivery(item, taskId, notificationType, _protector));
            }
            var duplicateCode = notificationType switch
            {
                UserNotificationTypes.TaskReminder => MaxOutboxService.DuplicateTaskReminder,
                UserNotificationTypes.TaskCancelled => MaxOutboxService.DuplicateTaskCancellation,
                UserNotificationTypes.TaskAssigned => MaxOutboxService.DuplicateTaskAssignment,
                UserNotificationTypes.TaskChanged => MaxOutboxService.DuplicateTaskDueAtChange,
                UserNotificationTypes.TaskComment => MaxOutboxService.DuplicateTaskComment,
                _ => MaxOutboxService.DuplicateTaskCompletion,
            };
            var updated = await claimed.ExecuteUpdateAsync(set => set
                .SetProperty(item => item.Status, duplicate ? MaxOutboxStatuses.Cancelled : MaxOutboxStatuses.Processing)
                .SetProperty(item => item.LastErrorCode, duplicate ? duplicateCode : MaxOutboxService.UnknownDeliveryError)
                .SetProperty(item => item.UpdatedAt, startedAt), ct);
            if (transaction is not null) await transaction.CommitAsync(ct);
            return updated != 0 && !duplicate;
        }
        catch (Exception error) when (FinancialConcurrencyGuard.IsSerializationFailure(error))
        {
            // The unstarted claim remains recoverable. Never send without a committed start marker.
            return false;
        }
    }

    private async Task<string?> ReadRecipientCancellationAsync(MaxOutboxMessage message, long recipientId,
        string? notificationType, CancellationToken ct)
    {
        var portalAccountId = message.RecipientLink.ClientPortalAccountId;
        var conflictingOwner = await db.MaxRecipientLinks.AsNoTracking()
            .Where(link => link.Id == message.RecipientLinkId
                && link.Status == MaxRecipientLinkStatuses.Verified && link.MaxUserId == recipientId
                && link.UserId == message.RecipientUserId && link.ClientPortalAccountId == portalAccountId)
            .Select(link => (bool?)db.MaxRecipientLinks.Any(other => other.MaxUserId == recipientId
                && other.Status == MaxRecipientLinkStatuses.Verified
                && (other.UserId != link.UserId || other.ClientPortalAccountId != link.ClientPortalAccountId)))
            .SingleOrDefaultAsync(ct);
        if (conflictingOwner is null) return "recipient-unlinked";
        if (conflictingOwner is true) return "recipient-link-conflict";
        if (notificationType is null) return null;

        var userId = message.RecipientUserId!.Value;
        var current = await MaxNotificationRecipientPolicy.LoadAsync(db, [userId], ct);
        return current.TryGetValue(userId, out var preference)
            && UserNotificationPreferenceSettings.IsChannelEnabled(preference, notificationType, NotificationChannels.Max)
            ? null : "recipient-preference-disabled";
    }

    private async Task<(string? Title, string? Reminder, string? CancellationCode)> ReadCurrentTaskNotificationAsync(
        int taskId, int recipientId, string notificationType, string eventKey, NotificationSource? source, CancellationToken ct)
    {
        var tasks = await ReadVisibleTasksAsync(recipientId, ct);
        if (tasks is null)
        {
            // Keep the existing event-specific cancellation codes for notifications other than reminders.
            return (null, null, TaskDeliveryCancellationCode(notificationType));
        }

        var metadata = source is not null && source.TaskId == taskId && source.Type == notificationType
            ? source.ChangeMetadata : null;
        if (notificationType == UserNotificationTypes.TaskReminder)
        {
            return await TaskReminderDeliveryGuard.ReadCurrentMaxReminderAsync(db, tasks, taskId, recipientId,
                eventKey, metadata, timeProvider, ct);
        }

        var isDueAtChange = notificationType == UserNotificationTypes.TaskChanged
            && eventKey.StartsWith(MaxTaskNotificationPresentation.DueAtPrefix(taskId), StringComparison.Ordinal);
        // Read the notice history before the state query, so changes made during the lookup
        // are visible when checking the current task and recipient.
        var reassignmentReplaced = await HasNewerReassignmentNoticeAsync(taskId, recipientId, notificationType, eventKey, ct);
        var dueAtReplaced = isDueAtChange && await HasNewerDueAtNoticeAsync(taskId, recipientId, eventKey, ct);
        var title = notificationType switch
        {
            UserNotificationTypes.TaskCompleted => await ReadCurrentCompletionTitleAsync(tasks, taskId, recipientId, eventKey, ct),
            UserNotificationTypes.TaskCancelled => await ReadCurrentCancellationTitleAsync(tasks, taskId, recipientId, eventKey, ct),
            UserNotificationTypes.TaskAssigned => await ReadCurrentAssignmentTitleAsync(tasks, taskId, recipientId, eventKey, metadata, ct),
            UserNotificationTypes.TaskChanged or UserNotificationTypes.TaskComment =>
                await ReadCurrentDiscussionTitleAsync(tasks, taskId, recipientId, notificationType, eventKey, metadata, ct),
            UserNotificationTypes.TaskApprovalRequested or UserNotificationTypes.TaskApprovalOverdue =>
                await ReadCurrentApprovalTitleAsync(tasks, taskId, recipientId, notificationType, eventKey, metadata, ct),
            UserNotificationTypes.TaskApproved or UserNotificationTypes.TaskRevisionRequested =>
                await ReadCurrentApprovalDecisionTitleAsync(tasks, taskId, recipientId, notificationType, eventKey, metadata, ct),
            UserNotificationTypes.TaskDeadlineChangeRequested =>
                await ReadCurrentDeadlineChangeRequestTitleAsync(tasks, taskId, recipientId, eventKey, ct),
            UserNotificationTypes.TaskDeadlineChangeApproved or UserNotificationTypes.TaskDeadlineChangeRejected =>
                await ReadCurrentDeadlineChangeDecisionTitleAsync(tasks, taskId, recipientId, notificationType, eventKey, ct),
            UserNotificationTypes.TaskScheduleConflict =>
                await ReadCurrentScheduleConflictTitleAsync(tasks, taskId, recipientId, eventKey, ct),
            _ => null,
        };
        var cancellationCode = notificationType switch
        {
            UserNotificationTypes.TaskChanged when isDueAtChange
                => "task-due-at-no-longer-current",
            UserNotificationTypes.TaskChanged when eventKey.StartsWith(MaxTaskNotificationPresentation.ReassignedFromPrefix(taskId), StringComparison.Ordinal)
                => "task-removal-no-longer-current",
            _ => TaskDeliveryCancellationCode(notificationType),
        };
        if (title is not null && reassignmentReplaced)
            return (null, null, "task-reassignment-replaced");

        return title is null || dueAtReplaced ? (null, null, cancellationCode) : (title, null, null);
    }

    private async Task<bool> HasNewerDueAtNoticeAsync(int taskId, int recipientId, string eventKey, CancellationToken ct)
    {
        var prefix = MaxTaskNotificationPresentation.DueAtPrefix(taskId);
        if (!MaxTaskNotificationPresentation.TryReadDueAtChange(eventKey, prefix, out _, out _, out var version))
            return false;

        var otherKeys = db.UserNotifications.AsNoTracking()
            .Where(item => item.RecipientUserId == recipientId && item.Type == UserNotificationTypes.TaskChanged
                && item.ObjectType == "task" && item.ObjectId == taskId
                && (!item.TaskJournalItemId.HasValue || item.TaskJournalItemId == taskId)
                && item.EventKey.StartsWith(prefix) && item.EventKey != eventKey)
            .Select(item => item.EventKey);
        await foreach (var other in otherKeys.AsAsyncEnumerable().WithCancellation(ct))
        {
            if (MaxTaskNotificationPresentation.TryReadDueAtChange(other, prefix, out _, out _, out var otherVersion)
                && otherVersion > version)
                return true;
        }
        return false;
    }

    private async Task<bool> HasNewerReassignmentNoticeAsync(int taskId, int recipientId, string notificationType,
        string eventKey, CancellationToken ct)
    {
        if (notificationType is not (UserNotificationTypes.TaskAssigned or UserNotificationTypes.TaskChanged)) return false;

        var assigned = ReassignmentRecipientPrefix(MaxTaskNotificationPresentation.ReassignedToPrefix(taskId), recipientId);
        var removed = ReassignmentRecipientPrefix(MaxTaskNotificationPresentation.ReassignedFromPrefix(taskId), recipientId);
        var observed = ReassignmentRecipientPrefix(MaxTaskNotificationPresentation.ReassignedObserverPrefix(taskId), recipientId);
        var initialAssignment = notificationType == UserNotificationTypes.TaskAssigned
            && eventKey == FormattableString.Invariant($"task:{taskId}:assigned");
        var original = ReadReassignmentStamp(eventKey, notificationType, assigned, removed, observed);
        if (!initialAssignment && original is null) return false;

        // A later assignment to the same recipient replaces the initial "new task" message.
        // A notice to an observer does not replace that initial message.
        var stampLength = MaxOutboxService.ReassignmentStampFormat.Length;
        var stamp = original.HasValue ? eventKey[^stampLength..] : null;
        var laterNotices = db.UserNotifications.AsNoTracking()
            .Where(item => item.RecipientUserId == recipientId && item.ObjectType == "task" && item.ObjectId == taskId
                && (!item.TaskJournalItemId.HasValue || item.TaskJournalItemId == taskId)
                && ((item.Type == UserNotificationTypes.TaskAssigned && item.EventKey.StartsWith(assigned)
                        && item.EventKey.Length == assigned.Length + stampLength)
                    || (!initialAssignment && item.Type == UserNotificationTypes.TaskChanged
                        && ((item.EventKey.StartsWith(removed) && item.EventKey.Length == removed.Length + stampLength)
                            || (item.EventKey.StartsWith(observed) && item.EventKey.Length == observed.Length + stampLength))))
                && (stamp == null || string.Compare(item.EventKey.Substring(item.EventKey.Length - stampLength), stamp) > 0))
            .Select(item => new { item.EventKey, item.Type });
        await foreach (var notice in laterNotices.AsAsyncEnumerable().WithCancellation(ct))
        {
            var replacement = ReadReassignmentStamp(notice.EventKey, notice.Type, assigned, removed, observed);
            if (replacement.HasValue && (initialAssignment || replacement > original))
                return true;
        }
        return false;
    }

    private static string ReassignmentRecipientPrefix(string prefix, int recipientId)
        => FormattableString.Invariant($"{prefix}{recipientId}:");

    private static DateTime? ReadReassignmentStamp(string eventKey, string type, string assigned, string removed, string observed)
        => type == UserNotificationTypes.TaskAssigned
            ? MaxOutboxService.ReadReassignmentStamp(eventKey, assigned)
            : MaxOutboxService.ReadReassignmentStamp(eventKey, removed) ?? MaxOutboxService.ReadReassignmentStamp(eventKey, observed);

    private static string TaskDeliveryCancellationCode(string notificationType) => notificationType switch
    {
        UserNotificationTypes.TaskCompleted => "task-completion-no-longer-current",
        UserNotificationTypes.TaskCancelled => "task-cancellation-no-longer-current",
        UserNotificationTypes.TaskAssigned => "task-assignment-no-longer-current",
        UserNotificationTypes.TaskChanged => "task-change-no-longer-current",
        UserNotificationTypes.TaskComment => "task-discussion-no-longer-current",
        UserNotificationTypes.TaskApprovalRequested or UserNotificationTypes.TaskApprovalOverdue => "task-approval-no-longer-current",
        UserNotificationTypes.TaskApproved or UserNotificationTypes.TaskRevisionRequested => "task-approval-decision-no-longer-current",
        UserNotificationTypes.TaskDeadlineChangeRequested => "task-deadline-request-no-longer-current",
        UserNotificationTypes.TaskDeadlineChangeApproved or UserNotificationTypes.TaskDeadlineChangeRejected => "task-deadline-decision-no-longer-current",
        UserNotificationTypes.TaskScheduleConflict => "task-schedule-conflict-no-longer-current",
        _ => "task-access-revoked",
    };

    private async Task<IQueryable<TaskJournalItem>?> ReadVisibleTasksAsync(int userId, CancellationToken ct)
    {
        var principal = new ClaimsPrincipal(new ClaimsIdentity(
            [new Claim(ClaimTypes.NameIdentifier, userId.ToString(System.Globalization.CultureInfo.InvariantCulture))], "MAX"));
        var access = await db.ResolveSectionAccessAsync(principal, RolePermissionCatalog.Tasks, ct, requireApprovedUser: true);
        return access?.Permission?.CanView == true
            ? db.TaskJournalItems.AsNoTracking().ApplyTaskVisibility(access.Visibility, db)
            : null;
    }

    private string? ReadNotificationSourceKey(MaxOutboxMessage message)
    {
        if (!message.EventKey.StartsWith("sha256:", StringComparison.Ordinal)) return message.EventKey;
        try
        {
            return MaxMessageTemplateCatalog.SourceKey(_protector.Unprotect(message.ProtectedText), message.EventKey);
        }
        catch (CryptographicException)
        {
            // The normal payload check records the failure when this item is processed.
            return null;
        }
    }

    private static Task<string?> ReadCurrentAssignmentTitleAsync(IQueryable<TaskJournalItem> visibleTasks, int taskId,
        int recipientId, string eventKey, string? metadata, CancellationToken ct)
    {
        var tasks = visibleTasks.Where(task => task.Id == taskId);
        if (eventKey.StartsWith("task:", StringComparison.Ordinal)
            && eventKey.Contains(":reassigned-to:", StringComparison.Ordinal))
        {
            var expectedPrefix = FormattableString.Invariant($"{MaxTaskNotificationPresentation.ReassignedToPrefix(taskId)}{recipientId}:");
            if (MaxOutboxService.ReadReassignmentStamp(eventKey, expectedPrefix) is null) return Task.FromResult<string?>(null);
            tasks = tasks.ForCurrentAssignee(recipientId);
        }
        else
        {
            var (_, _, _, originalAssigneeId, recipientWasAssignee, _, _) = ReadTaskChangeContext(metadata);
            // Initial creation also informs participants who were never assigned the task.
            tasks = (recipientWasAssignee ?? (originalAssigneeId == recipientId))
                ? tasks.ForCurrentAssignee(recipientId)
                : ForTaskParticipants(tasks.WhereOpenForTaskNotification(), recipientId);
        }
        return tasks.Select(task => task.Title).SingleOrDefaultAsync(ct);
    }

    private Task<string?> ReadCurrentDiscussionTitleAsync(IQueryable<TaskJournalItem> visibleTasks, int taskId, int recipientId,
        string notificationType, string eventKey, string? changeMetadata, CancellationToken ct)
    {
        var tasks = visibleTasks.Where(task => task.Id == taskId);
        if (notificationType == UserNotificationTypes.TaskChanged)
        {
            var (explicitRecipient, transitionToken, assigneeRecorded, recordedAssigneeId, _, authorRecorded, recordedAuthorId)
                = ReadTaskChangeContext(changeMetadata);
            tasks = tasks.WhereOpenForTaskNotification();
            if (transitionToken is not null)
                tasks = tasks.Where(task => task.StatusTransitionToken == transitionToken);

            var reassignmentPrefix = MaxTaskNotificationPresentation.ReassignedFromPrefix(taskId);
            if (eventKey.StartsWith(reassignmentPrefix, StringComparison.Ordinal))
            {
                var formerAssigneePrefix = FormattableString.Invariant($"{reassignmentPrefix}{recipientId}:");
                if (MaxOutboxService.ReadReassignmentStamp(eventKey, formerAssigneePrefix) is null)
                    return Task.FromResult<string?>(null);

                tasks = tasks.Where(task => task.AssigneeUserId != recipientId
                    && !task.Participants.Any(participant => participant.UserId == recipientId && participant.Role.ToLower() == "assignee"));
            }
            else if (eventKey.StartsWith(MaxTaskNotificationPresentation.ReassignedObserverPrefix(taskId), StringComparison.Ordinal))
            {
                var observerPrefix = ReassignmentRecipientPrefix(MaxTaskNotificationPresentation.ReassignedObserverPrefix(taskId), recipientId);
                if (MaxOutboxService.ReadReassignmentStamp(eventKey, observerPrefix) is null)
                    return Task.FromResult<string?>(null);

                tasks = ForTaskParticipants(tasks, recipientId);
                if (assigneeRecorded)
                    tasks = tasks.Where(task => task.AssigneeUserId == recordedAssigneeId);
            }
            // The former author is included for an author change, even when no longer a participant.
            // Send that event only while the replacement author is still current.
            else if (explicitRecipient && authorRecorded)
                tasks = tasks.Where(task => task.AuthorUserId == recordedAuthorId);
            else if (!explicitRecipient)
                tasks = ForTaskParticipants(tasks, recipientId);

            var dueAtPrefix = MaxTaskNotificationPresentation.DueAtPrefix(taskId);
            if (eventKey.StartsWith(dueAtPrefix, StringComparison.Ordinal))
            {
                if (!MaxTaskNotificationPresentation.TryReadDueAtChange(eventKey, dueAtPrefix, out var dueAt, out var precision, out _))
                    return Task.FromResult<string?>(null);

                tasks = tasks.Where(task => task.DueAt >= dueAt);
                if (dueAt.Ticks <= DateTime.MaxValue.Ticks - precision)
                {
                    var nextStamp = dueAt.AddTicks(precision);
                    tasks = tasks.Where(task => task.DueAt < nextStamp);
                }
            }
        }
        else
        {
            if (!MaxTaskNotificationPresentation.TryReadCommentId(eventKey, taskId, out var commentId))
                return Task.FromResult<string?>(null);

            var transitionToken = ReadTaskChangeContext(changeMetadata).TransitionToken;
            tasks = ForTaskParticipants(tasks.WhereOpenForTaskNotification(transitionToken), recipientId)
                .Where(task => db.TaskJournalComments.Any(comment => comment.Id == commentId
                    && comment.TaskJournalItemId == task.Id && comment.ExternalDeletedAt == null
                    && (comment.AuthorUserId == null || comment.AuthorUserId != recipientId)));
        }
        return tasks.Select(task => task.Title).SingleOrDefaultAsync(ct);
    }

    private async Task<string?> ReadCurrentApprovalTitleAsync(IQueryable<TaskJournalItem> visibleTasks, int taskId, int recipientId,
        string notificationType, string eventKey, string? metadata, CancellationToken ct)
    {
        var zone = notificationType == UserNotificationTypes.TaskApprovalOverdue
            ? await CalendarTimeZoneHelper.ResolveUserTimeZoneAsync(db, recipientId, ct)
            : null;
        var current = await visibleTasks.Where(task => task.Id == taskId
                && (task.Status.ToLower() == "onapproval" || task.Status.ToLower() == "overdueapproval"))
            .Select(task => new
            {
                task.Title, task.StatusTransitionToken, task.ApprovalDueAt, task.ChannelsJson,
                IsParticipant = task.AuthorUserId == recipientId || task.AssigneeUserId == recipientId
                    || task.Participants.Any(participant => participant.UserId == recipientId && participant.Role.ToLower() != "approver"),
                Approver = task.Participants.Where(participant => participant.Role.ToLower() == "approver"
                        && participant.ApprovalStatus.ToLower() != "approved")
                    .OrderBy(participant => participant.SortOrder).ThenBy(participant => participant.Id)
                    .Select(participant => new { participant.Id, participant.UserId }).FirstOrDefault(),
                RequestedStageId = db.TaskStatusNotificationOutboxes.Where(row => row.EventKey == eventKey
                        && row.TaskJournalItemId == task.Id && row.EventType == "approval"
                        && row.StatusTransitionToken == task.StatusTransitionToken)
                    .Select(row => row.ApprovalParticipantId).FirstOrDefault(),
            }).SingleOrDefaultAsync(ct);
        if (current?.Approver is not { } approver || (!current.IsParticipant && approver.UserId != recipientId))
            return null;

        if (zone is not null)
        {
            var nowUtc = timeProvider.GetUtcNow().UtcDateTime;
            if (current.ApprovalDueAt is not { } due || due > nowUtc || metadata is null
                || !TaskReminderDeliveryGuard.HasInAppChannel(current.ChannelsJson)) return null;
            var day = CalendarTimeZoneHelper.ToUserLocal(nowUtc, zone).ToString("yyyyMMdd", CultureInfo.InvariantCulture);
            if (eventKey != FormattableString.Invariant($"task:{taskId}:approval-overdue:{day}")) return null;
            try
            {
                using var document = JsonDocument.Parse(metadata);
                var root = document.RootElement;
                return root.ValueKind == JsonValueKind.Object
                    && root.TryGetProperty("currentApproverId", out var stage) && stage.ValueKind == JsonValueKind.Number
                    && stage.TryGetInt32(out var stageId) && stageId == approver.Id
                    && MatchesApprovalReminderApprover(root, approver.UserId)
                    && root.TryGetProperty("approvalDueAt", out var deadline) && deadline.ValueKind == JsonValueKind.String
                    && DateTimeOffset.TryParse(deadline.GetString(), CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal,
                        out var originalDue) && originalDue.UtcDateTime == due
                    && (!root.TryGetProperty("statusTransitionToken", out var token)
                        || (token.ValueKind == JsonValueKind.String && token.GetString() == current.StatusTransitionToken))
                    ? current.Title : null;
            }
            catch (JsonException)
            {
                return null;
            }
        }

        var legacyPrefix = FormattableString.Invariant($"task:{taskId}:approval-request:{approver.Id}:");
        return current.RequestedStageId == approver.Id || eventKey.StartsWith(legacyPrefix, StringComparison.Ordinal)
            ? current.Title : null;
    }

    private static bool MatchesApprovalReminderApprover(JsonElement metadata, int? currentApproverUserId)
    {
        if (!metadata.TryGetProperty("currentApproverUserId", out var user)) return true;

        return user.ValueKind switch
        {
            JsonValueKind.Null => currentApproverUserId is null,
            JsonValueKind.Number => user.TryGetInt32(out var userId) && userId == currentApproverUserId,
            _ => false,
        };
    }

    private static IQueryable<TaskJournalItem> ForTaskParticipants(IQueryable<TaskJournalItem> tasks, int recipientId)
        => tasks.Where(task => task.AuthorUserId == recipientId || task.AssigneeUserId == recipientId
            || task.Participants.Any(participant => participant.UserId == recipientId));

    private async Task<string?> ReadCurrentScheduleConflictTitleAsync(IQueryable<TaskJournalItem> visibleTasks,
        int taskId, int recipientId, string eventKey, CancellationToken ct)
    {
        var parts = eventKey.Split(':', 6);
        if (parts.Length != 6 || parts[2] != "schedule-conflict"
            || MaxTaskNotificationPresentation.TaskIdFromEventKey(eventKey) != taskId
            || !DateTime.TryParseExact(parts[3], "yyyyMMddHHmm", CultureInfo.InvariantCulture, DateTimeStyles.None, out var start)
            || !int.TryParse(parts[4], NumberStyles.None, CultureInfo.InvariantCulture, out var duration))
            return null;

        var ids = parts[5].Split('-', TaskScheduleConflicts.MaxNotifiedConflicts + 1);
        if (ids.Length > TaskScheduleConflicts.MaxNotifiedConflicts) return null;
        var candidateIds = new int[ids.Length];
        for (var index = 0; index < ids.Length; index++)
        {
            if (!int.TryParse(ids[index], NumberStyles.None, CultureInfo.InvariantCulture, out var id) || id <= 0 || id == taskId)
                return null;
            candidateIds[index] = id;
        }

        var currentTask = ForTaskParticipants(visibleTasks, recipientId)
            .Where(task => task.Id == taskId && task.PlannedDurationMinutes == duration);
        // Read both sides of the conflict, including assignees, in one statement.
        var tasks = await db.TaskJournalItems.AsNoTracking()
            .Where(task => TaskScheduleConflicts.ActiveTaskStatuses.Contains(task.Status)
                && (candidateIds.Contains(task.Id) || currentTask.Any(current => current.Id == task.Id)))
            .Include(task => task.Participants).AsSingleQuery().ToListAsync(ct);
        var current = tasks.SingleOrDefault(task => task.Id == taskId);
        if (current is null || current.DueAt < start || current.DueAt - start >= TimeSpan.FromMinutes(1))
            return null;

        return TaskScheduleConflicts.HasOverlap(current, tasks) ? current.Title : null;
    }

    private Task<string?> ReadCurrentApprovalDecisionTitleAsync(IQueryable<TaskJournalItem> visibleTasks, int taskId,
        int recipientId, string notificationType, string eventKey, string? metadata, CancellationToken ct)
    {
        var expectedDecision = notificationType == UserNotificationTypes.TaskApproved ? "approved" : "revisionrequested";
        var keyParts = eventKey.Split(':');
        if (metadata is null || keyParts.Length != 6
            || MaxTaskNotificationPresentation.TaskIdFromEventKey(eventKey) != taskId
            || keyParts[2] != "approval-decision"
            || !int.TryParse(keyParts[3], NumberStyles.None, CultureInfo.InvariantCulture, out var approverId)
            || approverId <= 0 || !string.Equals(keyParts[4], expectedDecision, StringComparison.OrdinalIgnoreCase)
            || !DateTime.TryParseExact(keyParts[5], "yyyyMMddHHmmssfff", CultureInfo.InvariantCulture,
                DateTimeStyles.AssumeUniversal | DateTimeStyles.AdjustToUniversal, out var queuedAt)
            || queuedAt >= DateTime.MaxValue.AddMilliseconds(-1))
            return Task.FromResult<string?>(null);

        string expectedStatus;
        string? transitionToken = null;
        try
        {
            using var document = JsonDocument.Parse(metadata);
            var root = document.RootElement;
            if (root.ValueKind != JsonValueKind.Object
                || !root.TryGetProperty("resultingStatus", out var status) || status.ValueKind != JsonValueKind.String)
                return Task.FromResult<string?>(null);

            expectedStatus = status.GetString()!.ToLowerInvariant();
            if (notificationType == UserNotificationTypes.TaskApproved
                ? expectedStatus is not ("approved" or "done") : expectedStatus != "revision")
                return Task.FromResult<string?>(null);

            if (root.TryGetProperty("statusTransitionToken", out var token))
            {
                if (token.ValueKind != JsonValueKind.String || string.IsNullOrWhiteSpace(token.GetString()))
                    return Task.FromResult<string?>(null);
                transitionToken = token.GetString();
            }
        }
        catch (JsonException)
        {
            return Task.FromResult<string?>(null);
        }

        // The event key stores milliseconds, so include responses within its last millisecond.
        var responseCutoff = queuedAt.AddMilliseconds(1);
        var tasks = visibleTasks.Where(task => task.Id == taskId && task.Status.Trim().ToLower() == expectedStatus
            && (task.AuthorUserId == recipientId || task.AssigneeUserId == recipientId
                || task.Participants.Any(participant => participant.UserId == recipientId && participant.Role.ToLower() != "approver"))
            && task.Participants.Any(participant => participant.Id == approverId && participant.Role.ToLower() == "approver"
                && participant.ApprovalStatus.ToLower() == expectedDecision && participant.RespondedAt < responseCutoff));
        if (transitionToken is not null)
            tasks = tasks.Where(task => task.StatusTransitionToken == transitionToken);
        return tasks.Select(task => task.Title).SingleOrDefaultAsync(ct);
    }

    private static (bool ExplicitRecipient, string? TransitionToken, bool AssigneeRecorded, int? AssigneeId,
        bool? RecipientWasAssignee, bool AuthorRecorded, int? AuthorId)
        ReadTaskChangeContext(string? metadata)
    {
        if (metadata is null) return default;
        try
        {
            using var document = JsonDocument.Parse(metadata);
            var root = document.RootElement;
            if (root.ValueKind != JsonValueKind.Object) return default;

            var explicitRecipient = root.TryGetProperty("explicitlyIncludedRecipient", out var value)
                && value.ValueKind == JsonValueKind.True;
            var transitionToken = root.TryGetProperty("statusTransitionToken", out var token) && token.ValueKind == JsonValueKind.String
                ? token.GetString() : null;
            var assigneeRecorded = false;
            int? assigneeId = null;
            if (root.TryGetProperty("assigneeUserId", out var assignee))
            {
                if (assignee.ValueKind == JsonValueKind.Null)
                    assigneeRecorded = true;
                else if (assignee.ValueKind == JsonValueKind.Number && assignee.TryGetInt32(out var id) && id > 0)
                {
                    assigneeRecorded = true;
                    assigneeId = id;
                }
            }

            bool? recipientWasAssignee = root.TryGetProperty("recipientWasAssignee", out var recipientRole)
                && recipientRole.ValueKind is JsonValueKind.True or JsonValueKind.False ? recipientRole.GetBoolean() : null;
            var authorRecorded = root.TryGetProperty("authorUserId", out var author);
            int? authorId = null;
            if (explicitRecipient && authorRecorded && author.ValueKind != JsonValueKind.Null)
            {
                if (author.ValueKind == JsonValueKind.Number && author.TryGetInt32(out var id) && id > 0)
                    authorId = id;
                else
                    explicitRecipient = false;
            }
            return (explicitRecipient, string.IsNullOrWhiteSpace(transitionToken) ? null : transitionToken,
                assigneeRecorded, assigneeId, recipientWasAssignee, authorRecorded, authorId);
        }
        catch (JsonException)
        {
            return default;
        }
    }

    private Task<string?> ReadCurrentDeadlineChangeRequestTitleAsync(IQueryable<TaskJournalItem> visibleTasks, int taskId,
        int recipientId, string eventKey, CancellationToken ct)
    {
        if (!TryReadDeadlineChangeKey(eventKey, taskId, out var keyParts, out var requestId))
            return Task.FromResult<string?>(null);

        var tasks = visibleTasks.WhereOpenForTaskNotification().Where(task => task.Id == taskId);
        var requests = db.TaskJournalDeadlineChangeRequests.AsNoTracking()
            .Where(request => request.Id == requestId && request.TaskJournalItemId == taskId
                && request.Status == "pending" && request.RequestedByUserId != recipientId);
        if (keyParts.Length == 5 && keyParts[4] == "requested")
        {
            // A reviewer change creates its own notification and supersedes the original request.
            tasks = tasks.Where(task => requests.Any(request => request.UpdatedAt == null
                && ((request.ReviewerUserId ?? task.AuthorUserId) == recipientId
                    || task.Participants.Any(participant => participant.UserId == recipientId && participant.Role.ToLower() == "observer"))));
        }
        else if (keyParts.Length == 7 && keyParts[4] == "reviewer"
            && int.TryParse(keyParts[5], NumberStyles.None, CultureInfo.InvariantCulture, out var reviewerId) && reviewerId == recipientId
            && long.TryParse(keyParts[6], NumberStyles.None, CultureInfo.InvariantCulture, out var ticks)
            && ticks >= 0 && ticks <= DateTime.MaxValue.Ticks)
        {
            DateTime? updatedAt = ticks == 0 ? null : new DateTime(ticks, DateTimeKind.Utc);
            tasks = tasks.Where(task => requests.Any(request => request.ReviewerUserId == recipientId && request.UpdatedAt == updatedAt));
        }
        else
        {
            return Task.FromResult<string?>(null);
        }
        return tasks.Select(task => task.Title).SingleOrDefaultAsync(ct);
    }

    private Task<string?> ReadCurrentDeadlineChangeDecisionTitleAsync(IQueryable<TaskJournalItem> visibleTasks, int taskId,
        int recipientId, string notificationType, string eventKey, CancellationToken ct)
    {
        var approved = notificationType == UserNotificationTypes.TaskDeadlineChangeApproved;
        var expectedStatus = approved ? "approved" : "rejected";
        if (!TryReadDeadlineChangeKey(eventKey, taskId, out var keyParts, out var requestId)
            || keyParts.Length != 5 || keyParts[4] != expectedStatus)
            return Task.FromResult<string?>(null);

        var requests = db.TaskJournalDeadlineChangeRequests.AsNoTracking()
            .Where(request => request.Id == requestId && request.TaskJournalItemId == taskId
                && request.Status == expectedStatus && request.DecidedAt != null && request.DecidedByUserId != recipientId);
        return visibleTasks.WhereOpenForTaskNotification().Where(task => task.Id == taskId
            && !db.TaskJournalDeadlineChangeRequests.Any(later => later.TaskJournalItemId == taskId && later.Id > requestId)
            && requests.Any(request => (!approved || request.DecisionDueAt == task.DueAt)
                && ((task.AuthorUserId == recipientId && (request.ReviewerUserId ?? task.AuthorUserId) == recipientId)
                    || ((request.RequestedByUserId ?? task.AssigneeUserId) == recipientId
                        && (task.AssigneeUserId == recipientId || task.Participants.Any(participant =>
                            participant.UserId == recipientId && participant.Role.ToLower() == "assignee")))
                    || task.Participants.Any(participant => participant.UserId == recipientId && participant.Role.ToLower() == "observer"))))
            .Select(task => task.Title).SingleOrDefaultAsync(ct);
    }

    private static bool IsTaskDeadlineChangeNotification(string notificationType)
        => notificationType is UserNotificationTypes.TaskDeadlineChangeRequested
            or UserNotificationTypes.TaskDeadlineChangeApproved or UserNotificationTypes.TaskDeadlineChangeRejected;

    private static bool TryReadDeadlineChangeKey(string eventKey, int taskId, out string[] keyParts, out int requestId)
    {
        keyParts = eventKey.Split(':');
        requestId = 0;
        return keyParts.Length is 5 or 7 && keyParts[2] == "deadline-change-request"
            && MaxTaskNotificationPresentation.TaskIdFromEventKey(eventKey) == taskId
            && int.TryParse(keyParts[3], NumberStyles.None, CultureInfo.InvariantCulture, out requestId) && requestId > 0;
    }

    private Task<string?> ReadCurrentCompletionTitleAsync(IQueryable<TaskJournalItem> visibleTasks, int taskId,
        int recipientId, string eventKey, CancellationToken ct)
    {
        var tasks = visibleTasks.Where(task => task.Id == taskId && task.AuthorUserId == recipientId
            && task.Status.Trim().ToLower() == "done");
        var completions = db.TaskStatusNotificationOutboxes.Where(completion => completion.EventType == "completion");
        if (eventKey == FormattableString.Invariant($"task:{taskId}:completed"))
        {
            // Старый ключ не различает переходы. При наличии события текущего завершения отправляет только его очередь.
            tasks = tasks.Where(task => !completions.Any(completion => completion.TaskJournalItemId == task.Id
                && completion.StatusTransitionToken == task.StatusTransitionToken));
        }
        else
        {
            tasks = tasks.Where(task => completions.Any(completion => completion.EventKey == eventKey
                && completion.TaskJournalItemId == task.Id
                && completion.StatusTransitionToken == task.StatusTransitionToken
                && !db.TaskStatusNotificationOutboxes.Any(later => later.TaskJournalItemId == task.Id && later.Id > completion.Id)));
        }
        return tasks.Select(task => task.Title).SingleOrDefaultAsync(ct);
    }

    private static Task<string?> ReadCurrentCancellationTitleAsync(IQueryable<TaskJournalItem> visibleTasks,
        int taskId, int recipientId, string eventKey, CancellationToken ct)
    {
        var transitionToken = TaskCancellationEventKey.ReadTransitionToken(taskId, eventKey);
        if (transitionToken is null) return Task.FromResult<string?>(null);

        return ForTaskParticipants(visibleTasks, recipientId)
            .Where(task => task.Id == taskId && task.Status.Trim().ToLower() == "cancelled"
                && task.StatusTransitionToken == transitionToken)
            .Select(task => task.Title).SingleOrDefaultAsync(ct);
    }

    private async Task CancelAsync(MaxOutboxMessage message, string code, CancellationToken ct)
    {
        message.Status = MaxOutboxStatuses.Cancelled;
        message.LastErrorCode = code;
        message.UpdatedAt = timeProvider.GetUtcNow().UtcDateTime;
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
