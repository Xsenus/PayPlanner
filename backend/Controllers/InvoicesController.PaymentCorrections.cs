using System.Security.Claims;
using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Invoices;

namespace PayPlanner.Api.Controllers;

public partial class InvoicesController
{
    private const string PaymentReviewRefresh = "Платёж, договор или заявка изменились. Обновите данные перед продолжением.";

    // Keep the field order of the stored JSON fingerprints. The document list, the
    // decision and the printable copy must compare exactly the same saved values.
    private sealed record ReviewHead(int Id, int? InvoiceId, int? ClientId, int? LegalEntityId, PaymentType Type,
        int? SellerCompanyId, int? SellerBranchId, int? ContractId, string InvoiceWorkflowStatus,
        string? InvoiceNumber, string? Account);

    private sealed record ReviewPayment(int Id, DateTime Date, int? ContractId, string? PaymentOrderNumber,
        decimal Amount, decimal PaidAmount, bool IsPaid, DateTime? PaidDate, DateTime? LastPaymentDate,
        PaymentStatus Status, int? SellerCompanyId, int? SellerBranchId, string? SellerSnapshotJson, int[] Linked);

    private IQueryable<ReviewPayment> ReviewPayments(IQueryable<Payment> payments, ReviewHead head)
        => payments.ApplyUnambiguousInvoiceLinks()
            .Where(p => p.InvoiceId == head.InvoiceId && p.DocumentKind == DocumentKind.Payment
                && p.ClientId == head.ClientId && p.LegalEntityId == head.LegalEntityId && p.Type == head.Type
                && p.Status != PaymentStatus.Cancelled && (p.IsPaid || p.PaidAmount > 0 || p.Status == PaymentStatus.Completed))
            .Select(p => new ReviewPayment(p.Id, p.Date, p.ContractId, p.PaymentOrderNumber, p.Amount,
                p.PaidAmount, p.IsPaid, p.PaidDate, p.LastPaymentDate, p.Status, p.SellerCompanyId,
                p.SellerBranchId, p.SellerSnapshotJson, _db.ContractPayments.Where(link => link.PaymentId == p.Id)
                    .OrderBy(link => link.ContractId).Select(link => link.ContractId).Take(2).ToArray()));

    private static string PaymentVersion(ReviewHead head, ReviewPayment row, Contract? source)
        => ReviewStamp(new { head, row, Source = source == null ? null : ReviewOption(source).Version });

    private static bool MatchesContractDecision(PaymentContractCorrection decision, string version,
        string? originalNumber, Contract target)
        => version == decision.SourceVersion && ReviewOption(target).Version == decision.TargetVersion
            && target.Status is not (ContractStatus.Cancelled or ContractStatus.Terminated)
            && decision.SourceContractNumber == originalNumber && decision.TargetContractNumber == target.Number
            && !string.IsNullOrWhiteSpace(target.Number)
            && (!decision.SourceContractId.HasValue || !string.IsNullOrWhiteSpace(originalNumber));

    private sealed record ReviewSource(
        int InvoiceId, int PaymentId, int? ContractId, string? ContractNumber, decimal Paid,
        string Version, IQueryable<Contract> Contracts, string? InvoiceNumber, string? PaymentNumber);

