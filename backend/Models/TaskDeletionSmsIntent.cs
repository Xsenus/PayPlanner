namespace PayPlanner.Api.Models;

public sealed class TaskDeletionSmsIntent
{
    public Guid Id { get; set; }
    public string EventKey { get; set; } = string.Empty;
    public int TaskId { get; set; }
    public int RecipientUserId { get; set; }
    public int? SalesRequestId { get; set; }
    public string? ProtectedMessage { get; set; }
    public string? SenderIdsJson { get; set; }
    public int NextSender { get; set; }
    public DateTime CreatedAt { get; set; }
    public DateTime NextAttemptAt { get; set; }
    public DateTime? CompletedAt { get; set; }
    public DateTime? BlockedAt { get; set; }
    public int FailedAttempts { get; set; }
    public string? FailureCode { get; set; }
    public string? LeaseToken { get; set; }
    public DateTime? LeaseUntil { get; set; }
}
