namespace PayPlanner.Api.Models.Responses;

public sealed record ContractTerminationFinalActEmailDto(
    string? Recipient, DateOnly PeriodFrom, DateOnly PeriodTo, string? Confirmation, ClientReconciliationEmailDeliveryDto? Delivery);
