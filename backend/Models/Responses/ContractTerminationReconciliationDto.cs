namespace PayPlanner.Api.Models.Responses;

public sealed record ContractTerminationReconciliationRowDto(DateOnly Date, string Kind, int SourceId,
    string? Number, decimal Amount, decimal Debit, decimal Credit);

public sealed record ContractTerminationReconciliationDto(string CompanyName, string CounterpartyName, DateOnly From, DateOnly Through,
    decimal OpeningBalance, decimal Charged, decimal Adjustments, decimal Paid, decimal ReturnedOrCredited, decimal Balance,
    IReadOnlyList<ContractTerminationReconciliationRowDto> Rows);
