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
    internal const string NumberTooLongMessage = "Номер кассового ордера должен содержать не более 64 символов.";
    internal const string ConflictMessage = "Номер кассового ордера уже занят. Обновите данные, затем оставьте номер пустым для автоматической выдачи или укажите свободный номер.";
    internal const string WrongSeriesMessage = "В номере кассового ордера должны совпадать вид и год с реквизитами ордера.";
    internal const string AssignedSeriesChangeMessage = "У сохранённого кассового ордера нельзя менять год или вид, если это затрагивает годовую серию с 2027 года.";
    internal const string AssignedNumberChangeMessage = "Номер сохранённого кассового ордера годовой серии изменить нельзя.";

    internal static bool ChangesAssignedSeries(CashOrder order, CashOrderType type, DateTime date)
        => (order.Date.Year >= 2027 || date.Year >= 2027) && (date.Year != order.Date.Year || type != order.Type);

    internal static bool MatchesAssignedSeries(string number, CashOrderType type, DateTime date)
    {
        var parts = number.Split('-', 4);
        if (parts.Length != 3 || parts[0] is not ("ПКО" or "РКО") || parts[1].Length != 4
            || !int.TryParse(parts[1], NumberStyles.None, CultureInfo.InvariantCulture, out var year)
            || !BigInteger.TryParse(parts[2], NumberStyles.None, CultureInfo.InvariantCulture, out var sequence)
            || sequence <= 0 || sequence.ToString("0000", CultureInfo.InvariantCulture) != parts[2])
            return true;

        return (year < 2027 && date.Year < 2027) || number.StartsWith(SeriesPrefix(type, date), StringComparison.Ordinal);
    }

    private static string SeriesPrefix(CashOrderType type, DateTime date) => (type == CashOrderType.Incoming ? "ПКО-" : "РКО-")
        + date.ToString("yyyy", CultureInfo.InvariantCulture) + "-";

    internal static async Task LockSeriesAsync(PaymentContext db, CashOrderType type, DateTime date, CancellationToken ct)
    {
        if (date.Year < 2027 || !db.Database.IsNpgsql()) return;
        if (db.Database.CurrentTransaction is null)
            throw new InvalidOperationException("Cash order numbering requires a write transaction.");

        // Both manual standard numbers and generated numbers share this lock.
        // An existing Serializable snapshot may still need a retry. The unique
        // index and the caller's transaction remain the final write boundary.
        var series = date.Year * 2 + (type == CashOrderType.Outgoing ? 1 : 0);
        await db.Database.ExecuteSqlInterpolatedAsync($"SELECT pg_advisory_xact_lock(831039, {series})", ct);
    }

    internal static async Task<string> IssueNextAsync(PaymentContext db, CashOrderType type, DateTime date, CancellationToken ct)
    {
        await LockSeriesAsync(db, type, date, ct);
        return await FindNextAsync(db, type, date, ct);
    }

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
        var prefix = SeriesPrefix(type, date);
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
            throw new CashOrderNumberingExhaustedException(type, date);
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

internal sealed class CashOrderNumberingExhaustedException(CashOrderType type, DateTime date)
    : InvalidOperationException($"В годовой серии {(type == CashOrderType.Incoming ? "ПКО" : "РКО")} за {date.ToString("yyyy", CultureInfo.InvariantCulture)} год больше нет свободного автоматического номера.");
