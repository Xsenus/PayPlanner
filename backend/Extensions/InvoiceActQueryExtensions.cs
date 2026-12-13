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
