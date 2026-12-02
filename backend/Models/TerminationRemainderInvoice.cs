namespace PayPlanner.Api.Models;

public sealed class TerminationRemainderInvoice
{
    public int InvoiceId { get; set; }
    public Invoice Invoice { get; set; } = null!;
    public int PaymentId { get; set; }
    public Payment Payment { get; set; } = null!;
    public Guid ProcessId { get; set; }
    public int BasisActId { get; set; }
    public Guid ReconciliationVersionId { get; set; }
    public long AmountMinor { get; set; }
    public long BasisAmountMinor { get; set; }
    public int CreatedByUserId { get; set; }
    public DateTime CreatedAtUtc { get; set; }
}
