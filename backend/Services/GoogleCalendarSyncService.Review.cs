using System.Globalization;
using System.Net;
using System.Security.Claims;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services.Tasks;

namespace PayPlanner.Api.Services;

public sealed class GoogleCalendarReviewUnavailableException(Exception? inner = null)
    : InvalidOperationException("Не удалось проверить актуальное событие в Google Calendar. Повторите позже.", inner);

public sealed partial class GoogleCalendarSyncService
{
    private const string ManualGoogleMode = "manualConfirmation";
    private const string GoogleReviewOperation = "review-external-change";
    private const string GoogleReviewStatus = "google-review";
    private const string GoogleDetachedStatus = "google-detached";

    private static bool ForceCrmForGoogle(CalendarSyncSettingsDto settings)
        => settings.UserControlMode == "adminManaged" && settings.ConflictResolutionMode == "crmWins";

    private static string EffectiveGoogleMode(CalendarSyncSettingsDto settings, string personal)
        => settings.UserControlMode != "adminManaged" ? personal : settings.ConflictResolutionMode switch
        {
            "crmWins" => "crmWins",
            "externalWins" => "googleWins",
            "latestWins" => "latestWins",
            _ => ManualGoogleMode,
        };

    private sealed record GoogleReview(string EventId, string CalendarId, string? Account, string? Etag, string Version,
        bool Deleted, string? Title, DateTime? StartAt, int? DurationMinutes, string? Status)
    {
        public bool Matches(GoogleCalendarTaskLink link, GoogleCalendarConnection connection)
            => link.GoogleCalendarId == CalendarId && link.GoogleEventId == EventId
                && link.ConnectionId == connection.Id && Account == connection.GoogleUserId;

        public bool Changes(TaskJournalItem task) => Deleted
            || (Title is not null && Title != task.Title)
            || (StartAt.HasValue && StartAt.Value != CalendarTimeZoneHelper.NormalizeUtcInstant(task.DueAt))
            || (DurationMinutes.HasValue && DurationMinutes.Value != task.PlannedDurationMinutes)
            || (Status is not null && Status != task.Status);
    }

    private static GoogleReview DescribeGoogleReview(GoogleCalendarConnection connection, string calendarId, GoogleEventItem item)
    {
        var deleted = string.Equals(item.Status, "cancelled", StringComparison.OrdinalIgnoreCase);
        var title = deleted ? null : StripStatusPrefix(item.Summary);
        var start = !deleted && item.StartAt.HasValue
            ? CalendarTimeZoneHelper.NormalizeUtcInstant(item.StartAt.Value) : (DateTime?)null;
        int? duration = start.HasValue && item.EndAt > start
            ? ImportedGoogleDurationMinutes(start.Value, CalendarTimeZoneHelper.NormalizeUtcInstant(item.EndAt.Value))
            : null;
        return new(item.Id, calendarId, connection.GoogleUserId, item.Etag, BuildGoogleHash(item), deleted,
            string.IsNullOrWhiteSpace(title) ? null : Trim(title, 500), start, duration,
            deleted ? null : ResolveStatusFromGoogleSummary(item.Summary));
    }

    private static GoogleReview ReadGoogleReview(GoogleCalendarSyncLog log)
        => JsonSerializer.Deserialize<GoogleReview>(log.DetailsJson ?? "null", JsonOptions)
            ?? throw new InvalidOperationException("Не удалось прочитать предложение Google Calendar.");

    private IQueryable<GoogleCalendarSyncLog> GoogleReviews(int connectionId)
        => _db.GoogleCalendarSyncLogs.Where(log => log.ConnectionId == connectionId && log.Operation == GoogleReviewOperation
            && log.TaskJournalItemId.HasValue && log.CalendarSyncCalendarId.HasValue);

