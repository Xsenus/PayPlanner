namespace PayPlanner.Api.Models;

public sealed class MoneyOperationInvoiceReversal
{
    public Guid RequestId { get; set; }
    public int MoneyOperationId { get; set; }
    public int CompanyId { get; set; }
    public int ActorUserId { get; set; }
    public DateTime ExpectedUpdatedAt { get; set; }
    public DateTime ReversedAtUtc { get; set; }
    public string Reason { get; set; } = string.Empty;
    public string AllocationsJson { get; set; } = string.Empty;
}
