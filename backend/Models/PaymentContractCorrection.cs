using System.ComponentModel.DataAnnotations;

namespace PayPlanner.Api.Models;

// The immutable references belong to a review, not a replacement payment.
// A deletion of the source must never cascade into its approval history.
public sealed class PaymentContractCorrection
{
    public const string Pending = "pending";
    public const string Approved = "approved";
    public const string Rejected = "rejected";
    public const string Withdrawn = "withdrawn";

    public Guid Id { get; init; }
    public int InvoicePaymentId { get; init; }
    public int InvoiceId { get; init; }
    public int PaymentId { get; init; }
    public int? SourceContractId { get; init; }
    public int TargetContractId { get; init; }
    [MaxLength(64)]
    public string SourceVersion { get; init; } = string.Empty;
    [MaxLength(64)]
    public string TargetVersion { get; init; } = string.Empty;
    [MaxLength(160)]
    public string? SourceContractNumber { get; init; }
    [MaxLength(160)]
    public string TargetContractNumber { get; init; } = string.Empty;
    [MaxLength(1000)]
    public string Reason { get; init; } = string.Empty;
    public int RequestedByUserId { get; init; }
    public DateTime RequestedAt { get; init; }
    [ConcurrencyCheck]
    [MaxLength(16)]
    public string Status { get; set; } = Pending;
    public int? DecisionByUserId { get; set; }
    public DateTime? DecidedAt { get; set; }
    [MaxLength(1000)]
    public string? DecisionComment { get; set; }
}
