namespace PayPlanner.Api.Models;

public sealed class TerminationScheduleReplacement
{
    public Guid ProcessId { get; set; }
    public int InvoiceId { get; set; }
    public int RepresentativePaymentId { get; set; }
    public int ReplacementPaymentId { get; set; }
    public Payment ReplacementPayment { get; set; } = null!;
    public Guid ReconciliationVersionId { get; set; }
    public long AmountMinor { get; set; }
    public DateOnly DueDate { get; set; }
    public int CreatedByUserId { get; set; }
    public DateTime CreatedAtUtc { get; set; }
    public ICollection<TerminationRetiredInstallment> RetiredInstallments { get; set; } = new List<TerminationRetiredInstallment>();
}

public sealed class TerminationRetiredInstallment
{
    public int PaymentId { get; set; }
    public Guid ProcessId { get; set; }
    public TerminationScheduleReplacement Replacement { get; set; } = null!;
    public long AmountMinor { get; set; }
}
