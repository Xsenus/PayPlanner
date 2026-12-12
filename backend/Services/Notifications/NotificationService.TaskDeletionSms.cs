using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Models;

namespace PayPlanner.Api.Services.Notifications;

public sealed partial class NotificationService
{
    internal const string DurableTaskDeletionSmsKey = "Notifications:DurableTaskDeletionSmsEnabled";
    private const string TaskDeletionSmsProtectionUnavailable = "protection-unavailable";
    private const string TaskDeletionSmsInvalidPayload = "invalid-payload";
    private const string TaskDeletionSmsInvalidSelection = "invalid-sender-selection";
    private const string TaskDeletionSmsDispatchFailure = "dispatch-failure";
    private const int TaskDeletionSmsMaxFailures = 5;
    private readonly IDataProtector? _taskDeletionSmsProtector;
    private bool DurableTaskDeletionSmsEnabled => _configuration.GetValue(DurableTaskDeletionSmsKey, false);

    private sealed record TaskDeletionSmsPayload(Guid IntentId, int UserId, int? SalesRequestId, string EventKey,
        string Subject, string Body, bool IsSensitive);

    private sealed record TaskDeletionSmsClaim(Guid Id, string Token, int NextSender, bool LastSender,
        string EventKey, int UserId, int? SenderId);

    private void StageTaskDeletionSms(TaskJournalItem task, int userId, NotificationMessage message, string eventKey)
    {
        if (_context.Database.CurrentTransaction is null || _taskDeletionSmsProtector is null)
            throw new InvalidOperationException("Task deletion SMS requires a protected intent in the deletion transaction.");

        var id = Guid.NewGuid();
        var protectedText = SmsMessageProtector.Protect(message);
        var payload = new TaskDeletionSmsPayload(id, userId, task.SalesRequestId, eventKey,
            protectedText.Subject, protectedText.Body, message.IsSensitive);
        var now = _timeProvider.GetUtcNow().UtcDateTime;
        _context.TaskDeletionSmsIntents.Add(new TaskDeletionSmsIntent
        {
            Id = id,
            TaskId = task.Id,
            RecipientUserId = userId,
            SalesRequestId = task.SalesRequestId,
            EventKey = eventKey,
            ProtectedMessage = _taskDeletionSmsProtector.Protect(JsonSerializer.Serialize(payload, JsonOptions)),
            CreatedAt = now,
            NextAttemptAt = now,
        });
    }

    private async Task TryDispatchTaskDeletionSmsAsync(Guid id, CancellationToken ct)
    {
        if (ct.IsCancellationRequested || !DurableTaskDeletionSmsEnabled) return;
        try
        {
            await DispatchTaskDeletionSmsAsync(id, ct);
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested) { }
        catch (Exception error)
        {
            _logger.LogWarning("Task deletion SMS intent {IntentId} could not be dispatched: {ErrorType}.", id, error.GetType().Name);
        }
    }

    internal async Task ProcessTaskDeletionSmsBatchAsync(CancellationToken ct)
    {
        if (!DurableTaskDeletionSmsEnabled) return;
        var now = _timeProvider.GetUtcNow().UtcDateTime;
        var ids = await DueTaskDeletionSmsIntents(now).AsNoTracking()
            .OrderBy(item => item.NextAttemptAt).ThenBy(item => item.Id)
            .Select(item => item.Id).Take(50).ToArrayAsync(ct);
        foreach (var id in ids)
        {
            ct.ThrowIfCancellationRequested();
            await TryDispatchTaskDeletionSmsAsync(id, ct);
            _context.ChangeTracker.Clear();
        }
    }

    private async Task DispatchTaskDeletionSmsAsync(Guid id, CancellationToken ct)
    {
        if (_context.Database.CurrentTransaction is not null || System.Transactions.Transaction.Current is not null
            || _taskDeletionSmsProtector is null)
            throw new InvalidOperationException("Task deletion SMS dispatch requires a committed protected intent.");

        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeout.CancelAfter(TimeSpan.FromSeconds(90));
        var dispatchToken = timeout.Token;
        var now = _timeProvider.GetUtcNow().UtcDateTime;
        var leaseToken = Guid.NewGuid().ToString("N");
        var until = now.AddMinutes(2);
        var claimed = await DueTaskDeletionSmsIntents(now).Where(item => item.Id == id)
            .ExecuteUpdateAsync(set => set.SetProperty(item => item.LeaseToken, leaseToken)
                .SetProperty(item => item.LeaseUntil, (DateTime?)until)
                .SetProperty(item => item.NextAttemptAt, until), dispatchToken);
        if (claimed != 1) return;

        var intent = await TaskDeletionSmsLease(id, leaseToken).AsNoTracking().SingleOrDefaultAsync(dispatchToken);
        if (intent is null) return;
        try
        {
            await ProcessClaimedTaskDeletionSmsAsync(intent, leaseToken, dispatchToken);
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested) { throw; }
        catch (Exception error)
        {
            using var settle = new CancellationTokenSource(TimeSpan.FromSeconds(5));
            await DeferTaskDeletionSmsAsync(intent, leaseToken, TaskDeletionSmsDispatchFailure, settle.Token);
            _logger.LogWarning("Task deletion SMS intent {IntentId} could not be dispatched: {ErrorType}.", id, error.GetType().Name);
        }
    }

