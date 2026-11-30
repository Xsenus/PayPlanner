using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Invoices;
using PayPlanner.Api.Services.Notifications;

namespace PayPlanner.Api.Controllers;

public partial class ContractsController
{
    private sealed record TerminationInstallmentPlan(string Source, ContractTerminationInstallmentDecision[] Decisions);

    private static bool HasOutstandingTerminationInstallments(Contract contract,
        IReadOnlyDictionary<int, PostedInvoiceAccrualReversal> reversals)
        => GetContractInvoicePayments(contract).Any(invoice =>
        {
            if (invoice.InvoiceWorkflowStatus == InvoiceWorkflowStatus.Cancelled || invoice.Status == PaymentStatus.Cancelled)
                return false;
            var reversal = MatchTerminationReversal(invoice, reversals);
            return invoice.Invoice?.Payments.Any(payment => payment.Id != invoice.Id
                && InvoiceManagedPaymentRules.IsGeneratedInstallmentPayment(payment)
                && InvoicePaymentStateService.ResolveOutstandingAmount(payment) + (reversal?.Adjustments.GetValueOrDefault(payment.Id) ?? 0m) > 0m) == true;
        });

    private async Task<ActionResult?> ValidateTerminationInstallmentDecisionsAsync(Contract contract,
        ContractTerminationInstallmentDecision[] decisions, string? reviewed, string source,
        IReadOnlyDictionary<int, PostedInvoiceAccrualReversal> reversals, CancellationToken ct)
    {
        var access = await _db.ResolveSectionAccessAsync(User, RolePermissionCatalog.Accounts, ct, requireApprovedUser: true);
        if (access?.Permission is not { CanView: true, CanEdit: true }) return Forbid();
        if (decisions.Length > 100 || decisions.Any(item => item is null || item.PaymentId <= 0
                || !ContractTerminationInstallmentDecision.IsKnownAction(item.Action))
            || decisions.GroupBy(item => item.PaymentId).Any(group => group.Skip(1).Any()))
            return BadRequest("Укажите не больше одного действия для каждого графика рассрочки.");
        if (!string.Equals(reviewed, source, StringComparison.Ordinal))
            return Conflict(new { message = "Счета или взносы изменились. Заново проверьте график и выберите действие." });

        var invoices = await BuildTerminationInvoiceReviewAsync(contract, access.Visibility, reversals, ct);
        if (invoices is null) return Forbid();
        var eligible = invoices.Where(CanPlanTerminationInstallments)
            .Select(invoice => invoice.PaymentId).ToHashSet();
        return decisions.All(item => eligible.Contains(item.PaymentId))
            ? null
            : BadRequest("Выберите действие для действующего графика этого договора с неоплаченными взносами.");
    }

    private static bool CanPlanTerminationInstallments(ContractTerminationInvoiceDto invoice)
        => !invoice.NeedsVerification && invoice.AccrualReversal is null && invoice.Status != nameof(PaymentStatus.Cancelled)
            && invoice.Installments.Any(installment => installment.OutstandingAmount > 0m);

    private static TerminationInstallmentPlan? ReadTerminationInstallmentPlan(string? json)
    {
        if (string.IsNullOrWhiteSpace(json)) return null;
        try { return JsonSerializer.Deserialize<TerminationInstallmentPlan>(json); }
        catch (JsonException) { return null; }
    }

    private async Task<IReadOnlyDictionary<int, InvoiceInstallmentSuspension>> ReadActiveInstallmentSuspensionsAsync(
        Contract contract, CancellationToken ct)
    {
        var ids = GetContractInvoicePayments(contract).Where(item => item.InvoiceId.HasValue)
            .Select(item => item.InvoiceId!.Value).Distinct().ToArray();
        return ids.Length == 0 ? new Dictionary<int, InvoiceInstallmentSuspension>()
            : await InvoiceInstallmentSuspensions.Active(_db).AsNoTracking().Where(item => ids.Contains(item.InvoiceId))
                .ToDictionaryAsync(item => item.InvoiceId, ct);
    }

    private static ContractTerminationInstallmentSuspensionDto MapInstallmentSuspension(InvoiceInstallmentSuspension item, bool canResume)
        => new(item.Id, ContractDomainService.NormalizeUtcInstant(item.SuspendedAtUtc), canResume);

