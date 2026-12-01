namespace PayPlanner.Api.Models;

public sealed class ClientReconciliationVersion
{
    public Guid Id { get; set; }
    public int ClientId { get; set; }
    public int CompanyId { get; set; }
    public int ContractId { get; set; }
    public int ReceiptId { get; set; }
    public int RefundId { get; set; }
    public DateOnly PeriodFrom { get; set; }
    public DateOnly PeriodTo { get; set; }
    public string ContentSha256 { get; set; } = string.Empty;
    public byte[] Pdf { get; set; } = [];
    public int PreparedByUserId { get; set; }
    public DateTime PreparedAtUtc { get; set; }
    public ClientReconciliationEmailDelivery? EmailDelivery { get; set; }
    public ClientReconciliationSignature? Signature { get; set; }
}
