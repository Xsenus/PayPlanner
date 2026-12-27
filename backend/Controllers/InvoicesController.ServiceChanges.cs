using System.Security.Claims;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Invoices;
using PayPlanner.Api.Services.Payments;

namespace PayPlanner.Api.Controllers;

public sealed record RequestInvoiceServiceChange(Guid RequestId, string SourceVersion, string TargetName,
    int? TargetServiceId, string Reason);
public sealed record DecideInvoiceServiceChange(string Decision, string? Comment = null);
public sealed record ServiceAllocationDto(int ActId, string Number, decimal Quantity);
public sealed record ServiceDecisionDto(Guid Id, string Status, string SourceName, string TargetName,
    int? TargetServiceId, string Reason, string? DecisionComment, bool CanReview, bool CanWithdraw,
    bool WaitingForReviewer, bool Outdated);
public sealed record InvoiceServiceChangeDto(int InvoicePaymentId, int LineId, string SourceVersion, string Name,
    int? ServiceId, decimal Quantity, string Unit, decimal Price, string? VatRate, bool Eligible,
    ServiceAllocationDto[] Allocations, ServiceDecisionDto? Request);

public partial class InvoicesController
{
    private const string RefreshService = "Условия замены изменились. Обновите данные счёта и актов.";
    private sealed record ServiceSource(int InvoiceId, InvoiceLineItem Line, ActLineItem[] Rows,
        int[] ActIds, string Version, bool Eligible);

    private async Task<bool> CanEditServiceDocumentsAsync(ClaimsPrincipal principal, int id, int[] actIds, CancellationToken ct)
    {
        var accounts = await _db.ResolveSectionAccessAsync(principal, RolePermissionCatalog.Accounts, ct, requireApprovedUser: true);
        if (accounts?.Permission is not { CanView: true, CanEdit: true }
            || !await BuildVisibleInvoicePaymentsQuery(false, accounts.Visibility).AnyAsync(p => p.Id == id, ct))
            return false;
        var acts = await _db.ResolveSectionAccessAsync(principal, RolePermissionCatalog.Acts, ct, requireApprovedUser: true);
        return acts?.Permission is { CanView: true, CanEdit: true }
            && await _db.Acts.AsNoTracking().ApplyActVisibility(acts.Visibility)
                .CountAsync(a => actIds.Contains(a.Id), ct) == actIds.Length;
    }

