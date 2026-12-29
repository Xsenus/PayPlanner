namespace PayPlanner.Api.Models.Responses;

public sealed record BankStatementPendingDto(int[] BatchIds);

public sealed record BankStatementClaimDto(string ClaimId, DateTime ExpiresAt);

public sealed record BankStatementSeenDto(bool Seen);