    private async Task ProcessClaimedTaskDeletionSmsAsync(TaskDeletionSmsIntent intent, string leaseToken, CancellationToken dispatchToken)
    {
        var id = intent.Id;
        var (payload, failure) = ReadTaskDeletionSmsPayload(intent);
        if (payload is null)
        {
            if (failure == TaskDeletionSmsProtectionUnavailable)
                await DeferTaskDeletionSmsAsync(intent, leaseToken, TaskDeletionSmsProtectionUnavailable, dispatchToken);
            else
                await CompleteTaskDeletionSmsAsync(id, leaseToken, intent.NextSender, dispatchToken, TaskDeletionSmsInvalidPayload);
            return;
        }

        if (!TryReadTaskDeletionSmsSelection(intent, out var senderIds))
        {
            await CompleteTaskDeletionSmsAsync(id, leaseToken, intent.NextSender, dispatchToken, TaskDeletionSmsInvalidSelection);
            return;
        }

        _smsDeliveryPolicyCache = null;
        var recipient = await ResolveTaskDeletionSmsRecipientAsync(intent, dispatchToken);
        if (recipient is null)
        {
            await CompleteTaskDeletionSmsAsync(id, leaseToken, intent.NextSender, dispatchToken);
            return;
        }

        var smsSettings = _smsService is null ? null : await _smsService.GetSettingsAsync(dispatchToken);
        var senders = await ResolveSenderTargetsAsync(NotificationChannels.Sms, NotificationPurposes.TaskReminder,
            null, dispatchToken, smsSettings);
        if (senderIds is null)
        {
            senderIds = senders.Select(sender => sender.Id).ToArray();
            var selection = JsonSerializer.Serialize(senderIds, JsonOptions);
            if (await TaskDeletionSmsLease(id, leaseToken).Where(item => item.SenderIdsJson == null && item.NextSender == 0)
                    .ExecuteUpdateAsync(set => set.SetProperty(item => item.SenderIdsJson, selection), dispatchToken) != 1)
                return;
        }
        if (intent.NextSender == senderIds.Length)
        {
            await CompleteTaskDeletionSmsAsync(id, leaseToken, intent.NextSender, dispatchToken);
            return;
        }

        var message = new NotificationMessage(payload.Subject, payload.Body, IsSensitive: payload.IsSensitive,
            Purpose: NotificationPurposes.TaskReminder);
        for (var index = intent.NextSender; index < senderIds.Length; index++)
        {
            var senderId = senderIds[index];
            var claim = new TaskDeletionSmsClaim(id, leaseToken, index, index + 1 == senderIds.Length,
                intent.EventKey, intent.RecipientUserId, senderId);
            if (!await TaskDeletionSmsLease(id, leaseToken).AnyAsync(item => item.NextSender == index, dispatchToken)) return;

            var target = senders.SingleOrDefault(sender => sender.Id == senderId);
            if (target is not null)
            {
                if (index != intent.NextSender)
                    recipient = await ResolveTaskDeletionSmsRecipientAsync(intent, dispatchToken);
                if (recipient is null)
                {
                    await CompleteTaskDeletionSmsAsync(id, leaseToken, index, dispatchToken);
                    return;
                }
                var deliveries = await SendCoreAsync(recipient, message, [NotificationChannels.Sms], intent.EventKey,
                    dispatchToken, exactSmsTarget: target, taskDeletionClaim: claim);
                // An admitted delivery advanced the exact cursor in the SMS admission transaction.
                if (deliveries.Count > 0) continue;
            }
            if (!await AdvanceTaskDeletionSmsAsync(claim, dispatchToken)) return;
        }
    }

    private (TaskDeletionSmsPayload? Payload, string? FailureCode) ReadTaskDeletionSmsPayload(TaskDeletionSmsIntent intent)
    {
        if (string.IsNullOrEmpty(intent.ProtectedMessage)) return (null, TaskDeletionSmsInvalidPayload);
        string plaintext;
        try { plaintext = _taskDeletionSmsProtector!.Unprotect(intent.ProtectedMessage); }
        // A missing key and a bad authentication tag can surface as the same exception.
        catch (Exception error) when (error is CryptographicException or FormatException)
        { return (null, TaskDeletionSmsProtectionUnavailable); }

        try
        {
            var payload = JsonSerializer.Deserialize<TaskDeletionSmsPayload>(plaintext, JsonOptions);
            var expectedKey = $"task:{intent.TaskId}:cancelled:{NormalizeEventKeySegment("Удалена")}";
            if (payload is not null && intent.Id != Guid.Empty && intent.TaskId > 0 && intent.RecipientUserId > 0
                && payload.IntentId == intent.Id && payload.UserId == intent.RecipientUserId && payload.SalesRequestId == intent.SalesRequestId
                && payload.EventKey == intent.EventKey && payload.EventKey == expectedKey
                && !string.IsNullOrWhiteSpace(payload.Subject) && !string.IsNullOrWhiteSpace(payload.Body))
                return (payload, null);
        }
        catch (JsonException) { }
        return (null, TaskDeletionSmsInvalidPayload);
    }

