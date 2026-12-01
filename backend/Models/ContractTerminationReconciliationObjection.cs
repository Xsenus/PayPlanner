namespace PayPlanner.Api.Models;

public sealed class ContractTerminationReconciliationObjection
{
    public Guid VersionId { get; set; }
    public ContractTerminationReconciliationVersion Version { get; set; } = null!;
    public string Details { get; set; } = string.Empty;
    public decimal? DisputedAmount { get; set; }
    public DateTime RecordedAtUtc { get; set; }
    public int RecordedByUserId { get; set; }
    public DateTime? EscalatedAtUtc { get; set; }
    public int? EscalationTaskId { get; set; }
    public TaskJournalItem? EscalationTask { get; set; }
    public DateTime? ResolvedAtUtc { get; set; }
    public int? ResolvedByUserId { get; set; }
    public Guid? ResolutionVersionId { get; set; }
    public ContractTerminationReconciliationSignature? ResolutionSignature { get; set; }
    public ContractTerminationReconciliationRejection? Rejection { get; set; }
    public ContractTerminationReconciliationDisputeProtocol? Protocol { get; set; }
}
