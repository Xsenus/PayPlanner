using System.ComponentModel.DataAnnotations;

namespace PayPlanner.Api.Models.Requests;

public sealed class CalculateContractTerminationWorkRequest
{
    public Guid DraftId { get; init; }
    public Guid DraftVersion { get; init; }
    [Required, MaxLength(1024)] public string Version { get; init; } = string.Empty;
    [Required, MaxLength(20)] public string Mode { get; init; } = string.Empty;
    [MaxLength(1000)] public string? DecisionNote { get; init; }
    [MaxLength(1024)] public string? ResultVersion { get; init; }
    [Required, MaxLength(300)] public ContractTerminationWorkLineRequest[] Lines { get; init; } = [];
}

public sealed class ContractTerminationWorkLineRequest
{
    public int? TaskId { get; init; }
    [MaxLength(500)] public string? Description { get; init; }
    [MaxLength(32)] public string? Unit { get; init; }
    public decimal Quantity { get; init; } = 1m;
    public decimal Rate { get; init; }
    public bool UseRecordedTime { get; init; }
    public int? ServiceId { get; init; }
}
