using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Responses;

namespace PayPlanner.Api.Services.Invoices;

internal sealed record PostedInvoiceAccrualReversal(Guid Id, int InvoiceId, DateTime EffectiveDate,
    IReadOnlyDictionary<int, decimal> Adjustments)
{
    public const string ClosedInvoiceMessage = "По счёту проведено сторно. Новую оплату нужно сверить отдельно.";
    public const string LockedInvoiceMessage = "По счёту проведено сторно. Суммы счёта, график и история защищены.";

    public static IQueryable<int> InvoiceIds(PaymentContext db)
        => db.InvoiceAccrualReversals.AsNoTracking().Where(posting => posting.Lines.Any()).Select(posting => posting.InvoiceId);

    public static Task<bool> ExistsAsync(PaymentContext db, int invoiceId, CancellationToken ct)
        => InvoiceIds(db).ContainsAsync(invoiceId, ct);

    public InvoiceAccrualReversalDto Describe(decimal originalAmount, decimal paid, decimal outstanding)
    {
        var amount = Adjustments.Values.Sum();
        var accrued = Math.Clamp(paid + outstanding, 0m, Math.Max(originalAmount, 0m));
        return new(Id, EffectiveDate.Date, amount, accrued, Math.Max(0m, accrued + amount));
    }

    public static decimal ResolveOutstanding(InvoiceAccrualReversalDto reversal, decimal paid)
        => Math.Max(0m, reversal.AdjustedAccrual - paid);

    public static async Task<IReadOnlyDictionary<int, PostedInvoiceAccrualReversal>> ReadAsync(
        PaymentContext db, IEnumerable<int> invoicePaymentIds, CancellationToken ct)
    {
        var ids = invoicePaymentIds.Distinct().ToArray();
        if (ids.Length == 0) return new Dictionary<int, PostedInvoiceAccrualReversal>();

        var entries = await db.InvoiceAccrualReversalLines.AsNoTracking()
            .Where(line => ids.Contains(line.Reversal.InvoicePaymentId)
                && db.Payments.Any(payment => payment.Id == line.Reversal.InvoicePaymentId
                    && payment.InvoiceId == line.Reversal.InvoiceId && payment.DocumentKind == DocumentKind.Invoice))
            .Select(line => new
            {
                line.Reversal.InvoicePaymentId,
                line.Reversal.InvoiceId,
                line.ReversalId,
                line.Reversal.EffectiveDate,
                line.SourcePaymentId,
                line.AdjustmentMinor,
            })
            .ToArrayAsync(ct);
        return entries.GroupBy(line => new { line.InvoicePaymentId, line.InvoiceId, line.ReversalId, line.EffectiveDate })
            .ToDictionary(group => group.Key.InvoicePaymentId, group => new PostedInvoiceAccrualReversal(
                group.Key.ReversalId, group.Key.InvoiceId, group.Key.EffectiveDate,
                group.ToDictionary(line => line.SourcePaymentId, line => line.AdjustmentMinor / 100m)));
    }
}
