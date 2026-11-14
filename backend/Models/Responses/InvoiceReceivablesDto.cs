namespace PayPlanner.Api.Models.Responses;

public sealed record InvoiceReceivablesDto(
    decimal TotalOutstanding, int InvoiceCount, int CounterpartyCount, IReadOnlyList<InvoiceDebtorDto> Debtors)
{
    public int DebtorPage { get; init; } = 1;
    public int? LocatedDebtorPage { get; init; }
    public DateOnly AsOfDate { get; init; }
    public decimal OverdueOutstanding { get; init; }
}

public sealed record InvoiceDebtorDto(string Name, decimal Outstanding, int InvoiceCount)
{
    public string? GroupKey { get; init; }
    public decimal OverdueOutstanding { get; init; }
    public int DocumentPage { get; init; } = 1;
    public IReadOnlyList<ReceivableInvoiceDto> Invoices { get; init; } = [];
}

public sealed record ReceivableInvoiceDto(
    int Id, string Number, DateOnly Date, decimal OutstandingAmount, decimal OverdueOutstanding);
