using System.Security.Claims;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;

namespace PayPlanner.Api.Services.Tasks;

internal static class TaskInvoiceScope
{
    internal const string Setting = "tasks.allowActualInvoicesWithoutCase";
    internal const string Mismatch = "Для счёта без дела нужны задачи одного контрагента по одному действующему договору с оплатой по факту. Проверьте договор, состав счёта и настройку журнала.";

    // A missing setting is the release default. A malformed override never grants access.
    internal static bool Enabled(string? value) => value is null || bool.TryParse(value, out var enabled) && enabled;

    internal static async Task<DateTime> TodayAsync(PaymentContext db, ClaimsPrincipal user, CancellationToken ct)
    {
        var zone = await CalendarTimeZoneHelper.ResolveUserTimeZoneAsync(db, user.GetUserId(), ct);
        // Contract dates are calendar values stored at UTC midnight, not local instants.
        return DateTime.SpecifyKind(CalendarTimeZoneHelper.ToUserLocal(DateTime.UtcNow, zone).Date, DateTimeKind.Utc);
    }

    internal static async Task<bool> CanEditTasksAsync(PaymentContext db, ClaimsPrincipal user,
        int[] ids, CancellationToken ct)
    {
        if (ids.Length is 0 or > 500 || user.GetUserId() is not int actor) return false;
        var visibility = await db.ResolveDataVisibilityAsync(user, RolePermissionCatalog.Tasks, ct);
        if (visibility is null) return false;
        var permission = await db.GetUserSectionPermissionAsync(actor, RolePermissionCatalog.Tasks, ct);
        var restrict = await TaskModificationPolicy.RestrictExecutorAsync(db, ct);
        var visible = await db.TaskJournalItems.AsNoTracking().ApplyTaskVisibility(visibility, db)
            .Where(t => ids.Contains(t.Id)).Include(t => t.Participants).ToArrayAsync(ct);
        return visible.Length == ids.Length && visible.All(task => TaskModificationPolicy.Allows(task,
            actor, visibility.IsAdmin, permission?.CanEdit == true, permission?.CanEditOthers == true, restrict));
    }

    internal static async Task<HashSet<int>> MatchingTasksAsync(PaymentContext db, ClaimsPrincipal user,
        int[] ids, bool actualOnly, CancellationToken ct, bool withCase = false)
    {
        if (ids.Length == 0) return [];
        var visibility = await db.ResolveDataVisibilityAsync(user, RolePermissionCatalog.Contracts, ct);
        if (visibility is null) return [];
        var today = await TodayAsync(db, user, ct);
        var contracts = db.Contracts.AsNoTracking().ApplyContractVisibility(visibility)
            .Where(c => c.Status == ContractStatus.Concluded && !c.CancelledAt.HasValue && !c.TerminationDate.HasValue
                && c.Date.Date <= today && (!c.StartDate.HasValue || c.StartDate.Value.Date <= today)
                && (!c.ValidUntil.HasValue || c.ValidUntil.Value.Date >= today));
        var tasks = db.TaskJournalItems.AsNoTracking().Where(t => ids.Contains(t.Id) && t.ClientCaseId.HasValue == withCase
            && t.BillingContractId.HasValue && (t.BillingModeSnapshot == ContractBillingMode.Actual
                || !actualOnly && t.BillingModeSnapshot == ContractBillingMode.Fixed)
            && contracts.Any(c => c.Id == t.BillingContractId && c.BillingMode == t.BillingModeSnapshot
                && (t.ClientId.HasValue && !t.LegalEntityId.HasValue && c.ClientContracts.Any(l => l.ClientId == t.ClientId)
                    && db.Clients.Any(owner => owner.Id == t.ClientId)
                    || t.LegalEntityId.HasValue && !t.ClientId.HasValue && c.LegalEntityContracts.Any(l => l.LegalEntityId == t.LegalEntityId)
                    && db.LegalEntities.Any(owner => owner.Id == t.LegalEntityId))));
        return (await tasks.Select(t => t.Id).ToArrayAsync(ct)).ToHashSet();
    }

    internal static async Task<bool> CanInvoiceAsync(PaymentContext db, ClaimsPrincipal user,
        IReadOnlyCollection<TaskJournalItem> tasks, int? contractId, CancellationToken ct, bool withCase = false)
    {
        if (contractId is not > 0 || tasks.Count is 0 or > 500
            || tasks.Select(t => (t.ClientId, t.LegalEntityId)).Distinct().Count() != 1 || tasks.Any(t => t.ClientCaseId.HasValue != withCase
            || t.BillingContractId != contractId || t.BillingModeSnapshot != ContractBillingMode.Actual
            || t.ClientBillingClassification != TaskClientBillingClassification.Billable || t.BillingInvoiceId.HasValue
            || t.Status == "cancelled")) return false;
        if (!withCase)
        {
            var value = await db.SystemSettings.AsNoTracking().Where(row => row.Key == Setting)
                .Select(row => row.Value).SingleOrDefaultAsync(ct);
            if (!Enabled(value)) return false;
        }
        var ids = tasks.Select(t => t.Id).ToArray();
        var matches = await MatchingTasksAsync(db, user, ids, true, ct, withCase);
        return matches.Count == ids.Length;
    }
}
