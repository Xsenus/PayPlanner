using System.Data;
using System.Globalization;
using System.Security.Claims;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Xml.Linq;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services.Tasks;

namespace PayPlanner.Api.Services;

public sealed partial class YandexCalendarSyncService
{
    private const string YandexReviewOperation = "review-external-change";
    private const string YandexReviewStatus = "yandex-review";
    private const string YandexDetachedStatus = "yandex-detached";

    private Task<bool> IsYandexConnectionActiveAsync(int connectionId, CancellationToken ct)
        => _db.YandexCalendarConnections.AsNoTracking().AnyAsync(connection =>
            connection.Id == connectionId && connection.IsEnabled && connection.SyncEnabled, ct);

    private async Task<YandexTaskAccess?> ResolveYandexTaskAccessAsync(int userId, CancellationToken ct)
    {
        var principal = new ClaimsPrincipal(new ClaimsIdentity(
            [new Claim(ClaimTypes.NameIdentifier, userId.ToString(CultureInfo.InvariantCulture))], "calendar-sync"));
        var visibility = await _db.ResolveDataVisibilityAsync(principal, RolePermissionCatalog.Tasks, ct);
        if (visibility is null) return null;

        var permission = await _db.GetUserSectionPermissionAsync(userId, RolePermissionCatalog.Tasks, ct);
        var restrictExecutor = !string.Equals(await _db.SystemSettings.AsNoTracking()
            .Where(setting => setting.Key == "tasks.restrictExecutorEditing")
            .Select(setting => setting.Value).FirstOrDefaultAsync(ct), "false", StringComparison.OrdinalIgnoreCase);
        return new(visibility, permission, restrictExecutor);
    }

    private bool CanReviewTask(YandexTaskAccess access, TaskJournalItem task)
    {
        if (access.Visibility.IsAdmin) return true;
        var userId = access.Visibility.UserId;
        var authored = task.AuthorUserId == userId;
        var assigned = task.AssigneeUserId == userId || task.Participants.Any(participant =>
            participant.UserId == userId && string.Equals(participant.Role, "assignee", StringComparison.OrdinalIgnoreCase));
        return authored || assigned
            ? access.Permission?.CanEdit == true && (authored || !access.RestrictExecutor)
            : access.Permission?.CanEditOthers == true;
    }

    private async Task<IDbContextTransaction> BeginYandexImportTransactionAsync(int connectionId, CancellationToken ct)
    {
        var transaction = await _db.Database.BeginTransactionAsync(
            _db.Database.IsSqlite() ? IsolationLevel.Serializable : IsolationLevel.ReadCommitted, ct);
        try
        {
            if (_db.Database.IsNpgsql())
            {
                // The UID is only unique within a calendar. Serialize rechecks for a
                // connection across the scheduler, manual sync and review requests.
                await _db.Database.ExecuteSqlInterpolatedAsync(
                    $"SELECT \"Id\" FROM \"YandexCalendarConnections\" WHERE \"Id\" = {connectionId} FOR NO KEY UPDATE", ct);
            }
            return transaction;
        }
        catch
        {
            await transaction.DisposeAsync();
            throw;
        }
    }

    private async Task<YandexImportLinks> LoadYandexImportLinksAsync(YandexCalendarConnection connection,
        YandexCalendarSyncCalendar calendar, YandexEventItem[] events, CancellationToken ct)
    {
        var eventIds = events.Select(item => item.Id).Distinct().ToArray();
        var taskIds = events.Select(item => item.PayPlannerTaskId).OfType<int>().Distinct().ToArray();
        var links = await _db.YandexCalendarTaskLinks
            .Where(item => item.ConnectionId == connection.Id && (taskIds.Contains(item.TaskJournalItemId) ||
                (item.YandexCalendarId == calendar.YandexCalendarId && eventIds.Contains(item.YandexEventId))))
            .Include(item => item.TaskJournalItem).ThenInclude(task => task.Participants)
            .OrderBy(item => item.Id).ToListAsync(ct);
        var reviewTaskIds = links.Where(link => link.SyncStatus == YandexReviewStatus)
            .Select(link => link.TaskJournalItemId).ToArray();
        var reviews = reviewTaskIds.Length == 0 ? [] : await PendingYandexReviews(connection.Id).AsNoTracking()
            .Where(log => log.TaskJournalItemId.HasValue && reviewTaskIds.Contains(log.TaskJournalItemId.Value))
            .ToListAsync(ct);
        return new(links.ToDictionary(item => item.TaskJournalItemId),
            links.Where(item => item.YandexCalendarId == calendar.YandexCalendarId)
                .GroupBy(item => item.YandexEventId, StringComparer.Ordinal)
                .ToDictionary(group => group.Key, group => group.First(), StringComparer.Ordinal),
            reviews.ToDictionary(log => log.TaskJournalItemId!.Value, log => ReadYandexReview(log).Version));
    }

