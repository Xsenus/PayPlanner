using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Responses;

namespace PayPlanner.Api.Controllers;

public sealed class SecurityListQuery
{
    public int? UserId { get; set; }
    public string? DeviceId { get; set; }
    public string? SessionId { get; set; }
    public DateTimeOffset? From { get; set; }
    public DateTimeOffset? To { get; set; }
    public string? Kind { get; set; }
    public bool AlertsOnly { get; set; }
    public bool ActiveOnly { get; set; }
    public int Page { get; set; } = 1;
    public int PageSize { get; set; } = 30;
}

public sealed partial class SecurityController
{
    [HttpGet("events")]
    public async Task<IActionResult> GetEvents([FromQuery] SecurityListQuery filter, CancellationToken ct)
    {
        if (ValidateList(filter) is { } error) return error;
        if (filter.Kind == "activity") return await ObjectActivityAsync(filter, ct);

        var admin = IsAdmin;
        var userId = admin ? filter.UserId : ActorId;
        var events = _db.SecurityEvents.AsNoTracking();
        if (userId.HasValue) events = events.Where(item => item.UserId == userId);
        if (filter.DeviceId is { } deviceId) events = events.Where(item => item.DeviceId == deviceId);
        if (filter.SessionId is { } sessionId) events = events.Where(item => item.SessionId == sessionId);
        if (filter.Kind is { } kind) events = events.Where(item => item.Kind == kind);
        if (filter.AlertsOnly) events = events.Where(item => item.Alert);
        if (filter.From?.UtcDateTime is { } from) events = events.Where(item => item.At >= from);
        if (filter.To?.UtcDateTime is { } to) events = events.Where(item => item.At < to);

        var rows = events.OrderByDescending(item => item.At).ThenByDescending(item => item.Id)
            .Select(item => new
            {
                item.Id,
                At = SecurityUtc(item.At),
                item.Kind,
                item.UserId,
                UserName = _db.Users.Where(user => user.Id == item.UserId).Select(user => user.FullName).FirstOrDefault(),
                item.DeviceId,
                DeviceName = _db.SecurityDevices.Where(device =>
                        device.UserId == item.UserId && device.DeviceId == item.DeviceId)
                    .Select(device => device.Name).FirstOrDefault(),
                item.SessionId,
                item.Ip,
                item.Browser,
                item.Detail,
                item.Alert,
                Muted = admin && item.Muted,
                ReviewedAt = SecurityUtc(item.ReviewedAt),
                ReviewedBy = admin ? _db.Users.Where(user => user.Id == item.ReviewerId)
                    .Select(user => user.FullName).FirstOrDefault() : null,
                Comment = admin ? item.Comment : null,
            });
        return Ok(await SecurityPageAsync(rows, filter, ct));
    }

    [HttpGet("sessions")]
    public async Task<IActionResult> GetSessions([FromQuery] SecurityListQuery filter, CancellationToken ct)
    {
        if (ValidateList(filter) is { } error) return error;
        var userId = IsAdmin ? filter.UserId : ActorId;
        var active = ActiveSecuritySessions(Now);
        var sessions = filter.ActiveOnly ? active : _db.SecuritySessions.AsNoTracking();
        if (userId.HasValue) sessions = sessions.Where(item => item.UserId == userId);
        if (filter.SessionId is { } sessionId) sessions = sessions.Where(item => item.Id == sessionId);
        if (filter.DeviceId is { } deviceId) sessions = sessions.Where(item => item.DeviceId == deviceId);
        if (filter.From?.UtcDateTime is { } from) sessions = sessions.Where(item => item.StartedAt >= from);
        if (filter.To?.UtcDateTime is { } to) sessions = sessions.Where(item => item.StartedAt < to);

        var rows = sessions.OrderByDescending(item => item.StartedAt).ThenByDescending(item => item.Id)
            .Select(item => new
            {
                item.Id,
                item.UserId,
                UserName = _db.Users.Where(user => user.Id == item.UserId)
                    .Select(user => user.FullName).FirstOrDefault() ?? "",
                item.DeviceId,
                DeviceName = _db.SecurityDevices.Where(device =>
                        device.UserId == item.UserId && device.DeviceId == item.DeviceId)
                    .Select(device => device.Name).FirstOrDefault() ?? "",
                StartedAt = SecurityUtc(item.StartedAt),
                LastSeenAt = SecurityUtc(item.LastSeenAt),
                EndedAt = SecurityUtc(item.EndedAt),
                item.Reason,
                item.Ip,
                item.Browser,
                Active = filter.ActiveOnly || active.Any(session => session.Id == item.Id),
            });
        return Ok(await SecurityPageAsync(rows, filter, ct));
    }

