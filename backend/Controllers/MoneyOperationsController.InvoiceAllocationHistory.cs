using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;

namespace PayPlanner.Api.Controllers;

public partial class MoneyOperationsController
{
    [HttpGet("{id:int}/invoice-allocations")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<IActionResult> GetInvoiceAllocations(int id, CancellationToken ct)
    {
        var access = await ResolveMoneyAccessAsync(ct);
        if (access is null) return GetCurrentUserId().HasValue ? Forbid() : Unauthorized();
        if (!access.Permission.CanView) return Forbid();
        if (!await CanAccessCustomMoneyOperationAsync(id, access.Visibility, ct)) return NotFound();

        var operation = await _db.MoneyOperations.AsNoTracking()
            .SingleOrDefaultAsync(item => item.Id == id, ct);
        if (operation is null || !IsAppliedToInvoice(operation) || operation.LinkedInvoiceId is not int invoiceId)
            return NotFound();
        var invoiceAccess = await ResolveMoneyInvoiceAccessAsync(operation, forWrite: false, ct);
        if (invoiceAccess is null || !await HasVisibleInvoiceAsync(invoiceAccess, operation, invoiceId, ct))
            return NotFound();
        var companyId = invoiceAccess.CompanyId;

        var allocations = await _db.MoneyOperationInvoiceAllocations.AsNoTracking()
            .Where(row => row.MoneyOperationId == id && row.CompanyId == companyId)
            .OrderBy(row => row.InvoiceId).ThenBy(row => row.CreatedAtUtc).ThenBy(row => row.PaymentId)
            .Select(row => new { row.InvoiceId, row.PaymentId, row.AmountInKopecks, row.Currency, row.CreatedAtUtc,
                HasSnapshot = row.ReversalSnapshotJson != null })
            .ToListAsync(ct);

        var overpaymentKey = $"money-operation-overpayment:{id}";
        var overpayment = allocations.Count == 0 ? null : await _db.ClientBalanceTransactions.AsNoTracking()
            .Where(row => row.ExternalKey == overpaymentKey && row.InvoiceId == invoiceId
                && row.Type == ClientBalanceTransactionType.Overpayment && row.Direction == ClientBalanceDirection.Credit)
            .Select(row => (decimal?)row.Amount).SingleOrDefaultAsync(ct);

        var current = await _db.MoneyOperations.AsNoTracking().SingleOrDefaultAsync(item => item.Id == id, ct);
        if (current is null || current.UpdatedAt != operation.UpdatedAt
            || current.LinkedInvoiceId != invoiceId || current.MoneyAccountId != operation.MoneyAccountId
            || current.Direction != operation.Direction || !IsAppliedToInvoice(current))
            return NotFound();
        var freshInvoiceAccess = await ResolveMoneyInvoiceAccessAsync(current, forWrite: false, ct);
        if (freshInvoiceAccess is null || freshInvoiceAccess.CompanyId != companyId
            || !await CanAccessCustomMoneyOperationAsync(id, moneyAccess!.Visibility, ct)
            || !await HasVisibleInvoiceAsync(freshInvoiceAccess, current, invoiceId, ct))
            return NotFound();

        var payments = new Dictionary<int, Payment>();
        if (allocations.Count > 0)
        {
            var invoiceIds = allocations.Select(row => row.InvoiceId).Distinct().ToArray();
            foreach (var allocatedInvoiceId in invoiceIds)
                if (!await HasVisibleInvoiceAsync(freshInvoiceAccess, current, allocatedInvoiceId, ct)) return NotFound();
            var paymentIds = allocations.Select(row => row.PaymentId).ToArray();
            var visiblePayments = await _db.Payments.AsNoTracking().ApplyPaymentVisibility(freshInvoiceAccess.Section.Visibility)
                .Where(payment => paymentIds.Contains(payment.Id) && payment.SellerCompanyId == companyId)
                .Include(payment => payment.Invoice).ToListAsync(ct);
            payments = visiblePayments.ToDictionary(payment => payment.Id);
            if (allocations.Any(row => !payments.TryGetValue(row.PaymentId, out var payment) || payment.InvoiceId != row.InvoiceId))
                return NotFound();
        }

        return Ok(new MoneyOperationInvoiceAllocationHistoryDto(
            invoiceId,
            allocations.Select(row => new MoneyOperationInvoiceAllocationItemDto(
                row.PaymentId,
                DateOnly.FromDateTime(InvoicePaymentStateService.EffectivePlannedDate(payments[row.PaymentId])),
                row.AmountInKopecks / 100m,
                row.Currency,
                DateTime.SpecifyKind(row.CreatedAtUtc, DateTimeKind.Utc),
                row.InvoiceId,
                payments[row.PaymentId].Invoice?.Number)).ToArray(),
            overpayment)
        {
            CanReverse = moneyAccess!.Permission.CanEdit && freshInvoiceAccess.Section.Permission?.CanEdit == true
                && current.Source == MoneyOperationSource.Bank && current.AccountingType == MoneyOperationAccountingType.Fact
                && current.UpdatedAt.HasValue && !current.IsAdvancePayment && !current.InternalTransferId.HasValue
                && MoneyOperationInvoiceAllocationService.HasConfirmedRubleCurrency(current)
                && allocations.Select(row => row.InvoiceId).Distinct().Count() >= 2
                && allocations.GroupBy(row => row.InvoiceId).All(group => group.Count(row => row.HasSnapshot) == 1),
        });
    }
}
