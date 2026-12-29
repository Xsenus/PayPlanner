using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Notifications;

namespace PayPlanner.Api.Controllers;

public partial class NotificationInboxController
{
    private const string TaskRegister = "tasks";
    private const string InvoiceRegister = "invoices";
    private const string MessageRegister = "messages";

    public sealed record MenuUnreadReadRequest(int Cutoff, string? InvoiceMode, DateTimeOffset? InvoiceCreatedThrough = null);

    [HttpGet("unread-register/{section}")]
    public async Task<ActionResult<MenuUnreadRegisterDto>> GetMenuUnreadRegister(
        string section, [FromQuery] int? cutoff = null, [FromQuery] int? before = null,
        [FromQuery] int pageSize = 25, [FromQuery] string? invoiceMode = null,
        [FromQuery] DateTimeOffset? invoiceCreatedThrough = null, CancellationToken ct = default)
    {
        var userId = User.GetUserId();
        if (!userId.HasValue) return Unauthorized();
        if (cutoff < 0 || before <= 0) return BadRequest();
        pageSize = Math.Clamp(pageSize, 1, 50);

        if (section == MessageRegister)
        {
            var messages = CountedChatMessages(userId.Value);
            cutoff ??= await messages.Select(item => (int?)item.Id).MaxAsync(ct) ?? 0;
            var snapshot = messages.Where(item => item.Id <= cutoff);
            var members = CountedChatMemberships(userId.Value);
            var others = _context.InternalChatMembers.WhereAuthorizedChatMembership(_context)
                .Where(item => item.UserId != userId && item.User.IsActive && item.User.IsApproved);
            var chats = members.Where(member => snapshot.Any(item => item.ThreadId == member.ThreadId));
            if (before.HasValue) chats = chats.Where(member => member.ThreadId < before);
            var rows = chats.OrderByDescending(member => member.ThreadId).Select(member => new MenuUnreadRegisterItem(
                member.ThreadId, member.Thread.Kind == InternalChatThreadKinds.Direct
                    ? others.Where(other => other.ThreadId == member.ThreadId)
                        .Select(other => other.User.FullName == "" ? other.User.Email : other.User.FullName)
                        .FirstOrDefault() ?? member.Thread.Name : member.Thread.Name,
                snapshot.Count(item => item.ThreadId == member.ThreadId)));
            return Ok(await ReadMenuPageAsync(rows, cutoff.Value, pageSize, null, ct));
        }

        if (section is not (TaskRegister or InvoiceRegister)) return NotFound();
        var visibility = await ResolveNotificationTargetVisibilityAsync(ct);
        var unread = await BuildVisibleUnreadQueryAsync(userId.Value, visibility, ct);
        if (section == TaskRegister)
        {
            var notifications = CountedTaskNotifications(unread, visibility.Tasks);
            cutoff ??= await notifications.Select(item => (int?)item.Id).MaxAsync(ct) ?? 0;
            var taskIds = notifications.Where(item => item.Id <= cutoff)
                .Select(item => item.TaskJournalItemId ?? item.ObjectId);
            var tasks = _context.TaskJournalItems.AsNoTracking().Where(task => taskIds.Contains(task.Id));
            if (before.HasValue) tasks = tasks.Where(task => task.Id < before);
            var rows = tasks.OrderByDescending(task => task.Id)
                .Select(task => new MenuUnreadRegisterItem(task.Id, task.Title, 1));
            return Ok(await ReadMenuPageAsync(rows, cutoff.Value, pageSize, null, ct));
        }

        var settings = await InvoiceMenuCounter.LoadAsync(_context, ct);
        if (cutoff.HasValue && invoiceMode != settings.Mode)
        {
            return Conflict("Режим счётчика счетов изменился. Обновите список.");
        }
        var isUnopened = settings.Mode == InvoiceMenuCounter.Unopened;
        var now = DateTime.UtcNow;
        if (isUnopened)
        {
            if (!cutoff.HasValue) invoiceCreatedThrough = new DateTimeOffset(now);
            if (!IsInvoiceCreationBoundaryValid(invoiceCreatedThrough, settings, now))
            {
                return Conflict("Граница просмотра счетов устарела. Обновите список.");
            }
        }
        else if (!cutoff.HasValue)
        {
            cutoff = await InvoiceMenuCounter.CreationNotifications(unread).Select(item => (int?)item.Id).MaxAsync(ct) ?? 0;
        }

        var registerUnread = isUnopened ? unread : unread.Where(item => item.Id <= cutoff);
        var invoices = InvoiceMenuCounter.CountedCards(_context, visibility.Accounts, userId.Value, registerUnread, settings);
        if (isUnopened) invoices = InvoiceMenuCounter.CreatedThrough(invoices, invoiceCreatedThrough!.Value.UtcDateTime);
        cutoff ??= await invoices.Select(item => (int?)item.Id).MaxAsync(ct) ?? 0;
        if (isUnopened) invoices = invoices.Where(item => item.Id <= cutoff);
        if (before.HasValue) invoices = invoices.Where(item => item.Id < before);
        var invoiceRows = invoices.OrderByDescending(item => item.Id).Select(item => new MenuUnreadRegisterItem(
            item.Id, item.Invoice != null ? item.Invoice.Number : item.Account!, 1));
        return Ok(await ReadMenuPageAsync(invoiceRows, cutoff.Value, pageSize, settings.Mode, ct,
            isUnopened ? invoiceCreatedThrough : null));
    }