    private async Task<bool> TryCreateTaskFromYandexAsync(YandexCalendarConnection connection,
        YandexCalendarSyncCalendar calendar, YandexEventItem item, YandexTaskAccess? taskAccess,
        DataVisibilityAccess calendarAccess, Dictionary<int, TimeZoneInfo> timeZones, DateTime? syncFromUtc, CancellationToken ct)
    {
        if (item.Deleted || item.PayPlannerTaskId.HasValue || item.PayPlannerHash is not null || item.Start is null
            || item.Id.StartsWith("payplanner-task-", StringComparison.OrdinalIgnoreCase)
            || taskAccess is null || !(taskAccess.Visibility.IsAdmin || taskAccess.Permission?.CanCreate == true))
        {
            return false;
        }

        var ownerId = calendar.OwnerUserId ?? connection.UserId;
        if (ownerId != connection.UserId &&
            (!IsAssigneeCalendarMode(connection, calendarAccess)
                || (!calendarAccess.SeesAll && !calendarAccess.VisibleUserIds.Contains(ownerId))
                || (!taskAccess.Visibility.SeesAll && !taskAccess.Visibility.VisibleUserIds.Contains(ownerId))))
        {
            return false;
        }

        var ownerName = ownerId == connection.UserId
            ? connection.User.FullName ?? connection.User.Email
            : calendar.OwnerUser?.FullName ?? calendar.OwnerUser?.Email;
        if (string.IsNullOrEmpty(ownerName)) return false;

        if (!timeZones.TryGetValue(ownerId, out var zone))
        {
            zone = await ResolveUserTimeZoneAsync(ownerId, ct);
            timeZones.Add(ownerId, zone);
        }

        var start = ResolveYandexEventDate(item.Start, zone);
        if (!start.HasValue || (syncFromUtc.HasValue && start.Value < syncFromUtc.Value))
        {
            return false;
        }

        await using var transaction = await BeginYandexImportTransactionAsync(connection.Id, ct);
        if (!await IsYandexConnectionActiveAsync(connection.Id, ct)) return false;
        var exists = await _db.YandexCalendarTaskLinks.IgnoreQueryFilters().AsNoTracking().AnyAsync(link =>
            link.ConnectionId == connection.Id && link.YandexCalendarId == calendar.YandexCalendarId &&
            link.YandexEventId == item.Id, ct);
        if (exists) return false;

        var author = connection.User.FullName ?? connection.User.Email;
        var now = DateTime.UtcNow;
        var task = new TaskJournalItem
        {
            Title = Trim(NormalizeOptional(item.Summary) ?? "Событие Яндекс.Календаря", 500),
            Description = NormalizeYandexDescription(item.Description),
            ObjectName = "Внутренняя задача",
            ClientBillingClassification = TaskClientBillingClassification.Internal,
            BillingDecisionAt = now,
            AuthorUserId = connection.UserId,
            AuthorName = Trim(author, 256),
            AssigneeUserId = ownerId,
            AssigneeName = Trim(ownerName, 256),
            DueAt = start.Value,
            PlannedDurationMinutes = GetYandexDuration(start.Value, ResolveYandexEventDate(item.End, zone)) ?? 60,
            CreatedAt = now,
            UpdatedAt = now,
        };
        var link = new YandexCalendarTaskLink
        {
            ConnectionId = connection.Id,
            CalendarSyncCalendarId = calendar.Id,
            YandexCalendarId = calendar.YandexCalendarId,
            YandexEventId = item.Id,
            YandexEventUrl = item.EventUrl,
            YandexEtag = item.Etag,
            TaskJournalItem = task,
            LastYandexHash = BuildYandexVersion(item),
            LastDirection = "yandex-to-crm",
            LastSyncedAt = now,
        };
        var log = new YandexCalendarSyncLog
        {
            ConnectionId = connection.Id,
            CalendarSyncCalendarId = calendar.Id,
            TaskJournalItem = task,
            Direction = "yandex-to-crm",
            Operation = "create-task",
            Message = "Событие Яндекс.Календаря добавлено как внутренняя задача.",
        };
        _db.AddRange(link, log);
        try
        {
            await _db.SaveChangesAsync(ct);
            // EF replaces the temporary task ID on save. Set CRM echo protection from the stored ID.
            link.LastCrmHash = NativeYandexHashPrefix + BuildCrmHash(task, zone);
            await _db.SaveChangesAsync(ct);
            await transaction.CommitAsync(ct);
        }
        catch
        {
            _db.Entry(log).State = EntityState.Detached;
            _db.Entry(link).State = EntityState.Detached;
            _db.Entry(task).State = EntityState.Detached;
            throw;
        }
        return true;
    }

    private IQueryable<YandexCalendarSyncLog> PendingYandexReviews(int connectionId)
        => _db.YandexCalendarSyncLogs.Where(log => log.ConnectionId == connectionId &&
            log.Operation == YandexReviewOperation && log.Status == "pending");

