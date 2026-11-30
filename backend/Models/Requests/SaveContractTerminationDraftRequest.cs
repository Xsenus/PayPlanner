using System.ComponentModel.DataAnnotations;

namespace PayPlanner.Api.Models.Requests;

public sealed class SaveContractTerminationDraftRequest
{
    public Guid? DraftId { get; set; }
    public Guid? DraftVersion { get; set; }
    public DateTime? TerminationDate { get; set; }
    public int? ConfirmationDocumentId { get; set; }
    public bool ClearConfirmation { get; set; }

    [MaxLength(100)]
    public ContractTerminationInstallmentDecision[]? InstallmentDecisions { get; set; }

    [StringLength(1024)]
    public string? ReviewedVersion { get; set; }

    [StringLength(2000)]
    public string? Terms { get; set; }

    [StringLength(1000)]
    public string? Reason { get; set; }

    [StringLength(2000)]
    public string? FinancialTerms { get; set; }
}
