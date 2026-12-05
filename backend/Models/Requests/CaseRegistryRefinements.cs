using System.ComponentModel.DataAnnotations;

namespace PayPlanner.Api.Models.Requests;

public sealed class CaseRegistryRefinements
{
    [MaxLength(160)]
    public string? Stage { get; init; }

    [MaxLength(64)]
    public string? CaseNumber { get; init; }

    [MaxLength(256)]
    public string? CaseTitle { get; init; }

    [MaxLength(256)]
    public string? ClientName { get; init; }

    [MaxLength(200)]
    public string? CourtName { get; init; }

    [MaxLength(100)]
    public string? CourtCaseNumber { get; init; }

    [MaxLength(160)]
    public string? ContractNumber { get; init; }

    public DateOnly? HearingFrom { get; init; }

    public DateOnly? HearingTo { get; init; }

    public DateOnly? DueFrom { get; init; }

    public DateOnly? DueTo { get; init; }

    public DateOnly? CreatedFrom { get; init; }

    public DateOnly? CreatedTo { get; init; }

    public DateOnly? UpdatedFrom { get; init; }

    public DateOnly? UpdatedTo { get; init; }

    public decimal? MinIncomeTotal { get; init; }

    public decimal? MaxIncomeTotal { get; init; }

    public decimal? MinPaid { get; init; }

    public decimal? MaxPaid { get; init; }

    public decimal? MinDebt { get; init; }

    public decimal? MaxDebt { get; init; }

    public int[]? ResponsibleUserIds { get; init; }
}
