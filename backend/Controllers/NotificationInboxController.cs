using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Notifications;

namespace PayPlanner.Api.Controllers;

[ApiController]
[Route("api/notifications/inbox")]
[Authorize]
public partial class NotificationInboxController : ControllerBase
{
    private static readonly string[] NotificationTargetSections =
    [
        RolePermissionCatalog.Tasks,
        RolePermissionCatalog.Cases,
        RolePermissionCatalog.Accounts,
        RolePermissionCatalog.Payments,
        RolePermissionCatalog.Acts,
        RolePermissionCatalog.Contracts,
    ];

    private readonly PaymentContext _context;

    public NotificationInboxController(PaymentContext context)
    {
        _context = context;
    }

    [HttpGet("types")]
    public ActionResult<IReadOnlyList<UserNotificationTypeDto>> GetTypes()
        => Ok(UserNotificationTypes.All.Select(MapType).ToList());

    [HttpGet("unread-count")]
    public async Task<ActionResult<int>> GetUnreadCount(CancellationToken ct)
    {
        var userId = User.GetUserId();
        if (!userId.HasValue)
        {
            return Unauthorized();
        }

        var visibility = await ResolveNotificationTargetVisibilityAsync(ct);
        var query = await BuildVisibleUnreadQueryAsync(userId.Value, visibility, ct);
        return Ok(await query.CountAsync(ct));
    }

    [HttpGet("unread-summary")]
    public async Task<ActionResult<MenuUnreadSummaryDto>> GetUnreadSummary(CancellationToken ct)
    {
        var userId = User.GetUserId();
        if (!userId.HasValue) return Unauthorized();

        var visibility = await ResolveNotificationTargetVisibilityAsync(ct);
        var unread = await BuildVisibleUnreadQueryAsync(userId.Value, visibility, ct);
        var taskNotifications = CountedTaskNotifications(unread, visibility.Tasks);
        var notifications = await _context.Users.AsNoTracking().Where(user => user.Id == userId.Value).Select(_ => new
        {
            Total = unread.Count(),
            NewTasks = taskNotifications.Select(item => item.TaskJournalItemId ?? item.ObjectId).Distinct().Count(),
        }).SingleOrDefaultAsync(ct);

        var unreadMessages = await CountedChatMessages(userId.Value).CountAsync(ct);
        var newInvoices = await InvoiceMenuCounter.CountAsync(_context, visibility.Accounts, userId.Value, unread, ct);
        return Ok(new MenuUnreadSummaryDto(notifications?.Total ?? 0, notifications?.NewTasks ?? 0, unreadMessages, newInvoices));
    }

    [HttpPatch("tasks/{taskId:int}/assignment-read")]
    public async Task<ActionResult<UserNotificationBulkActionResultDto>> MarkTaskAssignmentRead(int taskId, CancellationToken ct)
    {
        var userId = User.GetUserId();
        if (!userId.HasValue) return Unauthorized();

        var visibility = await _context.ResolveDataVisibilityAsync(User, RolePermissionCatalog.Tasks, ct);
        var visibleTask = _context.TaskJournalItems.AsNoTracking()
            .ApplyTaskVisibility(visibility, _context).Where(task => task.Id == taskId);
        var now = DateTime.UtcNow;
        var changed = await _context.UserNotifications
            .Where(item => item.RecipientUserId == userId.Value && !item.IsRead && !item.IsArchived && item.DeletedAt == null
                && item.Type == UserNotificationTypes.TaskAssigned
                && (item.TaskJournalItemId == taskId || (item.TaskJournalItemId == null && item.ObjectType == "task" && item.ObjectId == taskId))
                && visibleTask.Any())
            .ExecuteUpdateAsync(setters => setters.SetProperty(item => item.IsRead, true).SetProperty(item => item.ReadAt, now), ct);
        return Ok(new UserNotificationBulkActionResultDto { UpdatedCount = changed });
    }

    private async Task<IQueryable<UserNotification>> BuildVisibleUnreadQueryAsync(
        int userId, NotificationTargetVisibility visibility, CancellationToken ct)
    {
        var preferences = await LoadNotificationPreferencesAsync(userId, ct);
        var now = DateTime.SpecifyKind(DateTime.UtcNow, DateTimeKind.Unspecified);
        var query = _context.UserNotifications.AsNoTracking().Where(item =>
            item.RecipientUserId == userId && !item.IsRead && !item.IsArchived && item.DeletedAt == null
            && (!item.SnoozedUntil.HasValue || item.SnoozedUntil <= now));
        return WhereNotificationTargetVisible(ApplyDisabledTypeFilter(query, preferences.DisabledTypes), _context, visibility);
    }

