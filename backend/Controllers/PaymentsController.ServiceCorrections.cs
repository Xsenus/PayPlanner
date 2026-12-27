using System.Security.Claims;
using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Invoices;
using PayPlanner.Api.Services.Payments;

namespace PayPlanner.Api.Controllers;

public partial class PaymentsController
{
    private const string RefreshService = "Платёж, услуга или заявка изменились. Обновите данные перед продолжением.";
    private const int ServicePageSize = 25;

    private sealed record Receipt(Payment Payment, string Version, ApprovedPaymentServiceDto? Applied)
    {
        public int? CurrentId => Applied?.ServiceId ?? Payment.ServiceId;
        public string OriginalName => Payment.Service?.Name ?? string.Empty;
        public string CurrentName => Applied?.Name ?? OriginalName;
        public bool Posted => Payment.Status != PaymentStatus.Cancelled
            && Payment.AdvanceReviewStatus != PaymentAdvanceReviewStatus.Refunded
            && (Payment.PaidAmount > 0 || Payment.IsPaid || Payment.Status == PaymentStatus.Completed);
    }

    private async Task<Receipt?> VisibleReceiptAsync(int id, ClaimsPrincipal principal, CancellationToken ct, bool print = false)
    {
        var access = await _db.ResolveSectionAccessAsync(principal, RolePermissionCatalog.Payments, ct, requireApprovedUser: true);
        if (access?.Permission is not { CanView: true }
            || !(print ? access.Permission.CanExport : access.Permission.CanEdit)) return null;
        var p = await _db.Payments.AsNoTracking().ApplyPaymentVisibility(access.Visibility)
            .ApplyUnambiguousInvoiceLinks().Include(row => row.Service)
            .SingleOrDefaultAsync(row => row.Id == id && row.DocumentKind == DocumentKind.Payment, ct);
        if (p == null) return null;
        if (p.InvoiceId.HasValue)
        {
            var accounts = await _db.ResolveSectionAccessAsync(principal, RolePermissionCatalog.Accounts, ct, requireApprovedUser: true);
            if (accounts?.Permission is not { CanView: true }
                || !(print ? accounts.Permission.CanExport : accounts.Permission.CanEdit)) return null;
            if (!await _db.Payments.AsNoTracking().ApplyPaymentVisibility(accounts.Visibility).ApplyUnambiguousInvoiceLinks()
                    .AnyAsync(head => head.DocumentKind == DocumentKind.Invoice && head.InvoiceId == p.InvoiceId, ct))
                return null;
        }

        var applied = (await PaymentServiceDecisions.ReadAsync(_db, [id], ct)).GetValueOrDefault(id);
        var version = Convert.ToHexString(SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(new
        {
            p.Id,
            p.CreatedAt,
            p.Date,
            p.PaymentOrderNumber,
            p.PaymentDocumentDate,
            p.Account,
            p.AccountDate,
            p.Amount,
            p.Type,
            p.PaidAmount,
            p.IsPaid,
            p.PaidDate,
            p.LastPaymentDate,
            p.Status,
            p.PaymentStatusId,
            p.AdvanceReviewStatus,
            p.ClientId,
            p.ClientCaseId,
            p.LegalEntityId,
            p.ExpenseClientId,
            p.ExpenseLegalEntityId,
            p.SellerCompanyId,
            p.SellerBranchId,
            p.SellerSnapshotJson,
            p.InvoiceId,
            p.ContractId,
            p.ServiceId,
            Original = p.Service?.Name,
            Applied = applied
        })));
        return new Receipt(p, version, applied);
    }

    private IQueryable<PaymentServiceCorrection> ServiceHistory(Receipt receipt)
        => _db.PaymentServiceCorrections.Where(c => c.PaymentId == receipt.Payment.Id
            && c.PaymentCreatedAt == receipt.Payment.CreatedAt);

    private IQueryable<ServiceDictionaryItem> ActiveServices()
        => _db.Services.AsNoTracking().Where(s => s.IsActive && s.Name.Trim() != "");

    private async Task<int?> ServiceReviewerAsync(Receipt receipt, int author, CancellationToken ct)
    {
        var settings = await _db.SystemSettings.AsNoTracking().Where(x =>
            x.Key == CorrectionReviewSettings.Reviewer || x.Key == CorrectionReviewSettings.Manager).ToListAsync(ct);
        foreach (var key in new[] { CorrectionReviewSettings.Reviewer, CorrectionReviewSettings.Manager })
        {
            if (!int.TryParse(settings.SingleOrDefault(x => x.Key == key)?.Value, out var id)
                || id <= 0 || id == author) continue;
            var principal = new ClaimsPrincipal(new ClaimsIdentity(
                [new Claim(ClaimTypes.NameIdentifier, id.ToString())], "ServiceReview"));
            if ((await VisibleReceiptAsync(receipt.Payment.Id, principal, ct))?.Version == receipt.Version)
                return id;
        }
        return null;
    }

    private async Task<PaymentServiceRequestDto> ServiceDetailsAsync(Receipt receipt, PaymentServiceCorrection change, CancellationToken ct)
    {
        var pending = change.Status == "pending";
        var reviewer = pending ? await ServiceReviewerAsync(receipt, change.RequestedByUserId, ct) : null;
        var outdated = pending && (!receipt.Posted || change.SourceVersion != receipt.Version
            || !await ActiveServices().AnyAsync(s => s.Id == change.TargetServiceId && s.Name == change.TargetName, ct));
        var actor = User.GetUserId();
        return new(change.Id, change.Revision, change.Status, change.SourceName, change.TargetServiceId, change.TargetName,
            change.Reason, DateTime.SpecifyKind(change.RequestedAt, DateTimeKind.Utc),
            change.DecidedAt is DateTime at ? DateTime.SpecifyKind(at, DateTimeKind.Utc) : null,
            change.DecisionComment, reviewer.HasValue && reviewer == actor,
            pending && actor == change.RequestedByUserId, pending && reviewer == null, outdated);
    }

    [HttpGet("{id:int}/service-correction")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<ActionResult<PaymentServiceReviewDto>> GetServiceReview(int id, [FromQuery] string? search,
        CancellationToken ct, [FromQuery] int? beforeRevision = null, [FromQuery] int skip = 0)
    {
        if (search?.Length > 200 || beforeRevision <= 0 || skip < 0) return BadRequest();
        var receipt = await VisibleReceiptAsync(id, User, ct);
        if (receipt == null) return NotFound();
        var query = ServiceHistory(receipt).AsNoTracking();
        if (beforeRevision.HasValue) query = query.Where(c => c.Revision < beforeRevision.Value);
        var rows = await query.OrderByDescending(c => c.Revision).Take(ServicePageSize + 1).ToListAsync(ct);
        if (!receipt.Posted && rows.Count == 0) return NotFound();
        var history = new List<PaymentServiceRequestDto>();
        foreach (var row in rows.Take(ServicePageSize)) history.Add(await ServiceDetailsAsync(receipt, row, ct));

        var choices = ActiveServices().Where(s => s.Id != receipt.CurrentId);
        if (!string.IsNullOrWhiteSpace(search))
        {
            var term = search.Trim().ToLowerInvariant();
            choices = choices.Where(s => CaseSearchText.Lower(s.Name)!.Contains(term));
        }
        var options = receipt.Posted ? await choices.OrderBy(s => s.Name).ThenBy(s => s.Id)
            .Skip(skip).Take(ServicePageSize + 1).Select(s => new PaymentServiceOptionDto(s.Id, s.Name, s.Unit))
            .ToListAsync(ct) : [];
        return Ok(new PaymentServiceReviewDto(id, receipt.Version, receipt.Payment.ServiceId, receipt.OriginalName,
            receipt.Applied, history, options.Take(ServicePageSize).ToList(), options.Count > ServicePageSize, rows.Count > ServicePageSize));
    }

    [HttpGet("{id:int}/service-correction/print")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<ActionResult<PaymentServicePrintDto>> GetServiceCorrectionPrint(int id, [FromQuery] int revision, CancellationToken ct)
    {
        var receipt = await VisibleReceiptAsync(id, User, ct, print: true);
        if (receipt?.Applied is not { } applied || !receipt.Posted) return NotFound();
        if (applied.Revision != revision) return Conflict(new { message = RefreshService });
        var p = receipt.Payment;
        return Ok(new PaymentServicePrintDto(id, p.PaymentOrderNumber, p.Date,
            p.PaidAmount > 0 ? p.PaidAmount : p.Amount, p.Account, applied));
    }

    [HttpPost("{id:int}/service-correction")]
    public async Task<ActionResult<PaymentServiceRequestDto>> ProposeServiceCorrection(
        int id, [FromBody] ProposePaymentServiceChange input, CancellationToken ct)
    {
        if (!ModelState.IsValid) return ValidationProblem(ModelState);
        if (input.RequestId == Guid.Empty || input.TargetServiceId <= 0 || string.IsNullOrWhiteSpace(input.TargetName)
            || string.IsNullOrWhiteSpace(input.Reason) || input.Reason.Length > 1000 || input.Version?.Length != 64)
            return BadRequest(new { message = "Выберите услугу и укажите причину корректировки." });

        var before = await VisibleReceiptAsync(id, User, ct);
        if (before == null) return NotFound();
        return await FinancialSourceLease.RunAsync<PaymentServiceRequestDto>(_db, async lease =>
        {
            await lease.AcquirePaymentServiceAsync(before.Payment.InvoiceId, id, before.Payment.ServiceId, input.TargetServiceId, ct);
            var receipt = await VisibleReceiptAsync(id, User, ct);
            if (receipt == null) return NotFound();
            var actor = User.GetUserId()!.Value;
            var previous = await _db.PaymentServiceCorrections.AsNoTracking().SingleOrDefaultAsync(c => c.Id == input.RequestId, ct);
            if (previous != null)
            {
                if (previous.PaymentId != id || previous.PaymentCreatedAt != receipt.Payment.CreatedAt
                    || previous.RequestedByUserId != actor || previous.TargetServiceId != input.TargetServiceId
                    || previous.TargetName != input.TargetName || previous.SourceVersion != input.Version
                    || previous.Reason != input.Reason.Trim()) return Conflict(new { message = RefreshService });
                return Ok(await ServiceDetailsAsync(receipt, previous, ct));
            }

            var target = await ActiveServices().SingleOrDefaultAsync(s => s.Id == input.TargetServiceId, ct);
            if (!receipt.Posted || receipt.Version != before.Version || receipt.Version != input.Version
                || target == null || target.Name != input.TargetName || target.Id == receipt.CurrentId
                || await ServiceHistory(receipt).AnyAsync(c => c.Status == "pending", ct))
                return Conflict(new { message = RefreshService });
            var revision = await _db.PaymentServiceCorrections.Where(c => c.PaymentId == id)
                .MaxAsync(c => (int?)c.Revision, ct) ?? 0;
            var change = new PaymentServiceCorrection
            {
                Id = input.RequestId,
                PaymentId = id,
                PaymentCreatedAt = receipt.Payment.CreatedAt,
                OriginalServiceId = receipt.Payment.ServiceId,
                Revision = checked(revision + 1),
                SourceServiceId = receipt.CurrentId,
                SourceName = receipt.CurrentName,
                SourceVersion = receipt.Version,
                TargetServiceId = target.Id,
                TargetName = target.Name,
                RequestedByUserId = actor,
                RequestedAt = DateTime.UtcNow,
                Reason = input.Reason.Trim()
            };
            _db.PaymentServiceCorrections.Add(change);
            return await SaveServiceReviewAsync(receipt, change, lease, ct);
        }, ct);
    }

    [HttpPost("{id:int}/service-correction/{requestId:guid}/decision")]
    public async Task<ActionResult<PaymentServiceRequestDto>> DecideServiceCorrection(
        int id, Guid requestId, [FromBody] DecidePaymentServiceChange input, CancellationToken ct)
    {
        if (!ModelState.IsValid) return ValidationProblem(ModelState);
        if (input.Decision is not ("approved" or "rejected" or "withdrawn")
            || input.Comment?.Length > 1000 || input.Decision == "rejected" && string.IsNullOrWhiteSpace(input.Comment))
            return BadRequest(new { message = "Проверьте решение и укажите причину при отклонении." });
        var before = await VisibleReceiptAsync(id, User, ct);
        if (before == null) return NotFound();
        var targetId = await ServiceHistory(before).AsNoTracking().Where(c => c.Id == requestId)
            .Select(c => (int?)c.TargetServiceId).SingleOrDefaultAsync(ct);
        if (!targetId.HasValue) return NotFound();

        return await FinancialSourceLease.RunAsync<PaymentServiceRequestDto>(_db, async lease =>
        {
            await lease.AcquirePaymentServiceAsync(before.Payment.InvoiceId, id, before.Payment.ServiceId, targetId.Value, ct);
            var receipt = await VisibleReceiptAsync(id, User, ct);
            if (receipt == null) return NotFound();
            var change = await ServiceHistory(receipt).SingleOrDefaultAsync(c => c.Id == requestId, ct);
            if (change == null) return NotFound();
            if (change.TargetServiceId != targetId || before.Version != receipt.Version || change.Status != "pending")
                return Conflict(new { message = RefreshService });
            var access = await ServiceDetailsAsync(receipt, change, ct);
            if (input.Decision == "withdrawn" ? !access.CanWithdraw : !access.CanReview) return Forbid();
            if (input.Decision == "approved" && access.Outdated) return Conflict(new { message = RefreshService });

            change.Status = input.Decision;
            change.DecisionByUserId = User.GetUserId();
            change.DecidedAt = DateTime.UtcNow;
            change.DecisionComment = string.IsNullOrWhiteSpace(input.Comment) ? null : input.Comment.Trim();
            return await SaveServiceReviewAsync(receipt, change, lease, ct);
        }, ct);
    }

    private async Task<ActionResult<PaymentServiceRequestDto>> SaveServiceReviewAsync(
        Receipt receipt, PaymentServiceCorrection change, FinancialSourceLease lease, CancellationToken ct)
    {
        _db.ObjectAuditEvents.Add(new ObjectAuditEvent
        {
            ObjectType = "payment",
            ObjectId = change.PaymentId,
            Action = "PaymentServiceReview",
            ActorUserId = User.GetUserId(),
            ActorUserName = User.GetDisplayName(),
            CreatedAt = DateTime.UtcNow,
            Description = change.Status switch
            {
                "approved" => "Замена услуги согласована. Исходный платёж сохранён.",
                "rejected" => "Заявка на замену услуги отклонена.",
                "withdrawn" => "Автор отозвал заявку на замену услуги.",
                _ => "Замена услуги платежа передана на согласование."
            },
            MetadataJson = JsonSerializer.Serialize(new { RequestId = change.Id, change.Revision, change.Status })
        });
        var dto = await ServiceDetailsAsync(receipt, change, ct);
        try
        {
            await _db.SaveChangesAsync(ct);
        }
        catch (DbUpdateException ex) when (ex.InnerException is Npgsql.PostgresException { SqlState: "23505" }
            or Microsoft.Data.Sqlite.SqliteException { SqliteExtendedErrorCode: 1555 or 2067 })
        {
            return Conflict(new { message = RefreshService });
        }
        await lease.CommitAsync(ct);
        return Ok(dto);
    }
}
