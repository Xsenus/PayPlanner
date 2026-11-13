namespace PayPlanner.Api.Models.Responses;

public sealed record InvoiceReceivablesDto(
    decimal TotalOutstanding, int InvoiceCount, int CounterpartyCount, IReadOnlyList<InvoiceDebtorDto> Debtors);

public sealed record InvoiceDebtorDto(string Name, decimal Outstanding, int InvoiceCount)
{
    public IReadOnlyList<ReceivableInvoiceDto> Invoices { get; init; } = [];
}

public sealed record ReceivableInvoiceDto(int Id, string Number, DateOnly Date, decimal OutstandingAmount);