    private async Task QueueYandexReviewAsync(YandexCalendarConnection connection, YandexCalendarSyncCalendar calendar,
        YandexCalendarTaskLink link, YandexEventItem item, string? pendingVersion,
        Dictionary<int, TimeZoneInfo> timeZones, DataVisibilityAccess calendarAccess, CancellationToken ct)
    {
        if (link.SyncStatus is not ("active" or YandexReviewStatus)) return;
        if (link.LastYandexHash is null && link.YandexEtag is null && item.PayPlannerTaskId.HasValue &&
            item.PayPlannerHash is null) return;
        var version = BuildYandexVersion(item);
        if (pendingVersion == version) return;
        if (link.SyncStatus == "active" && (link.LastYandexHash == version ||
            (!item.Deleted && link.LastYandexHash == BuildLegacyYandexHash(item) &&
                (item.Description is null || (item.Etag is not null && item.Etag == link.YandexEtag)))))
        {
            if (item.Etag is not null) link.YandexEtag = item.Etag;
            return;
        }

        var task = link.TaskJournalItem;
        var zone = await ResolveTaskTimeZoneAsync(connection, calendar, task, ct,
            importTimeZones: timeZones, knownVisibility: calendarAccess);
        var start = ResolveYandexEventDate(item.Start, zone);
        var duration = start.HasValue ? GetYandexDuration(start.Value, ResolveYandexEventDate(item.End, zone)) : null;
        var title = NormalizeOptional(item.PayPlannerTaskId == task.Id ? StripStatusPrefix(item.Summary) : item.Summary);
        var description = ReadYandexTaskDescription(item, task);
        var updateDescription = item.Description is not null || item.PayPlannerTaskId is null;
        var changed = item.Deleted ||
            (title is not null && Trim(title, 500) != task.Title) ||
            (updateDescription && description != NormalizeYandexDescription(task.Description)) ||
            (start.HasValue && start.Value != CalendarTimeZoneHelper.NormalizeUtcInstant(task.DueAt)) ||
            (duration.HasValue && duration.Value != task.PlannedDurationMinutes);

        // An exported event may have CRM-side changes waiting for the next write. The
        // original PayPlanner marker alone is insufficient because Yandex preserves it on edits.
        if (!item.Deleted && item.PayPlannerHash is not null && item.PayPlannerHash == link.LastCrmHash &&
            link.LastYandexHash == BuildLegacyYandexHash(item) && item.Description is not null)
        {
            var comments = await LoadExternalCalendarCommentsAsync([task.Id], ct);
            if (item.Description == BuildEventDescription(task, comments.GetValueOrDefault(task.Id) ?? []))
            {
                changed = false;
            }
        }

        await using var transaction = await BeginYandexImportTransactionAsync(connection.Id, ct);
        var entry = _db.Entry(link);
        await entry.ReloadAsync(ct);
        if (entry.State == EntityState.Detached || link.SyncStatus is not ("active" or YandexReviewStatus))
        {
            return;
        }

        var pending = await PendingYandexReviews(connection.Id).SingleOrDefaultAsync(log => log.TaskJournalItemId == task.Id, ct);
        if (pending is not null)
        {
            if (ReadYandexReview(pending).Version == version) return;
            pending.Status = "superseded";
        }
        if (changed && link.LastYandexHash != version)
        {
            // Hold the outbound write even if the connection owner cannot review the task.
            // The proposal is visible only to an actor with the task and calendar rights.
            link.SyncStatus = YandexReviewStatus;
            var proposal = new YandexReview(version, item.Etag, item.Deleted,
                title is null ? null : Trim(title, 500), updateDescription, description, start, duration,
                start.HasValue ? $"{FormatLogDateTime(task.DueAt, zone)} → {FormatLogDateTime(start.Value, zone)}" : null);
            _db.YandexCalendarSyncLogs.Add(new YandexCalendarSyncLog
            {
                ConnectionId = connection.Id,
                CalendarSyncCalendarId = calendar.Id,
                TaskJournalItemId = task.Id,
                Direction = "yandex-to-crm",
                Operation = YandexReviewOperation,
                Status = "pending",
                Message = item.Deleted ? "Удаление события в Яндекс.Календаре ждёт подтверждения."
                    : "Изменение события в Яндекс.Календаре ждёт подтверждения.",
                DetailsJson = JsonSerializer.Serialize(proposal, JsonOptions),
            });
        }
        else
        {
            link.SyncStatus = "active";
            link.LastYandexHash = version;
            link.YandexEtag = item.Etag ?? link.YandexEtag;
        }

        link.UpdatedAt = DateTime.UtcNow;
        await _db.SaveChangesAsync(ct);
        await transaction.CommitAsync(ct);
    }

    private static bool CanProposeYandexDeadline(TaskDeadlinePolicy policy, YandexCalendarSyncLog proposal, TaskJournalItem task, int userId)
    {
        // Removing the executor from the deadline list does not give them permission
        // to edit the card. Keep an existing calendar proposal visible for review or rejection.
        if (!policy.Restrict || !TaskDeadlinePolicy.IsExecutor(task, userId)) return false;
        var review = ReadYandexReview(proposal);
        return !review.Deleted && review.StartAt.HasValue && review.StartAt.Value != task.DueAt;
    }

