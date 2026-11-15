namespace PayPlanner.Api.Models.Responses;

public class PayablesDashboardDto
{
    public DateOnly AsOfDate { get; set; }

    public decimal TotalOutstanding { get; set; }

    public decimal OverdueOutstanding { get; set; }

    public decimal UpcomingOutstanding { get; set; }
    public int UpcomingDays { get; set; }

    public int UpcomingPaymentCount { get; set; }
    public int UpcomingPaymentPage { get; set; }

    public IReadOnlyList<UpcomingPayableDto> UpcomingPayments { get; set; } = [];

    public int SupplierCount { get; set; }
    public int? SupplierPage { get; set; }
    public int SupplierGroupCount { get; set; }
    public int? LocatedSupplierPage { get; set; }

    public int PaymentCount { get; set; }

    public List<PayablesDueBucketDto> DueBuckets { get; set; } = new();

    public List<PayablesSupplierGroupDto> Suppliers { get; set; } = new();
}

public sealed record UpcomingPayableDto(int Id, string SupplierName, string? AccountNumber, DateOnly DueDate, decimal OutstandingAmount)
{
    public bool CanOpenPayment { get; init; }
    public int? ExpenseInvoiceId { get; init; }
    public string? DescriptionPreview { get; init; }
    public decimal OverdueOutstanding { get; init; }
}

public class PayablesDueBucketDto
{
    public string Key { get; set; } = string.Empty;

    public string Label { get; set; } = string.Empty;

    public decimal Amount { get; set; }

    public int Count { get; set; }
}

public class PayablesSupplierGroupDto
{
    public string? GroupKey { get; set; }

    public int? SupplierId { get; set; }

    public string SupplierName { get; set; } = string.Empty;

    public decimal TotalOutstanding { get; set; }

    public decimal OverdueOutstanding { get; set; }

    public DateTime? NearestDueDate { get; set; }

    public int PaymentCount { get; set; }
    public int? VisiblePaymentCount { get; set; }
    public int? DocumentPage { get; set; }

    public int CaseCount { get; set; }

    public IReadOnlyList<UpcomingPayableDto> OutstandingPayments { get; set; } = [];
}
