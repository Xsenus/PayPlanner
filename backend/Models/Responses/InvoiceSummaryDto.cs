namespace PayPlanner.Api.Models.Responses;

public class InvoiceSummaryDto
{
    public InvoiceSummaryBucketDto Total { get; set; } = new();
    public InvoiceSummaryBucketDto Pending { get; set; } = new();
    public InvoiceSummaryBucketDto Paid { get; set; } = new();
    public InvoiceSummaryBucketDto Overdue { get; set; } = new();
    public decimal OverdueOutstanding { get; set; }
    public int OutstandingInvoiceCount { get; set; }
    public InvoiceSettlementSummaryDto? IncomeSettlement { get; set; }
    public InvoiceSettlementSummaryDto? ExpenseSettlement { get; set; }
    public InvoiceOverdueAgingDto OverdueAging { get; set; } = new();
    public IReadOnlyList<DocumentWorkflowStatusCountDto> ByWorkflowStatus { get; set; } = [];
}

public sealed record DocumentWorkflowStatusCountDto(string? Status, int Count);
public sealed record InvoiceSettlementSummaryDto(decimal Paid, decimal Outstanding, int Count, DateTime? LastPaymentDate = null,
    int? LastPaymentInvoiceId = null, string? LastPaymentInvoiceNumber = null)
{
    public decimal? LastPaymentInvoicePaidAmount { get; init; }
    public DateTime? LastInvoiceDate { get; init; }
    public int? LastInvoiceId { get; init; }
    public string? LastInvoiceNumber { get; init; }
    public int OutstandingInvoiceCount { get; init; }
    public decimal CancelledOutstanding { get; init; }
}

public class InvoiceSummaryBucketDto
{
    public decimal Amount { get; set; }
    public int Count { get; set; }
}

public class InvoiceOverdueAgingDto
{
    public decimal Day0To10 { get; set; }
    public decimal Day11To30 { get; set; }
    public decimal Day31To60 { get; set; }
    public decimal Day61To90 { get; set; }
    public decimal Day91Plus { get; set; }
    public decimal Total { get; set; }
}
