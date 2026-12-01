using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Clients;
using PayPlanner.Api.Services.Invoices;

namespace PayPlanner.Api.Controllers;

public partial class ContractsController
{
    private async Task<TerminationEvidence?> ReadAvailableTerminationBalanceConsentAsync(int contractId, Guid? draftId, CancellationToken ct)
    {
        if (!draftId.HasValue) return null;
        var selection = await ScopedTerminationBalanceCredits(contractId).AsNoTracking()
            .Where(item => item.ProcessId == draftId && !item.BalanceTransactionId.HasValue)
            .Select(item => new { item.ConsentDocumentId, item.ConsentDocumentVersion }).SingleOrDefaultAsync(ct);
        if (selection is null) return null;
        var file = await ReadAvailableTerminationEvidenceAsync(contractId, selection.ConsentDocumentId, ct);
        return file?.Version == selection.ConsentDocumentVersion ? file : null;
    }

    private async Task<ActionResult?> CheckTerminationOverpaymentAsync(Contract contract, ContractTerminationProcess draft,
        SavedTerminationWork? work, CurrentTerminationAct act, TerminationEvidence proof, TerminationEvidence? availableConsent,
        bool post, CancellationToken ct)
    {
        var credit = await ScopedTerminationBalanceCredits(contract.Id).AsTracking().SingleOrDefaultAsync(ct);
        if (credit is null) return await CheckTerminationRefundAsync(contract, draft, work, act, proof, ct);
        if (credit.ProcessId != draft.Id || credit.BalanceTransactionId.HasValue
            || work?.Result is not { Difference: < 0m, ConfirmedAtUtc: not null }
            || credit.ReconciliationVersionId != act.VersionId || credit.SignatureExceptionId != act.SignatureExceptionId
            || credit.ClosingDocumentId != proof.Id || credit.ClosingDocumentVersion != proof.Version
            || credit.CompanyId != act.Financial.CompanyId || credit.AmountMinor / 100m != -work.Result.Difference
            || await ScopedTerminationRefunds(contract.Id).AnyAsync(ct)
            || !await IsRefundBalanceConfirmedAsync(contract, act, credit.AmountMinor / 100m, ct))
            return Conflict(new { message = TerminationBalanceCreditChanged });
        var consent = await ReadTerminationEvidenceAsync(contract.Id, credit.ConsentDocumentId, ct);
        var financial = act.Financial;
        if (consent is null || consent.Version != credit.ConsentDocumentVersion
            || consent != availableConsent
            || await ReadWorkDisputeCaseAsync(contract, draft, consent.CaseId, financial.ClientId, financial.LegalEntityId, ct) is null)
            return Conflict(new { message = TerminationConsentRequired });
        var accountant = await TerminationRefundPolicy.Accountants(_db, financial.CompanyId)
            .Where(item => item.Id == credit.AssigneeId).Select(item => new { item.Id, item.FullName }).SingleOrDefaultAsync(ct);
        if (accountant is null) return Conflict(new { message = "Выберите бухгалтера с доступом к платежам, счетам и делу." });
        if (!await CanPrepareTerminationRefundAsync(ct)) return Forbid();
        if (!post) return null;

        var actor = User.GetUserId();
        var now = TerminationObjectionTimestamp();
        var transaction = new ClientBalanceTransaction
        {
            ClientId = financial.ClientId,
            LegalEntityId = financial.LegalEntityId,
            SellerCompanyId = financial.CompanyId,
            Direction = ClientBalanceDirection.Credit,
            Type = ClientBalanceTransactionType.TerminationCredit,
            Amount = credit.AmountMinor / 100m,
            ExternalKey = ContractTerminationBalanceCredit.LedgerKey(draft.Id),
            Description = $"Переплата по договору № {contract.Number} зачислена на баланс по письменному согласию клиента.",
            CreatedAt = now,
            CreatedByUserId = actor,
            CreatedByUserName = User.GetDisplayName(),
        };
        var task = new TaskJournalItem
        {
            Title = "Подготовить итоговый акт сверки после зачисления переплаты",
            ObjectName = $"Договор № {contract.Number}",
            Description = "Переплата зачислена на баланс. Скачайте итоговый акт сверки из карточки договора и передайте его клиенту.",
            ClientId = financial.ClientId,
            LegalEntityId = financial.LegalEntityId,
            ClientCaseId = consent.CaseId,
            AssigneeUserId = accountant.Id,
            AssigneeName = accountant.FullName,
            AuthorUserId = actor,
            AuthorName = User.GetDisplayName(),
            DueAt = await WorkingDayDeadline.CalculateAsync(_db, now, accountant.Id, days: 1, ct),
            Type = "control",
            ClientBillingClassification = TaskClientBillingClassification.Internal,
            BillingDecisionAt = now,
            ChannelsJson = """["inApp","max"]""",
            RemindersJson = """["atDue"]""",
            CreatedAt = now,
            UpdatedAt = now,
        };
        _db.AddRange(transaction, task);
        await _db.SaveChangesAsync(ct);
        var entry = _db.Entry(credit);
        entry.Property(item => item.BalanceTransactionId).CurrentValue = transaction.Id;
        entry.Property(item => item.FollowUpTaskId).CurrentValue = task.Id;
        RecordTerminationBalanceCredit(contract.Id, credit, "TERM_BALANCE_CREDIT_POSTED", TerminationBalanceCreditPosted, now);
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
            var posted = DateOnly.FromDateTime(transaction.CreatedAt);
            var termination = DateOnly.FromDateTime(date);
            var calculated = await CalculateTerminationReconciliationAsync(contract, posted > termination ? posted : termination, ct);
            if (calculated.Result is { } blocked) return blocked;
            var source = calculated.Value!;
            if (source.CompanyId != credit.CompanyId || transaction.SellerCompanyId != credit.CompanyId
                || transaction.ClientId != source.ClientId || transaction.LegalEntityId != source.LegalEntityId
                || transaction.Direction != ClientBalanceDirection.Credit || transaction.Type != ClientBalanceTransactionType.TerminationCredit
                || transaction.Amount != credit.AmountMinor / 100m || transaction.PaymentId.HasValue || transaction.InvoiceId.HasValue
                || transaction.ExternalKey != ContractTerminationBalanceCredit.LedgerKey(credit.ProcessId))
                return Conflict(new { message = TerminationBalanceCreditChanged });
            var transfer = new ContractTerminationReconciliationRowDto(posted, "creditTransfer", transaction.Id,
                contract.Number, transaction.Amount, transaction.Amount, 0m);
            await lease.CommitAsync(ct);
            return AddTerminationFinalDisposition(source, transfer);
        }, ct);
        return result.Result is { } error ? error
            : await RenderTerminationFinalReconciliationAsync(id, result.Value!, pdf, "balance-credit-reconciliation", ct);
    }
}
