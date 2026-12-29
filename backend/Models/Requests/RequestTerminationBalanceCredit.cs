using System.ComponentModel.DataAnnotations;

namespace PayPlanner.Api.Models.Requests;

public sealed record RequestTerminationBalanceCredit(Guid DraftId, Guid DraftVersion, Guid ReconciliationVersionId,
    Guid? SignatureExceptionId, [Required, MaxLength(1024)] string Version,
    [Range(1, int.MaxValue)] int ConsentDocumentId, [Range(1, int.MaxValue)] int ConsentDocumentVersion,
    [Range(1, int.MaxValue)] int AssigneeId, bool ConfirmedConsent,
    [Range(1, int.MaxValue)] int? TargetContractId = null,
    [Range(1, int.MaxValue)] int? TargetInvoicePaymentId = null);
