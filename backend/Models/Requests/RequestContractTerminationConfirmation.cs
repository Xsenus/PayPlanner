using System.ComponentModel.DataAnnotations;

namespace PayPlanner.Api.Models.Requests;

public sealed class RequestContractTerminationConfirmation
{
    [Range(1, int.MaxValue)]
    public int CaseId { get; set; }

    public Guid? DraftId { get; set; }
    public Guid? DraftVersion { get; set; }
    public DateTime TerminationDate { get; set; }

    [Required, StringLength(1024)]
    public string PreviewVersion { get; set; } = string.Empty;

    [StringLength(1024)]
    public string? ReviewedVersion { get; set; }

    [Required, StringLength(2000)]
    public string Terms { get; set; } = string.Empty;

    [StringLength(1000)]
    public string? Reason { get; set; }

    [StringLength(2000)]
    public string? FinancialTerms { get; set; }
}
