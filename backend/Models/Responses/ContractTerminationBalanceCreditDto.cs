namespace PayPlanner.Api.Models.Responses;

public sealed record ContractTerminationBalanceCreditOfferDto(decimal Amount, Guid ReconciliationVersionId,
    Guid? SignatureExceptionId, IReadOnlyList<ContractTerminationRefundOptionDto> Accountants, string Version);

public sealed record ContractTerminationBalanceCreditReceiptDto(decimal Amount, int AssigneeId,
    ContractTerminationConfirmationDto? Consent, int? BalanceTransactionId, int? FollowUpTaskId, Guid DraftVersion);

public sealed record ContractTerminationBalanceCreditDto(ContractTerminationBalanceCreditOfferDto? Offer,
    ContractTerminationBalanceCreditReceiptDto? Receipt, string Message);
