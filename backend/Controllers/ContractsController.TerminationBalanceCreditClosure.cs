using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Clients;
using PayPlanner.Api.Services.Invoices;
using PayPlanner.Api.Services.Payments;

namespace PayPlanner.Api.Controllers;

public partial class ContractsController
{
    private sealed record TerminationBalancePreparation(TerminationEvidence? Consent, int? TargetContractId, bool HasRefund);

    private async Task<TerminationBalancePreparation?> ReadTerminationBalancePreparationAsync(int contractId, Guid? draftId, CancellationToken ct)
    {
        if (!draftId.HasValue) return null;
        var selection = await ScopedTerminationBalanceCredits(contractId).AsNoTracking()
            .Where(item => item.ProcessId == draftId && !item.BalanceTransactionId.HasValue)
            .Select(item => new
            {
                item.ConsentDocumentId,
                item.ConsentDocumentVersion,
                item.TargetContractId,
                HasRefund = _db.ContractTerminationRefunds.Any(refund => refund.ProcessId == item.ProcessId),
            }).SingleOrDefaultAsync(ct);
        if (selection is null) return null;
        var file = await ReadAvailableTerminationEvidenceAsync(contractId, selection.ConsentDocumentId, ct);
        return new(file?.Version == selection.ConsentDocumentVersion ? file : null, selection.TargetContractId, selection.HasRefund);
    }

