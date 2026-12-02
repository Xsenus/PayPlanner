namespace PayPlanner.Api.Models;

public sealed class ContractTerminationFinalActSignature
{
    public Guid ProcessId { get; set; }
    public ContractTerminationProcess Process { get; set; } = null!;
    public int CompanyId { get; set; }
    public int? ClientId { get; set; }
    public int? LegalEntityId { get; set; }
    public string ContentSha256 { get; set; } = string.Empty;
    public int CaseId { get; set; }
    public int SignedDocumentId { get; set; }
    public ClientCaseDocument SignedDocument { get; set; } = null!;
    public int SignedDocumentVersion { get; set; }
    public DateTime RecordedAtUtc { get; set; }
    public int RecordedByUserId { get; set; }
    public int? ReviewTaskId { get; set; }
    public TaskJournalItem? ReviewTask { get; set; }
}
