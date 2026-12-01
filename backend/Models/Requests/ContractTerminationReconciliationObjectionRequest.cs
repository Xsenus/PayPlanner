namespace PayPlanner.Api.Models.Requests;

public sealed record ContractTerminationReconciliationObjectionRequest(Guid DraftId, Guid DraftVersion, string? Details, decimal? DisputedAmount = null);

public sealed record ContractTerminationDisputeDocumentRequest(int CaseId, int DocumentId, int DocumentVersion);

public sealed record RecordContractTerminationReconciliationDisputeProtocolRequest(
    Guid DraftId, Guid DraftVersion, ContractTerminationDisputeDocumentRequest? SignedAct, ContractTerminationDisputeDocumentRequest? Protocol,
    string? Details, decimal? DisputedAmount, bool Confirmed);

public sealed record EscalateContractTerminationReconciliationObjectionRequest(Guid DraftId, Guid DraftVersion);

public sealed record RejectContractTerminationReconciliationObjectionRequest(Guid DraftId, Guid DraftVersion, string? Reason);

public sealed record ResolveContractTerminationReconciliationObjectionRequest(Guid DraftId, Guid DraftVersion, bool Confirmed);
