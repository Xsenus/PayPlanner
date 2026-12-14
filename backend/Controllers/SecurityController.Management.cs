using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Models;

namespace PayPlanner.Api.Controllers;

public sealed partial class SecurityController
{
    [HttpPut("policy"), Authorize(Roles = "admin")]
    public async Task<IActionResult> UpdatePolicy(General input, CancellationToken ct)
    {
        if (!IsAdmin) return Forbid();
        if (input.RetentionDays is < 30 or > 730 || input.WorkStart < 0 || input.WorkEnd > 24 || input.WorkStart >= input.WorkEnd)
            return Error("Проверьте рабочее время и срок хранения от 30 до 730 дней.");
        var policy = await _security.Policy(ct);
        if (_db.Entry(policy).State == EntityState.Detached) _db.SecurityPolicies.Add(policy);
        policy.WorkStart = input.WorkStart;
        policy.WorkEnd = input.WorkEnd;
        policy.AlertAdmins = input.AlertAdmins;
        policy.RetentionDays = input.RetentionDays;
        _security.Record(ActorId, "policy", $"Общие настройки · хранить {policy.RetentionDays} дн. · часы {policy.WorkStart}–{policy.WorkEnd}", await Current(ct));
        await _db.SaveChangesAsync(ct);
        return await Me(ct);
    }

    [HttpPut("users/{userId:int}/policy"), Authorize(Roles = "admin")]
    public async Task<IActionResult> UpdateRules(int userId, Rules input, CancellationToken ct)
    {
        if (!IsAdmin) return Forbid();
        await using var tx = await _db.Database.BeginTransactionAsync(ct);
        if (!await _security.LockUser(userId, ct)) return NotFound();
        var current = await Current(ct);
        if (!IsFresh(current)) return Reauthenticate();
        var prefs = await _security.Preferences(userId, ct);
        if (input.RequireTotp && !await _totp.IsEnabledAsync(userId, ct))
            return Error("Сначала сотруднику нужно подключить второй фактор в профиле.");
        if (input.TrustedOnly && !await _db.SecurityDevices.AnyAsync(x => x.UserId == userId && x.Trusted && !x.Blocked &&
            (userId != ActorId || x.DeviceId == current!.DeviceId), ct))
            return Error("Сначала подтвердите доверенное устройство.");
        prefs.EnforcedTotp = input.RequireTotp;
        prefs.EnforcedTrustedOnly = input.TrustedOnly;
        prefs.EnforcedSingleSession = input.SingleSession;
        prefs.RequireSession = true;
        Track(prefs);
        if (input.RequireTotp || input.TrustedOnly || input.SingleSession)
            await _security.EndOthers(userId, userId == ActorId ? current!.Id : null, "policy", ct);
        _security.Record(userId, "policy", "Изменены обязательные правила доступа", administrative: userId != ActorId);
        if (userId != ActorId)
            _security.Record(ActorId, "policy", $"Правила доступа сотрудника №{userId} изменены", current);
        await _db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return NoContent();
    }

    [HttpPost("sessions/{id}/revoke")]
    public async Task<IActionResult> Revoke(string id, CancellationToken ct)
    {
        if (ActorId <= 0) return Unauthorized();
        var target = await _db.SecuritySessions.AsNoTracking().FirstOrDefaultAsync(s => s.Id == id, ct);
        if (target == null || !IsAdmin && target.UserId != ActorId) return NotFound();
        await using var tx = await _db.Database.BeginTransactionAsync(ct);
        if (!await _security.LockUser(target.UserId, ct)) return NotFound();
        var now = Now;
        if (await _db.SecuritySessions.Where(s => s.Id == id && s.EndedAt == null && s.ExpiresAt > now)
                .ExecuteUpdateAsync(u => u.SetProperty(x => x.EndedAt, now).SetProperty(x => x.Reason, "revoked"), ct) == 1)
        {
            _security.Record(target.UserId, "revoked", ActorId == target.UserId ? "Завершён выбранный сеанс" :
                "Сеанс завершён администратором", target, administrative: ActorId != target.UserId);
            if (ActorId != target.UserId)
                _security.Record(ActorId, "revoked", $"Завершён сеанс сотрудника №{target.UserId}", await Current(ct));
            await _db.SaveChangesAsync(ct);
        }
        await tx.CommitAsync(ct);
        return NoContent();
    }

