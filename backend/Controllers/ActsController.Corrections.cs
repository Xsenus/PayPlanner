using System.Security.Claims;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Companies;
using PayPlanner.Api.Services.Invoices;

namespace PayPlanner.Api.Controllers;

public partial class ActsController
{
    private const string CorrectionCreated = "CorrectionCreated";
    private const string CorrectionEdited = "CorrectionEdited";
    private const string CorrectionSubmitted = "CorrectionSubmitted";
    private const string CorrectionLocked = "Сохраните историю акта. Для изменения оформите отдельную корректировку.";
    private const string CorrectionPending = "Сначала нужно независимое согласование корректировки. Назначьте сотрудника или руководителя в правилах счетов и проверьте права на оба акта.";

    private const string CorrectionSellerUnavailable = "Не удалось подтвердить продавца, филиал или сохранённые реквизиты исходного акта. Проверьте данные и изображения оригинала.";

    private async Task<bool> CanCopyIssuedSellerAsync(Act original, CancellationToken ct)
    {
        try
        {
            var metadata = SellerLegalEntityComposer.ReadMetadata(original.SellerSnapshotJson, out var snapshotCompanyId);
            if (original.SellerCompanyId is not > 0 || metadata == null || metadata.LegacyImages
                || string.IsNullOrWhiteSpace(metadata.CompanyName)
                || snapshotCompanyId is < 0 || (snapshotCompanyId is > 0 && snapshotCompanyId != original.SellerCompanyId)
                || original.SellerBranchId is <= 0
                || original.SellerBranchId.HasValue != !string.IsNullOrWhiteSpace(metadata.BranchName))
                return false;

            // Archived branches keep their issued name. Only verify the original ownership.
            if (original.SellerBranchId is int branchId && !await _db.CompanyBranches.IgnoreQueryFilters()
                .AnyAsync(branch => branch.Id == branchId && branch.LegalEntityId == original.SellerCompanyId, ct))
                return false;

            // Same read-only resolution as printing. No default company, new snapshot or live images.
            return await _documentSeller.ResolveAsync(original, null, false, ct) is not null;
        }
        catch (SellerSelectionException)
        {
            return false;
        }
    }

    // The audit entry and document change share a transaction. Only the explicit
    // approval transition can create a decision. Later signing never reorders it.
    private void RecordCorrection(Act act, string action, string description, InvoiceActQueryExtensions.CancellationSnapshot? snapshot = null)
        => _db.ObjectAuditEvents.Add(new ObjectAuditEvent
        {
            ObjectType = "act",
            ObjectId = act.Id,
            Action = action,
            ActorUserId = User.GetUserId(),
            ActorUserName = User.GetDisplayName(),
            CreatedAt = DateTime.UtcNow,
            Description = description,
            MetadataJson = snapshot is null ? JsonSerializer.Serialize(new { act.OriginalActId, act.InvoiceId }) : JsonSerializer.Serialize(snapshot),
        });

    private async Task LockWorkflowAsync(FinancialSourceLease lease, int id, CancellationToken ct)
    {
        var parent = await _db.Acts.AsNoTracking().Where(a => a.Id == id).Select(a => a.OriginalActId).SingleOrDefaultAsync(ct);
        if (parent is int originalId)
        {
            // Same invoice and contract locks as creation of another (partial or full) act.
            await lease.AcquireActAsync(id, null, new UpsertActRequest(), ct);
            await lease.AcquireActRowsAsync([originalId], ct);
        }
        else
        {
            await lease.AcquireActAsync(id, null, new UpsertActRequest(), ct);
        }
    }

    private IQueryable<ObjectAuditEvent> CorrectionEvents(int id)
        => _db.ObjectAuditEvents.AsNoTracking().Where(e => e.ObjectType == "act" && e.ObjectId == id);

