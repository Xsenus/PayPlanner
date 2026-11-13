namespace PayPlanner.Api.Models.Responses;

public sealed record ContractStatusSummaryDto(int Total, IReadOnlyList<ContractStatusCountDto> ByStatus,
    ContractStatusCountDto? SignedInPeriod = null, ContractStatusCountDto? TerminatedInPeriod = null,
    IReadOnlyList<ContractCounterpartyActivityDto>? ByCounterpartyRole = null);

public sealed record ContractCounterpartyActivityDto(string? Role, ContractStatusCountDto Signed, ContractStatusCountDto Terminated);

public sealed record ContractStatusCountDto(string? Status, int Count, decimal? FixedAmount = null, int FixedAmountCount = 0);
