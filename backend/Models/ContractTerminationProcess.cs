namespace PayPlanner.Api.Models;

public sealed class ContractTerminationProcess
{
    public const string ConditionsStep = "Conditions";
    public const string WorkDisputeStep = "WorkDispute";

    public Guid Id { get; set; }
    public int ContractId { get; set; }
    public Guid Version { get; set; }
    public string Step { get; set; } = ConditionsStep;
    public DateTime? TerminationDate { get; set; }
    public string? Terms { get; set; }
    public string? Reason { get; set; }
    public string? FinancialTerms { get; set; }
    public string SourceSnapshotJson { get; set; } = string.Empty;
    public string? ReviewedSourceFingerprint { get; set; }
    public string? InstallmentDecisionPlanJson { get; set; }
    public string? WorkReviewJson { get; set; }
    public int? ConfirmationCaseId { get; set; }
    public int? ConfirmationDocumentId { get; set; }
    public int? ConfirmationDocumentVersion { get; set; }
    public int? InitiatedByUserId { get; set; }
    public int? UpdatedByUserId { get; set; }
    public DateTime CreatedAtUtc { get; set; }
    public DateTime UpdatedAtUtc { get; set; }
    public DateTime? CompletedAtUtc { get; set; }
    public DateTime? FinalActSendDueAtUtc { get; set; }
}
