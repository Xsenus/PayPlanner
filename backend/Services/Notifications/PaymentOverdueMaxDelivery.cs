using System.Globalization;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services.Invoices;
using PayPlanner.Api.Services.Payments;

namespace PayPlanner.Api.Services.Notifications;

internal static class PaymentOverdueMaxDelivery
{
    private const string EventPrefix = "payment-overdue:";

    internal sealed record Source(int PaymentId, string TransitionToken);

    internal static bool IsPaymentNotification(string? type)
        => type is UserNotificationTypes.InvoiceChanged or UserNotificationTypes.PaymentChanged;

    internal static Source? ReadSource(string key, int? recipient)
    {
        if (!key.StartsWith(EventPrefix, StringComparison.Ordinal) || !recipient.HasValue) return null;
        var segments = key.Split(':');
        if (segments.Length != 5 || segments[3] != "recipient"
            || segments[4] != recipient.Value.ToString(CultureInfo.InvariantCulture)
            || !int.TryParse(segments[1], NumberStyles.None, CultureInfo.InvariantCulture, out var paymentId) || paymentId <= 0
            || !Guid.TryParseExact(segments[2], "N", out _)) return null;
        return new Source(paymentId, segments[2]);
    }

    // Older queued messages may contain a hashed key. Recover their source from
    // the actual CRM notifications for this invoice before committing its pause.
    internal static async Task AttachLegacyMessagesAsync(PaymentContext db, int invoiceId, CancellationToken ct)
    {
        var invoicePayments = db.Payments.Where(payment => payment.InvoiceId == invoiceId);
        var notifications = await db.UserNotifications.AsNoTracking()
            .Where(item => item.EventKey.StartsWith(EventPrefix) && item.ObjectId.HasValue
                && (item.Type == UserNotificationTypes.InvoiceChanged || item.Type == UserNotificationTypes.PaymentChanged)
                && invoicePayments.Any(payment => payment.Id == item.ObjectId.Value))
            .Select(item => new { item.EventKey, item.RecipientUserId, item.ObjectId }).ToListAsync(ct);
        var sources = new Dictionary<(string Key, int Recipient), Source>();
        foreach (var notification in notifications)
        {
            var source = ReadSource(notification.EventKey, notification.RecipientUserId);
            if (source is not null && source.PaymentId == notification.ObjectId)
                sources.TryAdd((MaxOutboxService.NormalizeEventKey(notification.EventKey), notification.RecipientUserId), source);
        }

        foreach (var keys in sources.Keys.Select(item => item.Key).Distinct().Chunk(300))
        {
            var rows = await db.MaxOutboxMessages.Where(item => keys.Contains(item.EventKey)
                && item.Scenario == MaxMessengerScenarios.Notifications && item.OverduePaymentId == null
                && item.Status != MaxOutboxStatuses.Cancelled && item.Status != MaxOutboxStatuses.Sent).ToListAsync(ct);
            foreach (var row in rows)
            {
                if (row.RecipientUserId is int recipient && sources.TryGetValue((row.EventKey, recipient), out var source))
                {
                    row.OverduePaymentId = source.PaymentId;
                    row.OverdueTransitionToken = source.TransitionToken;
                }
            }
        }
    }

    internal static async Task<(bool Paused, bool Current)> CheckAsync(PaymentContext db, int messageId, Source? source, CancellationToken ct)
    {
        // A pause can recover the metadata of an already claimed legacy message.
        source ??= await db.MaxOutboxMessages.AsNoTracking().Where(item => item.Id == messageId && item.OverduePaymentId.HasValue)
            .Select(item => new Source(item.OverduePaymentId!.Value, item.OverdueTransitionToken ?? string.Empty)).SingleOrDefaultAsync(ct);
        if (source is null) return (false, true);
        if (await InvoiceInstallmentSuspensions.PaymentsOnHold(db).AnyAsync(payment => payment.Id == source.PaymentId, ct))
            return (true, false);

        var protectedPayments = PaymentCreditInvariantScope.CancellationProtectedPayments(db);
        var origins = db.PaymentOverdueNotificationOutboxes.Where(item => item.PaymentId == source.PaymentId
            && item.TransitionToken == source.TransitionToken);
        // The outbox stores the enum as an integer and Payments stores its name.
        // Compare their names so both sides have the same SQL type.
        return (false, await db.Payments.AsNoTracking().ApplyUnambiguousInvoiceLinks().AnyAsync(payment => payment.Id == source.PaymentId
            && payment.Status == PaymentStatus.Overdue && !payment.IsPaid && payment.Amount > 0m
            && EF.Property<string?>(payment, PaymentOverdueNotificationQueue.TokenProperty) == source.TransitionToken
            && (!origins.Any() || origins.Any(item => item.DueDate == payment.Date.Date
                && item.DocumentKind.ToString() == payment.DocumentKind.ToString()))
            && !protectedPayments.Any(closed => closed.Id == payment.Id), ct));
    }
}