    [HttpGet]
    public async Task<ActionResult<PagedResponse<UserNotificationDto>>> GetNotifications(
        [FromQuery] string? status,
        [FromQuery] string? type,
        [FromQuery] string? search,
        [FromQuery] string? dateFrom = null,
        [FromQuery] string? dateTo = null,
        [FromQuery] int? employeeId = null,
        [FromQuery] int? clientId = null,
        [FromQuery] string? taskRole = null,
        [FromQuery] string? domain = null,
        [FromQuery] bool? requiresAction = null,
        [FromQuery] int page = 1,
        [FromQuery] int pageSize = 25,
        CancellationToken ct = default)
    {
        var userId = User.GetUserId();
        if (!userId.HasValue)
        {
            return Unauthorized();
        }

        page = Math.Max(1, page);
        pageSize = Math.Clamp(pageSize, 1, 100);

        var query = _context.UserNotifications
            .AsNoTracking()
            .Where(item => item.RecipientUserId == userId.Value && item.DeletedAt == null);
        var visibility = await ResolveNotificationTargetVisibilityAsync(ct);
        var preferences = await LoadNotificationPreferencesAsync(userId.Value, ct);
        var quietHours = await LoadNotificationDoNotDisturbAsync(userId.Value, ct);
        var timeZone = quietHours.Enabled
            ? await CalendarTimeZoneHelper.ResolveUserTimeZoneAsync(_context, userId.Value, ct)
            : TimeZoneInfo.Utc;

        query = ApplyStatusFilter(query, status);
        query = ApplyDisabledTypeFilter(query, preferences.DisabledTypes);
        query = ApplyTypeAndSearchFilters(query, type, search);
        query = ApplyDomainFilter(query, domain);
        query = ApplyRequiresActionFilter(query, requiresAction, _context, userId.Value);
        query = ApplyDateRangeFilter(query, dateFrom, dateTo);
        query = ApplyTaskReferenceFilters(query, _context, employeeId, clientId, taskRole);
        query = WhereNotificationTargetVisible(query, _context, visibility);

        var total = await query.CountAsync(ct);
        var items = await query
            .OrderBy(item => item.IsRead)
            .ThenByDescending(item => item.CreatedAt)
            .ThenByDescending(item => item.Id)
            .Skip((page - 1) * pageSize)
            .Take(pageSize)
            .ToListAsync(ct);
        var completionOrigins = await LoadCompletionOriginsAsync(items, userId.Value, ct);

        return Ok(new PagedResponse<UserNotificationDto>
        {
            Items = items.Select(item => Map(item, preferences, quietHours, timeZone,
                completionOrigins.GetValueOrDefault((item.EventKey, item.TaskJournalItemId ?? 0)))).ToList(),
            Total = total,
            Page = page,
            PageSize = pageSize
        });
    }

    [HttpPost("read-all")]
    public async Task<ActionResult<UserNotificationBulkActionResultDto>> MarkAllRead(
        [FromQuery] string? status,
        [FromQuery] string? type,
        [FromQuery] string? search,
        [FromQuery] string? dateFrom = null,
        [FromQuery] string? dateTo = null,
        [FromQuery] int? employeeId = null,
        [FromQuery] int? clientId = null,
        [FromQuery] string? taskRole = null,
        [FromQuery] string? domain = null,
        [FromQuery] bool? requiresAction = null,
        CancellationToken ct = default)
    {
        var userId = User.GetUserId();
        if (!userId.HasValue)
        {
            return Unauthorized();
        }

        var query = _context.UserNotifications
            .Where(item => item.RecipientUserId == userId.Value && item.DeletedAt == null);
        var visibility = await ResolveNotificationTargetVisibilityAsync(ct);
        var preferences = await LoadNotificationPreferencesAsync(userId.Value, ct);

        query = ApplyStatusFilter(query, status);
        query = ApplyDisabledTypeFilter(query, preferences.DisabledTypes);
        query = ApplyTypeAndSearchFilters(query, type, search);
        query = ApplyDomainFilter(query, domain);
        query = ApplyRequiresActionFilter(query, requiresAction, _context, userId.Value);
        query = ApplyDateRangeFilter(query, dateFrom, dateTo);
        query = ApplyTaskReferenceFilters(query, _context, employeeId, clientId, taskRole);
        query = WhereNotificationTargetVisible(query, _context, visibility);

        var items = await query
            .Where(item => !item.IsRead)
            .AsTracking()
            .ToListAsync(ct);

        foreach (var item in items)
        {
            MarkAsRead(item);
        }

        if (items.Count > 0)
        {
            await _context.SaveChangesAsync(ct);
        }

        return Ok(new UserNotificationBulkActionResultDto { UpdatedCount = items.Count });
    }

    [HttpPost("bulk/archive")]
    public async Task<ActionResult<UserNotificationBulkActionResultDto>> ArchiveSelected([FromBody] BulkIdsRequest request, CancellationToken ct)
    {
        var items = await FindOwnedNotificationsAsync(request?.Ids, ct);
        if (items is null)
        {
            return Unauthorized();
        }

        var now = DateTime.UtcNow;
        foreach (var item in items)
        {
            MarkAsRead(item);
            if (!item.IsArchived)
            {
                item.IsArchived = true;
                item.ArchivedAt = now;
            }
        }

        if (items.Count > 0)
        {
            await _context.SaveChangesAsync(ct);
        }

        return Ok(new UserNotificationBulkActionResultDto { UpdatedCount = items.Count });
    }

    [HttpPost("bulk/unarchive")]
    public async Task<ActionResult<UserNotificationBulkActionResultDto>> UnarchiveSelected([FromBody] BulkIdsRequest request, CancellationToken ct)
    {
        var items = await FindOwnedNotificationsAsync(request?.Ids, ct);
        if (items is null)
        {
            return Unauthorized();
        }

        var updatedCount = 0;
        foreach (var item in items)
        {
            if (!item.IsArchived)
            {
                continue;
            }

            item.IsArchived = false;
            item.ArchivedAt = null;
            updatedCount += 1;
        }

        if (updatedCount > 0)
        {
            await _context.SaveChangesAsync(ct);
        }

        return Ok(new UserNotificationBulkActionResultDto { UpdatedCount = updatedCount });
    }

    [HttpPost("bulk/delete")]
    public async Task<ActionResult<UserNotificationBulkActionResultDto>> DeleteSelected([FromBody] BulkIdsRequest request, CancellationToken ct)
    {
        var items = await FindOwnedNotificationsAsync(request?.Ids, ct);
        if (items is null)
        {
            return Unauthorized();
        }

        var now = DateTime.UtcNow;
        foreach (var item in items)
        {
            item.DeletedAt ??= now;
        }

        if (items.Count > 0)
        {
            await _context.SaveChangesAsync(ct);
        }

        return Ok(new UserNotificationBulkActionResultDto { UpdatedCount = items.Count });
    }

    [HttpPatch("{id:int}/read")]
    public async Task<ActionResult<UserNotificationDto>> MarkRead(int id, CancellationToken ct)
    {
        var owned = await FindOwnedNotificationAsync(id, ct);
        if (owned is null)
        {
            return NotFound();
        }

        var item = owned.Notification;
        MarkAsRead(item);
        await _context.SaveChangesAsync(ct);
        return Ok(await MapOwnedNotificationAsync(owned, ct));
    }