    private async Task<ActionResult?> CheckTerminationOverpaymentAsync(Contract contract, ContractTerminationProcess draft,
        SavedTerminationWork? work, CurrentTerminationAct act, TerminationEvidence proof, TerminationBalancePreparation? preparation,
        bool post, CancellationToken ct)
    {
        var credit = await ScopedTerminationBalanceCredits(contract.Id).AsTracking().SingleOrDefaultAsync(ct);
        if (credit is null) return await CheckTerminationRefundAsync(contract, draft, work, act, proof, ct);
        var refund = await ScopedTerminationRefunds(contract.Id).AsNoTracking().Include(item => item.RefundTask).SingleOrDefaultAsync(ct);
        var amount = credit.AmountMinor / 100m + (refund?.AmountMinor ?? 0) / 100m;
        if (credit.ProcessId != draft.Id || credit.BalanceTransactionId.HasValue
            || work?.Result is not { Difference: < 0m, ConfirmedAtUtc: not null }
            || credit.ReconciliationVersionId != act.VersionId || credit.SignatureExceptionId != act.SignatureExceptionId
            || credit.ClosingDocumentId != proof.Id || credit.ClosingDocumentVersion != proof.Version
            || credit.CompanyId != act.Financial.CompanyId || amount != -work.Result.Difference
            || credit.TargetContractId != preparation?.TargetContractId
            || preparation?.HasRefund != (refund is not null)
            || !await IsRefundBalanceConfirmedAsync(contract, act, amount, ct))
            return Conflict(new { message = TerminationBalanceCreditChanged });
        if (refund is not null && await CheckTerminationRefundProofAsync(contract, draft, act, proof, refund, ct) is { } refundError)
            return refundError;
        var consent = await ReadTerminationEvidenceAsync(contract.Id, credit.ConsentDocumentId, ct);
        var financial = act.Financial;
        if (consent is null || consent.Version != credit.ConsentDocumentVersion
            || consent != preparation?.Consent
            || await ReadWorkDisputeCaseAsync(contract, draft, consent.CaseId, financial.ClientId, financial.LegalEntityId, ct) is null)
            return Conflict(new { message = credit.TargetContractId.HasValue ? TerminationOffsetConsentRequired : TerminationConsentRequired });
        var accountant = await TerminationRefundPolicy.Accountants(_db, financial.CompanyId)
            .Where(item => item.Id == credit.AssigneeId).Select(item => new { item.Id, item.FullName }).SingleOrDefaultAsync(ct);
        if (accountant is null) return Conflict(new { message = "Выберите бухгалтера с доступом к платежам, счетам и делу." });
        if (!await CanPrepareTerminationRefundAsync(ct)) return Forbid();
        OffsetPlan? target = null;
        if (credit.TargetContractId is int other && credit.TargetInvoicePaymentId is int invoice)
        {
            target = await ReadTerminationOffsetPlanAsync(contract.Id, other, invoice, financial, credit.AmountMinor / 100m, tracking: post, ct);
            if (target is null || TerminationOffsetFingerprint(target.Header) != credit.TargetFingerprint)
                return Conflict(new { message = TerminationOffsetTargetChanged });
        }
        if (!post) return null;

        var actor = User.GetUserId();
        var now = TerminationObjectionTimestamp();
        var pendingRefund = refund is not null && !refund.DebitOperationId.HasValue;
        var followUpStart = pendingRefund && refund!.RefundTask.DueAt > now ? refund.RefundTask.DueAt : now;
        var transaction = new ClientBalanceTransaction
        {
            ClientId = financial.ClientId,
            LegalEntityId = financial.LegalEntityId,
            SellerCompanyId = financial.CompanyId,
            Direction = ClientBalanceDirection.Credit,
            Type = ClientBalanceTransactionType.TerminationCredit,
            Amount = credit.AmountMinor / 100m,
            ExternalKey = ContractTerminationBalanceCredit.LedgerKey(draft.Id),
            Description = target is null
                ? $"Переплата по договору № {contract.Number} зачислена на баланс по письменному согласию клиента."
                : $"Переплата по договору № {contract.Number} направлена на счёт № {target.Header.InvoiceNumber} по письменному согласию клиента.",
            CreatedAt = now,
            CreatedByUserId = actor,
            CreatedByUserName = User.GetDisplayName(),
        };
        var task = new TaskJournalItem
        {
            Title = refund is not null ? "Подготовить итоговый акт сверки после частичного возврата"
                : target is null ? "Подготовить итоговый акт сверки после зачисления переплаты"
                : "Подготовить итоговый акт сверки после зачёта переплаты",
            ObjectName = $"Договор № {contract.Number}",
            Description = (pendingRefund ? "Остаток переплаты проведён. Дождитесь подтверждения частичного возврата по выписке."
                : refund is not null ? "Частичный возврат подтверждён и остаток переплаты проведён."
                : target is null ? "Переплата зачислена на баланс." : "Переплата зачтена по другому договору.")
                + (pendingRefund ? "" : " Передайте итоговый акт клиенту из карточки договора."),
            ClientId = financial.ClientId,
            LegalEntityId = financial.LegalEntityId,
            ClientCaseId = consent.CaseId,
            AssigneeUserId = accountant.Id,
            AssigneeName = accountant.FullName,
            AuthorUserId = actor,
            AuthorName = User.GetDisplayName(),
            DueAt = await WorkingDayDeadline.CalculateAsync(_db, followUpStart, accountant.Id, days: 1, ct),
            Status = pendingRefund ? "waiting" : "new",
            Type = "control",
            ClientBillingClassification = TaskClientBillingClassification.Internal,
            BillingDecisionAt = now,
            ChannelsJson = """["inApp","max"]""",
            RemindersJson = pendingRefund ? "[]" : """["atDue"]""",
            CreatedAt = now,
            UpdatedAt = now,
        };
        _db.AddRange(transaction, task);
        await _db.SaveChangesAsync(ct);
        if (target is not null)
        {
            using var paymentInvariant = new PaymentCreditInvariantScope(_db);
            if (!await ClientBalanceService.ApplyTerminationCreditAsync(_db, draft.Id, transaction, target.Sources,
                    target.Header.InvoiceId, contract.Number, now, HttpContext, ct))
                return Conflict(new { message = TerminationOffsetTargetChanged });
            await _db.SaveChangesAsync(ct);
            if (!await paymentInvariant.KeepsAppliedCreditAsync(ct))
                return Conflict(new { message = PaymentCreditInvariantScope.RejectionMessage });
        }
        var entry = _db.Entry(credit);
        entry.Property(item => item.BalanceTransactionId).CurrentValue = transaction.Id;
        entry.Property(item => item.FollowUpTaskId).CurrentValue = task.Id;
        RecordTerminationBalanceCredit(contract.Id, credit, "TERM_BALANCE_CREDIT_POSTED",
            target is null ? TerminationBalanceCreditPosted : TerminationOffsetPosted, now);
        return null;
    }

