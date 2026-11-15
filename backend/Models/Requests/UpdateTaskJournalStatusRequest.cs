namespace PayPlanner.Api.Models.Requests;

public class UpdateTaskJournalStatusRequest
{
    public string Status { get; set; } = "new";
    public string? Result { get; set; }
    public DateTime? DueAt { get; set; }
    public bool HasExpectedUpdatedAt { get; set; }
    public string? ExpectedUpdatedAt { get; set; }
    public TaskJournalCompletionSnapshotRequest? CompletionSnapshot { get; set; }
}
