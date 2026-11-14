using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Responses;

namespace PayPlanner.Api.Controllers;

public partial class MoneyOperationsController
{
    public sealed record TransferPairRequest(int ExpenseId, int IncomeId);

    [HttpGet("{id:int}/transfer-candidates")]
    public async Task<ActionResult<IReadOnlyList<MoneyOperationListItemDto>>> GetTransferCandidates(
        int id, CancellationToken ct, [FromQuery] int? candidateId = null)
    {
        if (await RequirePaymentsPermissionAsync(static permission => permission.CanEdit, ct) is { } forbidden)
            return forbidden;
        return await ReadTransferOperationsAsync(id, candidateId, confirmedOnly: false, ct);
    }

    [HttpGet("{id:int}/confirmed-transfer-pair")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public Task<ActionResult<IReadOnlyList<MoneyOperationListItemDto>>> GetConfirmedTransferPair(int id, CancellationToken ct)
        => ReadTransferOperationsAsync(id, null, confirmedOnly: true, ct);

    private async Task<ActionResult<IReadOnlyList<MoneyOperationListItemDto>>> ReadTransferOperationsAsync(
        int id, int? candidateId, bool confirmedOnly, CancellationToken ct)
    {
        var visibility = await ResolveMoneyVisibilityAsync(ct);
        if (visibility is null || moneyAccess?.Permission.CanView != true) return Forbid();
        if (!await CanAccessCustomMoneyOperationAsync(id, visibility, ct)) return NotFound();
        var operation = await _db.MoneyOperations.AsNoTracking().SingleOrDefaultAsync(item => item.Id == id, ct);
        if (operation is null) return NotFound();
        if (!operation.MoneyAccountId.HasValue || operation.Direction is not (MoneyOperationDirection.Expense or MoneyOperationDirection.Income))
            return Ok(Array.Empty<MoneyOperationListItemDto>());

        var opposite = operation.Direction == MoneyOperationDirection.Expense ? MoneyOperationDirection.Income : MoneyOperationDirection.Expense;
        var allowedAccounts = CompanyMoneyAccounts(moneyAccess, forNewOperations: false);
        var accounts = allowedAccounts.Where(account => allowedAccounts.Any(anchor =>
            anchor.Id == operation.MoneyAccountId && anchor.CompanyId == account.CompanyId));
        var candidates = ScopeCompanyMoneyOperations(_db.MoneyOperations.AsNoTracking())
            .Where(item => item.Id != id && item.Direction == opposite && (!candidateId.HasValue || item.Id == candidateId.Value)
                && accounts.Any(account => account.Id == item.MoneyAccountId));
        if (operation.InternalTransferId.HasValue)
        {
            candidates = candidates.Where(item => item.InternalTransferId == operation.InternalTransferId
                && _db.MoneyOperations.Any(anchor => anchor.Id == id && anchor.InternalTransferId == item.InternalTransferId));
        }
        else
        {
            if (confirmedOnly || operation.AccountingType != MoneyOperationAccountingType.Fact || operation.Amount <= 0
                || string.IsNullOrWhiteSpace(operation.Currency) || operation.LinkedInvoiceId.HasValue
                || operation.MatchStatus == MoneyOperationMatchStatus.Matched || operation.IsAdvancePayment)
                return Ok(Array.Empty<MoneyOperationListItemDto>());
            candidates = candidates.Where(item => item.InternalTransferId == null && item.AccountingType == MoneyOperationAccountingType.Fact
                && item.MoneyAccountId != operation.MoneyAccountId && item.Amount == operation.Amount
                && item.Currency != null && operation.Currency != null && item.Currency.ToUpper() == operation.Currency.ToUpper()
                && item.LinkedInvoiceId == null && item.MatchStatus != MoneyOperationMatchStatus.Matched && !item.IsAdvancePayment);
            if (!candidateId.HasValue)
            {
                var from = operation.Date.Date.AddDays(-Math.Min(14, (operation.Date.Date - DateTime.MinValue.Date).Days));
                var remainingDays = (DateTime.MaxValue.Date - operation.Date.Date).Days;
                var to = remainingDays >= 15 ? operation.Date.Date.AddDays(15) : (DateTime?)null;
                candidates = candidates.Where(item => item.Date >= from && (!to.HasValue || item.Date < to.Value));
            }
        }

        var visible = ApplyMoneyOperationVisibility(BuildMoneyOperationsQuery(null, null, null, opposite,
            MoneyOperationAccountingType.Fact, null, null, null, null), visibility);
        var rows = await visible.Where(item => !item.IsReadonly && candidates.Any(candidate => candidate.Id == item.Id))
            .OrderByDescending(item => item.Date).ThenByDescending(item => item.Id).Take(20).ToListAsync(ct);
        Response.Headers.CacheControl = "no-store";
        return Ok(rows.Select(MapMoneyOperationRow).ToArray());
    }

    [HttpPost("transfer-pairs")]
    public Task<IActionResult> ConfirmTransferPair([FromBody] TransferPairRequest request, CancellationToken ct)
        => ChangeTransferPairAsync(request, confirm: true, ct);

    [HttpPost("transfer-pairs/unlink")]
    public Task<IActionResult> UnlinkTransferPair([FromBody] TransferPairRequest request, CancellationToken ct)
        => ChangeTransferPairAsync(request, confirm: false, ct);

    private async Task<IActionResult> ChangeTransferPairAsync(TransferPairRequest request, bool confirm, CancellationToken ct)
    {
        if (await RequirePaymentsPermissionAsync(static permission => permission.CanEdit, ct) is { } forbidden)
            return forbidden;
        if (request.ExpenseId <= 0 || request.IncomeId <= 0 || request.ExpenseId == request.IncomeId)
            return BadRequest("Выберите разные операции списания и зачисления.");

        var ids = new[] { request.ExpenseId, request.IncomeId };
        var visibility = await ResolveMoneyVisibilityAsync(ct);
        if (visibility is null) return Forbid();
        foreach (var id in ids)
            if (!await CanAccessCustomMoneyOperationAsync(id, visibility, ct)) return NotFound();
        var snapshots = await _db.MoneyOperations.AsNoTracking().Where(operation => ids.Contains(operation.Id))
            .OrderBy(operation => operation.Id).ToListAsync(ct);
        if (snapshots.Count != 2) return NotFound();

        await using var mutation = await MoneyMutationScope.BeginAsync(_db, ct);
        var lease = await LeaseMoneyAccountsAsync(snapshots.Select(operation => operation.MoneyAccountId.GetValueOrDefault()),
            static permission => permission.CanEdit, ct, allowExistingBankState: true);
        if (lease.Error is not null) return lease.Error;
        var operations = new Dictionary<int, MoneyOperation>(2);
        foreach (var snapshot in snapshots)
        {
            var operation = await LockMoneyOperationAsync(snapshot, ct);
            if (operation is null) return Conflict("Операции изменились. Обновите журнал и проверьте их ещё раз.");
            if (!await CanAccessCustomMoneyOperationAsync(operation.Id, moneyAccess!.Visibility, ct)) return NotFound();
            operations.Add(operation.Id, operation);
        }

        var expense = operations[request.ExpenseId];
        var income = operations[request.IncomeId];
        if (expense.Direction != MoneyOperationDirection.Expense || income.Direction != MoneyOperationDirection.Income)
            return BadRequest("Укажите списание и зачисление в соответствующих полях.");

        var samePair = expense.InternalTransferId.HasValue && expense.InternalTransferId == income.InternalTransferId;
        if ((expense.IsInternalTransfer || income.IsInternalTransfer) && !samePair)
            return Conflict("Одна из операций уже связана с другим переводом.");
        if (confirm == samePair)
            return NoContent();

        if (confirm)
        {
            var expenseAccount = lease.Accounts[expense.MoneyAccountId!.Value];
            var incomeAccount = lease.Accounts[income.MoneyAccountId!.Value];
            if (expenseAccount.Id == incomeAccount.Id || expenseAccount.CompanyId != incomeAccount.CompanyId
                || expense.Source != expenseAccount.Source || income.Source != incomeAccount.Source)
                return BadRequest("Выберите операции по разным счетам одной компании.");
            if (expense.AccountingType != MoneyOperationAccountingType.Fact || income.AccountingType != MoneyOperationAccountingType.Fact
                || expense.Amount <= 0 || expense.Amount != income.Amount || string.IsNullOrWhiteSpace(expense.Currency)
                || !string.Equals(expense.Currency, income.Currency, StringComparison.OrdinalIgnoreCase)
                || !string.Equals(expense.Currency, expenseAccount.Currency, StringComparison.OrdinalIgnoreCase)
                || !string.Equals(income.Currency, incomeAccount.Currency, StringComparison.OrdinalIgnoreCase))
                return BadRequest("Для перевода нужны две фактические операции с одинаковой суммой и подтверждённой валютой.");
            if (expense.LinkedInvoiceId.HasValue || income.LinkedInvoiceId.HasValue
                || expense.MatchStatus == MoneyOperationMatchStatus.Matched || income.MatchStatus == MoneyOperationMatchStatus.Matched
                || expense.IsAdvancePayment || income.IsAdvancePayment)
                return BadRequest("Операции по счёту или авансу требуют отдельной сверки.");
        }

        var pairId = confirm ? Guid.NewGuid() : (Guid?)null;
        var now = DateTime.UtcNow;
        expense.InternalTransferId = income.InternalTransferId = pairId;
        expense.UpdatedAt = income.UpdatedAt = now;
        await _db.SaveChangesAsync(ct);
        if (await RefreshMoneyMutationAccessAsync(lease.Accounts.Values, static permission => permission.CanEdit, ct) is { } finalAccess)
            return finalAccess;
        foreach (var id in ids)
            if (!await CanAccessCustomMoneyOperationAsync(id, moneyAccess!.Visibility, ct)) return NotFound();
        await mutation.CommitAsync(ct);
        return NoContent();
    }
}