    [HttpPatch("{id:int}/unread")]
    public async Task<ActionResult<UserNotificationDto>> MarkUnread(int id, CancellationToken ct)
    {
        var owned = await FindOwnedNotificationAsync(id, ct);
        if (owned is null)
        {
            return NotFound();
        }

        var item = owned.Notification;
        item.IsRead = false;
        item.ReadAt = null;
        item.SnoozedUntil = null;
        await _context.SaveChangesAsync(ct);
        return Ok(await MapOwnedNotificationAsync(owned, ct));
    }

    [HttpPatch("{id:int}/archive")]
    public async Task<ActionResult<UserNotificationDto>> Archive(int id, CancellationToken ct)
    {
        var owned = await FindOwnedNotificationAsync(id, ct);
        if (owned is null)
        {
            return NotFound();
        }

        var item = owned.Notification;
        MarkAsRead(item);
        if (!item.IsArchived)
        {
            item.IsArchived = true;
            item.ArchivedAt = DateTime.UtcNow;
        }

        await _context.SaveChangesAsync(ct);
        return Ok(await MapOwnedNotificationAsync(owned, ct));
    }

    [HttpPatch("{id:int}/unarchive")]
    public async Task<ActionResult<UserNotificationDto>> Unarchive(int id, CancellationToken ct)
    {
        var owned = await FindOwnedNotificationAsync(id, ct);
        if (owned is null)
        {
            return NotFound();
        }

        var item = owned.Notification;
        item.IsArchived = false;
        item.ArchivedAt = null;
        await _context.SaveChangesAsync(ct);
        return Ok(await MapOwnedNotificationAsync(owned, ct));
    }

    [HttpPatch("{id:int}/snooze")]
    public async Task<ActionResult<UserNotificationDto>> Snooze(
        int id,
        [FromBody] SnoozeUserNotificationRequest? request,
        CancellationToken ct)
    {
        var owned = await FindOwnedNotificationAsync(id, ct);
        if (owned is null)
        {
            return NotFound();
        }

        var item = owned.Notification;
        var minutes = Math.Clamp(request?.Minutes ?? 30, 5, 1440);
        item.SnoozedUntil = DateTime.UtcNow.AddMinutes(minutes);
        item.IsRead = false;
        item.ReadAt = null;
        await _context.SaveChangesAsync(ct);
        return Ok(await MapOwnedNotificationAsync(owned, ct));
    }

    [HttpDelete("{id:int}")]
    public async Task<IActionResult> Delete(int id, CancellationToken ct)
    {
        var owned = await FindOwnedNotificationAsync(id, ct);
        if (owned is null)
        {
            return NotFound();
        }

        var item = owned.Notification;
        item.DeletedAt ??= DateTime.UtcNow;
        await _context.SaveChangesAsync(ct);
        return NoContent();
    }

    private async Task<OwnedNotification?> FindOwnedNotificationAsync(int id, CancellationToken ct)
    {
        var userId = User.GetUserId();
        if (!userId.HasValue)
        {
            return null;
        }

        var visibility = await ResolveNotificationTargetVisibilityAsync(ct);
        var query = _context.UserNotifications
            .Where(item =>
                item.Id == id
                && item.RecipientUserId == userId.Value
                && item.DeletedAt == null);
        var preferences = await LoadNotificationPreferencesAsync(userId.Value, ct);
        query = ApplyDisabledTypeFilter(query, preferences.DisabledTypes);
        query = WhereNotificationTargetVisible(query, _context, visibility);
        var item = await query.AsTracking().FirstOrDefaultAsync(ct);
        return item is null ? null : new OwnedNotification(item, preferences);
    }

    private sealed record OwnedNotification(UserNotification Notification, UserNotificationPreferenceSnapshot Preferences);

    private async Task<UserNotificationDto> MapOwnedNotificationAsync(OwnedNotification owned, CancellationToken ct)
    {
        var item = owned.Notification;
        var quietHours = await LoadNotificationDoNotDisturbAsync(item.RecipientUserId, ct);
        var timeZone = quietHours.Enabled
            ? await CalendarTimeZoneHelper.ResolveUserTimeZoneAsync(_context, item.RecipientUserId, ct)
            : TimeZoneInfo.Utc;
        var origins = await LoadCompletionOriginsAsync([item], item.RecipientUserId, ct);
        return Map(item, owned.Preferences, quietHours, timeZone, origins.GetValueOrDefault((item.EventKey, item.TaskJournalItemId ?? 0)));
    }

    private async Task<Dictionary<(string EventKey, int TaskId), string>> LoadCompletionOriginsAsync(
        IReadOnlyCollection<UserNotification> notifications, int recipientUserId, CancellationToken ct)
    {
        var eventKeys = notifications.Where(item => item.Type == UserNotificationTypes.TaskCompleted && item.TaskJournalItemId.HasValue)
            .Select(item => item.EventKey).Distinct().ToArray();
        if (eventKeys.Length == 0) return [];
        var origins = await _context.TaskStatusNotificationOutboxes.AsNoTracking()
            .Where(entry => eventKeys.Contains(entry.EventKey) && TaskCompletionNotificationPolicy.OrdinaryEventTypes.Contains(entry.EventType))
            .Select(entry => new
            {
                entry.EventKey,
                entry.TaskJournalItemId,
                EventType = entry.EventType == TaskCompletionNotificationPolicy.CoalescedEventType && entry.ActorUserId == recipientUserId
                    ? TaskCompletionNotificationPolicy.OrdinaryEventType : entry.EventType
            }).ToArrayAsync(ct);
        return origins.ToDictionary(entry => (entry.EventKey, entry.TaskJournalItemId), entry => entry.EventType);
    }