    // A service is identified by the persisted invoice line, never its label, amount or position.
    private async Task<ServiceSource?> ReadServiceSourceAsync(int id, int lineId, CancellationToken ct)
    {
        var line = await _db.InvoiceLineItems.AsNoTracking().Include(i => i.Payment)
            .SingleOrDefaultAsync(i => i.Id == lineId && i.PaymentId == id, ct);
        if (line?.Payment is not { DocumentKind: DocumentKind.Invoice, Type: PaymentType.Income, InvoiceId: int invoiceId } p
            || p.ClientId.HasValue == p.LegalEntityId.HasValue) return null;
        var key = InvoiceLineItemStorage.BuildSourceKey(lineId, line.SortOrder);
        var allocations = _db.Set<ActLineItem>().AsNoTracking();
        var rows = await allocations.Include(r => r.Act)
            .Where(r => r.InvoiceLineItemId == lineId || r.SourceKey == key)
            .OrderBy(r => r.Id).Take(101).ToArrayAsync(ct);
        if (rows.Length is 0 or > 100 || rows.Any(r => r.Act.InvoiceId != id
            || r.Act.ClientId != p.ClientId || r.Act.LegalEntityId != p.LegalEntityId
            || r.Act.SellerCompanyId != p.SellerCompanyId || r.Act.SellerBranchId != p.SellerBranchId)) return null;
        var actIds = rows.Select(r => r.ActId).Distinct().ToArray();
        if (!await CanEditServiceDocumentsAsync(User, id, actIds, ct)) return null;

        var eligible = p.InvoiceWorkflowStatus == InvoiceWorkflowStatus.Draft
            && p.InvoiceSentForSigningAt == null && p.InvoiceSignedAt == null && p.InvoiceCancelledAt == null
            && string.IsNullOrWhiteSpace(p.SellerSnapshotJson)
            && !p.IsPaid && p.PaidAmount == 0 && p.PaidDate == null && p.LastPaymentDate == null
            && p.Status is PaymentStatus.Pending or PaymentStatus.Overdue
            && rows.All(r => r.InvoiceLineItemId == lineId && r.SourceKey == key
                && r.Name == line.Name && r.Unit == line.Unit && r.Price == line.Price && r.VatRate == line.VatRate
                && r.Quantity > 0 && r.Act.Status == ActStatus.Created && r.Act.WorkflowStatus == ActWorkflowStatus.Draft
                && r.Act.SignedAt == null && r.Act.SentForSigningAt == null && r.Act.CancelledAt == null
                && r.Act.OriginalActId == null && string.IsNullOrWhiteSpace(r.Act.SellerSnapshotJson))
            && rows.Sum(r => r.Quantity) <= line.Quantity
            && !await _db.Payments.AnyAsync(other => other.InvoiceId == invoiceId && other.Id != id
                && (other.DocumentKind == DocumentKind.Invoice || other.IsPaid || other.PaidAmount != 0
                    || other.PaidDate != null || other.LastPaymentDate != null
                    || (other.Status != PaymentStatus.Pending && other.Status != PaymentStatus.Overdue)), ct)
            && !await _db.MoneyOperations.AnyAsync(op => op.LinkedInvoiceId == invoiceId
                && op.AccountingType == MoneyOperationAccountingType.Fact, ct)
            && !await InvoiceCashOrders(id, invoiceId).AnyAsync(order => order.Status == CashOrderStatus.Posted, ct)
            && !await _db.Acts.AnyAsync(a => a.OriginalActId.HasValue && actIds.Contains(a.OriginalActId.Value), ct)
            && !await allocations.AnyAsync(r => r.Act.InvoiceId == id
                && (r.SourceKey.StartsWith("legacy:") || (r.SourceKey.StartsWith("db:") && r.InvoiceLineItemId == null)), ct)
            && !await HasTerminationReplacementScheduleAsync(invoiceId, ct)
            && !await PostedInvoiceAccrualReversal.ExistsAsync(_db, invoiceId, ct)
            && !await InvoiceInstallmentSuspensions.Active(_db).AnyAsync(i => i.InvoiceId == invoiceId, ct);
        var version = ReviewStamp(new
        {
            invoiceId,
            PaymentId = id,
            p.ClientId,
            p.LegalEntityId,
            p.SellerCompanyId,
            p.SellerBranchId,
            p.ContractId,
            p.AuditUpdatedAt,
            p.Amount,
            p.InvoiceWorkflowStatus,
            eligible,
            line.Id,
            line.ServiceId,
            line.Name,
            line.Quantity,
            line.Price,
            line.Unit,
            line.VatRate,
            line.CreatedAt,
            line.UpdatedAt,
            Rows = rows.Select(r => new
            {
                r.Id,
                r.ActId,
                r.SourceKey,
                r.InvoiceLineItemId,
                r.Quantity,
                r.Name,
                r.Price,
                r.Unit,
                r.VatRate,
                r.UpdatedAt,
                r.Act.Number,
                r.Act.Amount,
                r.Act.WorkflowStatus,
                ActUpdatedAt = r.Act.UpdatedAt
            })
        });
        return new(invoiceId, line, rows, actIds, version, eligible);
    }

    private async Task<int?> ServiceReviewerAsync(ServiceSource source, int author, CancellationToken ct)
    {
        var settings = await _db.SystemSettings.AsNoTracking().Where(x =>
            x.Key == CorrectionReviewSettings.Reviewer || x.Key == CorrectionReviewSettings.Manager).ToListAsync(ct);
        foreach (var key in new[] { CorrectionReviewSettings.Reviewer, CorrectionReviewSettings.Manager })
        {
            if (!int.TryParse(settings.SingleOrDefault(x => x.Key == key)?.Value, out var candidate)
                || candidate <= 0 || candidate == author) continue;
            var principal = new ClaimsPrincipal(new ClaimsIdentity(
                [new Claim(ClaimTypes.NameIdentifier, candidate.ToString())], "ServiceReview"));
            if (await CanEditServiceDocumentsAsync(principal, source.Line.PaymentId, source.ActIds, ct))
                return candidate;
        }
        return null;
    }

    private Task<bool> ServiceTargetValidAsync(ServiceSource source, int? serviceId, string name, CancellationToken ct)
        => serviceId is int sid
            ? _db.Services.AsNoTracking().AnyAsync(s => s.Id == sid && s.IsActive && s.Name == name && s.Unit == source.Line.Unit, ct)
            : Task.FromResult(true);

