using System.ComponentModel.DataAnnotations;

namespace PayPlanner.Api.Models.Requests;

public sealed record RequestTerminationRefund(Guid DraftId, Guid DraftVersion, Guid ReconciliationVersionId,
    Guid? SignatureExceptionId, [property: Required, MaxLength(1024)] string Version,
    [property: Range(1, int.MaxValue)] int MoneyAccountId, [property: Range(1, int.MaxValue)] int AssigneeId,
    [property: Range(1, int.MaxValue)] int DetailsDocumentId, [property: Range(1, int.MaxValue)] int DetailsDocumentVersion,
    [property: Required, MaxLength(160)] string RecipientName, [property: Required, MaxLength(40)] string RecipientAccount,
    DateOnly? DueDate, bool ReplaceBalanceCredit = false);
