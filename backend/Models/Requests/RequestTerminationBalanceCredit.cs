using System.ComponentModel.DataAnnotations;

namespace PayPlanner.Api.Models.Requests;

public sealed record RequestTerminationBalanceCredit(Guid DraftId, Guid DraftVersion, Guid ReconciliationVersionId,
    Guid? SignatureExceptionId, [property: Required, MaxLength(1024)] string Version,
    [property: Range(1, int.MaxValue)] int ConsentDocumentId, [property: Range(1, int.MaxValue)] int ConsentDocumentVersion,
    [property: Range(1, int.MaxValue)] int AssigneeId, bool ConfirmedConsent,
    [property: Range(1, int.MaxValue)] int? TargetContractId = null,
    [property: Range(1, int.MaxValue)] int? TargetInvoicePaymentId = null);
