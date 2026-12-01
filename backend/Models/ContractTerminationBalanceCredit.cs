namespace PayPlanner.Api.Models;

public sealed class ContractTerminationBalanceCredit
{
    public Guid ProcessId { get; set; }
    public Guid ReconciliationVersionId { get; set; }
    public Guid? SignatureExceptionId { get; set; }
    public int ClosingDocumentId { get; set; }
    public int ClosingDocumentVersion { get; set; }
    public int ConsentDocumentId { get; set; }
    public int ConsentDocumentVersion { get; set; }
    public int CompanyId { get; set; }
    public int AssigneeId { get; set; }
    public long AmountMinor { get; set; }
    public int? TargetContractId { get; set; }
    public int? TargetInvoicePaymentId { get; set; }
    public string? TargetFingerprint { get; set; }
    public int? BalanceTransactionId { get; set; }
    public ClientBalanceTransaction? BalanceTransaction { get; set; }
    public int? FollowUpTaskId { get; set; }
    public TaskJournalItem? FollowUpTask { get; set; }

    public static string LedgerKey(Guid processId) => $"termination-credit:{processId:N}";
    public static string ApplicationKeyPrefix(Guid processId) => $"termination-credit-application:{processId:N}:";
}
