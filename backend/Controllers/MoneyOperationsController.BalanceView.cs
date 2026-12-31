using PayPlanner.Api.Models;
using PayPlanner.Api.Services;

namespace PayPlanner.Api.Controllers;

public partial class MoneyOperationsController
{
    private static string? NormalizeBalanceCurrency(string? currency)
        => string.IsNullOrWhiteSpace(currency) ? null : currency.Trim().ToUpperInvariant();

    private static bool ValidBalanceFilters(DateTime? from, DateTime? to, int? companyId, string? currency)
        => companyId is null or > 0
            && (currency is null || (currency.Length == 3 && currency.All(character => character is >= 'A' and <= 'Z')))
            && (!from.HasValue || !to.HasValue || from.Value.Date <= to.Value.Date);

    private IQueryable<MoneyOperationQueryRow> BalanceJournalQuery(
        DateTime? from, DateTime? to, MoneyOperationSource? source, MoneyOperationDirection? direction,
        MoneyOperationAccountingType? accountingType, int? moneyAccountId, string? accountName,
        string? categoryName, string? search, DataVisibilityAccess visibility, bool balanceScope,
        int? companyId, string? currency, int[] matchingBatchIds)
    {
        var query = ApplyMoneyOperationVisibility(
            BuildMoneyOperationsQuery(from, balanceScope ? null : to, source, direction, accountingType,
                moneyAccountId, accountName, categoryName, search, matchingBatchIds),
            visibility);

        if (!balanceScope) return query;
        if (to.HasValue && to.Value.Date < DateTime.MaxValue.Date)
        {
            var endExclusive = to.Value.Date.AddDays(1);
            query = query.Where(item => item.Date < endExclusive);
        }
        if (companyId.HasValue) query = query.Where(item => item.CompanyId == companyId.Value);
        if (currency is not null) query = query.Where(item => item.Currency != null && item.Currency.Trim().ToUpper() == currency);
        return query;
    }
}