    private async Task<List<YandexCalendarPendingChangeDto>> LoadYandexReviewsAsync(
        YandexCalendarConnection connection, CancellationToken ct)
    {
        if (!connection.IsEnabled || !connection.SyncEnabled) return [];
        var pending = PendingYandexReviews(connection.Id);
        if (!await pending.AnyAsync(ct)) return [];
        var calendarAccess = await ResolveConnectionCalendarVisibilityAsync(connection.UserId, ct);
        var taskAccess = await ResolveYandexTaskAccessAsync(connection.UserId, ct);
        if (calendarAccess is null || taskAccess is null) return [];

        var visibleTasks = _db.TaskJournalItems.ApplyTaskVisibility(taskAccess.Visibility, _db);
        var proposals = await pending.AsNoTracking().Where(log =>
                visibleTasks.Any(task => task.Id == log.TaskJournalItemId)
                && _db.YandexCalendarTaskLinks.Any(link => link.ConnectionId == connection.Id &&
                    link.TaskJournalItemId == log.TaskJournalItemId && link.CalendarSyncCalendarId == log.CalendarSyncCalendarId &&
                    link.SyncStatus == YandexReviewStatus))
            .Include(log => log.CalendarSyncCalendar)
            .Include(log => log.TaskJournalItem).ThenInclude(task => task!.Participants)
            .OrderBy(log => log.Id).Take(50).ToListAsync(ct);
        var deadlinePolicy = await TaskDeadlinePolicy.ReadAsync(_db, ct);
        return proposals.Where(log => log.TaskJournalItem is not null
                && (CanReviewTask(taskAccess, log.TaskJournalItem) ||
                    CanProposeYandexDeadline(deadlinePolicy, log, log.TaskJournalItem, connection.UserId))
                && CanSyncTaskForConnection(connection, log.TaskJournalItem, calendarAccess))
            .Select(log =>
            {
                var task = log.TaskJournalItem!;
                var review = ReadYandexReview(log);
                return new YandexCalendarPendingChangeDto(log.Id, task.Id, task.Title,
                    CalendarTimeZoneHelper.NormalizeUtcInstant(task.UpdatedAt ?? task.CreatedAt),
                    log.CalendarSyncCalendar?.Name, review.Deleted, review.Title, review.DescriptionChanged,
                    task.Description, review.Description, CalendarTimeZoneHelper.NormalizeUtcInstant(task.DueAt),
                    review.StartAt, task.PlannedDurationMinutes, review.DurationMinutes);
            }).ToList();
    }

    public async Task<bool> ResolvePendingChangeAsync(int userId, int proposalId, bool accept, DateTime crmVersion, CancellationToken ct)
    {
        var connection = await LoadConnectionQuery().FirstOrDefaultAsync(item => item.UserId == userId
            && item.IsEnabled && item.SyncEnabled, ct) ?? throw new KeyNotFoundException();
        var initial = await PendingYandexReviews(connection.Id).AsNoTracking()
            .SingleOrDefaultAsync(log => log.Id == proposalId, ct);
        if (initial is not null && !await IsYandexReviewCurrentAsync(connection, initial, userId, ct))
        {
            return false;
        }

        await using var transaction = await BeginYandexImportTransactionAsync(connection.Id, ct);
        if (!await IsYandexConnectionActiveAsync(connection.Id, ct)) throw new KeyNotFoundException();
        // Reject a revoked connection owner before looking up or locking the proposed task.
        if (await ResolveConnectionCalendarVisibilityAsync(userId, ct) is null
            || await ResolveYandexTaskAccessAsync(userId, ct) is null)
            throw new KeyNotFoundException();

        var proposal = await _db.YandexCalendarSyncLogs.SingleOrDefaultAsync(log => log.Id == proposalId &&
            log.ConnectionId == connection.Id && log.Operation == YandexReviewOperation, ct)
            ?? throw new KeyNotFoundException();
        if (!proposal.TaskJournalItemId.HasValue) throw new KeyNotFoundException();
        var taskId = proposal.TaskJournalItemId.Value;
        if (_db.Database.IsNpgsql())
        {
            await _db.Database.ExecuteSqlInterpolatedAsync(
                $"SELECT \"Id\" FROM \"TaskJournalItems\" WHERE \"Id\" = {taskId} FOR UPDATE", ct);
        }
        // Access can change while the resolver waits for the task row lock.
        var calendarAccess = await ResolveConnectionCalendarVisibilityAsync(userId, ct);
        var taskAccess = await ResolveYandexTaskAccessAsync(userId, ct);
        if (calendarAccess is null || taskAccess is null) throw new KeyNotFoundException();

        var task = await _db.TaskJournalItems.ApplyTaskVisibility(taskAccess.Visibility, _db)
            .Include(item => item.Participants).SingleOrDefaultAsync(item => item.Id == taskId, ct);
        if (task is null) throw new KeyNotFoundException();
        await _db.Entry(task).ReloadAsync(ct);
        var deadlinePolicy = await TaskDeadlinePolicy.ReadAsync(_db, ct);
        if ((!CanReviewTask(taskAccess, task) && !CanProposeYandexDeadline(deadlinePolicy, proposal, task, userId))
            || !CanSyncTaskForConnection(connection, task, calendarAccess))
        {
            throw new KeyNotFoundException();
        }

        if (proposal.Status == (accept ? "accepted" : "rejected")) return true;
        if (proposal.Status != "pending" ||
            CalendarTimeZoneHelper.NormalizeUtcInstant(task.UpdatedAt ?? task.CreatedAt) != crmVersion)
        {
            return false;
        }

        var link = await _db.YandexCalendarTaskLinks.SingleOrDefaultAsync(item => item.ConnectionId == connection.Id &&
            item.TaskJournalItemId == taskId && item.CalendarSyncCalendarId == proposal.CalendarSyncCalendarId, ct);
        if (link is null || link.SyncStatus != YandexReviewStatus) return false;

        var review = ReadYandexReview(proposal);
        var scheduleChanged = accept && !review.Deleted && review.StartAt.HasValue && review.StartAt.Value != task.DueAt;
        var queuedDeadline = false;
        if (deadlinePolicy.Restrict && scheduleChanged)
        {
            if (await TaskDeadlinePolicy.ResolveTaskAccessAsync(_db, userId, ct) is null) throw new KeyNotFoundException();
            // There is no verified editor for delegated calendars, even if the connection owner is unrestricted.
            var calendar = await _db.YandexCalendarSyncCalendars.AsNoTracking()
                .Where(item => item.Id == link.CalendarSyncCalendarId && item.ConnectionId == connection.Id)
                .Select(item => new { item.OwnerUserId }).SingleOrDefaultAsync(ct);
            if (calendar is null || TaskDeadlinePolicy.IsDelegatedCalendar(userId, calendar.OwnerUserId))
                throw new CalendarDeadlineRequestException(TaskDeadlinePolicy.DelegatedCalendarMessage);
            var hasAdminException = await deadlinePolicy.HasAdminExceptionAsync(_db, userId, ct);
            var cannotEditTask = !CanReviewTask(taskAccess, task);
            if (cannotEditTask || deadlinePolicy.RestrictsDirectMove(task, userId, hasAdminException))
            {
                queuedDeadline = await deadlinePolicy.QueueCalendarRequestAsync(_db, task, userId, review.StartAt!.Value, "Яндекс Календаре", ct, executorCannotEdit: cannotEditTask);
                if (!queuedDeadline) throw new CalendarDeadlineRequestException(TaskDeadlinePolicy.CalendarRequestUnavailable);
            }
        }

        var now = DateTime.UtcNow;
        link.LastYandexHash = review.Version;
        link.YandexEtag = review.Etag ?? link.YandexEtag;
        link.LastDirection = "yandex-to-crm";
        link.LastSyncedAt = now;
        link.UpdatedAt = now;
        proposal.Status = accept ? "accepted" : "rejected";
        proposal.Message = accept
            ? (review.Deleted ? "Удаление события подтверждено. Задача сохранена в CRM."
                : "Подтверждённые изменения Яндекс.Календаря применены к задаче.")
            : "Изменение Яндекс.Календаря отклонено. Сохранена версия CRM.";
        if (queuedDeadline)
        {
            // Keep the provider version until the independent task reviewer decides the date.
            link.SyncStatus = TaskDeadlinePolicy.CalendarPendingStatus;
            proposal.Message = "Срок из Яндекс Календаря передан на согласование в задачу.";
            if (CanReviewTask(taskAccess, task))
            {
                task.Title = review.Title ?? task.Title;
                if (review.DescriptionChanged) task.Description = review.Description;
                task.PlannedDurationMinutes = review.DurationMinutes ?? task.PlannedDurationMinutes;
            }
        }
        else if (review.Deleted)
        {
            link.SyncStatus = accept ? YandexDetachedStatus : "detached";
        }
        else
        {
            link.SyncStatus = "active";
            if (accept)
            {
                task.Title = review.Title ?? task.Title;
                if (review.DescriptionChanged) task.Description = review.Description;
                task.DueAt = review.StartAt ?? task.DueAt;
                task.PlannedDurationMinutes = review.DurationMinutes ?? task.PlannedDurationMinutes;
                task.UpdatedAt = now;
                var zone = await ResolveTaskTimeZoneAsync(connection, null, task, ct, knownVisibility: calendarAccess);
                var comments = await LoadExternalCalendarCommentsAsync([taskId], ct);
                var crmHash = BuildCrmHash(task, zone, comments.GetValueOrDefault(taskId) ?? []);
                link.LastCrmHash = IsNativeYandexLink(link) ? NativeYandexHashPrefix + crmHash : crmHash;
            }
            else
            {
                link.LastCrmHash = IsNativeYandexLink(link) ? NativeYandexHashPrefix : null;
            }
        }

        await _db.SaveChangesAsync(ct);
        await transaction.CommitAsync(ct);
        if (accept && !review.Deleted)
        {
            if (_realtimePublisher is not null) await _realtimePublisher.PublishTaskJournalChangedAsync(ct);
            if (_externalCalendarSyncCoordinator is not null)
            {
                await _externalCalendarSyncCoordinator.SyncTaskForConnectedUsersAsync(
                    taskId, ExternalCalendarSyncCoordinator.YandexProvider, ct);
            }
        }
        return true;
    }

