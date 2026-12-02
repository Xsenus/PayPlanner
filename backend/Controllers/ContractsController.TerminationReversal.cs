using System.Security.Cryptography;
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
    private const string ReversalPreviewChanged = "Счёт, оплаты или черновик изменились. Откройте расчёт сторно заново.";
    private const string PostedReversalBasisChanged =
        "По этому расторжению уже проведено сторно. Дата и документ-основание должны совпадать с проведённой записью.";

    [HttpPost("{id:int}/termination-invoices/{paymentId:int}/reversal")]
    public async Task<ActionResult<InvoiceAccrualReversalDto>> PostTerminationReversal(
        int id, int paymentId, [FromBody] PostTerminationReversalRequest request, CancellationToken ct)
    {
        if (!ModelState.IsValid) return ValidationProblem(ModelState);
        if (await CheckTerminationWriteAccessAsync(id, ct) is { } denied) return denied;
        if (!(await ReadTerminationReversalAccessAsync(ct)).CanPost || User.GetUserId() is not int actorId || actorId <= 0)
            return Forbid();
        if (!request.NoExternalClosingDocuments)
            return BadRequest("Подтвердите, что по счёту нет закрывающих документов вне CRM.");
        var expected = ReadReversalFingerprint(request.PostingVersion);
        if (expected is null) return Conflict(new { message = ReversalPreviewChanged });

        var basisDocumentId = await ActiveTerminationDrafts(id).Select(item => item.ConfirmationDocumentId).SingleOrDefaultAsync(ct);
        var evidence = await ReadAvailableTerminationEvidenceAsync(id, basisDocumentId, ct);
        if (evidence is null) return Conflict(new { message = InvalidTerminationConfirmation });

        return await FinancialSourceLease.RunAsync<InvoiceAccrualReversalDto>(_db, async lease =>
        {
            await lease.AcquireContractTerminationAsync(id, ct);
            var contract = await LoadEditableContractDetailAsync(id, ct);
            if (contract is null) return NotFound();
            if (await RequireSectionPermissionAsync(RolePermissionCatalog.Contracts, permission => permission.CanEdit, ct) is { } forbidden)
                return forbidden;
            if (IsTerminationClosed(contract)) return Conflict(new { message = "Договор уже закрыт." });
            if (!(await ReadTerminationReversalAccessAsync(ct)).CanPost) return Forbid();

            var accounts = await _db.ResolveDataVisibilityAsync(User, RolePermissionCatalog.Accounts, ct);
            var reversals = await ReadTerminationReversalsAsync(contract, ct);
            var reviews = await BuildTerminationInvoiceReviewAsync(contract, accounts, reversals, ct);
            if (reviews is null) return Forbid();
            var review = reviews.SingleOrDefault(item => item.PaymentId == paymentId);
            var invoice = GetContractInvoicePayments(contract).SingleOrDefault(item => item.Id == paymentId);
            if (review is null || invoice is null) return NotFound();
            if (review.AccrualReversal is not null) return Conflict(new { message = "Сторно по этому счёту уже проведено." });

            var draft = await ActiveTerminationDrafts(id).SingleOrDefaultAsync(ct);
            var source = BuildTerminationSnapshot(contract, GetTerminationDebts(contract, reversals), reversals);
            if (draft is null || !string.Equals(expected, ReversalFingerprint(draft, invoice, source.Fingerprint), StringComparison.Ordinal))
                return Conflict(new { message = ReversalPreviewChanged });
            if (draft.ConfirmationDocumentId != evidence.Id || draft.ConfirmationDocumentVersion != evidence.Version
                || draft.ConfirmationCaseId != evidence.CaseId || !await PinTerminationEvidenceAsync(lease, id, evidence, ct))
                return Conflict(new { message = InvalidTerminationConfirmation });

            var (calculation, issue) = CalculateTerminationReversal(invoice, review);
            if (calculation is null) return Conflict(new { message = issue });
            var (acts, actsNeedReview) = await ReadSettlementActsAsync(contract, invoice, review, ct);
            if (await CheckReversalPostingAsync(draft, invoice, review, calculation, acts, actsNeedReview, ct) is { } postingIssue)
                return Conflict(new { message = postingIssue });

            var now = DateTime.UtcNow;
            var posting = new InvoiceAccrualReversal
            {
                Id = Guid.NewGuid(),
                InvoiceId = invoice.InvoiceId!.Value,
                InvoicePaymentId = invoice.Id,
                TerminationProcessId = draft.Id,
                BasisDocumentId = evidence.Id,
                BasisDocumentVersion = evidence.Version,
                EffectiveDate = draft.TerminationDate!.Value,
                Reason = "Расторжение договора",
                ActorUserId = actorId,
                PostedAtUtc = now,
                Lines = ReadPostingLines(invoice, calculation).Select(line => new InvoiceAccrualReversalLine
                {
                    SourcePaymentId = line.PaymentId,
                    OriginalAccrualMinor = (long)(line.ScheduledAmount * 100m),
                    RecordedPaymentsMinor = (long)(line.RecordedPayments * 100m),
                    AdjustmentMinor = (long)(line.Adjustment * 100m),
                }).ToList(),
            };
            _db.InvoiceAccrualReversals.Add(posting);
            _db.ObjectAuditEvents.Add(new ObjectAuditEvent
            {
                ObjectType = "payment",
                ObjectId = invoice.Id,
                Action = "STORNO_POST",
                Description = "Проведено сторно неоплаченных начислений при расторжении договора.",
                ActorUserId = posting.ActorUserId,
                ActorUserName = User.GetDisplayName(),
                CreatedAt = now,
                MetadataJson = JsonSerializer.Serialize(new
                {
                    ReversalId = posting.Id,
                    ContractId = id,
                    posting.TerminationProcessId,
                    posting.BasisDocumentId,
                    posting.BasisDocumentVersion,
                    posting.EffectiveDate,
                    calculation.Adjustment,
                    calculation.RecordedPayments,
                    request.NoExternalClosingDocuments,
                }),
            });
            await _db.SaveChangesAsync(ct);
            await lease.CommitAsync(ct);
            return Ok(new InvoiceAccrualReversalDto(posting.Id, posting.EffectiveDate, calculation.Adjustment,
                calculation.CurrentAccrual, calculation.AdjustedAccrual));
        }, ct);
    }

    private async Task<(bool CanPost, bool CanApprove)> ReadTerminationReversalAccessAsync(CancellationToken ct)
    {
        var reversals = await _db.ResolveSectionAccessAsync(User, RolePermissionCatalog.AccrualReversals, ct, requireApprovedUser: true);
        if (reversals?.Permission is not { CanView: true } permission || (!permission.CanCreate && !permission.CanEdit))
            return (false, false);
        var accounts = await _db.ResolveSectionAccessAsync(User, RolePermissionCatalog.Accounts, ct, requireApprovedUser: true);
        var canUseAccounting = accounts?.Permission is { CanView: true, CanEdit: true };
        return (canUseAccounting && permission.CanCreate, canUseAccounting && permission.CanEdit);
    }

    private async Task<string?> CheckReversalPostingAsync(ContractTerminationProcess? draft, Payment invoice,
        ContractTerminationInvoiceDto review, ContractTerminationReversalPreviewDto calculation,
        IReadOnlyList<ContractTerminationClosingActDto>? acts, bool actsNeedReview, CancellationToken ct)
    {
        if (HasActiveWorkDispute(draft)) return ActiveWorkDispute;
        if (draft?.TerminationDate is not DateTime effectiveDate || draft.ConfirmationDocumentId is null)
            return "Сохраните в черновике дату расторжения и письменное подтверждение клиента.";
        var today = CalendarTimeZoneHelper.ToUserLocal(DateTime.UtcNow, CalendarTimeZoneHelper.ResolveTimeZone(null)).Date;
        if (effectiveDate.Date < review.Date || effectiveDate.Date > today)
            return "Дата сторно должна быть не раньше даты счёта и не позже сегодняшнего дня.";
        if (actsNeedReview || acts is null || acts.Count > 0)
            return "По этому счёту требуется отдельная сверка закрывающих документов перед сторно.";
        if (invoice.InvoiceId is not int invoiceId || invoice.Type != PaymentType.Income
            || invoice.IsPaid || invoice.Status is PaymentStatus.Completed or PaymentStatus.Cancelled)
            return "Состояние исходного счёта требует отдельной сверки.";
        if (await _db.TerminationScheduleReplacements.IgnoreQueryFilters().AsNoTracking().AnyAsync(item => item.InvoiceId == invoiceId, ct))
            return LockedTerminationSchedule;
        if (await _db.TerminationRemainderInvoices.IgnoreQueryFilters().AsNoTracking().AnyAsync(item => item.InvoiceId == invoiceId, ct))
            return InvoicesController.LockedTerminationRemainder;
        if (await InvoiceInstallmentSuspensions.Active(_db).AnyAsync(item => item.InvoiceId == invoiceId, ct))
            return InvoiceInstallmentSuspensions.ResumeBeforeClosing;

        var payments = invoice.Invoice!.Payments;
        var paymentIds = payments.Select(item => item.Id).Append(invoice.Id).Distinct().ToArray();
        if (payments.Any(item => item.ContractId.HasValue && item.ContractId != draft.ContractId)
            || await _db.ContractInvoices.AnyAsync(link => paymentIds.Contains(link.InvoiceId) && link.ContractId != draft.ContractId, ct)
            || await _db.ContractPayments.AnyAsync(link => paymentIds.Contains(link.PaymentId) && link.ContractId != draft.ContractId, ct))
            return "Счёт или его оплаты связаны с другим договором. Проверьте связи документов перед сторно.";
        var lines = ReadPostingLines(invoice, calculation);
        if (lines.Any(line => !IsStorableReversalAmount(line.ScheduledAmount) || !IsStorableReversalAmount(line.RecordedPayments)
            || payments.All(item => item.Id != line.PaymentId || item.IsPaid || item.Status is PaymentStatus.Completed or PaymentStatus.Cancelled)))
            return "Данные исходных начислений требуют отдельной сверки перед сторно.";
        return null;
    }

    private static bool IsStorableReversalAmount(decimal amount)
        => amount >= 0m && amount <= 22517998136852.47m && decimal.Round(amount, 2) == amount;

    private Task<bool> ConflictsWithPostedReversalBasisAsync(ContractTerminationProcess? draft, DateTime? date,
        int? documentId, int? documentVersion, CancellationToken ct)
        => draft is null ? Task.FromResult(false)
            : _db.InvoiceAccrualReversals.AsNoTracking()
                .AnyAsync(posting => posting.TerminationProcessId == draft.Id && posting.Lines.Any()
                    && (posting.EffectiveDate != date || posting.BasisDocumentId != documentId || posting.BasisDocumentVersion != documentVersion), ct);

    private static IReadOnlyList<ContractTerminationReversalLineDto> ReadPostingLines(Payment invoice,
        ContractTerminationReversalPreviewDto calculation)
        => calculation.Items.Count > 0 ? calculation.Items
            : [new ContractTerminationReversalLineDto(invoice.Id, invoice.Date, calculation.InvoiceAmount,
                calculation.RecordedPayments, calculation.Adjustment)];

    private IDataProtector TerminationReversalProtector() => TerminationActorProtector().CreateProtector("AccrualReversalPosting");

    private string? ReadReversalFingerprint(string? version)
    {
        if (string.IsNullOrWhiteSpace(version) || version.Length > 1024) return null;
        try { return TerminationReversalProtector().Unprotect(version); }
        catch (CryptographicException) { return null; }
    }

    private static string ReversalFingerprint(ContractTerminationProcess draft, Payment invoice, string sourceFingerprint)
        => Convert.ToHexString(SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(new
        {
            draft.Id,
            draft.Version,
            draft.TerminationDate,
            draft.ConfirmationCaseId,
            draft.ConfirmationDocumentId,
            draft.ConfirmationDocumentVersion,
            PaymentId = invoice.Id,
            invoice.InvoiceId,
            invoice.ClientId,
            invoice.LegalEntityId,
            invoice.SellerCompanyId,
            invoice.SellerBranchId,
            sourceFingerprint,
        })));
}
