using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Banking;

namespace PayPlanner.Api.Controllers;

public partial class MoneyOperationsController
{
    // ScopeBatches needs archived identities to check the whole import. Keep its
    // IgnoreQueryFilters isolated from the journal, where archived rows must stay hidden.
    private IQueryable<BankStatementImportBatch> ReadableJournalBatches()
    {
        var batches = _db.BankStatementImportBatches.AsNoTracking();
        return moneyAccess?.Permission.CanView == true
            ? BankStatementImportAccess.ScopeBatches(_db, batches, moneyAccess)
            : batches.Where(_ => false);
    }

    private async Task<int[]> MatchingJournalBatchIdsAsync(string? search, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(search)) return [];
        var term = search.Trim();
        var title = MoneyJournalQuery.ToTitleSearchTerm(term);
        return await ReadableJournalBatches()
            .Where(batch => batch.FileName.Contains(term) || (title != term && batch.FileName.Contains(title)))
            .Select(batch => batch.Id).ToArrayAsync(ct);
    }

    private async Task<List<MoneyOperationListItemDto>> MapJournalRowsAsync(
        List<MoneyOperationQueryRow> rows, CancellationToken ct)
    {
        var ids = rows.Where(row => row.AttachmentBatchId.HasValue)
            .Select(row => row.AttachmentBatchId!.Value).Distinct().ToArray();
        var names = ids.Length == 0 ? new Dictionary<int, string>() : await ReadableJournalBatches()
            .Where(batch => ids.Contains(batch.Id)).Select(batch => new { batch.Id, batch.FileName })
            .ToDictionaryAsync(batch => batch.Id, batch => batch.FileName, ct);
        return rows.Select(row => MapMoneyOperationRow(row,
            row.AttachmentBatchId is int id ? names.GetValueOrDefault(id) : null)).ToList();
    }
}
