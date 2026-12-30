namespace PayPlanner.Api.Models.Requests;

public sealed class ReturnTaskForApprovalCorrectionRequest
{
    public required string Reason { get; init; }
    public required string? ExpectedUpdatedAt { get; init; }
    public required int? ExpectedParticipantId { get; init; }
}

public class UpdateTaskJournalApprovalRequest
{
    public int? ParticipantId { get; set; }
    public string? ExpectedUpdatedAt { get; set; }
    public string Decision { get; set; } = "approved";
    public string? FinalAction { get; set; }
    public string? Resolution { get; set; }
    public DateTime? RevisionDueAt { get; set; }
}

public sealed class ReassignTaskApprovalRequest
{
    public required int ExpectedParticipantId { get; init; }
    public required int? ExpectedReviewerId { get; init; }
    public required string? ExpectedUpdatedAt { get; init; }
    public required int NewReviewerId { get; init; }
    public required string Reason { get; init; }
}