    [HttpPost("unread-register/{section}/read")]
    public async Task<ActionResult<UserNotificationBulkActionResultDto>> ReadMenuUnreadRegister(
        string section, [FromBody] MenuUnreadReadRequest request, CancellationToken ct)
    {
        var userId = User.GetUserId();
        if (!userId.HasValue) return Unauthorized();
        if (request.Cutoff < 0) return BadRequest();
        var now = DateTime.UtcNow;

        if (section == MessageRegister)
        {
            var messages = _context.InternalChatMessages.UnreadChatMessagesFor(userId.Value)
                .Where(item => item.Id <= request.Cutoff);
            var eligibleThreadIds = CountedChatMemberships(userId.Value).Select(member => member.ThreadId);
            var changed = await _context.InternalChatMembers
                .Where(member => member.UserId == userId && eligibleThreadIds.Contains(member.ThreadId))
                .Where(member => messages.Any(item => item.ThreadId == member.ThreadId
                    && item.Id > (member.HistoryHiddenThroughMessageId ?? 0) && item.Id > (member.LastReadMessageId ?? 0)))
                .ExecuteUpdateAsync(setters => setters
                    .SetProperty(member => member.LastReadMessageId,
                        member => messages.Where(item => item.ThreadId == member.ThreadId)
                            .Max(item => (int?)item.Id))
                    .SetProperty(member => member.UpdatedAt, now), ct);
            return Ok(new UserNotificationBulkActionResultDto { UpdatedCount = changed });
        }

        if (section is not (TaskRegister or InvoiceRegister)) return NotFound();
        var visibility = await ResolveNotificationTargetVisibilityAsync(ct);
        var unread = await BuildVisibleUnreadQueryAsync(userId.Value, visibility, ct);
        var selectedUnread = unread.Where(item => item.Id <= request.Cutoff);
        if (section == TaskRegister)
        {
            return Ok(new UserNotificationBulkActionResultDto
            {
                UpdatedCount = await ReadCountedNotificationsAsync(CountedTaskNotifications(selectedUnread, visibility.Tasks), now, ct),
            });
        }

        var settings = await InvoiceMenuCounter.LoadAsync(_context, ct);
        if (request.InvoiceMode != settings.Mode)
        {
            return Conflict("Режим счётчика счетов изменился. Обновите список.");
        }

        if (settings.Mode == InvoiceMenuCounter.Unopened)
        {
            if (!IsInvoiceCreationBoundaryValid(request.InvoiceCreatedThrough, settings, now))
            {
                return Conflict("Граница просмотра счетов устарела. Обновите список.");
            }
            var cards = InvoiceMenuCounter.CountedCards(_context, visibility.Accounts, userId.Value, unread, settings)
                .Where(item => item.Id <= request.Cutoff);
            cards = InvoiceMenuCounter.CreatedThrough(cards, request.InvoiceCreatedThrough!.Value.UtcDateTime);
            return Ok(new UserNotificationBulkActionResultDto
            {
                UpdatedCount = await InvoiceMenuCounter.RecordViewsAsync(_context, userId.Value, cards, ct),
            });
        }

        var invoiceIds = InvoiceMenuCounter.CountedCards(_context, visibility.Accounts, userId.Value, selectedUnread, settings)
            .Select(item => (int?)item.Id);
        var invoiceNotifications = InvoiceMenuCounter.CreationNotifications(selectedUnread)
            .Where(item => invoiceIds.Contains(item.ObjectId));
        return Ok(new UserNotificationBulkActionResultDto
        {
            UpdatedCount = await ReadCountedNotificationsAsync(invoiceNotifications, now, ct),
        });
    }