    private Task<bool> HasDecisionAsync(int id, CancellationToken ct)
        => CorrectionEvents(id).AnyAsync(e => e.Action == InvoiceActQueryExtensions.CorrectionApproved, ct);

    private async Task<int?> IndependentReviewerAsync(Act correction, CancellationToken ct)
    {
        var authors = await CorrectionEvents(correction.Id)
            .Where(e => e.Action == CorrectionCreated || e.Action == CorrectionEdited || e.Action == CorrectionSubmitted)
            .Select(e => new { e.Action, e.ActorUserId }).ToListAsync(ct);
        if (!authors.Any(e => e.Action == CorrectionCreated) || authors.Any(e => e.ActorUserId is not > 0))
            return null;

        var settings = await _db.SystemSettings.AsNoTracking().Where(x =>
            x.Key == CorrectionReviewSettings.Reviewer || x.Key == CorrectionReviewSettings.Manager).ToListAsync(ct);
        foreach (var key in new[] { CorrectionReviewSettings.Reviewer, CorrectionReviewSettings.Manager })
        {
            if (!int.TryParse(settings.SingleOrDefault(x => x.Key == key)?.Value, out var id)
                || id < 1 || authors.Any(e => e.ActorUserId == id)) continue;
            var candidate = new ClaimsPrincipal(new ClaimsIdentity([new Claim(ClaimTypes.NameIdentifier, id.ToString())], "Review"));
            var access = await _db.ResolveSectionAccessAsync(candidate, RolePermissionCatalog.Acts, ct, requireApprovedUser: true);
            if (access?.Permission is not { CanView: true, CanEdit: true }) continue;
            if (await _db.Acts.AsNoTracking().ApplyActVisibility(access.Visibility)
                .CountAsync(a => a.Id == correction.Id || a.Id == correction.OriginalActId, ct) == 2) return id;
        }
        return null;
    }

    private async Task<ActionResult?> CheckCorrectionTransitionAsync(Act act, string next, CancellationToken ct)
    {
        if (act.OriginalActId is not int originalId)
        {
            if (next == ActWorkflowStatus.Cancelled && await _db.Acts.AsNoTracking()
                .AnyAsync(a => a.OriginalActId == act.Id && a.Status != ActStatus.Terminated, ct))
                return Conflict(new { message = "Сначала отмените действующие корректировки исходного акта." });
            return null;
        }

        if (act.Status == ActStatus.Terminated) return Conflict(new { message = CorrectionLocked });
        if (next == ActWorkflowStatus.Cancelled)
        {
            if (!await CanRestorePreviousVersionAsync(act, originalId, ct))
                return Conflict(new { message = "Для возврата предыдущей версии акта недостаточно свободных услуг или изменились позиции счёта. Проверьте связанные акты." });
            RecordCorrection(act, "CorrectionCancelled", "Корректировка отменена.", await _db.BeforeCancellationAsync(act, ct));
            return null;
        }

        if (await HasDecisionAsync(act.Id, ct))
        {
            return next is ActWorkflowStatus.OnSigning or ActWorkflowStatus.Signed or ActWorkflowStatus.NotSigned
                or ActWorkflowStatus.RequiresClientSignature ? null : Conflict(new { message = CorrectionLocked });
        }

        if (next == ActWorkflowStatus.OnApproval && act.WorkflowStatus is ActWorkflowStatus.Draft
            or ActWorkflowStatus.ApprovalRejected or ActWorkflowStatus.NeedsCorrection)
        {
            RecordCorrection(act, CorrectionSubmitted, "Корректировка передана на согласование.");
            return null;
        }

        if (act.WorkflowStatus != ActWorkflowStatus.OnApproval
            || next is not (ActWorkflowStatus.Approved or ActWorkflowStatus.ApprovalRejected or ActWorkflowStatus.NeedsCorrection))
            return Conflict(new { message = CorrectionPending });
        var reviewer = await IndependentReviewerAsync(act, ct);
        if (reviewer == null) return Conflict(new { message = CorrectionPending });
        if (reviewer != User.GetUserId()) return Forbid();
        if (next != ActWorkflowStatus.Approved)
        {
            RecordCorrection(act, "CorrectionReturned", "Корректировка возвращена на доработку.");
            return null;
        }

        var original = await _db.Acts.AsNoTracking().SingleOrDefaultAsync(a => a.Id == originalId, ct);
        if (original == null || original.Status == ActStatus.Terminated || original.OriginalActId.HasValue
            || original.InvoiceId != act.InvoiceId || original.ClientId != act.ClientId || original.LegalEntityId != act.LegalEntityId
            || original.SellerCompanyId != act.SellerCompanyId || original.SellerBranchId != act.SellerBranchId
            || original.SellerSnapshotJson != act.SellerSnapshotJson || string.IsNullOrWhiteSpace(act.SellerSnapshotJson)
            || await HasTerminationRemainderBasisAsync(originalId, ct))
            return Conflict(new { message = "Исходный акт изменился или недоступен для корректировки." });

        if (!await CanCopyIssuedSellerAsync(original, ct)) return Conflict(new { message = CorrectionSellerUnavailable });
        if (act.InvoiceId.HasValue && (act.Invoice is null || !await CheckReplacementLinesAsync(act, original, ct)))
            return Conflict(new { message = "Состав счёта или остаток услуг изменился. Проверьте позиции корректировки." });

        RecordCorrection(act, InvoiceActQueryExtensions.CorrectionApproved, "Корректировка согласована и заменяет предыдущую версию.");
        return null;
    }

