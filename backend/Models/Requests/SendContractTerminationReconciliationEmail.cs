namespace PayPlanner.Api.Models.Requests;

public sealed record SendContractTerminationReconciliationEmail(
    Guid DraftId, Guid DraftVersion, Guid AttemptId, string Recipient, Guid? PreviousAttemptId = null);
