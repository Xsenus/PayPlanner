namespace PayPlanner.Api.Models.Requests;

public sealed record SaveContractTerminationReconciliationVersionRequest(Guid DraftId, Guid DraftVersion,
    DateOnly Date, string? ReviewVersion, bool Reviewed);
