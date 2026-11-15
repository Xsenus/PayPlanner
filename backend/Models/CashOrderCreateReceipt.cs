namespace PayPlanner.Api.Models;

public sealed class CashOrderCreateReceipt
{
    public int ActorUserId { get; set; }
    public Guid RequestId { get; set; }
    public int CashOrderId { get; set; }
    public string PayloadIdentity { get; set; } = string.Empty;
}
