using PayPlanner.Api.Data;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;

namespace PayPlanner.Api.Services;

internal static class InternalChatAccess
{
    public static IQueryable<InternalChatMember> ActiveAuthorizedMembers(PaymentContext db)
        => db.InternalChatMembers.WhereAuthorizedChatMembership(db);
}
