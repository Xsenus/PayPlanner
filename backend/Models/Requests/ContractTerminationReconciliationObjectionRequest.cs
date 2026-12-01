namespace PayPlanner.Api.Models.Requests;

public sealed record ContractTerminationReconciliationObjectionRequest(Guid DraftId, Guid DraftVersion, string? Details);

public sealed record ResolveContractTerminationReconciliationObjectionRequest(Guid DraftId, Guid DraftVersion, bool Confirmed);
