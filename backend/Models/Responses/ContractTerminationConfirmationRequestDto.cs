namespace PayPlanner.Api.Models.Responses;

public sealed record ContractTerminationConfirmationPreviewDto(int CaseId, string Recipient,
    string Subject, string Body, string Version);

public sealed record ContractTerminationConfirmationRequestDto(Guid Id, string DeliveryState, DateTime RequestedAtUtc,
    DateTime ReplyDueAtUtc, int? TaskId, bool Waiting);
