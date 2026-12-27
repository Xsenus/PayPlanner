using System.ComponentModel.DataAnnotations;

namespace PayPlanner.Api.Models;

// Keep the source receipt intact. Revisions are allocated under its write lock.
// The recorded service name remains readable if the catalogue is later renamed.
public sealed class PaymentServiceCorrection
{
    public Guid Id { get; init; }
    public int? OriginalServiceId { get; init; }
    public DateTime PaymentCreatedAt { get; init; }
    public int Revision { get; init; }
    public int PaymentId { get; init; }
    public int? SourceServiceId { get; init; }
    public int TargetServiceId { get; init; }
    [MaxLength(2000)]
    public string SourceName { get; init; } = string.Empty;
    [MaxLength(2000)]
    public string TargetName { get; init; } = string.Empty;
    [MaxLength(64)]
    public string SourceVersion { get; init; } = string.Empty;
    [MaxLength(1000)]
    public string Reason { get; init; } = string.Empty;
    public int RequestedByUserId { get; init; }
    public DateTime RequestedAt { get; init; }
    [ConcurrencyCheck]
    [MaxLength(16)]
    public string Status { get; set; } = "pending";
    public int? DecisionByUserId { get; set; }
    public DateTime? DecidedAt { get; set; }
    [MaxLength(1000)]
    public string? DecisionComment { get; set; }
}
