namespace PayPlanner.Api.Models.Responses;

public sealed record ContractStatusSummaryDto(int Total, IReadOnlyList<ContractStatusCountDto> ByStatus,
    ContractStatusCountDto? SignedInPeriod = null, ContractStatusCountDto? TerminatedInPeriod = null);

public sealed record ContractStatusCountDto(string? Status, int Count, decimal? FixedAmount = null, int FixedAmountCount = 0);
