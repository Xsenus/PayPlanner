using System.Security.Claims;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Companies;

namespace PayPlanner.Api.Extensions;

public static class InvoiceActQueryExtensions
{
    internal const string CorrectionApproved = "CorrectionApproved";

    // Each original contributes at most one version. Decisions are serialized on
    // the original row. An edit timestamp or the correction number cannot order approvals.
    internal static IQueryable<int> EffectiveInvoiceActIds(this PaymentContext db, List<int> invoiceIds, int? excludeOriginal = null)
        => db.Acts.AsNoTracking()
            .Where(root => root.InvoiceId.HasValue && invoiceIds.Contains(root.InvoiceId.Value)
                && root.Id != excludeOriginal && root.Status != ActStatus.Terminated)
            .EffectiveActIds(db);

    private static IQueryable<int> WorkflowIds(PaymentContext db)
        => db.ObjectAuditEvents.Where(e => e.ObjectType == "act" && e.Action.StartsWith("Correction")
            && e.Action != "CorrectionCancelled").Select(e => e.ObjectId);

    private static IQueryable<Act> LegacyAccepted(PaymentContext db)
        => db.Acts.Where(c => c.OriginalActId != null &&
            (c.Status == ActStatus.Signed && c.WorkflowStatus == ActWorkflowStatus.Signed
                || c.Status == ActStatus.Created && c.WorkflowStatus == ActWorkflowStatus.Approved
                || c.Status == ActStatus.Transferred && c.WorkflowStatus == ActWorkflowStatus.OnSigning));

    internal static IQueryable<int> EffectiveActIds(this IQueryable<Act> originals, PaymentContext db, int? excludeCorrection = null)
    {
        var approvals = db.ObjectAuditEvents.Where(e => e.ObjectType == "act" && e.Action == CorrectionApproved);
        var workflow = WorkflowIds(db);
        var legacy = LegacyAccepted(db).Select(c => c.Id);
        // A correction that entered the new workflow must have an independent approval.
        var versions = from c in db.Acts
                       where c.OriginalActId != null && c.Id != excludeCorrection && c.Status != ActStatus.Terminated
                           && c.WorkflowStatus != ActWorkflowStatus.Cancelled && c.CancelledAt == null
                       let decision = approvals.Where(e => e.ObjectId == c.Id).Max(e => (int?)e.Id)
                       where decision != null || legacy.Contains(c.Id) && !workflow.Contains(c.Id)
                       select new { Act = c, Decision = decision ?? 0 };

        return originals.Where(root => root.OriginalActId == null)
            .Select(root => versions.Where(v => v.Act.OriginalActId == root.Id && v.Act.InvoiceId == root.InvoiceId)
                .OrderByDescending(v => v.Decision)
                .ThenByDescending(v => v.Act.SignedAt ?? v.Act.SentForSigningAt ?? v.Act.UpdatedAt ?? v.Act.CreatedAt)
                .ThenByDescending(v => v.Act.Id)
                .Select(v => (int?)v.Act.Id).FirstOrDefault() ?? root.Id);
    }

    internal sealed record AcceptedActVersion(Act Act, int DecisionId, DateTime Rank, DateTime Since);
    internal sealed record CancellationSnapshot(int? OriginalActId, int? InvoiceId, DateTime? LegacyRank);

    internal static async Task<CancellationSnapshot> BeforeCancellationAsync(this PaymentContext db, Act act, CancellationToken ct)
    {
        var legacy = await LegacyAccepted(db).AnyAsync(c => c.Id == act.Id, ct);
        return new(act.OriginalActId, act.InvoiceId, legacy ? act.SignedAt ?? act.SentForSigningAt ?? act.UpdatedAt ?? act.CreatedAt : null);
    }