    [HttpGet("{id:int}/termination-balance-credit/reconciliation.pdf")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<IActionResult> DownloadTerminationBalanceCreditReconciliation(int id,
        [FromServices] IInvoiceDocumentPdfService pdf, CancellationToken ct)
    {
        if (await CheckTerminationWriteAccessAsync(id, ct) is { } denied) return denied;
        if (await RequireSectionPermissionAsync(RolePermissionCatalog.Accounts, permission => permission.CanExport, ct) is { } forbidden)
            return forbidden;
        var result = await FinancialSourceLease.RunAsync<ReconciliationPreviewSource>(_db, async lease =>
        {
            await lease.AcquireContractTerminationAsync(id, ct);
            var contract = await LoadEditableContractDetailAsync(id, ct);
            if (contract is null) return NotFound();
            var money = await ResolveTerminationReconciliationAccessAsync(ct);
            if (money is null) return Forbid();
            var credit = await ScopedTerminationBalanceCredits(id).AsNoTracking().Include(item => item.BalanceTransaction).SingleOrDefaultAsync(ct);
            if (credit?.BalanceTransaction is not { } transaction || contract.TerminationDate is not DateTime date) return NotFound();
            if (!money.AllowedCompanyIds.Contains(credit.CompanyId)
                || await ReadTerminationEvidenceAsync(id, credit.ConsentDocumentId, ct) is null)
                return Forbid();
            var refund = await ScopedTerminationRefunds(id).AsNoTracking().SingleOrDefaultAsync(ct);
            if (refund is not null)
            {
                var combined = await ReadTerminationRefundFinalAsync(contract, refund, credit, money, ct);
                if (combined.Result is null) await lease.CommitAsync(ct);
                return combined;
            }
            var final = await ReadTerminationBalanceFinalAsync(contract, credit, transaction, date, ct);
            if (final.Result is null) await lease.CommitAsync(ct);
            return final;
        }, ct);
        return result.Result is { } error ? error
            : await RenderTerminationFinalReconciliationAsync(id, result.Value!, pdf, "balance-credit-reconciliation", ct);
    }

    private async Task<ActionResult<ReconciliationPreviewSource>> ReadTerminationBalanceFinalAsync(Contract contract,
        ContractTerminationBalanceCredit credit, ClientBalanceTransaction transaction, DateTime date, CancellationToken ct)
    {
        var posted = DateOnly.FromDateTime(transaction.CreatedAt);
        var termination = DateOnly.FromDateTime(date);
        var calculated = await CalculateTerminationReconciliationAsync(contract, posted > termination ? posted : termination, ct);
        if (calculated.Result is { } blocked) return blocked;
        var source = calculated.Value!;
        var transfer = await ReadTerminationBalanceTransferAsync(contract.Id, source, credit, ct);
        if (transfer.Result is { } unavailable) return unavailable;
        return AddTerminationFinalDisposition(source, transfer.Value!);
    }

    private async Task<ActionResult<ContractTerminationReconciliationRowDto>> ReadTerminationBalanceTransferAsync(int contractId,
        ReconciliationPreviewSource source, ContractTerminationBalanceCredit credit, CancellationToken ct)
    {
        if (await ReadTerminationEvidenceAsync(contractId, credit.ConsentDocumentId, ct) is null) return Forbid();
        if (credit.BalanceTransaction is not { } transaction || source.CompanyId != credit.CompanyId || transaction.SellerCompanyId != credit.CompanyId
            || transaction.ClientId != source.ClientId || transaction.LegalEntityId != source.LegalEntityId
            || transaction.Direction != ClientBalanceDirection.Credit || transaction.Type != ClientBalanceTransactionType.TerminationCredit
            || transaction.Amount != credit.AmountMinor / 100m || transaction.PaymentId.HasValue || transaction.InvoiceId.HasValue
            || transaction.ExternalKey != ContractTerminationBalanceCredit.LedgerKey(credit.ProcessId))
            return Conflict(new { message = TerminationBalanceCreditChanged });
        if (credit.TargetContractId.HasValue)
        {
            var key = ContractTerminationBalanceCredit.ApplicationKeyPrefix(credit.ProcessId);
            var entries = await _db.ClientBalanceTransactions.AsNoTracking().Where(item => item.ExternalKey != null
                    && item.ExternalKey.StartsWith(key))
                .Select(item => new { item.Amount, item.ClientId, item.LegalEntityId, item.SellerCompanyId, item.Direction, item.Type, item.InvoiceId })
                .Take(MaximumOffsetSourcePayments + 1).ToArrayAsync(ct);
            var invoiceId = await _db.Payments.AsNoTracking().Where(item => item.Id == credit.TargetInvoicePaymentId)
                .Select(item => item.InvoiceId).SingleOrDefaultAsync(ct);
            if (!invoiceId.HasValue || entries.Length > MaximumOffsetSourcePayments || entries.Sum(item => item.Amount) != transaction.Amount
                || entries.Any(item => item.SellerCompanyId != credit.CompanyId || item.ClientId != transaction.ClientId
                    || item.LegalEntityId != transaction.LegalEntityId || item.Direction != ClientBalanceDirection.Debit
                    || item.Type != ClientBalanceTransactionType.CreditApplied || item.InvoiceId != invoiceId))
                return Conflict(new { message = TerminationOffsetTargetChanged });
        }
        return new ContractTerminationReconciliationRowDto(DateOnly.FromDateTime(transaction.CreatedAt),
            credit.TargetContractId.HasValue ? "offsetTransfer" : "creditTransfer", transaction.Id,
            source.ContractNumber, transaction.Amount, transaction.Amount, 0m);
    }
}
