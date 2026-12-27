using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Responses;

namespace PayPlanner.Api.Services.Payments;

internal static class PaymentServiceDecisions
{
    // Revision is assigned under the receipt lock, so neither wall time nor a later
    // rejection can restore an earlier service. Never replace Payment.ServiceId.
    public static IQueryable<PaymentServiceCorrection> LatestApproved(PaymentContext db)
    {
        var approved = db.PaymentServiceCorrections.AsNoTracking()
            .Where(c => c.Status == "approved" && c.DecidedAt != null
                && c.DecisionByUserId > 0 && c.DecisionByUserId != c.RequestedByUserId);
        return approved.Where(current => !approved.Any(next => next.PaymentId == current.PaymentId
            && next.PaymentCreatedAt == current.PaymentCreatedAt && next.Revision > current.Revision));
    }

    // Scope the IDs at the caller, then resolve at most one row per visible receipt.
    public static async Task<Dictionary<int, ApprovedPaymentServiceDto>> ReadAsync(
        PaymentContext db, IEnumerable<int> visible, CancellationToken ct)
    {
        var result = new Dictionary<int, ApprovedPaymentServiceDto>();
        foreach (var ids in visible.Distinct().Chunk(500))
        {
            var decisions = await (
                from receipt in db.Payments.AsNoTracking()
                join current in LatestApproved(db) on receipt.Id equals current.PaymentId
                where ids.Contains(receipt.Id) && receipt.DocumentKind == DocumentKind.Payment
                    && receipt.CreatedAt == current.PaymentCreatedAt
                    && receipt.ServiceId == current.OriginalServiceId
                select new
                {
                    current.PaymentId,
                    current.Revision,
                    current.SourceServiceId,
                    current.SourceName,
                    current.TargetServiceId,
                    current.TargetName,
                    current.DecidedAt
                }).ToListAsync(ct);
            foreach (var row in decisions)
                result.Add(row.PaymentId, new(row.PaymentId, row.Revision, row.SourceServiceId, row.SourceName,
                    row.TargetServiceId, row.TargetName, DateTime.SpecifyKind(row.DecidedAt!.Value, DateTimeKind.Utc)));
        }
        return result;
    }

    public static async Task AttachAsync(PaymentContext db, IReadOnlyCollection<Payment> payments, CancellationToken ct)
    {
        var decisions = await ReadAsync(db,
            payments.Where(p => p.DocumentKind == DocumentKind.Payment).Select(p => p.Id), ct);
        foreach (var payment in payments)
            payment.ServiceCorrection = decisions.GetValueOrDefault(payment.Id);
    }
}
