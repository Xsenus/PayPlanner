namespace PayPlanner.Api.Models.Responses;

public sealed record ContractTerminationBalanceCreditOfferDto(decimal Amount, Guid ReconciliationVersionId,
    Guid? SignatureExceptionId, IReadOnlyList<ContractTerminationRefundOptionDto> Accountants, string Version,
    IReadOnlyList<ContractTerminationOffsetTargetDto> OffsetTargets, bool HasMoreTargets);

public sealed record ContractTerminationOffsetTargetDto(int ContractId, string ContractNumber,
    int InvoicePaymentId, string InvoiceNumber, decimal Outstanding);

public sealed record ContractTerminationBalanceCreditReceiptDto(decimal Amount, int AssigneeId,
    ContractTerminationConfirmationDto? Consent, int? BalanceTransactionId, int? FollowUpTaskId, Guid DraftVersion,
    int? TargetContractId = null, int? TargetInvoicePaymentId = null);

public sealed record ContractTerminationBalanceCreditDto(ContractTerminationBalanceCreditOfferDto? Offer,
    ContractTerminationBalanceCreditReceiptDto? Receipt, string Message);
