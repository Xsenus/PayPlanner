using System.Text.Json.Serialization;

namespace PayPlanner.Api.Models;

public class MoneyOperation
{
    public int Id { get; set; }
    public MoneyOperationSource Source { get; set; }
    public MoneyOperationDirection Direction { get; set; }
    public MoneyOperationAccountingType AccountingType { get; set; }
    public int? MoneyAccountId { get; set; }
    public MoneyAccount? MoneyAccount { get; set; }
    public string? AccountName { get; set; }
    public string? CounterpartyName { get; set; }
    public int? ResponsibleUserId { get; set; }
    public User? ResponsibleUser { get; set; }
    public int? IncomeTypeId { get; set; }
    public IncomeType? IncomeType { get; set; }
    public string? CategoryName { get; set; }
    public decimal Amount { get; set; }
    public decimal? VatRate { get; set; }
    public decimal? VatAmount { get; set; }
    public string? Currency { get; set; }
    public string? PaymentOrderNumber { get; set; }
    public DateTime Date { get; set; }
    public DateTime? RecognitionDate { get; set; }
    public bool IsAdvancePayment { get; set; }
    public string? Purpose { get; set; }
    public string? PaidInvoiceNumber { get; set; }
    public decimal? PaidAmount { get; set; }
    public string? ProjectName { get; set; }
    public string? DirectionName { get; set; }
    public string? SalesPointName { get; set; }
    public int? PaymentPriority { get; set; }
    public string? PaidAccountName { get; set; }
    public int? LinkedInvoiceId { get; set; }
    public Invoice? LinkedInvoice { get; set; }
    // Response-only state: a redacted pointer must not become an unlink request.
    [System.ComponentModel.DataAnnotations.Schema.NotMapped]
    public bool IsInvoiceLinkProtected { get; internal set; }
    [System.ComponentModel.DataAnnotations.Schema.NotMapped]
    public bool IsBankImportProtected { get; internal set; }
    public MoneyOperationMatchStatus MatchStatus { get; set; } = MoneyOperationMatchStatus.None;
    public DateTime? MatchedAt { get; set; }
    public string? MatchComment { get; set; }
    public int? BankStatementImportBatchId { get; set; }
    public BankStatementImportBatch? BankStatementImportBatch { get; set; }
    // Assigned by the import service, never by the public money-operation form.
    [JsonIgnore]
    public string? SourceMovementKey { get; set; }
    [JsonIgnore]
    public BankLateInvoiceReceipt? LateInvoiceReceipt { get; set; }
    [JsonIgnore]
    public BankLateInvoiceReceipt? ConfirmedLateReceiptRefund { get; set; }
    public bool IsLateInvoiceReceipt => LateInvoiceReceipt != null;
    public bool HasLateReceiptInvoice => LateInvoiceReceipt?.InvoiceId.HasValue == true;
    public bool LateReceiptRefundRequested => LateInvoiceReceipt?.RefundTaskId.HasValue == true;
    public bool LateReceiptRefundConfirmed => LateInvoiceReceipt?.RefundBankOperationId.HasValue == true;
    public bool LateReceiptBalanceCredited => LateInvoiceReceipt?.BalanceTransactionId.HasValue == true;
    public bool IsLateReceiptRefundDebit => ConfirmedLateReceiptRefund != null;
    public string? LateReceiptRefundReference => LateReceiptRefundRequested ? BankLateInvoiceReceipt.RefundReference(Id) : null;
    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
    // A legacy PUT can omit the version. An explicit null means the editor
    // opened a historical operation that had never been timestamped.
    private DateTime? _updatedAt;
    [JsonIgnore]
    internal bool UpdatedAtSpecified { get; private set; }
    public DateTime? UpdatedAt
    {
        get => _updatedAt;
        set
        {
            _updatedAt = value;
            UpdatedAtSpecified = true;
        }
    }
    public ICollection<CashOrder> CashOrders { get; set; } = new List<CashOrder>();
}
