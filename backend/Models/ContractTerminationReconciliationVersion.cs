namespace PayPlanner.Api.Models;

public sealed class ContractTerminationReconciliationVersion
{
    public Guid Id { get; set; }
    public Guid ProcessId { get; set; }
    public ContractTerminationProcess Process { get; set; } = null!;
    public int CompanyId { get; set; }
    public int? ClientId { get; set; }
    public int? LegalEntityId { get; set; }
    public DateOnly PeriodFrom { get; set; }
    public DateOnly PeriodTo { get; set; }
    public string ContentSha256 { get; set; } = string.Empty;
    public string SnapshotJson { get; set; } = string.Empty;
    public byte[] Pdf { get; set; } = [];
    public int PreparedByUserId { get; set; }
    public DateTime PreparedAtUtc { get; set; }
    public ContractTerminationReconciliationEmail? EmailDelivery { get; set; }
    public ContractTerminationReconciliationSignature? Signature { get; set; }
    public ContractTerminationReconciliationObjection? Objection { get; set; }
}
