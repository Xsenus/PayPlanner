namespace PayPlanner.Api.Models;

public sealed class ActCreateReceipt
{
    public int ActorUserId { get; set; }
    public Guid RequestId { get; set; }
    public int ActId { get; set; }
    public string PayloadIdentity { get; set; } = string.Empty;
}
