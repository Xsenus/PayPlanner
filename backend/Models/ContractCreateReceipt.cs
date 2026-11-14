namespace PayPlanner.Api.Models;

// Keep the receipt after deletion so a retry cannot recreate the contract.
public sealed class ContractCreateReceipt
{
    public int ActorUserId { get; set; }
    public Guid RequestId { get; set; }
    public int ContractId { get; set; }
    public string PayloadIdentity { get; set; } = string.Empty;
}
