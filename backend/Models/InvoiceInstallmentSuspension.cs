namespace PayPlanner.Api.Models;

public sealed class InvoiceInstallmentSuspension
{
    public Guid Id { get; set; }
    public int InvoiceId { get; set; }
    public int RepresentativePaymentId { get; set; }
    public int ContractId { get; set; }
    public Guid ProcessId { get; set; }
    public int SuspendedByUserId { get; set; }
    public DateTime SuspendedAtUtc { get; set; }
    public int? ResumedByUserId { get; set; }
    public DateTime? ResumedAtUtc { get; set; }
}
