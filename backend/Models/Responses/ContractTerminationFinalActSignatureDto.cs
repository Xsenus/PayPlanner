namespace PayPlanner.Api.Models.Responses;

public sealed record ContractTerminationFinalActSignatureDto(
    string? ReviewVersion = null, DateOnly? PeriodFrom = null, DateOnly? PeriodTo = null,
    DateTime? SignedAtUtc = null, ContractTerminationConfirmationDto? Document = null,
    bool ManagerAssigned = false, int? ReviewTaskId = null);
