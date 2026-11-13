namespace PayPlanner.Api.Models;

// The receipt survives invoice deletion so a delayed retry cannot recreate it.
public sealed class InvoiceCreateReceipt
{
    public int ActorUserId { get; set; }
    public Guid RequestId { get; set; }
    public int PaymentId { get; set; }
    public string PayloadIdentity { get; set; } = string.Empty;
}