    private async Task<List<UserNotification>?> FindOwnedNotificationsAsync(IEnumerable<int>? ids, CancellationToken ct)
    {
        var userId = User.GetUserId();
        if (!userId.HasValue)
        {
            return null;
        }

        var normalizedIds = ids?
            .Where(id => id > 0)
            .Distinct()
            .Take(100)
            .ToArray() ?? [];
        if (normalizedIds.Length == 0)
        {
            return [];
        }

        var visibility = await ResolveNotificationTargetVisibilityAsync(ct);
        var preferences = await LoadNotificationPreferencesAsync(userId.Value, ct);
        var query = _context.UserNotifications
            .Where(item =>
                normalizedIds.Contains(item.Id)
                && item.RecipientUserId == userId.Value
                && item.DeletedAt == null);

        query = ApplyDisabledTypeFilter(query, preferences.DisabledTypes);
        query = WhereNotificationTargetVisible(query, _context, visibility);
        return await query.AsTracking().ToListAsync(ct);
    }

    private async Task<NotificationTargetVisibility> ResolveNotificationTargetVisibilityAsync(CancellationToken ct)
    {
        var userId = User.GetUserId().GetValueOrDefault();
        var canViewNotes = userId > 0
            && await _context.HasUserSectionPermissionAsync(User, RolePermissionCatalog.Notes, static permission => permission.CanView, ct);
        var visibilityBySection = await _context.ResolveDataVisibilitiesAsync(User, NotificationTargetSections, ct);

        return new NotificationTargetVisibility(
            userId,
            canViewNotes,
            visibilityBySection[RolePermissionCatalog.Tasks],
            visibilityBySection[RolePermissionCatalog.Cases],
            visibilityBySection[RolePermissionCatalog.Accounts],
            visibilityBySection[RolePermissionCatalog.Payments],
            visibilityBySection[RolePermissionCatalog.Acts],
            visibilityBySection[RolePermissionCatalog.Contracts]);
    }

    private async Task<UserNotificationPreferenceSnapshot> LoadNotificationPreferencesAsync(int userId, CancellationToken ct)
    {
        var userValue = await _context.UserSettings
            .AsNoTracking()
            .Where(item =>
                item.UserId == userId
                && item.Key == UserNotificationPreferenceSettings.SettingKey)
            .Select(item => item.Value)
            .FirstOrDefaultAsync(ct);
        if (userValue is not null)
        {
            return UserNotificationPreferenceSettings.Parse(userValue);
        }

        var role = await _context.Users
            .AsNoTracking()
            .Where(user => user.Id == userId)
            .Select(user => new
            {
                user.RoleId,
                RoleName = user.Role != null ? user.Role.Name : string.Empty
            })
            .FirstOrDefaultAsync(ct);
        if (role is null || role.RoleId <= 0)
        {
            return UserNotificationPreferenceSettings.Empty;
        }

        var roleValue = await _context.SystemSettings
            .AsNoTracking()
            .Where(item => item.Key == RoleNotificationPreferenceSettings.SettingKey)
            .Select(item => item.Value)
            .FirstOrDefaultAsync(ct);

        return RoleNotificationPreferenceSettings.ParseForRole(roleValue, role.RoleId)
               ?? RoleNotificationPreferenceDefaults.Resolve(role.RoleName).Preferences;
    }

    private async Task<UserNotificationDoNotDisturbSnapshot> LoadNotificationDoNotDisturbAsync(int userId, CancellationToken ct)
    {
        var userValue = await _context.UserSettings
            .AsNoTracking()
            .Where(item =>
                item.UserId == userId
                && item.Key == UserNotificationDoNotDisturbSettings.SettingKey)
            .Select(item => item.Value)
            .FirstOrDefaultAsync(ct);

        return UserNotificationDoNotDisturbSettings.Parse(userValue);
    }

    private static IQueryable<UserNotification> ApplyStatusFilter(
        IQueryable<UserNotification> query,
        string? status)
    {
        var now = DateTime.SpecifyKind(DateTime.UtcNow, DateTimeKind.Unspecified);
        return status?.Trim().ToLowerInvariant() switch
        {
            "all" => query,
            "unread" => query.Where(item =>
                !item.IsArchived &&
                !item.IsRead &&
                (!item.SnoozedUntil.HasValue || item.SnoozedUntil <= now)),
            "read" => query.Where(item => !item.IsArchived && item.IsRead),
            "archived" => query.Where(item => item.IsArchived),
            _ => query.Where(item =>
                !item.IsArchived &&
                (!item.SnoozedUntil.HasValue || item.SnoozedUntil <= now))
        };
    }

    private static IQueryable<UserNotification> ApplyTypeAndSearchFilters(
        IQueryable<UserNotification> query,
        string? type,
        string? search)
    {
        if (!string.IsNullOrWhiteSpace(type) && UserNotificationTypes.IsKnown(type))
        {
            var normalizedType = UserNotificationTypes.Find(type)!.Key;
            query = query.Where(item => item.Type == normalizedType);
        }

        if (!string.IsNullOrWhiteSpace(search))
        {
            var term = search.Trim().ToLowerInvariant();
            query = query.Where(item =>
                item.Title.ToLower().Contains(term)
                || item.BodyPreview.ToLower().Contains(term)
                || item.EventKey.ToLower().Contains(term));
        }

        return query;
    }

    private static IQueryable<UserNotification> ApplyDateRangeFilter(
        IQueryable<UserNotification> query,
        string? dateFrom,
        string? dateTo)
    {
        if (DateTime.TryParse(dateFrom, out var parsedFrom))
        {
            var from = parsedFrom.Date;
            query = query.Where(item => item.CreatedAt >= from);
        }

        if (DateTime.TryParse(dateTo, out var parsedTo))
        {
            var to = parsedTo.Date.AddDays(1);
            query = query.Where(item => item.CreatedAt < to);
        }

        return query;
    }