    private async Task<bool> CanRestorePreviousVersionAsync(Act correction, int originalId, CancellationToken ct)
    {
        if (!correction.InvoiceId.HasValue) return true;

        // The same invoice and original are locked for both approval and cancellation.
        // Only withdrawing the current version changes the occupied quantities.
        var family = _db.Acts.AsNoTracking()
            .Where(a => a.Id == originalId && a.InvoiceId == correction.InvoiceId && a.Status != ActStatus.Terminated);
        if (await family.EffectiveActIds(_db).SingleOrDefaultAsync(ct) != correction.Id) return true;

        var previousId = await family.EffectiveActIds(_db, correction.Id).SingleAsync(ct);
        var previous = await _db.Acts.AsNoTracking()
            .Include(a => a.Invoice)
            .Include(a => a.LineItems)
            .SingleAsync(a => a.Id == previousId, ct);
        var original = previousId == originalId ? previous : await family.SingleAsync(ct);
        return previous.Invoice != null && await CheckReplacementLinesAsync(previous, original, ct);
    }

    private async Task<bool> CheckReplacementLinesAsync(Act act, Act original, CancellationToken ct)
    {
        if (original.CreationMode == ActCreationMode.Manual && act.CreationMode == ActCreationMode.Manual
            && !await _db.Set<ActLineItem>().AnyAsync(x => x.ActId == original.Id && x.InvoiceLineItemId.HasValue, ct))
            return true;

        var request = new UpsertActRequest
        {
            InvoiceId = act.InvoiceId,
            CreationMode = ActCreationMode.Partial,
            LineItems = act.LineItems.Select(x => new ActLineItemRequest { SourceKey = x.SourceKey, Quantity = x.Quantity }).ToList(),
        };
        var available = await ResolveActLineItemsAsync(act.Invoice, request, act, ct);
        var saved = act.LineItems.Select(x => new ActLineItemDraft(x.InvoiceLineItemId, x.SourceKey, x.SourceSortOrder,
            x.Name, x.Quantity, x.Unit, x.Price, x.VatRate));
        return available.Error == null && available.Amount == act.Amount
            && saved.OrderBy(x => x.SourceKey, StringComparer.Ordinal)
                .SequenceEqual(available.LineItems.OrderBy(x => x.SourceKey, StringComparer.Ordinal));
    }
}
