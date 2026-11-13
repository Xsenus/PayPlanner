namespace PayPlanner.Api.Models;

// Scalar identifiers preserve the allocation history if a source record is later removed.
public sealed class MoneyOperationInvoiceAllocation
{
    public int MoneyOperationId { get; set; }
    public int PaymentId { get; set; }
    public int InvoiceId { get; set; }
    public int CompanyId { get; set; }
    public int? ActorUserId { get; set; }
    public long AmountInKopecks { get; set; }
    public string Currency { get; set; } = "RUB";
    public DateTime CreatedAtUtc { get; set; }
    // One record per invoice share carries the payment state needed to verify a reversal.
    public string? ReversalSnapshotJson { get; set; }
}
