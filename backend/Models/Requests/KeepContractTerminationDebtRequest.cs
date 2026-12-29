using System.ComponentModel.DataAnnotations;

namespace PayPlanner.Api.Models.Requests;

public sealed record KeepContractTerminationDebtRequest(Guid DraftId, Guid DraftVersion, Guid ReconciliationVersionId,
    Guid? SignatureExceptionId, [Required, MaxLength(1024)] string Version);
