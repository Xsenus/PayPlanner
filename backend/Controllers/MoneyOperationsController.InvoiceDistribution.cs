using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Invoices;

namespace PayPlanner.Api.Controllers;

public partial class MoneyOperationsController
{
    public sealed record InvoiceDistributionRequest(DateTime? ExpectedUpdatedAt, InvoiceDistributionLine?[]? Shares);
    public sealed record InvoiceDistributionLine(int InvoiceId, decimal Amount, decimal ExpectedOutstanding);
    public sealed record InvoiceDistributionAmount(int InvoiceId, decimal Amount);
    public sealed record InvoiceDistributionResult(int OperationId, IReadOnlyList<InvoiceDistributionAmount> Shares);

    [HttpPost("{id:int}/distribute-invoices")]
    public async Task<IActionResult> DistributeInvoices(int id, [FromBody] InvoiceDistributionRequest request, CancellationToken ct)
    {
        if (await RequirePaymentsPermissionAsync(static permission => permission.CanEdit, ct) is { } forbidden)
            return forbidden;
        if (!await CanAccessCustomMoneyOperationAsync(id, moneyAccess!.Visibility, ct)) return NotFound();

        if (request.Shares is not { Length: >= 2 and <= MoneyOperationInvoiceAllocationService.MaximumInvoicesPerDistribution }
            || request.Shares.Any(share => share is null || share.InvoiceId <= 0 || share.Amount <= 0m
                || share.Amount != Math.Round(share.Amount, 2) || share.ExpectedOutstanding < share.Amount
                || share.ExpectedOutstanding != Math.Round(share.ExpectedOutstanding, 2)))
            return BadRequest("Укажите как минимум два счёта и суммы в пределах их остатков.");
        var shares = request.Shares.Select(share => share!).OrderBy(share => share.InvoiceId).ToArray();
        var invoiceIds = shares.Select(share => share.InvoiceId).Distinct().ToArray();
        if (invoiceIds.Length != shares.Length) return BadRequest("Каждый счёт можно указать один раз.");
        var requested = shares.Select(share => new InvoiceDistributionAmount(share.InvoiceId, share.Amount)).ToArray();

        var snapshot = await _db.MoneyOperations.AsNoTracking().SingleOrDefaultAsync(operation => operation.Id == id, ct);
        if (snapshot is null) return NotFound();

        return await RunMoneyInvoiceMutationAsync(true, async () =>
        {
            var lease = await LeaseMoneyAccountsAsync([snapshot.MoneyAccountId.GetValueOrDefault()],
                static permission => permission.CanEdit, ct, allowExistingBankState: true);
            if (lease.Error is not null) return lease.Error;
            var operation = await LockMoneyOperationAsync(snapshot, ct);
            if (operation is null) return Conflict("Операция изменена другим запросом. Обновите запись.");
            if (!await CanAccessCustomMoneyOperationAsync(id, moneyAccess!.Visibility, ct)) return NotFound();
            if (operation.Source != MoneyOperationSource.Bank || operation.AccountingType != MoneyOperationAccountingType.Fact
                || operation.Direction is not (MoneyOperationDirection.Income or MoneyOperationDirection.Expense)
                || operation.InternalTransferId.HasValue || operation.IsAdvancePayment
                || !MoneyOperationInvoiceAllocationService.HasConfirmedRubleCurrency(operation))
                return BadRequest("Для распределения нужна фактическая банковская операция в рублях без аванса или внутреннего перевода.");
            if (!await CanDistributeToInvoicesAsync(operation, invoiceIds, ct)) return Forbid();

            if (await PredatesLastInvoiceReversalAsync(id, request.ExpectedUpdatedAt, ct))
                return Conflict(InvoiceReversalVersionConflict);

            if (IsAppliedToInvoice(operation))
            {
                var saved = await _db.MoneyOperationInvoiceAllocations.AsNoTracking()
                    .Where(row => row.MoneyOperationId == id)
                    .GroupBy(row => row.InvoiceId)
                    .Select(group => new { InvoiceId = group.Key, Kopecks = group.Sum(row => row.AmountInKopecks) })
                    .OrderBy(row => row.InvoiceId).ToArrayAsync(ct);
                if (!requested.SequenceEqual(saved.Select(row => new InvoiceDistributionAmount(row.InvoiceId, row.Kopecks / 100m))))
                    return Conflict("Операция уже распределена. Откройте её карточку для проверки.");
                return Ok(new InvoiceDistributionResult(id, requested));
            }

            if (operation.UpdatedAt != request.ExpectedUpdatedAt)
                return Conflict("Операция изменилась после открытия. Откройте её заново.");

            await MoneyOperationInvoiceAllocationService.ApplyDistributionAsync(_db, operation,
                shares.Select(share => new MoneyOperationInvoiceAllocationService.InvoiceShare(
                    share.InvoiceId, share.Amount, share.ExpectedOutstanding)).ToArray(),
                GetCurrentUserId()!.Value, ct);

            operation.LinkedInvoiceId = invoiceIds[0];
            operation.PaidInvoiceNumber = null;
            operation.PaidAccountName = null;
            operation.MatchStatus = MoneyOperationMatchStatus.Matched;
            operation.MatchedAt = operation.UpdatedAt = NextInvoiceReconciliationTime(operation.UpdatedAt);
            operation.MatchComment = "Денежная операция распределена по нескольким счетам.";
            await _db.SaveChangesAsync(ct);
            if (await RefreshMoneyMutationAccessAsync(lease.Accounts.Values, static permission => permission.CanEdit, ct) is { } finalAccess)
                return finalAccess;
            if (!await CanDistributeToInvoicesAsync(operation, invoiceIds, ct)) return Forbid();
            return Ok(new InvoiceDistributionResult(id, requested));
        }, ct);
    }

    private async Task<bool> CanDistributeToInvoicesAsync(MoneyOperation operation, int[] invoiceIds, CancellationToken ct)
    {
        var access = await ResolveMoneyInvoiceAccessAsync(operation, forWrite: true, ct);
        if (access is null) return false;
        var paymentType = operation.Direction == MoneyOperationDirection.Expense ? PaymentType.Expense : PaymentType.Income;
        return await InvoicePaymentAccess.ScopeHeaders(_db, access.Section, access.CompanyId)
            .Where(payment => payment.Type == paymentType && payment.InvoiceId.HasValue && invoiceIds.Contains(payment.InvoiceId.Value))
            .Select(payment => payment.InvoiceId!.Value).Distinct().CountAsync(ct) == invoiceIds.Length;
    }
}
