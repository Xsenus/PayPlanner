namespace PayPlanner.Api.Models.Requests;

public sealed record RecordContractTerminationReconciliationSignature(
    Guid DraftId, Guid DraftVersion, int CaseId, int DocumentId, int DocumentVersion, bool ConfirmedSigned);

public sealed record ApproveContractTerminationReconciliationSignatureException(
    Guid DraftId, Guid DraftVersion, int CaseId, int DocumentId, int DocumentVersion, bool ConfirmedNoReply);
