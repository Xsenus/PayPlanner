using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using NpgsqlTypes;
using PayPlanner.Api.Data;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;

namespace PayPlanner.Api.Services.Notifications;

public sealed record InvoiceMenuCounterSettings(string Mode, DateTime? TrackingStartedAt);

internal static class InvoiceMenuCounter
{
    internal const string UnreadCreation = "unreadCreation";
    internal const string Unopened = "unopened";
    private const string ModeKey = "invoices.menuCounter.mode";
    private const string TrackingStartKey = "invoices.menuCounter.trackingStart";
    private const string ViewPrefix = "invoices.menuCounter.view.";
    private const string DocumentPrefix = ViewPrefix + "document.";
    private const string PaymentPrefix = ViewPrefix + "payment.";

    internal static bool IsReservedUserSetting(string? key)
        => key?.StartsWith(ViewPrefix, StringComparison.OrdinalIgnoreCase) == true;

    internal static async Task<InvoiceMenuCounterSettings> LoadAsync(PaymentContext db, CancellationToken ct)
    {
        var stored = await db.SystemSettings.AsNoTracking()
            .Where(item => item.Key == ModeKey || item.Key == TrackingStartKey)
            .ToDictionaryAsync(item => item.Key, ct);
        var start = stored.GetValueOrDefault(TrackingStartKey)?.CreatedAt;
        var mode = start.HasValue && stored.GetValueOrDefault(ModeKey)?.Value == Unopened
            ? Unopened
            : UnreadCreation;
        return new(mode, start.HasValue ? DateTime.SpecifyKind(start.Value, DateTimeKind.Utc) : null);
    }

