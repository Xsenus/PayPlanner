namespace PayPlanner.Api.Models;

public sealed class ClientReconciliationSignature
{
    public Guid VersionId { get; set; }
    public ClientReconciliationVersion Version { get; set; } = null!;
    public int? TaskId { get; set; }
    public TaskJournalItem? Task { get; set; }
    public int? EscalationTaskId { get; set; }
    public TaskJournalItem? EscalationTask { get; set; }
    public DateTime? EscalatedAtUtc { get; set; }
    public int? SignedDocumentId { get; set; }
    public ClientCaseDocument? SignedDocument { get; set; }
    public int? SignedDocumentVersion { get; set; }
    public int? RecordedByUserId { get; set; }
    public DateTime? RecordedAtUtc { get; set; }
}
