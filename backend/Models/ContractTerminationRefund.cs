namespace PayPlanner.Api.Models;

public sealed class ContractTerminationRefund
{
    public const string ReferencePrefix = "PP-TERM-REFUND-";

    public static string Reference(Guid processId) => $"{ReferencePrefix}{processId:N}";

    public Guid ProcessId { get; set; }
    public Guid ReconciliationVersionId { get; set; }
    public Guid? SignatureExceptionId { get; set; }
    public int ClosingDocumentId { get; set; }
    public int ClosingDocumentVersion { get; set; }
    public int DetailsDocumentId { get; set; }
    public int DetailsDocumentVersion { get; set; }
    public int CompanyId { get; set; }
    public int MoneyAccountId { get; set; }
    public string RecipientAccountKey { get; set; } = string.Empty;
    public string RecipientAccountTail { get; set; } = string.Empty;
    public string RecipientName { get; set; } = string.Empty;
    public long AmountMinor { get; set; }
    public string Purpose { get; set; } = string.Empty;
    public int RefundTaskId { get; set; }
    public TaskJournalItem RefundTask { get; set; } = null!;
    public ContractTerminationRefundOrder? PaymentOrder { get; set; }
    public int? EscalationTaskId { get; set; }
    public TaskJournalItem? EscalationTask { get; set; }
    public DateTime RequestedAtUtc { get; set; }
    public int? DebitOperationId { get; set; }
    public MoneyOperation? DebitOperation { get; set; }
    public DateTime? ConfirmedAtUtc { get; set; }
    public int? FollowUpTaskId { get; set; }
    public TaskJournalItem? FollowUpTask { get; set; }
}
