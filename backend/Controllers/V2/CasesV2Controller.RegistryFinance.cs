using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Services;

namespace PayPlanner.Api.Controllers.V2;

public partial class CasesV2Controller
{
    private enum RegistryPaymentSort
    {
        Total,
        Paid,
        Debt,
    }

    private sealed record RegistryPaymentFilter(
        decimal? MinTotal, decimal? MaxTotal,
        decimal? MinPaid, decimal? MaxPaid, decimal? MinDebt, decimal? MaxDebt,
        RegistryPaymentSort? Sort, bool Descending)
    {
        public bool Includes(ClientCase item) =>
            (!MinTotal.HasValue || item.IncomeTotal >= MinTotal.Value) &&
            (!MaxTotal.HasValue || item.IncomeTotal <= MaxTotal.Value) &&
            (!MinPaid.HasValue || item.IncomePaid >= MinPaid.Value) &&
            (!MaxPaid.HasValue || item.IncomePaid <= MaxPaid.Value) &&
            (!MinDebt.HasValue || item.IncomeOutstanding >= MinDebt.Value) &&
            (!MaxDebt.HasValue || item.IncomeOutstanding <= MaxDebt.Value);

        public decimal SortAmount(ClientCase item) => Sort switch
        {
            RegistryPaymentSort.Total => item.IncomeTotal,
            RegistryPaymentSort.Paid => item.IncomePaid,
            RegistryPaymentSort.Debt => item.IncomeOutstanding,
            _ => 0m,
        };
    }

    private sealed record RegistryPaymentSelection(int[] CaseIds, Dictionary<string, int> StatusCounts);

    private static RegistryPaymentFilter? GetRegistryPaymentFilter(CaseRegistryRefinements? refinements, string? sortBy, string? sortDir)
    {
        RegistryPaymentSort? sort = sortBy?.ToLowerInvariant() switch
        {
            "incometotal" => RegistryPaymentSort.Total,
            "incomepaid" => RegistryPaymentSort.Paid,
            "incomeoutstanding" => RegistryPaymentSort.Debt,
            _ => null,
        };
        if (sort is null && refinements is not (
        { MinIncomeTotal: not null } or { MaxIncomeTotal: not null } or
        { MinPaid: not null } or { MaxPaid: not null } or { MinDebt: not null } or { MaxDebt: not null }))
        {
            return null;
        }

        return new RegistryPaymentFilter(
            refinements?.MinIncomeTotal, refinements?.MaxIncomeTotal,
            refinements?.MinPaid, refinements?.MaxPaid, refinements?.MinDebt, refinements?.MaxDebt,
            sort, string.Equals(sortDir, "desc", StringComparison.OrdinalIgnoreCase));
    }

    private static string? GetRegistryPaymentRangeError(CaseRegistryRefinements? refinements) => refinements switch
    {
        { MinIncomeTotal: { } min, MaxIncomeTotal: { } max } when min > max =>
            "Нижняя граница суммы счетов должна быть не выше верхней.",
        { MinPaid: { } min, MaxPaid: { } max } when min > max =>
            "Нижняя граница суммы оплаты должна быть не выше верхней.",
        { MinDebt: { } min, MaxDebt: { } max } when min > max =>
            "Нижняя граница суммы долга должна быть не выше верхней.",
        _ => null,
    };

    private async Task<RegistryPaymentSelection> ReadRegistryPaymentSelectionAsync(
        IQueryable<ClientCase> query, DataVisibilityAccess paymentsVisibility, RegistryPaymentFilter filter,
        CancellationToken ct)
    {
        // Accumulate only identifiers, sort values and counts. A single batch of case and payment data is enriched at a time.
        var matches = new List<(int CaseId, decimal Amount)>();
        var statusCounts = new Dictionary<string, int>(StringComparer.Ordinal);
        var registryCaseIds = query.Select(item => item.Id);

        var offset = 0;
        while (true)
        {
            var batch = await query.AsNoTracking().Skip(offset).Take(RegistryExportBatchSize)
                .Select(item => new ClientCase { Id = item.Id, Status = item.Status })
                .ToListAsync(ct);
            await ApplyFinanceSummaryAsync(batch, ct, paymentsVisibility, registryCaseIds);
            foreach (var item in batch)
            {
                if (!filter.Includes(item)) continue;
                matches.Add((item.Id, filter.SortAmount(item)));
                var status = item.Status.ToString();
                statusCounts[status] = checked(statusCounts.GetValueOrDefault(status) + 1);
            }
            if (batch.Count < RegistryExportBatchSize) break;
            offset = checked(offset + batch.Count);
        }

        IEnumerable<(int CaseId, decimal Amount)> ordered = filter.Sort is null ? matches
            : filter.Descending ? matches.OrderByDescending(item => item.Amount).ThenBy(item => item.CaseId)
            : matches.OrderBy(item => item.Amount).ThenBy(item => item.CaseId);
        return new RegistryPaymentSelection(ordered.Select(item => item.CaseId).ToArray(), statusCounts);
    }

    private static List<ClientCase> OrderRegistryRowsById(IEnumerable<ClientCase> rows, int[] orderedIds)
    {
        var byId = rows.ToDictionary(item => item.Id);
        return orderedIds.Select(id => byId[id]).ToList();
    }
}
