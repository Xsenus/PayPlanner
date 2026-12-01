namespace PayPlanner.Api.Models.Responses;

public sealed record ContractTerminationRefundOptionDto(int Id, string Name);

public sealed record ContractTerminationRefundOfferDto(decimal Amount, Guid ReconciliationVersionId, Guid? SignatureExceptionId,
    DateOnly EarliestDueDate, IReadOnlyList<ContractTerminationRefundOptionDto> BankAccounts,
    IReadOnlyList<ContractTerminationRefundOptionDto> Accountants, string Version, bool HasBalanceCredit = false);

public sealed record ContractTerminationRefundReceiptDto(int TaskId, decimal Amount, string Purpose, string RecipientAccountTail,
    int DetailsDocumentId, int DetailsCaseId, DateTime DueAtUtc, int? DebitOperationId, int? FollowUpTaskId,
    decimal? FinalBalance = null, DateOnly? FinalDate = null, Guid? DraftVersion = null);

public sealed record ContractTerminationRefundDto(ContractTerminationRefundOfferDto? Offer,
    ContractTerminationRefundReceiptDto? Receipt, string Message);
