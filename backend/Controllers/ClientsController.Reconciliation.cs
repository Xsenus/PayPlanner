using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Banking;
using PayPlanner.Api.Services.Invoices;

namespace PayPlanner.Api.Controllers;

public partial class ClientsController
{
    private async Task<ActionResult<PagedResponse<ClientReconciliationLateReceipt>>> ReadReconciliationLateReceiptsAsync(
        int id, int companyId, int page, int pageSize, CancellationToken ct)
    {
        var (scope, error) = await FindReconciliationScopeAsync(id, companyId, ct);
        if (error is not null) return error;
        var query = QueryReconciliationReceipts(id, companyId, scope!);
        page = Math.Clamp(page, 1, int.MaxValue / 200);
        pageSize = Math.Clamp(pageSize, 1, 200);
        var total = await query.CountAsync(ct);
        var rows = await query.OrderBy(item => item.Id).Skip((page - 1) * pageSize).Take(pageSize).ToListAsync(ct);
        return Ok(new PagedResponse<ClientReconciliationLateReceipt>
        {
            Page = page,
            PageSize = pageSize,
            Total = total,
            Items = rows.Select(item => item.ToResponse(companyId)).ToList(),
        });
    }

    private sealed record ReconciliationScope(SectionAccessContext Client, SectionAccessContext Accounts, BankStatementImportAccessContext Money);

    private sealed class ScopedReconciliationReceipt
    {
        public int Id { get; init; }
        public int InvoiceId { get; init; }
        public required string InvoiceNumber { get; init; }
        public int ContractId { get; init; }
        public int BasisDocumentId { get; init; }
        public int? CaseId { get; init; }
        public DateTime ReceiptDate { get; init; }
        public decimal Amount { get; init; }
        public int? BalanceTransactionId { get; init; }
        public int? RefundId { get; init; }
        public DateTime? RefundDate { get; init; }

        public ClientReconciliationLateReceipt ToResponse(int companyId) =>
            new(Id, InvoiceId, InvoiceNumber, ContractId, CaseId, companyId, DateOnly.FromDateTime(ReceiptDate), Amount,
                BalanceTransactionId, RefundId, RefundDate is DateTime date ? DateOnly.FromDateTime(date) : null);
    }

    private async Task<(ReconciliationScope? Scope, ActionResult? Error)> FindReconciliationScopeAsync(
        int id, int companyId, CancellationToken ct)
    {
        if (id <= 0 || companyId <= 0) return (null, BadRequest());
        var clientAccess = await _db.ResolveSectionAccessAsync(User, RolePermissionCatalog.Clients, ct, requireApprovedUser: true);
        if (clientAccess?.Permission?.CanView != true) return (null, Forbid());
        if (!await _db.Clients.AsNoTracking().ApplyClientVisibility(clientAccess.Visibility).AnyAsync(client => client.Id == id, ct))
            return (null, NotFound());

        var money = await BankStatementImportAccess.ResolveAsync(_db, User, ct);
        var accounts = await _db.ResolveSectionAccessAsync(User, RolePermissionCatalog.Accounts, ct, requireApprovedUser: true);
        if (money?.Permission.CanView != true || !money.AllowedCompanyIds.Contains(companyId) || accounts?.Permission?.CanView != true)
            return (null, Forbid());
        return (new ReconciliationScope(clientAccess, accounts, money), null);
    }

    private IQueryable<ScopedReconciliationReceipt> QueryReconciliationReceipts(
        int id, int companyId, ReconciliationScope scope, bool includePending = false)
    {
        var money = scope.Money;
        var headers = InvoicePaymentAccess.ScopeHeaders(_db, scope.Accounts, companyId);
        var visibleBank = BankStatementImportAccess.ScopeMoneyOperations(_db, _db.MoneyOperations.AsNoTracking(), money)
            .Where(item => item.Source == MoneyOperationSource.Bank && item.AccountingType == MoneyOperationAccountingType.Fact
                && item.Currency == "RUB" && item.SourceMovementKey != null
                && item.BankStatementImportBatch!.CompanyId == companyId
                && item.BankStatementImportBatch.MoneyAccountId == item.MoneyAccountId);
        if (!money.Visibility.SeesAll)
        {
            var users = money.Visibility.VisibleUserIds.ToArray();
            visibleBank = visibleBank.Where(item => item.ResponsibleUserId.HasValue && users.Contains(item.ResponsibleUserId.Value));
        }

        return
            from receipt in _db.BankLateInvoiceReceipts.AsNoTracking()
            join income in visibleBank on receipt.MoneyOperationId equals income.Id
            join posting in _db.InvoiceAccrualReversals.AsNoTracking().Where(item => item.Lines.Any())
                on receipt.InvoiceId equals (int?)posting.InvoiceId
            join header in headers on posting.InvoicePaymentId equals header.Id
            join process in _db.ContractTerminationProcesses.AsNoTracking() on posting.TerminationProcessId equals process.Id
            join refund in visibleBank on receipt.RefundBankOperationId equals (int?)refund.Id into refunds
            from refund in refunds.DefaultIfEmpty()
            where header.InvoiceId == posting.InvoiceId && header.ClientId == id && header.LegalEntityId == null
                && header.Type == PaymentType.Income && header.ContractId == process.ContractId
                && income.Direction == MoneyOperationDirection.Income && income.Amount > 0
                && (receipt.RefundTaskId.HasValue || receipt.BalanceTransactionId.HasValue
                    || includePending && income.Date > posting.EffectiveDate.Date && income.Date > posting.PostedAtUtc.Date)
                && (!receipt.RefundBankOperationId.HasValue || (refund != null
                    && refund.Direction == MoneyOperationDirection.Expense && refund.MoneyAccountId == income.MoneyAccountId
                    && refund.Amount == income.Amount && refund.MatchStatus == MoneyOperationMatchStatus.Matched))
            select new ScopedReconciliationReceipt
            {
                Id = income.Id,
                InvoiceId = posting.InvoiceId,
                InvoiceNumber = header.Invoice!.Number,
                ContractId = process.ContractId,
                BasisDocumentId = posting.BasisDocumentId,
                CaseId = process.ConfirmationCaseId ?? header.ClientCaseId,
                ReceiptDate = income.Date,
                Amount = income.Amount,
                BalanceTransactionId = receipt.BalanceTransactionId,
                RefundId = refund != null ? (int?)refund.Id : null,
                RefundDate = refund != null ? (DateTime?)refund.Date : null,
            };
    }
}
