using System.Globalization;

namespace PayPlanner.Api.Models;

public sealed class BankLateInvoiceReceipt
{
    public int MoneyOperationId { get; set; }
    public MoneyOperation MoneyOperation { get; set; } = null!;
    public int? InvoiceId { get; set; }
    public Invoice? Invoice { get; set; }
    public int? RefundTaskId { get; set; }
    public TaskJournalItem? RefundTask { get; set; }
    public int? RefundBankOperationId { get; set; }
    public MoneyOperation? RefundBankOperation { get; set; }
    public string? CounterpartyAccountKey { get; set; }
    public int? BalanceTransactionId { get; set; }
    public ClientBalanceTransaction? BalanceTransaction { get; set; }
    public int? ConsentDocumentId { get; set; }
    public ClientCaseDocument? ConsentDocument { get; set; }
    public int? ConsentDocumentVersion { get; set; }

    internal const string RefundReferencePrefix = "PP-REFUND-";
    internal static string RefundReference(int receiptId) => RefundReferencePrefix + receiptId.ToString(CultureInfo.InvariantCulture);
}
