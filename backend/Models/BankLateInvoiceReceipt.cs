namespace PayPlanner.Api.Models;

public sealed class BankLateInvoiceReceipt
{
    public int MoneyOperationId { get; set; }
    public MoneyOperation MoneyOperation { get; set; } = null!;
    public int? InvoiceId { get; set; }
    public Invoice? Invoice { get; set; }
    public int? RefundTaskId { get; set; }
    public TaskJournalItem? RefundTask { get; set; }
}
