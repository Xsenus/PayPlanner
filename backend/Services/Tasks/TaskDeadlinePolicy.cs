using System.Globalization;
using System.Security.Claims;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;

namespace PayPlanner.Api.Services.Tasks;

internal sealed record TaskDeadlinePolicy(bool Restrict, bool AllowRequests, int? FallbackReviewerId,
    IReadOnlyCollection<int>? AdminExceptionRoleIds = null)
{
    public const string RestrictKey = "tasks.restrictExecutorDeadlineChanges";
    public const string AllowRequestsKey = "tasks.allowExecutorDeadlineChangeRequests";
    public const string ReviewerKey = "tasks.deadlineChangeReviewerUserId";
    public const string AdminExceptionRolesKey = "tasks.deadlineChangeAdminExceptionRoleIds";
    public const string DirectChangeMessage = "Исполнитель может изменить срок только через запрос переноса.";
    public const string StaleMessage = "Срок задачи уже изменился. Обновите карточку и повторите действие.";
    public const string ReviewerUnavailableMessage = "Нет доступного согласующего, который не выполняет эту задачу. Попросите администратора проверить руководителя по переносам.";
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);

    internal static async Task<TaskDeadlinePolicy> ReadAsync(PaymentContext db, CancellationToken ct)
    {
        var values = await db.SystemSettings.AsNoTracking()
            .Where(item => item.Key == RestrictKey || item.Key == AllowRequestsKey || item.Key == ReviewerKey || item.Key == AdminExceptionRolesKey)
            .ToDictionaryAsync(item => item.Key, item => item.Value, ct);
        return new(
            bool.TryParse(values.GetValueOrDefault(RestrictKey), out var restrict) && restrict,
            !bool.TryParse(values.GetValueOrDefault(AllowRequestsKey), out var enabled) || enabled,
            int.TryParse(values.GetValueOrDefault(ReviewerKey), out var reviewer) && reviewer > 0 ? reviewer : null,
            TaskCompletionApprovalPolicy.ParseUserIds(values.GetValueOrDefault(AdminExceptionRolesKey)));
    }

    internal const string CalendarPendingStatus = "deadline-review";
    internal const string IndependentReviewerMarker = "\"requiresIndependentReviewer\":true";
    internal const string DelegatedCalendarMessage = "Редактор события в общем календаре неизвестен. Запросите перенос в карточке задачи от имени исполнителя.";
    internal const string CalendarRequestUnavailable = "Запрос переноса не создан. Проверьте настройки запросов, доступ руководителя и наличие действующего запроса по этой задаче.";

    internal static bool IsDelegatedCalendar(int connectionUserId, int? calendarOwnerUserId)
        => calendarOwnerUserId.HasValue && calendarOwnerUserId.Value != connectionUserId;

    internal static Task<bool> HasPendingCalendarRequestAsync(PaymentContext db, int taskId, int actorId, CancellationToken ct)
        => db.TaskJournalDeadlineChangeRequests.AsNoTracking().AnyAsync(item => item.TaskJournalItemId == taskId
            && item.RequestedByUserId == actorId && item.Status == "pending", ct);

    internal static bool IsExecutor(TaskJournalItem task, int userId) =>
        task.AssigneeUserId == userId || task.Participants.Any(participant =>
            participant.UserId == userId && string.Equals(participant.Role, "assignee", StringComparison.OrdinalIgnoreCase));

    internal static IQueryable<Role> AdministratorRoles(PaymentContext db) =>
        db.Roles.AsNoTracking().Where(role => role.Name.ToLower() == "admin");

    internal Task<bool> HasAdminExceptionAsync(PaymentContext db, int userId, CancellationToken ct)
    {
        if (!Restrict || AdminExceptionRoleIds is not { Count: > 0 } roles) return Task.FromResult(false);
        var allowedRoles = AdministratorRoles(db).Where(role => roles.Contains(role.Id)).Select(role => role.Id);
        return db.Users.AsNoTracking().AnyAsync(user => user.Id == userId && user.IsActive && user.IsApproved
            && allowedRoles.Contains(user.RoleId), ct);
    }

    internal bool RestrictsDirectMove(TaskJournalItem task, int userId, bool hasAdminException) =>
        RestrictsDirectMove(task, userId, hasAdminException, task.AuthorUserId, IsExecutor(task, userId));

    internal bool RestrictsDirectMove(TaskJournalItem task, int userId, bool hasAdminException, int? nextAuthorId, bool willExecute)
    {
        if (!Restrict) return false;
        var wasExecutor = IsExecutor(task, userId);
        return (wasExecutor || willExecute) && !(hasAdminException && task.AuthorUserId == userId && nextAuthorId == userId
            && wasExecutor && willExecute);
    }

    internal static async Task<SectionAccessContext?> ResolveTaskAccessAsync(PaymentContext db, int userId, CancellationToken ct)
    {
        var principal = new ClaimsPrincipal(new ClaimsIdentity(
            [new Claim(ClaimTypes.NameIdentifier, userId.ToString(CultureInfo.InvariantCulture))], "task-deadline"));
        var access = await db.ResolveSectionAccessAsync(principal, RolePermissionCatalog.Tasks, ct, requireApprovedUser: true);
        return access is not null && (access.Visibility.IsAdmin || access.Permission?.CanView == true) ? access : null;
    }

    internal async Task<Reviewer?> ResolveReviewerAsync(PaymentContext db, TaskJournalItem task, CancellationToken ct, int? requesterId = null)
    {
        foreach (var id in new[] { task.AuthorUserId, FallbackReviewerId }.Distinct())
        {
            if (id is not > 0 || id == requesterId || IsExecutor(task, id.Value)) continue;
            var access = await ResolveTaskAccessAsync(db, id.Value, ct);
            if (access is null || !await db.TaskJournalItems.AsNoTracking().ApplyTaskVisibility(access.Visibility, db)
                    .AnyAsync(item => item.Id == task.Id, ct)) continue;
            var name = await db.Users.AsNoTracking().Where(item => item.Id == id)
                .Select(item => item.FullName == "" ? item.Email : item.FullName).SingleOrDefaultAsync(ct);
            if (name is not null) return new Reviewer(id.Value, name);
        }
        return null;
    }

    // The caller owns the transaction and has locked and freshly read the task.
    internal async Task<bool> QueueCalendarRequestAsync(PaymentContext db, TaskJournalItem task, int actorId,
        DateTime requestedDueAt, string provider, CancellationToken ct)
    {
        if (!AllowRequests || !IsExecutor(task, actorId) || task.DueAt == requestedDueAt) return false;
        var actor = await ResolveTaskAccessAsync(db, actorId, ct);
        if (actor is null || !await db.TaskJournalItems.AsNoTracking().ApplyTaskVisibility(actor.Visibility, db)
                .AnyAsync(item => item.Id == task.Id, ct)) return false;
        var pending = await db.TaskJournalDeadlineChangeRequests.AsNoTracking()
            .Where(item => item.TaskJournalItemId == task.Id && item.Status == "pending")
            .Select(item => new { item.RequestedByUserId, item.RequestedDueAt })
            .SingleOrDefaultAsync(ct);
        if (pending is not null) return pending.RequestedByUserId == actorId && pending.RequestedDueAt == requestedDueAt;
        var reviewer = await ResolveReviewerAsync(db, task, ct);
        if (reviewer is null) return false;
        var name = await db.Users.AsNoTracking().Where(item => item.Id == actorId)
            .Select(item => item.FullName == "" ? item.Email : item.FullName).SingleAsync(ct);
        var now = DateTime.UtcNow;
        var reason = $"Изменение времени связанного события в {provider}.";
        var comment = new TaskJournalComment
        {
            TaskJournalItemId = task.Id,
            AuthorUserId = actorId,
            AuthorName = name,
            Kind = "system",
            Text = $"Запрошен перенос срока из календаря. {reason}",
            MetadataJson = JsonSerializer.Serialize(new { type = "deadlineChangeRequest", requestedDueAt, reason, requiresIndependentReviewer = true }, JsonOptions),
            CreatedAt = now
        };
        db.TaskJournalDeadlineChangeRequests.Add(new TaskJournalDeadlineChangeRequest
        {
            TaskJournalItemId = task.Id,
            RequestedByUserId = actorId,
            RequestedByName = name,
            ReviewerUserId = reviewer.Id,
            ReviewerName = reviewer.Name,
            CurrentDueAt = task.DueAt,
            RequestedDueAt = requestedDueAt,
            Reason = reason,
            Status = "pending",
            CreatedAt = now,
            CreatedComment = comment,
            ReviewerDispatchPending = true,
        });
        task.UpdatedAt = now;
        return true;
    }

    internal sealed record Reviewer(int Id, string Name);
}

internal sealed class CalendarDeadlineRequestException(string message) : InvalidOperationException(message);