    private async Task<InvoiceServiceChangeDto> ServiceDetailsAsync(ServiceSource source, InvoiceServiceChange? request, CancellationToken ct)
    {
        var line = source.Line;
        ServiceDecisionDto? details = null;
        if (request != null)
        {
            var pending = request.Status == "pending";
            var reviewer = pending ? await ServiceReviewerAsync(source, request.RequestedByUserId, ct) : null;
            var outdated = pending && (!source.Eligible || request.SourceVersion != source.Version
                || !await ServiceTargetValidAsync(source, request.TargetServiceId, request.TargetName, ct));
            details = new(request.Id, request.Status, request.SourceName, request.TargetName, request.TargetServiceId,
                request.Reason, request.DecisionComment, pending && reviewer.HasValue && reviewer == User.GetUserId(),
                pending && request.RequestedByUserId == User.GetUserId(), pending && reviewer == null, outdated);
        }
        return new(line.PaymentId, line.Id, source.Version, line.Name, line.ServiceId, line.Quantity, line.Unit, line.Price,
            line.VatRate, source.Eligible, source.Rows.GroupBy(r => r.ActId)
                .Select(g => new ServiceAllocationDto(g.Key, g.First().Act.Number, g.Sum(r => r.Quantity))).ToArray(), details);
    }