    [HttpGet("devices")]
    public async Task<IActionResult> GetDevices([FromQuery] SecurityListQuery filter, CancellationToken ct)
    {
        if (ValidateList(filter) is { } error) return error;
        var userId = IsAdmin ? filter.UserId : ActorId;
        var devices = _db.SecurityDevices.AsNoTracking();
        if (userId.HasValue) devices = devices.Where(item => item.UserId == userId);
        if (filter.DeviceId is { } deviceId) devices = devices.Where(item => item.DeviceId == deviceId);
        if (filter.From?.UtcDateTime is { } from) devices = devices.Where(item => item.LastSeenAt >= from);
        if (filter.To?.UtcDateTime is { } to) devices = devices.Where(item => item.LastSeenAt < to);
        if (filter.SessionId is not null || filter.ActiveOnly)
        {
            var sessions = filter.ActiveOnly ? ActiveSecuritySessions(Now) : _db.SecuritySessions.AsNoTracking();
            if (filter.SessionId is { } sessionId) sessions = sessions.Where(item => item.Id == sessionId);
            devices = devices.Where(item => sessions.Any(session =>
                session.UserId == item.UserId && session.DeviceId == item.DeviceId));
        }

        var rows = devices.OrderByDescending(item => item.LastSeenAt)
            .ThenBy(item => item.UserId).ThenBy(item => item.DeviceId)
            .Select(item => new
            {
                Id = item.DeviceId,
                item.UserId,
                UserName = _db.Users.Where(user => user.Id == item.UserId)
                    .Select(user => user.FullName).FirstOrDefault() ?? "",
                item.Name,
                item.Trusted,
                item.Blocked,
                FirstSeenAt = SecurityUtc(item.FirstSeenAt),
                LastSeenAt = SecurityUtc(item.LastSeenAt),
                item.Ip,
                item.Browser,
            });
        return Ok(await SecurityPageAsync(rows, filter, ct));
    }

    [Authorize(Roles = "admin")]
    [HttpGet("summary")]
    public async Task<IActionResult> GetSummary(CancellationToken ct)
    {
        if (!IsAdmin || ActorId <= 0) return Forbid();
        var now = Now;
        var from = now.AddHours(-24);
        var active = await ActiveSecuritySessions(now).GroupBy(item => 1)
            .Select(group => new { Sessions = group.Count(), Users = group.Select(item => item.UserId).Distinct().Count() })
            .SingleOrDefaultAsync(ct);
        var counts = await _db.SecurityEvents.AsNoTracking()
            .Where(item => item.At >= from && item.At <= now &&
                (item.Kind == "login" || item.Kind == "failed" || item.Kind == "switch"))
            .GroupBy(item => item.Kind).Select(group => new { Kind = group.Key, Total = group.Count() })
            .ToDictionaryAsync(item => item.Kind, item => item.Total, ct);
        return Ok(new
        {
            ActiveSessions = active?.Sessions ?? 0,
            ActiveUsers = active?.Users ?? 0,
            Devices = await _db.SecurityDevices.Select(item => item.DeviceId).Distinct().CountAsync(ct),
            Unreviewed = await _db.SecurityEvents.CountAsync(item => item.Alert && !item.Muted && item.ReviewedAt == null, ct),
            FailedLogins = counts.GetValueOrDefault("failed"),
            Logins = counts.GetValueOrDefault("login"),
            Switches = counts.GetValueOrDefault("switch"),
        });
    }

    [Authorize(Roles = "admin")]
    [HttpGet("users")]
    public async Task<IActionResult> GetSecurityUsers(CancellationToken ct)
    {
        if (!IsAdmin || ActorId <= 0) return Forbid();
        var users = await _db.Users.AsNoTracking().OrderBy(user => user.FullName).ThenBy(user => user.Id)
            .Select(user => new
            {
                user.Id,
                Name = user.FullName,
                TotpEnabled = _db.SecurityTotps.Any(item => item.UserId == user.Id && item.EnabledAt != null),
                RequireTotp = _db.SecurityPreferences.Any(item => item.UserId == user.Id && item.EnforcedTotp),
                TrustedOnly = _db.SecurityPreferences.Any(item => item.UserId == user.Id && item.EnforcedTrustedOnly),
                SingleSession = _db.SecurityPreferences.Any(item => item.UserId == user.Id && item.EnforcedSingleSession),
            }).ToListAsync(ct);
        return Ok(users);
    }

    private IQueryable<SecuritySession> ActiveSecuritySessions(DateTime now)
        => _db.SecuritySessions.AsNoTracking().Where(item => item.EndedAt == null && item.ExpiresAt > now
            && (item.LockedAt == null || item.LockedAt > now) && (item.PinUntil == null || item.PinUntil > now)
            && _db.Users.Any(user => user.Id == item.UserId && user.IsActive && user.IsApproved
                && user.AuthTokenVersion == item.TokenVersion));

