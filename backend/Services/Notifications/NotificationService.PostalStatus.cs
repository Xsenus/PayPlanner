using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Models;

namespace PayPlanner.Api.Services.Notifications;

public sealed partial class NotificationService
{
    public async Task NotifyPostalStatusAsync(int caseId, int revisionId, CancellationToken cancellationToken = default)
    {
        if (caseId <= 0 || revisionId <= 0) return;

        // The caller has saved the final revision of a status change in the current transaction.
        var revision = await _context.CaseJournalRevisions.AsNoTracking()
            .Where(row => row.Id == revisionId && row.Entry.ClientCaseId == caseId
                && row.Entry.Kind == "postal" && row.Version == row.Entry.CurrentVersion)
            .Select(row => new { row.Status, row.AuthorId })
            .SingleOrDefaultAsync(cancellationToken);
        if (revision is null || PostalStatusLabel(revision.Status) is not { } label) return;

        const string type = UserNotificationTypes.CasePostalStatus;
        var recipients = await CaseNotificationRecipients.ResolveAsync(_context, caseId, cancellationToken);
        var candidates = recipients.Where(id => !UserNotificationAntiSpamPolicy.ShouldSuppressSelfNotification(id, revision.AuthorId))
            .ToArray();
        if (candidates.Length == 0) return;

        var channels = await ResolveUserNotificationChannelsAsync(candidates, type, [NotificationChannels.InApp], cancellationToken);
        var enabled = candidates.Where(id => channels[id].Contains(NotificationChannels.InApp)).ToArray();
        if (enabled.Length == 0) return;

        // The unique inbox index covers (RecipientUserId, EventKey), including read and deleted rows.
        var eventKey = $"case:{caseId}:postal:{revisionId}";
        var existing = await _context.UserNotifications.AsNoTracking()
            .Where(row => enabled.Contains(row.RecipientUserId) && row.EventKey == eventKey)
            .Select(row => row.RecipientUserId).ToListAsync(cancellationToken);
        if (existing.Count == enabled.Length) return;

        var now = _timeProvider.GetUtcNow().UtcDateTime;
        foreach (var recipientId in enabled.Except(existing))
        {
            var envelope = new NotificationEventEnvelope(recipientId, type, eventKey,
                "Изменился статус почтового отправления", label, "case", caseId, null,
                Tone: revision.Status is "error" or "failedAttempt" or "returning" ? "amber" : "blue");
            var notification = StageInboxNotification(_context, envelope, type, now);
            _context.CaseDocumentNotificationDispatches.Add(new CaseDocumentNotificationDispatch
            {
                UserNotification = notification,
                Channel = "realtime",
                ToastEnabled = false,
                CreatedAt = now,
                NextAttemptAt = now
            });
        }
        await _context.SaveChangesAsync(cancellationToken);
    }

    private async Task<string> DispatchPostalStatusAsync(UserNotification notification,
        Func<CancellationToken, Task<bool>> ownsLease, CancellationToken ct)
    {
        if (notification.IsRead || notification.ObjectId is not int caseId) return "skipped";
        var recipients = await CaseNotificationRecipients.ResolveAsync(_context, caseId, ct);
        if (!recipients.Contains(notification.RecipientUserId)
            || !await IsUserNotificationChannelEnabledAsync(notification.RecipientUserId, notification.Type, NotificationChannels.InApp, ct))
            return "skipped";

        if (!await ownsLease(ct)) return "failed";
        ct.ThrowIfCancellationRequested();
        await PublishDurableRealtimeAsync(notification, false, ct);
        return "completed";
    }

    private static string? PostalStatusLabel(string status) => status switch
    {
        "registered" => "Зарегистрировано",
        "sent" => "Отправлено",
        "received" => "Получено",
        "error" => "Ошибка",
        "tracking" => "Ожидает обновления",
        "accepted" => "Принято Почтой России",
        "transit" => "В пути",
        "ready" => "Ожидает получения",
        "failedAttempt" => "Неудачная попытка вручения",
        "returning" => "Возвращается отправителю",
        "delivered" => "Доставлено",
        "returned" => "Возвращено отправителю",
        _ => null
    };
}