    private static IQueryable<UserNotification> ApplyDomainFilter(
        IQueryable<UserNotification> query,
        string? domain)
    {
        return NormalizeNotificationDomain(domain) switch
        {
            "task" => query.Where(item =>
                item.TaskJournalItemId.HasValue
                || item.ObjectType == "task"
                || item.Type == UserNotificationTypes.TaskAssigned
                || item.Type == UserNotificationTypes.TaskReminder
                || item.Type == UserNotificationTypes.TaskChanged
                || item.Type == UserNotificationTypes.TaskComment
                || item.Type == UserNotificationTypes.TaskCompleted
                || item.Type == UserNotificationTypes.TaskCancelled
                || item.Type == UserNotificationTypes.TaskScheduleConflict
                || item.Type == UserNotificationTypes.TaskApprovalRequested
                || item.Type == UserNotificationTypes.TaskApproved
                || item.Type == UserNotificationTypes.TaskRevisionRequested
                || item.Type == UserNotificationTypes.TaskApprovalOverdue),
            "calendar" => query.Where(item =>
                item.ObjectType == "calendar"
                || item.Type.Contains("Calendar")
                || item.Type == UserNotificationTypes.CalendarAccessChanged),
            "note" => query.Where(item =>
                item.ObjectType == "note"
                || item.Type.StartsWith("note")
                || item.Type == UserNotificationTypes.NoteMention
                || item.Type == UserNotificationTypes.NoteAssigned
                || item.Type == UserNotificationTypes.NoteReminder
                || item.Type == UserNotificationTypes.NoteImportantChanged),
            "finance" => query.Where(item =>
                item.ObjectType == "payment"
                || item.ObjectType == "invoice"
                || item.ObjectType == "account"
                || item.ObjectType == "act"
                || item.ObjectType == "contract"
                || item.Type == UserNotificationTypes.PaymentAssigned
                || item.Type == UserNotificationTypes.PaymentChanged
                || item.Type == UserNotificationTypes.InvoiceCreated
                || item.Type == UserNotificationTypes.InvoiceChanged
                || item.Type == UserNotificationTypes.ActCreated
                || item.Type == UserNotificationTypes.ActChanged
                || item.Type == UserNotificationTypes.ContractCreated
                || item.Type == UserNotificationTypes.ContractChanged
                || item.Type == UserNotificationTypes.ContractExpiring
                || item.Type == UserNotificationTypes.PaymentAdvanceReviewRequired
                || item.Type == UserNotificationTypes.PaymentAdvanceReviewEscalation),
            "case" => query.Where(item =>
                item.ObjectType == "case"
                || item.ObjectType == "client-case"
                || item.ObjectType == "client-case-document"
                || item.Type == UserNotificationTypes.CaseInactivityControl
                || item.Type == UserNotificationTypes.CaseAccessRequested
                || item.Type == UserNotificationTypes.CaseAccessResolved
                || item.Type == UserNotificationTypes.CaseCourtEvent
                || item.Type == UserNotificationTypes.CourtHearing
                || item.Type == UserNotificationTypes.CourtStatusChanged
                || item.Type == UserNotificationTypes.CourtDecisionRecorded
                || item.Type == UserNotificationTypes.CourtDecisionPublished
                || item.Type == UserNotificationTypes.CourtSyncFailed
                || item.Type == UserNotificationTypes.CaseProceduralDeadline
                || item.Type == UserNotificationTypes.CaseDocument
                || item.Type == UserNotificationTypes.CasePostalStatus
                || item.Type == UserNotificationTypes.CaseInactivityReminder),
            "system" => query.Where(item =>
                item.Type == UserNotificationTypes.SystemAdminWarning
                || (item.ObjectType == string.Empty
                    && !item.ObjectId.HasValue
                    && !item.TaskJournalItemId.HasValue)),
            _ => query
        };
    }

    private static IQueryable<UserNotification> ApplyRequiresActionFilter(
        IQueryable<UserNotification> query,
        bool? requiresAction,
        PaymentContext context,
        int userId)
    {
        if (requiresAction != true)
        {
            return query;
        }

        var requiresActionTypes = UserNotificationTypes.RequiresActionTypes;
        return query.Where(item =>
            requiresActionTypes.Contains(item.Type)
            && (item.Type != UserNotificationTypes.TaskCompleted
                || context.TaskStatusNotificationOutboxes.Any(entry => entry.EventKey == item.EventKey
                    && entry.TaskJournalItemId == item.TaskJournalItemId
                    && TaskCompletionNotificationPolicy.OrdinaryEventTypes.Contains(entry.EventType)))
            && (item.Type != UserNotificationTypes.TaskApprovalRequested
                || (item.TaskJournalItemId.HasValue
                    && context.TaskJournalParticipants.Any(participant =>
                        participant.TaskJournalItemId == item.TaskJournalItemId.Value
                        && participant.UserId == userId
                        && participant.Role == "approver"
                        && participant.ApprovalStatus != "approved"
                        && !context.TaskJournalParticipants.Any(previous =>
                            previous.TaskJournalItemId == item.TaskJournalItemId.Value
                            && previous.Role == "approver"
                            && previous.ApprovalStatus != "approved"
                            && (previous.SortOrder < participant.SortOrder
                                || (previous.SortOrder == participant.SortOrder && previous.Id < participant.Id)))))));
    }

    private static string? NormalizeNotificationDomain(string? domain)
    {
        var value = domain?.Trim().ToLowerInvariant();
        return value is "task" or "calendar" or "note" or "finance" or "case" or "system"
            ? value
            : null;
    }

