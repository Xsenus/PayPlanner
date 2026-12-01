namespace PayPlanner.Api.Models.Requests;

public sealed record RecordContractTerminationFinalActSignature(string ReviewVersion,
    int CaseId, int DocumentId, int DocumentVersion, bool ConfirmedSigned);
