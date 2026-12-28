namespace PayPlanner.Api.Models.Responses;

// Public read models never carry the justification or identities of the reviewers.
public sealed record ApprovedPaymentServiceDto(int PaymentId, int Revision, int? PreviousId, string PreviousName,
    int ServiceId, string Name, DateTime DecidedAt);

public sealed record PaymentServiceOptionDto(int Id, string Name, string Unit);

public sealed record PaymentServiceRequestDto(Guid Id, int Revision, string Status, string FromName,
    int TargetServiceId, string TargetName, string Reason, DateTime RequestedAt, DateTime? DecidedAt,
    string? DecisionComment, bool CanReview, bool CanWithdraw, bool WaitingForReviewer, bool Outdated);

public sealed record PaymentServiceReviewDto(int PaymentId, string Version, int? OriginalId, string OriginalName,
    ApprovedPaymentServiceDto? Applied, IReadOnlyList<PaymentServiceRequestDto> History,
    IReadOnlyList<PaymentServiceOptionDto> Options, bool MoreOptions, bool MoreHistory);

public sealed record PaymentServicePrintDto(int PaymentId, string? PaymentNumber, DateTime PaymentDate,
    decimal PaidAmount, string? Account, ApprovedPaymentServiceDto Applied);