    private static string ReviewStamp(object value)
        => Convert.ToHexString(SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(value)));

    private static PaymentContractOptionDto ReviewOption(Contract contract)
        => new(contract.Id, contract.Number, contract.Date, ReviewStamp(new
        {
            contract.Id,
            contract.Number,
            contract.Date,
            contract.Status,
            contract.UpdatedAt,
            contract.SellerCompanyId,
            contract.SellerBranchId,
            contract.SellerSnapshotJson
        }));

    private IQueryable<Contract> ReviewContracts(DataVisibilityAccess visibility,
        int? clientId, int? legalEntityId, int? sellerCompanyId, int? sellerBranchId)
        => _db.Contracts.AsNoTracking().ApplyContractVisibility(visibility)
            .Where(c => c.SellerCompanyId == sellerCompanyId && c.SellerBranchId == sellerBranchId
                && ((clientId.HasValue && c.ClientContracts.Any(link => link.ClientId == clientId))
                    || (legalEntityId.HasValue && c.LegalEntityContracts.Any(link => link.LegalEntityId == legalEntityId))));

    private async Task<ReviewSource?> ReviewSourceAsync(int id, int paymentId, ClaimsPrincipal principal, CancellationToken ct, bool forPrint = false)
    {
        var accounts = await _db.ResolveSectionAccessAsync(principal, RolePermissionCatalog.Accounts, ct, requireApprovedUser: true);
        if (accounts?.Permission is not { CanView: true }
            || !(forPrint ? accounts.Permission.CanExport : accounts.Permission.CanEdit)) return null;
        var payments = await _db.ResolveSectionAccessAsync(principal, RolePermissionCatalog.Payments, ct, requireApprovedUser: true);
        if (payments?.Permission is not { CanView: true }
            || !(forPrint ? payments.Permission.CanExport : payments.Permission.CanEdit)) return null;
        var contracts = await _db.ResolveSectionAccessAsync(principal, RolePermissionCatalog.Contracts, ct, requireApprovedUser: true);
        if (contracts?.Permission is not { CanView: true }
            || !(forPrint ? contracts.Permission.CanExport : contracts.Permission.CanEdit)) return null;

        var head = await BuildVisibleInvoicePaymentsQuery(false, accounts.Visibility)
            .Where(p => p.Id == id && p.DocumentKind == DocumentKind.Invoice && p.InvoiceId.HasValue)
            .Select(p => new ReviewHead(p.Id, p.InvoiceId, p.ClientId, p.LegalEntityId, p.Type, p.SellerCompanyId,
                p.SellerBranchId, p.ContractId, p.InvoiceWorkflowStatus, p.Invoice != null ? p.Invoice.Number : p.Account,
                p.Account)).SingleOrDefaultAsync(ct);
        if (head == null || head.ClientId.HasValue == head.LegalEntityId.HasValue || head.Type != PaymentType.Income)
            return null;

        var row = await ReviewPayments(_db.Payments.AsNoTracking().ApplyPaymentVisibility(payments.Visibility)
            .Where(p => p.Id == paymentId), head).SingleOrDefaultAsync(ct);
        if (row == null || row.Linked.Length > 1
            || row.ContractId.HasValue && row.Linked.Length != 0 && row.ContractId != row.Linked[0]) return null;

        var sourceId = row.ContractId ?? (row.Linked.Length == 1 ? row.Linked[0] : (int?)null);
        var available = ReviewContracts(contracts.Visibility, head.ClientId, head.LegalEntityId,
            head.SellerCompanyId, head.SellerBranchId);
        var source = sourceId.HasValue ? await available.SingleOrDefaultAsync(c => c.Id == sourceId, ct) : null;
        if (sourceId.HasValue && source == null) return null;
        return new ReviewSource(head.InvoiceId!.Value, paymentId, sourceId, source?.Number,
            row.PaidAmount > 0 ? row.PaidAmount : row.Amount,
            PaymentVersion(head, row, source), available,
            head.InvoiceNumber, row.PaymentOrderNumber);
    }

    private static IQueryable<Contract> EligibleTargets(ReviewSource source)
        => source.Contracts.Where(c => c.Id != source.ContractId && c.Status != ContractStatus.Cancelled
            && c.Status != ContractStatus.Terminated);

    private static DateTime AsReviewUtc(DateTime value) => DateTime.SpecifyKind(value, DateTimeKind.Utc);

    private async Task<int?> PaymentReviewerAsync(
        int id, ReviewSource source, PaymentContractCorrection request, CancellationToken ct)
    {
        var settings = await _db.SystemSettings.AsNoTracking().Where(x =>
            x.Key == CorrectionReviewSettings.Reviewer || x.Key == CorrectionReviewSettings.Manager).ToListAsync(ct);
        foreach (var key in new[] { CorrectionReviewSettings.Reviewer, CorrectionReviewSettings.Manager })
        {
            if (!int.TryParse(settings.SingleOrDefault(x => x.Key == key)?.Value, out var candidate)
                || candidate <= 0 || candidate == request.RequestedByUserId) continue;
            var identity = new ClaimsPrincipal(new ClaimsIdentity(
                [new Claim(ClaimTypes.NameIdentifier, candidate.ToString())], "PaymentReview"));
            var visible = await ReviewSourceAsync(id, source.PaymentId, identity, ct);
            if (visible?.Version == source.Version && await CanSeeOriginalContractAsync(visible, request, ct)
                && await visible.Contracts.AnyAsync(c => c.Id == request.TargetContractId, ct))
                return candidate;
        }
        return null;
    }

    private static async Task<bool> CanSeeOriginalContractAsync(
        ReviewSource source, PaymentContractCorrection request, CancellationToken ct)
        => !request.SourceContractId.HasValue || request.SourceContractId == source.ContractId
            || await source.Contracts.AnyAsync(c => c.Id == request.SourceContractId, ct);

    private async Task<PaymentContractRequestDto> ReviewDetailsAsync(
        int id, ReviewSource source, Contract target, PaymentContractCorrection request, CancellationToken ct)
    {
        var pending = request.Status == PaymentContractCorrection.Pending;
        var reviewer = pending ? await PaymentReviewerAsync(id, source, request, ct) : null;
        var outdated = !MatchesContractDecision(request, source.Version, source.ContractNumber, target);
        return new(request.Id, request.Status, request.SourceContractNumber, request.TargetContractNumber,
            request.Reason, AsReviewUtc(request.RequestedAt),
            request.DecidedAt is DateTime decision ? AsReviewUtc(decision) : null,
            request.DecisionComment, pending && reviewer.HasValue && reviewer == User.GetUserId(),
            pending && request.RequestedByUserId == User.GetUserId(), pending && reviewer == null, outdated);
    }

    private IQueryable<PaymentContractCorrection> CurrentPaymentReviews(int paymentId)
        => _db.PaymentContractCorrections.Where(r => r.PaymentId == paymentId
            && (r.Status == PaymentContractCorrection.Pending || r.Status == PaymentContractCorrection.Approved));

    // Only the independently approved, still current correction may be printed. Do not
    // include the request reason, reviewer or any fields from the user's open editor.
    [HttpGet("{id:int}/payments/{paymentId:int}/contract-correction/print")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<ActionResult<PaymentContractPrintDto>> GetPaymentContractPrint(
        int id, int paymentId, CancellationToken ct)
    {
        var source = await ReviewSourceAsync(id, paymentId, User, ct, forPrint: true);
        if (source == null) return NotFound();
        var approved = await _db.PaymentContractCorrections.AsNoTracking()
            .Where(r => r.InvoicePaymentId == id && r.InvoiceId == source.InvoiceId && r.PaymentId == paymentId
                && r.Status == PaymentContractCorrection.Approved && r.DecidedAt.HasValue
                && r.DecisionByUserId > 0 && r.DecisionByUserId != r.RequestedByUserId)
            .SingleOrDefaultAsync(ct);
        if (approved == null || approved.SourceContractId != source.ContractId) return NotFound();

        var target = await EligibleTargets(source).SingleOrDefaultAsync(c => c.Id == approved.TargetContractId, ct);
        if (target == null) return NotFound();
        if (!MatchesContractDecision(approved, source.Version, source.ContractNumber, target))
            return Conflict(new { message = PaymentReviewRefresh });

        return Ok(new PaymentContractPrintDto(id, source.InvoiceNumber, paymentId, source.PaymentNumber,
            source.Paid, approved.SourceContractNumber, approved.TargetContractNumber, AsReviewUtc(approved.DecidedAt!.Value)));
    }

    [HttpGet("{id:int}/payments/{paymentId:int}/contract-correction")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<ActionResult<PaymentContractReviewDto>> GetPaymentContractReview(
        int id, int paymentId, string? search, CancellationToken ct)
    {
        var source = await ReviewSourceAsync(id, paymentId, User, ct);
        if (source == null) return NotFound();
        var query = search?.Trim();
        if (query?.Length > 100) return BadRequest(new { message = "Укажите до 100 символов номера договора." });
        var open = await CurrentPaymentReviews(paymentId).AsNoTracking().SingleOrDefaultAsync(ct);
        var latest = open ?? await _db.PaymentContractCorrections.AsNoTracking()
            .Where(r => r.PaymentId == paymentId && r.InvoicePaymentId == id && r.InvoiceId == source.InvoiceId)
            .OrderByDescending(r => r.RequestedAt).ThenByDescending(r => r.Id).FirstOrDefaultAsync(ct);
        PaymentContractRequestDto? details = null;
        if (latest != null)
        {
            var target = await source.Contracts.SingleOrDefaultAsync(c => c.Id == latest.TargetContractId, ct);
            var visible = target != null && latest.InvoicePaymentId == id && latest.InvoiceId == source.InvoiceId
                && await CanSeeOriginalContractAsync(source, latest, ct);
            if (!visible && open != null) return NotFound();
            if (visible) details = await ReviewDetailsAsync(id, source, target!, latest, ct);
        }

        const int limit = 25;
        List<Contract> options = [];
        if (open == null)
        {
            var targets = EligibleTargets(source);
            if (!string.IsNullOrEmpty(query)) targets = targets.Where(c => c.Number.Contains(query));
            options = await targets.OrderByDescending(c => c.Date).ThenByDescending(c => c.Id).Take(limit + 1).ToListAsync(ct);
        }

        return Ok(new PaymentContractReviewDto(source.Version, source.ContractNumber, source.Paid,
            options.Take(limit).Select(ReviewOption).ToArray(), options.Count > limit, details));
    }

    [HttpPost("{id:int}/payments/{paymentId:int}/contract-correction")]
    public async Task<ActionResult<PaymentContractRequestDto>> ProposePaymentContractCorrection(
        int id, int paymentId, [FromBody] RequestPaymentContractCorrection input, CancellationToken ct)
    {
        if (!ModelState.IsValid) return ValidationProblem(ModelState);
        if (input.RequestId == Guid.Empty || input.TargetContractId <= 0 || string.IsNullOrWhiteSpace(input.Reason)
            || input.Reason.Length > 1000)
            return BadRequest(new { message = "Выберите договор и укажите причину корректировки." });

        var before = await ReviewSourceAsync(id, paymentId, User, ct);
        if (before == null || !await EligibleTargets(before).AnyAsync(c => c.Id == input.TargetContractId, ct))
            return NotFound();
        return await FinancialSourceLease.RunAsync<PaymentContractRequestDto>(_db, async lease =>
        {
            await lease.AcquirePaymentReviewAsync(before.InvoiceId, id, paymentId, before.ContractId, input.TargetContractId, ct);
            var source = await ReviewSourceAsync(id, paymentId, User, ct);
            if (source == null) return NotFound();
            var target = await EligibleTargets(source).SingleOrDefaultAsync(c => c.Id == input.TargetContractId, ct);
            if (target == null) return NotFound();
            if (before.Version != source.Version || source.Version != input.SourceVersion || ReviewOption(target).Version != input.TargetVersion)
                return Conflict(new { message = PaymentReviewRefresh });

            var actor = User.GetUserId()!.Value;
            var previous = await _db.PaymentContractCorrections.AsNoTracking()
                .SingleOrDefaultAsync(r => r.Id == input.RequestId, ct);
            if (previous != null)
            {
                if (previous.RequestedByUserId != actor || previous.PaymentId != paymentId || previous.InvoicePaymentId != id
                    || previous.TargetContractId != target.Id || previous.SourceVersion != source.Version
                    || previous.TargetVersion != input.TargetVersion || previous.Reason != input.Reason.Trim())
                    return Conflict(new { message = PaymentReviewRefresh });
                return Ok(await ReviewDetailsAsync(id, source, target, previous, ct));
            }
            if (await CurrentPaymentReviews(paymentId).AnyAsync(ct)) return Conflict(new { message = PaymentReviewRefresh });

            var request = new PaymentContractCorrection
            {
                Id = input.RequestId,
                InvoicePaymentId = id,
                InvoiceId = source.InvoiceId,
                PaymentId = paymentId,
                SourceContractId = source.ContractId,
                SourceContractNumber = source.ContractNumber,
                SourceVersion = source.Version,
                TargetContractId = target.Id,
                TargetContractNumber = target.Number,
                TargetVersion = input.TargetVersion,
                RequestedByUserId = actor,
                RequestedAt = DateTime.UtcNow,
                Reason = input.Reason.Trim()
            };
            _db.PaymentContractCorrections.Add(request);
            return await SavePaymentReviewAsync(id, source, target, request, lease, ct);
        }, ct);
    }

    [HttpPost("{id:int}/payments/{paymentId:int}/contract-correction/{requestId:guid}/decision")]
    public async Task<ActionResult<PaymentContractRequestDto>> DecidePaymentContractReview(
        int id, int paymentId, Guid requestId, [FromBody] DecidePaymentContractCorrection input, CancellationToken ct)
    {
        if (!ModelState.IsValid) return ValidationProblem(ModelState);
        if (input.Decision is not (PaymentContractCorrection.Approved or PaymentContractCorrection.Rejected
            or PaymentContractCorrection.Withdrawn) || input.Comment?.Length > 1000
            || input.Decision == PaymentContractCorrection.Rejected && string.IsNullOrWhiteSpace(input.Comment))
            return BadRequest(new { message = "Проверьте решение и укажите причину при отклонении." });

        var before = await ReviewSourceAsync(id, paymentId, User, ct);
        if (before == null) return NotFound();
        var query = _db.PaymentContractCorrections.Where(r => r.Id == requestId && r.PaymentId == paymentId
            && r.InvoicePaymentId == id && r.InvoiceId == before.InvoiceId);
        var key = await query.AsNoTracking().Select(r => (int?)r.TargetContractId).SingleOrDefaultAsync(ct);
        if (!key.HasValue || !await before.Contracts.AnyAsync(c => c.Id == key, ct)) return NotFound();

        return await FinancialSourceLease.RunAsync<PaymentContractRequestDto>(_db, async lease =>
        {
            await lease.AcquirePaymentReviewAsync(before.InvoiceId, id, paymentId, before.ContractId, key.Value, ct);
            var source = await ReviewSourceAsync(id, paymentId, User, ct);
            if (source == null) return NotFound();
            var request = await query.SingleOrDefaultAsync(ct);
            var target = await source.Contracts.SingleOrDefaultAsync(c => c.Id == key, ct);
            if (request == null || target == null || request.TargetContractId != target.Id
                || source.InvoiceId != request.InvoiceId || !await CanSeeOriginalContractAsync(source, request, ct)) return NotFound();
            if (request.Status != PaymentContractCorrection.Pending || source.Version != before.Version)
                return Conflict(new { message = PaymentReviewRefresh });

            var access = await ReviewDetailsAsync(id, source, target, request, ct);
            if (input.Decision == PaymentContractCorrection.Withdrawn ? !access.CanWithdraw : !access.CanReview)
                return Forbid();
            if (input.Decision == PaymentContractCorrection.Approved && access.Outdated)
                return Conflict(new { message = PaymentReviewRefresh });

            request.Status = input.Decision;
            request.DecisionByUserId = User.GetUserId();
            request.DecidedAt = DateTime.UtcNow;
            request.DecisionComment = string.IsNullOrWhiteSpace(input.Comment) ? null : input.Comment.Trim();
            return await SavePaymentReviewAsync(id, source, target, request, lease, ct);
        }, ct);
    }

    private async Task<ActionResult<PaymentContractRequestDto>> SavePaymentReviewAsync(int id, ReviewSource source,
        Contract target, PaymentContractCorrection request, FinancialSourceLease lease, CancellationToken ct)
    {
        // Approval records the independent decision. No payment is edited or posted again.
        _db.ObjectAuditEvents.Add(new ObjectAuditEvent
        {
            ObjectType = "payment",
            ObjectId = request.PaymentId,
            Action = "PaymentContractReview",
            ActorUserId = User.GetUserId(),
            ActorUserName = User.GetDisplayName(),
            CreatedAt = DateTime.UtcNow,
            Description = request.Status switch
            {
                PaymentContractCorrection.Approved => "Замена договора согласована. Исходный платёж сохранён.",
                PaymentContractCorrection.Rejected => "Заявка на замену договора отклонена.",
                PaymentContractCorrection.Withdrawn => "Автор отозвал заявку на замену договора.",
                _ => "Замена договора платежа передана на согласование."
            },
            MetadataJson = JsonSerializer.Serialize(new { RequestId = request.Id, request.Status })
        });
        var dto = await ReviewDetailsAsync(id, source, target, request, ct);
        try
        {
            await _db.SaveChangesAsync(ct);
        }
        catch (DbUpdateException ex) when (ex.InnerException is Npgsql.PostgresException { SqlState: "23505" }
            or Microsoft.Data.Sqlite.SqliteException { SqliteExtendedErrorCode: 1555 or 2067 })
        {
            return Conflict(new { message = PaymentReviewRefresh });
        }
        await lease.CommitAsync(ct);
        return Ok(dto);
    }
}
