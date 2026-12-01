namespace PayPlanner.Api.Models;

public sealed class ContractTerminationFinalActDelivery
{
    public Guid ProcessId { get; set; }
    public ContractTerminationProcess Process { get; set; } = null!;
    public Guid AttemptId { get; set; }
    public string Recipient { get; set; } = string.Empty;
    public string State { get; set; } = ContractTerminationReconciliationEmail.Sending;
    public string ContentSha256 { get; set; } = string.Empty;
    public byte[] Pdf { get; set; } = [];
    public int RequestedByUserId { get; set; }
    public DateTime RequestedAtUtc { get; set; }
    public DateTime? CheckedAtUtc { get; set; }
    public DateTime? SignatureDueAtUtc { get; set; }
}
