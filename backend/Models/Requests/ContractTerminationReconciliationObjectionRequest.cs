namespace PayPlanner.Api.Models.Requests;

public sealed record ContractTerminationReconciliationObjectionRequest(Guid DraftId, Guid DraftVersion, string? Details);

public sealed record EscalateContractTerminationReconciliationObjectionRequest(Guid DraftId, Guid DraftVersion);

public sealed record RejectContractTerminationReconciliationObjectionRequest(Guid DraftId, Guid DraftVersion, string? Reason);

public sealed record ResolveContractTerminationReconciliationObjectionRequest(Guid DraftId, Guid DraftVersion, bool Confirmed);
