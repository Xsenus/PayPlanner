namespace PayPlanner.Api.Models;

public sealed class ContractTerminationReconciliationEmail
{
    public const string Sending = "Sending";
    public const string Sent = "Sent";
    public const string Unavailable = "Unavailable";
    public const string Uncertain = "Uncertain";

    public Guid VersionId { get; set; }
    public ContractTerminationReconciliationVersion Version { get; set; } = null!;
    public Guid AttemptId { get; set; }
    public string Recipient { get; set; } = string.Empty;
    public string State { get; set; } = Sending;
    public int RequestedByUserId { get; set; }
    public DateTime RequestedAtUtc { get; set; }
    public DateTime? CheckedAtUtc { get; set; }
    public DateTime? SignatureDueAtUtc { get; set; }
    public int? SignatureTaskId { get; set; }
    public TaskJournalItem? SignatureTask { get; set; }
    public int? EscalationTaskId { get; set; }
    public TaskJournalItem? EscalationTask { get; set; }
    public DateTime? EscalatedAtUtc { get; set; }
}
