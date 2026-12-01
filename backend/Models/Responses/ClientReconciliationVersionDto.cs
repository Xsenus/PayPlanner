namespace PayPlanner.Api.Models.Responses;

public sealed record ClientReconciliationVersionDto(
    Guid Id, int ContractId, int ReceiptId, int RefundId,
    DateOnly PeriodFrom, DateOnly PeriodTo, DateTime PreparedAtUtc);
