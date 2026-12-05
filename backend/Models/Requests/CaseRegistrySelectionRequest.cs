using System.ComponentModel.DataAnnotations;

namespace PayPlanner.Api.Models.Requests;

public sealed class CaseRegistrySelectionRequest
{
    public const int MaximumCases = 500;

    [Required, MinLength(1), MaxLength(MaximumCases)]
    public int[] Ids { get; init; } = [];

    public string? SortBy { get; init; }

    public string? SortDir { get; init; }
}
