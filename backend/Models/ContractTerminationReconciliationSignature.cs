namespace PayPlanner.Api.Models;

public sealed class ContractTerminationReconciliationSignature
{
    public Guid VersionId { get; set; }
    public ContractTerminationReconciliationVersion Version { get; set; } = null!;
    public int CaseId { get; set; }
    public int SignedDocumentId { get; set; }
    public ClientCaseDocument SignedDocument { get; set; } = null!;
    public int SignedDocumentVersion { get; set; }
    public int RecordedByUserId { get; set; }
    public DateTime RecordedAtUtc { get; set; }
}