    private async Task<bool> IsYandexReviewCurrentAsync(YandexCalendarConnection connection,
        YandexCalendarSyncLog log, int userId, CancellationToken ct)
    {
        var calendarAccess = await ResolveConnectionCalendarVisibilityAsync(userId, ct);
        var taskAccess = await ResolveYandexTaskAccessAsync(userId, ct);
        if (calendarAccess is null || taskAccess is null) throw new KeyNotFoundException();
        var task = await _db.TaskJournalItems.AsNoTracking().ApplyTaskVisibility(taskAccess.Visibility, _db)
            .Include(item => item.Participants).SingleOrDefaultAsync(item => item.Id == log.TaskJournalItemId, ct);
        var deadlinePolicy = await TaskDeadlinePolicy.ReadAsync(_db, ct);
        if (task is null || (!CanReviewTask(taskAccess, task) && !CanProposeYandexDeadline(deadlinePolicy, log, task, userId))
            || !CanSyncTaskForConnection(connection, task, calendarAccess))
        {
            throw new KeyNotFoundException();
        }
        var link = await _db.YandexCalendarTaskLinks.AsNoTracking().SingleOrDefaultAsync(item =>
            item.ConnectionId == connection.Id && item.TaskJournalItemId == task.Id &&
            item.CalendarSyncCalendarId == log.CalendarSyncCalendarId && item.SyncStatus == YandexReviewStatus, ct);
        var calendar = connection.Calendars.FirstOrDefault(item => item.Id == log.CalendarSyncCalendarId);
        if (link is null || calendar is null || !IsYandexEventInCalendar(calendar.CalendarUrl, link.YandexEventUrl)) return false;

        try
        {
            var token = await ResolveAccessTokenAsync(connection, ct);
            var paths = new Dictionary<string, string> { [new Uri(link.YandexEventUrl!).AbsolutePath] = link.YandexEventId };
            var events = await ReadYandexResourcesAsync(calendar, token, paths, ct);
            var proposal = ReadYandexReview(log);
            var current = events.SingleOrDefault();
            if (current is null) return false;
            if (BuildYandexVersion(current) == proposal.Version) return true;

            var trackedLink = await _db.YandexCalendarTaskLinks.Include(item => item.TaskJournalItem)
                .ThenInclude(item => item.Participants).FirstOrDefaultAsync(item => item.Id == link.Id, ct);
            if (trackedLink is not null)
            {
                var freshCalendarAccess = await ResolveConnectionCalendarVisibilityAsync(userId, ct);
                if (freshCalendarAccess is not null && await IsYandexConnectionActiveAsync(connection.Id, ct)
                    && CanSyncTaskForConnection(connection, trackedLink.TaskJournalItem, freshCalendarAccess))
                {
                    await QueueYandexReviewAsync(connection, calendar, trackedLink, current, proposal.Version,
                        new Dictionary<int, TimeZoneInfo>(), freshCalendarAccess, ct);
                }
            }
            return false;
        }
        catch (Exception exception) when (exception is not OperationCanceledException &&
            exception is not YandexCalendarReviewUnavailableException)
        {
            throw new YandexCalendarReviewUnavailableException(exception);
        }
    }