    internal static async Task<InvoiceMenuCounterSettings> SaveAsync(PaymentContext db, string mode, CancellationToken ct)
    {
        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        var now = DateTime.UtcNow;
        if (mode == Unopened)
        {
            var created = StoreTimestamp(db, "created", now);
            var updated = StoreTimestamp(db, "updated", now);
            await db.Database.ExecuteSqlInterpolatedAsync($"""
                INSERT INTO "SystemSettings" ("Key", "Value", "CreatedAt", "UpdatedAt")
                VALUES ({TrackingStartKey}, '1', {created}, {updated})
                ON CONFLICT ("Key") DO NOTHING
                """, ct);
        }

        var modeCreated = StoreTimestamp(db, "created", now);
        var modeUpdated = StoreTimestamp(db, "updated", now);
        await db.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO "SystemSettings" ("Key", "Value", "CreatedAt", "UpdatedAt")
            VALUES ({ModeKey}, {mode}, {modeCreated}, {modeUpdated})
            ON CONFLICT ("Key") DO UPDATE SET "Value" = excluded."Value", "UpdatedAt" = excluded."UpdatedAt"
            """, ct);

        var settings = await LoadAsync(db, ct);
        await transaction.CommitAsync(ct);
        return settings;
    }

    internal static async Task<int> CountAsync(PaymentContext db, DataVisibilityAccess? visibility,
        int userId, IQueryable<UserNotification> unread, CancellationToken ct)
    {
        if (visibility is null) return 0;
        var settings = await LoadAsync(db, ct);
        return await CountedCards(db, visibility, userId, unread, settings).CountAsync(ct);
    }

    internal static IQueryable<UserNotification> CreationNotifications(IQueryable<UserNotification> unread)
        => unread.Where(item => item.Type == UserNotificationTypes.InvoiceCreated && item.ObjectType == "invoice");

    internal static IQueryable<Payment> CountedCards(PaymentContext db, DataVisibilityAccess? visibility,
        int userId, IQueryable<UserNotification> unread, InvoiceMenuCounterSettings settings)
    {
        if (visibility is null) return db.Payments.AsNoTracking().Where(_ => false);
        var visible = VisibleCards(db, visibility)
            .Where(_ => db.Users.Any(user => user.Id == userId && user.IsActive && user.IsApproved));
        if (settings.Mode == UnreadCreation)
        {
            var creationIds = CreationNotifications(unread).Select(item => item.ObjectId);
            return visible.Where(payment => creationIds.Contains(payment.Id)
                && payment.Responsibles.Any(responsible => responsible.UserId == userId));
        }

        var newCards = CreatedSince(visible, settings.TrackingStartedAt!.Value);
        var views = db.UserSettings.AsNoTracking().Where(item => item.UserId == userId);
        return newCards.Where(payment => !views.Any(view => view.Key == (payment.InvoiceId.HasValue
            ? DocumentPrefix + payment.InvoiceId.Value.ToString()
            : PaymentPrefix + payment.Id.ToString())));
    }

    // A missing card is distinct from an accessible card that is already seen or outside tracking.
    internal static async Task<bool?> RecordViewAsync(PaymentContext db, DataVisibilityAccess visibility,
        int userId, int id, CancellationToken ct)
    {
        var settings = await LoadAsync(db, ct);
        var card = await VisibleCards(db, visibility).Where(payment => payment.Id == id)
            .Select(payment => new
            {
                payment.Id,
                payment.InvoiceId,
                CreatedAt = payment.Invoice != null ? payment.Invoice.CreatedAt : payment.CreatedAt
            })
            .SingleOrDefaultAsync(ct);
        if (card is null) return null;
        if (!settings.TrackingStartedAt.HasValue || card.CreatedAt < settings.TrackingStartedAt.Value) return false;

        var key = ViewKey(card.Id, card.InvoiceId);
        var now = DateTime.UtcNow;
        var created = StoreTimestamp(db, "created", now);
        var updated = StoreTimestamp(db, "updated", now);
        var changed = await db.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO "UserSettings" ("UserId", "Key", "Value", "CreatedAt", "UpdatedAt")
            VALUES ({userId}, {key}, '1', {created}, {updated})
            ON CONFLICT ("UserId", "Key") DO NOTHING
            """, ct);
        return changed > 0;
    }

    internal static async Task<int> RecordViewsAsync(PaymentContext db, int userId, IQueryable<Payment> cards, CancellationToken ct)
    {
        const int batchSize = 250;
        var now = DateTime.UtcNow;
        var lastId = 0;
        var changed = 0;
        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        while (true)
        {
            var batch = await cards.Where(item => item.Id > lastId).OrderBy(item => item.Id).Take(batchSize)
                .Select(item => new { item.Id, item.InvoiceId }).ToListAsync(ct);
            if (batch.Count == 0) break;

            changed += await StoreViewsAsync(db, userId, batch.Select(item => ViewKey(item.Id, item.InvoiceId)).ToArray(), now, ct);
            if (batch.Count < batchSize) break;
            lastId = batch[^1].Id;
        }

        await transaction.CommitAsync(ct);
        return changed;
    }

    private static string ViewKey(int representativeId, int? invoiceId)
        => invoiceId is int documentId
            ? DocumentPrefix + documentId.ToString(System.Globalization.CultureInfo.InvariantCulture)
            : PaymentPrefix + representativeId.ToString(System.Globalization.CultureInfo.InvariantCulture);

    private static Task<int> StoreViewsAsync(PaymentContext db, int userId, string[] keys, DateTime now, CancellationToken ct)
    {
        var json = JsonSerializer.Serialize(keys);
        var created = StoreTimestamp(db, "created", now);
        var updated = StoreTimestamp(db, "updated", now);
        return db.Database.IsNpgsql()
            ? db.Database.ExecuteSqlInterpolatedAsync($"""
                INSERT INTO "UserSettings" ("UserId", "Key", "Value", "CreatedAt", "UpdatedAt")
                SELECT {userId}, entry.value, '1', {created}, {updated}
                FROM jsonb_array_elements_text(CAST({json} AS jsonb)) AS entry(value)
                ON CONFLICT ("UserId", "Key") DO NOTHING
                """, ct)
            : db.Database.ExecuteSqlInterpolatedAsync($"""
                INSERT INTO "UserSettings" ("UserId", "Key", "Value", "CreatedAt", "UpdatedAt")
                SELECT {userId}, entry.value, '1', {created}, {updated}
                FROM json_each({json}) AS entry
                WHERE 1
                ON CONFLICT ("UserId", "Key") DO NOTHING
                """, ct);
    }

    private static IQueryable<Payment> VisibleCards(PaymentContext db, DataVisibilityAccess visibility)
        => db.Payments.AsNoTracking().ApplyPaymentVisibility(visibility).ApplyInvoiceCardFilter(db.Payments);

    private static IQueryable<Payment> CreatedSince(IQueryable<Payment> cards, DateTime start)
        => cards.Where(payment => payment.Invoice != null
            ? payment.Invoice.CreatedAt >= start
            : payment.CreatedAt >= start);

    // A new invoice can be linked to a payment whose representative ID predates the list.
    internal static IQueryable<Payment> CreatedThrough(IQueryable<Payment> cards, DateTime end)
        => cards.Where(payment => payment.Invoice != null
            ? payment.Invoice.CreatedAt <= end
            : payment.CreatedAt <= end);

    private static object StoreTimestamp(PaymentContext db, string name, DateTime utc)
    {
        var value = DateTime.SpecifyKind(utc, DateTimeKind.Unspecified);
        return db.Database.IsNpgsql() ? new NpgsqlParameter(name, NpgsqlDbType.Timestamp) { Value = value } : value;
    }
}