    private static IQueryable<UserNotification> ApplyTaskReferenceFilters(
        IQueryable<UserNotification> query,
        PaymentContext context,
        int? employeeId,
        int? clientId,
        string? taskRole)
    {
        var hasEmployeeFilter = employeeId.HasValue && employeeId.Value > 0;
        var hasClientFilter = clientId.HasValue && clientId.Value > 0;
        var role = NormalizeTaskRole(taskRole);

        if (!hasEmployeeFilter && !hasClientFilter && role is null)
        {
            return query;
        }

        // Фильтры журнала применяются и к историческим уведомлениям: завершённая или
        // отменённая задача не должна исчезать из поиска по сотруднику, клиенту и роли.
        var taskQuery = context.TaskJournalItems
            .IgnoreQueryFilters()
            .AsNoTracking()
            .AsQueryable();

        if (hasClientFilter)
        {
            var selectedClientId = clientId!.Value;
            taskQuery = taskQuery.Where(task =>
                task.ClientId == selectedClientId
                || (task.ClientCaseId.HasValue
                    && task.ClientCase != null
                    && task.ClientCase.ClientId == selectedClientId));
        }

        if (role is not null)
        {
            taskQuery = ApplyTaskRoleFilter(taskQuery, role, hasEmployeeFilter ? employeeId!.Value : null);
        }
        else if (hasEmployeeFilter)
        {
            var selectedEmployeeId = employeeId!.Value;
            taskQuery = taskQuery.Where(task =>
                task.AssigneeUserId == selectedEmployeeId
                || task.AuthorUserId == selectedEmployeeId
                || task.Participants.Any(participant => participant.UserId == selectedEmployeeId));
        }

        var taskIds = taskQuery.Select(task => task.Id);
        return query.Where(item =>
            item.TaskJournalItemId.HasValue
            && taskIds.Contains(item.TaskJournalItemId.Value));
    }

    private static IQueryable<TaskJournalItem> ApplyTaskRoleFilter(
        IQueryable<TaskJournalItem> query,
        string role,
        int? employeeId)
    {
        return role switch
        {
            "assignee" => employeeId.HasValue
                ? query.Where(task =>
                    task.AssigneeUserId == employeeId.Value
                    || task.Participants.Any(participant =>
                        participant.UserId == employeeId.Value
                        && participant.Role == "assignee"))
                : query.Where(task =>
                    task.AssigneeUserId.HasValue
                    || task.Participants.Any(participant => participant.Role == "assignee")),
            "author" => employeeId.HasValue
                ? query.Where(task => task.AuthorUserId == employeeId.Value)
                : query.Where(task => task.AuthorUserId.HasValue),
            "observer" => employeeId.HasValue
                ? query.Where(task => task.Participants.Any(participant =>
                    participant.UserId == employeeId.Value
                    && participant.Role == "observer"))
                : query.Where(task => task.Participants.Any(participant => participant.Role == "observer")),
            "approver" => employeeId.HasValue
                ? query.Where(task => task.Participants.Any(participant =>
                    participant.UserId == employeeId.Value
                    && participant.Role == "approver"))
                : query.Where(task => task.Participants.Any(participant => participant.Role == "approver")),
            _ => query
        };
    }

    private static string? NormalizeTaskRole(string? taskRole)
    {
        var value = taskRole?.Trim().ToLowerInvariant();
        return value is "assignee" or "author" or "observer" or "approver"
            ? value
            : null;
    }

    private IQueryable<UserNotification> ApplyDisabledTypeFilter(
        IQueryable<UserNotification> query,
        IReadOnlyCollection<string> disabledTypes)
    {
        if (disabledTypes.Count == 0)
        {
            return query;
        }

        var allowsChangedFallback = disabledTypes.Contains(UserNotificationTypes.TaskCompleted, StringComparer.OrdinalIgnoreCase)
            && !disabledTypes.Contains(UserNotificationTypes.TaskChanged, StringComparer.OrdinalIgnoreCase);
        return query.Where(item => !disabledTypes.Contains(item.Type)
            || (allowsChangedFallback && item.Type == UserNotificationTypes.TaskCompleted
                && _context.TaskStatusNotificationOutboxes.Any(entry => entry.EventKey == item.EventKey
                    && entry.TaskJournalItemId == item.TaskJournalItemId
                    && entry.EventType == TaskCompletionNotificationPolicy.CoalescedEventType
                    && entry.ActorUserId != item.RecipientUserId)));
    }