    private async Task QueueGoogleReviewAsync(GoogleCalendarConnection connection, GoogleCalendarSyncCalendar calendar,
        GoogleCalendarTaskLink link, GoogleEventItem item, CancellationToken ct)
    {
        if (link.SyncStatus is not ("active" or GoogleReviewStatus)) return;
        var review = DescribeGoogleReview(connection, calendar.GoogleCalendarId, item);
        if (link.SyncStatus == "active" && link.LastGoogleHash == review.Version && link.GoogleEtag == review.Etag) return;

        // The task lock serializes the worker, manual sync and decisions across application instances.
        await using var lease = await AcquireGoogleDeadlineLeaseAsync(connection.UserId, link.TaskJournalItemId, ct);
        await _db.Entry(link).ReloadAsync(ct);
        if (_db.Entry(link).State == EntityState.Detached || link.SyncStatus is not ("active" or GoogleReviewStatus)
            || link.CalendarSyncCalendarId != calendar.Id || !review.Matches(link, connection)
            || (link.SyncStatus == "active" && link.LastGoogleHash == review.Version && link.GoogleEtag == review.Etag)) return;
        var task = await _db.TaskJournalItems.AsNoTracking().SingleOrDefaultAsync(t => t.Id == link.TaskJournalItemId, ct);
        if (task is null || !await _db.GoogleCalendarConnections.AsNoTracking().AnyAsync(c =>
                c.Id == connection.Id && c.UserId == connection.UserId && c.GoogleUserId == review.Account
                && c.IsEnabled && c.SyncEnabled, ct)) return;
        // Restoring the CRM version replaces the link's ETag. A delayed delta may
        // still carry the exact revision that was already accepted or rejected.
        if (!string.IsNullOrWhiteSpace(review.Etag) && review.Changes(task))
        {
            var last = await GoogleReviews(connection.Id).AsNoTracking()
                .Where(log => log.TaskJournalItemId == task.Id && log.CalendarSyncCalendarId == calendar.Id)
                .OrderByDescending(log => log.Id).FirstOrDefaultAsync(ct);
            if (last is not null && last.Status != "pending" && ReadGoogleReview(last) == review) return;
        }
        var pending = await GoogleReviews(connection.Id).SingleOrDefaultAsync(log =>
            log.TaskJournalItemId == task.Id && log.Status == "pending", ct);
        if (!ReplaceGoogleReview(link, task, pending, review)) return;
        await CommitGoogleDeadlineAsync(lease, ct);
    }

    private async Task RetireGoogleReviewAsync(GoogleCalendarConnection connection, GoogleCalendarTaskLink link, CancellationToken ct)
    {
        await using var lease = await AcquireGoogleDeadlineLeaseAsync(connection.UserId, link.TaskJournalItemId, ct);
        await _db.Entry(link).ReloadAsync(ct);
        if (_db.Entry(link).State == EntityState.Detached || link.SyncStatus != GoogleReviewStatus
            || !ForceCrmForGoogle(await LoadCalendarSyncSettingsAsync(ct))) return;
        var pending = await GoogleReviews(connection.Id).SingleOrDefaultAsync(log => log.Status == "pending"
            && log.TaskJournalItemId == link.TaskJournalItemId && log.CalendarSyncCalendarId == link.CalendarSyncCalendarId, ct);
        if (pending is null) return;
        var review = ReadGoogleReview(pending);
        if (!review.Matches(link, connection)) return;
        pending.Status = "superseded";
        pending.Message = "Применено правило администратора «CRM главная».";
        link.SyncStatus = review.Deleted ? "detached" : "active";
        link.LastGoogleHash = review.Version;
        link.GoogleEtag = review.Etag;
        link.LastCrmHash = null;
        link.UpdatedAt = DateTime.UtcNow;
        await CommitGoogleDeadlineAsync(lease, ct);
    }

