namespace PayPlanner.Api.Models.Responses;

public sealed record ContractTerminationReconciliationRowDto(DateOnly Date, string Kind, int SourceId,
    string? Number, decimal Amount, decimal Debit, decimal Credit)
{
    // Older signed snapshots use Date for both purposes. Keep their exact JSON bytes.
    [System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)]
    public DateOnly? ActDocumentDate { get; init; }

    internal bool ReferencesAct => Kind is "act" or "linkedAct" || Kind == "adjustment" && ActDocumentDate.HasValue;
}

public sealed record ContractTerminationReconciliationDto(string CompanyName, string CounterpartyName, DateOnly From, DateOnly Through,
    decimal OpeningBalance, decimal Charged, decimal Adjustments, decimal Paid, decimal ReturnedOrCredited, decimal Balance,
    IReadOnlyList<ContractTerminationReconciliationRowDto> Rows)
{
    public string? ReviewVersion { get; init; }
}

public sealed record ContractTerminationReconciliationVersionDto(Guid Id, DateOnly PeriodFrom, DateOnly PeriodTo, DateTime PreparedAtUtc,
    ClientReconciliationEmailDeliveryDto? EmailDelivery = null, DateTime? SignatureRecordedAtUtc = null,
    ContractTerminationReconciliationObjectionDto? Objection = null, ContractTerminationSignatureFollowUpDto? SignatureFollowUp = null);

public sealed record ContractTerminationSignatureFollowUpDto(DateTime? DueAtUtc, DateTime? EscalatedAtUtc, bool Waiting);

public sealed record ContractTerminationReconciliationObjectionDto(string Details, DateTime RecordedAtUtc,
    DateTime? ResolvedAtUtc, Guid? ResolutionVersionId, DateTime? EscalatedAtUtc = null, DateTime? RejectedAtUtc = null,
    decimal? DisputedAmount = null, DateTime? ProtocolRecordedAtUtc = null);

public sealed record ContractTerminationReconciliationDisputeFilesDto(
    ContractTerminationConfirmationDto SignedAct, ContractTerminationConfirmationDto Protocol);

public sealed record ContractTerminationReconciliationRejectionDto(string Subject, string Body, DateTime RecordedAtUtc);

public sealed record ContractTerminationReconciliationAcceptanceDto(Guid Id, decimal ArchivedBalance, decimal ProposedBalance, string Reason,
    DateTime RequestedAtUtc, string? Decision, string? DecisionComment, DateTime? DecidedAtUtc, bool CanDecide,
    ContractTerminationReconciliationDto Snapshot);

public sealed record ContractTerminationReconciliationAcceptanceStateDto(ContractTerminationReconciliationAcceptanceDto? Current);

public sealed record ContractTerminationReconciliationVersionsDto(
    IReadOnlyList<ContractTerminationReconciliationVersionDto> Items, bool HasMore);

public sealed record ContractTerminationReconciliationSignatureDto(DateTime RecordedAtUtc);

public sealed record ContractTerminationReconciliationReadinessDto(Guid VersionId, Guid? SignatureExceptionId = null,
    bool InstallmentDebtConfirmed = false);

public sealed record ContractTerminationReconciliationSignatureExceptionDto(
    DateTime? EligibleAfterUtc, bool CanApprove, Guid? ApprovalId = null, ContractTerminationConfirmationDto? Correspondence = null);
