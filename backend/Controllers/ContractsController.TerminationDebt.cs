using System.Text.Json;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Invoices;
using PayPlanner.Api.Services.Payments;

namespace PayPlanner.Api.Controllers;

public partial class ContractsController
{
    private const string TerminationDebtChanged = "Долг, счета или график изменились. Обновите выверку остатка.";
    private const string KeepTerminationDebtRequired = "Подтвердите, какие действующие счета и взносы останутся к оплате.";
    private sealed record TerminationDebtDisposition(string Fingerprint, Guid ReconciliationVersionId, Guid? SignatureExceptionId,
        int DocumentId, int DocumentVersion, DateTime ConfirmedAtUtc, int ConfirmedByUserId);
    private sealed record TerminationDebtPlan(ContractTerminationDebtDto View, string? Fingerprint,
        bool RemainderEligible = false, bool ScheduleEligible = false);

    [HttpGet("{id:int}/termination-debt")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<ActionResult<ContractTerminationDebtDto>> GetTerminationDebt(int id, [FromQuery] Guid draftId,
        [FromQuery] Guid draftVersion, CancellationToken ct)
    {
        if (!ModelState.IsValid) return ValidationProblem(ModelState);
        if (await CheckTerminationWriteAccessAsync(id, ct) is { } denied) return denied;
        return await FinancialSourceLease.RunAsync<ContractTerminationDebtDto>(_db, async lease =>
        {
            await lease.AcquireContractTerminationAsync(id, ct);
            var contract = await LoadEditableContractDetailAsync(id, ct);
            if (contract is null) return NotFound();
            var draft = await ActiveTerminationDrafts(id).AsNoTracking().SingleOrDefaultAsync(ct);
            if (IsTerminationClosed(contract) || draft is null || !MatchesTerminationDraft(draft, draftId, draftVersion))
                return Conflict(new { message = TerminationDraftChanged });
            if (HasActiveWorkDispute(draft)) return Conflict(new { message = ActiveWorkDispute });
            var saved = ReadTerminationPackageJson<SavedTerminationWork>(draft.WorkReviewJson);
            if (saved?.Result is not { Difference: > 0m, ConfirmedAtUtc: not null })
                return Conflict(new { message = "Сначала подтвердите расчёт работ с задолженностью клиента." });
            var read = await ReadTerminationWorkSourceAsync(contract, draft, ct);
            if (read.Result is { } failure) return failure;
            var source = read.Value!;
            if (source.Fingerprint != saved.SourceFingerprint) return Conflict(new { message = TerminationWorkChanged });
            var reversals = await ReadTerminationReversalsAsync(contract, ct);
            var plan = await ReviewTerminationDebtPlanAsync(contract, draft, saved, source.Financial, reversals, ct);
            var view = plan.View;
            view = view with
            {
                RemainderInvoice = await ReadTerminationRemainderInvoiceAsync(draft.Id, ct),
                ScheduleReplacement = await ReadTerminationScheduleReceiptAsync(draft.Id, ct),
            };
            if (plan.Fingerprint is not null || plan.RemainderEligible || plan.ScheduleEligible)
            {
                var serviceAct = await ReadTerminationServiceActAsync(contract, draft, source, saved.Result, ct);
                if (serviceAct.View.State != "covered")
                    view = view with { Message = "Оформите акт оказанных услуг по подтверждённому расчёту." };
                else if (await ReadTerminationSignatureCaseAccessAsync(write: false, ct) is { } access
                    && (await ResolveCurrentTerminationClosingActAsync(contract, draft, source.Date, ct)).Value is { } current
                    && await ReadRecordedTerminationClosingEvidenceAsync(id, current.VersionId, current.Target, access,
                        current.SignatureExceptionId, ct) is { } proof)
                {
                    var accepted = MatchesTerminationDebtDisposition(saved.DebtDisposition, plan, current, proof);
                    view = view with
                    {
                        Message = accepted ? "Действующие суммы оставлены к оплате по указанным срокам." : view.Message,
                        ReconciliationVersionId = current.VersionId,
                        SignatureExceptionId = current.SignatureExceptionId,
                        ConfirmedAtUtc = accepted ? saved.DebtDisposition!.ConfirmedAtUtc : null,
                    };
                    if (plan.Fingerprint is not null && !accepted
                        && await RequireSectionPermissionAsync(RolePermissionCatalog.Accounts, permission => permission.CanEdit, ct) is null)
                        view = view with { Version = TerminationWorkProtector().Protect(TerminationDebtToken(draft.Id, draft.Version, plan, current, proof)) };
                    if (!accepted && plan.ScheduleEligible && view.ScheduleReplacement is null
                        && await RequireSectionPermissionAsync(RolePermissionCatalog.Accounts, permission => permission.CanEdit, ct) is null
                        && await ReadTerminationScheduleBasisAsync(contract, plan, current, ct) is { } schedule)
                    {
                        var today = await ResolveTerminationInvoiceDateAsync(ct);
                        view = view with
                        {
                            ScheduleOffer = new(schedule.Invoice.Id, schedule.Invoice.Account ?? schedule.Invoice.Invoice!.Number,
                                plan.View.Debt, plan.View.Outstanding, schedule.Unpaid.Length, today,
                                TerminationWorkProtector().Protect(TerminationScheduleToken(draft, saved, plan, current, proof, schedule, today))),
                        };
                    }
                    if (plan.RemainderEligible && view.RemainderInvoice is null
                        && await RequireSectionPermissionAsync(RolePermissionCatalog.Accounts, permission => permission.CanCreate, ct) is null
                        && await ReadTerminationRemainderBasisAsync(plan, current, ct) is { } basis)
                    {
                        var issueDate = await ResolveTerminationInvoiceDateAsync(ct);
                        var offer = new ContractTerminationRemainderOfferDto(basis.Id, basis.Number, plan.View.Shortfall, issueDate,
                            TerminationWorkProtector().Protect(TerminationRemainderToken(draft, saved, plan, current, proof, basis, issueDate)));
                        view = view with { RemainderOffer = offer, Message = "Можно создать счёт на недостающую сумму по оформленному акту." };
                    }
                }
                else view = view with { Message = "Сначала приложите подписанный актуальный акт сверки или оформите решение руководителя." };
            }
            await lease.CommitAsync(ct);
            return Ok(view);
        }, ct);
    }

    [HttpPost("{id:int}/termination-debt/keep")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<ActionResult<ContractTerminationDebtDto>> KeepTerminationDebt(int id, [FromBody] KeepContractTerminationDebtRequest request,
        CancellationToken ct)
    {
        if (!ModelState.IsValid) return ValidationProblem(ModelState);
        if (User.GetUserId() is not int actor || actor <= 0) return Unauthorized();
        if (await CheckTerminationWriteAccessAsync(id, ct) is { } denied) return denied;
        if (await RequireSectionPermissionAsync(RolePermissionCatalog.Accounts, permission => permission.CanEdit, ct) is { } noWrite)
            return noWrite;
        var expected = ReadTerminationWorkToken(request.Version);
        if (expected is null) return Conflict(new { message = TerminationDebtChanged });
        var proof = await ReadAvailableTerminationClosingProofAsync(id, request.DraftId, request.ReconciliationVersionId,
            request.SignatureExceptionId, ct);
        if (proof is null) return Conflict(new { message = SignedTerminationActUnavailable });

        return await FinancialSourceLease.RunAsync<ContractTerminationDebtDto>(_db, async lease =>
        {
            await lease.AcquireContractTerminationAsync(id, ct);
            await lease.AcquireTerminationEvidenceAsync(proof.CaseId, proof.Id, ct);
            var contract = await LoadEditableContractDetailAsync(id, ct);
            if (contract is null) return NotFound();
            if (await RequireSectionPermissionAsync(RolePermissionCatalog.Contracts, permission => permission.CanEdit, ct) is { } noContractEdit)
                return noContractEdit;
            if (await RequireSectionPermissionAsync(RolePermissionCatalog.Accounts, permission => permission.CanEdit, ct) is { } forbidden)
                return forbidden;
            var draft = await ActiveTerminationDrafts(id).SingleOrDefaultAsync(ct);
            if (IsTerminationClosed(contract) || draft is null || draft.Id != request.DraftId
                || draft.TerminationDate is not DateTime date)
                return Conflict(new { message = TerminationDraftChanged });
            var saved = ReadTerminationPackageJson<SavedTerminationWork>(draft.WorkReviewJson);
            if (saved?.Result is not { Difference: > 0m, ConfirmedAtUtc: not null })
                return Conflict(new { message = "Сначала подтвердите расчёт работ с задолженностью клиента." });
            if (await RequireTerminationServiceActAsync(contract, draft, lease, ct) is { } serviceActError) return serviceActError;
            var current = await ResolveCurrentTerminationClosingActAsync(contract, draft, DateOnly.FromDateTime(date), ct);
            if (current.Result is { } actError) return actError;
            var act = current.Value!;
            if (act.VersionId != request.ReconciliationVersionId || act.SignatureExceptionId != request.SignatureExceptionId)
                return Conflict(new { message = SignedTerminationActChanged });
            if (await ReadTerminationSignatureCaseAccessAsync(write: false, ct) is not { } access
                || await ReadRecordedTerminationClosingEvidenceAsync(id, act.VersionId, act.Target, access, act.SignatureExceptionId, ct) != proof)
                return Conflict(new { message = SignedTerminationActUnavailable });
            var reversals = await ReadTerminationReversalsAsync(contract, ct);
            var plan = await ReviewTerminationDebtPlanAsync(contract, draft, saved, act.Financial, reversals, ct);
            if (plan.Fingerprint is null) return Conflict(new { message = plan.View.Message });
            if (expected != TerminationDebtToken(draft.Id, request.DraftVersion, plan, act, proof))
                return Conflict(new { message = TerminationDebtChanged });
            if (MatchesTerminationDebtDisposition(saved.DebtDisposition, plan, act, proof))
            {
                await lease.CommitAsync(ct);
                return Ok(ConfirmedTerminationDebtView(plan, draft, saved.DebtDisposition!));
            }
            if (draft.Version != request.DraftVersion) return Conflict(new { message = TerminationDraftChanged });
            var now = TerminationObjectionTimestamp();
            var disposition = new TerminationDebtDisposition(plan.Fingerprint, act.VersionId, act.SignatureExceptionId,
                proof.Id, proof.Version, now, actor);
            draft.WorkReviewJson = JsonSerializer.Serialize(saved with { DebtDisposition = disposition });
            draft.Version = Guid.NewGuid();
            draft.UpdatedAtUtc = now;
            draft.UpdatedByUserId = actor;
            _db.ObjectAuditEvents.Add(new ObjectAuditEvent
            {
                ObjectType = "contract",
                ObjectId = id,
                Action = "TERMINATION_RECEIVABLES_KEPT",
                Description = "Подтверждены счета и взносы, оставленные на контроле после расторжения.",
                ActorUserId = actor,
                ActorUserName = User.GetDisplayName(),
                CreatedAt = now,
                MetadataJson = JsonSerializer.Serialize(new { DraftId = draft.Id, disposition, plan.View.Debt, plan.View.Invoices }),
            });
            await _db.SaveChangesAsync(ct);
            await lease.CommitAsync(ct);
            return Ok(ConfirmedTerminationDebtView(plan, draft, disposition));
        }, ct);
    }

    private async Task<TerminationDebtPlan> ReviewTerminationDebtPlanAsync(Contract contract, ContractTerminationProcess draft,
        SavedTerminationWork saved,
        ReconciliationPreviewSource financial, IReadOnlyDictionary<int, PostedInvoiceAccrualReversal> reversals, CancellationToken ct)
    {
        var plan = await BuildTerminationDebtPlanAsync(contract, saved, financial, reversals, ct);
        if (plan.Fingerprint is null || draft.InstallmentDecisionPlanJson is null) return plan;

        // A draft choice never cancels money or silently authorizes keeping the same installments.
        var choices = ReadTerminationInstallmentPlan(draft.InstallmentDecisionPlanJson)?.Decisions;
        if (choices is not null && !choices.Any(choice => choice.Action != ContractTerminationInstallmentDecision.KeepActive
            && plan.View.Invoices.Any(invoice => invoice.PaymentId == choice.PaymentId
                && invoice.Installments.Any(line => line.OutstandingAmount > 0m))))
            return plan;

        return plan with
        {
            Fingerprint = null,
            View = plan.View with
            {
                Message = "Решение в черновике не позволяет оставить текущие взносы. Проверьте выбор в разделе «Счета и графики оплаты» и сохраните черновик.",
            },
        };
    }

    private async Task<TerminationDebtPlan> BuildTerminationDebtPlanAsync(Contract contract, SavedTerminationWork saved,
        ReconciliationPreviewSource financial, IReadOnlyDictionary<int, PostedInvoiceAccrualReversal> reversals, CancellationToken ct)
    {
        var work = saved.Result;
        var accounts = await _db.ResolveSectionAccessAsync(User, RolePermissionCatalog.Accounts, ct, requireApprovedUser: true);
        var source = await BuildTerminationInvoiceReviewAsync(contract, accounts?.Visibility, reversals, ct);
        var representatives = GetContractInvoicePayments(contract).Where(item => item.Type == PaymentType.Income).ToDictionary(item => item.Id);
        var current = (source ?? []).Where(item => representatives.ContainsKey(item.PaymentId)).ToArray();
        var invoices = current.Where(item => item is { PaidAmount: not null, OutstandingAmount: > 0m })
            .Select(item => new ContractTerminationDebtInvoiceDto(item.PaymentId, item.Number, item.PaidAmount!.Value,
                item.OutstandingAmount!.Value, InvoicePaymentStateService.EffectivePlannedDate(representatives[item.PaymentId]), item.Installments)).ToArray();
        var outstanding = invoices.Sum(item => item.OutstandingAmount);
        var view = new ContractTerminationDebtDto(work.WorkTotal, work.PaidTotal, work.Difference, financial.Preview.Balance, outstanding,
            Math.Max(0m, work.Difference - outstanding), Math.Max(0m, outstanding - work.Difference), invoices, string.Empty);
        if (!HasCompleteSection(accounts) || source is null || current.Any(item => item.NeedsVerification))
            return new(view with { Message = "Проверьте связи и суммы счетов и взносов договора." }, null);
        if (await InvoiceInstallmentSuspensions.HasActiveForContractAsync(_db, contract.Id, ct))
            return new(view with { Message = InvoiceInstallmentSuspensions.ResumeBeforeClosing }, null);
        var active = invoices.Select(item => representatives[item.PaymentId]).ToArray();
        var schedules = active.ToDictionary(invoice => invoice.Id, invoice =>
            InvoicePaymentStateService.SelectStatusSourcePayments((invoice.Invoice?.Payments ?? []).ToArray(), invoice.Id, invoice.Amount));
        if (active.Any(item => !item.InvoiceId.HasValue)
            || invoices.Any(item => schedules[item.PaymentId].Sum(InvoicePaymentStateService.ResolveOutstandingAmount) != item.OutstandingAmount))
            return new(view with { Message = "Остатки счёта и его платежей расходятся. Сверьте график." }, null);

        invoices = invoices.Select(invoice => invoice.Installments.Count != 0 || schedules[invoice.PaymentId].All(item => item.Id == invoice.PaymentId)
            ? invoice
            : invoice with
            {
                Installments = schedules[invoice.PaymentId].Select(item => new ContractTerminationInstallmentDto(item.Id,
                    InvoicePaymentStateService.EffectivePlannedDate(item), (item.LastPaymentDate ?? item.PaidDate)?.Date,
                    item.Amount, InvoicePaymentStateService.ResolvePaidAmount(item), InvoicePaymentStateService.ResolveOutstandingAmount(item),
                    item.Status.ToString())).ToArray(),
            }).ToArray();
        view = view with { Invoices = invoices };
        var paymentIds = active.SelectMany(item => (item.Invoice?.Payments ?? []).Select(line => line.Id).Append(item.Id)).Distinct().ToArray();
        if (paymentIds.Length > 0 && (await _db.Payments.AsNoTracking().AnyAsync(item => paymentIds.Contains(item.Id)
                && item.ContractId.HasValue && item.ContractId != contract.Id, ct)
            || await _db.ContractInvoices.AsNoTracking().AnyAsync(item => paymentIds.Contains(item.InvoiceId) && item.ContractId != contract.Id, ct)
            || await _db.ContractPayments.AsNoTracking().AnyAsync(item => paymentIds.Contains(item.PaymentId) && item.ContractId != contract.Id, ct)))
            return new(view with { Message = "Счёт или его платежи связаны с другим договором. Проверьте принадлежность задолженности." }, null);
        if (financial.Preview.Balance != work.Difference)
            return new(view with { Message = "Сальдо акта сверки расходится с долгом по фактически оказанным услугам. Сверьте начисления, акты и оплаты." }, null);
        var payable = schedules.Values.SelectMany(items => items).Where(item => InvoicePaymentStateService.ResolveOutstandingAmount(item) > 0m)
            .DistinctBy(item => item.Id).ToArray();
        var obligations = payable.Select(item => item.Id).ToArray();
        if (payable.Any(item => item.Status is not (PaymentStatus.Pending or PaymentStatus.Overdue)
                || item.Date.Date != InvoicePaymentStateService.EffectivePlannedDate(item).Date)
            || await PaymentCreditInvariantScope.CancellationProtectedPayments(_db).AsNoTracking()
                .AnyAsync(item => obligations.Contains(item.Id), ct))
            return new(view with { Message = "Часть остатка нельзя оставить на обычном контроле. Проверьте сроки и статусы платежей в счетах." }, null);
        if (view.Shortfall > 0m)
            return new(view with { Message = "Действующих платежей не хватает для покрытия долга. Проверьте основание для счёта на остаток." },
                null, RemainderEligible: true, ScheduleEligible: true);
        if (view.Excess > 0m)
            return new(view with { Message = "Оставшиеся платежи превышают подтверждённый долг. Уточните лишние начисления перед закрытием." },
                null, ScheduleEligible: true);
        var fingerprint = HashTerminationWork(new
        {
            Work = TerminationWorkCalculationKey(saved),
            Invoices = invoices.Select(item => new
            {
                item.PaymentId,
                InvoiceId = representatives[item.PaymentId].InvoiceId,
                item.Number,
                item.PaidAmount,
                item.OutstandingAmount,
                Due = item.DueDate.Date,
                Installments = item.Installments.Select(line => new { line.PaymentId, Due = line.DueDate.Date, line.PaidAmount, line.OutstandingAmount }),
            }),
        });
        return new(view with { Message = "Действующие счета и взносы покрывают подтверждённый остаток долга." },
            fingerprint, ScheduleEligible: true);
    }

    private async Task<ActionResult?> CheckTerminationDebtDispositionAsync(Contract contract, ContractTerminationProcess draft,
        SavedTerminationWork? work,
        CurrentTerminationAct act, TerminationEvidence proof, IReadOnlyDictionary<int, PostedInvoiceAccrualReversal> reversals, CancellationToken ct)
    {
        if (work?.Result is not { Difference: > 0m, ConfirmedAtUtc: not null }) return null;
        var plan = await ReviewTerminationDebtPlanAsync(contract, draft, work, act.Financial, reversals, ct);
        if (plan.Fingerprint is null) return Conflict(new { message = plan.View.Message });
        return MatchesTerminationDebtDisposition(work.DebtDisposition, plan, act, proof)
            ? null : Conflict(new { message = KeepTerminationDebtRequired });
    }

    private static bool MatchesTerminationDebtDisposition(TerminationDebtDisposition? saved, TerminationDebtPlan plan,
        CurrentTerminationAct act, TerminationEvidence proof)
        => saved is not null && saved.Fingerprint == plan.Fingerprint && saved.ReconciliationVersionId == act.VersionId
            && saved.SignatureExceptionId == act.SignatureExceptionId && saved.DocumentId == proof.Id && saved.DocumentVersion == proof.Version;

    private static string TerminationDebtToken(Guid draftId, Guid draftVersion, TerminationDebtPlan plan,
        CurrentTerminationAct act, TerminationEvidence proof)
        => HashTerminationWork(new
        {
            Action = "keep-termination-debt",
            draftId,
            draftVersion,
            plan.Fingerprint,
            act.VersionId,
            act.SignatureExceptionId,
            proof.Id,
            proof.Version
        });

    private static ContractTerminationDebtDto ConfirmedTerminationDebtView(TerminationDebtPlan plan,
        ContractTerminationProcess draft, TerminationDebtDisposition disposition)
        => plan.View with
        {
            Message = "Действующие суммы оставлены к оплате по указанным срокам.",
            ReconciliationVersionId = disposition.ReconciliationVersionId,
            SignatureExceptionId = disposition.SignatureExceptionId,
            ConfirmedAtUtc = disposition.ConfirmedAtUtc,
            DraftVersion = draft.Version
        };
}
