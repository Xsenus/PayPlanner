namespace PayPlanner.Api.Models;

public sealed class ContractTerminationFinalActSendEscalation
{
    public Guid ProcessId { get; set; }
    public int SendTaskId { get; set; }
    public int ReviewTaskId { get; set; }
    public TaskJournalItem ReviewTask { get; set; } = null!;
}
