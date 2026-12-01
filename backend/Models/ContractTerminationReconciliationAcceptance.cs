namespace PayPlanner.Api.Models;

public sealed class ContractTerminationReconciliationAcceptance
{
    public const string Approved = "approved";
    public const string Returned = "returned";

    public Guid Id { get; set; }
    public Guid ObjectionVersionId { get; set; }
    public ContractTerminationReconciliationObjection Objection { get; set; } = null!;
    public string ContentSha256 { get; set; } = string.Empty;
    public string SnapshotJson { get; set; } = string.Empty;
    public decimal ArchivedBalance { get; set; }
    public decimal ProposedBalance { get; set; }
    public string Reason { get; set; } = string.Empty;
    public int RequestedByUserId { get; set; }
    public DateTime RequestedAtUtc { get; set; }
    public DateTime? SupersededAtUtc { get; set; }
    public string? Decision { get; set; }
    public string? DecisionComment { get; set; }
    public int? DecidedByUserId { get; set; }
    public DateTime? DecidedAtUtc { get; set; }
}
