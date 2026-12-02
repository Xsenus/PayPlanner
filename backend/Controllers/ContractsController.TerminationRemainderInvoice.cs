using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Invoices;
using PayPlanner.Api.Services.Payments;
using PayPlanner.Api.Services.Storage;
using PayPlanner.Api.Services.Tax;

namespace PayPlanner.Api.Controllers;

public partial class ContractsController
{
    private const string ReviewRemainderInvoice = "Проверьте счёт на остаток и акт, по которому он оформлен.";
    private sealed record TerminationRemainderBasis(int Id, string Number, decimal Amount, string? VatRate);

    [HttpPost("{id:int}/termination-debt/remainder-invoice")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<ActionResult<ContractTerminationRemainderInvoiceDto>> CreateTerminationRemainderInvoice(int id,
        [FromBody] CreateTerminationRemainderInvoiceRequest request, CancellationToken ct)
    {
        if (!ModelState.IsValid) return ValidationProblem(ModelState);
        if (User.GetUserId() is not int actor || actor <= 0) return Unauthorized();
        if (await CheckTerminationWriteAccessAsync(id, ct) is { } denied) return denied;
        if (await RequireSectionPermissionAsync(RolePermissionCatalog.Accounts, permission => permission.CanCreate, ct) is { } forbidden)
            return forbidden;
        var expected = ReadTerminationWorkToken(request.Version);
        if (expected is null) return Conflict(new { message = TerminationDebtChanged });
        var proof = await ReadAvailableTerminationClosingProofAsync(id, request.DraftId, request.ReconciliationVersionId,
            request.SignatureExceptionId, ct);
        if (proof is null) return Conflict(new { message = SignedTerminationActUnavailable });

        return await FinancialSourceLease.RunAsync<ContractTerminationRemainderInvoiceDto>(_db, async lease =>
        {
            await lease.AcquireContractTerminationAsync(id, ct);
            await lease.AcquireTerminationEvidenceAsync(proof.CaseId, proof.Id, ct);
            var contract = await LoadEditableContractDetailAsync(id, ct);
            if (contract is null) return NotFound();
            if (await RequireSectionPermissionAsync(RolePermissionCatalog.Contracts, permission => permission.CanEdit, ct) is { } noEdit)
                return noEdit;
            if (await RequireSectionPermissionAsync(RolePermissionCatalog.Accounts, permission => permission.CanCreate, ct) is { } noCreate)
                return noCreate;
            var draft = await ActiveTerminationDrafts(id).SingleOrDefaultAsync(ct);
            if (IsTerminationClosed(contract) || draft is null || !MatchesTerminationDraft(draft, request.DraftId, request.DraftVersion)
                || draft.TerminationDate is not DateTime date)
                return Conflict(new { message = TerminationDraftChanged });
            if (await RequireTerminationServiceActAsync(contract, draft, lease, ct) is { } serviceActError)
                return serviceActError;
            var saved = ReadTerminationPackageJson<SavedTerminationWork>(draft.WorkReviewJson);
            if (saved?.Result is not { Difference: > 0m, ConfirmedAtUtc: not null })
                return Conflict(new { message = TerminationDebtChanged });
            var resolved = await ResolveCurrentTerminationClosingActAsync(contract, draft, DateOnly.FromDateTime(date), ct);
            if (resolved.Result is { } invalid) return invalid;
            var current = resolved.Value!;
            if (current.VersionId != request.ReconciliationVersionId || current.SignatureExceptionId != request.SignatureExceptionId)
                return Conflict(new { message = SignedTerminationActChanged });
            if (await ReadTerminationSignatureCaseAccessAsync(write: false, ct) is not { } access
                || await ReadRecordedTerminationClosingEvidenceAsync(id, current.VersionId, current.Target, access,
                    current.SignatureExceptionId, ct) != proof)
                return Conflict(new { message = SignedTerminationActUnavailable });
            if (await ReadTerminationRemainderInvoiceAsync(draft.Id, ct) is { } existing)
            {
                if (existing.DueDate != request.DueDate) return Conflict(new { message = "Счёт на остаток уже создан. Обновите выверку." });
                await lease.CommitAsync(ct);
                return Ok(existing);
            }

            var reversals = await ReadTerminationReversalsAsync(contract, ct);
            var plan = await BuildTerminationDebtPlanAsync(contract, saved, current.Financial, reversals, ct);
            var basis = await ReadTerminationRemainderBasisAsync(plan, current, ct);
            var issueDate = await ResolveTerminationInvoiceDateAsync(ct);
            if (basis is null || TerminationRemainderToken(draft, saved, plan, current, proof, basis, issueDate) != expected)
                return Conflict(new { message = TerminationDebtChanged });
            if (request.DueDate < issueDate)
                return BadRequest(new { message = "Срок оплаты должен быть не раньше даты счёта." });

            var financial = current.Financial;
            var invoiceDate = issueDate.ToDateTime(TimeOnly.MinValue);
            var dueAt = request.DueDate.ToDateTime(TimeOnly.MinValue);
            var number = await new GeneratedFinancialClaims(_db).NextNumberAsync(GeneratedFinancialDocumentKind.Invoice, proof.CaseId,
                id, invoiceDate, FormattableString.Invariant($"Раст-{id}"), ct);
            var now = TerminationObjectionTimestamp();
            var amount = plan.View.Shortfall;
            var title = $"Оплата остатка по акту №{basis.Number}";
            var line = new InvoiceLineItemRequest { Name = title, Quantity = 1m, Unit = "усл.", Price = amount, VatRate = basis.VatRate };
            var required = await _formRequirements.GetMissingFieldsAsync("contract-invoices", new UpsertInvoiceRequest
            {
                Number = number,
                Date = invoiceDate,
                DueDate = dueAt,
                Amount = amount,
                WorkflowStatus = InvoiceWorkflowStatus.Draft,
                ClientId = financial.ClientId,
                LegalEntityId = financial.LegalEntityId,
                SellerCompanyId = financial.CompanyId,
                SellerBranchId = financial.BranchId,
                ContractId = id,
                Description = title,
                ActReference = basis.Number,
                ResponsibleIds = [actor],
                LineItems = [line],
            }, ct);
            if (required.Count > 0)
                return BadRequest(new { message = "Для создания счёта заполните обязательные реквизиты.", missingFields = required });

            var payment = new Payment
            {
                Invoice = new() { Number = number, Date = invoiceDate, CreatedAt = now },
                Account = number,
                AccountDate = invoiceDate,
                Date = dueAt,
                PlannedDate = dueAt,
                Amount = amount,
                Type = PaymentType.Income,
                Status = PaymentStatus.Pending,
                DocumentKind = DocumentKind.Invoice,
                InvoiceWorkflowStatus = InvoiceWorkflowStatus.Draft,
                ClientId = financial.ClientId,
                LegalEntityId = financial.LegalEntityId,
                SellerCompanyId = financial.CompanyId,
                SellerBranchId = financial.BranchId,
                ContractId = id,
                Description = title,
                Notes = basis.Number,
                CreatedAt = now,
                Responsibles = { new() { UserId = actor } },
            };
            await _documentSeller.InitializeForCreationAsync(payment, await LoadMainCompanyAsync(ct), ct);
            _db.TerminationRemainderInvoices.Add(new()
            {
                Invoice = payment.Invoice,
                Payment = payment,
                ProcessId = draft.Id,
                BasisActId = basis.Id,
                ReconciliationVersionId = current.VersionId,
                AmountMinor = decimal.ToInt64(amount * 100m),
                BasisAmountMinor = decimal.ToInt64(basis.Amount * 100m),
                CreatedByUserId = actor,
                CreatedAtUtc = now,
            });
            _db.Set<InvoiceLineItem>().Add(new()
            {
                Payment = payment,
                Name = title,
                Unit = "усл.",
                Quantity = 1m,
                Price = amount,
                VatRate = basis.VatRate,
                CreatedAt = now,
            });
            await _db.SaveChangesAsync(ct);
            _db.ObjectAuditEvents.Add(new ObjectAuditEvent
            {
                ObjectType = "contract",
                ObjectId = id,
                Action = "TERMINATION_REMAINDER_ISSUED",
                Description = "Создан счёт на остаток задолженности по уже оформленному акту.",
                ActorUserId = actor,
                ActorUserName = User.GetDisplayName(),
                CreatedAt = now,
                MetadataJson = JsonSerializer.Serialize(new
                {
                    draft.Id,
                    current.VersionId,
                    ProofId = proof.Id,
                    payment.InvoiceId,
                    PaymentId = payment.Id,
                    BasisActId = basis.Id,
                    amount,
                    request.DueDate
                }),
            });
            await _db.SaveChangesAsync(ct);
            await lease.CommitAsync(ct);
            return Ok(new ContractTerminationRemainderInvoiceDto(payment.Id, number, basis.Id, amount, request.DueDate));
        }, ct);
    }

    private IQueryable<TerminationRemainderInvoice> ContractRemainderInvoices(int contractId)
        => _db.TerminationRemainderInvoices.AsNoTracking().Where(remainder => _db.ContractTerminationProcesses
            .Any(process => process.Id == remainder.ProcessId && process.ContractId == contractId));

    private async Task<ContractTerminationRemainderInvoiceDto?> ReadTerminationRemainderInvoiceAsync(Guid processId, CancellationToken ct)
    {
        var invoice = await _db.TerminationRemainderInvoices.AsNoTracking().Where(item => item.ProcessId == processId)
            .Select(item => new { item.PaymentId, item.Invoice.Number, item.BasisActId, item.AmountMinor, Date = item.Payment.PlannedDate })
            .SingleOrDefaultAsync(ct);
        return invoice is null ? null : new(invoice.PaymentId, invoice.Number, invoice.BasisActId,
            invoice.AmountMinor / 100m, DateOnly.FromDateTime(invoice.Date));
    }

    private async Task<TerminationRemainderBasis?> ReadTerminationRemainderBasisAsync(TerminationDebtPlan plan,
        CurrentTerminationAct current, CancellationToken ct)
    {
        if (!plan.RemainderEligible || current.Financial.Facts is not { } facts || facts.HasOtherAccruals
            || facts.InvoiceAccruals.Values.Any(amount => amount != 0m) || facts.Acts is not [var act]
            || !IsRemainderBasisAct(act) || act.Amount != plan.View.WorkTotal
            || !IsPositiveMinorAmount(act.Amount) || !IsPositiveMinorAmount(plan.View.Shortfall)
            || act.Amount < plan.View.Shortfall
            || !current.Financial.Preview.Rows.Any(row => row.Kind == "act" && row.SourceId == act.Id && row.Debit == act.Amount)
            || await _db.TerminationRemainderInvoices.IgnoreQueryFilters().AsNoTracking().AnyAsync(item => item.BasisActId == act.Id, ct))
            return null;
        var rates = await _db.Set<ActLineItem>().AsNoTracking().Where(line => line.ActId == act.Id)
            .Select(line => line.VatRate).Distinct().ToArrayAsync(ct);
        return rates.Length > 1 || rates.Any(rate => !VatRates.IsValid(rate))
            ? null : new(act.Id, act.Number, act.Amount, rates.SingleOrDefault());
    }

    private static bool IsPositiveMinorAmount(decimal amount)
        => amount > 0m && amount <= long.MaxValue / 100m && amount == decimal.Round(amount, 2);

    private static bool IsRemainderBasisAct(Act act)
        => act.InvoiceId is null && string.IsNullOrWhiteSpace(act.InvoiceNumber) && act.OriginalActId is null
            && act.CancelledAt is null && act.Status == ActStatus.Signed
            && ActWorkflowStatus.Normalize(act.WorkflowStatus) != ActWorkflowStatus.Cancelled;

    private async Task<DateOnly> ResolveTerminationInvoiceDateAsync(CancellationToken ct)
    {
        var timeZone = await CalendarTimeZoneHelper.ResolveUserTimeZoneAsync(_db, User.GetUserId(), ct);
        return DateOnly.FromDateTime(CalendarTimeZoneHelper.ToUserLocal(DateTime.UtcNow, timeZone));
    }

    private static string TerminationRemainderToken(ContractTerminationProcess draft, SavedTerminationWork saved, TerminationDebtPlan plan,
        CurrentTerminationAct current, TerminationEvidence proof, TerminationRemainderBasis basis, DateOnly issueDate)
        => HashTerminationWork(new
        {
            Action = "termination-remainder-invoice",
            draft.Id,
            draft.Version,
            Work = TerminationWorkCalculationKey(saved),
            plan.View.Outstanding,
            plan.View.Shortfall,
            current.VersionId,
            current.SignatureExceptionId,
            DocumentId = proof.Id,
            DocumentVersion = proof.Version,
            basis,
            issueDate
        });
}
