using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Invoices;

namespace PayPlanner.Api.Controllers;

public partial class MoneyOperationsController
{
    public sealed record InvoiceReversalRequest(Guid RequestId, DateTime? ExpectedUpdatedAt, string? Reason);
    public sealed record InvoiceReversalResult(int OperationId, Guid RequestId, DateTime ReversedAtUtc);
    public sealed record InvoiceReversalShare(int InvoiceId, string? InvoiceNumber, decimal Amount);
    public sealed record InvoiceReversalHistoryItem(Guid RequestId, DateTime ReversedAtUtc, int ActorUserId,
        string Reason, IReadOnlyList<InvoiceReversalShare> Shares);
    public sealed record InvoiceReversalHistory(IReadOnlyList<InvoiceReversalHistoryItem> Items);

    [HttpGet("{id:int}/invoice-reversals")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<IActionResult> GetInvoiceReversals(int id, CancellationToken ct)
    {
        if (await RequirePaymentsPermissionAsync(static permission => permission.CanView, ct) is { } forbidden)
            return forbidden;
        if (!await CanAccessCustomMoneyOperationAsync(id, moneyAccess!.Visibility, ct)) return NotFound();
        var operation = await _db.MoneyOperations.AsNoTracking().SingleOrDefaultAsync(row => row.Id == id, ct);
        if (operation is null) return NotFound();
        var access = await ResolveMoneyInvoiceAccessAsync(operation, forWrite: false, ct);
        if (access is null) return NotFound();

        const int historyLimit = 20;
        var receipts = await _db.MoneyOperationInvoiceReversals.AsNoTracking()
            .Where(row => row.MoneyOperationId == id && row.CompanyId == access.CompanyId)
            .OrderByDescending(row => row.ReversedAtUtc).ThenByDescending(row => row.RequestId)
            .Take(historyLimit).ToArrayAsync(ct);
        if (receipts.Length == 0) return Ok(new InvoiceReversalHistory([]));
        (MoneyOperationInvoiceReversal Receipt, MoneyOperationInvoiceAllocation[] Allocations)[] entries;
        try
        {
            entries = receipts.Select(receipt => (receipt, ReadReversedAllocations(receipt))).ToArray();
        }
        catch (MoneyInvoiceAllocationException error)
        {
            return Conflict(error.Message);
        }

        var current = await _db.MoneyOperations.AsNoTracking().SingleOrDefaultAsync(row => row.Id == id, ct);
        if (current is null || current.MoneyAccountId != operation.MoneyAccountId || current.Direction != operation.Direction)
            return NotFound();
        var freshAccess = await ResolveMoneyInvoiceAccessAsync(current, forWrite: false, ct);
        if (freshAccess is null || freshAccess.CompanyId != access.CompanyId
            || !await CanAccessCustomMoneyOperationAsync(id, moneyAccess!.Visibility, ct))
            return NotFound();

        var paymentIds = entries.SelectMany(entry => entry.Allocations).Select(row => row.PaymentId).Distinct().ToArray();
        var paymentType = current.Direction == MoneyOperationDirection.Expense ? PaymentType.Expense : PaymentType.Income;
        var visiblePayments = await _db.Payments.AsNoTracking().ApplyPaymentVisibility(freshAccess.Section.Visibility)
            .Where(payment => paymentIds.Contains(payment.Id) && payment.SellerCompanyId == freshAccess.CompanyId
                && payment.Type == paymentType)
            .Select(payment => new { payment.Id, payment.InvoiceId, InvoiceNumber = payment.Invoice == null ? null : payment.Invoice.Number })
            .ToDictionaryAsync(payment => payment.Id, ct);
        var invoiceIds = entries.SelectMany(entry => entry.Allocations).Select(row => row.InvoiceId).Distinct().ToArray();
        var visibleInvoices = (await InvoicePaymentAccess.ScopeHeaders(_db, freshAccess.Section, freshAccess.CompanyId)
            .Where(payment => payment.Type == paymentType && payment.InvoiceId.HasValue && invoiceIds.Contains(payment.InvoiceId.Value))
            .Select(payment => payment.InvoiceId!.Value).Distinct().ToArrayAsync(ct)).ToHashSet();

        var items = entries.Where(entry => entry.Allocations.All(row => visibleInvoices.Contains(row.InvoiceId)
                && visiblePayments.TryGetValue(row.PaymentId, out var payment) && payment.InvoiceId == row.InvoiceId))
            .Select(entry => new InvoiceReversalHistoryItem(entry.Receipt.RequestId,
                DateTime.SpecifyKind(entry.Receipt.ReversedAtUtc, DateTimeKind.Utc), entry.Receipt.ActorUserId, entry.Receipt.Reason,
                entry.Allocations.GroupBy(row => row.InvoiceId).Select(group => new InvoiceReversalShare(group.Key,
                    visiblePayments[group.First().PaymentId].InvoiceNumber, group.Sum(row => (decimal)row.AmountInKopecks) / 100m)).ToArray()))
            .ToArray();
        return Ok(new InvoiceReversalHistory(items));
    }

    [HttpPost("{id:int}/reverse-invoice-distribution")]
    public async Task<IActionResult> ReverseInvoiceDistribution(int id, [FromBody] InvoiceReversalRequest request, CancellationToken ct)
    {
        if (await RequirePaymentsPermissionAsync(static permission => permission.CanEdit, ct) is { } forbidden)
            return forbidden;
        if (!await CanAccessCustomMoneyOperationAsync(id, moneyAccess!.Visibility, ct)) return NotFound();
        var reason = request.Reason?.Trim();
        if (request.RequestId == Guid.Empty || request.ExpectedUpdatedAt is not DateTime expected
            || reason is not { Length: > 0 and <= 500 })
            return BadRequest("Укажите причину сторно до 500 символов и подтвердите актуальную версию операции.");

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
            var account = lease.Accounts[operation.MoneyAccountId!.Value];
            var actorId = GetCurrentUserId()!.Value;
            var receipt = await _db.MoneyOperationInvoiceReversals.AsNoTracking()
                .SingleOrDefaultAsync(row => row.MoneyOperationId == id && row.RequestId == request.RequestId, ct);
            if (receipt is not null)
            {
                if (receipt.ActorUserId != actorId || receipt.CompanyId != account.CompanyId
                    || receipt.ExpectedUpdatedAt != expected || receipt.Reason != reason)
                    return Conflict("Этот запрос сторно уже использован.");
                var formerAllocations = ReadReversedAllocations(receipt);
                if (!await CanReverseInvoicePaymentsAsync(operation, formerAllocations.Select(row => row.InvoiceId).Distinct().ToArray(), ct))
                    return Forbid();
                return Ok(ToInvoiceReversalResult(receipt));
            }

            if (operation.UpdatedAt != expected)
                return Conflict("Операция изменилась после открытия. Откройте её заново.");
            var invoiceIds = await _db.MoneyOperationInvoiceAllocations.AsNoTracking()
                .Where(row => row.MoneyOperationId == id).Select(row => row.InvoiceId).Distinct().ToArrayAsync(ct);
            if (invoiceIds.Length < 2) return BadRequest("Сторно доступно для распределения по нескольким счетам.");
            if (!await CanReverseInvoicePaymentsAsync(operation, invoiceIds, ct)) return Forbid();
            var allocations = await MoneyOperationInvoiceAllocationService.RestoreDistributedPaymentsAsync(_db, operation, ct);
            var now = NextInvoiceReconciliationTime(operation.UpdatedAt);
            receipt = new MoneyOperationInvoiceReversal
            {
                RequestId = request.RequestId,
                MoneyOperationId = id,
                CompanyId = account.CompanyId!.Value,
                ActorUserId = actorId,
                ExpectedUpdatedAt = expected,
                ReversedAtUtc = now,
                Reason = reason,
                AllocationsJson = JsonSerializer.Serialize(allocations),
            };
            _db.MoneyOperationInvoiceReversals.Add(receipt);
            var removed = await _db.MoneyOperationInvoiceAllocations.Where(row => row.MoneyOperationId == id).ExecuteDeleteAsync(ct);
            if (removed != allocations.Count) return Conflict("Состав распределения изменился. Откройте карточку заново.");
            operation.LinkedInvoiceId = null;
            operation.PaidInvoiceNumber = null;
            operation.PaidAccountName = null;
            operation.PaidAmount = null;
            operation.MatchStatus = MoneyOperationMatchStatus.ClarificationRequired;
            operation.MatchComment = "Распределение отменено. Операция ожидает сверки.";
            operation.MatchedAt = null;
            operation.UpdatedAt = now;
            await _db.SaveChangesAsync(ct);
            if (await RefreshMoneyMutationAccessAsync(lease.Accounts.Values, static permission => permission.CanEdit, ct) is { } finalAccess)
                return finalAccess;
            if (!await CanReverseInvoicePaymentsAsync(operation, invoiceIds, ct)) return Forbid();
            return Ok(ToInvoiceReversalResult(receipt));
        }, ct);
    }

    private static InvoiceReversalResult ToInvoiceReversalResult(MoneyOperationInvoiceReversal receipt)
        => new(receipt.MoneyOperationId, receipt.RequestId, DateTime.SpecifyKind(receipt.ReversedAtUtc, DateTimeKind.Utc));

    private const string InvoiceReversalVersionConflict =
        "Распределение было отменено после открытия операции. Откройте карточку заново для новой сверки.";

    private async Task<bool> PredatesLastInvoiceReversalAsync(int id, DateTime? expectedVersion, CancellationToken ct)
    {
        var receipts = _db.MoneyOperationInvoiceReversals.AsNoTracking().Where(receipt => receipt.MoneyOperationId == id);
        if (expectedVersion is DateTime version) receipts = receipts.Where(receipt => receipt.ReversedAtUtc > version);
        return await receipts.AnyAsync(ct);
    }

    private static DateTime NextInvoiceReconciliationTime(DateTime? previous)
    {
        // Use the precision common to both providers and always advance the version.
        const long precision = TimeSpan.TicksPerMicrosecond;
        var ticks = DateTime.UtcNow.Ticks;
        var nextTicks = ticks - ticks % precision;
        if (previous is DateTime version && nextTicks <= version.Ticks)
            nextTicks = version.Ticks - version.Ticks % precision + precision;
        return new DateTime(nextTicks, DateTimeKind.Utc);
    }

    private async Task<bool> CanReverseInvoicePaymentsAsync(MoneyOperation operation,
        int[] invoiceIds, CancellationToken ct)
    {
        var access = await ResolveMoneyInvoiceAccessAsync(operation, forWrite: true, ct);
        if (access is null) return false;
        var paymentType = operation.Direction == MoneyOperationDirection.Expense ? PaymentType.Expense : PaymentType.Income;
        var visibleHeaders = await InvoicePaymentAccess.ScopeHeaders(_db, access.Section, access.CompanyId)
            .Where(payment => payment.Type == paymentType && payment.InvoiceId.HasValue && invoiceIds.Contains(payment.InvoiceId.Value))
            .Select(payment => payment.InvoiceId!.Value).Distinct().CountAsync(ct);
        if (visibleHeaders != invoiceIds.Length) return false;
        var visiblePayments = _db.Payments.AsNoTracking().ApplyPaymentVisibility(access.Section.Visibility);
        return !await _db.Payments.AsNoTracking()
            .Where(payment => payment.InvoiceId.HasValue && invoiceIds.Contains(payment.InvoiceId.Value))
            .AnyAsync(payment => payment.SellerCompanyId != access.CompanyId || payment.Type != paymentType
                || !visiblePayments.Any(visible => visible.Id == payment.Id), ct);
    }

    private static MoneyOperationInvoiceAllocation[] ReadReversedAllocations(MoneyOperationInvoiceReversal receipt)
    {
        try
        {
            var allocations = JsonSerializer.Deserialize<MoneyOperationInvoiceAllocation[]>(receipt.AllocationsJson);
            if (allocations is { Length: > 0 } && allocations.All(row => row is not null
                && row.MoneyOperationId == receipt.MoneyOperationId && row.CompanyId == receipt.CompanyId
                && row.InvoiceId > 0 && row.PaymentId > 0 && row.AmountInKopecks > 0 && row.Currency == "RUB")
                && allocations.Select(row => row.InvoiceId).Distinct().Take(2).Count() == 2)
                return allocations;
        }
        catch (JsonException)
        {
            // Invalid history cannot authorize a replay or be shown as a reversal.
        }
        throw new MoneyInvoiceAllocationException("Не удалось прочитать сохранённое распределение.");
    }
}
