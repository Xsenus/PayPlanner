namespace PayPlanner.Api.Models.Responses;

public sealed record ContractTerminationWorkTaskDto(int Id, string Title, string? CaseTitle, string Status,
    bool CanInclude, DateOnly? CompletedOn, long WorkSeconds, bool HasCompleteTime, string? ReviewNote);

public sealed record ContractTerminationTariffDto(int Id, string Name, string Unit, decimal Price);

public sealed record ContractTerminationWorkLineDto(int? TaskId, string Description, string Unit, decimal Quantity,
    decimal Rate, decimal Amount, long? WorkSeconds, int? ServiceId);

public sealed record ContractTerminationWorkResultDto(decimal WorkTotal, decimal PaidTotal, decimal Difference,
    string Settlement, string Mode, IReadOnlyList<ContractTerminationWorkLineDto> Lines, string? DecisionNote,
    DateTime? ConfirmedAtUtc = null);

public sealed record ContractTerminationWorkReviewDto(DateOnly Date, string Version, decimal PaidTotal,
    IReadOnlyList<ContractTerminationWorkTaskDto> Tasks, IReadOnlyList<ContractTerminationTariffDto> Tariffs,
    ContractTerminationWorkResultDto? Saved, bool NeedsReview, ContractTerminationServiceActDto? ServiceAct = null);

public sealed record ContractTerminationServiceActDto(string State, string Message, int? ActId = null,
    string? Number = null, string? InvoiceNumber = null, string? Version = null);

public sealed record CalculateContractTerminationWorkDto(ContractTerminationWorkResultDto Result, string ResultVersion, Guid? DraftVersion = null);