    private async Task<ActionResult<ContractTerminationScheduleStateDto>> ChangeInstallmentSuspensionAsync(
        int contractId, int paymentId, ChangeTerminationInstallmentSuspensionRequest request, CancellationToken ct)
    {
        if (!ModelState.IsValid) return ValidationProblem(ModelState);
        if (request.Suspended is not bool suspend || paymentId <= 0 || (!suspend && request.SuspensionId is null))
            return BadRequest("Укажите действие и график рассрочки.");
        if (User.GetUserId() is not { } actorId) return Unauthorized();
        if (await CheckTerminationWriteAccessAsync(contractId, ct) is { } denied) return denied;
        var expected = suspend ? ReadTerminationFingerprint(request.ReviewedVersion) : null;
        return await FinancialSourceLease.RunAsync<ContractTerminationScheduleStateDto>(_db, async lease =>
        {
            await lease.AcquireContractTerminationAsync(contractId, ct);
            var contract = await LoadEditableContractDetailAsync(contractId, ct);
            if (contract is null) return NotFound();
            if (await RequireSectionPermissionAsync(RolePermissionCatalog.Contracts, permission => permission.CanEdit, ct) is { } forbidden)
                return forbidden;
            var access = await _db.ResolveSectionAccessAsync(User, RolePermissionCatalog.Accounts, ct, requireApprovedUser: true);
            if (access?.Permission is not { CanView: true, CanEdit: true }) return Forbid();
            var reversals = await ReadTerminationReversalsAsync(contract, ct);
            var invoices = await BuildTerminationInvoiceReviewAsync(contract, access.Visibility, reversals, ct);
            if (invoices is null) return Forbid();
            var review = invoices.SingleOrDefault(invoice => invoice.PaymentId == paymentId);
            var representative = GetContractInvoicePayments(contract).SingleOrDefault(invoice => invoice.Id == paymentId);
            if (representative?.InvoiceId is not int invoiceId) return NotFound();

            var active = await InvoiceInstallmentSuspensions.Active(_db).SingleOrDefaultAsync(item => item.InvoiceId == invoiceId, ct);
            var draft = await ActiveTerminationDrafts(contractId).SingleOrDefaultAsync(ct);
            if (!suspend)
                return await ResumeInstallmentSuspensionAsync(contractId, invoiceId, actorId, request, active, draft, lease, ct);
            if (IsTerminationClosed(contract)) return Conflict(new { message = "Договор уже закрыт." });
            if (active is not null)
            {
                if (draft is not null && active.ProcessId == draft.Id && request.DraftId == draft.Id)
                    return Ok(new ContractTerminationScheduleStateDto(MapInstallmentSuspension(active, true)));
                return Conflict(new { message = "По этому счёту уже действует пауза графика." });
            }
            if (draft is null || !MatchesTerminationDraft(draft, request.DraftId, request.DraftVersion))
                return Conflict(new { message = TerminationDraftChanged });
            var source = BuildTerminationSnapshot(contract, GetTerminationDebts(contract, reversals), reversals);
            var plan = ReadTerminationInstallmentPlan(draft.InstallmentDecisionPlanJson);
            if (!string.Equals(expected, source.Fingerprint, StringComparison.Ordinal) || plan?.Source != source.Fingerprint
                || plan?.Decisions?.Any(item => item.PaymentId == paymentId && item.Action == ContractTerminationInstallmentDecision.Suspend) != true)
                return Conflict(new { message = "Заново проверьте график и сохраните решение о паузе в черновике." });
            if (review is null || !CanPlanTerminationInstallments(review)) return BadRequest("У графика нет неоплаченных взносов для паузы.");

            var suspension = new InvoiceInstallmentSuspension
            {
                Id = Guid.NewGuid(),
                InvoiceId = invoiceId,
                RepresentativePaymentId = paymentId,
                ContractId = contractId,
                ProcessId = draft.Id,
                SuspendedByUserId = actorId,
                SuspendedAtUtc = DateTime.UtcNow,
            };
            _db.InvoiceInstallmentSuspensions.Add(suspension);
            await PaymentOverdueMaxDelivery.AttachLegacyMessagesAsync(_db, invoiceId, ct);
            ApplyAuditReason($"Пауза графика рассрочки по договору №{contract.Number}");
            await _db.SaveChangesAsync(ct);
            await lease.CommitAsync(ct);
            return Ok(new ContractTerminationScheduleStateDto(MapInstallmentSuspension(suspension, true)));
        }, ct);
    }

    private async Task<ActionResult<ContractTerminationScheduleStateDto>> ResumeInstallmentSuspensionAsync(int contractId, int invoiceId,
        int actorId, ChangeTerminationInstallmentSuspensionRequest request, InvoiceInstallmentSuspension? active, ContractTerminationProcess? draft,
        FinancialSourceLease lease, CancellationToken ct)
    {
        if (active is null && await _db.InvoiceInstallmentSuspensions.AsNoTracking().AnyAsync(item => item.Id == request.SuspensionId
                && item.ContractId == contractId && item.InvoiceId == invoiceId && item.ResumedAtUtc.HasValue, ct))
            return Ok(new ContractTerminationScheduleStateDto(null));
        if (active is null || active.Id != request.SuspensionId || active.ContractId != contractId)
            return Conflict(new { message = "Состояние графика изменилось. Обновите черновик." });

        active.ResumedAtUtc = DateTime.UtcNow;
        active.ResumedByUserId = actorId;
        var plan = ReadTerminationInstallmentPlan(draft?.InstallmentDecisionPlanJson);
        Guid? draftVersion = null;
        if (draft?.Id == active.ProcessId && MatchesTerminationDraft(draft, request.DraftId, request.DraftVersion)
            && plan?.Decisions is { } decisions)
        {
            var kept = decisions.Where(item => item.PaymentId != active.RepresentativePaymentId
                || item.Action != ContractTerminationInstallmentDecision.Suspend).ToArray();
            if (kept.Length != decisions.Length)
            {
                draft.InstallmentDecisionPlanJson = kept.Length == 0 ? null : JsonSerializer.Serialize(plan with { Decisions = kept });
                draft.Version = Guid.NewGuid();
                draftVersion = draft.Version;
                draft.UpdatedAtUtc = active.ResumedAtUtc.Value;
                draft.UpdatedByUserId = actorId;
            }
        }
        ApplyAuditReason("График рассрочки возобновлён");
        await _db.SaveChangesAsync(ct);
        await lease.CommitAsync(ct);
        return Ok(new ContractTerminationScheduleStateDto(null, draftVersion));
    }
}