    private IActionResult? ValidateList(SecurityListQuery filter)
    {
        if (ActorId <= 0) return Unauthorized();
        if (!IsAdmin && filter.UserId.HasValue && filter.UserId != ActorId) return Forbid();
        if (filter.UserId is <= 0 || filter.From >= filter.To || filter.SessionId?.Length > 32
            || filter.DeviceId?.Length > 64 || filter.Kind?.Length > 32)
            return BadRequest(new { message = "Проверьте фильтры журнала безопасности." });
        return null;
    }

    private static async Task<PagedResponse<T>> SecurityPageAsync<T>(
        IQueryable<T> rows, SecurityListQuery filter, CancellationToken ct)
    {
        var page = Math.Max(1, filter.Page);
        var size = Math.Clamp(filter.PageSize, 1, 100);
        var offset = (long)(page - 1) * size;
        var total = await rows.CountAsync(ct);
        return new PagedResponse<T>
        {
            Total = total,
            Page = page,
            PageSize = size,
            Items = offset >= total ? [] : await rows.Skip((int)offset).Take(size).ToListAsync(ct),
        };
    }

    private static DateTime SecurityUtc(DateTime value) => DateTime.SpecifyKind(value, DateTimeKind.Utc);
    private static DateTime? SecurityUtc(DateTime? value) => value.HasValue ? SecurityUtc(value.Value) : null;

    private async Task<IActionResult> ObjectActivityAsync(SecurityListQuery filter, CancellationToken ct)
    {
        if (!IsAdmin) return Forbid();
        if (string.IsNullOrWhiteSpace(filter.SessionId))
            return BadRequest(new { message = "Выберите сеанс для просмотра действий." });

        // Object audit can contain sensitive changes and descriptions. Only the owner of this
        // particular session and a short operation label are needed in the security view.
        var sessions = filter.ActiveOnly ? ActiveSecuritySessions(Now) : _db.SecuritySessions.AsNoTracking();
        sessions = sessions.Where(item => item.Id == filter.SessionId);
        if (filter.DeviceId is { } deviceId) sessions = sessions.Where(item => item.DeviceId == deviceId);
        if (filter.UserId is { } userId) sessions = sessions.Where(item => item.UserId == userId);
        var audit = _db.ObjectAuditEvents.AsNoTracking().Where(item => item.SessionId == filter.SessionId);
        if (filter.From?.UtcDateTime is { } from) audit = audit.Where(item => item.CreatedAt >= from);
        if (filter.To?.UtcDateTime is { } to) audit = audit.Where(item => item.CreatedAt < to);
        if (filter.AlertsOnly) audit = audit.Where(item => false);

        var rows = from item in audit
                   join session in sessions on item.SessionId equals session.Id
                   where session.UserId == item.ActorUserId
                   orderby item.CreatedAt descending, item.Id descending
                   select new
                   {
                       item.Id,
                       At = SecurityUtc(item.CreatedAt),
                       Kind = "activity",
                       session.UserId,
                       UserName = _db.Users.Where(user => user.Id == session.UserId)
                           .Select(user => user.FullName).FirstOrDefault(),
                       session.DeviceId,
                       DeviceName = _db.SecurityDevices.Where(device =>
                               device.UserId == session.UserId && device.DeviceId == session.DeviceId)
                           .Select(device => device.Name).FirstOrDefault(),
                       item.SessionId,
                       session.Ip,
                       session.Browser,
                       Detail = ActivityLabel(item.ObjectType, item.ObjectId, item.Action),
                       Alert = false,
                       ReviewedAt = (DateTime?)null,
                       ReviewedBy = (string?)null,
                       Comment = (string?)null,
                   };
        return Ok(await SecurityPageAsync(rows, filter, ct));
    }

    private static string ActivityLabel(string objectType, int objectId, string action)
    {
        var subject = objectType switch
        {
            "client" => "Клиент",
            "client-case" => "Дело",
            "client-case-document" => "Документ",
            "client-case-court-event" => "Заседание",
            "task-journal-item" => "Задача",
            "user" => "Пользователь",
            "role" => "Роль",
            "legal-entity" => "Организация",
            "invoice" => "Счёт",
            "payment" => "Платёж",
            "contract" => "Договор",
            "act" => "Акт",
            _ => "Объект",
        };
        var operation = action switch
        {
            "Created" => "Создание",
            "Updated" => "Изменение",
            "Deleted" => "Удаление",
            "Restored" => "Восстановление",
            _ => "Действие",
        };
        return $"{subject} № {objectId} · {operation}";
    }
}
