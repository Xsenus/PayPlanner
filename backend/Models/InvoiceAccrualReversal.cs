namespace PayPlanner.Api.Models;

public sealed class InvoiceAccrualReversal
{
    public Guid Id { get; set; }
    public int InvoiceId { get; set; }
    public int InvoicePaymentId { get; set; }
    public Guid TerminationProcessId { get; set; }
    public int BasisDocumentId { get; set; }
    public int BasisDocumentVersion { get; set; }
    public DateTime EffectiveDate { get; set; }
    public string Reason { get; set; } = string.Empty;
    public int ActorUserId { get; set; }
    public DateTime PostedAtUtc { get; set; }
    public ICollection<InvoiceAccrualReversalLine> Lines { get; set; } = new List<InvoiceAccrualReversalLine>();
}

public sealed class InvoiceAccrualReversalLine
{
    public int SourcePaymentId { get; set; }
    public Guid ReversalId { get; set; }
    public InvoiceAccrualReversal Reversal { get; set; } = null!;
    // Integer kopecks keep the monetary constraint exact on both providers.
    public long OriginalAccrualMinor { get; set; }
    public long RecordedPaymentsMinor { get; set; }
    public long AdjustmentMinor { get; set; }
}
