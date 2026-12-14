using System.Security.Claims;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;

namespace PayPlanner.Api.Services.Security;

// Group membership outlives the HTTP handshake. A private message must resolve
// the currently authorized groups again, even when a socket has stayed open.
internal static class RealtimeSessionGroups
{
    internal readonly record struct Membership(int UserId, string Group);

    internal static string Name(int userId, int version, string? sessionId)
        => FormattableString.Invariant($"private:user:{userId}:version:{version}:")
            + (sessionId == null ? "legacy" : "sid:" + sessionId);

    internal static async Task<Membership?> ConnectionAsync(PaymentContext db, ClaimsPrincipal? user,
        bool notes, DateTime now, CancellationToken ct)
    {
        if (user?.Identity?.IsAuthenticated != true
            || user.FindAll(ClaimTypes.NameIdentifier).Count() != 1
            || !int.TryParse(user.FindFirstValue(ClaimTypes.NameIdentifier), out var userId) || userId <= 0
            || !AuthSessionClaims.TryGetTokenVersion(user, out var version))
            return null;

        var sessionId = AuthSessionClaims.SessionId(user);
        if (user.FindAll(AuthSessionClaims.SessionIdClaimType).Count() != (sessionId == null ? 0 : 1))
            return null;
        var recipients = db.Users.Where(u => u.Id == userId && u.AuthTokenVersion == version);
        if (notes)
            recipients = recipients.Where(u => u.Role != null && (u.Role.Name == "admin" ||
                u.Role.Permissions.Any(p => p.Section == RolePermissionCatalog.Notes && p.CanView)));

        var group = Name(userId, version, sessionId);
        var allowed = await ForRecipientsAsync(db, recipients, now, ct);
        return allowed.Contains(group, StringComparer.Ordinal) ? new Membership(userId, group) : null;
    }

    internal static async Task<string[]> ForRecipientsAsync(PaymentContext db, IQueryable<User> recipients,
        DateTime now, CancellationToken ct)
    {
        var users = recipients.AsNoTracking().Where(u => u.IsActive && u.IsApproved);
        var sessions = db.SecuritySessions.AsNoTracking().Where(s => s.EndedAt == null && s.ExpiresAt > now
            && (s.LockedAt == null || s.LockedAt > now) && (s.PinUntil == null || s.PinUntil > now));
        var current = from u in users
                      join s in sessions on new { UserId = u.Id, Version = u.AuthTokenVersion }
                          equals new { s.UserId, Version = s.TokenVersion }
                      select new { u.Id, u.AuthTokenVersion, SessionId = (string?)s.Id };
        var legacy = users.Where(u => !db.SecurityPreferences.Any(p => p.UserId == u.Id && p.RequireSession))
            .Select(u => new { u.Id, u.AuthTokenVersion, SessionId = (string?)null });
        var targets = await current.Concat(legacy).ToListAsync(ct);
        return targets.Select(target => Name(target.Id, target.AuthTokenVersion, target.SessionId)).ToArray();
    }
}