    [HttpGet("{id:int}/lines/{lineId:int}/service-change")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<ActionResult<InvoiceServiceChangeDto>> GetServiceChange(int id, int lineId, CancellationToken ct)
    {
        var source = await ReadServiceSourceAsync(id, lineId, ct);
        if (source == null) return NotFound();
        var latest = await _db.InvoiceServiceChanges.AsNoTracking()
            .Where(r => r.InvoiceId == source.InvoiceId && r.InvoicePaymentId == id && r.LineId == lineId)
            .OrderByDescending(r => r.Status == "pending").ThenByDescending(r => r.RequestedAt).ThenByDescending(r => r.Id)
            .FirstOrDefaultAsync(ct);
        return Ok(await ServiceDetailsAsync(source, latest, ct));
    }

    [HttpPost("{id:int}/lines/{lineId:int}/service-change")]
    public async Task<ActionResult<InvoiceServiceChangeDto>> RequestServiceChange(int id, int lineId,
        [FromBody] RequestInvoiceServiceChange? input, CancellationToken ct)
    {
        if (input == null || input.RequestId == Guid.Empty || input.TargetServiceId is <= 0
            || input.SourceVersion?.Length != 64 || input.TargetName?.Trim().Length is not (>= 1 and <= 2000)
            || input.Reason?.Trim().Length is not (>= 1 and <= 1000)) return BadRequest();
        var name = input.TargetName.Trim();
        var reason = input.Reason.Trim();
        return await WithServiceLeaseAsync(id, lineId, async (source, lease) =>
        {
            var actor = User.GetUserId()!.Value;
            var old = await _db.InvoiceServiceChanges.AsNoTracking().SingleOrDefaultAsync(r => r.Id == input.RequestId, ct);
            if (old != null)
            {
                if (old.RequestedByUserId != actor || old.InvoiceId != source.InvoiceId || old.InvoicePaymentId != id
                    || old.LineId != lineId || old.SourceVersion != input.SourceVersion || old.TargetServiceId != input.TargetServiceId
                    || old.TargetName != name || old.Reason != reason) return Conflict(new { message = RefreshService });
                return Ok(await ServiceDetailsAsync(source, old, ct));
            }
            if (!source.Eligible || source.Version != input.SourceVersion
                || await _db.InvoiceServiceChanges.AnyAsync(r => r.LineId == lineId && r.Status == "pending", ct))
                return Conflict(new { message = RefreshService });
            if ((source.Line.Name == name && source.Line.ServiceId == input.TargetServiceId)
                || !await ServiceTargetValidAsync(source, input.TargetServiceId, name, ct)) return BadRequest();

            var request = new InvoiceServiceChange
            {
                Id = input.RequestId,
                InvoiceId = source.InvoiceId,
                InvoicePaymentId = id,
                LineId = lineId,
                SourceVersion = source.Version,
                SourceServiceId = source.Line.ServiceId,
                SourceName = source.Line.Name,
                TargetServiceId = input.TargetServiceId,
                TargetName = name,
                Reason = reason,
                RequestedAt = DateTime.UtcNow,
                RequestedByUserId = actor
            };
            _db.InvoiceServiceChanges.Add(request);
            return await SaveServiceDecisionAsync(source, request, lease, ct);
        }, ct);
    }

    [HttpPost("{id:int}/lines/{lineId:int}/service-change/{requestId:guid}/decision")]
    public async Task<ActionResult<InvoiceServiceChangeDto>> DecideServiceChange(int id, int lineId, Guid requestId,
        [FromBody] DecideInvoiceServiceChange? input, CancellationToken ct)
    {
        if (input == null || input.Decision is not ("approve" or "reject" or "withdraw")
            || input.Comment?.Length > 1000 || (input.Decision == "reject" && string.IsNullOrWhiteSpace(input.Comment)))
            return BadRequest();
        return await WithServiceLeaseAsync(id, lineId, async (source, lease) =>
        {
            var request = await _db.InvoiceServiceChanges.SingleOrDefaultAsync(r => r.Id == requestId
                && r.InvoiceId == source.InvoiceId && r.InvoicePaymentId == id && r.LineId == lineId, ct);
            if (request == null) return NotFound();
            if (request.Status != "pending") return Conflict(new { message = RefreshService });
            var state = (await ServiceDetailsAsync(source, request, ct)).Request!;
            if (input.Decision == "withdraw" ? !state.CanWithdraw : !state.CanReview) return Forbid();
            var now = DateTime.UtcNow;
            if (input.Decision == "approve")
            {
                if (state.Outdated) return Conflict(new { message = RefreshService });
                // Update in place. Partial allocations, pricing, VAT, and every external key stay intact.
                _db.Entry(source.Line).State = EntityState.Unchanged;
                source.Line.Name = request.TargetName;
                source.Line.ServiceId = request.TargetServiceId;
                source.Line.UpdatedAt = now;
                foreach (var row in source.Rows)
                {
                    _db.Entry(row).State = EntityState.Unchanged;
                    row.Name = request.TargetName;
                    row.UpdatedAt = now;
                }
            }
            request.Status = input.Decision switch { "approve" => "approved", "reject" => "rejected", _ => "withdrawn" };
            request.DecisionByUserId = User.GetUserId();
            request.DecidedAt = now;
            request.DecisionComment = input.Comment?.Trim();
            return await SaveServiceDecisionAsync(source, request, lease, ct);
        }, ct);
    }

    private async Task<ActionResult<InvoiceServiceChangeDto>> WithServiceLeaseAsync(int id, int lineId,
        Func<ServiceSource, FinancialSourceLease, Task<ActionResult<InvoiceServiceChangeDto>>> action, CancellationToken ct)
    {
        var before = await ReadServiceSourceAsync(id, lineId, ct);
        if (before == null) return NotFound();
        return await FinancialSourceLease.RunAsync<InvoiceServiceChangeDto>(_db, async lease =>
        {
            await lease.AcquireServiceChangeAsync(before.InvoiceId, id, before.ActIds, ct);
            var source = await ReadServiceSourceAsync(id, lineId, ct);
            if (source == null) return NotFound();
            if (source.Version != before.Version) return Conflict(new { message = RefreshService });
            return await action(source, lease);
        }, ct);
    }

    private async Task<ActionResult<InvoiceServiceChangeDto>> SaveServiceDecisionAsync(ServiceSource source,
        InvoiceServiceChange request, FinancialSourceLease lease, CancellationToken ct)
    {
        void Audit(string type, int objectId) => _db.ObjectAuditEvents.Add(new ObjectAuditEvent
        {
            ObjectType = type,
            ObjectId = objectId,
            Action = "InvoiceServiceReview",
            ActorUserId = User.GetUserId(),
            ActorUserName = User.GetDisplayName(),
            CreatedAt = DateTime.UtcNow,
            Description = request.Status switch
            {
                "approved" => "Согласована замена услуги в черновиках счёта и актов.",
                "rejected" => "Заявка на замену услуги отклонена.",
                "withdrawn" => "Автор отозвал заявку на замену услуги.",
                _ => "Замена услуги передана на согласование."
            },
            MetadataJson = JsonSerializer.Serialize(new { RequestId = request.Id, request.LineId, request.Status })
        });
        Audit("payment", request.InvoicePaymentId);
        if (request.Status == "approved")
            foreach (var actId in source.ActIds) Audit("act", actId);
        await _db.SaveChangesAsync(ct);
        var current = request.Status == "approved"
            ? await ReadServiceSourceAsync(request.InvoicePaymentId, request.LineId, ct)
            : source;
        if (current == null) return Conflict(new { message = RefreshService });
        var result = await ServiceDetailsAsync(current, request, ct);
        await lease.CommitAsync(ct);
        return Ok(result);
    }
}