    private static YandexReview ReadYandexReview(YandexCalendarSyncLog log)
        => JsonSerializer.Deserialize<YandexReview>(log.DetailsJson!, JsonOptions)
            ?? throw new InvalidOperationException("Отсутствуют данные изменения Яндекс.Календаря.");

    private static int? GetYandexDuration(DateTime start, DateTime? end)
        => end > start ? Math.Clamp((int)Math.Round((end.Value - start).TotalMinutes), 15, 8 * 60) : null;

    private static string? NormalizeYandexDescription(string? description)
        => NormalizeOptional(description?.Replace("\r\n", "\n", StringComparison.Ordinal)) is { } value ? Trim(value, 4000) : null;

    private static string? ReadYandexTaskDescription(YandexEventItem item, TaskJournalItem task)
    {
        if (item.Description is null) return null;
        var description = ExternalCalendarCommentBlockService.StripBlock(item.Description);
        if (item.PayPlannerTaskId == task.Id && description.StartsWith($"PayPlanner Task #{task.Id}\n", StringComparison.Ordinal))
        {
            description = Regex.Replace(description,
                @"\APayPlanner Task #\d+\nОбъект:[^\n]*\nСтатус:[^\n]*\nПриоритет:[^\n]*(?:\nИсполнитель:[^\n]*)?(?:\n|$)", "");
            if (!string.IsNullOrWhiteSpace(task.Result))
            {
                var result = $"\n\nРезультат: {task.Result.Trim()}";
                if (description.EndsWith(result, StringComparison.Ordinal)) description = description[..^result.Length];
            }
        }
        return NormalizeYandexDescription(description);
    }

    private static Dictionary<string, string> ParseYandexEventProperties(string ics)
    {
        var events = Regex.Matches(ics, @"(?ms)^BEGIN:VEVENT\r?$\n(?<body>.*?)^END:VEVENT\r?$");
        // One UID represents the master event. Overrides must not replace its fields.
        foreach (Match item in events)
        {
            var body = item.Groups["body"].Value;
            if (Regex.IsMatch(body, @"(?im)^RECURRENCE-ID[;:]")) continue;
            body = Regex.Replace(body, @"(?ms)^BEGIN:VALARM\r?$\n.*?^END:VALARM\r?$\n?", "");
            var result = ParseIcsProperties(body);
            foreach (Match date in Regex.Matches(body, @"(?im)^(?<name>DTSTART|DTEND)[^:\r\n]*;TZID=(?<zone>[^;:\r\n]+)"))
            {
                result[date.Groups["name"].Value.ToUpperInvariant() + "-TZID"] = date.Groups["zone"].Value.Trim('"');
            }
            return result;
        }
        return new(StringComparer.OrdinalIgnoreCase);
    }

    private static YandexEventDate? ReadYandexEventDate(IReadOnlyDictionary<string, string> properties, string key)
    {
        var raw = properties.GetValueOrDefault(key);
        var value = ReadIcsDate(raw);
        return value.HasValue ? new(value.Value, raw!.EndsWith('Z'), properties.GetValueOrDefault(key + "-TZID"), raw.Length == 8) : null;
    }

    private static DateTime? ResolveYandexEventDate(YandexEventDate? value, TimeZoneInfo calendarTimeZone)
    {
        if (value is null) return null;
        if (value.Utc) return value.Value;
        if (value.TimeZoneId is not null)
        {
            if (!CalendarTimeZoneHelper.TryResolveTimeZone(value.TimeZoneId, out var timeZone)) return null;
            calendarTimeZone = timeZone;
        }
        return CalendarTimeZoneHelper.FromUserLocalToUtc(value.Value, calendarTimeZone);
    }

    private static string BuildLegacyYandexHash(YandexEventItem item)
        => Sha256($"{item.Id}|{item.Summary}|{item.Deleted}|{item.Start?.Value:O}|{item.End?.Value:O}|{item.PayPlannerHash}");

