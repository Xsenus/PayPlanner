using System.Globalization;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;

namespace PayPlanner.Api.Services;

internal static class TaskContractorPaymentLinks
{
    internal const string Prefix = "[PayPlanner:TaskContractorPayment]:";

    internal static string Marker(int id) => Prefix + id.ToString(CultureInfo.InvariantCulture);

    // Bulk billing must protect every referenced ID, even in mixed legacy notes.
    internal static IEnumerable<int> ReadTaskIds(string? notes)
    {
        if (string.IsNullOrEmpty(notes)) yield break;
        var offset = 0;
        while ((offset = notes.IndexOf(Prefix, offset, StringComparison.Ordinal)) >= 0)
        {
            var start = offset + Prefix.Length;
            var end = start;
            while (end < notes.Length && notes[end] is >= '0' and <= '9') end++;
            if (end > start && int.TryParse(notes.AsSpan(start, end - start), NumberStyles.None,
                    CultureInfo.InvariantCulture, out var id) && id > 0) yield return id;
            offset = end;
        }
    }

    // Writing requires one complete generated marker on its own line.
    internal static bool HasExactMarker(string? notes, int id)
    {
        if (string.IsNullOrEmpty(notes)) return false;
        var start = notes.IndexOf(Prefix, StringComparison.Ordinal);
        if (start < 0 || notes.IndexOf(Prefix, start + Prefix.Length, StringComparison.Ordinal) >= 0)
            return false;
        var marker = Marker(id);
        var end = start + marker.Length;
        return (start == 0 || notes[start - 1] is '\n' or '\r')
            && notes.AsSpan(start).StartsWith(marker, StringComparison.Ordinal)
            && (end == notes.Length || notes[end] is '\n' or '\r');
    }

    // A historical zero-padded tag can identify a receipt, but cannot authorize editing it.
    private static bool IsLegacyMarker(string? notes, int id)
    {
        if (notes is null) return false;
        var tags = notes.Split(['\r', '\n']).Where(line => line.Contains(Prefix, StringComparison.Ordinal)).ToArray();
        return tags.Length == 1 && tags[0].StartsWith(Prefix + "0", StringComparison.Ordinal)
            && tags[0][Prefix.Length..].TrimStart('0') == id.ToString(CultureInfo.InvariantCulture);
    }

    internal static bool CanChange(Payment payment)
        => payment.PaidAmount == 0m && !payment.IsPaid
           && payment.PaidDate is null && payment.LastPaymentDate is null
           && payment.Status is PaymentStatus.Pending or PaymentStatus.Overdue or PaymentStatus.Cancelled;

    // Old rows may still say Pending after a posting. Never infer editability from status alone.
    internal static IQueryable<Payment> WithoutPostedHistory(PaymentContext db)
        => db.Payments.Where(payment =>
            !db.CashOrders.Any(order => order.PaymentId == payment.Id && order.Status == CashOrderStatus.Posted)
            && !db.ClientBalanceTransactions.Any(entry => entry.PaymentId == payment.Id));

    internal readonly record struct Link(Payment? Payment, bool Editable);

