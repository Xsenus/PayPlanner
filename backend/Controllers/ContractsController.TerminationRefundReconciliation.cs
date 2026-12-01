using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Banking;
using PayPlanner.Api.Services.Clients;
using PayPlanner.Api.Services.Invoices;

namespace PayPlanner.Api.Controllers;

public partial class ContractsController
{
    private const string TerminationRefundDebitRequired = "Ожидаем подтверждённое списание по банковской выписке.";

    [HttpGet("{id:int}/termination-refund/reconciliation.pdf")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<IActionResult> DownloadTerminationRefundReconciliation(int id,
        [FromServices] IInvoiceDocumentPdfService pdf, CancellationToken ct)
    {
        if (await CheckTerminationWriteAccessAsync(id, ct) is { } denied) return denied;
        if (await RequireSectionPermissionAsync(RolePermissionCatalog.Accounts, permission => permission.CanExport, ct) is { } forbidden)
            return forbidden;
        var final = await FinancialSourceLease.RunAsync<ReconciliationPreviewSource>(_db, async lease =>
        {
            await lease.AcquireContractTerminationAsync(id, ct);
            var contract = await LoadEditableContractDetailAsync(id, ct);
            if (contract is null) return NotFound();
            var money = await ResolveTerminationReconciliationAccessAsync(ct);
            if (money is null) return Forbid();
            var refund = await ScopedTerminationRefunds(id).AsNoTracking().SingleOrDefaultAsync(ct);
            if (refund is null) return NotFound();
            var read = await ReadTerminationRefundFinalAsync(contract, refund, money, ct);
            if (read.Result is null) await lease.CommitAsync(ct);
            return read;
        }, ct);
        return final.Result is { } blocked ? blocked
            : await RenderTerminationFinalReconciliationAsync(id, final.Value!, pdf, "refund-reconciliation", ct);
    }

    private async Task<IActionResult> RenderTerminationFinalReconciliationAsync(int id, ReconciliationPreviewSource source,
        IInvoiceDocumentPdfService pdf, string filePrefix, CancellationToken ct)
    {
        byte[] bytes;
        try
        {
            bytes = await pdf.RenderAsync(ReviewedReconciliationAct.RenderTermination(source.Preview, source.ContractNumber, final: true), ct);
        }
        catch (InvalidOperationException) when (!ct.IsCancellationRequested)
        {
            return StatusCode(503, new { message = ReconciliationPdfUnavailable });
        }
        if (bytes.Length > ReviewedReconciliationAct.MaxPdfBytes || !bytes.AsSpan().StartsWith("%PDF-"u8))
            return StatusCode(503, new { message = ReconciliationPdfUnavailable });
        return File(bytes, "application/pdf", $"{filePrefix}-{id}.pdf");
    }

    private async Task<ActionResult<ContractTerminationRefundReceiptDto>> DescribeTerminationRefundAsync(Contract contract,
        ContractTerminationRefund refund, TerminationEvidence details, BankStatementImportAccessContext money, CancellationToken ct)
    {
        if (refund.RefundTask.Status == "cancelled" || !refund.RefundTask.AssigneeUserId.HasValue)
            return Conflict(new { message = "Проверьте ответственного и состояние задачи возврата." });
        var receipt = MapTerminationRefund(refund, details);
        if (!refund.DebitOperationId.HasValue) return receipt;
        var result = await ReadTerminationRefundFinalAsync(contract, refund, money, ct);
        if (result.Result is ForbidResult forbidden) return forbidden;
        return result.Value is { } source
            ? receipt with { FinalBalance = source.Preview.Balance, FinalDate = source.Preview.Through }
            : receipt;
    }

    private async Task<ActionResult<ReconciliationPreviewSource>> ReadTerminationRefundFinalAsync(Contract contract,
        ContractTerminationRefund refund, BankStatementImportAccessContext money, CancellationToken ct)
    {
        if (!money.AllowedCompanyIds.Contains(refund.CompanyId)) return Forbid();
        if (refund.DebitOperationId is not int debitId || !refund.ConfirmedAtUtc.HasValue)
            return Conflict(new { message = TerminationRefundDebitRequired });
        var debit = await BankStatementImportAccess.ScopeMoneyOperations(_db, _db.MoneyOperations.AsNoTracking(), money)
            .Where(item => item.Id == debitId && item.Source == MoneyOperationSource.Bank
                && item.AccountingType == MoneyOperationAccountingType.Fact && item.Direction == MoneyOperationDirection.Expense
                && item.MoneyAccountId == refund.MoneyAccountId && item.MoneyAccount!.CompanyId == refund.CompanyId
                && item.BankStatementImportBatch!.CompanyId == refund.CompanyId
                && item.BankStatementImportBatch.MoneyAccountId == refund.MoneyAccountId
                && item.SourceMovementKey != null && !item.LinkedInvoiceId.HasValue
                && item.Currency == "RUB" && item.Amount == refund.AmountMinor / 100m
                && item.MatchedAt.HasValue && item.MatchStatus == MoneyOperationMatchStatus.Matched)
            .Select(item => new { item.Id, item.Date, item.Amount, item.PaymentOrderNumber }).SingleOrDefaultAsync(ct);
        if (debit is null || !await _db.BankStatementImportRows.AsNoTracking().AnyAsync(row => row.MoneyOperationId == debitId
                && row.IsBooked != false && (row.Status == BankStatementImportRowStatus.Created
                    || row.Status == BankStatementImportRowStatus.RollbackSkipped), ct))
            return Conflict(new { message = "Не удалось подтвердить исходное списание возврата." });

        var day = DateOnly.FromDateTime(debit.Date);
        var calculated = await CalculateTerminationReconciliationAsync(contract, day, ct);
        if (calculated.Result is { } blocked) return blocked;
        var source = calculated.Value!;
        if (source.CompanyId != refund.CompanyId || source.Preview.Rows.Any(row => row.Kind == "refund" && row.SourceId == debit.Id))
            return Conflict(new { message = RefundProofChanged });
        var row = new ContractTerminationReconciliationRowDto(day, "refund", debit.Id,
            debit.PaymentOrderNumber, debit.Amount, debit.Amount, 0m);
        return AddTerminationFinalDisposition(source, row);
    }

    private static ReconciliationPreviewSource AddTerminationFinalDisposition(ReconciliationPreviewSource source,
        ContractTerminationReconciliationRowDto row)
    {
        var preview = source.Preview;
        return source with
        {
            Preview = preview with
            {
                ReturnedOrCredited = preview.ReturnedOrCredited + row.Debit,
                Balance = preview.Balance + row.Debit,
                Rows = preview.Rows.Append(row).OrderBy(item => item.Date).ThenBy(item => item.Kind, StringComparer.Ordinal)
                    .ThenBy(item => item.SourceId).ToArray(),
            },
        };
    }
}
