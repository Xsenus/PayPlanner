namespace PayPlanner.Api.Models;

public sealed class ContractTerminationRefundOrder
{
    public Guid ProcessId { get; set; }
    public int TaskId { get; set; }
    public TaskJournalItem Task { get; set; } = null!;
    public int? EscalationTaskId { get; set; }
    public TaskJournalItem? EscalationTask { get; set; }
    public string? Number { get; set; }
    public DateOnly? OrderDate { get; set; }
    public DateTime? RecordedAtUtc { get; set; }
    public int? RecordedByUserId { get; set; }
}