    // A missing key means a disputed or unavailable link. Only an explicit null
    // means that no payment exists and the caller may create one.
    internal static async Task<Dictionary<int, Link>> ResolveAsync(
        PaymentContext db, IReadOnlyList<TaskJournalItem> tasks, CancellationToken ct)
    {
        var ids = tasks.ToDictionary(task => task.Id, task => task.ContractorPaymentId);
        // One streaming pass for a startup batch. For a single edit only retrieve
        // candidates for this ID and ambiguous zero-padded numbers. Deleted
        // payments prevent silent replacement.
        var needle = tasks.Count == 1 ? Marker(tasks[0].Id) : Prefix;
        var candidates = db.Payments.IgnoreQueryFilters().AsNoTracking()
            .Where(payment => payment.SystemNotes != null
                && (payment.SystemNotes.Contains(needle) || payment.SystemNotes.Contains(Prefix + "0")))
            .Select(payment => new { payment.Id, payment.SystemNotes });
        await foreach (var row in candidates.AsAsyncEnumerable().WithCancellation(ct))
        {
            foreach (var taskId in ReadTaskIds(row.SystemNotes))
            {
                if (!ids.TryGetValue(taskId, out var linkedId)) continue;
                if (linkedId.HasValue && linkedId.Value != row.Id
                    || !HasExactMarker(row.SystemNotes, taskId) && !IsLegacyMarker(row.SystemNotes, taskId))
                    ids.Remove(taskId);
                else
                    ids[taskId] = row.Id;
            }
        }

        var results = new Dictionary<int, Link>();
        var paymentIds = ids.Values.OfType<int>().Distinct().ToArray();
        // Serialize against a concurrent posting before trusting the tracked draft.
        if (paymentIds.Length > 0 && db.Database.IsNpgsql())
        {
            if (db.Database.CurrentTransaction is null)
                throw new InvalidOperationException("Contractor synchronization requires the task transaction.");
            await db.Database.SqlQuery<int>($"SELECT \"Id\" FROM \"Payments\" WHERE \"Id\" = ANY({paymentIds}) ORDER BY \"Id\" FOR UPDATE")
                .ToListAsync(ct);
        }
        var stale = new HashSet<int>();
        foreach (var paymentId in paymentIds)
        {
            var entry = db.Payments.Local.FindEntry(paymentId);
            if (entry is null) continue;
            if (entry.State != EntityState.Unchanged) stale.Add(paymentId);
            else await entry.ReloadAsync(ct);
        }
        var payments = paymentIds.Length == 0 ? new Dictionary<int, Payment>() : await db.Payments
            .Where(payment => paymentIds.Contains(payment.Id))
            .Include(payment => payment.Responsibles)
            .ToDictionaryAsync(payment => payment.Id, ct);
        var editable = payments.Count == 0 ? new HashSet<int>() : await WithoutPostedHistory(db)
            .Where(payment => paymentIds.Contains(payment.Id))
            .Select(payment => payment.Id)
            .ToHashSetAsync(ct);
        // Include disabled and deleted tasks in the ownership check. Existing shared
        // foreign keys are legal historical data, never permission to rewrite a payment.
        var owners = paymentIds.Length == 0 ? new Dictionary<int, int?>() : await db.TaskJournalItems
            .IgnoreQueryFilters().AsNoTracking()
            .Where(task => task.ContractorPaymentId.HasValue && paymentIds.Contains(task.ContractorPaymentId.Value))
            .GroupBy(task => task.ContractorPaymentId!.Value)
            .Select(group => new { PaymentId = group.Key, TaskId = group.Count() == 1 ? group.Min(task => (int?)task.Id) : null })
            .ToDictionaryAsync(row => row.PaymentId, row => row.TaskId, ct);

        foreach (var task in tasks)
        {
            if (!ids.TryGetValue(task.Id, out var paymentId)) continue;
            if (paymentId is null)
            {
                results.Add(task.Id, new Link(null, false));
                continue;
            }
            if (stale.Contains(paymentId.Value) || !payments.TryGetValue(paymentId.Value, out var payment)
                || payment.DocumentKind != DocumentKind.Payment || payment.InvoiceId.HasValue
                || owners.TryGetValue(payment.Id, out var owner) && owner != task.Id)
                continue;
            if (!task.ContractorPaymentId.HasValue && payment.Type != PaymentType.Expense) continue;
            if ((!task.ContractorPaymentId.HasValue || payment.SystemNotes?.Contains(Prefix, StringComparison.Ordinal) == true)
                && !HasExactMarker(payment.SystemNotes, task.Id))
            {
                if (IsLegacyMarker(payment.SystemNotes, task.Id) && InvoiceManagedPaymentRules.HasSettlementEvidence(payment))
                    results.Add(task.Id, new Link(payment, false));
                continue;
            }
            results.Add(task.Id, new Link(payment, editable.Contains(payment.Id) && CanChange(payment)));
        }
        return results;
    }
}