    private bool ReplaceGoogleReview(GoogleCalendarTaskLink link, TaskJournalItem task,
        GoogleCalendarSyncLog? previous, GoogleReview review)
    {
        if (previous is not null)
        {
            if (ReadGoogleReview(previous) == review && link.SyncStatus == GoogleReviewStatus) return false;
            previous.Status = "superseded";
            previous.Message = "Получена новая версия события Google Calendar.";
        }
        var now = DateTime.UtcNow;
        link.UpdatedAt = now;
        if (!review.Changes(task))
        {
            // A new ETag or a colour change alone must not ask the owner to confirm an echo.
            link.GoogleEtag = review.Etag;
            link.LastGoogleHash = review.Version;
            link.SyncStatus = "active";
            return true;
        }
        link.SyncStatus = GoogleReviewStatus;
        _db.GoogleCalendarSyncLogs.Add(new GoogleCalendarSyncLog
        {
            ConnectionId = link.ConnectionId,
            CalendarSyncCalendarId = link.CalendarSyncCalendarId,
            TaskJournalItemId = task.Id,
            Operation = GoogleReviewOperation,
            Status = "pending",
            Direction = "google-to-crm",
            Message = "Изменение события Google Calendar ожидает подтверждения.",
            DetailsJson = JsonSerializer.Serialize(review, JsonOptions),
            CreatedAt = now,
        });
        return true;
    }

    private sealed record GoogleReviewAccess(SectionAccessContext Tasks, DataVisibilityAccess Calendar, bool RestrictExecutor);

    private async Task<GoogleReviewAccess?> GoogleReviewPermissionsAsync(int userId, CancellationToken ct)
    {
        var principal = new ClaimsPrincipal(new ClaimsIdentity(
            [new Claim(ClaimTypes.NameIdentifier, userId.ToString(CultureInfo.InvariantCulture))], "calendar-sync"));
        var calendar = await _db.ResolveSectionAccessAsync(principal, RolePermissionCatalog.Calendar, ct, requireApprovedUser: true);
        if (calendar is null || (!calendar.Visibility.IsAdmin && calendar.Permission is not { CanView: true, CanEdit: true }))
            return null;
        var tasks = await TaskDeadlinePolicy.ResolveTaskAccessAsync(_db, userId, ct);
        if (tasks is null) return null;
        return new(tasks, calendar.Visibility, await TaskModificationPolicy.RestrictExecutorAsync(_db, ct));
    }

    private static bool CanDecideGoogleReview(GoogleReviewAccess access, GoogleCalendarConnection connection, TaskJournalItem task)
    {
        if (!CanSyncTaskForConnection(connection, task, access.Calendar)) return false;
        return TaskModificationPolicy.Allows(task, connection.UserId, access.Tasks.Visibility.IsAdmin,
            access.Tasks.Permission?.CanEdit == true, access.Tasks.Permission?.CanEditOthers == true, access.RestrictExecutor);
    }

    private IQueryable<GoogleCalendarSyncLog> VisibleGoogleReviews(int connectionId, GoogleReviewAccess access)
    {
        // Set tracking on the outer query. A no-tracking subquery also detaches the
        // included task and decision, leaving only the external link updated.
        var visible = _db.TaskJournalItems.ApplyTaskVisibility(access.Tasks.Visibility, _db);
        return GoogleReviews(connectionId)
            .Where(log => visible.Any(task => task.Id == log.TaskJournalItemId)
                && log.CalendarSyncCalendar!.ConnectionId == connectionId)
            .Include(log => log.TaskJournalItem).ThenInclude(task => task!.Participants)
            .Include(log => log.CalendarSyncCalendar);
    }

