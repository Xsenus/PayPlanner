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

namespace PayPlanner.Api.Controllers;

public partial class ContractsController
{
    internal const string LockedTerminationSchedule = "График заменён при расторжении. Изменение условий требует отдельной выверки.";
    private sealed record TerminationScheduleBasis(Payment Invoice, Payment[] Paid, Payment[] Unpaid);

    [HttpPost("{id:int}/termination-debt/replace-schedule")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<ActionResult<ContractTerminationScheduleReceiptDto>> ReplaceTerminationSchedule(int id,
        [FromBody] ReplaceTerminationScheduleRequest request, CancellationToken ct)
    {
        if (!ModelState.IsValid) return ValidationProblem(ModelState);
        if (User.GetUserId() is not int actor || actor <= 0) return Unauthorized();
        if (await CheckTerminationWriteAccessAsync(id, ct) is { } denied) return denied;
        if (await RequireSectionPermissionAsync(RolePermissionCatalog.Accounts, permission => permission.CanEdit, ct) is { } forbidden)
            return forbidden;
        var expected = ReadTerminationWorkToken(request.Version);
        if (expected is null) return Conflict(new { message = TerminationDebtChanged });
        var proof = await ReadAvailableTerminationClosingProofAsync(id, request.DraftId, request.ReconciliationVersionId,
            request.SignatureExceptionId, ct);
        if (proof is null) return Conflict(new { message = SignedTerminationActUnavailable });

        return await FinancialSourceLease.RunAsync<ContractTerminationScheduleReceiptDto>(_db, async lease =>
        {
            await lease.AcquireContractTerminationAsync(id, ct);
            await lease.AcquireTerminationEvidenceAsync(proof.CaseId, proof.Id, ct);
            var contract = await LoadEditableContractDetailAsync(id, ct);
            if (contract is null) return NotFound();
            if (await RequireSectionPermissionAsync(RolePermissionCatalog.Contracts, permission => permission.CanEdit, ct) is { } noEdit)
                return noEdit;
            if (await RequireSectionPermissionAsync(RolePermissionCatalog.Accounts, permission => permission.CanEdit, ct) is { } noAccounts)
                return noAccounts;
            var draft = await ActiveTerminationDrafts(id).SingleOrDefaultAsync(ct);
            if (IsTerminationClosed(contract) || draft is null || draft.Id != request.DraftId
                || draft.TerminationDate is not DateTime date)
                return Conflict(new { message = TerminationDraftChanged });
            var saved = ReadTerminationPackageJson<SavedTerminationWork>(draft.WorkReviewJson);
            if (saved?.Result is not { Difference: > 0m, ConfirmedAtUtc: not null })
                return Conflict(new { message = TerminationDebtChanged });
            if (await RequireTerminationServiceActAsync(contract, draft, lease, ct) is { } serviceActError)
                return serviceActError;
            var resolved = await ResolveCurrentTerminationClosingActAsync(contract, draft, DateOnly.FromDateTime(date), ct);
            if (resolved.Result is { } invalid) return invalid;
            var current = resolved.Value!;
            if (current.VersionId != request.ReconciliationVersionId || current.SignatureExceptionId != request.SignatureExceptionId)
                return Conflict(new { message = SignedTerminationActChanged });
            if (await ReadTerminationSignatureCaseAccessAsync(write: false, ct) is not { } access
                || await ReadRecordedTerminationClosingEvidenceAsync(id, current.VersionId, current.Target, access, current.SignatureExceptionId, ct) != proof)
                return Conflict(new { message = SignedTerminationActUnavailable });
            if (await ReadTerminationScheduleReceiptAsync(draft.Id, ct) is { } existing)
            {
                if (existing.DueDate != request.DueDate) return Conflict(new { message = LockedTerminationSchedule });
                await lease.CommitAsync(ct);
                return Ok(existing with { DraftVersion = draft.Version });
            }
            if (draft.Version != request.DraftVersion) return Conflict(new { message = TerminationDraftChanged });

            var reversals = await ReadTerminationReversalsAsync(contract, ct);
            var plan = await BuildTerminationDebtPlanAsync(contract, saved, current.Financial, reversals, ct);
            var basis = await ReadTerminationScheduleBasisAsync(contract, plan, current, ct);
            var timeZone = await CalendarTimeZoneHelper.ResolveUserTimeZoneAsync(_db, actor, ct);
            var now = TerminationObjectionTimestamp();
            var today = DateOnly.FromDateTime(CalendarTimeZoneHelper.ToUserLocal(now, timeZone));
            if (basis is null || expected != TerminationScheduleToken(draft, saved, plan, current, proof, basis, today))
                return Conflict(new { message = TerminationDebtChanged });
            if (request.DueDate < today)
                return BadRequest(new { message = "Укажите срок оплаты не раньше сегодняшнего дня." });

            var invoice = basis.Invoice;
            var newPayment = await CreateTerminationSchedulePaymentAsync(id, basis, request.DueDate, plan.View.Debt, actor, now, timeZone, ct);
            var replacement = new TerminationScheduleReplacement
            {
                ProcessId = draft.Id,
                InvoiceId = invoice.InvoiceId!.Value,
                RepresentativePaymentId = invoice.Id,
                ReplacementPayment = newPayment,
                ReconciliationVersionId = current.VersionId,
                AmountMinor = decimal.ToInt64(newPayment.Amount * 100m),
                DueDate = request.DueDate,
                CreatedByUserId = actor,
                CreatedAtUtc = now,
            };
            var replacementReason = $"Расторжение договора №{contract.Number}. Замена графика одним платежом по подтверждённому долгу.";
            foreach (var old in basis.Unpaid)
            {
                old.Status = PaymentStatus.Cancelled;
                old.InvoiceCancelledAt = now;
                old.InvoiceCancelledByUserId = actor;
                old.InvoiceCancelledReason = replacementReason;
                PaymentDomainService.AppendSystemNote(old, replacementReason, now, User.GetDisplayName(), timeZone);
                replacement.RetiredInstallments.Add(new() { PaymentId = old.Id, AmountMinor = decimal.ToInt64(old.Amount * 100m) });
            }
            _db.TerminationScheduleReplacements.Add(replacement);
            ApplyAuditReason(replacementReason);
            await _db.SaveChangesAsync(ct);
            await InvoicePaymentStateService.RefreshInvoiceAggregateAsync(_db, replacement.InvoiceId, now, ct);
            await _db.SaveChangesAsync(ct);

            // Read the same financial source after the mutation. Any difference in the signed
            // calculation or an amount other than the confirmed debt rolls the entire operation back.
            var read = await CalculateTerminationReconciliationAsync(contract, DateOnly.FromDateTime(date), ct);
            if (read.Result is { } reconciliationError) return reconciliationError;
            if (HashReconciliationPreview(read.Value!) != current.Fingerprint) return Conflict(new { message = SignedTerminationActChanged });
            var applied = await BuildTerminationDebtPlanAsync(contract, saved, read.Value!, reversals, ct);
            if (applied.Fingerprint is null || applied.View.Invoices.SingleOrDefault()?.OutstandingAmount != newPayment.Amount)
                return Conflict(new { message = TerminationDebtChanged });

            var decision = new TerminationDebtDisposition(applied.Fingerprint, current.VersionId, current.SignatureExceptionId,
                proof.Id, proof.Version, now, actor);
            draft.WorkReviewJson = JsonSerializer.Serialize(saved with { DebtDisposition = decision });
            if (ReadTerminationInstallmentPlan(draft.InstallmentDecisionPlanJson) is { Decisions: { } decisions } choices)
            {
                var remaining = decisions.Where(item => item.PaymentId != invoice.Id).ToArray();
                draft.InstallmentDecisionPlanJson = remaining.Length == 0 ? null : JsonSerializer.Serialize(choices with { Decisions = remaining });
            }
            draft.Version = Guid.NewGuid();
            draft.UpdatedAtUtc = now;
            draft.UpdatedByUserId = actor;
            var retiredIds = basis.Unpaid.Select(item => item.Id).ToArray();
            _db.ObjectAuditEvents.Add(new ObjectAuditEvent
            {
                ObjectType = "contract",
                ObjectId = id,
                Action = "TERM_PAYMENT_SCHEDULE_REPLACED",
                Description = "Прежние неоплаченные взносы заменены одним платежом на подтверждённый остаток.",
                ActorUserId = actor,
                ActorUserName = User.GetDisplayName(),
                CreatedAt = now,
                MetadataJson = JsonSerializer.Serialize(new
                {
                    draft.Id,
                    replacement.InvoiceId,
                    OriginalOutstanding = plan.View.Outstanding,
                    PaymentId = newPayment.Id,
                    newPayment.Amount,
                    request.DueDate,
                    RetiredPaymentIds = retiredIds,
                    decision,
                }),
            });
            await _db.SaveChangesAsync(ct);
            await lease.CommitAsync(ct);
            return Ok(new ContractTerminationScheduleReceiptDto(newPayment.Id, invoice.Id, replacement.AmountMinor / 100m,
                request.DueDate, retiredIds, draft.Version));
        }, ct);
    }

    private async Task<TerminationScheduleBasis?> ReadTerminationScheduleBasisAsync(Contract contract,
        TerminationDebtPlan plan, CurrentTerminationAct current, CancellationToken ct)
    {
        if (!plan.ScheduleEligible || plan.View.Invoices is not [var outstanding] || !IsPositiveMinorAmount(plan.View.Debt))
            return null;
        var invoice = GetContractInvoicePayments(contract).SingleOrDefault(item => item.Id == outstanding.PaymentId);
        var financial = current.Financial;
        if (invoice?.InvoiceId is not int invoiceId || invoice.Invoice is null || invoice.Type != PaymentType.Income
            || financial.Facts is not { } facts || facts.HasOtherAccruals || invoice.Amount != plan.View.WorkTotal
            || facts.InvoiceAccruals.GetValueOrDefault(invoice.Id) != invoice.Amount
            || facts.InvoiceAccruals.Any(item => item.Key != invoice.Id && item.Value != 0m)
            || invoice.ClientId != financial.ClientId || invoice.LegalEntityId != financial.LegalEntityId
            || invoice.SellerCompanyId != financial.CompanyId || invoice.SellerBranchId != financial.BranchId
            || outstanding.PaidAmount != plan.View.PaidTotal || invoice.Amount - outstanding.PaidAmount != plan.View.Debt)
            return null;
        var children = invoice.Invoice.Payments.Where(item => item.Id != invoice.Id).OrderBy(item => item.Id).ToArray();
        if (children.Length == 0 || children.Any(item => item.Status == PaymentStatus.Cancelled
                || item.Type != PaymentType.Income || item.DocumentKind != DocumentKind.Payment
                || !InvoiceManagedPaymentRules.IsGeneratedInstallmentPayment(item) || !IsPositiveMinorAmount(item.Amount)))
            return null;
        var unpaid = children.Where(IsUnpaidReplaceableInstallment).ToArray();
        var paid = children.Where(item => item.Status == PaymentStatus.Completed && item.PaidAmount == item.Amount
            && (item.LastPaymentDate ?? item.PaidDate).HasValue).ToArray();
        if (unpaid.Length == 0 || unpaid.Length + paid.Length != children.Length
            || unpaid.Sum(item => item.Amount) != outstanding.OutstandingAmount || paid.Sum(item => item.PaidAmount) != outstanding.PaidAmount)
            return null;
        var ids = unpaid.Select(item => item.Id).ToArray();
        if (await _db.TerminationScheduleReplacements.IgnoreQueryFilters().AsNoTracking().AnyAsync(item => item.InvoiceId == invoiceId, ct)
            || await _db.ClientBalanceTransactions.AsNoTracking().AnyAsync(item => item.PaymentId.HasValue && ids.Contains(item.PaymentId.Value), ct)
            || await _db.CashOrders.AsNoTracking().AnyAsync(item => item.PaymentId.HasValue && ids.Contains(item.PaymentId.Value), ct)
            || await _db.Set<PaymentRemainderTransfer>().AsNoTracking()
                .AnyAsync(item => ids.Contains(item.SourcePaymentId) || ids.Contains(item.RemainderPaymentId), ct))
            return null;
        return new(invoice, paid, unpaid);
    }

    private static bool IsUnpaidReplaceableInstallment(Payment item)
        => item.Status is PaymentStatus.Pending or PaymentStatus.Overdue && item.PaidAmount == 0m && !item.IsPaid
            && item.PaidDate is null && item.LastPaymentDate is null && item.InvoiceCancelledAt is null;

    private async Task<Payment> CreateTerminationSchedulePaymentAsync(int contractId, TerminationScheduleBasis basis, DateOnly day, decimal amount,
        int actor, DateTime now, TimeZoneInfo zone, CancellationToken ct)
    {
        var invoice = basis.Invoice;
        var bindingIds = basis.Unpaid.Select(item => item.Id).Append(invoice.Id).ToArray();
        var assignments = await _db.Set<PaymentResponsible>().AsNoTracking().Where(item => bindingIds.Contains(item.PaymentId))
            .Select(item => item.UserId).Distinct().OrderBy(id => id).ToArrayAsync(ct);
        var date = day.ToDateTime(TimeOnly.MinValue);
        var items = basis.Paid.OrderBy(InvoicePaymentStateService.EffectivePlannedDate).ThenBy(item => item.Id)
            .Select((item, index) => new InvoiceInstallmentPlanItemRequest
            {
                Sequence = index + 1,
                Date = InvoicePaymentStateService.EffectivePlannedDate(item),
                Principal = item.Amount,
                Payment = item.Amount,
            }).ToList();
        var final = new InvoiceInstallmentPlanItemRequest { Sequence = items.Count + 1, Date = date, Principal = amount, Payment = amount };
        items.Add(final);
        var plan = new InvoiceInstallmentPlanRequest
        {
            Total = invoice.Amount,
            StartDate = items[0].Date,
            Months = items.Count,
            ToPay = invoice.Amount,
            LoanAmount = invoice.Amount,
            Items = items,
        };
        var payment = new Payment { CreatedAt = now, SellerCompanyId = invoice.SellerCompanyId, SellerBranchId = invoice.SellerBranchId };
        InvoicesController.ApplyInstallmentPayment(payment, invoice, new UpsertInvoiceRequest
        {
            ClientId = invoice.ClientId,
            LegalEntityId = invoice.LegalEntityId,
            ContractId = contractId,
            PaymentSourceId = invoice.PaymentSourceId,
            ServiceId = invoice.ServiceId,
            IncomeTypeId = invoice.IncomeTypeId,
            DealTypeId = invoice.DealTypeId,
        }, plan, final, assignments.Length > 0 ? assignments : [actor], zone);
        payment.Description = $"Остаток по счёту №{invoice.Invoice!.Number} при расторжении";
        return payment;
    }

    private async Task<ActionResult<HashSet<int>>> ReadTerminationRetiredInstallmentsAsync(int contractId, int[] invoiceIds,
        IReadOnlyList<Payment> invoices, IReadOnlyList<Payment> payments, CancellationToken ct)
    {
        var processes = _db.ContractTerminationProcesses.AsNoTracking().Where(item => item.ContractId == contractId).Select(item => item.Id);
        var replacements = await _db.TerminationScheduleReplacements.AsNoTracking().Include(item => item.RetiredInstallments)
            .Where(item => invoiceIds.Contains(item.InvoiceId) || processes.Contains(item.ProcessId)).ToArrayAsync(ct);
        var retiredIds = new HashSet<int>();
        if (replacements.Length == 0) return retiredIds;
        var scoped = await processes.ToArrayAsync(ct);
        var byId = payments.ToDictionary(item => item.Id);
        foreach (var replacement in replacements)
        {
            if (!scoped.Contains(replacement.ProcessId) || replacement.RetiredInstallments.Count == 0
                || !invoices.Any(item => item.Id == replacement.RepresentativePaymentId && item.InvoiceId == replacement.InvoiceId)
                || !byId.TryGetValue(replacement.ReplacementPaymentId, out var payment) || payment.InvoiceId != replacement.InvoiceId
                || payment.Amount != replacement.AmountMinor / 100m || payment.Status == PaymentStatus.Cancelled
                || !InvoiceManagedPaymentRules.IsGeneratedInstallmentPayment(payment)
                || DateOnly.FromDateTime(InvoicePaymentStateService.EffectivePlannedDate(payment)) != replacement.DueDate)
                return Conflict(new { message = LockedTerminationSchedule });
            foreach (var old in replacement.RetiredInstallments)
            {
                if (!byId.TryGetValue(old.PaymentId, out var original) || original.InvoiceId != replacement.InvoiceId
                    || original.Status != PaymentStatus.Cancelled || original.PaidAmount != 0m || original.IsPaid
                    || original.PaidDate.HasValue || original.LastPaymentDate.HasValue || original.InvoiceCancelledAt != replacement.CreatedAtUtc
                    || !InvoiceManagedPaymentRules.IsGeneratedInstallmentPayment(original) || original.Amount != old.AmountMinor / 100m
                    || !retiredIds.Add(old.PaymentId))
                    return Conflict(new { message = LockedTerminationSchedule });
            }
        }
        return retiredIds;
    }

    private IQueryable<TerminationScheduleReplacement> ContractScheduleReplacements(int contractId)
        => _db.TerminationScheduleReplacements.AsNoTracking().Where(replacement => _db.ContractTerminationProcesses
            .Any(process => process.Id == replacement.ProcessId && process.ContractId == contractId));

    private async Task<ContractTerminationScheduleReceiptDto?> ReadTerminationScheduleReceiptAsync(Guid processId, CancellationToken ct)
    {
        var replacement = await _db.TerminationScheduleReplacements.AsNoTracking().Include(item => item.RetiredInstallments)
            .SingleOrDefaultAsync(item => item.ProcessId == processId, ct);
        return replacement is null ? null : new(replacement.ReplacementPaymentId, replacement.RepresentativePaymentId,
            replacement.AmountMinor / 100m, replacement.DueDate, replacement.RetiredInstallments.Select(item => item.PaymentId).Order().ToArray());
    }

    private static string TerminationScheduleToken(ContractTerminationProcess draft, SavedTerminationWork saved, TerminationDebtPlan plan,
        CurrentTerminationAct current, TerminationEvidence proof, TerminationScheduleBasis basis, DateOnly today)
        => HashTerminationWork(new
        {
            Action = "replace-termination-schedule",
            draft.Id,
            draft.Version,
            saved.SourceFingerprint,
            Work = TerminationWorkCalculationKey(saved),
            current.VersionId,
            current.SignatureExceptionId,
            DocumentId = proof.Id,
            DocumentVersion = proof.Version,
            basis.Invoice.InvoiceId,
            plan.View.Debt,
            today,
            Paid = basis.Paid.Select(item => new { item.Id, item.Amount, item.PaidAmount, item.PaidDate, item.LastPaymentDate }),
            Unpaid = basis.Unpaid.Select(item => new { item.Id, item.Amount, item.PlannedDate, item.Date, item.Status }),
        });
}