    // One bounded projection for all the revisions in a reconciliation. A cancellation must
    // preserve the order that applied before it overwrote the old workflow and UpdatedAt.
    internal static async Task<List<AcceptedActVersion>> ReadAcceptedActVersionsAsync(this PaymentContext db,
        IReadOnlyDictionary<int, Act> acts, DateTime through, CancellationToken ct)
    {
        var ids = acts.Values.Where(a => a.OriginalActId.HasValue && a.Date <= through).Select(a => a.Id).ToArray();
        if (ids.Length == 0) return [];
        var events = db.ObjectAuditEvents.Where(e => e.ObjectType == "act");
        var approvals = events.Where(e => e.Action == CorrectionApproved && e.CreatedAt <= through);
        var workflow = WorkflowIds(db);
        var legacy = LegacyAccepted(db).Select(c => c.Id);
        var history = await db.Acts.AsNoTracking().Where(c => ids.Contains(c.Id)).Select(c => new
        {
            c.Id,
            Decision = approvals.Where(e => e.ObjectId == c.Id).Max(e => (int?)e.Id),
            Approved = approvals.Where(e => e.ObjectId == c.Id).OrderByDescending(e => e.Id)
                .Select(e => (DateTime?)e.CreatedAt).FirstOrDefault(),
            Modern = workflow.Contains(c.Id),
            Legacy = legacy.Contains(c.Id),
            Snapshot = events.Where(e => e.ObjectId == c.Id && e.Action == "CorrectionCancelled")
                .OrderByDescending(e => e.Id).Select(e => e.MetadataJson).FirstOrDefault(),
        }).ToArrayAsync(ct);

        var result = new List<AcceptedActVersion>();
        foreach (var item in history)
        {
            var act = acts[item.Id];
            if (!act.CancelledAt.HasValue && (act.Status == ActStatus.Terminated || act.WorkflowStatus == ActWorkflowStatus.Cancelled))
                continue;
            if (item.Decision is int decision && item.Approved is DateTime when)
            {
                result.Add(new(act, decision, when, when > act.Date ? when : act.Date));
                continue;
            }
            // Before the approval workflow, a transfer to the customer already counted
            // as issuance. A modern submission can never use this fallback.
            if (item.Modern) continue;
            var rank = item.Legacy ? act.SignedAt ?? act.SentForSigningAt ?? act.UpdatedAt ?? act.CreatedAt : (DateTime?)null;
            if (act.CancelledAt.HasValue)
            {
                if (item.Snapshot is null) rank = act.SignedAt ?? act.SentForSigningAt;
                else if (JsonSerializer.Deserialize<CancellationSnapshot>(item.Snapshot) is { } snapshot
                    && snapshot.OriginalActId == act.OriginalActId && snapshot.InvoiceId == act.InvoiceId)
                    rank = snapshot.LegacyRank;
            }
            if (!rank.HasValue) continue;

            // A later signature changes precedence only from the day it was received.
            // Keep the earlier transfer as a separate milestone for historical balances.
            if (act.SentForSigningAt is DateTime sent && act.SignedAt is DateTime signed && sent < signed && sent <= through)
                result.Add(new(act, 0, sent, sent > act.Date ? sent : act.Date));
            var issuedAt = act.SignedAt ?? act.SentForSigningAt ?? act.Date;
            if (issuedAt <= through)
                result.Add(new(act, 0, rank.Value, issuedAt > act.Date ? issuedAt : act.Date));
        }
        return result;
    }

    // An invoice update cannot be used to infer or change this legacy seller.
    // Protect the link even when the user cannot see the act in their read scope.
    internal static IQueryable<Act> LegacyInvoiceSellerLinks(this IQueryable<Act> acts)
        => acts.Where(act => act.InvoiceId.HasValue && act.Invoice != null
            && act.Invoice.DocumentKind == DocumentKind.Invoice && act.Invoice.Type == PaymentType.Income
            && !act.Invoice.SellerCompanyId.HasValue && !act.Invoice.SellerBranchId.HasValue
            && act.Invoice.SellerSnapshotJson == null && act.Invoice.SellerSnapshotPolicy == null
            && act.SellerCompanyId.HasValue && act.SellerSnapshotJson != null);

