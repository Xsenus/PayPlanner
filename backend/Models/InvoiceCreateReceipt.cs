namespace PayPlanner.Api.Models;

// Keep the original outcome even if the invoice or its representative payment is deleted.
public sealed class InvoiceCreateReceipt
{
    public Guid RequestId { get; set; }
    public int ActorUserId { get; set; }
    public int PaymentId { get; set; }
    public int InvoiceId { get; set; }
    public string CommandSha256 { get; set; } = string.Empty;
    public DateTime CreatedAtUtc { get; set; }
}