    private IQueryable<UserNotification> CountedTaskNotifications(IQueryable<UserNotification> unread, DataVisibilityAccess? visibility)
    {
        var visibleTaskIds = _context.TaskJournalItems.AsNoTracking()
            .ApplyTaskVisibility(visibility, _context).Select(task => (int?)task.Id);
        return unread.Where(item => item.Type == UserNotificationTypes.TaskAssigned
            && (item.TaskJournalItemId.HasValue || item.ObjectType == "task")
            && visibleTaskIds.Contains(item.TaskJournalItemId ?? item.ObjectId));
    }

    private IQueryable<InternalChatMember> CountedChatMemberships(int userId) =>
        _context.InternalChatMembers.WhereAuthorizedChatMembership(_context).VisibleChatThreadsFor(userId)
            .Where(member => !member.IsArchived && member.User.IsActive && member.User.IsApproved);

    private IQueryable<InternalChatMessage> CountedChatMessages(int userId)
    {
        var memberships = CountedChatMemberships(userId);
        return _context.InternalChatMessages.UnreadChatMessagesFor(userId)
            .Where(item => memberships.Any(member => member.ThreadId == item.ThreadId
                && item.Id > (member.HistoryHiddenThroughMessageId ?? 0) && item.Id > (member.LastReadMessageId ?? 0)));
    }

    private static Task<int> ReadCountedNotificationsAsync(IQueryable<UserNotification> notifications, DateTime now, CancellationToken ct)
        => notifications.ExecuteUpdateAsync(setters => setters
            .SetProperty(item => item.IsRead, true).SetProperty(item => item.ReadAt, now)
            .SetProperty(item => item.SnoozedUntil, (DateTime?)null), ct);

    private static async Task<MenuUnreadRegisterDto> ReadMenuPageAsync(
        IQueryable<MenuUnreadRegisterItem> rows, int cutoff, int pageSize, string? invoiceMode, CancellationToken ct,
        DateTimeOffset? invoiceCreatedThrough = null)
    {
        var items = await rows.Take(pageSize + 1).ToListAsync(ct);
        var hasMore = items.Count > pageSize;
        if (hasMore) items.RemoveAt(pageSize);
        return new(items, cutoff, hasMore ? items[^1].Id : null, invoiceMode, invoiceCreatedThrough);
    }

    private static bool IsInvoiceCreationBoundaryValid(
        DateTimeOffset? boundary, InvoiceMenuCounterSettings settings, DateTime now)
        => boundary is { } time && settings.TrackingStartedAt is { } start
            && time.UtcDateTime >= start && time.UtcDateTime <= now;
}
