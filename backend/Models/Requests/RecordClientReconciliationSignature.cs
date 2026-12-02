namespace PayPlanner.Api.Models.Requests;

public sealed record RecordClientReconciliationSignature(
    int CompanyId, int ContractId, int CaseId, int DocumentId, int DocumentVersion, bool ConfirmedSigned);