    private async Task<List<GoogleCalendarPendingChangeDto>> LoadGoogleReviewsAsync(
        GoogleCalendarConnection connection, CancellationToken ct)
    {
        if (!connection.IsEnabled || !connection.SyncEnabled
            || !await GoogleReviews(connection.Id).AnyAsync(log => log.Status == "pending", ct)) return [];
        var access = await GoogleReviewPermissionsAsync(connection.UserId, ct);
        if (access is null) return [];
        var proposals = await VisibleGoogleReviews(connection.Id, access).AsNoTracking()
            .Where(log => log.Status == "pending" && _db.GoogleCalendarTaskLinks.Any(link => link.ConnectionId == connection.Id
                && link.TaskJournalItemId == log.TaskJournalItemId && link.CalendarSyncCalendarId == log.CalendarSyncCalendarId
                && link.SyncStatus == GoogleReviewStatus && link.GoogleCalendarId == log.CalendarSyncCalendar!.GoogleCalendarId))
            .OrderBy(log => log.Id).Take(50).ToListAsync(ct);
        if (proposals.Count == 0) return [];
        var ids = proposals.Select(log => log.TaskJournalItemId!.Value).ToArray();
        var links = await _db.GoogleCalendarTaskLinks.AsNoTracking().Where(link => link.ConnectionId == connection.Id
            && link.SyncStatus == GoogleReviewStatus && ids.Contains(link.TaskJournalItemId)).ToDictionaryAsync(link => link.TaskJournalItemId, ct);
        var result = new List<GoogleCalendarPendingChangeDto>();
        foreach (var log in proposals)
        {
            var task = log.TaskJournalItem!;
            if (!CanDecideGoogleReview(access, connection, task) || !links.TryGetValue(task.Id, out var link)) continue;
            var review = ReadGoogleReview(log);
            if (log.CalendarSyncCalendarId != link.CalendarSyncCalendarId || !review.Matches(link, connection)) continue;
            result.Add(new(log.Id, task.Id, task.Title, CalendarTimeZoneHelper.NormalizeUtcInstant(task.UpdatedAt ?? task.CreatedAt),
                log.CalendarSyncCalendar!.Name, review.Deleted, review.Title, false, null, null,
                CalendarTimeZoneHelper.NormalizeUtcInstant(task.DueAt), review.StartAt, task.PlannedDurationMinutes,
                review.DurationMinutes, task.Status, review.Status));
        }
        return result;
    }

    private async Task<GoogleReview> ReadCurrentGoogleEventAsync(GoogleCalendarConnection connection, int taskId,
        GoogleReview proposal, CancellationToken ct)
    {
        try
        {
            var token = await ResolveAccessTokenAsync(connection, ct);
            using var request = BuildGoogleRequest(HttpMethod.Get,
                $"{GoogleApiBaseUrl}/calendars/{Uri.EscapeDataString(proposal.CalendarId)}/events/{Uri.EscapeDataString(proposal.EventId)}", token);
            var response = await SendGoogleWithRetryAsync(request, ct);
            if (response.StatusCode == HttpStatusCode.Gone && proposal.Deleted)
                return proposal;
            if (!response.IsSuccessStatusCode) throw new GoogleCalendarReviewUnavailableException();
            using var doc = JsonDocument.Parse(response.Payload);
            var item = doc.RootElement;
            if (item.ValueKind != JsonValueKind.Object || ReadString(item, "id") != proposal.EventId
                || (ReadPayPlannerTaskId(item) is int remoteId && remoteId != taskId))
                throw new GoogleCalendarReviewUnavailableException();
            if (item.TryGetProperty("extendedProperties", out var extended) && extended.ValueKind == JsonValueKind.Object
                && extended.TryGetProperty("private", out var tags) && tags.ValueKind == JsonValueKind.Object
                && ReadString(tags, "payPlannerConnectionId") is string owner
                && owner != connection.Id.ToString(CultureInfo.InvariantCulture))
                throw new GoogleCalendarReviewUnavailableException();
            var state = ReadString(item, "status");
            if (state is not ("confirmed" or "tentative" or "cancelled")) throw new GoogleCalendarReviewUnavailableException();
            return DescribeGoogleReview(connection, proposal.CalendarId, new GoogleEventItem(proposal.EventId,
                ReadString(item, "etag"), state, ReadString(item, "summary"), ReadGoogleDate(item, "start"),
                ReadGoogleDate(item, "end"), ReadPayPlannerTaskId(item)));
        }
        catch (Exception ex) when (!ct.IsCancellationRequested && ex is not GoogleCalendarReviewUnavailableException)
        {
            throw new GoogleCalendarReviewUnavailableException(ex);
        }
    }

    private sealed record GoogleDecision(GoogleCalendarSyncLog Log, GoogleCalendarTaskLink Link, GoogleReview Review,
        SectionAccessContext Tasks)
    {
        public TaskJournalItem Task => Log.TaskJournalItem!;
        public bool IsCurrent(DateTime version) => Log.Status == "pending" && Link.SyncStatus == GoogleReviewStatus
            && CalendarTimeZoneHelper.NormalizeUtcInstant(Task.UpdatedAt ?? Task.CreatedAt) == version;
    }

