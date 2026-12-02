namespace PayPlanner.Api.Models.Requests;

public sealed record SendClientReconciliationEmail(
    int CompanyId, int ContractId, Guid AttemptId, string Recipient, Guid? PreviousAttemptId = null);
