namespace PayPlanner.Api.Models.Responses;

public sealed record ClientReconciliationVersionDto(
    Guid Id, int ContractId, int ReceiptId, int RefundId,
    DateOnly PeriodFrom, DateOnly PeriodTo, DateTime PreparedAtUtc, ClientReconciliationEmailDeliveryDto? EmailDelivery = null,
    ClientReconciliationSignatureDto? Signature = null);

public sealed record ClientReconciliationEmailDeliveryDto(string State, string Recipient, DateTime RequestedAtUtc, DateTime? CheckedAtUtc);

public sealed record ClientReconciliationEmailPreviewDto(string Recipient, DateOnly PeriodFrom, DateOnly PeriodTo, Guid? PreviousAttemptId);

public sealed record ClientReconciliationSignatureDto(int? TaskId, DateTime? DueAtUtc,
    int? DocumentId, int? DocumentVersion, int? DocumentCaseId, DateTime? RecordedAtUtc, DateTime? EscalatedAtUtc);