    private static string BuildYandexVersion(YandexEventItem item)
        => Sha256(JsonSerializer.Serialize(new
        {
            item.Id,
            item.Summary,
            Description = NormalizeYandexDescription(item.Description),
            item.Deleted,
            item.Start,
            item.End,
            item.PayPlannerHash,
        }, JsonOptions));

    private static bool IsNativeYandexLink(YandexCalendarTaskLink link)
        => link.LastCrmHash?.StartsWith(NativeYandexHashPrefix, StringComparison.Ordinal) == true;

    private async Task<YandexEventItem> PrepareNativeYandexWriteAsync(YandexCalendarSyncCalendar calendar,
        YandexCalendarTaskLink link, string token, TaskJournalItem task, TimeZoneInfo zone, CancellationToken ct)
    {
        if (!IsYandexEventInCalendar(calendar.CalendarUrl, link.YandexEventUrl))
            throw new YandexCalendarReviewUnavailableException();

        var paths = new Dictionary<string, string> { [new Uri(link.YandexEventUrl!).AbsolutePath] = link.YandexEventId };
        var found = (await ReadYandexResourcesAsync(calendar, token, paths, ct))
            .SingleOrDefault(item => item.Id == link.YandexEventId && !item.Deleted);
        if (found?.RawIcs is null || BuildYandexVersion(found) != link.LastYandexHash)
        {
            throw new YandexCalendarReviewUnavailableException();
        }

        var desiredStart = CalendarTimeZoneHelper.ToExternalUtc(task.DueAt, zone);
        var desiredEnd = found.Start?.DateOnly == true
            ? desiredStart.AddDays(Math.Max(1, (found.End?.Value.Date - found.Start.Value.Date)?.Days ?? 1))
            : desiredStart.AddMinutes(Math.Max(15, task.PlannedDurationMinutes));
        var currentStart = ResolveYandexEventDate(found.Start, zone);
        var currentEnd = ResolveYandexEventDate(found.End, zone);
        var ics = Regex.Replace(found.RawIcs.Replace("\r\n", "\n", StringComparison.Ordinal),
            @"(?ms)^BEGIN:VEVENT\n(?<body>.*?)^END:VEVENT(?=\n|$)", match =>
            {
                var body = match.Groups["body"].Value;
                if (Regex.IsMatch(body, @"(?im)^RECURRENCE-ID[;:]")) return match.Value;
                var endsAt = body.IndexOf("BEGIN:", StringComparison.OrdinalIgnoreCase);
                var children = endsAt < 0 ? "" : body[endsAt..];
                body = endsAt < 0 ? body : body[..endsAt];
                if (task.Title != found.Summary) body = ReplaceIcsEventProperty(body, "SUMMARY", $"SUMMARY:{EscapeIcs(task.Title)}");
                if (NormalizeYandexDescription(task.Description) != NormalizeYandexDescription(found.Description))
                    body = ReplaceIcsEventProperty(body, "DESCRIPTION", $"DESCRIPTION:{EscapeIcs(task.Description)}");
                if (currentStart != desiredStart || (currentStart.HasValue &&
                    GetYandexDuration(currentStart.Value, currentEnd) is int duration && duration != task.PlannedDurationMinutes))
                {
                    body = ReplaceIcsEventProperty(body, "DTSTART", BuildNativeIcsDate("DTSTART", desiredStart, found.Start, zone));
                    body = ReplaceIcsEventProperty(body, "DTEND", BuildNativeIcsDate("DTEND", desiredEnd, found.End ?? found.Start, zone));
                    body = ReplaceIcsEventProperty(body, "DURATION", null);
                }
                return "BEGIN:VEVENT\n" + body + children + "END:VEVENT";
            });
        var properties = ParseYandexEventProperties(ics);
        link.YandexEtag = found.Etag ?? link.YandexEtag;
        return found with
        {
            Summary = properties.GetValueOrDefault("SUMMARY"),
            Description = properties.GetValueOrDefault("DESCRIPTION"),
            Start = ReadYandexEventDate(properties, "DTSTART"),
            End = ReadYandexEventDate(properties, "DTEND"),
            RawIcs = ics.Replace("\n", "\r\n", StringComparison.Ordinal),
        };
    }

    private static string ReplaceIcsEventProperty(string body, string name, string? line)
    {
        body = Regex.Replace(body, $@"(?im)^{name}[;:][^\n]*(?:\n[ \t][^\n]*)*\n?", "");
        return line is null ? body : body + line + "\n";
    }

    private static string BuildNativeIcsDate(string name, DateTime instant, YandexEventDate? template, TimeZoneInfo zone)
    {
        if (template?.DateOnly == true)
        {
            return $"{name};VALUE=DATE:{CalendarTimeZoneHelper.ToUserLocal(instant, zone):yyyyMMdd}";
        }
        if (template?.Utc == false)
        {
            if (CalendarTimeZoneHelper.TryResolveTimeZone(template.TimeZoneId, out var explicitTimeZone))
            {
                return $"{name};TZID={template.TimeZoneId}:{CalendarTimeZoneHelper.ToUserLocal(instant, explicitTimeZone):yyyyMMdd'T'HHmmss}";
            }
            return $"{name}:{CalendarTimeZoneHelper.ToUserLocal(instant, zone):yyyyMMdd'T'HHmmss}";
        }
        return $"{name}:{instant:yyyyMMdd'T'HHmmss'Z'}";
    }

