using System.Globalization;
using System.Security.Claims;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;

namespace PayPlanner.Api.Services.Tasks;

internal sealed record TaskDeadlinePolicy(bool Restrict, bool AllowRequests, int? FallbackReviewerId,
    IReadOnlyCollection<int>? AdminExceptionRoleIds = null, IReadOnlyCollection<int>? AdminOtherAuthorRoleIds = null,
    string RestrictionMode = "all", IReadOnlySet<int>? RestrictedUserIds = null)
{
    public const string RestrictKey = "tasks.restrictExecutorDeadlineChanges";
    public const string ModeKey = "tasks.deadlineChangeRestrictionMode";
    public const string RestrictedUsersKey = "tasks.deadlineChangeRestrictedUserIds";
    public const string AllowRequestsKey = "tasks.allowExecutorDeadlineChangeRequests";
    public const string ReviewerKey = "tasks.deadlineChangeReviewerUserId";
    public const string AdminExceptionRolesKey = "tasks.deadlineChangeAdminExceptionRoleIds";
    public const string AdminOtherAuthorRolesKey = "tasks.deadlineChangeAdminOtherAuthorRoleIds";
    public const string DirectChangeMessage = "Исполнитель может изменить срок только через запрос переноса.";
    public const string StaleMessage = "Срок задачи уже изменился. Обновите карточку и повторите действие.";
    public const string ReviewerUnavailableMessage = "Нет доступного согласующего, который не выполняет эту задачу. Попросите администратора проверить руководителя по переносам.";
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);

    internal static string ReadMode(IReadOnlyDictionary<string, string> values) =>
        values.GetValueOrDefault(ModeKey) == "selected" ? "selected" : "all";

    // Legacy installations and incomplete settings keep the original protection for everyone.
    internal bool RestrictsEveryone => Restrict && (RestrictionMode != "selected" || RestrictedUserIds is not { Count: > 0 });

    internal bool AppliesTo(int? userId) =>
        Restrict && (RestrictsEveryone || userId is not > 0 || RestrictedUserIds!.Contains(userId.Value));

    // A selected co-executor cannot set a different due date by reviewing another executor's request.
    internal bool RequiresIndependentReviewer(TaskJournalItem task, int? requesterId, int? reviewingAdminId = null) =>
        AppliesTo(requesterId) ||
        (task.AuthorUserId is int authorId && AppliesTo(authorId) && IsExecutor(task, authorId)) ||
        (reviewingAdminId is int adminId && AppliesTo(adminId) && IsExecutor(task, adminId));

    internal bool RequiresIndependentReviewer(TaskJournalDeadlineChangeRequest request) =>
        request.CreatedComment?.MetadataJson.Contains(IndependentReviewerMarker, StringComparison.Ordinal) == true ||
        RequiresIndependentReviewer(request.TaskJournalItem, request.RequestedByUserId);

    // UpdatedAt of a pending request is the version of its reassignment. Original assignments
    // and completed reviews are history. Only an obsolete fallback route may return to the author.
    internal static bool HasReassignedReviewer(TaskJournalDeadlineChangeRequest request, int? authorId) =>
        request.Status == "pending" && request.UpdatedAt.HasValue && request.RequestedByUserId.HasValue &&
        request.ReviewerUserId != authorId;

    internal static Reviewer? AuthorReviewer(TaskJournalItem task) =>
        task.AuthorUserId is int authorId ? new Reviewer(authorId, task.AuthorName) : null;

    internal static async Task<TaskDeadlinePolicy> ReadAsync(PaymentContext db, CancellationToken ct)
    {
        var values = await db.SystemSettings.AsNoTracking()
            .Where(item => item.Key == RestrictKey || item.Key == ModeKey || item.Key == RestrictedUsersKey ||
                item.Key == AllowRequestsKey || item.Key == ReviewerKey || item.Key == AdminExceptionRolesKey)
            .ToDictionaryAsync(item => item.Key, item => item.Value, ct);
        return new(
            bool.TryParse(values.GetValueOrDefault(RestrictKey), out var restrict) && restrict,
            !bool.TryParse(values.GetValueOrDefault(AllowRequestsKey), out var enabled) || enabled,
            int.TryParse(values.GetValueOrDefault(ReviewerKey), out var reviewer) && reviewer > 0 ? reviewer : null,
            TaskCompletionApprovalPolicy.ParseUserIds(values.GetValueOrDefault(AdminExceptionRolesKey)),
            RestrictionMode: ReadMode(values),
            RestrictedUserIds: TaskCompletionApprovalPolicy.ParseUserIds(values.GetValueOrDefault(RestrictedUsersKey)).ToHashSet());
    }

    // A queued MAX assignment includes UpdatedAt. Preserve its identity across PostgreSQL
    // microsecond rounding and never reuse it when the same reviewer returns after a clock change.
    internal static DateTime NextReviewerAssignmentTime(DateTime? previous, DateTime now)
    {
        const long step = TimeSpan.TicksPerMicrosecond;
        var ticks = now.Ticks - now.Ticks % step;
        if (previous is DateTime prior && ticks <= prior.Ticks)
            ticks = prior.Ticks - prior.Ticks % step + step;
        return new DateTime(ticks, now.Kind);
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

    internal readonly record struct AdminExceptions(bool SelfAssigned, bool OtherAuthor);

    internal async Task<AdminExceptions> GetJournalExceptionsAsync(PaymentContext db, int userId, CancellationToken ct)
    {
        if (!AppliesTo(userId) || (AdminExceptionRoleIds is not { Count: > 0 } && AdminOtherAuthorRoleIds is not { Count: > 0 }))
            return default;

        // Одна проверка актуальной роли на операцию, в том числе при массовом переносе.
        var adminRoles = AdministratorRoles(db).Select(role => role.Id);
        var roleId = await db.Users.AsNoTracking()
            .Where(user => user.Id == userId && user.IsActive && user.IsApproved && adminRoles.Contains(user.RoleId))
            .Select(user => (int?)user.RoleId).SingleOrDefaultAsync(ct);
        return roleId is int id
            ? new(AdminExceptionRoleIds?.Contains(id) == true, AdminOtherAuthorRoleIds?.Contains(id) == true)
            : default;
    }

    // Входящая синхронизация календарей не получает право переноса задач другого постановщика.
    internal async Task<bool> HasAdminExceptionAsync(PaymentContext db, int userId, CancellationToken ct) =>
        (await GetJournalExceptionsAsync(db, userId, ct)).SelfAssigned;

    internal enum MovePermission { Direct, RequestRequired, OtherAuthorException }

    internal bool RestrictsDirectMove(TaskJournalItem task, int userId, bool hasAdminException) =>
        CheckJournalMove(task, userId, new AdminExceptions(hasAdminException, false),
            task.AuthorUserId, IsExecutor(task, userId)) == MovePermission.RequestRequired;

    internal MovePermission CheckJournalMove(TaskJournalItem task, int userId, AdminExceptions exceptions, int? nextAuthorId, bool willExecute)
    {
        if (!AppliesTo(userId)) return MovePermission.Direct;
        var wasExecutor = IsExecutor(task, userId);
        if (!wasExecutor && !willExecute) return MovePermission.Direct;
        // Нельзя получить исключение, одновременно меняя постановщика или назначая/снимая себя.
        if (!wasExecutor || !willExecute || task.AuthorUserId is not > 0 || nextAuthorId != task.AuthorUserId)
            return MovePermission.RequestRequired;
        if (task.AuthorUserId == userId)
            return exceptions.SelfAssigned ? MovePermission.Direct : MovePermission.RequestRequired;
        return exceptions.OtherAuthor ? MovePermission.OtherAuthorException : MovePermission.RequestRequired;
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
        var reviewers = await ResolveReviewersAsync(db, [(task.Id, task, requesterId)], ct);
        return reviewers.GetValueOrDefault(task.Id);
    }

    // Resolve authors first, then the fallback for unresolved requests. Never share visibility across users.
    internal async Task<Dictionary<int, Reviewer>> ResolveReviewersAsync(PaymentContext db,
        IReadOnlyList<(int Key, TaskJournalItem Task, int? RequesterId)> requests, CancellationToken ct)
    {
        var result = new Dictionary<int, Reviewer>();
        if (requests.Count == 0) return result;
        foreach (var fallback in new[] { false, true })
        {
            if (fallback && (FallbackReviewerId is null || result.Count == requests.Count)) break;
            var candidates = requests
                .Where(item => !result.ContainsKey(item.Key) && (!fallback || item.Task.AuthorUserId != FallbackReviewerId))
                .GroupBy(item => fallback ? FallbackReviewerId : item.Task.AuthorUserId);
            foreach (var group in candidates)
            {
                if (group.Key is not int id || id <= 0) continue;
                var eligible = group.Where(item => item.RequesterId != id && !IsExecutor(item.Task, id)).ToArray();
                if (eligible.Length == 0) continue;
                var access = await ResolveTaskAccessAsync(db, id, ct);
                if (access is null) continue;
                var taskIds = eligible.Select(item => item.Task.Id).ToArray();
                var visible = await db.TaskJournalItems.AsNoTracking().ApplyTaskVisibility(access.Visibility, db)
                    .Where(item => taskIds.Contains(item.Id)).Select(item => item.Id).ToHashSetAsync(ct);
                if (visible.Count == 0) continue;
                var name = await db.Users.AsNoTracking().Where(item => item.Id == id)
                    .Select(item => item.FullName == "" ? item.Email : item.FullName).SingleOrDefaultAsync(ct);
                if (name is null) continue;
                var reviewer = new Reviewer(id, name);
                foreach (var item in eligible)
                    if (visible.Contains(item.Task.Id)) result.Add(item.Key, reviewer);
            }
        }
        return result;
    }

    // The caller owns the transaction and has locked and freshly read the task.
    internal async Task<bool> QueueCalendarRequestAsync(PaymentContext db, TaskJournalItem task, int actorId,
        DateTime requestedDueAt, string provider, CancellationToken ct, bool executorCannotEdit = false)
    {
        if (!AllowRequests || !Restrict || (!AppliesTo(actorId) && !executorCannotEdit)
            || !IsExecutor(task, actorId) || requestedDueAt == default || task.DueAt == requestedDueAt
            || task.Status?.Trim().ToLowerInvariant() is "done" or "cancelled") return false;
        var actor = await ResolveTaskAccessAsync(db, actorId, ct);
        if (actor is null || !await db.TaskJournalItems.AsNoTracking().ApplyTaskVisibility(actor.Visibility, db)
                .AnyAsync(item => item.Id == task.Id, ct)) return false;
        var reviewer = await ResolveReviewerAsync(db, task, ct, actorId);
        if (reviewer is null) return false;
        // A replay can hold an event for review only while the original request is still actionable.
        var pending = await db.TaskJournalDeadlineChangeRequests.AsNoTracking()
            .Where(item => item.TaskJournalItemId == task.Id && item.Status == "pending")
            .Select(item => new
            {
                item.RequestedByUserId,
                item.CurrentDueAt,
                item.RequestedDueAt,
                Independent = item.CreatedComment != null && item.CreatedComment.TaskJournalItemId == task.Id
                    && item.CreatedComment.AuthorUserId == actorId
                    && item.CreatedComment.MetadataJson.Contains(IndependentReviewerMarker),
            })
            .SingleOrDefaultAsync(ct);
        if (pending is not null)
            return pending.Independent && pending.RequestedByUserId == actorId && pending.CurrentDueAt == task.DueAt
                && pending.RequestedDueAt == requestedDueAt;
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
