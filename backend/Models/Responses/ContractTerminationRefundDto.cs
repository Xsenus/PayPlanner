namespace PayPlanner.Api.Models.Responses;

public sealed record ContractTerminationRefundOptionDto(int Id, string Name);

public sealed record ContractTerminationRefundOfferDto(decimal Amount, Guid ReconciliationVersionId, Guid? SignatureExceptionId,
    DateOnly EarliestDueDate, IReadOnlyList<ContractTerminationRefundOptionDto> BankAccounts,
    IReadOnlyList<ContractTerminationRefundOptionDto> Accountants, string Version, bool HasBalanceCredit = false,
    IReadOnlyList<ContractTerminationOffsetTargetDto>? OffsetTargets = null, bool HasMoreTargets = false);

public sealed record ContractTerminationRefundReceiptDto(int TaskId, decimal Amount, string Purpose, string RecipientAccountTail,
    int DetailsDocumentId, int DetailsCaseId, DateTime DueAtUtc, int? DebitOperationId, int? FollowUpTaskId,
    decimal? FinalBalance = null, DateOnly? FinalDate = null, Guid? DraftVersion = null,
    decimal? RemainderAmount = null, bool RemainderPosted = false, bool RemainderIsOffset = false,
    ContractTerminationRefundOrderDto? PaymentOrder = null);

public sealed record ContractTerminationRefundOrderDto(int TaskId, DateTime DueAtUtc, string? Number, DateOnly? OrderDate,
    bool CanRecord);

public sealed record ContractTerminationRefundDetailsRequestDto(int TaskId, int CaseId, string Assignee, DateTime DueAtUtc,
    DateTime RequestedAtUtc, string Letter, ContractTerminationConfirmationDto? Confirmation, bool CanConfirm, bool SuggestBalanceCredit);

public sealed record ContractTerminationRefundDto(ContractTerminationRefundOfferDto? Offer,
    ContractTerminationRefundReceiptDto? Receipt, string Message, ContractTerminationRefundDetailsRequestDto? DetailsRequest = null);
