namespace PayPlanner.Api.Models;

public sealed class ContractTerminationReconciliationSignatureException
{
    public Guid Id { get; set; }
    public Guid VersionId { get; set; }
    public Guid DraftVersion { get; set; }
    public Guid SentAttemptId { get; set; }
    public int CaseId { get; set; }
    public int DocumentId { get; set; }
    public int DocumentVersion { get; set; }
    public DateTime ApprovedAtUtc { get; set; }
    public int ApprovedByUserId { get; set; }
}
