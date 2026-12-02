namespace PayPlanner.Api.Models;

public sealed class ContractTerminationReconciliationDisputeProtocol
{
    public Guid VersionId { get; set; }
    public ContractTerminationReconciliationObjection Objection { get; set; } = null!;
    public int SignedCaseId { get; set; }
    public int SignedDocumentId { get; set; }
    public int SignedDocumentVersion { get; set; }
    public int ProtocolCaseId { get; set; }
    public int ProtocolDocumentId { get; set; }
    public int ProtocolDocumentVersion { get; set; }
    public DateTime RecordedAtUtc { get; set; }
    public int RecordedByUserId { get; set; }
}
