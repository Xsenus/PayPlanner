using System.ComponentModel.DataAnnotations;

namespace PayPlanner.Api.Models.Requests;

public sealed record RequestPaymentContractCorrection(
    Guid RequestId,
    [Range(1, int.MaxValue)] int TargetContractId,
    [Required, StringLength(64, MinimumLength = 64)] string SourceVersion,
    [Required, StringLength(64, MinimumLength = 64)] string TargetVersion,
    [Required, MaxLength(1000)] string Reason);

public sealed record DecidePaymentContractCorrection(
    [Required, MaxLength(16)] string Decision,
    [MaxLength(1000)] string? Comment);
