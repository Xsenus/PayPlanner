using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;

namespace PayPlanner.Api.Services.Clients;

internal static class TerminationRefundPolicy
{
    public static IQueryable<User> Accountants(PaymentContext db, int companyId)
        => db.Users.AsNoTracking().Where(user => user.IsActive && user.IsApproved && user.Role != null
            && (user.Role.Name.ToLower() == "admin" || user.IsEmployee
                && user.CompanyAccesses.Any(link => link.LegalEntityId == companyId)
                && user.Role.Permissions.Any(item => item.Section == RolePermissionCatalog.Tasks && item.CanView && item.CanEdit)
                && user.Role.Permissions.Any(item => item.Section == RolePermissionCatalog.Payments && item.CanView && item.CanEdit)
                && user.Role.Permissions.Any(item => item.Section == RolePermissionCatalog.Accounts && item.CanView)
                && user.Role.Permissions.Any(item => item.Section == RolePermissionCatalog.Cases && item.CanView
                    && item.ViewScope == DataVisibilityScope.All)));
}
