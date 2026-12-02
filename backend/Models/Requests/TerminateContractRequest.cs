using System;
using System.ComponentModel.DataAnnotations;

namespace PayPlanner.Api.Models.Requests;

public class TerminateContractRequest
{
    [Required]
    [StringLength(1024)]
    public string ExpectedVersion { get; set; } = string.Empty;

    public Guid? DraftId { get; set; }
    public Guid? DraftVersion { get; set; }
    public Guid? ReconciliationVersionId { get; set; }
    public Guid? SignatureExceptionId { get; set; }

    public int? ConfirmationDocumentId { get; set; }

    [Required]
    public DateTime TerminationDate { get; set; }

    [StringLength(1000)]
    public string? Reason { get; set; }

    [Required]
    [StringLength(2000, MinimumLength = 1)]
    public string Terms { get; set; } = string.Empty;

    [StringLength(2000)]
    public string? FinancialTerms { get; set; }
}