    private async Task<GoogleDecision> ReadGoogleDecisionAsync(GoogleCalendarConnection connection, int proposalId,
        bool forWrite, CancellationToken ct)
    {
        var access = await GoogleReviewPermissionsAsync(connection.UserId, ct);
        var settings = await LoadCalendarSyncSettingsAsync(ct);
        if (access is null || !connection.IsEnabled || !connection.SyncEnabled || settings.GoogleCalendarSyncEnabled != true
            || ForceCrmForGoogle(settings))
            throw new KeyNotFoundException();
        var logs = VisibleGoogleReviews(connection.Id, access).Where(log => log.Id == proposalId);
        var log = await (forWrite ? logs.AsTracking() : logs.AsNoTracking()).SingleOrDefaultAsync(ct);
        if (log?.TaskJournalItem is not { } task || !CanDecideGoogleReview(access, connection, task))
            throw new KeyNotFoundException();
        var links = _db.GoogleCalendarTaskLinks.Where(link => link.ConnectionId == connection.Id && link.TaskJournalItemId == task.Id
            && link.CalendarSyncCalendarId == log.CalendarSyncCalendarId);
        var link = await (forWrite ? links.AsTracking() : links.AsNoTracking()).SingleOrDefaultAsync(ct);
        var review = ReadGoogleReview(log);
        if (link is null || (log.Status == "pending" && !review.Matches(link, connection))
            || review.Account != connection.GoogleUserId || log.CalendarSyncCalendar?.GoogleCalendarId != review.CalendarId)
            throw new KeyNotFoundException();
        return new(log, link, review, access.Tasks);
    }

    public async Task<bool> ResolvePendingChangeAsync(int userId, int proposalId, bool accept, DateTime crmVersion, CancellationToken ct)
    {
        var syncLock = ConnectionSyncLocks.GetOrAdd(userId, static _ => new SemaphoreSlim(1, 1));
        int? changedTaskId = null;
        await syncLock.WaitAsync(ct);
        try
        {
            var connection = await _db.GoogleCalendarConnections.SingleOrDefaultAsync(row => row.UserId == userId, ct)
                ?? throw new KeyNotFoundException();
            var before = await ReadGoogleDecisionAsync(connection, proposalId, false, ct);
            var decision = accept ? "accepted" : "rejected";
            if (before.Log.Status == decision) return true;
            var version = CalendarTimeZoneHelper.NormalizeUtcInstant(crmVersion);
            if (!before.IsCurrent(version)) return false;
            // Never hold the task transaction over a provider call.
            var remote = await ReadCurrentGoogleEventAsync(connection, before.Task.Id, before.Review, ct);
            await using var lease = await TaskDeadlineRequestLease.TryAcquireAsync(_db, userId, before.Task.Id, ct);
            if (lease is null) return false;
            await _db.Entry(connection).ReloadAsync(ct);
            if (_db.Entry(connection).State == EntityState.Detached || connection.UserId != userId) throw new KeyNotFoundException();
            var current = await ReadGoogleDecisionAsync(connection, proposalId, true, ct);
            if (current.Log.Status == decision) return true;
            if (!current.IsCurrent(version) || current.Review != before.Review || current.Task.Id != before.Task.Id) return false;
            if (remote != current.Review)
            {
                ReplaceGoogleReview(current.Link, current.Task, current.Log, remote);
                await CommitGoogleDeadlineAsync(lease, ct);
                return false;
            }

            var link = current.Link;
            var now = DateTime.UtcNow;
            if (!accept)
            {
                // Recreate a deleted event or overwrite the edited one on the next export.
                link.SyncStatus = remote.Deleted ? "detached" : "active";
                link.LastCrmHash = null;
            }
            else if (remote.Deleted)
            {
                // Retain the external identity as a tombstone. Never delete the CRM task.
                link.SyncStatus = GoogleDetachedStatus;
            }
            else
            {
                var held = await ApplyReviewedGoogleTaskAsync(current, userId, ct);
                link.SyncStatus = held ? TaskDeadlinePolicy.CalendarPendingStatus : "active";
                link.LastCrmHash = null;
            }
            link.LastGoogleHash = remote.Version;
            link.GoogleEtag = remote.Etag ?? link.GoogleEtag;
            link.LastDirection = "google-to-crm";
            link.LastSyncedAt = now;
            link.UpdatedAt = now;
            current.Log.Status = decision;
            current.Log.Message = !accept ? "Сохранена версия CRM."
                : remote.Deleted ? "Событие отсоединено. Задача сохранена в CRM."
                : link.SyncStatus == TaskDeadlinePolicy.CalendarPendingStatus ? "Перенос срока передан на согласование."
                : "Подтверждены изменения Google Calendar.";
            await CommitGoogleDeadlineAsync(lease, ct);
            if (accept && !remote.Deleted) changedTaskId = current.Task.Id;
        }
        finally
        {
            syncLock.Release();
        }

        // The other provider can re-enter calendar sync. Release both locks first.
        if (changedTaskId is int taskId && _externalCalendarSyncCoordinator is not null)
            await _externalCalendarSyncCoordinator.SyncTaskForConnectedUsersAsync(
                taskId, ExternalCalendarSyncCoordinator.GoogleProvider, ct);
        return true;
    }

