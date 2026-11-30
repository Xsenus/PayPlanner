namespace PayPlanner.Api.Models.Responses;

public sealed record ContractTerminationSettlementPreviewDto(
    int PaymentId,
    string? InvoiceNumber,
    IReadOnlyList<ContractTerminationClosingActDto>? Acts,
    bool ActsNeedReview,
    ContractTerminationReversalPreviewDto? Calculation,
    string? CalculationIssue,
    bool CanPostReversal,
    bool CanApproveReversal,
    string? PostingVersion,
    string? PostingIssue);

public sealed record ContractTerminationClosingActDto(int Id, string Number, DateTime Date, decimal Amount,
    string WorkflowStatus, bool IsCorrection, bool LinkedToInvoice, bool RequiresDocumentReview);

public sealed record ContractTerminationReversalPreviewDto(decimal InvoiceAmount, decimal CurrentAccrual,
    decimal Adjustment, decimal AdjustedAccrual, decimal RecordedPayments, decimal Balance,
    IReadOnlyList<ContractTerminationReversalLineDto> Items);

public sealed record ContractTerminationReversalLineDto(int PaymentId, DateTime DueDate, decimal ScheduledAmount,
    decimal RecordedPayments, decimal Adjustment);