    private static IQueryable<UserNotification> WhereNotificationTargetVisible(
        IQueryable<UserNotification> query,
        PaymentContext context,
        NotificationTargetVisibility visibility)
    {
        // Postal updates are for current responsible users, including when they can see all cases.
        // Require an explicit grant here too: the general visibility fallback for an empty role is Own.
        var userId = visibility.UserId;
        var broadAccess = visibility.SeesAllTargets;
        var recipientSuffix = FormattableString.Invariant($":{userId}:");
        var readableChats = InternalChatAccess.ActiveAuthorizedMembers(context)
            .Where(member => member.UserId == userId)
            .Select(member => new
            {
                member.ThreadId,
                Cutoff = member.HistoryHiddenThroughMessageId ?? 0,
                Standalone = member.User.IsActive && member.User.IsApproved && !member.Thread.TaskJournalItemId.HasValue
                    && (member.Thread.Kind == InternalChatThreadKinds.Direct || member.Thread.Kind == InternalChatThreadKinds.Channel)
            });
        var sources = context.InternalChatMessages.Where(source => source.DeletedAt == null)
            .Select(source => new
            {
                source.Id,
                source.ThreadId,
                source.AuthorUserId,
                EventPrefix = "chat:" + source.Id.ToString() + recipientSuffix,
                ReminderPrefix = "chat:" + source.Id.ToString() + ":no-reply:"
            });
        // A positive cutoff requires a live source. Standalone chat messages for scoped readers
        // also need a verified source because they do not carry a separately visible task.
        query = query.Where(item => item.ObjectType != "internalChat"
            || item.RecipientUserId == userId && item.ObjectId.HasValue && readableChats.Any(member =>
                member.ThreadId == item.ObjectId.Value
                && (broadAccess || item.TaskJournalItemId.HasValue || member.Standalone && !item.ObserverTaskId.HasValue)
                && (member.Cutoff == 0 && (broadAccess || item.TaskJournalItemId.HasValue)
                    || sources.Any(source => source.ThreadId == member.ThreadId && source.Id > member.Cutoff
                        && ((item.Type == UserNotificationTypes.ChatNoReplyReminder && source.AuthorUserId == userId
                                && item.EventKey.StartsWith(source.ReminderPrefix)
                                && Regex.IsMatch(item.EventKey, "^chat:[0-9]+:no-reply:[0-9]{12}$"))
                            || (item.Type == UserNotificationTypes.ChatTaskCreated && item.TaskJournalItemId.HasValue
                                && item.EventKey == source.EventPrefix + "task-created")
                            || ((item.Type == UserNotificationTypes.ChatMessage || item.Type == UserNotificationTypes.ChatMention
                                    || item.Type == UserNotificationTypes.ChatReply)
                                && item.EventKey == source.EventPrefix + item.Type))))));
        var postalReaders = context.Users.Where(user => user.Id == userId && user.IsActive && user.IsApproved
            && user.Role != null && (user.Role.Name == "admin" || user.Role.Permissions.Any(permission =>
                permission.Section == RolePermissionCatalog.Cases && permission.CanView)));
        var responsibleCases = context.ClientCases.Where(clientCase => clientCase.ResponsibleUserId == userId
            || (clientCase.Client != null && clientCase.Client.ResponsibleUserId == userId)
            || (clientCase.LegalEntity != null && clientCase.LegalEntity.ResponsibleUserId == userId));
        query = query.Where(item => item.Type != UserNotificationTypes.CasePostalStatus
            || (item.RecipientUserId == userId && item.ObjectType == "case" && !item.TaskJournalItemId.HasValue
                && item.ObjectId.HasValue && postalReaders.Any() && responsibleCases.Any(c => c.Id == item.ObjectId.Value)));

        var visibleNoteIds = context.StickyNotes
            .Where(note =>
                visibility.CanViewNotes
                && note.Board != null
                && !note.Board.IsArchived
                && (note.Board.Visibility == StickyNoteBoardVisibility.Shared
                    || note.Board.OwnerUserId == visibility.UserId
                    || note.Board.Members.Any(member => member.UserId == visibility.UserId)))
            .Select(note => note.Id);

        if (visibility.SeesAllTargets)
        {
            // The general inbox sections do not include Requests.
            if (visibility.Tasks?.IsAdmin != true)
            {
                var readers = context.SalesRequestReaders().Where(reader => reader.UserId == userId);
                var hiddenTaskIds = context.TaskJournalItems.IgnoreQueryFilters()
                    .Where(task => task.SalesRequestId.HasValue && !readers.Any(reader => reader.RequestId == task.SalesRequestId))
                    .Select(task => task.Id);
                query = query.Where(item => (!item.TaskJournalItemId.HasValue || !hiddenTaskIds.Contains(item.TaskJournalItemId.Value))
                    && (item.ObjectType != "task" || !item.ObjectId.HasValue || !hiddenTaskIds.Contains(item.ObjectId.Value)));
            }
            return query.Where(item =>
                item.ObjectType != "note"
                || (item.ObjectId.HasValue && visibleNoteIds.Contains(item.ObjectId.Value)));
        }

        // SecurityAlerts.QueueAsync issues recipient-only warnings with an uppercase
        // SHA-256 fingerprint and a lowercase GUID. Do not let a linked task or an
        // empty object type bypass this check for entries in the security namespace.
        const string securityKey = "^security:[0-9A-F]{64}:[0-9a-f]{32}$";
        query = query.Where(item =>
            (item.ObjectType != "system" && !item.EventKey.StartsWith("security:"))
            || (item.RecipientUserId == visibility.UserId && visibility.UserId > 0
                && item.ObjectType == "system"
                && item.Type == UserNotificationTypes.SystemAdminWarning
                && !item.ObjectId.HasValue && !item.TaskJournalItemId.HasValue && !item.ObserverTaskId.HasValue
                && item.EventKey.Length == 106 && Regex.IsMatch(item.EventKey, securityKey)));

        if (visibility.HasNoAccess)
        {
            return query.Where(item =>
                !item.TaskJournalItemId.HasValue
                && (item.ObjectType == "internalChat"
                    || !item.ObjectId.HasValue && (item.ObjectType == string.Empty || item.ObjectType == "system")));
        }

        var visibleTaskIds = context.TaskJournalItems
            .IgnoreQueryFilters()
            .ApplyTaskVisibility(visibility.Tasks, context)
            .Select(task => task.Id);
        var visibleCaseIds = context.ClientCases
            .ApplyClientCaseVisibility(visibility.Cases)
            .Select(clientCase => clientCase.Id);
        var visibleCaseDocumentIds = context.ClientCaseDocuments
            .Where(document => visibleCaseIds.Contains(document.ClientCaseId))
            .Select(document => document.Id);
        var visibleAccountIds = context.Payments
            .ApplyPaymentVisibility(visibility.Accounts)
            .Select(payment => payment.Id);
        var visiblePaymentIds = context.Payments
            .ApplyPaymentVisibility(visibility.Payments)
            .Select(payment => payment.Id);
        var visibleActIds = context.Acts
            .ApplyActVisibility(visibility.Acts)
            .Select(act => act.Id);
        var visibleContractIds = context.Contracts
            .ApplyContractVisibility(visibility.Contracts)
            .Select(contract => contract.Id);

        return query.Where(item =>
            (!item.TaskJournalItemId.HasValue
                && !item.ObjectId.HasValue
                && (item.ObjectType == string.Empty || item.ObjectType == "system"))
            || (item.ObjectType == "internalChat" && !item.TaskJournalItemId.HasValue)
            || (item.TaskJournalItemId.HasValue
                && visibleTaskIds.Contains(item.TaskJournalItemId.Value))
            || (!item.TaskJournalItemId.HasValue
                && item.ObjectType == "task"
                && item.ObjectId.HasValue
                && visibleTaskIds.Contains(item.ObjectId.Value))
            || (item.ObjectType == "case"
                && item.ObjectId.HasValue
                && visibleCaseIds.Contains(item.ObjectId.Value))
            || (item.ObjectType == "client-case"
                && item.ObjectId.HasValue
                && visibleCaseIds.Contains(item.ObjectId.Value))
            || (item.ObjectType == "client-case-document"
                && item.ObjectId.HasValue
                && visibleCaseDocumentIds.Contains(item.ObjectId.Value))
            || (item.ObjectType == "invoice"
                && item.ObjectId.HasValue
                && visibleAccountIds.Contains(item.ObjectId.Value))
            || (item.ObjectType == "account"
                && item.ObjectId.HasValue
                && visibleAccountIds.Contains(item.ObjectId.Value))
            || (item.ObjectType == "payment"
                && item.ObjectId.HasValue
                && (visiblePaymentIds.Contains(item.ObjectId.Value)
                    || visibleAccountIds.Contains(item.ObjectId.Value)))
            || (item.ObjectType == "act"
                && item.ObjectId.HasValue
                && visibleActIds.Contains(item.ObjectId.Value))
            || (item.ObjectType == "contract"
                && item.ObjectId.HasValue
                && visibleContractIds.Contains(item.ObjectId.Value))
            || (item.ObjectType == "note"
                && item.ObjectId.HasValue
                && visibleNoteIds.Contains(item.ObjectId.Value)));
    }

