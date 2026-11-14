using System.Globalization;
using System.Numerics;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;

namespace PayPlanner.Api.Services;

internal static class CashOrderNumbering
{
    internal const int MaxNumberLength = 64;
    internal const string ConflictMessage = "Номер кассового ордера уже занят. Обновите данные, затем оставьте номер пустым для автоматической выдачи или укажите свободный номер.";

    internal static bool IsNumberConflict(Exception error)
    {
        for (Exception? current = error; current is not null; current = current.InnerException)
            if (current is PostgresException { SqlState: PostgresErrorCodes.UniqueViolation, ConstraintName: "IX_CashOrders_Number" }
                || current is SqliteException { SqliteExtendedErrorCode: 2067 } sqlite
                && sqlite.Message.Contains("UNIQUE constraint failed: CashOrders.Number", StringComparison.Ordinal))
                return true;
        return false;
    }

    internal static async Task<string> FindNextAsync(PaymentContext db, CashOrderType type, DateTime date, CancellationToken ct)
    {
        var prefix = (type == CashOrderType.Incoming ? "ПКО-" : "РКО-")
            + date.ToString("yyyy", CultureInfo.InvariantCulture) + "-";
        // Existing numbers, including cancelled orders, stay reserved by the unique index.
        var series = ReservedOrders(db)
            .Where(order => order.Number.StartsWith(prefix));
        var pending = db.ChangeTracker.Entries<CashOrder>()
            .Where(entry => entry.State == EntityState.Added && entry.Entity.Number.StartsWith(prefix, StringComparison.Ordinal))
            .Select(entry => entry.Entity.Number).ToHashSet(StringComparer.Ordinal);

        if (date.Year >= 2027)
        {
            // The displayed number reserves the series even if the order was cancelled
            // or entered manually. Do not advance it for unrelated custom labels.
            var latest = BigInteger.Zero;
            var lastWithSuccessor = BigInteger.Pow(10, MaxNumberLength - prefix.Length) - 2;
            await foreach (var number in series.Select(order => order.Number).AsAsyncEnumerable().WithCancellation(ct))
                latest = BigInteger.Max(latest, ReadSeriesSequence(number, prefix, lastWithSuccessor));
            foreach (var number in pending)
                latest = BigInteger.Max(latest, ReadSeriesSequence(number, prefix, lastWithSuccessor));
            var next = prefix + (latest + 1).ToString("0000", CultureInfo.InvariantCulture);
            if (latest < lastWithSuccessor || !await IsReservedAsync(db, next, null, ct)) return next;
            throw new InvalidOperationException("Достигнут предел автоматической нумерации кассовых ордеров.");
        }

        var sequence = await series.CountAsync(ct) + 1;
        while (true)
        {
            var number = prefix + sequence.ToString("0000", CultureInfo.InvariantCulture);
            if (!pending.Contains(number) && !await series.AnyAsync(order => order.Number == number, ct))
                return number;
            sequence++;
        }
    }

    private static BigInteger ReadSeriesSequence(string number, string prefix, BigInteger lastWithSuccessor)
    {
        if (!number.StartsWith(prefix, StringComparison.Ordinal)) return BigInteger.Zero;
        var suffix = number.AsSpan(prefix.Length);
        return BigInteger.TryParse(suffix, NumberStyles.None, CultureInfo.InvariantCulture, out var sequence)
            && sequence > 0 && sequence <= lastWithSuccessor
            && suffix.SequenceEqual(sequence.ToString("0000", CultureInfo.InvariantCulture).AsSpan())
            ? sequence : BigInteger.Zero;
    }

    internal static async Task<bool> IsReservedAsync(PaymentContext db, string number, int? excludedOrderId, CancellationToken ct)
        => db.ChangeTracker.Entries<CashOrder>().Any(entry =>
                entry.State == EntityState.Added && entry.Entity.Number == number)
            || await ReservedOrders(db).AnyAsync(order => order.Number == number && order.Id != excludedOrderId, ct);

    private static IQueryable<CashOrder> ReservedOrders(PaymentContext db)
        => db.CashOrders.IgnoreQueryFilters().AsNoTracking();
}