    private static bool TryReadTaskDeletionSmsSelection(TaskDeletionSmsIntent intent, out int?[]? senderIds)
    {
        senderIds = null;
        if (intent.SenderIdsJson is null) return intent.NextSender == 0;
        try { senderIds = JsonSerializer.Deserialize<int?[]>(intent.SenderIdsJson, JsonOptions); }
        catch (JsonException) { return false; }
        return senderIds is not null && intent.NextSender >= 0 && intent.NextSender < Math.Max(senderIds.Length, 1)
            && senderIds.All(sender => sender is null or > 0) && senderIds.Distinct().Count() == senderIds.Length
            && (senderIds.Length == 1 || !senderIds.Contains(null));
    }

    private async Task<NotificationRecipient?> ResolveTaskDeletionSmsRecipientAsync(TaskDeletionSmsIntent intent, CancellationToken ct)
    {
        var user = await _context.Users.AsNoTracking().SingleOrDefaultAsync(item => item.Id == intent.RecipientUserId && item.IsActive, ct);
        if (user is null) return null;
        var scope = new TaskJournalItem { SalesRequestId = intent.SalesRequestId };
        var channels = await ResolveUserNotificationChannelsAsync(new[] { user.Id }, UserNotificationTypes.TaskCancelled,
            [NotificationChannels.Sms], ct, task: scope);
        return channels[user.Id].Contains(NotificationChannels.Sms)
            ? new NotificationRecipient(user.Id, string.Empty, null, null, NormalizePhoneNumber(user.PhoneNumber)) : null;
    }

    private IQueryable<TaskDeletionSmsIntent> TaskDeletionSmsLease(Guid id, string token)
    {
        var now = _timeProvider.GetUtcNow().UtcDateTime;
        return _context.TaskDeletionSmsIntents.Where(item => item.Id == id && item.CompletedAt == null && item.BlockedAt == null
            && item.LeaseToken == token && item.LeaseUntil > now);
    }

    private IQueryable<TaskDeletionSmsIntent> DueTaskDeletionSmsIntents(DateTime now)
        => _context.TaskDeletionSmsIntents.Where(item => item.CompletedAt == null && item.BlockedAt == null
            && item.NextAttemptAt <= now && (item.LeaseUntil == null || item.LeaseUntil <= now));

    private async Task DeferTaskDeletionSmsAsync(TaskDeletionSmsIntent intent, string leaseToken, string failure, CancellationToken ct)
    {
        var now = _timeProvider.GetUtcNow().UtcDateTime;
        var failures = Math.Clamp(intent.FailedAttempts, 0, TaskDeletionSmsMaxFailures - 1) + 1;
        var blocked = failures == TaskDeletionSmsMaxFailures;
        var delay = failures switch { 1 => 1, 2 => 5, 3 => 30, _ => 180 };
        await TaskDeletionSmsLease(intent.Id, leaseToken).Where(item => item.FailedAttempts == intent.FailedAttempts)
            .ExecuteUpdateAsync(set => set.SetProperty(item => item.FailedAttempts, failures).SetProperty(item => item.FailureCode, failure)
                .SetProperty(item => item.BlockedAt, blocked ? (DateTime?)now : null).SetProperty(item => item.NextAttemptAt, now.AddMinutes(delay))
                .SetProperty(item => item.LeaseToken, (string?)null).SetProperty(item => item.LeaseUntil, (DateTime?)null), ct);
    }

    private async Task<bool> AdvanceTaskDeletionSmsAsync(TaskDeletionSmsClaim claim, CancellationToken ct)
    {
        if (claim.LastSender) return await CompleteTaskDeletionSmsAsync(claim.Id, claim.Token, claim.NextSender, ct);
        return await TaskDeletionSmsLease(claim.Id, claim.Token).Where(item => item.NextSender == claim.NextSender)
            .ExecuteUpdateAsync(set => set.SetProperty(item => item.NextSender, item => item.NextSender + 1), ct) == 1;
    }

    private async Task<bool> CompleteTaskDeletionSmsAsync(Guid id, string token, int cursor, CancellationToken ct, string? failure = null)
    {
        var now = _timeProvider.GetUtcNow().UtcDateTime;
        return await TaskDeletionSmsLease(id, token).Where(item => item.NextSender == cursor)
            .ExecuteUpdateAsync(set => set.SetProperty(item => item.CompletedAt, (DateTime?)now)
                .SetProperty(item => item.FailureCode, failure)
                .SetProperty(item => item.ProtectedMessage, (string?)null).SetProperty(item => item.SenderIdsJson, (string?)null)
                .SetProperty(item => item.LeaseToken, (string?)null).SetProperty(item => item.LeaseUntil, (DateTime?)null), ct) == 1;
    }
}
