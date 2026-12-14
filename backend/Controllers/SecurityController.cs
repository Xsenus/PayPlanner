using System.ComponentModel.DataAnnotations;
using System.Security.Claims;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Security;
using QRCoder;

namespace PayPlanner.Api.Controllers;

[ApiController, Route("api/security"), Authorize, ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
public sealed partial class SecurityController : ControllerBase
{
    private readonly PaymentContext _db;
    private readonly SessionSecurityService _security;
    private readonly TotpService _totp;
    private readonly TimeProvider _clock;
    private int ActorId => int.TryParse(User.FindFirstValue(ClaimTypes.NameIdentifier), out var id) ? id : 0;
    private bool IsAdmin => User.IsInRole("admin");
    private DateTime Now => _clock.GetUtcNow().UtcDateTime;
    private static readonly PasswordHasher<SecurityPreference> Pins = new();

    public SecurityController(PaymentContext db, SessionSecurityService security, TotpService totp, TimeProvider clock)
        => (_db, _security, _totp, _clock) = (db, security, totp, clock);

    public sealed record Personal(int IdleMinutes, bool DailyReauth, bool NotifyNewDevice,
        bool NotifySwitch, bool TrustedOnly, bool SingleSession, bool RestrictHours, int AccessStart, int AccessEnd);
    public sealed record General(int RetentionDays, int WorkStart, int WorkEnd, bool AlertAdmins);
    public sealed record Rules(bool RequireTotp, bool TrustedOnly, bool SingleSession);
    public sealed record DeviceEdit(int UserId, string Name, bool Trusted, bool Blocked);
    public sealed record Review(string? Comment, bool Mute);
    public sealed record PinRequest(string? Pin);
    public sealed record CodeRequest(string Code);
    public sealed record Verification(string Challenge, string Code);

    private IActionResult Error(string detail, int status = 400) => Problem(detail: detail, statusCode: status);
    private IActionResult Reauthenticate() => Error("Для этого действия войдите заново. Подтверждение действует 15 минут.", 403);

    private Task<SecuritySession?> Current(CancellationToken ct)
    {
        var now = Now;
        var id = _security.CurrentId;
        var actor = ActorId;
        if (!AuthSessionClaims.TryGetTokenVersion(User, out var version)) return Task.FromResult<SecuritySession?>(null);
        return _db.SecuritySessions.FirstOrDefaultAsync(s => s.Id == id && s.UserId == actor &&
            s.EndedAt == null && s.ExpiresAt > now && (s.PinUntil == null || s.PinUntil > now) &&
            s.TokenVersion == version && _db.Users.Any(u => u.Id == actor && u.IsActive && u.IsApproved &&
                u.AuthTokenVersion == version), ct);
    }

    private bool IsFresh(SecuritySession? s) => s is { FreshLogin: true } && s.StartedAt > Now.AddMinutes(-15)
        && s.DeviceId == _security.Device(false) && (s.LockedAt == null || s.LockedAt > Now);

    private void Track(SecurityPreference prefs)
    {
        if (_db.Entry(prefs).State == EntityState.Detached) _db.SecurityPreferences.Add(prefs);
    }

    private async Task<object> State(SecuritySession? session, SecurityPreference prefs, TimeZoneInfo zone, CancellationToken ct)
    {
        var policy = await _security.Policy(ct);
        return new
        {
            UserId = ActorId,
            Admin = IsAdmin,
            prefs.IdleMinutes,
            prefs.DailyReauth,
            prefs.NotifyNewDevice,
            prefs.NotifySwitch,
            prefs.TrustedOnly,
            prefs.SingleSession,
            prefs.EnforcedTotp,
            prefs.EnforcedSingleSession,
            prefs.EnforcedTrustedOnly,
            prefs.RestrictHours,
            prefs.AccessStart,
            prefs.AccessEnd,
            TimeZone = zone.Id,
            TotpEnabled = await _totp.IsEnabledAsync(ActorId, ct),
            PinEnabled = prefs.PinHash != null,
            CurrentDeviceId = session?.DeviceId,
            CurrentSessionId = session?.Id,
            LockedAt = SecurityUtc(session?.LockedAt),
            PinUntil = SecurityUtc(session?.PinUntil),
            HoursEndAt = SecurityUtc(SessionSecurityService.HoursEnd(prefs, Now, zone)),
            policy.RetentionDays,
            policy.WorkStart,
            policy.WorkEnd,
            policy.AlertAdmins
        };
    }

    [HttpGet("me")]
    public async Task<IActionResult> Me(CancellationToken ct)
    {
        if (ActorId <= 0) return Unauthorized();
        var session = await Current(ct);
        if (_security.CurrentId != null && (session == null || session.LockedAt <= Now)) return Unauthorized();
        var prefs = await _security.Preferences(ActorId, ct);
        var zone = await CalendarTimeZoneHelper.ResolveUserTimeZoneAsync(_db, ActorId, ct);
        return Ok(await State(session, prefs, zone, ct));
    }

    [HttpPut("me")]
    public async Task<IActionResult> Configure(Personal input, CancellationToken ct)
    {
        if (input.IdleMinutes is < 0 or > 1440 || input.AccessStart < 0 || input.AccessEnd > 24 || input.AccessStart >= input.AccessEnd)
            return Error("Проверьте время блокировки и интервал доступа.");
        await using var tx = await _db.Database.BeginTransactionAsync(ct);
        if (!await _security.LockUser(ActorId, ct)) return Unauthorized();
        var session = await Current(ct);
        if (session == null || session.LockedAt <= Now) return Unauthorized();
        var prefs = await _security.Preferences(ActorId, ct);
        var zone = await CalendarTimeZoneHelper.ResolveUserTimeZoneAsync(_db, ActorId, ct);
        if ((prefs.TrustedOnly != input.TrustedOnly || prefs.SingleSession != input.SingleSession) && !IsFresh(session))
            return Reauthenticate();
        if (input.TrustedOnly && !await _db.SecurityDevices.AnyAsync(x => x.UserId == ActorId &&
            x.DeviceId == session.DeviceId && x.Trusted && !x.Blocked, ct))
            return Error("Сначала отметьте этот браузер как доверенный.");
        var scheduleChanged = prefs.IdleMinutes != input.IdleMinutes || prefs.DailyReauth != input.DailyReauth ||
            prefs.RestrictHours != input.RestrictHours || prefs.AccessStart != input.AccessStart || prefs.AccessEnd != input.AccessEnd;
        prefs.RestrictHours = input.RestrictHours;
        prefs.AccessStart = input.AccessStart;
        prefs.AccessEnd = input.AccessEnd;
        if (!SessionSecurityService.Allowed(prefs, Now, zone))
            return Error("Текущее время вне заданного интервала. Выберите доступный интервал.");
        prefs.IdleMinutes = input.IdleMinutes;
        prefs.DailyReauth = input.DailyReauth;
        prefs.NotifyNewDevice = input.NotifyNewDevice;
        prefs.NotifySwitch = input.NotifySwitch;
        prefs.TrustedOnly = input.TrustedOnly;
        prefs.SingleSession = input.SingleSession;
        prefs.RequireSession = true;
        Track(prefs);
        if (input.SingleSession || prefs.EnforcedSingleSession || input.TrustedOnly || scheduleChanged)
            await _security.EndOthers(ActorId, session.Id, "policy", ct);
        session.LastSeenAt = Now;
        SessionSecurityService.Schedule(session, prefs, zone);
        if (session.LockedAt <= Now) return Reauthenticate();
        _security.Record(ActorId, "policy", "Обновлены личные правила", session);
        await _db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return Ok(await State(session, prefs, zone, ct));
    }

    [HttpPost("activity")]
    public async Task<IActionResult> Activity(CancellationToken ct)
    {
        var now = Now;
        var session = await Current(ct);
        if (session == null || session.LockedAt <= now) return Unauthorized();
        var prefs = await _security.Preferences(ActorId, ct);
        var zone = await CalendarTimeZoneHelper.ResolveUserTimeZoneAsync(_db, ActorId, ct);
        if (!SessionSecurityService.Allowed(prefs, now, zone)) return Unauthorized();
        var previous = session.LastSeenAt;
        session.LastSeenAt = now;
        SessionSecurityService.Schedule(session, prefs, zone);
        var deadline = session.LockedAt;
        var cutoff = session.PinUntil;
        if (deadline <= now) return Unauthorized();
        // Do not extend a lock which expired or was revoked while processing this request.
        var written = await _db.SecuritySessions.Where(s => s.Id == session.Id && s.EndedAt == null &&
                s.ExpiresAt > now && (s.LockedAt == null || s.LockedAt > now) && s.LastSeenAt == previous)
            .ExecuteUpdateAsync(u => u.SetProperty(s => s.LastSeenAt, now).SetProperty(s => s.LockedAt, deadline)
                .SetProperty(s => s.PinUntil, cutoff), ct);
        if (written == 0)
        {
            await _db.Entry(session).ReloadAsync(ct);
            if (_db.Entry(session).State == EntityState.Detached || session.EndedAt != null ||
                session.ExpiresAt <= now || session.LockedAt <= now) return Unauthorized();
        }
        return Ok(new
        {
            UserId = ActorId,
            CurrentSessionId = session.Id,
            LockedAt = SecurityUtc(session.LockedAt),
            PinUntil = SecurityUtc(session.PinUntil),
            PinEnabled = prefs.PinHash != null,
            prefs.DailyReauth,
            prefs.IdleMinutes,
            HoursEndAt = SecurityUtc(SessionSecurityService.HoursEnd(prefs, now, zone))
        });
    }

    [HttpPost("pin"), RequestSizeLimit(1024)]
    public async Task<IActionResult> ChangePin(PinRequest input, CancellationToken ct)
    {
        if (input.Pin == null || (input.Pin.Length != 0 && !ValidPin(input.Pin)))
            return Error("Введите от 6 до 12 цифр.");
        await using var tx = await _db.Database.BeginTransactionAsync(ct);
        if (!await _security.LockUser(ActorId, ct)) return Unauthorized();
        var session = await Current(ct);
        if (!IsFresh(session)) return Reauthenticate();
        var prefs = await _security.Preferences(ActorId, ct);
        prefs.PinHash = input.Pin.Length == 0 ? null : Pins.HashPassword(prefs, input.Pin);
        prefs.PinBlockedUntil = null;
        prefs.PinFailures = 0;
        prefs.RequireSession = true;
        Track(prefs);
        _security.Record(ActorId, "policy", prefs.PinHash == null ? "PIN отключён" : "PIN обновлён", session);
        await _db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return NoContent();
    }

    private static bool ValidPin(string? pin) => pin is { Length: >= 6 and <= 12 } && pin.All(char.IsAsciiDigit);

    [HttpPost("unlock"), UnlockSession, RequestSizeLimit(1024), EnableRateLimiting(AuthRateLimitPolicies.LoginPolicy)]
    public async Task<IActionResult> Unlock(PinRequest input, CancellationToken ct)
    {
        await using var tx = await _db.Database.BeginTransactionAsync(ct);
        if (!await _security.LockUser(ActorId, ct)) return Unauthorized();
        var s = await Current(ct);
        var prefs = await _security.Preferences(ActorId, ct);
        var now = Now;
        var zone = await CalendarTimeZoneHelper.ResolveUserTimeZoneAsync(_db, ActorId, ct);
        if (s == null || s.DeviceId != _security.Device(false) || s.LockedAt == null || s.LockedAt > now ||
            s.PinUntil <= now || prefs.PinHash == null || prefs.IdleMinutes <= 0 || !SessionSecurityService.Allowed(prefs, now, zone))
            return Unauthorized();
        if (prefs.PinBlockedUntil > now) return Error("Слишком много попыток. Войдите заново.", 429);
        if (!ValidPin(input.Pin) || Pins.VerifyHashedPassword(prefs, prefs.PinHash, input.Pin!) == PasswordVerificationResult.Failed)
        {
            prefs.PinFailures++;
            var limited = prefs.PinFailures >= 5;
            if (limited)
            {
                prefs.PinBlockedUntil = now.AddMinutes(15);
                prefs.PinFailures = 0;
            }
            _security.Record(ActorId, "failed", "Не удалось разблокировать по PIN", s, limited);
            await _db.SaveChangesAsync(ct);
            await tx.CommitAsync(ct);
            return limited ? Error("Слишком много попыток. Войдите заново.", 429) : Error("Неверный PIN.");
        }
        prefs.PinFailures = 0;
        prefs.PinBlockedUntil = null;
        s.LastSeenAt = now;
        SessionSecurityService.Schedule(s, prefs, zone);
        if (s.LockedAt <= now) return Unauthorized();
        _security.Record(ActorId, "unlock", "Экран разблокирован по PIN", s);
        await _db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return Ok(await State(s, prefs, zone, ct));
    }
}