    private async Task<bool> ApplyReviewedGoogleTaskAsync(GoogleDecision current, int userId, CancellationToken ct)
    {
        var task = current.Task;
        var review = current.Review;
        var newStatus = review.Status;
        var changeStatus = newStatus is not null && newStatus != task.Status;
        if (changeStatus)
        {
            // Approval, cancellation with a reason and reopening use their CRM workflows.
            if (newStatus is "cancelled" or "onApproval" or "overdueApproval" or "approved"
                || task.Status is "onApproval" or "overdueApproval" or "approved" or "done" or "cancelled")
                throw new CalendarDeadlineRequestException("Это изменение статуса нужно выполнить в карточке задачи.");
            var completion = await TaskCompletionApprovalPolicy.ReadAsync(_db, ct);
            var owned = task.AuthorUserId == userId || TaskDeadlinePolicy.IsExecutor(task, userId);
            if (newStatus == "done" && (completion.Requires(task)
                || task.Participants.Any(p => p.Role == "approver" && p.ApprovalStatus != "approved")
                || (!owned && !current.Tasks.Visibility.IsAdmin && current.Tasks.Permission?.CanCompleteOthers != true)))
                throw new CalendarDeadlineRequestException("Измените статус задачи в CRM с учётом порядка согласования.");
        }
        var held = false;
        var date = review.StartAt ?? task.DueAt;
        var resize = review.DurationMinutes is int minutes && minutes != task.PlannedDurationMinutes;
        if (date != task.DueAt || resize)
        {
            var policy = await TaskDeadlinePolicy.ReadAsync(_db, ct);
            if (policy.Restrict && TaskDeadlinePolicy.IsDelegatedCalendar(userId, current.Log.CalendarSyncCalendar!.OwnerUserId))
                throw new CalendarDeadlineRequestException(TaskDeadlinePolicy.DelegatedCalendarMessage);
            if (policy.RestrictsDirectMove(task, userId, await policy.HasAdminExceptionAsync(_db, userId, ct)))
            {
                // A deadline request carries only a start date. Keep the entire proposal
                // pending when a restricted duration change cannot be requested.
                if (resize)
                    throw new CalendarDeadlineRequestException("Исполнителю нельзя изменить длительность этой задачи. Обратитесь к постановщику.");
                if (newStatus is "done" or "cancelled" ||
                    !await policy.QueueCalendarRequestAsync(_db, task, userId, date, "Google Calendar", ct))
                    throw new CalendarDeadlineRequestException(TaskDeadlinePolicy.CalendarRequestUnavailable);
                held = true;
            }
            else
            {
                task.DueAt = date;
                task.PlannedDurationMinutes = review.DurationMinutes ?? task.PlannedDurationMinutes;
            }
        }
        if (changeStatus) task.Status = newStatus!;
        task.Title = review.Title ?? task.Title;
        task.UpdatedAt = DateTime.UtcNow;
        return held;
    }
}