    [HttpPost("users/{userId:int}/revoke-all")]
    public async Task<IActionResult> RevokeAll(int userId, CancellationToken ct)
    {
        if (ActorId <= 0 || (!IsAdmin && ActorId != userId)) return Forbid();
        await using var tx = await _db.Database.BeginTransactionAsync(ct);
        var now = Now;
        if (await _db.Users.Where(x => x.Id == userId)
            .ExecuteUpdateAsync(change => change.SetProperty(x => x.AuthTokenVersion, x => x.AuthTokenVersion + 1)
                .SetProperty(x => x.LastLogoutAt, now).SetProperty(x => x.LastActivityAction, "logout")
                .SetProperty(x => x.LastActivityAt, now), ct) != 1) return NotFound();
        var current = await Current(ct);
        await _security.EndOthers(userId, null, "revoked", ct);
        _security.Record(userId, "revoked", userId == ActorId ? "Завершены все сеансы" :
            "Все сеансы завершены администратором", userId == ActorId ? current : null, administrative: userId != ActorId);
        if (userId != ActorId)
            _security.Record(ActorId, "revoked", $"Завершены все сеансы сотрудника №{userId}", current);
        await _db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return NoContent();
    }

    [HttpPut("devices/{id}")]
    public async Task<IActionResult> UpdateDevice(string id, DeviceEdit input, CancellationToken ct)
    {
        if (ActorId <= 0 || (!IsAdmin && input.UserId != ActorId)) return Forbid();
        if (string.IsNullOrWhiteSpace(input.Name) || input.Name.Length > 80 || input.Name.Any(char.IsControl))
            return Error("Укажите название до 80 символов.");
        await using var tx = await _db.Database.BeginTransactionAsync(ct);
        if (!await _security.LockUser(input.UserId, ct)) return NotFound();
        var device = await _db.SecurityDevices.FindAsync([input.UserId, id], ct);
        if (device == null) return NotFound();
        if (input.Blocked != device.Blocked && !IsAdmin) return Forbid();
        var current = await Current(ct);
        var trusted = !input.Blocked && input.Trusted;
        if ((trusted != device.Trusted || input.Blocked != device.Blocked) && !IsFresh(current))
            return Reauthenticate();
        var prefs = await _security.Preferences(input.UserId, ct);
        var restricted = prefs.TrustedOnly || prefs.EnforcedTrustedOnly;
        if (ActorId == input.UserId && id == current?.DeviceId && (input.Blocked || restricted && !trusted))
            return Error("Нельзя лишить доступа текущее устройство.");
        if (restricted && !trusted && !await _db.SecurityDevices.AnyAsync(d => d.UserId == input.UserId &&
            d.DeviceId != id && d.Trusted && !d.Blocked, ct))
            return Error("Оставьте хотя бы одно доверенное устройство.");
        device.Name = input.Name.Trim();
        device.Trusted = trusted;
        device.Blocked = input.Blocked;
        if (device.Blocked || restricted && !trusted)
        {
            prefs.RequireSession = true;
            Track(prefs);
            await _security.EndOthers(input.UserId, null, "blocked", ct, id);
        }
        _security.Record(input.UserId, "device", device.Blocked ? "Устройство заблокировано" :
            device.Trusted ? "Доверенное устройство" : "Обычное устройство", deviceId: id, administrative: input.UserId != ActorId);
        if (input.UserId != ActorId)
            _security.Record(ActorId, "device", $"Изменено устройство сотрудника №{input.UserId}", current);
        await _db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return NoContent();
    }

    [HttpPost("events/{id:long}/review"), Authorize(Roles = "admin")]
    public async Task<IActionResult> ReviewAlert(long id, Review input, CancellationToken ct)
    {
        if (!IsAdmin) return Forbid();
        if (input.Comment?.Length > 400) return Error("Комментарий должен содержать не более 400 символов.");
        var item = await _db.SecurityEvents.FirstOrDefaultAsync(x => x.Id == id && x.Alert, ct);
        if (item == null) return NotFound();
        if (input.Mute && (item.UserId == null || item.DeviceId == null))
            return Error("Для исключения нужен известный сотрудник и браузер.");
        await using var tx = await _db.Database.BeginTransactionAsync(ct);
        if (!input.Mute && item.DeviceId != null && item.UserId != null)
            await _db.SecurityEvents.Where(x => x.UserId == item.UserId && x.Kind == item.Kind &&
                x.DeviceId == item.DeviceId && x.Muted).ExecuteUpdateAsync(u => u.SetProperty(x => x.Muted, false), ct);
        item.ReviewerId = ActorId;
        item.ReviewedAt = Now;
        item.Comment = input.Comment?.Trim();
        item.Muted = input.Mute;
        _security.Record(ActorId, "reviewed", $"Проверено событие №{id}" + (input.Mute ? " · уведомления отключены" : ""), await Current(ct));
        await _db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return NoContent();
    }
}
