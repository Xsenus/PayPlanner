namespace PayPlanner.Api.Models.Requests;

public sealed record CreateContractTerminationServiceActRequest(Guid DraftId, Guid DraftVersion, string Version);
