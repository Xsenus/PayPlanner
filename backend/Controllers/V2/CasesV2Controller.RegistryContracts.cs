using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services;

namespace PayPlanner.Api.Controllers.V2;

public partial class CasesV2Controller
{
    private async Task<IQueryable<ClientCaseContract>?> ResolveRegistryContractLinksAsync(CancellationToken ct)
    {
        var visibility = await _db.ResolveDataVisibilityAsync(User, RolePermissionCatalog.Contracts, ct);
        if (visibility is null) return null;

        var visibleContractIds = _db.Contracts.AsNoTracking().ApplyContractVisibility(visibility).Select(contract => contract.Id);
        return _db.ClientCaseContracts.AsNoTracking()
            .Where(link => visibleContractIds.Contains(link.ContractId) && !string.IsNullOrWhiteSpace(link.Contract.Number));
    }

    private static IQueryable<ClientCase> ApplyRegistryContractFilters(IQueryable<ClientCase> cases,
        IQueryable<ClientCaseContract>? contractLinks, string? contractNumber, string? sortBy, string? sortDir)
    {
        if (contractLinks is null) return cases;
        if (contractNumber?.Trim().ToLowerInvariant() is { Length: > 0 } number)
        {
            cases = cases.Where(item => contractLinks.Any(link =>
                link.ClientCaseId == item.Id && CaseSearchText.Lower(link.Contract.Number)!.Contains(number)));
        }
        if (!string.Equals(sortBy, "contractNumber", StringComparison.OrdinalIgnoreCase)) return cases;

        var byNumber = cases.Select(item => new
        {
            Case = item,
            FirstNumber = contractLinks.Where(link => link.ClientCaseId == item.Id)
                .Select(link => link.Contract.Number)
                .OrderBy(number => number)
                .FirstOrDefault(),
        }).OrderBy(item => item.FirstNumber == null);
        var ordered = string.Equals(sortDir, "desc", StringComparison.OrdinalIgnoreCase)
            ? byNumber.ThenByDescending(item => item.FirstNumber)
            : byNumber.ThenBy(item => item.FirstNumber);
        return ordered.ThenBy(item => item.Case.Id).Select(item => item.Case);
    }

    private static async Task PopulateRegistryContractNumbersAsync(IReadOnlyCollection<ClientCase> cases,
        IQueryable<ClientCaseContract>? contractLinks, CancellationToken ct)
    {
        if (contractLinks is null || cases.Count == 0) return;

        var caseIds = cases.Select(item => item.Id).ToArray();
        var links = await contractLinks.Where(link => caseIds.Contains(link.ClientCaseId))
            .Select(link => new { link.ClientCaseId, link.Contract.Number })
            .Distinct()
            .OrderBy(link => link.Number)
            .ToListAsync(ct);
        var byCaseId = links.ToLookup(link => link.ClientCaseId, link => link.Number);
        foreach (var item in cases)
        {
            item.RegistryContractNumbers = byCaseId[item.Id].ToArray();
        }
    }
}
