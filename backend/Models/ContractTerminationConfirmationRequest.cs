namespace PayPlanner.Api.Models;

public sealed class ContractTerminationConfirmationRequest
{
    public const string Sending = "Sending";
    public const string Sent = "Sent";
    public const string Unavailable = "Unavailable";
    public const string Uncertain = "Uncertain";

    public Guid Id { get; set; }
    public Guid ProcessId { get; set; }
    public ContractTerminationProcess Process { get; set; } = null!;
    public int CaseId { get; set; }
    public int? TaskId { get; set; }
    public TaskJournalItem? Task { get; set; }
    public int RequestedByUserId { get; set; }
    public DateTime RequestedAtUtc { get; set; }
    public DateTime ReplyDueAtUtc { get; set; }
    public DateTime? DeliveryCheckedAtUtc { get; set; }
    public DateTime TerminationDate { get; set; }
    public string DeliveryState { get; set; } = Sending;
}
