namespace PayPlanner.Api.Models;

public sealed class ContractTerminationReconciliationRejection
{
    public Guid VersionId { get; set; }
    public ContractTerminationReconciliationObjection Objection { get; set; } = null!;
    public string Reason { get; set; } = string.Empty;
    public string Subject { get; set; } = string.Empty;
    public string Body { get; set; } = string.Empty;
    public DateTime RecordedAtUtc { get; set; }
    public int RecordedByUserId { get; set; }
}
