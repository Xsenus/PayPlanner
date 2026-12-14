using System.Security.Cryptography;
using System.Text;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;

namespace PayPlanner.Api.Services.Security;

public sealed class SignInDeniedException(string detail) : Exception(detail);
public sealed record SessionGrant(string? SessionId, string? Challenge = null);

/// <summary>Only an unexpired idle lock may reach this endpoint. Other claims checks still apply.</summary>
[AttributeUsage(AttributeTargets.Method)]
public sealed class UnlockSessionAttribute : Attribute;

public sealed class SessionSecurityService(
    PaymentContext db, IHttpContextAccessor accessor, TotpService totp, TimeProvider clock)
{
    private HttpContext Http => accessor.HttpContext ?? throw new InvalidOperationException("HTTP context required");
    private DateTime Now => clock.GetUtcNow().UtcDateTime;
    public string? CurrentId => AuthSessionClaims.SessionId(accessor.HttpContext?.User);
    private static readonly object DeviceCache = new();
    private static string Digest(string input) => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(input)));

    // A random possession cookie, never IP or UA, identifies a browser. It cannot authorize a request.
    public string? Device(bool create)
    {
        if (Http.Items[DeviceCache] is string cached) return cached;
        var secure = Http.Request.IsHttps;
        var name = secure ? "__Host-pp-device" : "pp-device";
        if (!Http.Request.Cookies.TryGetValue(name, out var raw) || raw.Length != 64 || !raw.All(char.IsAsciiHexDigit))
        {
            if (!create) return null;
            raw = RandomNumberGenerator.GetHexString(64);
            Http.Response.Cookies.Append(name, raw, new CookieOptions
            {
                Secure = secure,
                HttpOnly = true,
                SameSite = SameSiteMode.Lax,
                Path = "/",
                IsEssential = true,
                MaxAge = TimeSpan.FromDays(365)
            });
        }
        var id = Digest(raw);
        Http.Items[DeviceCache] = id;
        return id;
    }

    private string? Address => Http.Connection.RemoteIpAddress?.ToString();

    private string Browser
    {
        get
        {
            var ua = Http.Request.Headers.UserAgent.ToString();
            var os = ua.Contains("Android") ? "Android" : ua.Contains("iPhone") || ua.Contains("iPad") ? "iOS"
                : ua.Contains("Windows") ? "Windows" : ua.Contains("Macintosh") ? "macOS" : ua.Contains("Linux") ? "Linux" : "ОС неизвестна";
            var app = ua.Contains("Edg/") ? "Edge" : ua.Contains("YaBrowser") ? "Яндекс Браузер" : ua.Contains("Firefox") ? "Firefox"
                : ua.Contains("Chrome/") ? "Chrome" : ua.Contains("Safari/") ? "Safari" : "Браузер";
            return $"{app} · {os}";
        }
    }

    public SecurityEvent Record(int? userId, string kind, string detail, SecuritySession? session = null,
        bool alert = false, string? deviceId = null, bool administrative = false)
    {
        var evt = new SecurityEvent
        {
            At = Now,
            UserId = userId,
            Kind = kind,
            Detail = detail,
            Alert = alert,
            // The administrator has a separate actor event. Never copy their browser or IP into the target's journal.
            DeviceId = deviceId ?? session?.DeviceId ?? (administrative ? null : Device(false)),
            SessionId = session?.Id,
            Ip = administrative ? null : Address,
            Browser = administrative ? null : Browser
        };
        db.SecurityEvents.Add(evt);
        return evt;
    }

    public async Task<SecurityPreference> Preferences(int id, CancellationToken ct)
        => await db.SecurityPreferences.FindAsync([id], ct) ?? new SecurityPreference { UserId = id };

    public async Task<SecurityPolicy> Policy(CancellationToken ct)
        => await db.SecurityPolicies.FindAsync([1], ct) ?? new SecurityPolicy();

    public Task<bool> LockUser(int id, CancellationToken ct, int? version = null)
        => LockAccount(db, id, ct, version);

    internal static async Task<bool> LockAccount(PaymentContext db, int id, CancellationToken ct, int? version = null)
    {
        // Serialize account transitions against logout, policy edits and concurrent logins.
        var users = db.Users.Where(u => u.Id == id);
        if (version.HasValue)
            users = users.Where(u => u.IsActive && u.IsApproved && u.AuthTokenVersion == version.Value);
        return await users.ExecuteUpdateAsync(updates => updates.SetProperty(u => u.LastLoginAt, u => u.LastLoginAt), ct) == 1;
    }

    public async Task Failed(int? id, string reason, CancellationToken ct)
    {
        var device = Device(true);
        var recent = Now.AddMinutes(-10);
        var failures = db.SecurityEvents.AsNoTracking().Where(x => x.Kind == "failed" && x.At >= recent);
        var attempts = await (id.HasValue ? failures.Where(x => x.UserId == id)
            : failures.Where(x => x.DeviceId == device)).OrderByDescending(x => x.At).Take(4).CountAsync(ct);
        var entry = Record(id, "failed", reason, alert: attempts >= 4);
        if (entry.Alert)
            await SecurityAlerts.QueueAsync(db, entry, id.HasValue ? await Preferences(id.Value, ct) : new(), await Policy(ct), ct);
        await db.SaveChangesAsync(ct);
    }

    public static bool Allowed(SecurityPreference prefs, DateTime now, TimeZoneInfo zone)
    {
        if (!prefs.RestrictHours) return true;
        var hour = CalendarTimeZoneHelper.ToUserLocal(now, zone).Hour;
        return hour >= prefs.AccessStart && hour < prefs.AccessEnd;
    }

    public static DateTime? HoursEnd(SecurityPreference prefs, DateTime now, TimeZoneInfo zone)
        => prefs.RestrictHours ? CalendarTimeZoneHelper.FromUserLocalToUtc(
            CalendarTimeZoneHelper.ToUserLocal(now, zone).Date.AddHours(prefs.AccessEnd), zone) : null;

    public static void Schedule(SecuritySession s, SecurityPreference prefs, TimeZoneInfo zone)
    {
        var end = HoursEnd(prefs, s.StartedAt, zone);
        if (prefs.DailyReauth)
        {
            var midnight = CalendarTimeZoneHelper.FromUserLocalToUtc(
                CalendarTimeZoneHelper.ToUserLocal(s.StartedAt, zone).Date.AddDays(1), zone);
            if (end is null || midnight < end) end = midnight;
        }
        s.PinUntil = end;
        s.LockedAt = end;
        if (prefs.IdleMinutes > 0)
        {
            var idle = s.LastSeenAt.AddMinutes(prefs.IdleMinutes);
            if (end is null || idle < end) s.LockedAt = idle;
        }
    }

    public Task<int> EndOthers(int userId, string? keepId, string reason, CancellationToken ct, string? device = null)
        => EndSessions(db, userId, keepId, reason, Now, ct, device);

    internal static Task<int> EndSessions(PaymentContext db, int userId, string? keepId, string reason,
        DateTime now, CancellationToken ct, string? device = null)
    {
        var rows = db.SecuritySessions.Where(s => s.UserId == userId && s.EndedAt == null && s.Id != keepId && s.ExpiresAt > now);
        if (device != null) rows = rows.Where(s => s.DeviceId == device);
        return rows.ExecuteUpdateAsync(updates => updates.SetProperty(s => s.EndedAt, now)
            .SetProperty(s => s.Reason, reason), ct);
    }

    public async Task<SessionGrant> Start(User user, string method, CancellationToken ct, string? proof = null)
    {
        var now = Now;
        var legacy = method == "legacy";
        var deviceId = Device(true)!;
        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        if (!await LockUser(user.Id, ct, user.AuthTokenVersion))
            throw new SignInDeniedException("Авторизация устарела. Войдите заново.");
        var prefs = await Preferences(user.Id, ct);
        var policy = await Policy(ct);
        var zone = await CalendarTimeZoneHelper.ResolveUserTimeZoneAsync(db, user.Id, ct);
        var device = await db.SecurityDevices.FindAsync([user.Id, deviceId], ct);
        var enabled = await totp.IsEnabledAsync(user.Id, ct);
        string? denied = null;
        if (legacy && (prefs.RequireSession || enabled)) denied = "Необходим повторный вход.";
        else if (!Allowed(prefs, now, zone)) denied = $"Вход разрешён с {prefs.AccessStart:00}:00 до {prefs.AccessEnd:00}:00 ({zone.Id}).";
        else if (device?.Blocked == true) denied = "Вход с этого устройства запрещён.";
        else if ((prefs.TrustedOnly || prefs.EnforcedTrustedOnly) && device?.Trusted != true)
            denied = "Доступ разрешён только с доверенных устройств.";
        else if (prefs.EnforcedTotp && !enabled) denied = "Требуется настройка двухфакторной авторизации.";
        if (denied != null)
        {
            await SecurityAlerts.QueueAsync(db, Record(user.Id, "denied", denied, alert: true), prefs, policy, ct);
            await db.SaveChangesAsync(ct);
            await transaction.CommitAsync(ct);
            throw new SignInDeniedException(denied);
        }

        if (proof is not null)
        {
            var digest = Digest(proof);
            if (!enabled || await db.SecurityChallenges.Where(x => x.Digest == digest && x.DeviceId == deviceId &&
                x.UserId == user.Id && x.TokenVersion == user.AuthTokenVersion && x.ExpiresAt > now).ExecuteDeleteAsync(ct) != 1)
                throw new SignInDeniedException("Подтверждение устарело. Войдите заново.");
        }
        else if (enabled)
        {
            var challenge = "challenge." + WebEncoders.Base64UrlEncode(RandomNumberGenerator.GetBytes(32));
            db.SecurityChallenges.Add(new SecurityChallenge
            {
                Digest = Digest(challenge),
                DeviceId = deviceId,
                UserId = user.Id,
                Method = method,
                TokenVersion = user.AuthTokenVersion,
                ExpiresAt = now.AddMinutes(5)
            });
            await db.SaveChangesAsync(ct);
            await transaction.CommitAsync(ct);
            return new SessionGrant(null, challenge);
        }

        // Once a browser has upgraded, an old bearer without a session id must never
        // be able to recreate a revoked session. This is serialized by LockUser.
        if (!prefs.RequireSession)
        {
            prefs.RequireSession = true;
            if (db.Entry(prefs).State == EntityState.Detached) db.SecurityPreferences.Add(prefs);
        }

        var prior = await db.SecuritySessions.Where(x => x.DeviceId == deviceId)
            .OrderByDescending(x => x.StartedAt).Select(x => new { x.UserId, x.StartedAt }).FirstOrDefaultAsync(ct);
        var parallel = await db.SecuritySessions.AnyAsync(s => s.UserId == user.Id && s.TokenVersion == user.AuthTokenVersion &&
            s.DeviceId != deviceId && s.EndedAt == null && s.ExpiresAt > now && (s.LockedAt == null || s.LockedAt > now), ct);
        var single = prefs.SingleSession || prefs.EnforcedSingleSession;
        await EndOthers(user.Id, null, "replaced", ct, single ? null : deviceId);
        if (!legacy && prior != null && prior.UserId != user.Id)
            await EndOthers(prior.UserId, null, "switch", ct, deviceId);

        var isNew = device == null;
        if (device == null)
        {
            device = new SecurityDevice
            {
                DeviceId = deviceId,
                UserId = user.Id,
                Name = Browser + " · " + deviceId[..6],
                FirstSeenAt = now
            };
            db.SecurityDevices.Add(device);
        }
        device.Ip = Address;
        device.Browser = Browser;
        device.LastSeenAt = now;
        var session = new SecuritySession
        {
            UserId = user.Id,
            DeviceId = deviceId,
            StartedAt = now,
            LastSeenAt = now,
            ExpiresAt = now.AddDays(7),
            Ip = Address,
            Browser = Browser,
            TokenVersion = user.AuthTokenVersion,
            Method = method,
            FreshLogin = !legacy
        };
        Schedule(session, prefs, zone);
        db.SecuritySessions.Add(session);
        Record(user.Id, legacy ? "refresh" : "login", legacy ? "Продление ранее открытого сеанса" :
            (method == "password" ? "Пароль" : "Внешний вход · " + method) + (enabled ? " + второй фактор" : ""), session);
        async Task Alert(string kind, string detail)
            => await SecurityAlerts.QueueAsync(db, Record(user.Id, kind, detail, session, true), prefs, policy, ct);
        if (isNew && !legacy) await Alert("newDevice", "Первый вход в этом браузере");
        if (!legacy && prior != null && prior.UserId != user.Id)
            await Alert("switch", "В этом браузере сменился пользователь");
        if (!legacy && parallel && !single) await Alert("concurrent", "Есть другой активный сеанс");
        var hour = CalendarTimeZoneHelper.ToUserLocal(now, zone).Hour;
        if (!legacy && (hour < policy.WorkStart || hour >= policy.WorkEnd))
            await Alert("outsideHours", $"Вход вне рабочих часов · {zone.Id}");
        if (!legacy)
            await db.Users.Where(u => u.Id == user.Id).ExecuteUpdateAsync(update => update
                .SetProperty(x => x.LastLoginAt, now).SetProperty(x => x.LastActivityAt, now)
                .SetProperty(x => x.LastActivityAction, "login").SetProperty(x => x.LastActivitySection, "auth"), ct);
        await db.SaveChangesAsync(ct);
        await transaction.CommitAsync(ct);
        return new SessionGrant(session.Id);
    }

    public async Task<SecurityChallenge?> ResolveChallenge(string token, CancellationToken ct)
    {
        if (token.Length > 100 || !token.StartsWith("challenge.", StringComparison.Ordinal)) return null;
        var device = Device(false);
        var hash = Digest(token);
        var now = Now;
        return await db.SecurityChallenges.AsNoTracking().FirstOrDefaultAsync(c => c.Digest == hash &&
            c.DeviceId == device && c.ExpiresAt > now, ct);
    }

    public async Task<string?> Renew(User user, CancellationToken ct)
    {
        var id = CurrentId;
        if (id == null) return (await Start(user, "legacy", ct)).SessionId;
        var now = Now;
        var session = await db.SecuritySessions.AsNoTracking().FirstOrDefaultAsync(s => s.Id == id &&
            s.UserId == user.Id && s.TokenVersion == user.AuthTokenVersion, ct);
        if (session == null) return null;
        var count = await db.SecuritySessions.Where(s => s.Id == id && s.EndedAt == null && s.ExpiresAt > now &&
                (s.LockedAt == null || s.LockedAt > now))
            .ExecuteUpdateAsync(x => x.SetProperty(s => s.ExpiresAt, now.AddDays(7)), ct);
        if (count == 0) return null;
        Record(user.Id, "refresh", "Продление действующего сеанса", session);
        await db.SaveChangesAsync(ct);
        return session.Id;
    }

    public async Task SignOut(int userId, CancellationToken ct)
    {
        var current = CurrentId == null ? null : await db.SecuritySessions.AsNoTracking()
            .FirstOrDefaultAsync(s => s.UserId == userId && s.Id == CurrentId, ct);
        await EndOthers(userId, null, "logout", ct);
        Record(userId, "logout", "Выход со всех устройств", current);
        await db.SaveChangesAsync(ct);
    }
}
