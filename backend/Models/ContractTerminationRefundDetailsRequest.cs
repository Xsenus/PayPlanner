namespace PayPlanner.Api.Models;

public sealed class ContractTerminationRefundDetailsRequest
{
    public Guid ProcessId { get; set; }
    public ContractTerminationProcess Process { get; set; } = null!;
    public Guid ReconciliationVersionId { get; set; }
    public ContractTerminationReconciliationVersion ReconciliationVersion { get; set; } = null!;
    public int TaskId { get; set; }
    public TaskJournalItem Task { get; set; } = null!;
    public int? EscalationTaskId { get; set; }
    public TaskJournalItem? EscalationTask { get; set; }
    public DateTime RequestedAtUtc { get; set; }
    public int? ConfirmedDocumentId { get; set; }
    public int? ConfirmedDocumentVersion { get; set; }
    public DateTime? ConfirmedAtUtc { get; set; }
    public int? ConfirmedByUserId { get; set; }
}
