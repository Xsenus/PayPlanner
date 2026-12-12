using System.Globalization;
using System.Text.Json;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Banking;
using PayPlanner.Api.Services.Clients;
using PayPlanner.Api.Services.Invoices;

namespace PayPlanner.Api.Controllers;

public partial class ContractsController
{
    private const string RefundProofChanged = "Переплата или подтверждение изменились. Обновите расчёт возврата.";
    private const string RefundRequired = "Назначьте задачу на возврат подтверждённой переплаты перед закрытием договора.";
    private const string RefundDetailsRequired = "Приложите актуальный документ из дела с подтверждёнными реквизитами получателя.";
    private const string SplitAmountInvalid = "Введите сумму возврата в рублях и копейках. Она должна быть больше нуля и меньше всей переплаты.";
    private const string SplitPrepared = "Бухгалтеру назначен частичный возврат. Остаток будет проведён при закрытии договора.";
    private sealed record RefundPlan(decimal Amount, CurrentTerminationAct Act, TerminationEvidence Proof, SavedTerminationWork Work);

    [HttpGet("{id:int}/termination-refund")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<ActionResult<ContractTerminationRefundDto>> GetTerminationRefund(int id, CancellationToken ct,
        [FromQuery] decimal? splitRefundAmount = null, [FromQuery] string? targetSearch = null)
    {
        if (await CheckTerminationWriteAccessAsync(id, ct) is { } denied) return denied;
        return await FinancialSourceLease.RunAsync<ContractTerminationRefundDto>(_db, async lease =>
        {
            await lease.AcquireContractTerminationAsync(id, ct);
            var contract = await LoadEditableContractDetailAsync(id, ct);
            if (contract is null) return NotFound();
            var money = await ResolveTerminationReconciliationAccessAsync(ct);
            if (money is null) return Forbid();
            var existing = await ScopedTerminationRefunds(id).AsNoTracking().Include(item => item.RefundTask)
                .Include(item => item.PaymentOrder).ThenInclude(order => order!.Task).SingleOrDefaultAsync(ct);
            if (existing is not null)
            {
                if (!money.AllowedCompanyIds.Contains(existing.CompanyId)) return Forbid();
                var details = await ReadTerminationEvidenceAsync(id, existing.DetailsDocumentId, ct);
                if (details is null || details.Version != existing.DetailsDocumentVersion)
                    return Conflict(new { message = RefundDetailsRequired });
                var credit = await ScopedTerminationBalanceCredits(id).AsNoTracking().Include(item => item.BalanceTransaction).SingleOrDefaultAsync(ct);
                var receipt = await DescribeTerminationRefundAsync(contract, existing, credit, details, money, ct);
                if (receipt.Result is { } blocked) return blocked;
                await lease.CommitAsync(ct);
                return Ok(new ContractTerminationRefundDto(null, receipt.Value!, DescribeTerminationRefundStatus(existing, credit)));
            }
            if (IsTerminationClosed(contract)) return NotFound();
            var draft = await ActiveTerminationDrafts(id).AsNoTracking().SingleOrDefaultAsync(ct);
            if (draft is null) return NotFound();
            if (!await CanPrepareTerminationRefundAsync(ct)) return Forbid();
            var refund = await ResolveRefundPlanAsync(contract, draft, ct);
            if (refund.Result is { } error) return error;
            var plan = refund.Value!;
            var accounts = await RefundBankAccounts(money, plan.Act.Financial.CompanyId)
                .OrderBy(item => item.Name).ThenBy(item => item.Id)
                .Select(item => new ContractTerminationRefundOptionDto(item.Id, item.Name)).ToArrayAsync(ct);
            var accountants = await TerminationRefundPolicy.Accountants(_db, plan.Act.Financial.CompanyId)
                .OrderBy(item => item.FullName).ThenBy(item => item.Id)
                .Select(item => new ContractTerminationRefundOptionDto(item.Id, item.FullName)).ToArrayAsync(ct);
            var earliest = await ResolveTerminationInvoiceDateAsync(ct);
            var hasBalanceCredit = await ScopedTerminationBalanceCredits(id).AnyAsync(ct);
            var targets = splitRefundAmount is decimal partial && IsPositiveMinorAmount(partial) && partial < plan.Amount
                ? await ReadTerminationOffsetTargetsAsync(id, plan with { Amount = plan.Amount - partial }, targetSearch, ct)
                : (Targets: Array.Empty<ContractTerminationOffsetTargetDto>(), HasMore: false);
            var offer = new ContractTerminationRefundOfferDto(plan.Amount, plan.Act.VersionId,
                plan.Act.SignatureExceptionId, earliest, accounts, accountants,
                TerminationWorkProtector().Protect(TerminationRefundToken(draft, plan)), hasBalanceCredit, targets.Targets, targets.HasMore);
            var request = await _db.ContractTerminationRefundDetailsRequests.AsNoTracking().Include(item => item.Task)
                .SingleOrDefaultAsync(item => item.ProcessId == draft.Id, ct);
            var detailsRequest = await ReadRefundDetailsAsync(id, request, plan, ct);
            await lease.CommitAsync(ct);
            return Ok(new ContractTerminationRefundDto(offer, null, accounts.Length == 0 || accountants.Length == 0
                ? "Для возврата нужен доступный банковский счёт компании и бухгалтер с доступом к делу и платежам."
                : "Подтвердите реквизиты получателя и назначьте возврат бухгалтеру.", detailsRequest));
        }, ct);
    }

    [HttpPost("{id:int}/termination-refund")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<ActionResult<ContractTerminationRefundReceiptDto>> RequestRefundOnTermination(int id,
        [FromBody] RequestTerminationRefund request, CancellationToken ct)
    {
        if (!ModelState.IsValid) return ValidationProblem(ModelState);
        if (User.GetUserId() is not int actor || actor <= 0) return Unauthorized();
        if (await CheckTerminationWriteAccessAsync(id, ct) is { } denied) return denied;
        if (!await CanPrepareTerminationRefundAsync(ct)) return Forbid();
        var expected = ReadTerminationWorkToken(request.Version);
        if (expected is null) return Conflict(new { message = RefundProofChanged });
        var split = request.Split;
        TerminationEvidence? consent = null;
        if (split is not null)
        {
            if (!IsPositiveMinorAmount(split.RefundAmount)) return BadRequest(new { message = SplitAmountInvalid });
            if (split.TargetContractId.HasValue != split.TargetInvoicePaymentId.HasValue || split.TargetContractId == id)
                return BadRequest(new { message = TerminationOffsetTargetChanged });
            var required = split.TargetContractId.HasValue ? TerminationOffsetConsentRequired : TerminationConsentRequired;
            if (!split.ConfirmedConsent) return BadRequest(new { message = required });
            consent = await ReadAvailableTerminationEvidenceAsync(id, split.ConsentDocumentId, ct);
            if (consent is null || consent.Version != split.ConsentDocumentVersion)
                return Conflict(new { message = required });
        }
        var recipient = Normalize(request.RecipientName);
        var accountNumber = BankStatementImportRules.NormalizeBankAccount(request.RecipientAccount);
        if (recipient is not { Length: >= 4 and <= 160 } || recipient.Any(char.IsControl)
            || accountNumber.Length != 20 || !accountNumber.All(char.IsAsciiDigit))
            return BadRequest(new { message = "Укажите имя получателя и расчётный счёт из документа с реквизитами." });
        var details = await ReadAvailableTerminationEvidenceAsync(id, request.DetailsDocumentId, ct);
        if (details is null || details.Version != request.DetailsDocumentVersion)
            return Conflict(new { message = RefundDetailsRequired });
        var proof = await ReadAvailableTerminationClosingProofAsync(id, request.DraftId, request.ReconciliationVersionId,
            request.SignatureExceptionId, ct);
        if (proof is null) return Conflict(new { message = SignedTerminationActUnavailable });

        return await FinancialSourceLease.RunAsync<ContractTerminationRefundReceiptDto>(_db, async lease =>
        {
            await lease.AcquireContractTerminationAsync(id, split?.TargetContractId, ct);
            await lease.AcquireTerminationEvidenceAsync([proof.CaseId, details.CaseId, consent?.CaseId ?? 0],
                [proof.Id, details.Id, consent?.Id ?? 0], ct);
            var contract = await LoadEditableContractDetailAsync(id, ct);
            if (contract is null) return NotFound();
            if (await RequireSectionPermissionAsync(RolePermissionCatalog.Contracts, permission => permission.CanEdit, ct) is { } noEdit)
                return noEdit;
            if (!await CanPrepareTerminationRefundAsync(ct)) return Forbid();
            if (await ReadTerminationEvidenceAsync(id, details.Id, ct) != details)
                return Conflict(new { message = RefundDetailsRequired });
            if (consent is not null && await ReadTerminationEvidenceAsync(id, consent.Id, ct) != consent)
                return Conflict(new { message = split!.TargetContractId.HasValue ? TerminationOffsetConsentRequired : TerminationConsentRequired });
            var money = await ResolveTerminationReconciliationAccessAsync(ct);
            if (money is null) return Forbid();
            var draft = await ActiveTerminationDrafts(id).SingleOrDefaultAsync(ct);
            if (draft is null || draft.Id != request.DraftId || IsTerminationClosed(contract))
                return Conflict(new { message = TerminationDraftChanged });

            var balanceCredit = await ScopedTerminationBalanceCredits(id).Include(item => item.BalanceTransaction).SingleOrDefaultAsync(ct);
            if (balanceCredit is not null && !money.AllowedCompanyIds.Contains(balanceCredit.CompanyId)) return Forbid();
            var existing = await ScopedTerminationRefunds(id).Include(item => item.RefundTask)
                .Include(item => item.PaymentOrder).ThenInclude(order => order!.Task).SingleOrDefaultAsync(ct);
            if (existing is not null)
            {
                if (!money.AllowedCompanyIds.Contains(existing.CompanyId)) return Forbid();
                var assigneeZone = await CalendarTimeZoneHelper.ResolveUserTimeZoneAsync(_db, request.AssigneeId, ct);
                if (existing.ReconciliationVersionId != request.ReconciliationVersionId || existing.SignatureExceptionId != request.SignatureExceptionId
                    || existing.ClosingDocumentId != proof.Id || existing.ClosingDocumentVersion != proof.Version
                    || existing.DetailsDocumentId != details.Id || existing.DetailsDocumentVersion != details.Version
                    || existing.MoneyAccountId != request.MoneyAccountId || existing.RefundTask.AssigneeUserId != request.AssigneeId
                    || existing.RecipientName != recipient || existing.RecipientAccountKey != BankStatementImportService.RefundCounterpartyAccountKey(existing.CompanyId, accountNumber)
                    || !MatchesTerminationRefundSplit(existing, balanceCredit, split)
                    || request.DueDate.HasValue
                        && DateOnly.FromDateTime(CalendarTimeZoneHelper.ToUserLocal(existing.RefundTask.DueAt, assigneeZone)) != request.DueDate)
                    return Conflict(new { message = "Задача возврата уже оформлена с другими условиями. Откройте сохранённую задачу." });
                var result = await DescribeTerminationRefundAsync(contract, existing, balanceCredit, details, money, ct);
                if (result.Result is { } blocked) return blocked;
                await lease.CommitAsync(ct);
                return Ok(result.Value! with { DraftVersion = draft.Version });
            }
            if (await ScopedTerminationRefunds(id).IgnoreQueryFilters().AnyAsync(ct))
                return Conflict(new { message = "Возврат уже зарегистрирован. Проверьте связанную задачу в журнале." });
            if (!MatchesTerminationDraft(draft, request.DraftId, request.DraftVersion))
                return Conflict(new { message = TerminationDraftChanged });
            if (await RequireTerminationServiceActAsync(contract, draft, lease, ct) is { } serviceActError)
                return serviceActError;
            var resolved = await ResolveRefundPlanAsync(contract, draft, ct);
            if (resolved.Result is { } invalid) return invalid;
            var plan = resolved.Value!;
            if (expected != TerminationRefundToken(draft, plan) || plan.Proof != proof
                || plan.Act.VersionId != request.ReconciliationVersionId || plan.Act.SignatureExceptionId != request.SignatureExceptionId)
                return Conflict(new { message = RefundProofChanged });
            var financial = plan.Act.Financial;
            var requestedDetails = await _db.ContractTerminationRefundDetailsRequests.AsNoTracking()
                .Where(item => item.ProcessId == draft.Id && item.ReconciliationVersionId == plan.Act.VersionId
                    && item.Task.Status != "cancelled").SingleOrDefaultAsync(ct);
            if (requestedDetails is not null && (requestedDetails.ConfirmedDocumentId != details.Id
                || requestedDetails.ConfirmedDocumentVersion != details.Version || details.CaseId != plan.Proof.CaseId))
                return Conflict(new { message = RefundDetailsRequired });
            var detailsCase = await ReadWorkDisputeCaseAsync(contract, draft, details.CaseId, financial.ClientId, financial.LegalEntityId, ct);
            if (detailsCase is null) return Conflict(new { message = RefundDetailsRequired });
            if (!await RefundBankAccounts(money, financial.CompanyId).AnyAsync(item => item.Id == request.MoneyAccountId, ct))
                return Conflict(new { message = "Выберите доступный рублёвый счёт компании для возврата." });
            var accountant = await TerminationRefundPolicy.Accountants(_db, financial.CompanyId)
                .Where(item => item.Id == request.AssigneeId).Select(item => new { item.Id, item.FullName }).SingleOrDefaultAsync(ct);
            if (accountant is null) return Conflict(new { message = "Бухгалтеру нужен доступ к платежам, счетам и делу." });
            if (balanceCredit is not null && (!request.ReplaceBalanceCredit || balanceCredit.ProcessId != draft.Id
                    || balanceCredit.BalanceTransactionId.HasValue || balanceCredit.CompanyId != financial.CompanyId))
                return Conflict(new { message = "Подтвердите замену сохранённого распоряжения переплатой." });
            var refundAmount = split?.RefundAmount ?? plan.Amount;
            OffsetPlan? target = null;
            if (split is not null)
            {
                var remainderAmount = plan.Amount - refundAmount;
                if (!IsPositiveMinorAmount(remainderAmount)) return BadRequest(new { message = SplitAmountInvalid });
                var destination = await ValidateTerminationCreditDestinationAsync(contract, draft, financial, consent!, remainderAmount,
                    split.TargetContractId, split.TargetInvoicePaymentId, ct);
                if (destination.Error is { } targetError) return targetError;
                target = destination.Target;
            }

            var now = TerminationObjectionTimestamp();
            var zone = await CalendarTimeZoneHelper.ResolveUserTimeZoneAsync(_db, accountant.Id, ct);
            var today = DateOnly.FromDateTime(CalendarTimeZoneHelper.ToUserLocal(now, zone));
            if (request.DueDate is { } day && (day < today || day > today.AddYears(1)))
                return BadRequest(new { message = "Укажите срок возврата между сегодняшним днём и годом вперёд." });
            var dueAt = request.DueDate is { } due
                ? CalendarTimeZoneHelper.FromUserLocalToUtc(due.ToDateTime(new TimeOnly(18, 0)), zone)
                : await WorkingDayDeadline.CalculateAsync(_db, now, accountant.Id, days: 10, ct);
            if (dueAt < now) return BadRequest(new { message = "Выбранный срок возврата уже прошёл." });
            var number = contract.Number;
            var terminationDate = draft.TerminationDate!.Value.Date.ToString("dd.MM.yyyy", CultureInfo.InvariantCulture);
            var purpose = $"Возврат излишне уплаченных денежных средств по договору № {number} в связи с расторжением от {terminationDate}. {ContractTerminationRefund.Reference(draft.Id)}";
            var amount = refundAmount.ToString("N2", CultureInfo.GetCultureInfo("ru-RU"));
            var task = new TaskJournalItem
            {
                Title = $"Вернуть клиенту {amount} ₽ по договору № {number}",
                ObjectName = $"Договор № {number}",
                Description = $"""
                    Отправьте подготовленное платёжное поручение в банк на сумму {amount} ₽.
                    Назначение платежа: {purpose}
                    После отправки проверьте списание по банковской выписке.
                    """,
                ClientId = financial.ClientId,
                LegalEntityId = financial.LegalEntityId,
                ClientCaseId = details.CaseId,
                ClientBillingClassification = TaskClientBillingClassification.Internal,
                BillingDecisionAt = now,
                AuthorUserId = actor,
                AuthorName = User.GetDisplayName(),
                AssigneeUserId = accountant.Id,
                AssigneeName = accountant.FullName,
                DueAt = dueAt,
                Type = "control",
                ChannelsJson = """["inApp","max"]""",
                RemindersJson = """["atDue"]""",
                CreatedAt = now,
                UpdatedAt = now,
            };
            var refund = new ContractTerminationRefund
            {
                ProcessId = draft.Id,
                ReconciliationVersionId = plan.Act.VersionId,
                SignatureExceptionId = plan.Act.SignatureExceptionId,
                ClosingDocumentId = proof.Id,
                ClosingDocumentVersion = proof.Version,
                DetailsDocumentId = details.Id,
                DetailsDocumentVersion = details.Version,
                CompanyId = financial.CompanyId,
                MoneyAccountId = request.MoneyAccountId,
                RecipientAccountKey = BankStatementImportService.RefundCounterpartyAccountKey(financial.CompanyId, accountNumber)!,
                RecipientAccountTail = accountNumber[^4..],
                RecipientName = recipient,
                AmountMinor = decimal.ToInt64(refundAmount * 100m),
                Purpose = purpose,
                RefundTask = task,
                RequestedAtUtc = now,
            };
            refund.PaymentOrder = await TerminationRefundOrders.CreateAsync(_db, refund, id, now, ct);
            _db.ContractTerminationRefunds.Add(refund);
            if (split is not null)
            {
                balanceCredit = SetTerminationBalanceCredit(balanceCredit, draft, plan, consent!, request.AssigneeId,
                    plan.Amount - refundAmount, target);
                RecordTerminationBalanceCredit(id, balanceCredit, "TERM_BALANCE_CREDIT_SELECTED", SplitPrepared, now);
            }
            else if (balanceCredit is not null)
            {
                _db.ContractTerminationBalanceCredits.Remove(balanceCredit);
                RecordTerminationBalanceCredit(id, balanceCredit, "TERM_BALANCE_CREDIT_REPLACED",
                    "Вместо зачисления на баланс оформлен денежный возврат.", now);
                balanceCredit = null;
            }
            if (!await AdvanceTerminationOverpaymentDraftAsync(draft, plan.Act, actor, now, ct))
                return Conflict(new { message = RefundProofChanged });
            await _db.SaveChangesAsync(ct);
            _db.ObjectAuditEvents.Add(new ObjectAuditEvent
            {
                ObjectType = "contract",
                ObjectId = id,
                Action = "TERM_REFUND_REQUESTED",
                Description = split is null ? "Бухгалтеру назначен возврат переплаты по согласованному акту сверки." : SplitPrepared,
                ActorUserId = actor,
                ActorUserName = User.GetDisplayName(),
                CreatedAt = now,
                MetadataJson = JsonSerializer.Serialize(new
                {
                    draft.Id,
                    refund.ReconciliationVersionId,
                    refund.ClosingDocumentId,
                    refund.DetailsDocumentId,
                    refund.MoneyAccountId,
                    refund.AmountMinor,
                    refund.RefundTaskId,
                    PaymentOrderTaskId = refund.PaymentOrder.TaskId,
                }),
            });
            await _db.SaveChangesAsync(ct);
            await lease.CommitAsync(ct);
            return Ok(MapTerminationRefund(refund, details, balanceCredit) with
            {
                DraftVersion = draft.Version,
                PaymentOrder = DescribeRefundPaymentOrder(refund, canRecord: actor == accountant.Id || money.Visibility.IsAdmin),
            });
        }, ct);
    }

    private static bool MatchesTerminationRefundSplit(ContractTerminationRefund refund, ContractTerminationBalanceCredit? credit,
        RequestTerminationRefundSplit? split)
        => split is null ? credit is null : credit is not null && refund.AmountMinor / 100m == split.RefundAmount
            && credit.ProcessId == refund.ProcessId && credit.ConsentDocumentId == split.ConsentDocumentId
            && credit.ConsentDocumentVersion == split.ConsentDocumentVersion
            && credit.TargetContractId == split.TargetContractId && credit.TargetInvoicePaymentId == split.TargetInvoicePaymentId;

    private static string DescribeTerminationRefundStatus(ContractTerminationRefund refund, ContractTerminationBalanceCredit? credit)
    {
        if (credit is null)
            return refund.DebitOperationId.HasValue ? "Возврат подтверждён банковской выпиской."
                : "Бухгалтеру назначена задача. Ожидаем списание по выписке.";
        if (!credit.BalanceTransactionId.HasValue)
            return refund.DebitOperationId.HasValue ? "Частичный возврат подтверждён. Остаток будет проведён при закрытии договора." : SplitPrepared;
        return refund.DebitOperationId.HasValue ? "Возврат подтверждён, остаток переплаты проведён." : "Остаток проведён. Ожидаем списание по выписке.";
    }

    private async Task<ActionResult<RefundPlan>> ResolveRefundPlanAsync(Contract contract, ContractTerminationProcess draft,
        CancellationToken ct)
    {
        var saved = ReadTerminationPackageJson<SavedTerminationWork>(draft.WorkReviewJson);
        if (saved?.Result is not { Difference: < 0m, ConfirmedAtUtc: not null } || HasActiveWorkDispute(draft)
            || draft.TerminationDate is not DateTime date)
            return Conflict(new { message = "Сначала подтвердите расчёт работ с переплатой." });
        var read = await ReadTerminationWorkSourceAsync(contract, draft, ct);
        if (read.Result is { } workError) return workError;
        var source = read.Value!;
        if (source.Fingerprint != saved.SourceFingerprint)
            return Conflict(new { message = TerminationWorkChanged });
        var serviceAct = await ReadTerminationServiceActAsync(contract, draft, source, saved.Result, ct);
        if (serviceAct.View.State is not ("covered" or "not-required"))
            return Conflict(new { message = "Оформите акт оказанных услуг и проверьте начисления по договору." });
        var current = await ResolveCurrentTerminationClosingActAsync(contract, draft, DateOnly.FromDateTime(date), ct);
        if (current.Result is { } signedError) return signedError;
        var act = current.Value!;
        var access = await ReadTerminationSignatureCaseAccessAsync(write: false, ct);
        if (access is null || await ReadRecordedTerminationClosingEvidenceAsync(contract.Id, act.VersionId, act.Target, access,
                act.SignatureExceptionId, ct) is not { } proof)
            return Conflict(new { message = SignedTerminationActUnavailable });
        var amount = -saved.Result.Difference;
        if (!await IsRefundBalanceConfirmedAsync(contract, act, amount, ct))
            return Conflict(new { message = "Сверьте начисления, остатки счетов и сальдо подписанного акта перед возвратом." });
        return new RefundPlan(amount, act, proof, saved);
    }

    private async Task<bool> IsRefundBalanceConfirmedAsync(Contract contract, CurrentTerminationAct act, decimal amount, CancellationToken ct)
    {
        if (!IsPositiveMinorAmount(amount) || act.Financial.Preview.Balance != -amount
            || await InvoiceInstallmentSuspensions.HasActiveForContractAsync(_db, contract.Id, ct))
            return false;
        var accounts = await _db.ResolveSectionAccessAsync(User, RolePermissionCatalog.Accounts, ct, requireApprovedUser: true);
        var reviews = await BuildTerminationInvoiceReviewAsync(contract, accounts?.Visibility, await ReadTerminationReversalsAsync(contract, ct), ct);
        return reviews is not null && reviews.All(item => !item.NeedsVerification && item.OutstandingAmount is 0m);
    }

    private async Task<ActionResult?> CheckTerminationRefundAsync(Contract contract, ContractTerminationProcess draft,
        SavedTerminationWork? work, CurrentTerminationAct act, TerminationEvidence proof, CancellationToken ct)
    {
        var refund = await ScopedTerminationRefunds(contract.Id).AsNoTracking().Include(item => item.RefundTask).SingleOrDefaultAsync(ct);
        if (work?.Result is not { Difference: < 0m, ConfirmedAtUtc: not null })
        {
            if (refund is not null) return Conflict(new { message = RefundProofChanged });
            return act.Financial.Preview.Balance < 0m
                ? Conflict(new { message = "Подтвердите объём работ и оформите возврат переплаты по акту сверки." })
                : null;
        }
        if (refund is null) return Conflict(new { message = RefundRequired });
        var amount = -work.Result.Difference;
        if (refund.AmountMinor / 100m != amount || !await IsRefundBalanceConfirmedAsync(contract, act, amount, ct))
            return Conflict(new { message = RefundProofChanged });
        return await CheckTerminationRefundProofAsync(contract, draft, act, proof, refund, ct);
    }

    private async Task<ActionResult?> CheckTerminationRefundProofAsync(Contract contract, ContractTerminationProcess draft,
        CurrentTerminationAct act, TerminationEvidence proof, ContractTerminationRefund refund, CancellationToken ct)
    {
        if (refund.ProcessId != draft.Id || refund.RefundTask.Status == "cancelled"
            || refund.RefundTask.AssigneeUserId is not int assignee
            || !await TerminationRefundPolicy.Accountants(_db, refund.CompanyId).AnyAsync(item => item.Id == assignee, ct))
            return Conflict(new { message = RefundRequired });
        if (refund.ReconciliationVersionId != act.VersionId || refund.SignatureExceptionId != act.SignatureExceptionId
            || refund.ClosingDocumentId != proof.Id || refund.ClosingDocumentVersion != proof.Version
            || refund.CompanyId != act.Financial.CompanyId || refund.AmountMinor <= 0)
            return Conflict(new { message = RefundProofChanged });
        if (await ReadTerminationEvidenceAsync(contract.Id, refund.DetailsDocumentId, ct) is not { } details
            || details.Version != refund.DetailsDocumentVersion)
            return Conflict(new { message = RefundDetailsRequired });
        return null;
    }

    private IQueryable<ContractTerminationRefund> ScopedTerminationRefunds(int contractId)
        => _db.ContractTerminationRefunds.Where(refund => _db.ContractTerminationProcesses
            .Any(item => item.ContractId == contractId && item.Id == refund.ProcessId));

    private IQueryable<MoneyAccount> RefundBankAccounts(BankStatementImportAccessContext access, int companyId)
        => BankStatementImportAccess.CoherentAccounts(_db,
                BankStatementImportAccess.ScopeAccounts(_db.MoneyAccounts.AsNoTracking(), access, ignoreQueryFilters: false),
                forNewOperations: true)
            .Where(item => item.CompanyId == companyId && item.Source == MoneyOperationSource.Bank && item.Currency == "RUB");

    private async Task<bool> CanPrepareTerminationRefundAsync(CancellationToken ct)
        => await RequireSectionPermissionAsync(RolePermissionCatalog.Payments, permission => permission.CanEdit, ct) is null
            && await RequireSectionPermissionAsync(RolePermissionCatalog.Accounts, permission => permission.CanEdit, ct) is null
            && await RequireSectionPermissionAsync(RolePermissionCatalog.Tasks, permission => permission.CanCreate, ct) is null;

    private static ContractTerminationRefundReceiptDto MapTerminationRefund(ContractTerminationRefund refund, TerminationEvidence details,
        ContractTerminationBalanceCredit? credit = null)
        => new(refund.RefundTaskId, refund.AmountMinor / 100m, refund.Purpose, refund.RecipientAccountTail,
            details.Id, details.CaseId, refund.RefundTask.DueAt, refund.DebitOperationId, credit?.FollowUpTaskId ?? refund.FollowUpTaskId,
            RemainderAmount: credit?.AmountMinor / 100m, RemainderPosted: credit?.BalanceTransactionId.HasValue == true,
            RemainderIsOffset: credit?.TargetContractId.HasValue == true);

    private static string TerminationRefundToken(ContractTerminationProcess draft, RefundPlan plan)
        => HashTerminationWork(new
        {
            Action = "termination-refund",
            draft.Id,
            draft.Version,
            plan.Act.VersionId,
            plan.Act.SignatureExceptionId,
            plan.Act.Fingerprint,
            plan.Amount,
            Work = TerminationWorkCalculationKey(plan.Work),
            DocumentId = plan.Proof.Id,
            DocumentVersion = plan.Proof.Version,
        });
}
