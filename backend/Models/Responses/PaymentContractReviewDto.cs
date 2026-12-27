namespace PayPlanner.Api.Models.Responses;

public sealed record PaymentContractOptionDto(int Id, string Number, DateTime Date, string Version);

public sealed record PaymentContractRequestDto(
    Guid Id, string Status, string? FromNumber, string ToNumber, string Reason, DateTime RequestedAt,
    DateTime? DecidedAt, string? DecisionComment, bool CanReview, bool CanWithdraw,
    bool WaitingForReviewer, bool Outdated);

public sealed record PaymentContractReviewDto(
    string SourceVersion, string? FromNumber, decimal PaidAmount, IReadOnlyList<PaymentContractOptionDto> Options,
    bool MoreOptions, PaymentContractRequestDto? Latest);
