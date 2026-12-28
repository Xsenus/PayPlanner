namespace PayPlanner.Api.Models.Requests;

public class InvoiceRulesSettingsRequest
{
    public int MaxClientCasesPerInvoice { get; set; } = 1;
    public int MaxActsPerInvoice { get; set; } = 1;
    // Null preserves the setting for clients without this feature. Zero explicitly clears it.
    public int? CorrectionReviewerUserId { get; set; }
    public int? CorrectionManagerUserId { get; set; }
    public string? InstallmentCaseMode { get; set; }
    public bool? ClosePaymentAfterSave { get; set; }
}