    // Read-only enrichment of an already visible page. A legacy outgoing invoice can
    // still use the default seller while its directly linked act has frozen that seller.
    // Keep the ordinary ownership predicate unchanged for links, searches and writes.
    internal static async Task<IQueryable<Act>> InvoiceActsForDisplayAsync(
        this PaymentContext db, ClaimsPrincipal? actor, List<int> visiblePaymentIds, CancellationToken ct)
    {
        var acts = db.Acts.AsNoTracking();
        var strict = acts.ApplyInvoiceActOwnership(db.Payments);
        if (actor?.Identity?.IsAuthenticated != true || visiblePaymentIds.Count == 0) return strict;
        var access = await db.ResolveSectionAccessAsync(actor, RolePermissionCatalog.Acts, ct, requireApprovedUser: true);
        if (access?.Permission?.CanView != true) return strict;

        var legacy = acts.ApplyActVisibility(access.Visibility).LegacyInvoiceSellerLinks()
            .Where(act => act.InvoiceId.HasValue && visiblePaymentIds.Contains(act.InvoiceId.Value)
                && !act.SellerBranchId.HasValue && (act.ClientId.HasValue || act.LegalEntityId.HasValue)
                && act.Invoice != null && act.ClientId == act.Invoice.ClientId && act.LegalEntityId == act.Invoice.LegalEntityId);
        var candidates = await legacy.Select(act => new { act.Id, act.SellerCompanyId, act.SellerSnapshotJson }).ToListAsync(ct);
        if (candidates.Count == 0) return strict;

        var registry = await OwnCompanyRegistry.ReadStateAsync(db, ct);
        if (registry.SelectedDefaultId() is not int sellerId || !HasOnlySeller(registry, sellerId)) return strict;
        var confirmedIds = candidates.Where(act => act.SellerCompanyId == sellerId
                && SellerLegalEntityComposer.ReadMetadata(act.SellerSnapshotJson, out var snapshotId) is { } metadata
                && snapshotId == sellerId && string.IsNullOrWhiteSpace(metadata.BranchName))
            .Select(act => act.Id).ToArray();
        if (confirmedIds.Length == 0) return strict;

        var confirmed = legacy.Where(act =>
            confirmedIds.Contains(act.Id) && act.SellerCompanyId == sellerId
            && db.LegalEntities.Any(company => company.Id == sellerId && company.ProfileStatus == CompanyProfileStatuses.Active));
        return acts.Where(act => strict.Any(item => item.Id == act.Id) || confirmed.Any(item => item.Id == act.Id));
    }

    private static bool HasOnlySeller(OwnCompanyRegistry.State registry, int sellerId)
    {
        if (sellerId <= 0 || !registry.OwnIds().SetEquals([sellerId])) return false;
        foreach (var value in new[] { registry.LegacyId, registry.DefaultId })
        {
            if (!string.IsNullOrWhiteSpace(value) && (!int.TryParse(value, out var id) || id != sellerId)) return false;
        }
        if (string.IsNullOrWhiteSpace(registry.MainIds)) return true;
        try { return JsonSerializer.Deserialize<int[]>(registry.MainIds)?.All(id => id == sellerId) == true; }
        catch (JsonException) { return false; }
    }

    public static IQueryable<Act> ApplyInvoiceActOwnership(this IQueryable<Act> acts, IQueryable<Payment> payments)
        => acts.Where(act => act.InvoiceId.HasValue
            ? act.Invoice != null
                && (!act.ClientId.HasValue || act.ClientId == act.Invoice.ClientId)
                && (!act.LegalEntityId.HasValue || act.LegalEntityId == act.Invoice.LegalEntityId)
                && (!act.SellerCompanyId.HasValue || act.SellerCompanyId == act.Invoice.SellerCompanyId)
                && (!act.SellerBranchId.HasValue || act.SellerBranchId == act.Invoice.SellerBranchId)
            : (act.ClientId.HasValue || act.LegalEntityId.HasValue)
                && payments.Count(document => document.DocumentKind == DocumentKind.Invoice
                    && document.ClientId == act.ClientId && document.LegalEntityId == act.LegalEntityId
                    && (!act.SellerCompanyId.HasValue || act.SellerCompanyId == document.SellerCompanyId)
                    && (!act.SellerBranchId.HasValue || act.SellerBranchId == document.SellerBranchId)
                    && (document.Invoice != null ? document.Invoice.Number : document.Account) == act.InvoiceNumber) == 1);
}
