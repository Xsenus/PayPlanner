using System.Globalization;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Banking;
using PayPlanner.Api.Services.Invoices;

namespace PayPlanner.Api.Controllers;

public partial class MoneyOperationsController
{
    private const string LateReceiptReviewMessage =
        "Поступление после сторно требует отдельной сверки в Денежном журнале.";
    private const int MaxLateReceiptReasonLength = 500;

    public sealed record RequestLateReceiptRefund(string? Reason);
    public sealed record LateReceiptRefundResult(bool AlreadyRequested);

    private async Task<IActionResult> CreateLateReceiptRefundTaskAsync(int id, RequestLateReceiptRefund request, CancellationToken ct)
    {
        if (await RequirePaymentsPermissionAsync(static permission => permission.CanEdit, ct) is { } forbidden)
            return forbidden;
        if (GetCurrentUserId() is not int actorId || actorId <= 0) return Unauthorized();
        if (!await CanRequestLateReceiptRefundAsync(ct)) return Forbid();
        if (!await CanAccessCustomMoneyOperationAsync(id, moneyAccess!.Visibility, ct)) return NotFound();

        var reason = request.Reason?.Trim();
        if (string.IsNullOrEmpty(reason) || reason.Length > MaxLateReceiptReasonLength)
            return BadRequest("Укажите причину возврата длиной до 500 символов.");

        var snapshot = await _db.MoneyOperations.AsNoTracking().SingleOrDefaultAsync(item => item.Id == id, ct);
        if (snapshot?.MoneyAccountId is not int accountId) return NotFound();

        return await RunMoneyInvoiceMutationAsync(true, async () =>
        {
            var lease = await LeaseMoneyAccountsAsync([accountId], static permission => permission.CanEdit, ct, allowExistingBankState: true);
            if (lease.Error is not null) return lease.Error;
            var operation = await LockMoneyOperationAsync(snapshot, ct);
            if (operation is null) return Conflict("Операция изменена другим запросом. Обновите запись.");
            if (!await CanAccessCustomMoneyOperationAsync(id, moneyAccess!.Visibility, ct)) return NotFound();
            if (!await CanRequestLateReceiptRefundAsync(ct)) return Forbid();
            var receipt = await _db.BankLateInvoiceReceipts.SingleOrDefaultAsync(item => item.MoneyOperationId == id, ct);
            if (receipt is null) return NotFound();

            if (operation.Source != MoneyOperationSource.Bank || lease.Accounts[accountId].Source != MoneyOperationSource.Bank
                || operation.Direction != MoneyOperationDirection.Income || operation.AccountingType != MoneyOperationAccountingType.Fact
                || operation.Amount <= 0 || !MoneyOperationInvoiceAllocationService.HasConfirmedRubleCurrency(operation)
                || !operation.BankStatementImportBatchId.HasValue || string.IsNullOrWhiteSpace(operation.SourceMovementKey)
                || operation.LinkedInvoiceId.HasValue || operation.MatchStatus != MoneyOperationMatchStatus.ClarificationRequired)
                return Conflict("Сведения о поступлении изменились. Проверьте банковскую выписку.");

            var access = await ResolveMoneyInvoiceAccessAsync(operation, forWrite: true, ct);
            if (access is null) return Forbid();
            if (receipt.InvoiceId is not int invoiceId)
                return BadRequest("По выписке нельзя однозначно определить счёт. Сначала нужно сверить поступление вручную.");

            var invoiceNumber = await InvoicePaymentAccess.ScopeHeaders(_db, access.Section, access.CompanyId)
                .Where(header => header.InvoiceId == invoiceId && header.Type == PaymentType.Income)
                .Select(header => header.Invoice!.Number).FirstOrDefaultAsync(ct);
            if (invoiceNumber is null) return NotFound();
            if (!BankStatementImportRules.HasExplicitInvoiceNumber(operation.Purpose, invoiceNumber)
                || await _db.Payments.AsNoTracking().AnyAsync(header => header.InvoiceId.HasValue
                    && header.InvoiceId != invoiceId && header.Type == PaymentType.Income && header.DocumentKind == DocumentKind.Invoice
                    && header.SellerCompanyId == access.CompanyId && header.Invoice!.Number == invoiceNumber, ct))
                return BadRequest("По выписке нельзя однозначно определить счёт. Сначала нужно сверить поступление вручную.");
            var reversal = await _db.InvoiceAccrualReversals.AsNoTracking()
                .Where(posting => posting.InvoiceId == invoiceId && posting.Lines.Any())
                .Select(posting => new { posting.EffectiveDate, posting.PostedAtUtc }).SingleOrDefaultAsync(ct);
            if (reversal is null) return Conflict("Сторно исходного счёта не подтверждено. Обновите данные.");
            if (operation.Date.Date <= reversal.EffectiveDate.Date || operation.Date.Date <= reversal.PostedAtUtc.Date)
                return BadRequest("По дате выписки нельзя подтвердить, что оплата поступила после сторно. Нужна отдельная сверка.");
            if (receipt.BalanceTransactionId.HasValue) return Conflict("Поступление уже зачислено на баланс клиента.");
            if (receipt.RefundTaskId.HasValue) return Ok(new LateReceiptRefundResult(AlreadyRequested: true));

            var now = DateTime.UtcNow;
            var actorName = User.GetDisplayName();
            var dueAt = await WorkingDayDeadline.CalculateAsync(_db, now, actorId, days: 1, ct);
            var amount = operation.Amount.ToString("N2", CultureInfo.GetCultureInfo("ru-RU"));
            var task = new TaskJournalItem
            {
                Title = "Подготовить возврат поступления после сторно",
                ObjectName = $"Счёт № {invoiceNumber}",
                Description = $"""
                    Поступление № {id} в денежном журнале, сумма {amount} руб., счёт № {invoiceNumber}.
                    Причина возврата: {reason}
                    Сверьте входящий платёж и реквизиты плательщика.
                    Назначение для платёжного поручения: Возврат клиенту по счёту № {invoiceNumber}. {BankLateInvoiceReceipt.RefundReference(id)}
                    После отправки проверьте списание по выписке в денежном журнале.
                    """,
                ClientBillingClassification = TaskClientBillingClassification.Internal,
                BillingDecisionAt = now,
                AuthorUserId = actorId,
                AuthorName = actorName,
                AssigneeUserId = actorId,
                AssigneeName = actorName,
                DueAt = dueAt,
                Type = "control",
                ChannelsJson = """["inApp"]""",
                CreatedAt = now,
                UpdatedAt = now,
            };
            receipt.RefundTask = task;
            await _db.SaveChangesAsync(ct);
            _db.ObjectAuditEvents.Add(new ObjectAuditEvent
            {
                ObjectType = "moneyOperation",
                ObjectId = id,
                Action = "LATE_RECEIPT_REFUND_REQUESTED",
                Description = "Создана внутренняя задача на подготовку возврата поступления после сторно.",
                ActorUserId = actorId,
                ActorUserName = actorName,
                CreatedAt = now,
                MetadataJson = JsonSerializer.Serialize(new { InvoiceId = invoiceId, TaskId = task.Id, operation.Amount }),
            });
            await _db.SaveChangesAsync(ct);
            if (await RefreshMoneyMutationAccessAsync(lease.Accounts.Values, static permission => permission.CanEdit, ct) is { } accessChanged)
                return accessChanged;
            if (!await CanRequestLateReceiptRefundAsync(ct) || !await CanAccessMoneyInvoiceAsync(operation, invoiceId, forWrite: true, ct))
                return Forbid();
            return Ok(new LateReceiptRefundResult(AlreadyRequested: false));
        }, ct);
    }

    private async Task<bool> CanRequestLateReceiptRefundAsync(CancellationToken ct)
        => await _db.HasApprovedUserSectionPermissionAsync(User, RolePermissionCatalog.AccrualReversals,
                static permission => permission.CanView && permission.CanCreate, ct)
            && await _db.HasApprovedUserSectionPermissionAsync(User, RolePermissionCatalog.Tasks,
                static permission => permission.CanView && permission.CanCreate, ct);

    private Task<bool> HasTerminationRefundDebitAsync(int operationId, CancellationToken ct)
        => _db.ContractTerminationRefunds.AsNoTracking().AnyAsync(item => item.DebitOperationId == operationId, ct);

    private Task<bool> HasLateInvoiceReceiptAsync(int operationId, CancellationToken ct)
        => _db.BankLateInvoiceReceipts.AnyAsync(receipt => receipt.MoneyOperationId == operationId
            || receipt.RefundBankOperationId == operationId, ct);
}
