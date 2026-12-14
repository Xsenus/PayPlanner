using Microsoft.AspNetCore.Authentication;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Services.Security;
using System.Security.Claims;

namespace PayPlanner.Api.Services;

public sealed class CurrentUserClaimsTransformation : IClaimsTransformation
{
    private readonly IDbContextFactory<PaymentContext> _dbContextFactory;

    private readonly IHttpContextAccessor? _accessor;
    private readonly TimeProvider _clock;
    public CurrentUserClaimsTransformation(IDbContextFactory<PaymentContext> dbContextFactory,
        IHttpContextAccessor? accessor = null, TimeProvider? clock = null)
    {
        _dbContextFactory = dbContextFactory;
        _accessor = accessor;
        _clock = clock ?? TimeProvider.System;
    }

    public async Task<ClaimsPrincipal> TransformAsync(ClaimsPrincipal principal)
    {
        if (principal.Identity is not ClaimsIdentity identity || !identity.IsAuthenticated)
        {
            return principal;
        }

        var userId = principal.GetUserId();
        if (!userId.HasValue)
        {
            return principal;
        }

        if (!AuthSessionClaims.TryGetTokenVersion(principal, out var tokenVersion))
        {
            return CreateAnonymousPrincipal();
        }

        await using var db = await _dbContextFactory.CreateDbContextAsync();
        var sessionId = AuthSessionClaims.SessionId(principal);
        var claimCount = principal.FindAll(AuthSessionClaims.SessionIdClaimType).Count();
        if (claimCount > 1 || (claimCount == 1 && sessionId is null)) return CreateAnonymousPrincipal();
        var unlock = _accessor?.HttpContext?.GetEndpoint()?.Metadata.GetMetadata<UnlockSessionAttribute>() != null;
        var now = _clock.GetUtcNow().UtcDateTime;
        var snapshot = await db.Users
            .AsNoTracking()
            .Where(user => user.Id == userId.Value)
            .Select(user => new
            {
                user.Email,
                user.FullName,
                user.IsActive,
                user.IsApproved,
                user.AuthTokenVersion,
                SessionActive = sessionId == null
                    ? !db.SecurityPreferences.Any(p => p.UserId == user.Id && p.RequireSession)
                    : db.SecuritySessions.Any(s => s.UserId == user.Id && s.Id == sessionId &&
                        s.TokenVersion == tokenVersion && s.EndedAt == null && s.ExpiresAt > now &&
                        (s.PinUntil == null || s.PinUntil > now) &&
                        (unlock || s.LockedAt == null || s.LockedAt > now)),
                RoleName = user.Role != null ? user.Role.Name : "user",
            })
            .FirstOrDefaultAsync();

        if (snapshot is null
            || !snapshot.SessionActive
            || !snapshot.IsActive
            || !snapshot.IsApproved
            || snapshot.AuthTokenVersion != tokenVersion)
        {
            // A signed JWT must stop granting access as soon as the employee is
            // removed, disabled or loses approval. Returning an anonymous
            // principal signals the JWT validation hook to reject the token with
            // 401 instead of trusting the stale claims until it expires.
            return CreateAnonymousPrincipal();
        }

        ReplaceSingleClaim(identity, ClaimTypes.Email, snapshot.Email);
        ReplaceSingleClaim(identity, ClaimTypes.Name, snapshot.FullName);
        ReplaceSingleClaim(identity, ClaimTypes.Role, snapshot.RoleName);

        return principal;
    }

    /// <summary>Создаёт анонимный principal, который JWT middleware преобразует в 401.</summary>
    private static ClaimsPrincipal CreateAnonymousPrincipal()
        => new(new ClaimsIdentity());

    private static void ReplaceSingleClaim(ClaimsIdentity identity, string claimType, string? value)
    {
        if (string.IsNullOrWhiteSpace(value))
        {
            return;
        }

        var existing = identity.FindAll(claimType).ToList();
        if (existing.Count == 1 && string.Equals(existing[0].Value, value, StringComparison.Ordinal))
        {
            return;
        }

        foreach (var claim in existing)
        {
            identity.RemoveClaim(claim);
        }

        identity.AddClaim(new Claim(claimType, value));
    }
}
