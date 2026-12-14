using System.Security.Cryptography;
using System.Text;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services.Notifications;

namespace PayPlanner.Api.Services.Security;

public static class SecurityAlerts
{
    public static async Task QueueAsync(PaymentContext db, SecurityEvent item, SecurityPreference prefs,
        SecurityPolicy policy, CancellationToken ct)
    {
        var forAdmins = policy.AlertAdmins && item.Alert;
        var personal = item.UserId is > 0 && item.UserId == prefs.UserId
            && (item.Kind == "newDevice" && prefs.NotifyNewDevice || item.Kind == "switch" && prefs.NotifySwitch);
        if (item.Muted || !forAdmins && !personal) return;

        var userId = item.UserId;
        var deviceId = item.DeviceId;
        var kind = item.Kind;
        if (userId.HasValue && !string.IsNullOrEmpty(deviceId)
            && (db.SecurityEvents.Local.Any(entry => entry.UserId == userId && entry.DeviceId == deviceId
                    && entry.Kind == kind && entry.Muted)
                || await db.SecurityEvents.AnyAsync(entry => entry.UserId == userId && entry.DeviceId == deviceId
                    && entry.Kind == kind && entry.Muted, ct)))
            return;

        // Event IDs are assigned by the caller's SaveChanges. Keep device IDs, account names,
        // session IDs, addresses and event details out of the inbox, including its event keys.
        var fingerprint = SHA256.HashData(Encoding.UTF8.GetBytes(FormattableString.Invariant($"{userId}:{kind}:{deviceId}")));
        var prefix = $"security:{Convert.ToHexString(fingerprint)}:";
        var at = item.At == default ? DateTime.UtcNow : item.At;
        var since = at.AddMinutes(-15);
        var recipients = await db.Users.AsNoTracking()
            .Where(user => user.IsActive && user.IsApproved
                && (personal && user.Id == userId || forAdmins && user.Role != null && user.Role.Name == "admin"))
            .Where(user => !db.UserNotifications.Any(alert => alert.RecipientUserId == user.Id
                && alert.CreatedAt > since && alert.EventKey.StartsWith(prefix)))
            .Select(user => user.Id).ToListAsync(ct);
        if (recipients.Count == 0) return;

        var queued = db.UserNotifications.Local
            .Where(alert => alert.CreatedAt > since && alert.EventKey.StartsWith(prefix, StringComparison.Ordinal))
            .Select(alert => alert.RecipientUserId).ToHashSet();
        var key = prefix + Guid.NewGuid().ToString("N");
        foreach (var recipient in recipients)
        {
            if (queued.Contains(recipient)) continue;
            var own = personal && recipient == userId;
            var title = kind switch
            {
                "newDevice" => "Вход с нового устройства",
                "switch" => "Смена пользователя в браузере",
                "failed" => "Повторные ошибки входа",
                "outsideHours" => "Вход вне рабочего времени",
                "concurrent" => "Одновременные сеансы",
                "denied" => "Отказ в доступе",
                _ => "Событие безопасности",
            };
            // This writes only to the CRM inbox. External delivery requires a separate dispatch.
            db.UserNotifications.Add(new UserNotification
            {
                RecipientUserId = recipient,
                EventKey = key,
                CreatedAt = at,
                Type = UserNotificationTypes.SystemAdminWarning,
                Tone = "rose",
                ObjectType = "system",
                Title = title,
                BodyPreview = own
                    ? "Проверьте свои сеансы в разделе безопасности. Завершите незнакомые сеансы."
                    : "Проверьте тревожные события в журнале безопасности.",
            });
        }
    }
}
