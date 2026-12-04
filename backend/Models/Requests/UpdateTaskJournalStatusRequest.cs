namespace PayPlanner.Api.Models.Requests;

public class UpdateTaskJournalStatusRequest
{
    public string Status { get; set; } = "new";
    public string? Result { get; set; }
    public string? CancellationReason { get; set; }
    public DateTime? DueAt { get; set; }
    public DateTime? ExpectedDueAt { get; set; }
}

public class CompleteTaskWithoutApprovalRequest
{
    public string? Reason { get; set; }
    public string? Result { get; set; }
}
