using System.Globalization;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;

namespace PayPlanner.Api.Services;

internal static class CashOrderNumbering
{
    internal static async Task<string> FindNextAsync(PaymentContext db, CashOrderType type, DateTime date, CancellationToken ct)
    {
        var prefix = (type == CashOrderType.Incoming ? "ПКО-" : "РКО-")
            + date.ToString("yyyy", CultureInfo.InvariantCulture) + "-";
        // Archived numbers stay reserved by the unique index.
        var series = db.CashOrders.IgnoreQueryFilters().AsNoTracking()
            .Where(order => order.Number.StartsWith(prefix));
        var pending = db.ChangeTracker.Entries<CashOrder>()
            .Where(entry => entry.State == EntityState.Added && entry.Entity.Number.StartsWith(prefix, StringComparison.Ordinal))
            .Select(entry => entry.Entity.Number).ToHashSet(StringComparer.Ordinal);

        var sequence = await series.CountAsync(ct) + 1;
        while (true)
        {
            var number = prefix + sequence.ToString("0000", CultureInfo.InvariantCulture);
            if (!pending.Contains(number) && !await series.AnyAsync(order => order.Number == number, ct))
                return number;
            sequence++;
        }
    }
}
