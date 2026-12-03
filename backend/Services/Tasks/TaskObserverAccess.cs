using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;

namespace PayPlanner.Api.Services.Tasks;

internal sealed record TaskObserverScope(
    int? SalesRequestId,
    int? ClientId,
    int? LegalEntityId,
    int? CaseId,
    int? ContractId,
    int? InvoiceId,
    int[] AccessParticipantIds);

internal static class TaskObserverAccess
{
    internal static int[] AccessParticipants(TaskJournalItem task)
        => task.Participants.Where(item => !item.IsObserverSubscription).Select(item => item.UserId)
            .Append(task.AuthorUserId).Append(task.AssigneeUserId).OfType<int>().Distinct().ToArray();

    internal static TaskObserverScope ScopeOf(TaskJournalItem task)
        => new(task.SalesRequestId, task.ClientId, task.LegalEntityId, task.ClientCaseId,
            task.BillingContractId, task.BillingInvoiceId, AccessParticipants(task));

    internal static bool ReliesOnSubscription(TaskJournalItem task, int userId)
        => task.AuthorUserId != userId && task.AssigneeUserId != userId
            && task.Participants.Any(item => item.UserId == userId && item.IsObserverSubscription)
            && !task.Participants.Any(item => item.UserId == userId && !item.IsObserverSubscription);

    internal static async Task<bool> CanDeliverAsync(PaymentContext db, int taskId, int userId, CancellationToken ct)
    {
        var task = await db.TaskJournalItems.AsNoTracking().Include(item => item.Participants)
            .SingleOrDefaultAsync(item => item.Id == taskId, ct);
        if (task is null || !task.Participants.Any(item => item.UserId == userId && item.IsObserverSubscription))
            return false;

        return (await EligibleAsync(db, ScopeOf(task), [userId], ct)).Contains(userId);
    }

    internal static async Task<HashSet<int>> EligibleAsync(
        PaymentContext db, TaskObserverScope scope, IEnumerable<int> userIds, CancellationToken ct)
    {
        var candidates = userIds.Distinct().ToArray();
        if (candidates.Length == 0) return [];

        var liveUsers = db.Users.AsNoTracking().Where(user => candidates.Contains(user.Id) && user.IsActive && user.IsApproved);
        if (scope.SalesRequestId is int requestId) liveUsers = liveUsers.WithSalesRequestAccess(requestId, db);
        var liveIds = await liveUsers.Select(user => user.Id).ToArrayAsync(ct);
        var taskAccess = await db.ResolveDataVisibilitiesForUsersAsync(liveIds, RolePermissionCatalog.Tasks, ct, requireExplicitView: true);
        var eligible = taskAccess.Where(entry => entry.Value is { } access
                && (access.SeesAll || scope.AccessParticipantIds.Any(access.CanSeeUser)))
            .Select(entry => entry.Key).ToHashSet();

        if (scope.ClientId is int clientId)
            await FilterLinkedAsync(RolePermissionCatalog.Clients,
                access => db.Clients.Where(item => item.Id == clientId).ApplyClientVisibility(access));
        if (scope.LegalEntityId is int legalId)
            await FilterLinkedAsync(RolePermissionCatalog.LegalEntities,
                access => db.LegalEntities.Where(item => item.Id == legalId).ApplyLegalEntityVisibility(access));
        if (scope.CaseId is int caseId)
            await FilterLinkedAsync(RolePermissionCatalog.Cases,
                access => db.ClientCases.Where(item => item.Id == caseId).ApplyClientCaseVisibility(access));
        if (scope.ContractId is int contractId)
            await FilterLinkedAsync(RolePermissionCatalog.Contracts,
                access => db.Contracts.Where(item => item.Id == contractId).ApplyContractVisibility(access));
        if (scope.InvoiceId is int invoiceId)
            await FilterLinkedAsync(RolePermissionCatalog.Accounts,
                access => db.Payments.ApplyPaymentVisibility(access).ApplyUnambiguousInvoiceLinks()
                    .ApplyInvoiceRepresentativeFilter(db.Payments).Where(item => item.Id == invoiceId));
        return eligible;

        async Task FilterLinkedAsync<TEntity>(
            string section, Func<DataVisibilityAccess, IQueryable<TEntity>> visible) where TEntity : class
        {
            if (eligible.Count == 0) return;
            var scopes = await db.ResolveDataVisibilitiesForUsersAsync(eligible, section, ct, requireExplicitView: true);
            eligible.RemoveWhere(id => scopes[id] is null);
            // A department or all-users scope needs a single object query even if several candidates share it.
            foreach (var group in scopes.Where(entry => entry.Value is not null).GroupBy(entry => ScopeKey(entry.Value!)))
                if (!await visible(group.First().Value!).AnyAsync(ct))
                    foreach (var entry in group) eligible.Remove(entry.Key);
        }
    }

    private static string ScopeKey(DataVisibilityAccess access)
        => access.SeesAll ? "*" : string.Join(",", access.VisibleUserIds.Order());
}
