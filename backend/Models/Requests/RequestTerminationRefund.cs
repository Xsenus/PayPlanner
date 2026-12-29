using System.ComponentModel.DataAnnotations;

namespace PayPlanner.Api.Models.Requests;

public sealed record RequestTerminationRefund(Guid DraftId, Guid DraftVersion, Guid ReconciliationVersionId,
    Guid? SignatureExceptionId, [Required, MaxLength(1024)] string Version,
    [Range(1, int.MaxValue)] int MoneyAccountId, [Range(1, int.MaxValue)] int AssigneeId,
    [Range(1, int.MaxValue)] int DetailsDocumentId, [Range(1, int.MaxValue)] int DetailsDocumentVersion,
    [Required, MaxLength(160)] string RecipientName, [Required, MaxLength(40)] string RecipientAccount,
    DateOnly? DueDate, bool ReplaceBalanceCredit = false, RequestTerminationRefundSplit? Split = null);

public sealed record RequestTerminationRefundSplit(decimal RefundAmount,
    [Range(1, int.MaxValue)] int ConsentDocumentId,
    [Range(1, int.MaxValue)] int ConsentDocumentVersion,
    bool ConfirmedConsent,
    [Range(1, int.MaxValue)] int? TargetContractId = null,
    [Range(1, int.MaxValue)] int? TargetInvoicePaymentId = null);

public sealed record RecordTerminationRefundOrder(
    [Range(1, int.MaxValue)] int TaskId,
    [Required, MaxLength(32)] string Number,
    DateOnly OrderDate);

public sealed record RequestTerminationRefundDetails([Required, MaxLength(1024)] string Version);

public sealed record ConfirmTerminationRefundDetails(
    [Required, MaxLength(1024)] string Version,
    [Range(1, int.MaxValue)] int TaskId,
    [Range(1, int.MaxValue)] int DocumentId,
    [Range(1, int.MaxValue)] int DocumentVersion);