    private static void MarkAsRead(UserNotification item)
    {
        item.SnoozedUntil = null;
        if (item.IsRead)
        {
            return;
        }

        item.IsRead = true;
        item.ReadAt = DateTime.UtcNow;
    }

    private static UserNotificationDto Map(
        UserNotification item,
        UserNotificationPreferenceSnapshot? preferences = null,
        UserNotificationDoNotDisturbSnapshot? quietHours = null,
        TimeZoneInfo? timeZone = null,
        string? completionEventType = null)
    {
        var type = UserNotificationTypes.Find(item.Type);
        var effectivePreferences = preferences ?? UserNotificationPreferenceSettings.Empty;
        var effectiveQuietHours = quietHours ?? UserNotificationDoNotDisturbSettings.Disabled;
        var effectiveTimeZone = timeZone ?? TimeZoneInfo.Utc;
        var ordinaryCompletion = completionEventType is TaskCompletionNotificationPolicy.OrdinaryEventType or TaskCompletionNotificationPolicy.CoalescedEventType;
        var coalescedCompletion = completionEventType == TaskCompletionNotificationPolicy.CoalescedEventType;
        var nowUtc = DateTime.UtcNow;
        var presentation = item.Type == UserNotificationTypes.TaskCompleted
            ? TaskCompletionNotificationPolicy.ResolvePresentation(
                item.Type,
                ordinaryCompletion,
                TaskCompletionNotificationPolicy.ResolveEnabledChannels(effectivePreferences, item.Type, effectiveQuietHours, effectiveTimeZone, nowUtc),
                coalescedCompletion,
                coalescedCompletion
                    ? TaskCompletionNotificationPolicy.ResolveEnabledChannels(effectivePreferences, UserNotificationTypes.TaskChanged, effectiveQuietHours, effectiveTimeZone, nowUtc)
                    : null)
            : TaskCompletionNotificationPolicy.ResolvePresentation(
            item.Type,
            ordinaryCompletion,
            UserNotificationPreferenceSettings.IsChannelEnabled(effectivePreferences, item.Type, NotificationChannels.InApp),
            type?.PreferenceChannels.Contains(NotificationChannels.ForcedModal, StringComparer.OrdinalIgnoreCase) == true
                && UserNotificationPreferenceSettings.IsChannelEnabled(effectivePreferences, item.Type, NotificationChannels.ForcedModal),
            type?.EffectiveChannels.Contains(NotificationChannels.Toast, StringComparer.OrdinalIgnoreCase) != false
                && UserNotificationPreferenceSettings.IsChannelEnabled(effectivePreferences, item.Type, NotificationChannels.Toast)
                && !UserNotificationDoNotDisturbSettings.IsChannelMuted(
                    effectiveQuietHours, type, NotificationChannels.Toast, nowUtc, effectiveTimeZone));
        return new UserNotificationDto
        {
            Id = item.Id,
            Type = item.Type,
            TypeLabel = type?.Label ?? item.Type,
            EventKey = item.EventKey,
            Title = item.Title,
            BodyPreview = item.BodyPreview,
            Tone = item.Tone,
            ToastEnabled = presentation.ToastEnabled,
            ForcedModalEnabled = presentation.ForcedModalEnabled,
            ObjectType = item.ObjectType,
            ObjectId = item.ObjectId,
            TaskId = item.TaskJournalItemId,
            MetadataJson = item.MetadataJson,
            IsRead = item.IsRead,
            ReadAt = item.ReadAt,
            IsArchived = item.IsArchived,
            ArchivedAt = item.ArchivedAt,
            SnoozedUntil = item.SnoozedUntil,
            CreatedAt = item.CreatedAt
        };
    }

    private static UserNotificationTypeDto MapType(UserNotificationTypeDefinition item)
        => new()
        {
            Key = item.Key,
            Label = item.Label,
            Description = item.Description,
            Tone = item.Tone,
            Priority = item.Priority,
            Domain = item.Domain,
            DomainLabel = item.DomainLabel,
            Channels = item.PreferenceChannels,
            Deduplicate = item.Deduplicate,
            Digestible = item.Digestible,
            ShowToastByDefault = item.ShowToastByDefault,
            ToastPriority = item.ToastPriority,
            PushEligible = item.PushEligible,
            PushPriority = item.PushPriority,
            GroupingWindowSeconds = item.GroupingWindowSeconds,
            RequiresAction = item.RequiresAction
        };

    private sealed record NotificationTargetVisibility(
        int UserId,
        bool CanViewNotes,
        DataVisibilityAccess? Tasks,
        DataVisibilityAccess? Cases,
        DataVisibilityAccess? Accounts,
        DataVisibilityAccess? Payments,
        DataVisibilityAccess? Acts,
        DataVisibilityAccess? Contracts)
    {
        public bool HasNoAccess
            => !CanViewNotes
                && Tasks is null
                && Cases is null
                && Accounts is null
                && Payments is null
                && Acts is null
                && Contracts is null;

        public bool SeesAllTargets
            => Tasks?.SeesAll == true
                && Cases?.SeesAll == true
                && Accounts?.SeesAll == true
                && Payments?.SeesAll == true
                && Acts?.SeesAll == true
                && Contracts?.SeesAll == true;
    }
}
