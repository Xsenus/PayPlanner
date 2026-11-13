namespace PayPlanner.Api.Models.Responses;

public sealed record ContractStatusSummaryDto(int Total, IReadOnlyList<ContractStatusCountDto> ByStatus);

public sealed record ContractStatusCountDto(string? Status, int Count);
