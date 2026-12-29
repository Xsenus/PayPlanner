using System.ComponentModel.DataAnnotations;

namespace PayPlanner.Api.Models.Requests;

public sealed record RecordContractTerminationWorkDisputeRequest(
    Guid DraftId, Guid DraftVersion, int CaseId, [Required, MaxLength(16)] string Action,
    [Required, MaxLength(2000)] string Details);

public sealed record SendContractTerminationWorkDetailsRequest(
    Guid DraftId, Guid DraftVersion, Guid DisputeId, int CaseId, [Required, MaxLength(1024)] string Version);

public sealed record ResolveContractTerminationWorkDisputeRequest(
    Guid DraftId, Guid DraftVersion, Guid DisputeId, int DocumentId, int DocumentVersion,
    [Required, MaxLength(2000)] string Note, bool Confirmed);
