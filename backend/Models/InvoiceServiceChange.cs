using System.ComponentModel.DataAnnotations;

namespace PayPlanner.Api.Models;

// A review is retained even if a draft later ceases to exist.
public sealed class InvoiceServiceChange
{
    public Guid Id { get; init; }
    public int InvoiceId { get; init; }
    public int InvoicePaymentId { get; init; }
    public int LineId { get; init; }
    public int? SourceServiceId { get; init; }
    public int? TargetServiceId { get; init; }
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
