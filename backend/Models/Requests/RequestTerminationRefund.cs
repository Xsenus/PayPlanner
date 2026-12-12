using System.ComponentModel.DataAnnotations;

namespace PayPlanner.Api.Models.Requests;

public sealed record RequestTerminationRefund(Guid DraftId, Guid DraftVersion, Guid ReconciliationVersionId,
    Guid? SignatureExceptionId, [property: Required, MaxLength(1024)] string Version,
    [property: Range(1, int.MaxValue)] int MoneyAccountId, [property: Range(1, int.MaxValue)] int AssigneeId,
    [property: Range(1, int.MaxValue)] int DetailsDocumentId, [property: Range(1, int.MaxValue)] int DetailsDocumentVersion,
    [property: Required, MaxLength(160)] string RecipientName, [property: Required, MaxLength(40)] string RecipientAccount,
    DateOnly? DueDate, bool ReplaceBalanceCredit = false, RequestTerminationRefundSplit? Split = null);

public sealed record RequestTerminationRefundSplit(decimal RefundAmount,
    [property: Range(1, int.MaxValue)] int ConsentDocumentId,
    [property: Range(1, int.MaxValue)] int ConsentDocumentVersion,
    bool ConfirmedConsent,
    [property: Range(1, int.MaxValue)] int? TargetContractId = null,
    [property: Range(1, int.MaxValue)] int? TargetInvoicePaymentId = null);

public sealed record RecordTerminationRefundOrder(
    [property: Range(1, int.MaxValue)] int TaskId,
    [property: Required, MaxLength(32)] string Number,
    DateOnly OrderDate);

public sealed record RequestTerminationRefundDetails([Required, MaxLength(1024)] string Version);

public sealed record ConfirmTerminationRefundDetails(
    [Required, MaxLength(1024)] string Version,
    [Range(1, int.MaxValue)] int TaskId,
    [Range(1, int.MaxValue)] int DocumentId,
    [Range(1, int.MaxValue)] int DocumentVersion);
