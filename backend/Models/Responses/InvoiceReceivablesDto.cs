namespace PayPlanner.Api.Models.Responses;

public sealed record InvoiceReceivablesDto(
    decimal TotalOutstanding, int InvoiceCount, int CounterpartyCount, IReadOnlyList<InvoiceDebtorDto> Debtors);

public sealed record InvoiceDebtorDto(string Name, decimal Outstanding, int InvoiceCount);