    private static bool IsYandexEventInCalendar(string calendarUrl, string? url)
        => Uri.TryCreate(calendarUrl, UriKind.Absolute, out var calendar) &&
            Uri.TryCreate(url, UriKind.Absolute, out var resource) &&
            resource.Scheme == Uri.UriSchemeHttps && resource.Host == new Uri(CalDavBaseUrl).Host &&
            resource.Authority == calendar.Authority && string.IsNullOrEmpty(resource.UserInfo) &&
            string.IsNullOrEmpty(resource.Query) && string.IsNullOrEmpty(resource.Fragment) &&
            resource.AbsolutePath.StartsWith(calendar.AbsolutePath.TrimEnd('/') + "/", StringComparison.Ordinal);

    private async Task<List<YandexEventItem>> ReadMissingYandexEventsAsync(YandexCalendarConnection connection,
        YandexCalendarSyncCalendar calendar, string token, IReadOnlyList<YandexEventItem> events, CancellationToken ct)
    {
        var returnedUids = events.Select(item => item.Id).ToHashSet(StringComparer.Ordinal);
        var result = new List<YandexEventItem>();
        var cursor = 0;
        while (true)
        {
            var links = await _db.YandexCalendarTaskLinks.AsNoTracking()
                .Where(link => link.ConnectionId == connection.Id && link.CalendarSyncCalendarId == calendar.Id
                    && link.Id > cursor && (link.SyncStatus == "active" || link.SyncStatus == YandexReviewStatus)
                    && link.YandexEventUrl != null && link.YandexEtag != null)
                .OrderBy(link => link.Id).Take(CalendarSyncTaskPager.PageSize)
                .Select(link => new { link.Id, link.YandexEventId, link.YandexEventUrl }).ToListAsync(ct);
            if (links.Count == 0) break;
            cursor = links[^1].Id;

            var missing = links.Where(link => !returnedUids.Contains(link.YandexEventId) &&
                    IsYandexEventInCalendar(calendar.CalendarUrl, link.YandexEventUrl))
                .GroupBy(link => new Uri(link.YandexEventUrl!).AbsolutePath, StringComparer.Ordinal)
                .ToDictionary(group => group.Key, group => group.First().YandexEventId, StringComparer.Ordinal);
            if (missing.Count == 0) continue;
            var found = await ReadYandexResourcesAsync(calendar, token, missing, ct);
            result.AddRange(found.Where(item => !returnedUids.Contains(item.Id)));
        }
        return result;
    }

    private async Task<List<YandexEventItem>> ReadYandexResourcesAsync(
        YandexCalendarSyncCalendar calendar, string token, IReadOnlyDictionary<string, string> paths, CancellationToken ct)
    {
        XNamespace dav = "DAV:";
        XNamespace caldav = "urn:ietf:params:xml:ns:caldav";
        var body = new XElement(caldav + "calendar-multiget",
            new XElement(dav + "prop", new XElement(dav + "getetag"), new XElement(caldav + "calendar-data")),
            paths.Keys.Select(path => new XElement(dav + "href", path))).ToString(SaveOptions.DisableFormatting);
        var response = await SendYandexReadWithRetryAsync(
            () => BuildYandexRequest(new HttpMethod("REPORT"), calendar.CalendarUrl, token, body),
            "проверка связанных событий", ct);
        if (!response.IsSuccessStatusCode)
        {
            throw new YandexCalendarReviewUnavailableException();
        }
        if (string.IsNullOrWhiteSpace(response.Payload)) return [];

        var result = ParseYandexEvents(response.Payload, calendar.CalendarUrl).Where(item =>
            paths.TryGetValue(new Uri(item.EventUrl).AbsolutePath, out var id) && id == item.Id).ToList();
        foreach (var item in XDocument.Parse(response.Payload).Descendants(dav + "response"))
        {
            var href = item.Element(dav + "href")?.Value;
            var status = item.Element(dav + "status")?.Value;
            if (href is null || status is null) continue;
            if (Regex.IsMatch(status, @"^HTTP/\S+ (401|403)(?:\s|$)")) throw new YandexCalendarReviewUnavailableException();
            if (!Regex.IsMatch(status, @"^HTTP/\S+ (404|410)(?:\s|$)")) continue;
            if (Uri.TryCreate(new Uri(calendar.CalendarUrl), href, out var url) &&
                IsYandexEventInCalendar(calendar.CalendarUrl, url.AbsoluteUri) && paths.TryGetValue(url.AbsolutePath, out var id))
            {
                result.Add(new(id, url.AbsoluteUri, null, true, null, null, null, null, null, null));
            }
        }
        return result;
    }

    private sealed record YandexImportLinks(IReadOnlyDictionary<int, YandexCalendarTaskLink> ByTask,
        IReadOnlyDictionary<string, YandexCalendarTaskLink> ByEvent, IReadOnlyDictionary<int, string> PendingVersions);
    private sealed record YandexTaskAccess(DataVisibilityAccess Visibility, RolePermission? Permission, bool RestrictExecutor);
    private sealed record YandexEventDate(DateTime Value, bool Utc, string? TimeZoneId, bool DateOnly = false);
    private sealed record YandexReview(string Version, string? Etag, bool Deleted, string? Title,
        bool DescriptionChanged, string? Description, DateTime? StartAt, int? DurationMinutes, string? TimeChange);
}
