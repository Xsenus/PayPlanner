using System.Data;
using System.Globalization;
using System.Net;
using System.Security.Claims;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.ChangeTracking;
using Npgsql;
using PayPlanner.Api.Data;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Clients;
using PayPlanner.Api.Services.Documents;
using PayPlanner.Api.Services.Invoices;
using PayPlanner.Api.Services.Notifications;
using PayPlanner.Api.Services.Tasks;
using PayPlanner.Api.Services.Storage;

namespace PayPlanner.Api.Controllers;

[ApiController]
[Route("api/tasks")]
[Authorize]
public partial class TasksController : ControllerBase
{
    private const long MaxTaskFileBytes = 25L * 1024L * 1024L;
    private const int PlanningReportTaskLimit = 5000;
    private const int CalendarExportTaskLimit = 1000;
    private const string InternalTaskObjectName = "Внутренняя задача";
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);
    private static readonly HashSet<string> AllowedStatuses = new(StringComparer.OrdinalIgnoreCase)
    {
        "new", "inProgress", "waiting", "onApproval", "approved", "revision", "overdueApproval", "done", "cancelled"
    };
    private static readonly HashSet<string> AllowedPriorities = new(StringComparer.OrdinalIgnoreCase)
    {
        "low", "normal", "high", "urgent"
    };
    private static readonly HashSet<string> AllowedTypes = new(StringComparer.OrdinalIgnoreCase)
    {
        "task", "budget", "contact", "document", "reminder", "control", "courtHearing", "meeting"
    };
    private static readonly HashSet<string> AllowedReminders = new(StringComparer.OrdinalIgnoreCase)
    {
        "atDue", "before15m", "before1h", "before12h", "before1d", "before3d", "before7d", "dailyOverdue"
    };
    private static readonly HashSet<string> AllowedChannels = new(StringComparer.OrdinalIgnoreCase)
    {
        "inApp", "email", "telegram"
    };
    private static readonly HashSet<string> AllowedParticipantRoles = new(StringComparer.OrdinalIgnoreCase)
    {
        "assignee", "observer", "approver"
    };
    private static readonly HashSet<string> AllowedApprovalDecisions = new(StringComparer.OrdinalIgnoreCase)
    {
        "approved", "revisionRequested"
    };
    private static readonly HashSet<string> AllowedTemplateBindingTypes = new(StringComparer.OrdinalIgnoreCase)
    {
        "none", "caseStage", "caseType"
    };
    private static readonly string[] ActiveTaskStatuses =
    [
        "new", "inProgress", "waiting", "onApproval", "approved", "revision", "overdueApproval"
    ];
    private static readonly HashSet<string> AllowedAutomationPreviewCategories = new(StringComparer.Ordinal)
    {
        "candidate", "criticalCandidate", "activeTask", "unassigned", "recentActivity", "excludedStatus", "disabled", "vacation"
    };
    private const string RestrictExecutorEditingSettingKey = TaskModificationPolicy.RestrictExecutorKey;
    private const string AllowExecutorDeadlineChangeRequestsSettingKey = TaskDeadlinePolicy.AllowRequestsKey;
    private const string ExecutorCompletionAllowedUserIdsSettingKey = "tasks.executorCompletionAllowedUserIds";
    private const string RequireCompletionApprovalSettingKey = TaskCompletionApprovalPolicy.LegacyModeKey;
    private const string CompletionApprovalModeSettingKey = TaskCompletionApprovalPolicy.ModeKey;
    private const string CompletionApprovalRequiredUserIdsSettingKey = TaskCompletionApprovalPolicy.SelectedUsersKey;
    private const string CompletionApprovalReviewerSettingKey = TaskCompletionApprovalPolicy.ReviewerKey;
    private const string RequireCompletionResultSettingKey = "tasks.requireCompletionResult";
    private const string ObserverManagerRolesSettingKey = "tasks.observerManagerRoleIds";
    private const string DailyOverdueReminderEnabledSettingKey = "tasks.dailyOverdueReminderEnabled";
    private const string BirthdayTaskAutomationEnabledSettingKey = "tasks.automation.birthdays.enabled";
    private const string EmployeeBirthdayTaskAutomationEnabledSettingKey = "tasks.automation.birthdays.employees.enabled";
    private const string BirthdayTaskLeadDaysSettingKey = "tasks.automation.birthdays.leadDays";
    private const string BirthdayClientUseSelectedAssigneeSettingKey = "tasks.automation.birthdays.clients.useSelectedAssignee";
    private const string BirthdayTaskAssigneeUserIdSettingKey = "tasks.automation.birthdays.assigneeUserId";
    private const string CaseFinalReportAssigneeUserIdSettingKey = ClientCaseFinalReportTaskService.AssigneeUserIdSettingKey;
    private const string CourtEventLeaderUserIdSettingKey = NotificationService.CourtEventLeaderUserIdSettingKey;
    private const string AllowAdminCompleteAnyTaskSettingKey = "tasks.allowAdminCompleteAnyTask";
    private const string FinancialDocumentsResponsibleUserSettingKey = "tasks.financialDocumentsResponsibleUserId";
    private const string ApprovalDueDaysSettingKey = "tasks.approvalDueDays";
    private const int DefaultApprovalDueDays = 5;
    private const string TaskCardWindowModeSettingKey = "tasks.taskCardWindowMode";
    private const string ContractTaskBillingModeSettingKey = "tasks.contractTaskBillingMode";
    private const string RequireContractOnCreationKey = "tasks.requireContractOnTaskCreation";
    private const string RetainContractTasks = "retainContractTasks";
    private const string AllowFutureContractClassification = "allowFutureClassification";
    private const string ContractBillingNotIncluded = "notIncluded";
    private const string ContractBillingPolicyDisabled = "policyDisabled";
    private const string ContractBillingReviewRequired = "reviewRequired";
    private const string ContractBillingFinancialHistory = "financialHistory";
    private const string TaskCardWindowModeLegacy = "legacy";
    private const string TaskCardWindowModeModern = "modern";
    private const string ApprovalQuickActionModeSettingKey = "tasks.approvalQuickActionMode";
    private const string ApprovalQuickActionModeCompletionButton = "completionButton";
    private const string ApprovalQuickActionModeSeparateButton = "separateButton";
    private const string TaskStickerStylesSettingKey = "tasks.stickerStyles";
    private const string CaseInactivityAutomationEnabledSettingKey = "tasks.automation.caseControl.enabled";
    private const string CaseInactivityAutomationDaysSettingKey = "tasks.automation.caseControl.inactiveDays";
    private const string CaseInactivityAutomationLimitSettingKey = "tasks.automation.caseControl.limit";
    private const string CaseInactivityAutomationDefaultAssigneeSettingKey = "tasks.automation.caseControl.defaultAssigneeUserId";
    private const string CaseInactivityAutomationEscalationDaysSettingKey = "tasks.automation.caseControl.escalationDays";
    private const string CaseInactivityAutomationEscalationUserSettingKey = "tasks.automation.caseControl.escalationUserId";
    private const string CaseInactivityAutomationRunLocalTimeSettingKey = "tasks.automation.caseControl.runLocalTime";
    private const string CaseInactivityAutomationScheduleTimeZoneSettingKey = "tasks.automation.caseControl.scheduleTimeZone";
    private const string CaseInactivityAutomationTag = CaseInactivityAutomationQuery.AutomationTag;
    private const string CalendarSyncSettingsKey = "calendarSync.settings";
    private const string ProfileTimeZoneSettingKey = "profile.timeZoneId";
    private static readonly IReadOnlyDictionary<string, TaskStickerStyle> DefaultTaskStickerStyles =
        new Dictionary<string, TaskStickerStyle>(StringComparer.Ordinal)
        {
            ["priority.low"] = new() { Label = "Низкий", ShortLabel = "Низкий", BackgroundColor = "#f8fafc", TextColor = "#475569", BorderColor = "#e2e8f0" },
            ["priority.normal"] = new() { Label = "Обычный", ShortLabel = "Обычный", BackgroundColor = "#eff6ff", TextColor = "#1d4ed8", BorderColor = "#bfdbfe" },
            ["priority.high"] = new() { Label = "Высокий", ShortLabel = "Высокий", BackgroundColor = "#fffbeb", TextColor = "#b45309", BorderColor = "#fde68a" },
            ["priority.urgent"] = new() { Label = "Срочно", ShortLabel = "Срочно", BackgroundColor = "#fff1f2", TextColor = "#be123c", BorderColor = "#fecdd3" },
            ["billing.unbilled"] = new() { Label = "ПЛАТНАЯ · НЕ ВЫСТАВЛЕН СЧЁТ", ShortLabel = "БЕЗ СЧЁТА", BackgroundColor = "#ffe4e6", TextColor = "#9f1239", BorderColor = "#fda4af" },
            ["billing.invoiced"] = new() { Label = "В СЧЁТЕ", ShortLabel = "В СЧЁТЕ", BackgroundColor = "#d1fae5", TextColor = "#065f46", BorderColor = "#6ee7b7" },
            ["billing.fixed"] = new() { Label = "КЛИЕНТСКАЯ · ФИКСИРОВАННЫЙ ДОГОВОР", ShortLabel = "ФИКС. ДОГОВОР", BackgroundColor = "#ede9fe", TextColor = "#5b21b6", BorderColor = "#c4b5fd" },
            ["billing.unpaid"] = new() { Label = "НЕОПЛАЧИВАЕМАЯ · НЕ ДЛЯ СЧЁТА", ShortLabel = "НЕ ДЛЯ СЧЁТА", BackgroundColor = "#f1f5f9", TextColor = "#334155", BorderColor = "#cbd5e1" },
            ["billing.internal"] = new() { Label = "ВНУТРЕННЯЯ · НЕ ДЛЯ СЧЁТА", ShortLabel = "НЕ ДЛЯ СЧЁТА", BackgroundColor = "#f1f5f9", TextColor = "#334155", BorderColor = "#cbd5e1" },
        };

    private readonly PaymentContext _db;
    private readonly INotificationService _notificationService;
    private readonly ICaseDocumentStorage _caseDocumentStorage;
    private readonly IInvoiceDocumentPdfService? _pdfService;
    private readonly IExternalCalendarSyncCoordinator? _externalCalendarSyncCoordinator;
    private readonly IExternalCalendarTaskSyncOutbox? _externalCalendarTaskSyncOutbox;
    private readonly CaseInactivityAutomationMutationGate _caseInactivityAutomationMutationGate;
    private readonly ISystemJobRunStateService? _systemJobRunState;
    private readonly IRealtimeNotificationPublisher _realtimePublisher;
    private readonly string _taskFilesRoot;
    private readonly IProductStorageReader? _productStorageReader;
    private readonly IManagedTaskFileUploadService? _managedTaskUploads;
    private readonly IProductStorageDeletionService? _productStorageDeletion;
    private readonly ITaskFilePublicationAuthorizationService _taskFilePublicationAuthorization;
    private readonly ITaskFileUploadStatusReader? _taskFileUploadStatusReader;
    private readonly ILogger<TaskDeadlineReviewerDispatchProcessor>? _reviewerDispatchLogger;
    private readonly ILogger<TaskStatusNotificationDispatchProcessor>? _statusDispatchLogger;
    private readonly TaskScheduleGuard _scheduleGuard;

    public TasksController(
        PaymentContext db,
        INotificationService notificationService,
        IWebHostEnvironment? environment = null,
        ICaseDocumentStorage? caseDocumentStorage = null,
        IInvoiceDocumentPdfService? pdfService = null,
        IExternalCalendarSyncCoordinator? externalCalendarSyncCoordinator = null,
        IExternalCalendarTaskSyncOutbox? externalCalendarTaskSyncOutbox = null,
        IConfiguration? configuration = null,
        CaseInactivityAutomationMutationGate? caseInactivityAutomationMutationGate = null,
        ISystemJobRunStateService? systemJobRunState = null,
        IRealtimeNotificationPublisher? realtimePublisher = null,
        IProductStorageReader? productStorageReader = null,
        IManagedTaskFileUploadService? managedTaskUploads = null,
        IProductStorageDeletionService? productStorageDeletion = null,
        ITaskFilePublicationAuthorizationService? taskFilePublicationAuthorization = null,
        ITaskFileUploadStatusReader? taskFileUploadStatusReader = null,
        ILogger<TaskDeadlineReviewerDispatchProcessor>? reviewerDispatchLogger = null,
        ILogger<TaskStatusNotificationDispatchProcessor>? statusDispatchLogger = null,
        IDataProtectionProvider? scheduleProtection = null)
    {
        _db = db;
        _scheduleGuard = new TaskScheduleGuard(db, scheduleProtection);
        _productStorageReader = productStorageReader;
        _managedTaskUploads = managedTaskUploads;
        _productStorageDeletion = productStorageDeletion;
        _taskFilePublicationAuthorization = taskFilePublicationAuthorization ?? new TaskFilePublicationAuthorizationService(db);
        _taskFileUploadStatusReader = taskFileUploadStatusReader;
        _reviewerDispatchLogger = reviewerDispatchLogger;
        _statusDispatchLogger = statusDispatchLogger;
        _notificationService = notificationService;
        _caseDocumentStorage = caseDocumentStorage ?? new LocalCaseDocumentStorage(environment, configuration);
        _pdfService = pdfService;
        _externalCalendarSyncCoordinator = externalCalendarSyncCoordinator;
        _externalCalendarTaskSyncOutbox = externalCalendarTaskSyncOutbox;
        _caseInactivityAutomationMutationGate = caseInactivityAutomationMutationGate
            ?? new CaseInactivityAutomationMutationGate();
        _systemJobRunState = systemJobRunState;
        _realtimePublisher = realtimePublisher ?? NoOpRealtimeNotificationPublisher.Instance;
        _taskFilesRoot = Path.Combine(
            ApplicationFileStoragePaths.ResolveRoot(environment, configuration, AppContext.BaseDirectory),
            "task-files");
    }

    [HttpGet]
    public async Task<ActionResult<PagedResponse<TaskJournalItemDto>>> GetTasks(
        [FromQuery] string? search,
        [FromQuery] string? status,
        [FromQuery] string? type,
        [FromQuery] int? assigneeUserId,
        [FromQuery] DateTime? from,
        [FromQuery] DateTime? to,
        [FromQuery] int? clientCaseId = null,
        [FromQuery] int? clientId = null,
        [FromQuery] int? legalEntityId = null,
        [FromQuery] string? priority = null,
        [FromQuery] bool? underControl = null,
        [FromQuery] int? authorUserId = null,
        [FromQuery] string? participantRole = null,
        [FromQuery] bool approvalScope = false,
        [FromQuery] string? metric = null,
        [FromQuery] DateTime? todayFrom = null,
        [FromQuery] DateTime? todayTo = null,
        [FromQuery] bool calendarView = false,
        [FromQuery] bool includeDeadlineChangeRequests = false,
        [FromQuery] int page = 1,
        [FromQuery] int pageSize = 50,
        [FromQuery] string? sortBy = null,
        [FromQuery] string? sortDir = null,
        [FromQuery] string? billingStatus = null,
        [FromQuery] bool untriaged = false,
        [FromQuery] bool includeOngoing = false,
        CancellationToken ct = default,
        [FromQuery] int[]? assigneeUserIds = null)
    {
        var access = await GetTaskAccessAsync(ct, calendarView ? RolePermissionCatalog.Calendar : RolePermissionCatalog.Tasks);
        if (access is null)
        {
            return Unauthorized();
        }

        if (!access.IsAdmin && access.Permission?.CanView != true)
        {
            return Forbid();
        }

        if (!AreValidCalendarAssigneeUserIds(assigneeUserIds))
        {
            return BadRequest(new { message = "Выберите не более 500 сотрудников с корректными идентификаторами." });
        }

        var deadlineScope = approvalScope && !access.IsAdmin ? await ReadDeadlineScopeAsync(ct) : null;
        // Only schedule lookups opt in. Keep the journal's usual start-date filter
        // and apply visibility, assignee and period before counting or paginating.
        var ongoingFrom = includeOngoing && to.HasValue ? from : null;
        var query = BuildTaskJournalListQuery(
            access,
            search,
            status,
            type,
            assigneeUserId,
            ongoingFrom.HasValue ? null : from,
            to,
            clientCaseId,
            clientId,
            legalEntityId,
            priority,
            underControl,
            authorUserId,
            participantRole,
            approvalScope,
            metric,
            todayFrom,
            todayTo,
            billingStatus,
            calendarView,
            deadlineScope);

        if (ongoingFrom is DateTime start)
        {
            query = query.Where(task => task.DueAt >= start ||
                task.DueAt.AddMinutes(task.PlannedDurationMinutes < 15 ? 15 : task.PlannedDurationMinutes) > start);
        }

        query = ApplyTaskUntriagedFilter(query, untriaged);
        query = ApplyCalendarAssigneeFilter(query, assigneeUserIds);

        page = Math.Max(1, page);
        pageSize = Math.Clamp(pageSize, 1, 200);

        var total = await query.CountAsync(ct);
        var pageQuery = ApplyTaskJournalSort(query, sortBy, sortDir)
            .Skip((page - 1) * pageSize)
            .Take(pageSize);
        var items = await ProjectTaskReadItems(pageQuery)
            .ToListAsync(ct);
        var activeDeadlineChangeRequests = includeDeadlineChangeRequests
            ? await LoadActiveDeadlineChangeRequestsAsync(items.Select(item => item.Id).ToList(), ct)
            : new Dictionary<int, IReadOnlyList<TaskJournalDeadlineChangeRequest>>();

        if (activeDeadlineChangeRequests.Count > 0) deadlineScope ??= await ReadDeadlineScopeAsync(ct);
        var completionPolicy = items.Count == 0 ? null : await GetCompletionApprovalPolicyAsync(ct);
        var rows = items.Select(item => Map(
            item,
            activeDeadlineChangeRequests: activeDeadlineChangeRequests.GetValueOrDefault(item.Id),
            deadlinePolicy: deadlineScope?.Policy, reviewingAdminId: access.IsAdmin ? access.UserId : null,
            completionApprovalRequired: completionPolicy?.Requires(CompletionAssigneeIds(item)))).ToList();
        if (deadlineScope is not null && activeDeadlineChangeRequests.Count > 0)
            await ApplyCurrentDeadlineReviewersAsync(rows, deadlineScope, ct);
        return Ok(new PagedResponse<TaskJournalItemDto>
        {
            Items = rows,
            Total = total,
            Page = page,
            PageSize = pageSize,
        });
    }

    [HttpGet("notifications")]
    public async Task<ActionResult<IReadOnlyList<TaskJournalNotificationDto>>> GetNotifications(CancellationToken ct)
    {
        var access = await GetTaskAccessAsync(ct);
        if (access is null)
        {
            return Unauthorized();
        }

        if (!access.IsAdmin && access.Permission?.CanView != true)
        {
            return Forbid();
        }

        var now = DateTime.UtcNow;
        var soon = now.AddHours(1);
        var dueTasks = await BuildVisibleTaskBaseQuery(access)
            .AsNoTracking()
            .Where(task => task.Status != "done" && task.Status != "cancelled" && task.DueAt <= soon)
            .OrderBy(task => task.DueAt)
            .Take(20)
            .ToListAsync(ct);

        var completedSince = now.AddDays(-7);
        var completedTasks = await BuildVisibleTaskBaseQuery(access)
            .AsNoTracking()
            .Where(task =>
                task.Status == "done"
                && task.AuthorUserId == access.UserId
                && (task.UpdatedAt ?? task.CreatedAt) >= completedSince)
            .OrderByDescending(task => task.UpdatedAt ?? task.CreatedAt)
            .Take(20)
            .ToListAsync(ct);

        var dueNotifications = dueTasks.Select(task =>
        {
            var overdue = task.DueAt < now;
            return new TaskJournalNotificationDto
            {
                Id = $"{task.Id}-{(overdue ? "overdue" : "soon")}",
                TaskId = task.Id,
                Title = overdue ? "Просрочена задача" : "Скоро срок",
                Description = $"{task.ObjectName}: {task.Title}",
                Tone = overdue ? "rose" : "amber",
                DueAt = ToIso(task.DueAt),
            };
        });

        var completedNotifications = completedTasks.Select(task =>
        {
            var completedAt = task.UpdatedAt ?? task.CreatedAt;
            return new TaskJournalNotificationDto
            {
                Id = $"{task.Id}-completed-{completedAt:yyyyMMddHHmmss}",
                TaskId = task.Id,
                Title = "Задача выполнена",
                Description = string.IsNullOrWhiteSpace(task.AssigneeName)
                    ? task.Title
                    : $"{task.AssigneeName}: {task.Title}",
                Tone = "blue",
                DueAt = ToIso(completedAt),
            };
        });

        return Ok(dueNotifications.Concat(completedNotifications).Take(20).ToList());
    }

    [HttpGet("overdue-summary")]
    public async Task<ActionResult<TaskJournalOverdueSummaryDto>> GetOverdueSummary(CancellationToken ct)
    {
        var access = await GetTaskAccessAsync(ct);
        if (access is null)
        {
            return Unauthorized();
        }

        if (!access.IsAdmin && access.Permission?.CanView != true)
        {
            return Forbid();
        }

        var now = DateTime.UtcNow;
        var count = await BuildVisibleTasksQuery(access)
            .AsNoTracking()
            .CountAsync(task =>
                task.AssigneeUserId == access.UserId &&
                ActiveTaskStatuses.Contains(task.Status) &&
                task.DueAt < now,
                ct);

        return Ok(new TaskJournalOverdueSummaryDto { Count = count });
    }

    [HttpGet("assignees")]
    public async Task<ActionResult<IReadOnlyList<TaskJournalAssigneeDto>>> GetAssignees([FromQuery] bool calendarView = false, CancellationToken ct = default)
    {
        var access = await GetTaskAccessAsync(ct, calendarView ? RolePermissionCatalog.Calendar : RolePermissionCatalog.Tasks);
        if (access is null)
        {
            return Unauthorized();
        }

        if (!access.IsAdmin && access.Permission?.CanView != true)
        {
            return Forbid();
        }

        var canManageTaskAssignments = !calendarView
            && (access.IsAdmin
                || access.Permission?.CanCreate == true
                || access.Permission?.CanEdit == true);
        var visibleUserIds = access.Visibility.VisibleUserIds.ToArray();
        var users = await _db.Users
            .AsNoTracking()
            .Where(user => user.IsActive && user.IsApproved)
            .Where(user => canManageTaskAssignments || access.Visibility.SeesAll || visibleUserIds.Contains(user.Id))
            .OrderBy(user => user.FullName)
            .ThenBy(user => user.Email)
            .Select(user => new TaskJournalAssigneeDto
            {
                Id = user.Id,
                Name = user.FullName == "" ? user.Email : user.FullName,
                Email = user.Email,
                IsExternalContractor = user.IsExternalContractor,
                DepartmentId = user.DepartmentId,
                Department = user.Department,
                RoleId = user.RoleId,
                RoleName = user.Role == null ? null : user.Role.Name,
            })
            .ToListAsync(ct);

        var userIds = users.Select(user => user.Id).ToArray();
        var timeZones = await _db.UserSettings
            .AsNoTracking()
            .Where(setting => userIds.Contains(setting.UserId) && setting.Key == ProfileTimeZoneSettingKey)
            .ToDictionaryAsync(setting => setting.UserId, setting => setting.Value, ct);

        foreach (var user in users)
        {
            if (timeZones.TryGetValue(user.Id, out var timeZoneId) && !string.IsNullOrWhiteSpace(timeZoneId))
            {
                user.TimeZoneId = timeZoneId;
            }
        }

        return Ok(users);
    }

    [HttpGet("observer-manager-roles")]
    public async Task<IActionResult> GetObserverManagerRoles(CancellationToken ct)
    {
        var access = await GetTaskAccessAsync(ct);
        if (access is null) return Unauthorized();
        if (!access.IsAdmin) return Forbid();
        return Ok(await _db.Roles.AsNoTracking().OrderBy(role => role.Name)
            .Select(role => new { role.Id, role.Name }).ToArrayAsync(ct));
    }

    [HttpPost("observer-candidates")]
    public async Task<IActionResult> GetObserverCandidates(
        [FromBody] TaskObserverCandidatesRequest request, CancellationToken ct)
    {
        var access = await GetTaskAccessAsync(ct);
        if (access is null) return Unauthorized();
        TaskJournalItem? existing = null;
        var settings = await GetTaskJournalSettingsAsync(ct);
        if (request.TaskId is int taskId)
        {
            existing = await BuildVisibleTasksQuery(access).AsNoTracking().Include(task => task.Participants)
                .SingleOrDefaultAsync(task => task.Id == taskId, ct);
            if (existing is null) return NotFound();
            if (!CanFullyModifyTask(existing, access, access.Permission?.CanEdit == true,
                access.Permission?.CanEditOthers == true, settings)) return Forbid();
            if (request.Draft.AuthorUserId is int authorId && authorId != existing.AuthorUserId && !access.IsAdmin)
                return Forbid();
        }
        else if (!access.IsAdmin && access.Permission?.CanCreate != true) return Forbid();

        var binding = await ResolveClientBindingAsync(request.Draft, ct);
        const string unavailableBinding = "Связи задачи недоступны для подбора наблюдателей.";
        if (binding.Error is not null) return BadRequest(new { message = unavailableBinding });
        var contractId = existing?.BillingContractId ?? request.Draft.BillingContractId;
        var bindingScope = new TaskObserverScope(existing?.SalesRequestId, binding.ClientId, binding.LegalEntityId,
            binding.ClientCaseId, contractId, existing?.BillingInvoiceId, []);
        if (!await CanPickObserversForBindingAsync(bindingScope, existing, access.UserId, ct))
            return BadRequest(new { message = unavailableBinding });

        var author = existing is null ? access.UserId : request.Draft.AuthorUserId ?? existing.AuthorUserId;
        var participants = await ResolveParticipantsAsync(request.Draft, existing?.AssigneeUserId ?? access.UserId, ct, existing?.Participants);
        if (participants.Error is not null) return BadRequest(new { message = participants.Error });

        var departments = await _db.Departments.AsNoTracking().Where(item => item.IsActive)
            .OrderBy(item => item.Name).ThenBy(item => item.Id).Select(item => new { item.Id, item.Name }).ToArrayAsync(ct);
        var managerRoleIds = settings.ObserverManagerRoleIds?.ToArray() ?? [];
        var alreadySelected = participants.Items.Where(item => item.Role == "observer").Select(item => item.UserId).OfType<int>().ToArray();
        var users = _db.Users.AsNoTracking().Where(item => item.IsActive && item.IsApproved && !alreadySelected.Contains(item.Id));
        if (request.DepartmentId is int departmentId)
        {
            if (!departments.Any(item => item.Id == departmentId)) return NotFound();
            users = users.Where(item => item.DepartmentId == departmentId);
        }
        if (request.LeadersOnly)
            users = users.Where(item => managerRoleIds.Contains(item.RoleId));
        if (NormalizeOptional(request.Search)?.ToLowerInvariant() is { } search)
            users = users.Where(item => item.FullName.ToLower().Contains(search));
        var candidates = await users.OrderBy(item => item.FullName).ThenBy(item => item.Id)
            .Select(item => new { item.Id, item.FullName, item.DepartmentId, item.RoleId }).ToArrayAsync(ct);
        var scope = ObserverScope(participants, binding, author, contractId, existing);
        var eligible = await TaskObserverAccess.EligibleAsync(_db, scope, candidates.Select(item => item.Id), ct);
        if (existing is not null)
            eligible.IntersectWith(await TaskObserverAccess.EligibleAsync(_db, TaskObserverAccess.ScopeOf(existing), eligible, ct));
        return Ok(new
        {
            Departments = departments,
            Candidates = candidates.Where(item => eligible.Contains(item.Id)).Select(item => new
            {
                item.Id,
                Name = item.FullName,
                item.DepartmentId,
                IsLeader = managerRoleIds.Contains(item.RoleId)
            }),
            Skipped = request.DepartmentId.HasValue ? candidates.Length - eligible.Count : 0
        });
    }

    private static TaskObserverScope ObserverScope(TaskParticipantsResolution participants, TaskClientBinding binding,
        int? authorId, int? contractId, TaskJournalItem? existing)
        => new(existing?.SalesRequestId, binding.ClientId, binding.LegalEntityId, binding.ClientCaseId,
            contractId, existing?.BillingInvoiceId,
            participants.Items.Where(item => !item.IsObserverSubscription).Select(item => item.UserId)
                .Append(authorId).Append(participants.PrimaryAssigneeUserId).OfType<int>().Distinct().ToArray());

    private async Task<bool> CanPickObserversForBindingAsync(
        TaskObserverScope proposed, TaskJournalItem? existing, int editorId, CancellationToken ct)
    {
        int[] editorIds = [editorId];
        var proposedEditor = proposed with { AccessParticipantIds = editorIds };
        if (!(await TaskObserverAccess.EligibleAsync(_db, proposedEditor, editorIds, ct)).Contains(editorId))
            return false;
        if (existing is null) return true;
        var previousEditor = TaskObserverAccess.ScopeOf(existing) with { AccessParticipantIds = editorIds };
        return previousEditor == proposedEditor
            || (await TaskObserverAccess.EligibleAsync(_db, previousEditor, editorIds, ct)).Contains(editorId);
    }

    private async Task<TaskParticipantsResolution> AdmitNewObserversAsync(
        TaskParticipantsResolution participants, TaskClientBinding binding, int? authorId, int? contractId,
        TaskJournalItem? existing, int editorId, CancellationToken ct)
    {
        var previousIds = existing?.Participants.Where(item => item.Role == "observer")
            .Select(item => item.UserId).OfType<int>().ToHashSet() ?? [];
        var additions = participants.Items.Where(item => item.IsObserverSubscription && item.UserId.HasValue
            && !previousIds.Contains(item.UserId.Value)).ToArray();
        if (additions.Length == 0) return participants;
        var scope = ObserverScope(participants, binding, authorId, contractId, existing);
        if (!await CanPickObserversForBindingAsync(scope, existing, editorId, ct))
            return participants with { Items = participants.Items.Except(additions).ToArray() };

        var selectedIds = additions.Select(item => item.UserId!.Value).ToArray();
        var departments = additions.Select(item => item.ObserverDepartmentId).OfType<int>().Distinct().ToArray();
        var activeDepartments = departments.Length == 0 ? []
            : await _db.Departments.AsNoTracking().Where(item => item.IsActive && departments.Contains(item.Id))
                .Select(item => item.Id).ToArrayAsync(ct);
        var memberships = departments.Length == 0 ? new Dictionary<int, int?>()
            : await _db.Users.AsNoTracking().Where(item => selectedIds.Contains(item.Id))
                .ToDictionaryAsync(item => item.Id, item => item.DepartmentId, ct);
        var requestedIds = additions.Where(item => item.ObserverDepartmentId is not int department
                || (activeDepartments.Contains(department) && memberships.GetValueOrDefault(item.UserId!.Value) == department))
            .Select(item => item.UserId!.Value);
        var eligible = await TaskObserverAccess.EligibleAsync(_db, scope, requestedIds, ct);
        if (existing is not null)
            eligible.IntersectWith(await TaskObserverAccess.EligibleAsync(_db, TaskObserverAccess.ScopeOf(existing), eligible, ct));
        return participants with
        {
            Items = participants.Items.Where(item => !item.IsObserverSubscription
            || (item.UserId is int id && (previousIds.Contains(id) || eligible.Contains(id)))).ToArray()
        };
    }

    [HttpGet("settings")]
    public async Task<ActionResult<TaskJournalSettingsDto>> GetSettings(CancellationToken ct)
    {
        var access = await GetTaskAccessAsync(ct);
        if (access is null)
        {
            return Unauthorized();
        }

        if (!access.IsAdmin && access.Permission?.CanView != true)
        {
            return Forbid();
        }

        var settings = await GetTaskJournalSettingsAsync(ct);
        return Ok(await SettingsForViewerAsync(settings, access, ct));
    }

    public sealed record PlanningPrintSettingsDto(bool ShowGeneratedAt);
    public sealed record PlanningPrintSettingsRequest(bool? ShowGeneratedAt);

    private async Task<bool> CanManagePlanningPrintAsync(CancellationToken ct)
        => (await _db.ResolveSectionAccessAsync(User, RolePermissionCatalog.Tasks, ct, requireApprovedUser: true))
            ?.Visibility.IsAdmin == true;

    private async Task<bool> ShowPlanningGeneratedAtAsync(CancellationToken ct)
        => !await ReportDisplaySettings.Hidden(_db, ReportDisplaySettings.TaskPlanningGeneratedAt).AnyAsync(ct);

    [Authorize(Policy = "Admin")]
    [HttpGet("planning/print/settings")]
    public async Task<ActionResult<PlanningPrintSettingsDto>> GetPlanningPrintSettings(CancellationToken ct)
    {
        if (!await CanManagePlanningPrintAsync(ct)) return Forbid();
        Response.Headers.CacheControl = "no-store";
        return Ok(new PlanningPrintSettingsDto(await ShowPlanningGeneratedAtAsync(ct)));
    }

    [Authorize(Policy = "Admin")]
    [HttpPut("planning/print/settings")]
    public async Task<ActionResult<PlanningPrintSettingsDto>> UpdatePlanningPrintSettings(
        [FromBody] PlanningPrintSettingsRequest request, CancellationToken ct)
    {
        if (!await CanManagePlanningPrintAsync(ct)) return Forbid();
        if (request?.ShowGeneratedAt is not bool show)
            return BadRequest("Укажите, показывать ли дату формирования планинга.");
        await ReportDisplaySettings.SetAsync(_db, ReportDisplaySettings.TaskPlanningGeneratedAt, show, ct);
        return Ok(new PlanningPrintSettingsDto(show));
    }

    [HttpPut("settings")]
    public async Task<ActionResult<TaskJournalSettingsDto>> UpdateSettings(
        [FromBody] TaskJournalSettingsRequest request,
        CancellationToken ct)
    {
        var access = await GetTaskAccessAsync(ct);
        if (access is null)
        {
            return Unauthorized();
        }

        if (!access.IsAdmin)
        {
            return Forbid();
        }

        if (request.ContractTaskBillingMode is not null
            && request.ContractTaskBillingMode is not (RetainContractTasks or AllowFutureContractClassification))
        {
            return BadRequest(new { message = "Выберите допустимый режим учёта договорных задач." });
        }
        if (!TaskBillingDefaults.IsValidSetting(request.CourtHearingBillingClassification)
            || !TaskBillingDefaults.IsValidSetting(request.CourtAttendanceBillingClassification)
            || !TaskBillingDefaults.IsValidSetting(request.CaseFinalReportBillingClassification)
            || !TaskBillingDefaults.IsValidSetting(request.CancelledTaskBillingClassification))
        {
            return BadRequest(new { message = "Для заседаний, итоговых отчётов и отменённых задач укажите платный или внутренний учёт." });
        }
        var now = DateTime.UtcNow;
        var inactivityDays = Math.Clamp(request.CaseInactivityDays, 1, 365);
        var inactivityLimit = Math.Clamp(request.CaseInactivityLimit, 1, 100);
        var escalationDays = Math.Clamp(request.CaseInactivityEscalationDays, inactivityDays, 365);
        var runLocalTime = TimeOnly.TryParseExact(
            request.CaseInactivityRunLocalTime,
            "HH:mm",
            CultureInfo.InvariantCulture,
            DateTimeStyles.None,
            out var parsedRunLocalTime)
            ? parsedRunLocalTime.ToString("HH:mm", CultureInfo.InvariantCulture)
            : "09:00";
        var scheduleTimeZone = CalendarTimeZoneHelper.ResolveIanaTimeZoneId(
            CalendarTimeZoneHelper.ResolveTimeZone(request.CaseInactivityScheduleTimeZone));
        var requestedDefaultAssigneeUserId = request.CaseInactivityDefaultAssigneeUserId.GetValueOrDefault();
        var defaultAssigneeUserId = requestedDefaultAssigneeUserId > 0
            ? requestedDefaultAssigneeUserId.ToString()
            : "0";
        var requestedEscalationUserId = request.CaseInactivityEscalationUserId.GetValueOrDefault();
        var escalationUserId = requestedEscalationUserId > 0
            ? requestedEscalationUserId.ToString()
            : "0";
        var taskCardWindowMode = NormalizeTaskCardWindowMode(request.TaskCardWindowMode);
        var approvalQuickActionMode = NormalizeApprovalQuickActionMode(request.ApprovalQuickActionMode);
        var approvalDueDays = Math.Clamp(request.ApprovalDueDays, 1, 365);
        var financialDocumentsResponsibleUserId = request.FinancialDocumentsResponsibleUserId.GetValueOrDefault();
        var birthdayAssigneeUserId = request.BirthdayTaskAssigneeUserId.GetValueOrDefault();
        var caseFinalReportAssigneeUserId = request.CaseFinalReportAssigneeUserId.GetValueOrDefault();
        var courtEventLeaderUserId = request.CourtEventLeaderUserId.GetValueOrDefault();
        var birthdaySelectedAssigneeRequired = request.EmployeeBirthdayTaskAutomationEnabled ||
            (request.BirthdayTaskAutomationEnabled && request.BirthdayClientUseSelectedAssignee);
        if (birthdaySelectedAssigneeRequired && birthdayAssigneeUserId <= 0)
        {
            return BadRequest(new { message = "Выберите ответственного за поздравления." });
        }
        if (birthdaySelectedAssigneeRequired && !await _db.Users.AsNoTracking().AnyAsync(user =>
                user.Id == birthdayAssigneeUserId && user.IsActive && user.IsApproved, ct))
        {
            return BadRequest(new { message = "Ответственный за поздравления недоступен." });
        }
        if (financialDocumentsResponsibleUserId > 0)
        {
            var responsibleUserExists = await _db.Users.AsNoTracking().AnyAsync(user =>
                user.Id == financialDocumentsResponsibleUserId && user.IsActive && user.IsApproved, ct);
            if (!responsibleUserExists)
            {
                return BadRequest(new { message = "Ответственный за финансовые документы недоступен." });
            }
        }
        if (caseFinalReportAssigneeUserId > 0)
        {
            var assignee = await _db.Users.AsNoTracking()
                .Where(user => user.Id == caseFinalReportAssigneeUserId && user.IsActive && user.IsApproved)
                .Select(user => new { RoleName = user.Role != null ? user.Role.Name : string.Empty })
                .FirstOrDefaultAsync(ct);
            var casesPermission = await _db.GetUserSectionPermissionAsync(
                caseFinalReportAssigneeUserId, RolePermissionCatalog.Cases, ct);
            if (assignee is null ||
                (!string.Equals(assignee.RoleName, "admin", StringComparison.OrdinalIgnoreCase) &&
                    (casesPermission is not { CanView: true } ||
                     DataVisibilityScope.Normalize(casesPermission.ViewScope, DataVisibilityScope.Own) != DataVisibilityScope.All)))
            {
                return BadRequest(new { message = "Ответственному за итоговые отчёты нужен доступ ко всем делам." });
            }
        }
        if (courtEventLeaderUserId > 0)
        {
            var leader = await _db.Users.AsNoTracking()
                .Where(user => user.Id == courtEventLeaderUserId && user.IsActive && user.IsApproved)
                .Select(user => new { RoleName = user.Role != null ? user.Role.Name : string.Empty })
                .FirstOrDefaultAsync(ct);
            var casesPermission = await _db.GetUserSectionPermissionAsync(
                courtEventLeaderUserId, RolePermissionCatalog.Cases, ct);
            if (leader is null ||
                (!string.Equals(leader.RoleName, "admin", StringComparison.OrdinalIgnoreCase) &&
                    (casesPermission is not { CanView: true } ||
                     DataVisibilityScope.Normalize(casesPermission.ViewScope, DataVisibilityScope.Own) != DataVisibilityScope.All)))
            {
                return BadRequest(new { message = "Руководителю для судебных уведомлений нужен доступ ко всем делам." });
            }
        }
        var executorCompletionAllowedUserIds = request.ExecutorCompletionAllowedUserIds
            .Where(id => id > 0)
            .Distinct()
            .OrderBy(id => id)
            .ToArray();
        var completionApprovalRequiredUserIds = request.CompletionApprovalRequiredUserIds?
            .Where(id => id > 0).Distinct().OrderBy(id => id).ToArray();
        var currentCompletionPolicy = await GetCompletionApprovalPolicyAsync(ct);
        var newlySelectedUserIds = (completionApprovalRequiredUserIds ?? [])
            .Except(currentCompletionPolicy.SelectedUserIds).ToArray();
        var completionSettingUserIds = executorCompletionAllowedUserIds.Union(newlySelectedUserIds).ToArray();
        if (completionSettingUserIds.Length > 0)
        {
            var activeUserIds = await _db.Users.AsNoTracking()
                .Where(user => completionSettingUserIds.Contains(user.Id) && user.IsActive && user.IsApproved)
                .Select(user => user.Id).ToHashSetAsync(ct);
            if (!executorCompletionAllowedUserIds.All(activeUserIds.Contains))
                return BadRequest(new { message = "Список сотрудников с правом завершения содержит недоступного пользователя." });
            if (!newlySelectedUserIds.All(activeUserIds.Contains))
                return BadRequest(new { message = "Список сотрудников с обязательным согласованием содержит недоступного пользователя." });
        }

        if (request.CompletionApprovalMode is not null and not ("all" or "selected" or "off"))
            return BadRequest(new { message = "Укажите действующий режим согласования задач." });
        var requestedCompletionMode = request.CompletionApprovalMode
            ?? (request.RequireCompletionApproval == true ? "all"
                : request.RequireCompletionApproval == false && currentCompletionPolicy.Mode != "selected" ? "off" : null);
        var completionReviewerId = request.CompletionApprovalReviewerUserId ?? currentCompletionPolicy.ReviewerUserId;
        var enablingApproval = requestedCompletionMode is "all" or "selected";
        if (enablingApproval || (request.CompletionApprovalReviewerUserId.HasValue && completionReviewerId != currentCompletionPolicy.ReviewerUserId))
        {
            if (completionReviewerId is not > 0)
                return BadRequest(new { message = "Выберите руководителя для задач, поставленных себе." });

            if (await FindCompletionReviewerAsync(completionReviewerId.Value, ct) is null)
                return BadRequest(new { message = "Выбранному руководителю нужен доступ к журналу задач." });
        }

        if (request.CompletionApprovalOrder is not null && !TaskCompletionApprovalPolicy.IsKnownOrder(request.CompletionApprovalOrder))
            return BadRequest(new { message = "Выберите действующий порядок согласования результата." });
        if (request.CompletionApprovalOnRevision is not null && !TaskCompletionApprovalPolicy.IsKnownOnRevision(request.CompletionApprovalOnRevision))
            return BadRequest(new { message = "Выберите порядок согласования после доработки." });
        if (request.CompletionApprovalStageOrder is not null && !TaskCompletionApprovalPolicy.IsKnownStageOrder(request.CompletionApprovalStageOrder))
            return BadRequest(new { message = "Выберите порядок этапов согласования." });
        // Older clients omit the backup. Only an explicit zero clears it.
        var backupId = request.CompletionApprovalBackupUserId ?? currentCompletionPolicy.BackupUserId;
        if (backupId is < 0 || (backupId is > 0 && backupId == completionReviewerId))
            return BadRequest(new { message = "Резервный согласующий должен отличаться от руководителя." });
        if (backupId is > 0 && (enablingApproval || backupId != currentCompletionPolicy.BackupUserId)
            && await FindCompletionReviewerAsync(backupId.Value, ct) is null)
            return BadRequest(new { message = "Резервному согласующему нужен доступ к журналу задач." });

        Dictionary<string, TaskStickerStyle>? normalizedStickerStyles = null;
        if (request.StickerStyles is not null)
        {
            if (!TryNormalizeTaskStickerStyles(request.StickerStyles, rejectUnknownKeys: true, out normalizedStickerStyles, out var stickerStylesError))
            {
                return BadRequest(new { message = stickerStylesError });
            }
        }

        await using var settingsTransaction = await _db.Database.BeginTransactionAsync(ct);
        await LockTaskContractBillingPolicyAsync(ct);
        var freshAccess = await GetTaskAccessAsync(ct);
        if (freshAccess is null) return Unauthorized();
        if (!freshAccess.IsAdmin) return Forbid();
        var deadlineSelectionProvided = request.DeadlineChangeRestrictionMode is not null
            || request.DeadlineChangeRestrictedUserIds is not null;
        var deadlineRolesProvided = request.DeadlineChangeAdminExceptionRoleIds is not null
            || request.DeadlineChangeAdminOtherAuthorRoleIds is not null;
        if ((deadlineSelectionProvided || deadlineRolesProvided || request.RestrictExecutorDeadlineChanges.HasValue)
            && !await IsApprovedDeadlineAdminAsync(freshAccess, ct))
            return Forbid();
        if (deadlineSelectionProvided || request.RestrictExecutorDeadlineChanges == true)
        {
            var saved = await TaskDeadlinePolicy.ReadAsync(_db, ct);
            var mode = request.DeadlineChangeRestrictionMode ?? saved.RestrictionMode;
            if (mode is not ("all" or "selected"))
                return BadRequest(new { message = "Выберите режим запрета переноса срока." });

            // Keep disabled employees already on file, but never add an unavailable employee.
            var selected = request.DeadlineChangeRestrictedUserIds?.Distinct().Order().ToArray()
                ?? saved.RestrictedUserIds?.Order().ToArray() ?? [];
            var active = await _db.Users.AsNoTracking()
                .Where(user => selected.Contains(user.Id) && user.IsActive && user.IsApproved)
                .Select(user => user.Id).ToHashSetAsync(ct);
            if (selected.Any(id => id <= 0 || (!active.Contains(id) && saved.RestrictedUserIds?.Contains(id) != true)))
                return BadRequest(new { message = "В списке запрета переноса срока есть недоступный сотрудник." });
            if (mode == "selected" && (request.RestrictExecutorDeadlineChanges ?? saved.Restrict) && active.Count == 0)
                return BadRequest(new { message = "Выберите хотя бы одного действующего сотрудника, которому запрещено переносить срок напрямую." });

            if (request.DeadlineChangeRestrictionMode is not null)
                await UpsertSystemSettingAsync(TaskDeadlinePolicy.ModeKey, mode, now, ct);
            if (request.DeadlineChangeRestrictedUserIds is not null)
                await UpsertSystemSettingAsync(TaskDeadlinePolicy.RestrictedUsersKey, JsonSerializer.Serialize(selected, JsonOptions), now, ct);
        }
        if (deadlineRolesProvided)
        {
            var selfRoles = request.DeadlineChangeAdminExceptionRoleIds?.Distinct().Order().ToArray();
            var otherRoles = request.DeadlineChangeAdminOtherAuthorRoleIds?.Distinct().Order().ToArray();
            var roleIds = (selfRoles ?? []).Union(otherRoles ?? []).ToArray();
            if (roleIds.Any(id => id <= 0) || await TaskDeadlinePolicy.AdministratorRoles(_db)
                    .CountAsync(role => roleIds.Contains(role.Id), ct) != roleIds.Length)
                return BadRequest(new { message = "Для исключения переноса срока выберите действующие роли администратора." });
            if (selfRoles is not null)
                await UpsertSystemSettingAsync(TaskDeadlinePolicy.AdminExceptionRolesKey, JsonSerializer.Serialize(selfRoles, JsonOptions), now, ct);
            if (otherRoles is not null)
                await UpsertSystemSettingAsync(TaskDeadlinePolicy.AdminOtherAuthorRolesKey, JsonSerializer.Serialize(otherRoles, JsonOptions), now, ct);
        }
        if (request.OverdueEscalation is { } requestedEscalation)
        {
            if (requestedEscalation.RecipientMode is not ("employee" or "department"))
                return BadRequest(new { message = "Выберите сотрудника или ответственного отдела для эскалации." });
            var normalizedEscalation = requestedEscalation with
            {
                DepartmentId = requestedEscalation.RecipientMode == "department" && requestedEscalation.DepartmentId is > 0
                    ? requestedEscalation.DepartmentId : null,
                RecipientUserId = requestedEscalation.RecipientUserId is > 0 ? requestedEscalation.RecipientUserId : null
            };
            var currentEscalation = TaskOverdueEscalation.ReadRoute(await _db.SystemSettings.AsNoTracking()
                .Where(setting => setting.Key == TaskOverdueEscalation.SettingKey).Select(setting => setting.Value)
                .SingleOrDefaultAsync(ct))?.Settings ?? new TaskOverdueEscalationSettingsDto();
            if (normalizedEscalation != currentEscalation)
            {
                if (normalizedEscalation.Enabled && await TaskOverdueEscalation.ResolveRecipientAsync(_db, normalizedEscalation, ct) is null)
                    return BadRequest(new { message = "Выберите активного сотрудника с правом просмотра задач. Для отдела выберите сотрудника именно этого отдела." });
                await UpsertSystemSettingAsync(TaskOverdueEscalation.SettingKey, TaskOverdueEscalation.WriteRoute(normalizedEscalation), now, ct);
            }
        }
        if (request.ContractTaskBillingMode is not null)
            await UpsertSystemSettingAsync(ContractTaskBillingModeSettingKey, request.ContractTaskBillingMode, now, ct);
        if (request.AllowActualInvoicesWithoutCase is bool allowWithoutCase)
            await UpsertSystemSettingAsync(TaskInvoiceScope.Setting, allowWithoutCase ? "true" : "false", now, ct);
        if (request.RequireContractOnTaskCreation is bool requireContract)
            await UpsertSystemSettingAsync(RequireContractOnCreationKey, requireContract ? "true" : "false", now, ct);
        if (request.CourtHearingBillingClassification is not null)
            await UpsertSystemSettingAsync(TaskBillingDefaults.CourtHearingKey, request.CourtHearingBillingClassification, now, ct);
        if (request.CourtAttendanceBillingClassification is not null)
            await UpsertSystemSettingAsync(TaskBillingDefaults.CourtAttendanceKey, request.CourtAttendanceBillingClassification, now, ct);
        if (request.CaseFinalReportBillingClassification is not null)
            await UpsertSystemSettingAsync(TaskBillingDefaults.CaseFinalReportKey, request.CaseFinalReportBillingClassification, now, ct);
        if (request.CancelledTaskBillingClassification is not null)
            await UpsertSystemSettingAsync(TaskBillingDefaults.CancelledKey, request.CancelledTaskBillingClassification, now, ct);
        await UpsertSystemSettingAsync(RestrictExecutorEditingSettingKey, request.RestrictExecutorEditing ? "true" : "false", now, ct);
        if (request.DeadlineChangeReviewerUserId is > 0
            && await TaskDeadlinePolicy.ResolveTaskAccessAsync(_db, request.DeadlineChangeReviewerUserId.Value, ct) is null)
            return BadRequest(new { message = "Выберите действующего руководителя с правом просмотра задач." });
        await UpsertSystemSettingAsync(AllowExecutorDeadlineChangeRequestsSettingKey, request.AllowExecutorDeadlineChangeRequests ? "true" : "false", now, ct);
        if (request.RestrictExecutorDeadlineChanges.HasValue)
            await UpsertSystemSettingAsync(TaskDeadlinePolicy.RestrictKey, request.RestrictExecutorDeadlineChanges.Value ? "true" : "false", now, ct);
        if (request.DeadlineChangeReviewerUserId.HasValue)
            await UpsertSystemSettingAsync(TaskDeadlinePolicy.ReviewerKey, Math.Max(0, request.DeadlineChangeReviewerUserId.Value).ToString(), now, ct);
        await UpsertSystemSettingAsync(ExecutorCompletionAllowedUserIdsSettingKey, JsonSerializer.Serialize(executorCompletionAllowedUserIds, JsonOptions), now, ct);
        if (completionApprovalRequiredUserIds is not null)
            await UpsertSystemSettingAsync(CompletionApprovalRequiredUserIdsSettingKey,
                JsonSerializer.Serialize(completionApprovalRequiredUserIds, JsonOptions), now, ct);
        if (requestedCompletionMode is not null)
        {
            await UpsertSystemSettingAsync(CompletionApprovalModeSettingKey, requestedCompletionMode, now, ct);
            await UpsertSystemSettingAsync(RequireCompletionApprovalSettingKey, requestedCompletionMode == "all" ? "true" : "false", now, ct);
        }
        if (request.CompletionApprovalReviewerUserId is > 0)
            await UpsertSystemSettingAsync(CompletionApprovalReviewerSettingKey, request.CompletionApprovalReviewerUserId.Value.ToString(), now, ct);
        if (request.CompletionApprovalOrder is not null)
            await UpsertSystemSettingAsync(TaskCompletionApprovalPolicy.OrderKey, request.CompletionApprovalOrder, now, ct);
        if (request.CompletionApprovalOnRevision is not null)
            await UpsertSystemSettingAsync(TaskCompletionApprovalPolicy.OnRevisionKey, request.CompletionApprovalOnRevision, now, ct);
        if (request.CompletionApprovalStageOrder is not null)
            await UpsertSystemSettingAsync(TaskCompletionApprovalPolicy.StageOrderKey, request.CompletionApprovalStageOrder, now, ct);
        if (request.CompletionApprovalBackupUserId.HasValue)
            await UpsertSystemSettingAsync(TaskCompletionApprovalPolicy.BackupKey, request.CompletionApprovalBackupUserId.Value.ToString(), now, ct);
        await UpsertSystemSettingAsync(RequireCompletionResultSettingKey, request.RequireCompletionResult ? "true" : "false", now, ct);
        if (request.ObserverManagerRoleIds is not null)
        {
            var roleIds = request.ObserverManagerRoleIds.Distinct().Order().ToArray();
            if (roleIds.Any(id => id <= 0) || await _db.Roles.CountAsync(role => roleIds.Contains(role.Id), ct) != roleIds.Length)
                return BadRequest(new { message = "Одна или несколько руководящих ролей недоступны." });
            await UpsertSystemSettingAsync(ObserverManagerRolesSettingKey, JsonSerializer.Serialize(roleIds, JsonOptions), now, ct);
        }
        await UpsertSystemSettingAsync(DailyOverdueReminderEnabledSettingKey, request.DailyOverdueReminderEnabled ? "true" : "false", now, ct);
        await UpsertSystemSettingAsync(BirthdayTaskAutomationEnabledSettingKey, request.BirthdayTaskAutomationEnabled ? "true" : "false", now, ct);
        await UpsertSystemSettingAsync(EmployeeBirthdayTaskAutomationEnabledSettingKey, request.EmployeeBirthdayTaskAutomationEnabled ? "true" : "false", now, ct);
        await UpsertSystemSettingAsync(BirthdayTaskLeadDaysSettingKey, Math.Clamp(request.BirthdayTaskLeadDays, 0, 60).ToString(), now, ct);
        await UpsertSystemSettingAsync(BirthdayClientUseSelectedAssigneeSettingKey, request.BirthdayClientUseSelectedAssignee ? "true" : "false", now, ct);
        await UpsertSystemSettingAsync(BirthdayTaskAssigneeUserIdSettingKey, birthdayAssigneeUserId.ToString(), now, ct);
        await UpsertSystemSettingAsync(CaseFinalReportAssigneeUserIdSettingKey, caseFinalReportAssigneeUserId.ToString(), now, ct);
        await UpsertSystemSettingAsync(CourtEventLeaderUserIdSettingKey, courtEventLeaderUserId.ToString(), now, ct);
        if (request.AllowAdminCompleteAnyTask.HasValue)
            await UpsertSystemSettingAsync(AllowAdminCompleteAnyTaskSettingKey, request.AllowAdminCompleteAnyTask.Value ? "true" : "false", now, ct);
        await UpsertSystemSettingAsync(FinancialDocumentsResponsibleUserSettingKey, financialDocumentsResponsibleUserId.ToString(), now, ct);
        await UpsertSystemSettingAsync(ApprovalDueDaysSettingKey, approvalDueDays.ToString(), now, ct);
        await UpsertSystemSettingAsync(TaskCardWindowModeSettingKey, taskCardWindowMode, now, ct);
        await UpsertSystemSettingAsync(ApprovalQuickActionModeSettingKey, approvalQuickActionMode, now, ct);
        await UpsertSystemSettingAsync(CaseInactivityAutomationEnabledSettingKey, request.CaseInactivityAutomationEnabled ? "true" : "false", now, ct);
        await UpsertSystemSettingAsync(CaseInactivityAutomationDaysSettingKey, inactivityDays.ToString(), now, ct);
        await UpsertSystemSettingAsync(CaseInactivityAutomationLimitSettingKey, inactivityLimit.ToString(), now, ct);
        await UpsertSystemSettingAsync(CaseInactivityAutomationDefaultAssigneeSettingKey, defaultAssigneeUserId, now, ct);
        await UpsertSystemSettingAsync(CaseInactivityAutomationEscalationDaysSettingKey, escalationDays.ToString(), now, ct);
        await UpsertSystemSettingAsync(CaseInactivityAutomationEscalationUserSettingKey, escalationUserId, now, ct);
        await UpsertSystemSettingAsync(CaseInactivityAutomationRunLocalTimeSettingKey, runLocalTime, now, ct);
        await UpsertSystemSettingAsync(CaseInactivityAutomationScheduleTimeZoneSettingKey, scheduleTimeZone, now, ct);
        if (normalizedStickerStyles is not null)
        {
            await UpsertSystemSettingAsync(TaskStickerStylesSettingKey, JsonSerializer.Serialize(normalizedStickerStyles, JsonOptions), now, ct);
        }
        await _db.SaveChangesAsync(ct);
        await settingsTransaction.CommitAsync(ct);
        await _realtimePublisher.PublishTaskJournalChangedAsync(ct);
        await _realtimePublisher.PublishTaskJournalSettingsChangedAsync(ct);

        return Ok(await SettingsForViewerAsync(await GetTaskJournalSettingsAsync(ct), freshAccess, ct));
    }

    [HttpGet("automation/case-control/diagnostics")]
    public async Task<ActionResult<TaskJournalAutomationDiagnosticsDto>> GetCaseControlAutomationDiagnostics(CancellationToken ct)
    {
        var access = await GetTaskAccessAsync(ct);
        if (access is null)
        {
            return Unauthorized();
        }

        if (!access.IsAdmin && access.Permission?.CanView != true)
        {
            return Forbid();
        }

        var settings = await GetTaskJournalSettingsAsync(ct);
        var defaultAssignee = await ResolveConfiguredAutomationUserAsync(settings.CaseInactivityDefaultAssigneeUserId, ct);
        var escalationUser = await ResolveConfiguredAutomationUserAsync(settings.CaseInactivityEscalationUserId, ct);
        var now = DateTime.UtcNow;
        var scheduleTimeZone = CalendarTimeZoneHelper.ResolveTimeZone(settings.CaseInactivityScheduleTimeZone);
        var runLocalTime = TimeOnly.TryParseExact(
            settings.CaseInactivityRunLocalTime,
            "HH:mm",
            CultureInfo.InvariantCulture,
            DateTimeStyles.None,
            out var parsedRunLocalTime)
            ? parsedRunLocalTime
            : CaseInactivityAutomationSchedulePolicy.DefaultRunLocalTime;
        DateOnly? lastRunLocalDate = null;
        if (_systemJobRunState is not null)
        {
            var runStates = await _systemJobRunState.GetLastRunsAsync(
                [SystemJobKeys.CaseInactivityControl],
                ct);
            if (runStates.TryGetValue(SystemJobKeys.CaseInactivityControl, out var runState))
            {
                lastRunLocalDate = CaseInactivityAutomationSchedulePolicy.ResolveLastRunLocalDate(
                    runState.LastSuccessAt,
                    scheduleTimeZone);
            }
        }
        var schedule = CaseInactivityAutomationSchedulePolicy.Evaluate(
            now,
            runLocalTime,
            scheduleTimeZone,
            lastRunLocalDate);
        var inactivityCutoff = now.AddDays(-settings.CaseInactivityDays);
        var escalationCutoff = now.AddDays(-Math.Clamp(
            settings.CaseInactivityEscalationDays,
            settings.CaseInactivityDays,
            365));
        var vacationUserIds = await CaseInactivityResponsibleAvailabilityService
            .GetUsersOnVacationAsync(_db, now, ct);
        var defaultAssigneeAvailable = defaultAssignee is not null &&
            !vacationUserIds.Contains(defaultAssignee.Id);

        var visibleCases = CaseInactivityAutomationQuery.Build(
            _db,
            vacationUserIds,
            defaultAssigneeAvailable,
            inactivityCutoff,
            escalationCutoff,
            _db.ClientCases.ApplyClientCaseVisibility(access.Visibility));

        var candidateStatistics = settings.CaseInactivityAutomationEnabled
            ? await visibleCases
                .GroupBy(_ => 1)
                .Select(group => new
                {
                    CandidateCount = group.Count(item => item.IsCandidate),
                    UnassignedCount = group.Count(item => item.IsDueWithoutAssignee),
                    EscalationCount = group.Count(item => item.IsCriticalCandidate),
                })
                .SingleOrDefaultAsync(ct)
            : null;

        var auditQuery = _db.ObjectAuditEvents
            .AsNoTracking()
            .Where(item =>
                item.ObjectType == "client-case" &&
                item.Action == "Automation" &&
                item.MetadataJson != null &&
                item.MetadataJson.Contains("caseInactivityControlTaskCreated"));

        var createdSince = now.AddDays(-7);
        var auditStatistics = await auditQuery
            .GroupBy(_ => 1)
            .Select(group => new
            {
                CreatedCountLast7Days = group.Count(item => item.CreatedAt >= createdSince),
                LastCreatedAt = group.Max(item => (DateTime?)item.CreatedAt),
                LastCreatedDescription = group
                    .OrderByDescending(item => item.CreatedAt)
                    .Select(item => item.Description)
                    .FirstOrDefault(),
            })
            .SingleOrDefaultAsync(ct);

        var visibleCandidateCount = candidateStatistics?.CandidateCount ?? 0;
        var nextRunCandidateCount = Math.Min(visibleCandidateCount, settings.CaseInactivityLimit);

        return Ok(new TaskJournalAutomationDiagnosticsDto
        {
            Enabled = settings.CaseInactivityAutomationEnabled,
            InactivityDays = settings.CaseInactivityDays,
            EscalationDays = settings.CaseInactivityEscalationDays,
            Limit = settings.CaseInactivityLimit,
            DefaultAssigneeUserId = settings.CaseInactivityDefaultAssigneeUserId,
            DefaultAssigneeName = defaultAssignee is null ? string.Empty : BuildUserDisplayName(defaultAssignee.FullName, defaultAssignee.Email),
            DefaultAssigneeAvailable = defaultAssigneeAvailable,
            EscalationUserId = settings.CaseInactivityEscalationUserId,
            EscalationUserName = escalationUser is null ? string.Empty : BuildUserDisplayName(escalationUser.FullName, escalationUser.Email),
            VisibleCandidateCount = visibleCandidateCount,
            NextRunCandidateCount = nextRunCandidateCount,
            DeferredByLimitCount = visibleCandidateCount - nextRunCandidateCount,
            VisibleUnassignedCount = candidateStatistics?.UnassignedCount ?? 0,
            VisibleEscalationCandidateCount = candidateStatistics?.EscalationCount ?? 0,
            CreatedTaskCountLast7Days = auditStatistics?.CreatedCountLast7Days ?? 0,
            ScheduleDueNow = settings.CaseInactivityAutomationEnabled && schedule.ShouldRun,
            NextScheduledRunAt = settings.CaseInactivityAutomationEnabled
                ? ToIso(schedule.NextRunAtUtc)
                : null,
            LastCreatedAt = auditStatistics?.LastCreatedAt is { } lastCreatedAt ? ToIso(lastCreatedAt) : null,
            LastCreatedDescription = auditStatistics?.LastCreatedDescription,
        });
    }

    /// <summary>
    /// Возвращает счётчики журнала без загрузки полных карточек задач.
    /// Фильтры совпадают со списком, поэтому переключение метрики не требует
    /// последовательного чтения всех страниц и повторной фильтрации в браузере.
    /// </summary>
    [HttpGet("summary")]
    public async Task<ActionResult<TaskJournalListSummaryDto>> GetTaskListSummary(
        [FromQuery] string? search,
        [FromQuery] string? status,
        [FromQuery] string? type,
        [FromQuery] int? assigneeUserId,
        [FromQuery] DateTime? from,
        [FromQuery] DateTime? to,
        [FromQuery] int? clientCaseId = null,
        [FromQuery] int? clientId = null,
        [FromQuery] int? legalEntityId = null,
        [FromQuery] string? priority = null,
        [FromQuery] bool? underControl = null,
        [FromQuery] int? authorUserId = null,
        [FromQuery] string? participantRole = null,
        [FromQuery] bool approvalScope = false,
        [FromQuery] DateTime? todayFrom = null,
        [FromQuery] DateTime? todayTo = null,
        CancellationToken ct = default)
    {
        var access = await GetTaskAccessAsync(ct);
        if (access is null)
        {
            return Unauthorized();
        }

        if (!access.IsAdmin && access.Permission?.CanView != true)
        {
            return Forbid();
        }

        var now = DateTime.UtcNow;
        var normalizedTodayFrom = todayFrom ?? now.Date;
        var normalizedTodayTo = todayTo is { } requestedTodayTo && requestedTodayTo > normalizedTodayFrom
            ? requestedTodayTo
            : normalizedTodayFrom.AddDays(1);
        var deadlineScope = approvalScope && !access.IsAdmin ? await ReadDeadlineScopeAsync(ct) : null;
        var query = BuildTaskJournalListQuery(
            access,
            search,
            status,
            type,
            assigneeUserId,
            from,
            to,
            clientCaseId,
            clientId,
            legalEntityId,
            priority,
            underControl,
            authorUserId,
            participantRole,
            approvalScope,
            metric: null,
            todayFrom: normalizedTodayFrom,
            todayTo: normalizedTodayTo,
            deadlineScope: deadlineScope);
        var unbilledQuery = BuildTaskJournalListQuery(
            access,
            search,
            status: null,
            type,
            assigneeUserId,
            from,
            to,
            clientCaseId,
            clientId,
            legalEntityId,
            priority,
            underControl,
            authorUserId,
            participantRole,
            approvalScope,
            metric: null,
            todayFrom: normalizedTodayFrom,
            todayTo: normalizedTodayTo,
            billingStatus: "unbilled",
            deadlineScope: deadlineScope);

        var aggregate = await query
            .GroupBy(_ => 1)
            .Select(group => new
            {
                Total = group.Count(),
                Completed = group.Count(task =>
                    task.Status != null &&
                    (task.Status.ToLower() == "done" || task.Status.ToLower() == "cancelled")),
                Cancelled = group.Count(task => task.Status != null && task.Status.ToLower() == "cancelled"),
                Active = group.Count(task =>
                    (task.Status == null || task.Status.ToLower() != "done") &&
                    (task.Status == null || task.Status.ToLower() != "cancelled")),
                Overdue = group.Count(task =>
                    (task.Status == null || task.Status.ToLower() != "done") &&
                    (task.Status == null || task.Status.ToLower() != "cancelled") &&
                    task.DueAt < now),
                Today = group.Count(task =>
                    (task.Status == null || task.Status.ToLower() != "done") &&
                    (task.Status == null || task.Status.ToLower() != "cancelled") &&
                    task.DueAt >= normalizedTodayFrom &&
                    task.DueAt < normalizedTodayTo),
                HighPriority = group.Count(task =>
                    (task.Status == null || task.Status.ToLower() != "done") &&
                    (task.Status == null || task.Status.ToLower() != "cancelled") &&
                    (task.Priority == "high" || task.Priority == "urgent")),
                Fixed = group.Count(task =>
                    task.ClientBillingClassification == TaskClientBillingClassification.Billable &&
                    !task.BillingInvoiceId.HasValue &&
                    task.BillingModeSnapshot != null &&
                    task.BillingModeSnapshot.ToLower() == ContractBillingMode.Fixed.ToLower() &&
                    (task.Status == null || task.Status.ToLower() != "done") &&
                    (task.Status == null || task.Status.ToLower() != "cancelled")),
                Invoiced = group.Count(task =>
                    task.ClientBillingClassification == TaskClientBillingClassification.Billable &&
                    task.BillingInvoiceId.HasValue &&
                    (task.Status == null || task.Status.ToLower() != "done") &&
                    (task.Status == null || task.Status.ToLower() != "cancelled")),
                NonBillable = group.Count(task =>
                    task.ClientBillingClassification == TaskClientBillingClassification.Internal &&
                    (task.Status == null || task.Status.ToLower() != "done") &&
                    (task.Status == null || task.Status.ToLower() != "cancelled")),
                Unclassified = group.Count(task =>
                    task.ClientBillingClassification == TaskClientBillingClassification.Legacy &&
                    (task.Status == null || task.Status.ToLower() != "done") &&
                    (task.Status == null || task.Status.ToLower() != "cancelled")),
            })
            .SingleOrDefaultAsync(ct);

        var unbilledOwnerCounts = await unbilledQuery
            .GroupBy(task => new { task.ClientId, task.LegalEntityId })
            .Select(group => group.Count())
            .ToListAsync(ct);
        var unbilledCount = unbilledOwnerCounts.Sum();
        var invoicesToPrepare = unbilledOwnerCounts.Count;

        return Ok(new TaskJournalListSummaryDto
        {
            Total = aggregate?.Total ?? 0,
            Completed = aggregate?.Completed ?? 0,
            Cancelled = aggregate?.Cancelled ?? 0,
            Active = aggregate?.Active ?? 0,
            Overdue = aggregate?.Overdue ?? 0,
            Today = aggregate?.Today ?? 0,
            HighPriority = aggregate?.HighPriority ?? 0,
            Unbilled = unbilledCount,
            InvoicesToPrepare = invoicesToPrepare,
            Fixed = aggregate?.Fixed ?? 0,
            Invoiced = aggregate?.Invoiced ?? 0,
            NonBillable = aggregate?.NonBillable ?? 0,
            Unclassified = aggregate?.Unclassified ?? 0,
        });
    }

    [HttpGet("automation/case-control/preview")]
    public async Task<ActionResult<TaskJournalAutomationPreviewDto>> PreviewCaseControlAutomation(
        [FromQuery] int inactivityDays,
        [FromQuery] int escalationDays,
        CancellationToken ct,
        [FromQuery] int defaultAssigneeUserId = 0,
        [FromQuery] int dailyLimit = 25)
    {
        var access = await GetTaskAccessAsync(ct);
        if (access is null)
        {
            return Unauthorized();
        }

        if (!access.IsAdmin)
        {
            return Forbid();
        }

        var normalizedInactivityDays = Math.Clamp(inactivityDays, 1, 365);
        var normalizedEscalationDays = Math.Clamp(escalationDays, normalizedInactivityDays, 365);
        var normalizedDailyLimit = Math.Clamp(dailyLimit, 1, 100);
        var now = DateTime.UtcNow;
        var inactivityCutoff = now.AddDays(-normalizedInactivityDays);
        var escalationCutoff = now.AddDays(-normalizedEscalationDays);
        var vacationUserIds = await CaseInactivityResponsibleAvailabilityService
            .GetUsersOnVacationAsync(_db, now, ct);
        var hasAvailableDefaultAssignee = await HasAvailableAutomationUserAsync(
            defaultAssigneeUserId,
            vacationUserIds,
            ct);

        var statistics = await CaseInactivityAutomationQuery.Build(
                _db,
                vacationUserIds,
                hasAvailableDefaultAssignee,
                inactivityCutoff,
                escalationCutoff)
            .GroupBy(_ => 1)
            .Select(group => new
            {
                TrackedCaseCount = group.Count(),
                ExcludedByStatusCount = group.Count(item => item.IsExcludedStatus),
                PausedByVacationCount = group.Count(item => item.IsPausedByVacation),
                DisabledCount = group.Count(item => item.IsDisabled),
                ActiveTaskCount = group.Count(item => item.IsBlockedByActiveTask),
                UnassignedCount = group.Count(item => item.IsUnassigned),
                RecentlyActiveCount = group.Count(item => item.IsRecentlyActive),
                CandidateCount = group.Count(item => item.IsCandidate),
                EscalationCandidateCount = group.Count(item => item.IsCriticalCandidate),
            })
            .SingleOrDefaultAsync(ct);

        var candidateCount = statistics?.CandidateCount ?? 0;
        var nextRunCandidateCount = Math.Min(candidateCount, normalizedDailyLimit);

        return Ok(new TaskJournalAutomationPreviewDto
        {
            InactivityDays = normalizedInactivityDays,
            EscalationDays = normalizedEscalationDays,
            DailyLimit = normalizedDailyLimit,
            TrackedCaseCount = statistics?.TrackedCaseCount ?? 0,
            CandidateCount = candidateCount,
            NextRunCandidateCount = nextRunCandidateCount,
            DeferredByLimitCount = candidateCount - nextRunCandidateCount,
            EscalationCandidateCount = statistics?.EscalationCandidateCount ?? 0,
            ExcludedByStatusCount = statistics?.ExcludedByStatusCount ?? 0,
            PausedByVacationCount = statistics?.PausedByVacationCount ?? 0,
            DisabledCount = statistics?.DisabledCount ?? 0,
            ActiveTaskCount = statistics?.ActiveTaskCount ?? 0,
            UnassignedCount = statistics?.UnassignedCount ?? 0,
            RecentlyActiveCount = statistics?.RecentlyActiveCount ?? 0,
        });
    }

    [HttpGet("automation/case-control/preview/details")]
    public async Task<ActionResult<TaskJournalAutomationPreviewDetailsDto>> GetCaseControlAutomationPreviewDetails(
        [FromQuery] int inactivityDays,
        [FromQuery] int escalationDays,
        [FromQuery] string category,
        [FromQuery] string? search = null,
        [FromQuery] int offset = 0,
        [FromQuery] int limit = 20,
        CancellationToken ct = default,
        [FromQuery] int defaultAssigneeUserId = 0)
    {
        var access = await GetTaskAccessAsync(ct);
        if (access is null)
        {
            return Unauthorized();
        }

        if (!access.IsAdmin)
        {
            return Forbid();
        }

        var normalizedCategory = category?.Trim() ?? string.Empty;
        if (!AllowedAutomationPreviewCategories.Contains(normalizedCategory))
        {
            return BadRequest("Неизвестная категория предварительного расчёта.");
        }

        var normalizedInactivityDays = Math.Clamp(inactivityDays, 1, 365);
        var normalizedEscalationDays = Math.Clamp(escalationDays, normalizedInactivityDays, 365);
        var normalizedOffset = Math.Clamp(offset, 0, 1_000_000);
        var normalizedLimit = Math.Clamp(limit, 1, 50);
        var now = DateTime.UtcNow;
        var inactivityCutoff = now.AddDays(-normalizedInactivityDays);
        var escalationCutoff = now.AddDays(-normalizedEscalationDays);
        var responsibleAvailability = await CaseInactivityResponsibleAvailabilityService
            .GetAvailabilityAsync(_db, now, ct);
        var hasAvailableDefaultAssignee = await HasAvailableAutomationUserAsync(
            defaultAssigneeUserId,
            responsibleAvailability.UsersOnVacation,
            ct);

        var detailsQuery = CaseInactivityAutomationQuery.Build(
            _db,
            responsibleAvailability.UsersOnVacation,
            hasAvailableDefaultAssignee,
            inactivityCutoff,
            escalationCutoff);
        if (!string.IsNullOrWhiteSpace(search))
        {
            var rawTerm = search.Trim();
            rawTerm = rawTerm.Length > 120 ? rawTerm[..120] : rawTerm;
            var term = rawTerm.ToLower();
            detailsQuery = detailsQuery.Where(item =>
                item.Title.ToLower().Contains(term) ||
                item.Title.Contains(rawTerm) ||
                item.ClientName.ToLower().Contains(term) ||
                item.ClientName.Contains(rawTerm) ||
                item.LegalEntityName.ToLower().Contains(term) ||
                item.LegalEntityName.Contains(rawTerm) ||
                item.ResponsibleName.ToLower().Contains(term) ||
                item.ResponsibleName.Contains(rawTerm));
        }

        detailsQuery = normalizedCategory switch
        {
            "criticalCandidate" => detailsQuery.Where(item => item.IsCriticalCandidate),
            "excludedStatus" => detailsQuery.Where(item => item.IsExcludedStatus),
            "vacation" => detailsQuery.Where(item => item.IsPausedByVacation),
            "disabled" => detailsQuery.Where(item => item.IsDisabled),
            "activeTask" => detailsQuery.Where(item => item.IsBlockedByActiveTask),
            "unassigned" => detailsQuery.Where(item => item.IsUnassigned),
            "recentActivity" => detailsQuery.Where(item => item.IsRecentlyActive),
            _ => detailsQuery.Where(item => item.IsCandidate),
        };

        var totalCount = await detailsQuery.CountAsync(ct);
        var sortableDetailsQuery = detailsQuery.Select(item => new
        {
            Item = item,
            item.LastMeaningfulActivityAt,
            item.LastControlAnchorAt,
        });

        var orderedDetailsQuery = normalizedCategory switch
        {
            "criticalCandidate" => sortableDetailsQuery.OrderBy(row => row.LastMeaningfulActivityAt),
            "candidate" or "recentActivity" => sortableDetailsQuery.OrderBy(row => row.LastControlAnchorAt),
            _ => sortableDetailsQuery.OrderBy(row => row.Item.ClientName != string.Empty
                ? row.Item.ClientName
                : row.Item.LegalEntityName),
        };

        var rows = await orderedDetailsQuery
            .ThenBy(row => row.Item.ClientName != string.Empty ? row.Item.ClientName : row.Item.LegalEntityName)
            .ThenBy(row => row.Item.Title)
            .ThenBy(row => row.Item.Id)
            .Select(row => row.Item)
            .Skip(normalizedOffset)
            .Take(normalizedLimit)
            .ToListAsync(ct);

        var items = rows.Select(item =>
        {
            var lastActivity = CaseMeaningfulActivityResolver.Resolve(
                new CaseMeaningfulActivitySignals(
                    item.CreatedAt,
                    LastTaskAt: item.LastTaskAt,
                    LastTaskCommentAt: item.LastTaskCommentAt,
                    LastDocumentAt: item.LastDocumentAt,
                    LastCourtEventAt: item.LastCourtEventAt,
                    LastResponsibleViewAt: item.LastViewedAt,
                    LastActivityConfirmationAt: item.ActivityConfirmedAt));
            var controlAnchorIsLater = item.LastControlCycleEndedAt.HasValue &&
                                       item.LastControlCycleEndedAt.Value > lastActivity.At;
            var lastControlAnchorAt = controlAnchorIsLater
                ? item.LastControlCycleEndedAt!.Value
                : lastActivity.At;
            var lastControlAnchorSource = controlAnchorIsLater
                ? "controlCycleEnded"
                : lastActivity.Source;
            var daysSinceAnchor = Math.Max(0, (int)Math.Floor((now - lastControlAnchorAt).TotalDays));
            var daysSinceMeaningfulActivity = Math.Max(0, (int)Math.Floor((now - lastActivity.At).TotalDays));
            var explanation = normalizedCategory switch
            {
                "excludedStatus" => $"Статус «{ClientCaseStatusLabel(item.Status)}» исключает дело из автоконтроля.",
                "vacation" => item.ResponsibleUserId is int responsibleUserId &&
                              responsibleAvailability.VacationUntilDates.TryGetValue(responsibleUserId, out var vacationUntil)
                    ? $"Ответственный отсутствует по {vacationUntil}; проверка продолжится после возвращения."
                    : "Ответственный временно отсутствует; проверка продолжится после возвращения.",
                "disabled" => string.IsNullOrWhiteSpace(item.InactivityRemindersDisabledReason)
                    ? "Автоконтроль индивидуально выключен в карточке дела."
                    : $"Автоконтроль выключен: {item.InactivityRemindersDisabledReason}",
                "activeTask" => $"По делу есть активные задачи: {item.ActiveTaskCount}.",
                "unassigned" => "У дела нет активного ответственного, и резервный исполнитель автоконтроля не выбран.",
                "recentActivity" => $"Последнее значимое движение было {daysSinceAnchor} дн. назад; порог ещё не наступил.",
                "criticalCandidate" => $"Значимого движения нет {daysSinceMeaningfulActivity} дн.; достигнут критический порог {normalizedEscalationDays} дн.",
                _ => $"Значимого движения нет {daysSinceAnchor} дн.; срок постановки контроля наступил.",
            };

            return new TaskJournalAutomationPreviewCaseDto
            {
                ClientCaseId = item.Id,
                ClientCaseTitle = item.Title,
                ClientId = item.ClientId,
                ClientName = item.ClientName,
                LegalEntityId = item.LegalEntityId,
                LegalEntityName = item.LegalEntityName,
                ResponsibleName = item.ResponsibleName,
                Explanation = explanation,
                LastActivityAt = ToIso(lastControlAnchorAt),
                LastActivitySource = lastControlAnchorSource,
                FirstControlDueAt = ToIso(lastControlAnchorAt.AddDays(normalizedInactivityDays)),
                CriticalControlDueAt = ToIso(lastActivity.At.AddDays(normalizedEscalationDays)),
            };
        }).ToList();

        return Ok(new TaskJournalAutomationPreviewDetailsDto
        {
            Category = normalizedCategory,
            InactivityDays = normalizedInactivityDays,
            EscalationDays = normalizedEscalationDays,
            TotalCount = totalCount,
            Offset = normalizedOffset,
            Limit = normalizedLimit,
            Items = items,
        });
    }

    [HttpGet("calendar.ics")]
    public async Task<IActionResult> ExportCalendar(
        [FromQuery] DateTime? from,
        [FromQuery] DateTime? to,
        [FromQuery] int? clientCaseId,
        [FromQuery] int? clientId,
        [FromQuery] int? legalEntityId,
        [FromQuery] string? reminderMinutes,
        CancellationToken ct,
        [FromQuery] int[]? assigneeUserIds = null,
        [FromQuery] string? search = null,
        [FromQuery] string? status = null,
        [FromQuery] string? type = null,
        [FromQuery] int? assigneeUserId = null,
        [FromQuery] string? priority = null,
        [FromQuery] bool? underControl = null,
        [FromQuery] int? authorUserId = null,
        [FromQuery] string? participantRole = null,
        [FromQuery] bool approvalScope = false,
        [FromQuery] string? metric = null,
        [FromQuery] DateTime? todayFrom = null,
        [FromQuery] DateTime? todayTo = null,
        [FromQuery] string? billingStatus = null,
        [FromQuery] bool untriaged = false,
        [FromQuery] bool calendarView = false)
    {
        var access = await GetTaskAccessAsync(ct);
        if (access is null)
        {
            return Unauthorized();
        }

        if (!access.IsAdmin && access.Permission?.CanView != true)
        {
            return Forbid();
        }

        if (!access.IsAdmin && access.Permission?.CanExport != true)
        {
            return Forbid();
        }

        if (!AreValidCalendarAssigneeUserIds(assigneeUserIds))
        {
            return BadRequest(new { message = "Выберите не более 500 сотрудников с корректными идентификаторами." });
        }

        var deadlineScope = approvalScope && !access.IsAdmin ? await ReadDeadlineScopeAsync(ct) : null;
        var query = BuildTaskJournalListQuery(
            access, search, status, type, assigneeUserId, from, to, clientCaseId, clientId,
            legalEntityId, priority, underControl, authorUserId, participantRole, approvalScope,
            metric, todayFrom, todayTo, billingStatus, calendarView, deadlineScope);
        query = ApplyTaskUntriagedFilter(query, untriaged);
        query = ApplyCalendarAssigneeFilter(query, assigneeUserIds);
        if (calendarView)
        {
            var calendarAccess = await GetTaskAccessAsync(ct, RolePermissionCatalog.Calendar);
            if (calendarAccess is null || (!calendarAccess.IsAdmin && calendarAccess.Permission?.CanView != true))
            {
                return Forbid();
            }

            query = query.ApplyTaskVisibility(calendarAccess.Visibility, _db);
        }

        var calendarSyncSettings = await LoadCalendarSyncSettingsAsync(ct);
        query = ApplyCompletedTaskCalendarPolicy(query, calendarSyncSettings);

        var tasks = await query
            .Include(task => task.Client)
            .Include(task => task.LegalEntity)
            .Include(task => task.ClientCase)
            .Include(task => task.Participants)
            .OrderBy(task => task.DueAt)
            .ThenBy(task => task.Id)
            .Take(CalendarExportTaskLimit + 1)
            .ToListAsync(ct);

        if (tasks.Count > CalendarExportTaskLimit)
        {
            return BadRequest($"В календарь можно выгрузить не более {CalendarExportTaskLimit} задач за один раз. Сузьте отбор по датам, клиенту или другим фильтрам и повторите выгрузку.");
        }

        var reminders = IcsReminderOptions.Normalize(reminderMinutes);
        var timeZone = await CalendarTimeZoneHelper.ResolveUserTimeZoneAsync(_db, User.GetUserId(), ct);
        var calendar = BuildIcsCalendar(tasks, reminders, timeZone);
        _db.ObjectAuditEvents.Add(CalendarExportAudit.CreateExportEvent(
            User,
            "tasks",
            $"Выгружен ICS-календарь задач: {tasks.Count} событий.",
            tasks.Count,
            reminders,
            new
            {
                from,
                to,
                clientCaseId,
                clientId,
                legalEntityId,
                search,
                status,
                type,
                assigneeUserId,
                assigneeUserIds = assigneeUserIds?.Distinct().OrderBy(id => id).ToArray(),
                priority,
                underControl,
                authorUserId,
                participantRole,
                approvalScope,
                metric,
                todayFrom,
                todayTo,
                billingStatus,
                untriaged,
                calendarView,
            }));
        await _db.SaveChangesAsync(ct);

        return File(
            Encoding.UTF8.GetBytes(calendar),
            "text/calendar; charset=utf-8",
            "task-calendar.ics");
    }

    private static bool AreValidCalendarAssigneeUserIds(int[]? assigneeUserIds)
        => assigneeUserIds is null || (assigneeUserIds.Length <= 500 && assigneeUserIds.All(id => id > 0));

    private static IQueryable<TaskJournalItem> ApplyCompletedTaskCalendarPolicy(IQueryable<TaskJournalItem> query, CalendarSyncSettingsDto settings)
        => string.Equals(settings.CompletedTaskCalendarAction, "hide", StringComparison.Ordinal)
            ? query.Where(task => task.Status == null ||
                (task.Status.Trim().ToLower() != "done" && task.Status.Trim().ToLower() != "cancelled"))
            : query;

    private async Task<TimeZoneInfo?> ResolveTaskExportTimeZoneAsync(string? timeZoneId, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(timeZoneId))
        {
            return await CalendarTimeZoneHelper.ResolveUserTimeZoneAsync(_db, User.GetUserId(), ct);
        }

        return timeZoneId.Length <= 128 && CalendarTimeZoneHelper.TryResolveTimeZone(timeZoneId, out var timeZone)
            ? timeZone
            : null;
    }

    private static IQueryable<TaskJournalItem> ApplyCalendarAssigneeFilter(IQueryable<TaskJournalItem> query, int[]? assigneeUserIds)
    {
        if (assigneeUserIds is not { Length: > 0 })
        {
            return query;
        }

        var selectedUserIds = assigneeUserIds.Distinct().ToArray();
        return query.Where(task =>
            (task.AssigneeUserId.HasValue && selectedUserIds.Contains(task.AssigneeUserId.Value)) ||
            task.Participants.Any(participant => participant.Role == "assignee"
                && participant.UserId.HasValue && selectedUserIds.Contains(participant.UserId.Value)));
    }

    [HttpGet("planning-report.{format}")]
    public async Task<IActionResult> ExportPlanningReport(
        string format,
        [FromQuery] string? search,
        [FromQuery] string? status,
        [FromQuery] string? type,
        [FromQuery] int? assigneeUserId,
        [FromQuery] DateTime? from,
        [FromQuery] DateTime? to,
        [FromQuery] int? clientCaseId = null,
        [FromQuery] int? clientId = null,
        [FromQuery] int? legalEntityId = null,
        [FromQuery] string? priority = null,
        CancellationToken ct = default,
        [FromQuery] bool? underControl = null,
        [FromQuery] int? authorUserId = null,
        [FromQuery] string? participantRole = null,
        [FromQuery] bool approvalScope = false,
        [FromQuery] string? metric = null,
        [FromQuery] DateTime? todayFrom = null,
        [FromQuery] DateTime? todayTo = null,
        [FromQuery] string? billingStatus = null,
        [FromQuery] bool untriaged = false,
        [FromQuery] int[]? assigneeUserIds = null,
        [FromQuery] bool calendarView = false,
        [FromQuery] string? timeZoneId = null)
    {
        var access = await GetTaskAccessAsync(ct);
        if (access is null)
        {
            return Unauthorized();
        }

        if (!access.IsAdmin && access.Permission?.CanView != true)
        {
            return Forbid();
        }

        if (!access.IsAdmin && access.Permission?.CanExport != true)
        {
            return Forbid();
        }

        var normalizedFormat = NormalizePlanningReportFormat(format);
        if (normalizedFormat is null)
        {
            return BadRequest("Поддерживаются форматы html, word и pdf.");
        }

        if (!AreValidCalendarAssigneeUserIds(assigneeUserIds))
        {
            return BadRequest(new { message = "Выберите не более 500 сотрудников с корректными идентификаторами." });
        }

        var timeZone = await ResolveTaskExportTimeZoneAsync(timeZoneId, ct);
        if (timeZone is null)
        {
            return BadRequest(new { message = "Укажите корректный часовой пояс календаря." });
        }

        var deadlineScope = approvalScope && !access.IsAdmin ? await ReadDeadlineScopeAsync(ct) : null;
        var query = BuildTaskJournalListQuery(
            access, search, status, type, assigneeUserId, from, to, clientCaseId, clientId,
            legalEntityId, priority, underControl, authorUserId, participantRole, approvalScope,
            metric, todayFrom, todayTo, billingStatus, calendarView, deadlineScope);
        query = ApplyTaskUntriagedFilter(query, untriaged);
        query = ApplyCalendarAssigneeFilter(query, assigneeUserIds);
        if (calendarView)
        {
            var calendarAccess = await GetTaskAccessAsync(ct, RolePermissionCatalog.Calendar);
            if (calendarAccess is null || (!calendarAccess.IsAdmin && calendarAccess.Permission?.CanView != true))
            {
                return Forbid();
            }

            query = query.ApplyTaskVisibility(calendarAccess.Visibility, _db);
            query = ApplyCompletedTaskCalendarPolicy(query, await LoadCalendarSyncSettingsAsync(ct));
        }
        var tasks = await query
            .Include(task => task.Client)
            .Include(task => task.LegalEntity)
            .Include(task => task.ClientCase)
            .Include(task => task.Participants)
            .OrderBy(task => task.Client != null ? task.Client.Name : task.LegalEntity != null ? task.LegalEntity.ShortName : task.ObjectName)
            .ThenBy(task => task.ClientCase != null ? task.ClientCase.Title : task.ObjectName)
            .ThenBy(task => task.DueAt)
            .ThenBy(task => task.Id)
            .Take(PlanningReportTaskLimit + 1)
            .ToListAsync(ct);

        if (tasks.Count > PlanningReportTaskLimit)
        {
            return BadRequest($"В планинг можно выгрузить не более {PlanningReportTaskLimit} задач за один раз. Сузьте отбор по датам, клиенту или другим фильтрам и повторите выгрузку.");
        }

        var generatedAtUtc = NormalizeUtcInstant(DateTime.UtcNow);
        var generatedAtLocal = CalendarTimeZoneHelper.ToUserLocal(generatedAtUtc, timeZone);
        var effectiveStatus = string.Equals(billingStatus?.Trim(), "unbilled", StringComparison.OrdinalIgnoreCase) ? null : status;
        var filterText = BuildTaskPlanningReportFilterText(effectiveStatus, type, priority, from, to, search, assigneeUserId, clientCaseId, clientId, legalEntityId, timeZone,
            underControl, authorUserId, participantRole, approvalScope, metric, billingStatus, untriaged);
        if (assigneeUserIds is { Length: > 0 })
        {
            filterText += $" · Выбранные календари сотрудников: {assigneeUserIds.Distinct().Count()}";
        }
        var fileStamp = generatedAtLocal.ToString("yyyyMMdd-HHmm", CultureInfo.InvariantCulture);
        var showGeneratedAt = await ShowPlanningGeneratedAtAsync(ct);

        if (normalizedFormat == "pdf")
        {
            if (_pdfService is null)
            {
                return Problem("Сервис формирования PDF недоступен.");
            }

            var html = BuildTaskPlanningReportHtml(tasks, filterText, generatedAtUtc, timeZone, showGeneratedAt);
            var pdfBytes = await _pdfService.RenderAsync(html, ct);
            return File(pdfBytes, "application/pdf", $"task-planning-report-{fileStamp}.pdf");
        }

        if (normalizedFormat == "word")
        {
            var document = BuildTaskPlanningWordDocument(tasks, filterText, generatedAtUtc, timeZone, showGeneratedAt);
            return File(
                document,
                HtmlWordDocumentBuilder.ContentType,
                $"task-planning-report-{fileStamp}.docx");
        }

        var htmlBytes = Encoding.UTF8.GetBytes(BuildTaskPlanningReportHtml(tasks, filterText, generatedAtUtc, timeZone, showGeneratedAt));
        return File(htmlBytes, "text/html; charset=utf-8", $"task-planning-report-{fileStamp}.html");
    }

    [HttpGet("automation/case-candidates")]
    public async Task<ActionResult<IReadOnlyList<TaskJournalCaseAutomationCandidateDto>>> GetAutomationCaseCandidates(
        [FromQuery] int? inactiveDays = null,
        [FromQuery] int? limit = null,
        [FromQuery] int offset = 0,
        [FromQuery] int? escalationDays = null,
        [FromQuery] string? search = null,
        [FromQuery] bool includeWaiting = false,
        [FromQuery] string? automationState = null,
        CancellationToken ct = default)
    {
        var access = await GetTaskAccessAsync(ct);
        if (access is null)
        {
            return Unauthorized();
        }

        if (!access.IsAdmin && access.Permission?.CanView != true)
        {
            return Forbid();
        }

        var settings = await GetTaskJournalSettingsAsync(ct);
        if (!settings.CaseInactivityAutomationEnabled)
        {
            return Ok(Array.Empty<TaskJournalCaseAutomationCandidateDto>());
        }

        var effectiveInactiveDays = Math.Clamp(inactiveDays ?? settings.CaseInactivityDays, 1, 365);
        var effectiveLimit = Math.Clamp(limit ?? settings.CaseInactivityLimit, 1, 100);
        var effectiveOffset = Math.Clamp(offset, 0, 1_000_000);
        var effectiveEscalationDays = Math.Clamp(escalationDays ?? settings.CaseInactivityEscalationDays, effectiveInactiveDays, 365);
        var normalizedAutomationState = automationState?.Trim().ToLowerInvariant();
        if (normalizedAutomationState is not null and not "all" and not "critical" and not "ready" and not "waiting" and not "paused")
        {
            return BadRequest("Неизвестное состояние автоконтроля.");
        }
        var now = DateTime.UtcNow;
        var cutoff = now.AddDays(-effectiveInactiveDays);
        var escalationCutoff = now.AddDays(-effectiveEscalationDays);
        var responsibleAvailability = await CaseInactivityResponsibleAvailabilityService
            .GetAvailabilityAsync(_db, now, ct);
        var vacationUserIds = responsibleAvailability.UsersOnVacation;

        var candidates = CaseInactivityAutomationQuery.Build(
                _db,
                vacationUserIds,
                hasAvailableDefaultAssignee: true,
                cutoff,
                escalationCutoff,
                _db.ClientCases.ApplyClientCaseVisibility(access.Visibility),
                includeCompletedTaskCount: true)
            .Where(item => !item.IsExcludedStatus);

        if (!string.IsNullOrWhiteSpace(search))
        {
            var rawTerm = search.Trim();
            rawTerm = rawTerm.Length > 120 ? rawTerm[..120] : rawTerm;
            var term = rawTerm.ToLower();
            candidates = candidates.Where(item =>
                item.Title.ToLower().Contains(term) ||
                item.Title.Contains(rawTerm) ||
                item.ClientName.ToLower().Contains(term) ||
                item.ClientName.Contains(rawTerm) ||
                item.LegalEntityName.ToLower().Contains(term) ||
                item.LegalEntityName.Contains(rawTerm) ||
                item.ResponsibleName.ToLower().Contains(term) ||
                item.ResponsibleName.Contains(rawTerm));
        }

        var stateQuery = candidates.Where(item => item.ActiveTaskCount == 0);

        if (normalizedAutomationState == "critical")
        {
            stateQuery = stateQuery.Where(item => item.IsCriticalCandidate);
        }
        else if (normalizedAutomationState == "paused")
        {
            stateQuery = stateQuery.Where(item => item.IsDisabled || item.IsPausedByVacation);
        }
        else if (normalizedAutomationState == "ready" || (normalizedAutomationState is null && !includeWaiting))
        {
            stateQuery = stateQuery.Where(item => item.IsCandidate);
        }
        else if (normalizedAutomationState == "waiting")
        {
            stateQuery = stateQuery.Where(item => item.IsRecentlyActive);
        }

        var includeAllStates = normalizedAutomationState == "all" ||
            (normalizedAutomationState is null && includeWaiting);
        var orderedStateQuery = normalizedAutomationState == "critical"
            ? stateQuery.OrderBy(item => item.LastMeaningfulActivityAt)
            : includeAllStates
            ? stateQuery
                .OrderBy(item =>
                    item.IsDisabled || item.IsPausedByVacation
                        ? 3
                        : item.IsCandidate
                            ? item.IsCriticalCandidate
                                ? 0
                                : 1
                            : 2)
                .ThenBy(item => item.LastControlAnchorAt)
            : stateQuery.OrderBy(item => item.LastControlAnchorAt);

        var filteredCandidates = await orderedStateQuery
            .ThenBy(item => item.ClientName != string.Empty ? item.ClientName : item.LegalEntityName)
            .ThenBy(item => item.Title)
            .Skip(effectiveOffset)
            .Take(effectiveLimit)
            .ToListAsync(ct);

        var availableUsers = await LoadAvailableAutomationUsersAsync(
            filteredCandidates
                .Select(item => item.ResponsibleUserId)
                .Append(settings.CaseInactivityDefaultAssigneeUserId),
            ct);
        var configuredDefaultAssignee = GetAvailableAutomationUser(
            availableUsers,
            settings.CaseInactivityDefaultAssigneeUserId);
        if (configuredDefaultAssignee is not null && vacationUserIds.Contains(configuredDefaultAssignee.Id))
        {
            configuredDefaultAssignee = null;
        }
        var availableResponsibleUsersByCaseId = filteredCandidates.ToDictionary(
            item => item.Id,
            item => vacationUserIds.Contains(item.ResponsibleUserId ?? 0)
                ? null
                : GetAvailableAutomationUser(availableUsers, item.ResponsibleUserId));
        var suggestedAssigneesByCaseId = availableResponsibleUsersByCaseId.ToDictionary(
            item => item.Key,
            item => BuildAutomationAssignee(
                item.Value?.Id,
                availableUsers,
                configuredDefaultAssignee,
                access));
        var suggestedTimeZonesByUserId = suggestedAssigneesByCaseId.Values
            .Select(assignee => assignee.UserId)
            .Where(userId => userId.HasValue)
            .Select(userId => userId!.Value)
            .Distinct()
            .ToDictionary(
                userId => userId,
                userId => CalendarTimeZoneHelper.ResolveTimeZone(
                    responsibleAvailability.TimeZoneIds.GetValueOrDefault(userId)));
        var defaultTimeZone = CalendarTimeZoneHelper.ResolveTimeZone(null);

        return Ok(filteredCandidates.Select(item =>
        {
            var lastActivity = CaseMeaningfulActivityResolver.Resolve(
                new CaseMeaningfulActivitySignals(
                    item.CreatedAt,
                    LastTaskAt: item.LastTaskAt,
                    LastTaskCommentAt: item.LastTaskCommentAt,
                    LastDocumentAt: item.LastDocumentAt,
                    LastCourtEventAt: item.LastCourtEventAt,
                    LastResponsibleViewAt: item.LastViewedAt,
                    LastActivityConfirmationAt: item.ActivityConfirmedAt));

            var daysWithoutActiveTask = Math.Max(0, (int)Math.Floor((now - lastActivity.At).TotalDays));
            var nextCycle = CaseInactivityControlCyclePolicy.EvaluateNextCycle(
                now,
                lastActivity.At,
                item.LastControlCycleEndedAt,
                effectiveInactiveDays);
            var isOnVacation = vacationUserIds.Contains(item.ResponsibleUserId ?? 0);
            var responsibleVacationUntilDate = item.ResponsibleUserId is int responsibleUserId &&
                                               responsibleAvailability.VacationUntilDates.TryGetValue(
                                                   responsibleUserId,
                                                   out var vacationUntilDate)
                ? vacationUntilDate
                : null;
            var isPaused = !item.InactivityRemindersEnabled || isOnVacation;
            var isReadyForControl = !isPaused && nextCycle.IsEligible;
            var isEscalated = isReadyForControl && daysWithoutActiveTask >= effectiveEscalationDays;
            var daysUntilControl = isReadyForControl || isPaused
                ? 0
                : Math.Max(1, (int)Math.Ceiling((nextCycle.EligibleAt - now).TotalDays));
            var reason = !item.InactivityRemindersEnabled
                ? string.IsNullOrWhiteSpace(item.InactivityRemindersDisabledReason)
                    ? "Автоконтроль по делу отключён"
                    : $"Автоконтроль отключён: {item.InactivityRemindersDisabledReason}"
                : isOnVacation
                    ? "Автоконтроль приостановлен на время отсутствия ответственного"
                : !nextCycle.IsEligible
                    ? nextCycle.WaitsAfterPreviousCycle
                        ? $"Новый контроль через {daysUntilControl} дн. после завершённого цикла"
                        : $"Первый контроль через {daysUntilControl} дн."
                : nextCycle.WaitsAfterPreviousCycle
                ? $"Предыдущий цикл завершён {Math.Max(0, (int)Math.Floor((now - nextCycle.CooldownAnchorAt).TotalDays))} дн. назад, нового движения нет"
                : item.LastTaskAt is null
                ? "По делу еще не было задач"
                : daysWithoutActiveTask >= effectiveInactiveDays
                    ? $"Нет активной задачи уже {daysWithoutActiveTask} дн."
                    : "Нет активной задачи";
            var suggestedAssignee = suggestedAssigneesByCaseId[item.Id];
            var suggestedAssigneeSource = availableResponsibleUsersByCaseId[item.Id] is not null
                ? "responsible"
                : configuredDefaultAssignee is not null
                    ? "configuredDefault"
                    : "currentUser";
            var suggestedTimeZone = suggestedAssignee.UserId is int suggestedAssigneeUserId &&
                                    suggestedTimeZonesByUserId.TryGetValue(suggestedAssigneeUserId, out var resolvedTimeZone)
                ? resolvedTimeZone
                : defaultTimeZone;

            return new TaskJournalCaseAutomationCandidateDto
            {
                ClientId = item.ClientId,
                ClientName = item.ClientName,
                LegalEntityId = item.LegalEntityId,
                LegalEntityName = item.LegalEntityName,
                ResponsibleUserId = item.ResponsibleUserId,
                ResponsibleName = item.ResponsibleName,
                ClientCaseId = item.Id,
                ClientCaseTitle = item.Title,
                Reason = reason,
                ActiveTaskCount = item.ActiveTaskCount,
                CompletedTaskCount = item.CompletedTaskCount,
                DaysWithoutActiveTask = daysWithoutActiveTask,
                IsEscalated = isEscalated,
                IsReadyForControl = isReadyForControl,
                AutomationState = isPaused ? "paused" : isReadyForControl ? "ready" : "waiting",
                LastActivityAt = ToIso(lastActivity.At),
                LastActivitySource = lastActivity.Source,
                LastTaskAt = item.LastTaskAt.HasValue ? ToIso(item.LastTaskAt.Value) : null,
                NextControlAt = isPaused ? null : ToIso(nextCycle.EligibleAt),
                DaysUntilControl = daysUntilControl,
                SuggestedTitle = "Проверить движение по делу",
                SuggestedDescription = BuildAutomationTaskDescription(isEscalated),
                SuggestedDueAt = ToIso(BuildDefaultTaskDueAtUtc(now, suggestedTimeZone)),
                SuggestedPriority = ResolveAutomationPriority(daysWithoutActiveTask, effectiveInactiveDays, effectiveEscalationDays),
                SuggestedAssigneeUserId = suggestedAssignee.UserId,
                SuggestedAssigneeName = suggestedAssignee.DisplayName,
                SuggestedAssigneeSource = suggestedAssigneeSource,
                SuggestedAssigneeTimeZoneId = CalendarTimeZoneHelper.ResolveIanaTimeZoneId(suggestedTimeZone),
                ResponsibleVacationUntilDate = responsibleVacationUntilDate,
            };
        }).ToList());
    }

    [HttpGet("automation/case-candidates/summary")]
    public async Task<ActionResult<TaskJournalCaseAutomationSummaryDto>> GetAutomationCaseCandidatesSummary(
        [FromQuery] int? inactiveDays = null,
        [FromQuery] int? escalationDays = null,
        [FromQuery] string? search = null,
        CancellationToken ct = default)
    {
        var access = await GetTaskAccessAsync(ct);
        if (access is null)
        {
            return Unauthorized();
        }

        if (!access.IsAdmin && access.Permission?.CanView != true)
        {
            return Forbid();
        }

        var settings = await GetTaskJournalSettingsAsync(ct);
        if (!settings.CaseInactivityAutomationEnabled)
        {
            return Ok(new TaskJournalCaseAutomationSummaryDto());
        }

        var effectiveInactiveDays = Math.Clamp(inactiveDays ?? settings.CaseInactivityDays, 1, 365);
        var effectiveEscalationDays = Math.Clamp(
            escalationDays ?? settings.CaseInactivityEscalationDays,
            effectiveInactiveDays,
            365);
        var now = DateTime.UtcNow;
        var cutoff = now.AddDays(-effectiveInactiveDays);
        var escalationCutoff = now.AddDays(-effectiveEscalationDays);
        var responsibleAvailability = await CaseInactivityResponsibleAvailabilityService
            .GetAvailabilityAsync(_db, now, ct);

        var candidates = CaseInactivityAutomationQuery.Build(
                _db,
                responsibleAvailability.UsersOnVacation,
                hasAvailableDefaultAssignee: true,
                cutoff,
                escalationCutoff,
                _db.ClientCases.ApplyClientCaseVisibility(access.Visibility))
            .Where(item => !item.IsExcludedStatus);

        if (!string.IsNullOrWhiteSpace(search))
        {
            var rawTerm = search.Trim();
            rawTerm = rawTerm.Length > 120 ? rawTerm[..120] : rawTerm;
            var term = rawTerm.ToLower();
            candidates = candidates.Where(item =>
                item.Title.ToLower().Contains(term) ||
                item.Title.Contains(rawTerm) ||
                item.ClientName.ToLower().Contains(term) ||
                item.ClientName.Contains(rawTerm) ||
                item.LegalEntityName.ToLower().Contains(term) ||
                item.LegalEntityName.Contains(rawTerm) ||
                item.ResponsibleName.ToLower().Contains(term) ||
                item.ResponsibleName.Contains(rawTerm));
        }

        var summaryData = await candidates
            .Where(item => item.ActiveTaskCount == 0)
            .GroupBy(_ => 1)
            .Select(group => new
            {
                TotalCount = group.Count(),
                PausedCount = group.Count(item => item.IsDisabled || item.IsPausedByVacation),
                ReadyCount = group.Count(item => item.IsCandidate),
                CriticalCount = group.Count(item => item.IsCriticalCandidate),
                WaitingCount = group.Count(item => item.IsRecentlyActive),
                NextWaitingAnchorAt = group
                    .Where(item => item.IsRecentlyActive)
                    .Min(item => (DateTime?)item.LastControlAnchorAt),
                NextCriticalActivityAt = group
                    .Where(item => item.IsCandidate && !item.IsCriticalCandidate)
                    .Min(item => (DateTime?)item.LastMeaningfulActivityAt),
            })
            .SingleOrDefaultAsync(ct);

        if (summaryData is null)
        {
            return Ok(new TaskJournalCaseAutomationSummaryDto());
        }

        var nextWaitingAt = summaryData.NextWaitingAnchorAt?.AddDays(effectiveInactiveDays);
        var nextCriticalAt = summaryData.NextCriticalActivityAt?.AddDays(effectiveEscalationDays);
        DateTime? nextVacationResumeAt = null;
        if (summaryData.PausedCount > 0 && responsibleAvailability.VacationResumeAtUtc.Count > 0)
        {
            var pausedResponsibleUserIds = await candidates
                .Where(item =>
                    item.ActiveTaskCount == 0 &&
                    item.IsPausedByVacation &&
                    item.InactivityRemindersEnabled &&
                    item.ResponsibleUserId.HasValue)
                .Select(item => item.ResponsibleUserId!.Value)
                .Distinct()
                .ToListAsync(ct);
            nextVacationResumeAt = pausedResponsibleUserIds
                .Select(userId => responsibleAvailability.VacationResumeAtUtc.TryGetValue(userId, out var resumeAt)
                    ? (DateTime?)resumeAt
                    : null)
                .Where(resumeAt => resumeAt.HasValue)
                .OrderBy(resumeAt => resumeAt)
                .FirstOrDefault();
        }

        DateTime? nextStateChangeAt = null;
        string? nextStateChangeKind = null;
        ConsiderNextStateChange(nextWaitingAt, "ready");
        ConsiderNextStateChange(nextCriticalAt, "critical");
        ConsiderNextStateChange(nextVacationResumeAt, "vacationResume");

        return Ok(new TaskJournalCaseAutomationSummaryDto
        {
            TotalCount = summaryData.TotalCount,
            PausedCount = summaryData.PausedCount,
            ReadyCount = summaryData.ReadyCount,
            CriticalCount = summaryData.CriticalCount,
            WaitingCount = summaryData.WaitingCount,
            NextStateChangeAt = nextStateChangeAt.HasValue ? ToIso(nextStateChangeAt.Value) : null,
            NextStateChangeKind = nextStateChangeKind,
        });

        void ConsiderNextStateChange(DateTime? candidateAt, string candidateKind)
        {
            if (!candidateAt.HasValue ||
                (nextStateChangeAt.HasValue && candidateAt.Value >= nextStateChangeAt.Value))
            {
                return;
            }

            nextStateChangeAt = candidateAt.Value;
            nextStateChangeKind = candidateKind;
        }
    }

    [HttpPost("automation/case-candidates/{clientCaseId:int}/task")]
    public async Task<ActionResult<TaskJournalItemDto>> CreateAutomationTaskForCase(int clientCaseId, CancellationToken ct)
    {
        var access = await GetTaskAccessAsync(ct);
        if (access is null)
        {
            return Unauthorized();
        }

        if (!access.IsAdmin && access.Permission?.CanCreate != true)
        {
            return Forbid();
        }

        using var mutationLease = await _caseInactivityAutomationMutationGate.AcquireAsync(ct);

        var clientCase = await _db.ClientCases
            .Include(item => item.Client)
            .Include(item => item.LegalEntity)
            .ApplyClientCaseVisibility(access.Visibility)
            .FirstOrDefaultAsync(item =>
                item.Id == clientCaseId &&
                ((item.ClientId.HasValue && item.Client != null) ||
                 (item.LegalEntityId.HasValue && item.LegalEntity != null)) &&
                !CaseInactivityControlCyclePolicy.ExcludedCaseStatuses.Contains(item.Status),
                ct);
        if (clientCase is null)
        {
            return NotFound(new { message = "Дело для автоконтроля не найдено или уже закрыто." });
        }

        var now = DateTime.UtcNow;
        var responsibleUserId = clientCase.ResponsibleUserId
            ?? clientCase.Client?.ResponsibleUserId
            ?? clientCase.LegalEntity?.ResponsibleUserId;
        var vacationUserIds = await CaseInactivityResponsibleAvailabilityService
            .GetUsersOnVacationAsync(_db, now, ct);
        if (responsibleUserId.HasValue && vacationUserIds.Contains(responsibleUserId.Value))
        {
            return Conflict(new
            {
                message = "Ответственный по делу находится в отпуске. Автоконтроль будет продолжен после его возвращения.",
            });
        }

        var existingActiveTask = await _db.TaskJournalItems
            .AsNoTracking()
            .Where(task =>
                task.ClientCaseId == clientCase.Id &&
                ActiveTaskStatuses.Contains(task.Status))
            .OrderBy(task => task.DueAt)
            .FirstOrDefaultAsync(ct);
        if (existingActiveTask is not null)
        {
            return Conflict(new
            {
                message = "По делу уже есть активная задача.",
                taskId = existingActiveTask.Id,
            });
        }

        var settings = await GetTaskJournalSettingsAsync(ct);
        if (!settings.CaseInactivityAutomationEnabled || !clientCase.InactivityRemindersEnabled)
        {
            return BadRequest(new { message = "Автоконтроль для этого дела отключен." });
        }

        var signals = await CaseInactivityAutomationQuery.Build(
                _db,
                vacationUserIds,
                hasAvailableDefaultAssignee: true,
                now.AddDays(-settings.CaseInactivityDays),
                now.AddDays(-settings.CaseInactivityEscalationDays),
                _db.ClientCases.Where(item => item.Id == clientCase.Id))
            .SingleAsync(ct);

        var lastActivity = ResolveLastCaseActivity(
            clientCase,
            signals.LastTaskAt,
            signals.LastTaskCommentAt,
            signals.LastDocumentAt,
            signals.LastCourtEventAt);
        var nextCycle = CaseInactivityControlCyclePolicy.EvaluateNextCycle(
            now,
            lastActivity,
            signals.LastControlCycleEndedAt,
            settings.CaseInactivityDays);
        var daysWithoutActiveTask = nextCycle.DaysWithoutMeaningfulActivity;
        if (!nextCycle.IsEligible)
        {
            return Conflict(new
            {
                message = nextCycle.WaitsAfterPreviousCycle
                    ? "Предыдущий цикл автоконтроля недавно завершён. Новый цикл пока не требуется."
                    : "По делу недавно было движение. Контрольная задача пока не требуется.",
                daysWithoutActiveTask,
                nextControlAt = nextCycle.EligibleAt,
            });
        }

        var isEscalated = daysWithoutActiveTask >= settings.CaseInactivityEscalationDays;
        var availableUsers = await LoadAvailableAutomationUsersAsync(
            new int?[]
            {
                responsibleUserId,
                settings.CaseInactivityDefaultAssigneeUserId,
                isEscalated ? settings.CaseInactivityEscalationUserId : null,
            },
            ct);
        var configuredDefaultAssignee = GetAvailableAutomationUser(
            availableUsers,
            settings.CaseInactivityDefaultAssigneeUserId);
        if (configuredDefaultAssignee is not null && vacationUserIds.Contains(configuredDefaultAssignee.Id))
        {
            configuredDefaultAssignee = null;
        }
        var assignee = BuildAutomationAssignee(
            responsibleUserId,
            availableUsers,
            configuredDefaultAssignee,
            access);
        var escalationUser = isEscalated
            ? GetAvailableAutomationUser(availableUsers, settings.CaseInactivityEscalationUserId)
            : null;
        var binding = BuildCaseBinding(clientCase);
        if (binding.Error is not null)
        {
            return NotFound(new { message = "Дело для автоконтроля не найдено или уже закрыто." });
        }

        var dueAt = await BuildDefaultTaskDueAtUtcAsync(assignee.UserId, ct);
        var entity = new TaskJournalItem
        {
            ClientId = binding.ClientId,
            LegalEntityId = binding.LegalEntityId,
            ClientCaseId = clientCase.Id,
            ClientBillingClassification = TaskClientBillingClassification.Internal,
            ObjectName = BuildObjectName(binding.OwnerName, clientCase.Title),
            Title = "Проверить движение по делу",
            Description = BuildAutomationTaskDescription(isEscalated),
            AssigneeUserId = assignee.UserId,
            AssigneeName = assignee.DisplayName,
            AuthorUserId = access.UserId,
            AuthorName = access.DisplayName,
            DueAt = dueAt,
            PlannedDurationMinutes = 60,
            Type = "control",
            Priority = ResolveAutomationPriority(daysWithoutActiveTask, settings.CaseInactivityDays, settings.CaseInactivityEscalationDays),
            Status = "new",
            Result = null,
            RemindersJson = SerializeList(["before1d", "atDue"], AllowedReminders, ["atDue"]),
            ChannelsJson = SerializeList(["inApp"], AllowedChannels, ["inApp"]),
            TagsJson = SerializeFreeList([CaseInactivityAutomationTag]),
            InactivityControlCycleNumber = 1,
            InactivityControlNextCheckAt = now.AddDays(CaseInactivityControlStateMachine.FirstRepeatOffsetDays),
            CreatedAt = now,
            UpdatedAt = now,
            Participants = [ToParticipantEntity(assignee)],
        };
        AddEscalationObserver(entity, escalationUser, assignee.UserId, now);

        AddTaskHistory(entity, access, "Задача создана автоматически из автоконтроля дела.");
        _db.TaskJournalItems.Add(entity);
        await _db.SaveChangesAsync(ct);
        await _realtimePublisher.PublishTaskJournalChangedAsync(ct);
        return Created($"/api/tasks/{entity.Id}", Map(entity, binding));
    }

    [HttpPost("automation/case-candidates/tasks")]
    public async Task<ActionResult<TaskJournalAutomationCreateResultDto>> CreateAutomationTasksForCandidates(
        [FromQuery] int limit = 20,
        [FromQuery] string? search = null,
        [FromQuery] string? automationState = null,
        CancellationToken ct = default)
    {
        var access = await GetTaskAccessAsync(ct);
        if (access is null)
        {
            return Unauthorized();
        }

        if (!access.IsAdmin && access.Permission?.CanCreate != true)
        {
            return Forbid();
        }

        using var mutationLease = await _caseInactivityAutomationMutationGate.AcquireAsync(ct);

        limit = Math.Clamp(limit, 1, 100);
        var normalizedAutomationState = automationState?.Trim().ToLowerInvariant();
        if (normalizedAutomationState is not null and not "all" and not "ready" and not "critical")
        {
            return BadRequest("Массовое создание доступно только для наступивших или критических дел.");
        }
        var settings = await GetTaskJournalSettingsAsync(ct);
        if (!settings.CaseInactivityAutomationEnabled)
        {
            return Ok(new TaskJournalAutomationCreateResultDto
            {
                CreatedTasks = Array.Empty<TaskJournalItemDto>(),
                SkippedCount = 0,
            });
        }

        var effectiveLimit = Math.Min(limit, settings.CaseInactivityLimit);
        var now = DateTime.UtcNow;
        var cutoff = now.AddDays(-settings.CaseInactivityDays);
        var escalationCutoff = now.AddDays(-Math.Clamp(
            settings.CaseInactivityEscalationDays,
            settings.CaseInactivityDays,
            365));
        var vacationUserIds = await CaseInactivityResponsibleAvailabilityService
            .GetUsersOnVacationAsync(_db, now, ct);
        var candidateQuery = CaseInactivityAutomationQuery.Build(
                _db,
                vacationUserIds,
                hasAvailableDefaultAssignee: true,
                cutoff,
                escalationCutoff,
                _db.ClientCases.ApplyClientCaseVisibility(access.Visibility))
            .Where(item => item.IsCandidate);

        if (!string.IsNullOrWhiteSpace(search))
        {
            var rawTerm = search.Trim();
            rawTerm = rawTerm.Length > 120 ? rawTerm[..120] : rawTerm;
            var term = rawTerm.ToLower();
            candidateQuery = candidateQuery.Where(item =>
                item.Title.ToLower().Contains(term) ||
                item.Title.Contains(rawTerm) ||
                item.ClientName.ToLower().Contains(term) ||
                item.ClientName.Contains(rawTerm) ||
                item.LegalEntityName.ToLower().Contains(term) ||
                item.LegalEntityName.Contains(rawTerm) ||
                item.ResponsibleName.ToLower().Contains(term) ||
                item.ResponsibleName.Contains(rawTerm));
        }

        var prioritizedCandidateQuery = candidateQuery;

        if (normalizedAutomationState == "critical")
        {
            prioritizedCandidateQuery = prioritizedCandidateQuery.Where(item => item.IsCriticalCandidate);
        }

        var candidates = await prioritizedCandidateQuery
            .OrderBy(item => item.IsCriticalCandidate ? 0 : 1)
            .ThenBy(item => item.IsCriticalCandidate
                ? item.LastMeaningfulActivityAt
                : item.LastControlAnchorAt)
            .ThenBy(item => item.ClientName != string.Empty ? item.ClientName : item.LegalEntityName)
            .ThenBy(item => item.Title)
            .Take(effectiveLimit)
            .ToListAsync(ct);

        var created = new List<(TaskJournalItem Entity, TaskClientBinding Binding)>();
        var availableUsers = await LoadAvailableAutomationUsersAsync(
            candidates
                .Select(item => item.ResponsibleUserId)
                .Concat(new int?[]
                {
                    settings.CaseInactivityDefaultAssigneeUserId,
                    settings.CaseInactivityEscalationUserId,
                }),
            ct);
        var configuredDefaultAssignee = GetAvailableAutomationUser(
            availableUsers,
            settings.CaseInactivityDefaultAssigneeUserId);
        if (configuredDefaultAssignee is not null && vacationUserIds.Contains(configuredDefaultAssignee.Id))
        {
            configuredDefaultAssignee = null;
        }
        var escalationUser = GetAvailableAutomationUser(
            availableUsers,
            settings.CaseInactivityEscalationUserId);
        var assigneesByCaseId = candidates.ToDictionary(
            item => item.Id,
            item => BuildAutomationAssignee(
                item.ResponsibleUserId,
                availableUsers,
                configuredDefaultAssignee,
                access));
        var timeZonesByUserId = await CalendarTimeZoneHelper.ResolveUserTimeZonesAsync(
            _db,
            assigneesByCaseId.Values
                .Select(assignee => assignee.UserId ?? 0),
            ct);
        var candidateCaseIds = candidates
            .Select(item => item.Id)
            .ToArray();
        var activeTaskCaseIds = candidateCaseIds.Length == 0
            ? []
            : await _db.TaskJournalItems
                .AsNoTracking()
                .Where(task =>
                    task.ClientCaseId.HasValue &&
                    candidateCaseIds.Contains(task.ClientCaseId.Value) &&
                    ActiveTaskStatuses.Contains(task.Status))
                .Select(task => task.ClientCaseId!.Value)
                .Distinct()
                .ToHashSetAsync(ct);

        foreach (var item in candidates)
        {
            if (activeTaskCaseIds.Contains(item.Id))
            {
                continue;
            }

            var binding = BuildCaseBinding(item);
            if (binding.Error is not null)
            {
                continue;
            }

            var assignee = assigneesByCaseId[item.Id];
            var timeZone = assignee.UserId is int assigneeUserId && timeZonesByUserId.TryGetValue(assigneeUserId, out var resolvedTimeZone)
                ? resolvedTimeZone
                : CalendarTimeZoneHelper.ResolveTimeZone(null);
            var dueAt = BuildDefaultTaskDueAtUtc(now, timeZone);
            var entity = BuildAutomationTaskEntity(
                item,
                binding,
                access,
                assignee,
                settings,
                escalationUser,
                dueAt,
                now,
                item.LastTaskAt,
                item.LastTaskCommentAt,
                item.LastDocumentAt,
                item.LastCourtEventAt);
            AddTaskHistory(entity, access, "Задача создана автоматически из массового автоконтроля дел.");
            _db.TaskJournalItems.Add(entity);
            created.Add((entity, binding));
        }

        if (created.Count > 0)
        {
            await _db.SaveChangesAsync(ct);
            await _realtimePublisher.PublishTaskJournalChangedAsync(ct);
        }

        return Ok(new TaskJournalAutomationCreateResultDto
        {
            CreatedTasks = created.Select(item => Map(item.Entity, item.Binding)).ToList(),
            SkippedCount = candidates.Count - created.Count,
        });
    }

    [HttpGet("templates")]
    public async Task<ActionResult<IReadOnlyList<TaskJournalTemplateDto>>> GetTemplates(
        [FromQuery] string? search,
        [FromQuery] bool? active,
        [FromQuery] string? type,
        [FromQuery] string? priority,
        [FromQuery] string? bindingType,
        [FromQuery] int? assigneeUserId,
        CancellationToken ct)
    {
        var access = await GetTaskAccessAsync(ct);
        if (access is null)
        {
            return Unauthorized();
        }

        if (!access.IsAdmin && access.Permission?.CanView != true)
        {
            return Forbid();
        }

        var query = _db.TaskJournalTemplates
            .Include(template => template.Participants)
            .AsQueryable();

        if (active.HasValue)
        {
            query = query.Where(template => template.IsActive == active.Value);
        }

        if (!string.IsNullOrWhiteSpace(type) && !string.Equals(type, "all", StringComparison.OrdinalIgnoreCase))
        {
            var normalizedType = NormalizeEnumValue(type, AllowedTypes, string.Empty);
            if (!string.IsNullOrWhiteSpace(normalizedType))
            {
                query = query.Where(template => template.Type == normalizedType);
            }
        }

        if (!string.IsNullOrWhiteSpace(priority) && !string.Equals(priority, "all", StringComparison.OrdinalIgnoreCase))
        {
            var normalizedPriority = NormalizeEnumValue(priority, AllowedPriorities, string.Empty);
            if (!string.IsNullOrWhiteSpace(normalizedPriority))
            {
                query = query.Where(template => template.Priority == normalizedPriority);
            }
        }

        if (!string.IsNullOrWhiteSpace(bindingType) && !string.Equals(bindingType, "all", StringComparison.OrdinalIgnoreCase))
        {
            var normalizedBindingType = NormalizeEnumValue(bindingType, AllowedTemplateBindingTypes, string.Empty);
            if (!string.IsNullOrWhiteSpace(normalizedBindingType))
            {
                query = query.Where(template => template.BindingType == normalizedBindingType);
            }
        }

        if (assigneeUserId is > 0)
        {
            query = query.Where(template => template.AssigneeUserId == assigneeUserId.Value);
        }

        var normalizedSearch = NormalizeOptional(search);
        if (normalizedSearch is not null)
        {
            var lowered = normalizedSearch.ToLower();
            query = query.Where(template =>
                template.Name.ToLower().Contains(lowered)
                || template.Title.ToLower().Contains(lowered)
                || (template.Description != null && template.Description.ToLower().Contains(lowered))
                || (template.TaskDescription != null && template.TaskDescription.ToLower().Contains(lowered))
                || template.TagsJson.ToLower().Contains(lowered)
                || template.BindingKey.ToLower().Contains(lowered));
        }

        var templates = await query
            .OrderByDescending(template => template.IsActive)
            .ThenBy(template => template.Name)
            .ThenBy(template => template.Id)
            .Take(200)
            .ToListAsync(ct);

        return Ok(templates.Select(MapTemplate).ToList());
    }

    [HttpGet("templates/{id:int}")]
    public async Task<ActionResult<TaskJournalTemplateDto>> GetTemplate(int id, CancellationToken ct)
    {
        var access = await GetTaskAccessAsync(ct);
        if (access is null)
        {
            return Unauthorized();
        }

        if (!access.IsAdmin && access.Permission?.CanView != true)
        {
            return Forbid();
        }

        var template = await _db.TaskJournalTemplates
            .Include(item => item.Participants)
            .FirstOrDefaultAsync(item => item.Id == id, ct);

        return template is null ? NotFound() : Ok(MapTemplate(template));
    }

    [HttpPost("templates")]
    public async Task<ActionResult<TaskJournalTemplateDto>> CreateTemplate(
        [FromBody] UpsertTaskJournalTemplateRequest request,
        CancellationToken ct)
    {
        var access = await GetTaskAccessAsync(ct);
        if (access is null)
        {
            return Unauthorized();
        }

        if (!access.IsAdmin && access.Permission?.CanCreate != true)
        {
            return Forbid();
        }

        var validation = ValidateTemplateRequest(request);
        if (validation is not null)
        {
            return BadRequest(new { message = validation });
        }

        var assignee = await ResolveTemplateAssigneeAsync(request, ct);
        if (assignee.Error is not null)
        {
            return BadRequest(new { message = assignee.Error });
        }

        var participants = await ResolveTemplateParticipantsAsync(request, ct);
        if (participants.Error is not null)
        {
            return BadRequest(new { message = participants.Error });
        }

        var now = DateTime.UtcNow;
        var entity = new TaskJournalTemplate
        {
            Name = request.Name.Trim(),
            Description = NormalizeOptional(request.Description),
            Title = request.Title.Trim(),
            TaskDescription = NormalizeOptional(request.TaskDescription),
            Type = NormalizeEnumValue(request.Type, AllowedTypes, "task"),
            Priority = NormalizeEnumValue(request.Priority, AllowedPriorities, "normal"),
            PlannedDurationMinutes = NormalizeTaskDuration(request.PlannedDurationMinutes),
            DueOffsetMinutes = NormalizeTemplateDueOffsetMinutes(request.DueOffsetMinutes),
            AssigneeUserId = assignee.UserId,
            AssigneeName = assignee.Name,
            BindingType = NormalizeEnumValue(request.BindingType, AllowedTemplateBindingTypes, "none"),
            BindingKey = NormalizeTemplateBindingKey(request.BindingType, request.BindingKey),
            IsActive = request.IsActive,
            RemindersJson = SerializeTaskReminders(request.Reminders),
            ChannelsJson = SerializeList(request.Channels, AllowedChannels, ["inApp"]),
            TagsJson = SerializeFreeList(request.Tags),
            CreatedByUserId = access.UserId,
            CreatedByName = access.DisplayName,
            CreatedAt = now,
            UpdatedAt = now,
            Participants = participants.Items.Select(ToTemplateParticipantEntity).ToList(),
        };

        _db.TaskJournalTemplates.Add(entity);
        await _db.SaveChangesAsync(ct);
        return Created($"/api/tasks/templates/{entity.Id}", MapTemplate(entity));
    }

    [HttpPut("templates/{id:int}")]
    public async Task<ActionResult<TaskJournalTemplateDto>> UpdateTemplate(
        int id,
        [FromBody] UpsertTaskJournalTemplateRequest request,
        CancellationToken ct)
    {
        var access = await GetTaskAccessAsync(ct);
        if (access is null)
        {
            return Unauthorized();
        }

        if (!access.IsAdmin && access.Permission?.CanEdit != true)
        {
            return Forbid();
        }

        var entity = await _db.TaskJournalTemplates
            .Include(item => item.Participants)
            .FirstOrDefaultAsync(item => item.Id == id, ct);
        if (entity is null)
        {
            return NotFound();
        }

        var validation = ValidateTemplateRequest(request);
        if (validation is not null)
        {
            return BadRequest(new { message = validation });
        }

        var assignee = await ResolveTemplateAssigneeAsync(request, ct);
        if (assignee.Error is not null)
        {
            return BadRequest(new { message = assignee.Error });
        }

        var participants = await ResolveTemplateParticipantsAsync(request, ct);
        if (participants.Error is not null)
        {
            return BadRequest(new { message = participants.Error });
        }

        entity.Name = request.Name.Trim();
        entity.Description = NormalizeOptional(request.Description);
        entity.Title = request.Title.Trim();
        entity.TaskDescription = NormalizeOptional(request.TaskDescription);
        entity.Type = NormalizeEnumValue(request.Type, AllowedTypes, "task");
        entity.Priority = NormalizeEnumValue(request.Priority, AllowedPriorities, "normal");
        entity.PlannedDurationMinutes = NormalizeTaskDuration(request.PlannedDurationMinutes);
        entity.DueOffsetMinutes = NormalizeTemplateDueOffsetMinutes(request.DueOffsetMinutes);
        entity.AssigneeUserId = assignee.UserId;
        entity.AssigneeName = assignee.Name;
        entity.BindingType = NormalizeEnumValue(request.BindingType, AllowedTemplateBindingTypes, "none");
        entity.BindingKey = NormalizeTemplateBindingKey(request.BindingType, request.BindingKey);
        entity.IsActive = request.IsActive;
        entity.RemindersJson = SerializeTaskReminders(request.Reminders, entity.RemindersJson);
        entity.ChannelsJson = SerializeList(request.Channels, AllowedChannels, ["inApp"]);
        entity.TagsJson = SerializeFreeList(request.Tags);
        entity.UpdatedAt = DateTime.UtcNow;

        _db.TaskJournalTemplateParticipants.RemoveRange(entity.Participants);
        entity.Participants.Clear();
        foreach (var participant in participants.Items.Select(ToTemplateParticipantEntity))
        {
            entity.Participants.Add(participant);
        }

        await _db.SaveChangesAsync(ct);
        return Ok(MapTemplate(entity));
    }

    [HttpPatch("templates/{id:int}/active")]
    public async Task<ActionResult<TaskJournalTemplateDto>> UpdateTemplateActive(
        int id,
        [FromBody] UpdateTaskJournalTemplateActiveRequest request,
        CancellationToken ct)
    {
        var access = await GetTaskAccessAsync(ct);
        if (access is null)
        {
            return Unauthorized();
        }

        if (!access.IsAdmin && access.Permission?.CanEdit != true)
        {
            return Forbid();
        }

        var entity = await _db.TaskJournalTemplates
            .Include(item => item.Participants)
            .FirstOrDefaultAsync(item => item.Id == id, ct);
        if (entity is null)
        {
            return NotFound();
        }

        entity.IsActive = request.IsActive;
        entity.UpdatedAt = DateTime.UtcNow;
        await _db.SaveChangesAsync(ct);
        return Ok(MapTemplate(entity));
    }

    [HttpDelete("templates/{id:int}")]
    public async Task<IActionResult> DeleteTemplate(int id, CancellationToken ct)
    {
        var access = await GetTaskAccessAsync(ct);
        if (access is null)
        {
            return Unauthorized();
        }

        if (!access.IsAdmin && access.Permission?.CanDelete != true)
        {
            return Forbid();
        }

        var entity = await _db.TaskJournalTemplates.FirstOrDefaultAsync(item => item.Id == id, ct);
        if (entity is null)
        {
            return NotFound();
        }

        _db.TaskJournalTemplates.Remove(entity);
        await _db.SaveChangesAsync(ct);
        return NoContent();
    }

    [HttpGet("{id:int}")]
    public async Task<ActionResult<TaskJournalItemDto>> GetTask(int id, CancellationToken ct)
    {
        var access = await GetTaskReadAccessAsync(ct);
        if (access is null)
        {
            return Unauthorized();
        }

        if (!access.Visibility.IsAdmin && access.Permission?.CanView != true)
        {
            return Forbid();
        }

        var task = await ProjectTaskReadItems(_db.TaskJournalItems.ApplyTaskVisibility(access.Visibility, _db)
            .AsNoTracking()
            .Where(item => item.Id == id))
            .FirstOrDefaultAsync(ct);
        if (task is null) return NotFound();
        var completionPolicy = await GetCompletionApprovalPolicyAsync(ct);
        return Ok(Map(task, completionApprovalRequired: completionPolicy.Requires(CompletionAssigneeIds(task))));
    }

    [HttpGet("{id:int}/completion-route")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<ActionResult<TaskCompletionRouteDto>> GetCompletionRoute(int id, CancellationToken ct)
    {
        var access = await GetTaskAccessAsync(ct);
        if (access is null) return Unauthorized();
        if (!access.IsAdmin && access.Permission?.CanView != true) return Forbid();

        var task = await BuildVisibleTaskBaseQuery(access).AsNoTracking().Include(item => item.Participants)
            .FirstOrDefaultAsync(item => item.Id == id, ct);
        if (task is null) return NotFound();
        var settings = await GetTaskJournalSettingsAsync(ct);
        var required = IsCompletionApprovalRequired(settings, CompletionAssigneeIds(task));
        if (IsApprovalActiveStatus(task.Status))
            return Ok(await GetActiveApprovalRouteAsync(task, access, ct)
                with
            { CanCompleteWithoutApproval = await CanUseCompletionExceptionForTaskAsync(task, access, settings, ct) });
        if (!CanUpdateTaskStatus(task, access, settings, "onApproval")) return Forbid();
        if (task.Status is "approved" or "done" or "cancelled" || !required)
            return Ok(new TaskCompletionRouteDto(false, null, null, false, null));

        // Show the real first pending stage, not just the mandatory candidate.
        var route = await ResolveExistingApprovalRouteAsync(task, CompletionAssigneeIds(task), access, settings, new(), ct);
        var canComplete = await CanUseCompletionExceptionForTaskAsync(task, access, settings, ct);
        return Ok(new TaskCompletionRouteDto(true, route?.Next?.DisplayName,
            route?.Next is null ? null : route.Source, canComplete,
            route is null ? CompletionApprovalReviewerUnavailableMessage : route.Error, ReviewerUserId: route?.Next?.UserId));
    }

    [HttpPost("{id:int}/approval-recovery")]
    public async Task<ActionResult<TaskJournalItemDto>> ReturnForApprovalCorrection(
        int id, [FromBody] ReturnTaskForApprovalCorrectionRequest request, CancellationToken ct)
    {
        var access = await GetTaskAccessAsync(ct);
        if (access is null) return Unauthorized();
        if (!access.IsAdmin) return Forbid();
        var reason = NormalizeOptional(request.Reason);
        if (reason is null || reason.Length > 1000)
            return BadRequest(new { message = "Укажите причину возврата длиной до 1000 символов." });
        await using var lease = await TaskDeadlineRequestLease.TryAcquireAsync(_db, access.UserId, id, ct);
        if (lease is null) return StatusCode(423, new { message = "Задача или доступ сейчас изменяются. Повторите действие." });
        access = await GetTaskAccessAsync(ct);
        if (access?.IsAdmin != true) return Forbid();
        var task = await BuildVisibleTasksQuery(access).FirstOrDefaultAsync(item => item.Id == id, ct);
        if (task is null) return NotFound();
        if (!IsApprovalActiveStatus(task.Status) || !TryReadTaskVersion(request.ExpectedUpdatedAt, out var expected)
            || task.UpdatedAt?.Ticks != expected?.Ticks)
            return Conflict(new { message = "Задача изменилась. Обновите карточку." });
        var required = (await GetCompletionApprovalPolicyAsync(ct)).Requires(CompletionAssigneeIds(task));
        var route = await GetActiveApprovalRouteAsync(task, access, ct);
        if (!route.CanReturnForCorrection || route.BlockedParticipantId != request.ExpectedParticipantId)
            return Conflict(new { message = "Этап согласования изменился или снова доступен. Обновите карточку." });

        // This is an administrative return, never a decision on someone's behalf.
        // Keep the result, files, participant identities and prior responses for correction.
        var previousStatus = task.Status;
        var previousApprovalDueAt = task.ApprovalDueAt;
        task.Status = "inProgress";
        task.ApprovalDueAt = null;
        task.UpdatedAt = DateTime.UtcNow;
        AddTaskHistory(task, access, $"Задача возвращена в работу для исправления маршрута согласования. Причина: {reason}",
            new { kind = "approvalRecovery", previousStatus, previousApprovalDueAt, route.BlockedParticipantId, reason, actorUserId = access.UserId });
        await _db.SaveChangesAsync(ct);
        await lease.CommitAsync(ct);
        return Ok(Map(task, completionApprovalRequired: required));
    }

    [HttpGet("{id:int}/comments")]
    public async Task<ActionResult<IReadOnlyList<TaskJournalCommentDto>>> GetComments(int id, CancellationToken ct)
    {
        var access = await GetTaskAccessAsync(ct);
        if (access is null)
        {
            return Unauthorized();
        }

        if (!access.IsAdmin && access.Permission?.CanView != true)
        {
            return Forbid();
        }

        var exists = await BuildVisibleTasksQuery(access).AnyAsync(item => item.Id == id, ct);
        if (!exists)
        {
            return NotFound();
        }

        var comments = await _db.TaskJournalComments
            .AsNoTracking()
            .Where(item => item.TaskJournalItemId == id)
            .OrderByDescending(item => item.CreatedAt)
            .ThenByDescending(item => item.Id)
            .Take(200)
            .ToListAsync(ct);

        return Ok(comments.Select(MapComment).ToList());
    }

    [HttpPost("{id:int}/comments")]
    public async Task<ActionResult<TaskJournalCommentDto>> CreateComment(int id, [FromBody] CreateTaskJournalCommentRequest request, CancellationToken ct)
    {
        var access = await GetTaskAccessAsync(ct);
        if (access is null)
        {
            return Unauthorized();
        }

        if (!access.IsAdmin && access.Permission?.CanView != true)
        {
            return Forbid();
        }

        if (!await BuildVisibleTaskBaseQuery(access).AnyAsync(item => item.Id == id, ct)) return NotFound();

        // Both the first write and a retry must be authorized under the same task lock.
        await using var lease = await TaskDeadlineRequestLease.TryAcquireAsync(_db, access.UserId, id, ct);
        if (lease is null)
            return StatusCode(423, new { message = "Задача или доступ сейчас изменяются. Повторите отправку комментария." });
        var current = await _db.ResolveSectionAccessAsync(User, RolePermissionCatalog.Tasks, ct, requireApprovedUser: true);
        if (current is null || current.Visibility.UserId != access.UserId || current.Permission?.CanView != true)
            return Forbid();
        var entity = await _db.TaskJournalItems.AsNoTracking().ApplyTaskVisibility(current.Visibility, _db)
            .Include(item => item.Participants).SingleOrDefaultAsync(item => item.Id == id, ct);
        if (entity is null) return NotFound();
        if (!CanPostTaskComment(entity, current.Visibility, current.Permission.CanEdit)) return Forbid();

        var text = NormalizeOptional(request.Text);
        if (text is null)
        {
            return BadRequest(new { message = "Введите текст комментария." });
        }

        if (text.Length > 4000)
        {
            return BadRequest(new { message = "Комментарий не должен превышать 4000 символов." });
        }

        var metadata = "{}";
        if (request.ClientRequestId is Guid requestId)
        {
            if (requestId == Guid.Empty)
                return BadRequest(new { message = "Укажите корректный идентификатор отправки комментария." });

            // This marker belongs only to this endpoint. External calendar identifiers
            // have their own lifecycle. Look beyond the most recent 200 history rows.
            metadata = JsonSerializer.Serialize(new { commentRequestId = requestId });
            var previous = await _db.TaskJournalComments.AsNoTracking().SingleOrDefaultAsync(item =>
                item.TaskJournalItemId == id && item.AuthorUserId == access.UserId
                && item.Kind == "comment" && item.MetadataJson == metadata, ct);
            if (previous is not null)
            {
                if (previous.Text != text || previous.IsExternalCalendarVisible != request.IsExternalCalendarVisible)
                    return Conflict(new { message = "Этот идентификатор уже использован для другого комментария." });
                return Ok(MapComment(previous));
            }
        }

        var comment = CreateTaskComment(entity.Id, access, "comment", text, metadata);
        comment.IsExternalCalendarVisible = request.IsExternalCalendarVisible;
        comment.ExternalSource = request.IsExternalCalendarVisible ? "crm" : null;
        comment.ExternalAuthorTrust = request.IsExternalCalendarVisible ? "verified-crm-user" : null;
        var task = await _db.TaskJournalItems.FindAsync([id], ct);
        if (task is null) return NotFound();
        _db.TaskJournalComments.Add(comment);
        task.UpdatedAt = DateTime.UtcNow;
        await _db.SaveChangesAsync(ct);
        await lease.CommitAsync(ct);
        await _notificationService.NotifyTaskCommentAsync(entity, comment, ct);
        if (comment.IsExternalCalendarVisible)
        {
            await SafeSyncExternalCalendarTaskAsync(entity.Id, ct);
        }
        await _realtimePublisher.PublishTaskJournalChangedAsync(ct);

        return Created($"/api/tasks/{entity.Id}/comments/{comment.Id}", MapComment(comment));
    }

    [HttpPost("{id:int}/deadline-change-requests")]
    public async Task<ActionResult<TaskJournalCommentDto>> CreateDeadlineChangeRequest(
        int id,
        [FromBody] CreateTaskJournalDeadlineChangeRequest request,
        CancellationToken ct)
    {
        var access = await GetTaskAccessAsync(ct);
        if (access is null)
        {
            return User.GetUserId().HasValue ? Forbid() : Unauthorized();
        }

        if (!access.IsAdmin && access.Permission?.CanView != true)
        {
            return Forbid();
        }

        if (!await BuildVisibleTasksQuery(access).AnyAsync(item => item.Id == id, ct)) return NotFound();
        await using var requestLease = await TaskDeadlineRequestLease.TryAcquireAsync(_db, access.UserId, id, ct);
        if (requestLease is null) return StatusCode(423, new { message = "Задача сейчас изменяется. Повторите запрос переноса срока." });
        access = await GetTaskAccessAsync(ct);
        if (access is null) return User.GetUserId().HasValue ? Forbid() : Unauthorized();
        if (!access.IsAdmin && access.Permission?.CanView != true) return Forbid();

        var entity = await BuildVisibleTasksQuery(access).FirstOrDefaultAsync(item => item.Id == id, ct);
        if (entity is null)
        {
            return NotFound();
        }

        var settings = await GetTaskJournalSettingsAsync(ct);
        if (!settings.AllowExecutorDeadlineChangeRequests)
        {
            return BadRequest(new { message = "Запрос переноса срока отключен в настройках журнала задач." });
        }

        var policy = CreateDeadlinePolicy(settings);
        var restricted = policy.AppliesTo(access.UserId);
        if (!IsTaskExecutor(entity, access.UserId) || (!restricted && IsTaskAuthor(entity, access.UserId)))
        {
            return Forbid();
        }

        if (NormalizeOptional(entity.Status)?.ToLowerInvariant() is "done" or "cancelled")
        {
            return Conflict(new { message = "Задача уже завершена или отменена." });
        }

        if (request.RequestedDueAt == default)
        {
            return BadRequest(new { message = "Укажите новый срок задачи." });
        }

        var reason = NormalizeOptional(request.Reason);
        if (reason is null)
        {
            return BadRequest(new { message = "Введите причину переноса срока задачи." });
        }

        if (reason.Length > 1000)
        {
            return BadRequest(new { message = "Причина переноса не должна превышать 1000 символов." });
        }

        var requestedDueAt = NormalizeUtcInstant(request.RequestedDueAt);
        var independent = policy.RequiresIndependentReviewer(entity, access.UserId);
        if (independent && requestedDueAt == entity.DueAt)
            return BadRequest(new { message = "Предложенный срок совпадает с текущим." });
        var reviewer = independent ? await policy.ResolveReviewerAsync(_db, entity, ct, access.UserId) : null;
        if (independent && reviewer is null)
            return BadRequest(new { message = TaskDeadlinePolicy.ReviewerUnavailableMessage });
        var hasPendingDeadlineChangeRequest = await _db.TaskJournalDeadlineChangeRequests
            .AnyAsync(item => item.TaskJournalItemId == entity.Id && item.Status == "pending", ct);
        if (hasPendingDeadlineChangeRequest)
        {
            return BadRequest(new { message = "По этой задаче уже есть активный запрос переноса срока." });
        }

        var commentText = BuildDeadlineChangeRequestText(entity, access.DisplayName, requestedDueAt, reason);
        var comment = CreateTaskComment(
            entity.Id,
            access,
            "system",
            commentText,
            JsonSerializer.Serialize(new
            {
                type = "deadlineChangeRequest",
                requiresIndependentReviewer = independent,
                requestedDueAt = ToIso(requestedDueAt),
                reason,
            }, JsonOptions));

        var deadlineRequest = new TaskJournalDeadlineChangeRequest
        {
            TaskJournalItemId = entity.Id,
            RequestedByUserId = access.UserId,
            RequestedByName = access.DisplayName,
            ReviewerUserId = reviewer?.Id ?? entity.AuthorUserId,
            ReviewerName = reviewer?.Name ?? entity.AuthorName,
            ReviewerDispatchPending = independent,
            CurrentDueAt = entity.DueAt,
            RequestedDueAt = requestedDueAt,
            Reason = reason,
            Status = "pending",
            CreatedComment = comment,
            CreatedAt = DateTime.UtcNow,
        };

        _db.TaskJournalComments.Add(comment);
        _db.TaskJournalDeadlineChangeRequests.Add(deadlineRequest);
        entity.UpdatedAt = DateTime.UtcNow;
        await _db.SaveChangesAsync(ct);
        await requestLease.CommitAsync(ct);
        if (independent)
        {
            var dispatch = new TaskDeadlineReviewerDispatchProcessor(_db, _notificationService, logger: _reviewerDispatchLogger);
            await dispatch.ProcessAsync(deadlineRequest.Id, ct);
        }
        else
        {
            await _notificationService.NotifyTaskDeadlineChangeRequestedAsync(entity, deadlineRequest, ct);
        }
        await _realtimePublisher.PublishTaskJournalChangedAsync(ct);

        return Created($"/api/tasks/{entity.Id}/comments/{comment.Id}", MapComment(comment));
    }

    [HttpGet("{id:int}/deadline-change-requests")]
    public async Task<ActionResult<IReadOnlyList<TaskJournalDeadlineChangeRequestDto>>> GetDeadlineChangeRequests(int id, CancellationToken ct)
    {
        var access = await GetTaskAccessAsync(ct);
        if (access is null)
        {
            return Unauthorized();
        }

        if (!access.IsAdmin && access.Permission?.CanView != true)
        {
            return Forbid();
        }

        var actual = await BuildVisibleTaskBaseQuery(access).Where(item => item.Id == id)
            .Select(item => (DateTime?)item.DueAt).SingleOrDefaultAsync(ct);
        if (actual is null) return NotFound();

        var requests = await _db.TaskJournalDeadlineChangeRequests
            .AsNoTracking().Include(item => item.CreatedComment)
            .Where(item => item.TaskJournalItemId == id)
            .OrderBy(item => item.Status == "pending" ? 0 : 1)
            .ThenByDescending(item => item.CreatedAt)
            .ThenByDescending(item => item.Id)
            .ToListAsync(ct);

        var details = await ReadDeadlineListAsync(requests, actual.Value, access, ct);
        return details is null ? NotFound() : Ok(details);
    }

    [HttpGet("{id:int}/deadline-change-requests/{requestId:int}")]
    public async Task<ActionResult<TaskJournalDeadlineChangeRequestDto>> GetDeadlineChangeRequest(
        int id,
        int requestId,
        CancellationToken ct)
    {
        var access = await GetTaskAccessAsync(ct);
        if (access is null)
        {
            return Unauthorized();
        }

        if (!access.IsAdmin && access.Permission?.CanView != true)
        {
            return Forbid();
        }

        var visibleTasks = BuildVisibleTaskBaseQuery(access);
        var request = await _db.TaskJournalDeadlineChangeRequests
            .AsNoTracking().Include(item => item.CreatedComment)
            .Where(item => item.Id == requestId
                && item.TaskJournalItemId == id
                && visibleTasks.Any(task => task.Id == item.TaskJournalItemId))
            .Select(item => new { Request = item, ActualDueAt = item.TaskJournalItem.DueAt })
            .FirstOrDefaultAsync(ct);

        if (request is null) return NotFound();
        return await ReadDeadlineDetailsAsync(request.Request, request.ActualDueAt, access, ct);
    }

    private async Task<bool> IsApprovedDeadlineAdminAsync(TaskAccess access, CancellationToken ct)
        => access.IsAdmin && (await TaskDeadlinePolicy.ResolveTaskAccessAsync(_db, access.UserId, ct))?.Visibility.IsAdmin == true;

    // Retire only orphaned requests whose exact requested date is already in effect.
    [HttpPost("{id:int}/deadline-change-requests/{requestId:int}/supersede")]
    public async Task<ActionResult<TaskJournalDeadlineChangeRequestDto>> SupersedeAppliedDeadlineRequest(
        int id, int requestId, CancellationToken ct)
    {
        var access = await GetTaskAccessAsync(ct);
        if (access is null) return Unauthorized();
        if (!access.IsAdmin) return Forbid();
        if (!await BuildVisibleTaskBaseQuery(access).AnyAsync(item => item.Id == id, ct)) return NotFound();

        await using var lease = await TaskDeadlineRequestLease.TryAcquireAsync(_db, access.UserId, id, ct);
        if (lease is null) return StatusCode(423, new { message = "Задача изменяется. Повторите действие." });
        access = await GetTaskAccessAsync(ct);
        if (access is null || !await IsApprovedDeadlineAdminAsync(access, ct)) return Forbid();
        var task = await BuildVisibleTaskBaseQuery(access).AsNoTracking().Include(item => item.Participants)
            .SingleOrDefaultAsync(item => item.Id == id, ct);
        if (task is null) return NotFound();
        var pending = await _db.TaskJournalDeadlineChangeRequests.Include(item => item.CreatedComment)
            .SingleOrDefaultAsync(item => item.Id == requestId && item.TaskJournalItemId == id, ct);
        if (pending is null) return NotFound();
        // A stale tracked entity must not undo a concurrent assignment or decision.
        await _db.Entry(pending).ReloadAsync(ct);
        if (_db.Entry(pending).State == EntityState.Detached || pending.TaskJournalItemId != id
            || !IsAppliedOrphan(pending, task.DueAt))
            return Conflict(new { message = "Состояние запроса изменилось. Обновите задачу." });
        var policy = await TaskDeadlinePolicy.ReadAsync(_db, ct);
        if (await policy.ResolveReviewerAsync(_db, task, ct, pending.RequestedByUserId) is not null)
            return Conflict(new { message = "У запроса появился согласующий. Обновите задачу." });

        MarkDeadlineRequestSuperseded(pending, DateTime.UtcNow);
        _db.TaskJournalComments.Add(CreateTaskComment(id, access, "system",
            $"Запрос №{pending.Id} снят как устаревший. Запрошенный срок уже установлен. Срок задачи не менялся, решение по запросу не принималось.",
            JsonSerializer.Serialize(new
            {
                type = "deadlineChangeSuperseded",
                deadlineChangeRequestId = requestId,
                actorUserId = access.UserId,
                previousDueAt = ToIso(pending.CurrentDueAt),
                currentDueAt = ToIso(task.DueAt),
                requestedDueAt = ToIso(pending.RequestedDueAt)
            }, JsonOptions)));
        try { await _db.SaveChangesAsync(ct); }
        catch (DbUpdateConcurrencyException)
        {
            return Conflict(new { message = "Запрос переноса срока уже обработан. Обновите задачу." });
        }
        await lease.CommitAsync(ct);
        await _realtimePublisher.PublishTaskJournalChangedAsync(ct);
        return await ReadDeadlineDetailsAsync(pending, task.DueAt, access, ct);
    }

    private static bool IsAppliedOrphan(TaskJournalDeadlineChangeRequest request, DateTime actual)
        => request.Status == "pending" && request.ReviewerUserId is null
            && request.DecidedAt is null && request.DecidedByUserId is null && request.DecisionDueAt is null
            && request.DecisionCommentId is null && request.DecisionComment is null
            && request.CurrentDueAt != actual && request.RequestedDueAt == actual
            && request.CreatedComment is { Kind: "system" } comment && comment.TaskJournalItemId == request.TaskJournalItemId
            && comment.MetadataJson.Contains(TaskDeadlinePolicy.IndependentReviewerMarker, StringComparison.Ordinal);

    private async Task<ActionResult<TaskJournalDeadlineChangeRequestDto>> ReadDeadlineDetailsAsync(
        TaskJournalDeadlineChangeRequest request, DateTime actual, TaskAccess access, CancellationToken ct)
    {
        var details = await ReadDeadlineListAsync([request], actual, access, ct);
        return details is null ? NotFound() : Ok(details.Single());
    }

    private async Task<List<TaskJournalDeadlineChangeRequestDto>?> ReadDeadlineListAsync(
        IReadOnlyList<TaskJournalDeadlineChangeRequest> requests, DateTime actual, TaskAccess access, CancellationToken ct)
    {
        // A notification can outlive a change of assignees, access or policy. Resolve the
        // current route for pending requests without changing their stored assignments or history.
        var pending = requests.FirstOrDefault(item => item.Status == "pending");
        var policy = pending is null ? null : await TaskDeadlinePolicy.ReadAsync(_db, ct);
        var task = pending is null ? null : await BuildVisibleTaskBaseQuery(access).AsNoTracking().Include(item => item.Participants)
            .SingleOrDefaultAsync(item => item.Id == pending.TaskJournalItemId, ct);
        // The task may no longer be visible between the initial read and the route lookup.
        // Return the same result as a missing task instead of inventing a reviewer requirement.
        if (pending is not null && task is null) return null;
        var details = requests.Select(request => request.Status == "pending"
            ? MapDeadlineChangeRequest(request, task, policy, access.IsAdmin ? access.UserId : null)
            : MapDeadlineChangeRequest(request)).ToList();
        foreach (var item in details) item.ActualDueAt = ToIso(actual);
        if (policy is null) return details;
        var active = details.Where(item => item.Status == "pending" && item.RequiresIndependentReviewer).ToArray();
        foreach (var item in active)
        {
            item.ReviewerUserId = null;
            item.ReviewerName = string.Empty;
        }
        if (task is null || task.DueAt != actual || active.Length == 0) return details;

        var routes = await policy.ResolveReviewersAsync(_db,
            active.Select(item => (item.Id, task, item.RequestedByUserId)).ToArray(), ct);
        var originals = requests.ToDictionary(item => item.Id);
        bool? admin = null;
        foreach (var item in active)
        {
            if (routes.TryGetValue(item.Id, out var reviewer))
            {
                item.ReviewerUserId = reviewer.Id;
                item.ReviewerName = reviewer.Name;
            }
            else if (IsAppliedOrphan(originals[item.Id], actual))
            {
                admin ??= await IsApprovedDeadlineAdminAsync(access, ct);
                item.CanSupersedeAppliedRequest = admin.Value;
            }
        }
        return details;
    }

    [HttpPost("{id:int}/deadline-change-requests/{requestId:int}/approve")]
    public async Task<ActionResult<TaskJournalItemDto>> ApproveDeadlineChangeRequest(
        int id,
        int requestId,
        [FromBody] ApproveTaskJournalDeadlineChangeRequest request,
        CancellationToken ct)
    {
        var access = await GetTaskAccessAsync(ct);
        if (access is null)
        {
            return Unauthorized();
        }

        if (!access.IsAdmin && access.Permission?.CanView != true)
        {
            return Forbid();
        }

        var deadlinePolicy = await TaskDeadlinePolicy.ReadAsync(_db, ct);
        var protectedRequest = await _db.TaskJournalDeadlineChangeRequests.AsNoTracking().AnyAsync(item =>
            item.Id == requestId && item.TaskJournalItemId == id && item.CreatedComment != null &&
            item.CreatedComment.MetadataJson.Contains(TaskDeadlinePolicy.IndependentReviewerMarker), ct);
        var lockDecision = deadlinePolicy.Restrict || protectedRequest;
        if (lockDecision && !await BuildVisibleTaskBaseQuery(access).AnyAsync(item => item.Id == id, ct))
            return NotFound();
        await using var decisionLease = lockDecision
            ? await TaskDeadlineRequestLease.TryAcquireAsync(_db, access.UserId, id, ct)
            : null;
        if (lockDecision)
        {
            if (decisionLease is null)
                return StatusCode(423, new { message = "Задача изменяется. Повторите решение по переносу." });
            access = await GetTaskAccessAsync(ct);
            if (access is null || (!access.IsAdmin && access.Permission?.CanView != true)) return Forbid();
            deadlinePolicy = await TaskDeadlinePolicy.ReadAsync(_db, ct);
        }

        var entity = await BuildVisibleTasksQuery(access).FirstOrDefaultAsync(item => item.Id == id, ct);
        if (entity is null)
        {
            return NotFound(new { message = "Задача удалена или больше недоступна. Запрос переноса срока закрыт." });
        }

        var deadlineRequest = await _db.TaskJournalDeadlineChangeRequests
            .FirstOrDefaultAsync(item => item.Id == requestId && item.TaskJournalItemId == entity.Id, ct);
        if (deadlineRequest is null)
        {
            return NotFound(new { message = "Запрос переноса срока уже закрыт или больше недоступен." });
        }

        if (!string.Equals(deadlineRequest.Status, "pending", StringComparison.OrdinalIgnoreCase))
        {
            return BadRequest(new { message = "Запрос переноса срока уже обработан." });
        }

        var independent = protectedRequest || deadlinePolicy.RequiresIndependentReviewer(
            entity, deadlineRequest.RequestedByUserId, access.IsAdmin ? access.UserId : null);
        TaskDeadlinePolicy.Reviewer? reviewer = null;
        if (independent)
        {
            reviewer = await deadlinePolicy.ResolveReviewerAsync(_db, entity, ct, deadlineRequest.RequestedByUserId);
            if (reviewer is null)
                return BadRequest(new { message = TaskDeadlinePolicy.ReviewerUnavailableMessage });
            if (reviewer.Id != access.UserId) return Forbid();
        }
        else if (!access.IsAdmin && !IsTaskAuthor(entity, access.UserId))
        {
            return Forbid();
        }

        if (request.ApprovedDueAt == default)
        {
            return BadRequest(new { message = "Укажите новый срок задачи." });
        }

        if (independent && entity.DueAt != deadlineRequest.CurrentDueAt)
            return Conflict(new { message = TaskDeadlinePolicy.StaleMessage + " Отклоните прежний запрос и предложите срок заново." });
        var approvedDueAt = NormalizeUtcInstant(request.ApprovedDueAt);
        var decisionComment = NormalizeOptional(request.Comment);
        if (decisionComment is not null && decisionComment.Length > 1000)
        {
            return BadRequest(new { message = "Комментарий решения не должен превышать 1000 символов." });
        }

        if (!independent && TaskDeadlinePolicy.HasReassignedReviewer(deadlineRequest, entity.AuthorUserId))
            reviewer = TaskDeadlinePolicy.AuthorReviewer(entity);
        if (reviewer is not null) RecordDeadlineReviewer(deadlineRequest, reviewer);
        var previousDueAt = entity.DueAt;
        var decidedAt = DateTime.UtcNow;
        entity.DueAt = approvedDueAt;
        entity.UpdatedAt = decidedAt;

        var decisionHistory = CreateTaskComment(
            entity.Id,
            access,
            "system",
            BuildDeadlineChangeApprovalText(access.DisplayName, previousDueAt, approvedDueAt, decisionComment),
            JsonSerializer.Serialize(new
            {
                type = "deadlineChangeApproved",
                deadlineChangeRequestId = deadlineRequest.Id,
                requestedByUserId = deadlineRequest.RequestedByUserId,
                requestedByName = deadlineRequest.RequestedByName,
                reviewerUserId = deadlineRequest.ReviewerUserId,
                reviewerName = deadlineRequest.ReviewerName,
                previousDueAt = ToIso(previousDueAt),
                requestedDueAt = ToIso(deadlineRequest.RequestedDueAt),
                approvedDueAt = ToIso(approvedDueAt),
                decisionComment,
                decidedAt = ToIso(decidedAt),
            }, JsonOptions));
        _db.TaskJournalComments.Add(decisionHistory);

        deadlineRequest.Status = "approved";
        deadlineRequest.DecisionDueAt = approvedDueAt;
        deadlineRequest.DecisionComment = decisionComment;
        deadlineRequest.DecidedByUserId = access.UserId;
        deadlineRequest.DecidedByName = access.DisplayName;
        deadlineRequest.DecidedAt = decidedAt;
        deadlineRequest.DecisionCommentEntry = decisionHistory;
        deadlineRequest.UpdatedAt = decidedAt;

        try { await _db.SaveChangesAsync(ct); }
        catch (DbUpdateConcurrencyException)
        {
            return Conflict(new { message = "Запрос переноса срока уже обработан. Обновите задачу." });
        }
        if (decisionLease is not null) await decisionLease.CommitAsync(ct);
        await _notificationService.NotifyTaskDeadlineChangeApprovedAsync(entity, deadlineRequest, ct);
        await NotifyTaskScheduleConflictIfNeededAsync(entity, access, ct);
        await SafeSyncExternalCalendarTaskAsync(entity.Id, ct);
        await _realtimePublisher.PublishTaskJournalChangedAsync(ct);

        return Ok(Map(entity));
    }

    [HttpPost("{id:int}/deadline-change-requests/{requestId:int}/reject")]
    public async Task<ActionResult<TaskJournalItemDto>> RejectDeadlineChangeRequest(
        int id,
        int requestId,
        [FromBody] RejectTaskJournalDeadlineChangeRequest request,
        CancellationToken ct)
    {
        var access = await GetTaskAccessAsync(ct);
        if (access is null)
        {
            return Unauthorized();
        }

        if (!access.IsAdmin && access.Permission?.CanView != true)
        {
            return Forbid();
        }

        var deadlinePolicy = await TaskDeadlinePolicy.ReadAsync(_db, ct);
        var protectedRequest = await _db.TaskJournalDeadlineChangeRequests.AsNoTracking().AnyAsync(item =>
            item.Id == requestId && item.TaskJournalItemId == id && item.CreatedComment != null &&
            item.CreatedComment.MetadataJson.Contains(TaskDeadlinePolicy.IndependentReviewerMarker), ct);
        var lockDecision = deadlinePolicy.Restrict || protectedRequest;
        if (lockDecision && !await BuildVisibleTaskBaseQuery(access).AnyAsync(item => item.Id == id, ct))
            return NotFound();
        await using var decisionLease = lockDecision
            ? await TaskDeadlineRequestLease.TryAcquireAsync(_db, access.UserId, id, ct)
            : null;
        if (lockDecision)
        {
            if (decisionLease is null)
                return StatusCode(423, new { message = "Задача изменяется. Повторите решение по переносу." });
            access = await GetTaskAccessAsync(ct);
            if (access is null || (!access.IsAdmin && access.Permission?.CanView != true)) return Forbid();
            deadlinePolicy = await TaskDeadlinePolicy.ReadAsync(_db, ct);
        }

        var entity = await BuildVisibleTasksQuery(access).FirstOrDefaultAsync(item => item.Id == id, ct);
        if (entity is null)
        {
            return NotFound(new { message = "Задача удалена или больше недоступна. Запрос переноса срока закрыт." });
        }

        var deadlineRequest = await _db.TaskJournalDeadlineChangeRequests
            .FirstOrDefaultAsync(item => item.Id == requestId && item.TaskJournalItemId == entity.Id, ct);
        if (deadlineRequest is null)
        {
            return NotFound(new { message = "Запрос переноса срока уже закрыт или больше недоступен." });
        }

        if (!string.Equals(deadlineRequest.Status, "pending", StringComparison.OrdinalIgnoreCase))
        {
            return BadRequest(new { message = "Запрос переноса срока уже обработан." });
        }

        var independent = protectedRequest || deadlinePolicy.RequiresIndependentReviewer(
            entity, deadlineRequest.RequestedByUserId, access.IsAdmin ? access.UserId : null);
        TaskDeadlinePolicy.Reviewer? reviewer = null;
        if (independent)
        {
            reviewer = await deadlinePolicy.ResolveReviewerAsync(_db, entity, ct, deadlineRequest.RequestedByUserId);
            if (reviewer is null)
                return BadRequest(new { message = TaskDeadlinePolicy.ReviewerUnavailableMessage });
            if (reviewer.Id != access.UserId) return Forbid();
        }
        else if (!access.IsAdmin && !IsTaskAuthor(entity, access.UserId))
        {
            return Forbid();
        }

        var decisionComment = NormalizeOptional(request.Comment);
        if (decisionComment is null)
        {
            return BadRequest(new { message = "Укажите причину отказа в переносе срока." });
        }

        if (decisionComment.Length > 1000)
        {
            return BadRequest(new { message = "Комментарий решения не должен превышать 1000 символов." });
        }

        if (!independent && TaskDeadlinePolicy.HasReassignedReviewer(deadlineRequest, entity.AuthorUserId))
            reviewer = TaskDeadlinePolicy.AuthorReviewer(entity);
        if (reviewer is not null) RecordDeadlineReviewer(deadlineRequest, reviewer);
        var decidedAt = DateTime.UtcNow;
        entity.UpdatedAt = decidedAt;

        var decisionHistory = CreateTaskComment(
            entity.Id,
            access,
            "system",
            BuildDeadlineChangeRejectionText(access.DisplayName, deadlineRequest.RequestedDueAt, decisionComment),
            JsonSerializer.Serialize(new
            {
                type = "deadlineChangeRejected",
                deadlineChangeRequestId = deadlineRequest.Id,
                requestedByUserId = deadlineRequest.RequestedByUserId,
                requestedByName = deadlineRequest.RequestedByName,
                reviewerUserId = deadlineRequest.ReviewerUserId,
                reviewerName = deadlineRequest.ReviewerName,
                currentDueAt = ToIso(entity.DueAt),
                requestedDueAt = ToIso(deadlineRequest.RequestedDueAt),
                decisionComment,
                decidedAt = ToIso(decidedAt),
            }, JsonOptions));
        _db.TaskJournalComments.Add(decisionHistory);

        deadlineRequest.Status = "rejected";
        deadlineRequest.DecisionComment = decisionComment;
        deadlineRequest.DecidedByUserId = access.UserId;
        deadlineRequest.DecidedByName = access.DisplayName;
        deadlineRequest.DecidedAt = decidedAt;
        deadlineRequest.DecisionCommentEntry = decisionHistory;
        deadlineRequest.UpdatedAt = decidedAt;

        try { await _db.SaveChangesAsync(ct); }
        catch (DbUpdateConcurrencyException)
        {
            return Conflict(new { message = "Запрос переноса срока уже обработан. Обновите задачу." });
        }
        if (decisionLease is not null) await decisionLease.CommitAsync(ct);
        await _notificationService.NotifyTaskDeadlineChangeRejectedAsync(entity, deadlineRequest, ct);
        if (independent) await SafeSyncExternalCalendarTaskAsync(entity.Id, ct);
        await _realtimePublisher.PublishTaskJournalChangedAsync(ct);

        return Ok(Map(entity));
    }

    [HttpGet("{id:int}/files")]
    public async Task<ActionResult<IReadOnlyList<TaskJournalFileDto>>> GetFiles(
        int id,
        CancellationToken ct,
        [FromQuery] bool latestOnly = false)
    {
        var access = await GetTaskAccessAsync(ct);
        if (access is null)
        {
            return Unauthorized();
        }

        if (!access.IsAdmin && access.Permission?.CanView != true)
        {
            return Forbid();
        }

        var task = await BuildVisibleTasksQuery(access)
            .AsNoTracking()
            .FirstOrDefaultAsync(item => item.Id == id, ct);
        if (task is null)
        {
            return NotFound();
        }

        var filesQuery = _db.TaskJournalFiles
            .AsNoTracking()
            .Where(item => item.TaskJournalItemId == id);

        List<TaskJournalFile> files;
        if (!latestOnly)
        {
            var storedFiles = await filesQuery
                .OrderBy(item => item.OriginalFileName)
                .ThenByDescending(item => item.Version)
                .ThenByDescending(item => item.Id)
                .ToListAsync(ct);
            files = storedFiles
                .Where(IsTaskFileAvailable)
                .ToList();
        }
        else
        {
            var latestCandidates = await filesQuery
                .Where(item => !_db.TaskJournalFiles.Any(other =>
                    other.TaskJournalItemId == item.TaskJournalItemId
                    && other.DocumentKey == item.DocumentKey
                    && other.Version > item.Version))
                .ToListAsync(ct);

            files = [];
            var missingDocumentKeys = new HashSet<string>(StringComparer.Ordinal);
            foreach (var candidate in latestCandidates)
            {
                if (IsTaskFileAvailable(candidate))
                {
                    files.Add(candidate);
                }
                else
                {
                    missingDocumentKeys.Add(candidate.DocumentKey);
                }
            }

            if (missingDocumentKeys.Count > 0)
            {
                var missingKeys = missingDocumentKeys.ToArray();
                var latestCandidateIds = latestCandidates.Select(item => item.Id).ToArray();
                var fallbackCandidates = await filesQuery
                    .Where(item => missingKeys.Contains(item.DocumentKey)
                        && !latestCandidateIds.Contains(item.Id))
                    .OrderBy(item => item.DocumentKey)
                    .ThenByDescending(item => item.Version)
                    .ThenByDescending(item => item.Id)
                    .ToListAsync(ct);

                var resolvedDocumentKeys = new HashSet<string>(
                    files.Select(item => item.DocumentKey),
                    StringComparer.Ordinal);
                foreach (var candidate in fallbackCandidates)
                {
                    if (!resolvedDocumentKeys.Contains(candidate.DocumentKey)
                        && IsTaskFileAvailable(candidate))
                    {
                        files.Add(candidate);
                        resolvedDocumentKeys.Add(candidate.DocumentKey);
                    }
                }
            }

            files = files
                .OrderBy(item => item.OriginalFileName)
                .ThenByDescending(item => item.Version)
                .ThenByDescending(item => item.Id)
                .ToList();
        }

        var caseDocumentIds = await ResolveTaskCaseDocumentIdsAsync(task.ClientCaseId, files, ct);
        return Ok(MapFiles(files, caseDocumentIds));
    }

    [HttpGet("{id:int}/files/uploads")]
    public async Task<ActionResult<IReadOnlyList<TaskFileUploadState>>> GetFileUploads(int id, CancellationToken ct,
        [FromQuery] Guid[]? uploadKeys = null, [FromQuery] bool pendingOnly = false, [FromQuery] int page = 1,
        [FromQuery] bool includePageInfo = false, [FromQuery] Guid? after = null)
    {
        Response.Headers.CacheControl = "no-store";
        if (page is < 1 or > 10000 || uploadKeys is { Length: > 50 } || uploadKeys?.Contains(Guid.Empty) == true)
            return BadRequest(new { message = "Некорректные параметры просмотра загрузок." });
        if (!int.TryParse(User.FindFirstValue(ClaimTypes.NameIdentifier), out var actorId) || actorId <= 0) return Unauthorized();
        if (_taskFileUploadStatusReader is null) return StatusCode(503);
        if (includePageInfo)
        {
            if (!pendingOnly || page != 1 || uploadKeys is { Length: > 0 } || after == Guid.Empty)
                return BadRequest(new { message = "Некорректные параметры просмотра загрузок." });
            try
            {
                var result = await _taskFileUploadStatusReader.ListPageAsync(id, actorId, ct, after);
                return result is null ? Forbid() : Ok(result);
            }
            catch (ArgumentException)
            {
                return BadRequest(new { message = "Позиция в списке загрузок больше не доступна. Обновите загрузки." });
            }
        }
        if (after.HasValue) return BadRequest(new { message = "Некорректные параметры просмотра загрузок." });
        var states = await _taskFileUploadStatusReader.ListAsync(id, actorId, ct,
            uploadKeys is { Length: > 0 } ? uploadKeys : null, pendingOnly, page);
        return states is null ? Forbid() : Ok(states);
    }

    [HttpPost("{id:int}/files")]
    [RequestSizeLimit(MaxTaskFileBytes)]
    public async Task<ActionResult<TaskJournalFileDto>> UploadFile(
        int id,
        [FromForm] IFormFile? file,
        [FromForm] string? documentKey,
        CancellationToken ct)
    {
        var access = await GetTaskAccessAsync(ct);
        if (access is null)
        {
            return Unauthorized();
        }

        if (!access.IsAdmin && access.Permission?.CanView != true)
        {
            return Forbid();
        }

        var entity = await BuildVisibleTaskBaseQuery(access)
            .Include(task => task.Participants)
            .FirstOrDefaultAsync(item => item.Id == id, ct);
        if (entity is null)
        {
            return NotFound();
        }

        if (!CanPostTaskComment(entity, access))
        {
            return Forbid();
        }

        var settings = await GetTaskJournalSettingsAsync(ct);
        if (!CanUploadTaskFile(entity, access, settings))
        {
            return Forbid();
        }

        var uploadError = UploadValidationHelper.ValidateRequiredFile(
            file,
            "Выберите файл для загрузки.",
            MaxTaskFileBytes,
            "Файл не должен превышать 25 МБ.");
        if (uploadError is not null)
        {
            return BadRequest(new { message = uploadError.Message });
        }
        var uploadFile = file!;

        var normalizedDocumentKey = NormalizeDocumentKey(documentKey);
        if (documentKey is not null && normalizedDocumentKey is null)
        {
            return BadRequest(new { message = "Некорректный ключ документа." });
        }

        if (_managedTaskUploads?.Enabled == true)
        {
            var uploadHeader = Request.Headers["X-Upload-Key"];
            var uploadKey = Guid.NewGuid();
            if (uploadHeader.Count > 0 && (uploadHeader.Count != 1 || !Guid.TryParse(uploadHeader[0], out uploadKey) || uploadKey == Guid.Empty))
                return BadRequest(new { message = "Некорректный идентификатор загрузки." });
            async Task<bool> AuthorizePublication(CancellationToken token)
            {
                return await _taskFilePublicationAuthorization.CanPublishAsync(access.UserId, id, token);
            }
            var managed = await _managedTaskUploads.UploadAsync(new(id, access.UserId, access.DisplayName, uploadKey,
                uploadFile, SanitizeFileName(uploadFile.FileName), normalizedDocumentKey, AuthorizePublication), ct);
            if (managed.Status == "uploaded" && managed.FileId.HasValue)
            {
                var savedFile = await _db.TaskJournalFiles.AsNoTracking()
                    .SingleOrDefaultAsync(f => f.Id == managed.FileId && f.TaskJournalItemId == id, ct);
                if (savedFile is null) return NotFound();
                var latest = !await _db.TaskJournalFiles.AsNoTracking().AnyAsync(f => f.TaskJournalItemId == id
                    && f.DocumentKey == savedFile.DocumentKey && f.Version > savedFile.Version, ct);
                await _realtimePublisher.PublishTaskJournalChangedAsync(ct);
                return Created($"/api/tasks/{id}/files/{savedFile.Id}", MapFile(savedFile, latest, managed.CaseFileId));
            }
            if (managed.Status == "notFound") return NotFound();
            if (managed.Status == "forbidden") return Forbid();
            if (managed.Status == "invalid") return BadRequest(new { message = "Проверьте размер файла (до 25 МБ) и версию документа." });
            if (managed.Status == "conflict") return Conflict(new { message = "Задача, документ или содержимое загрузки изменились. Обновите карточку перед новой загрузкой." });
            Response.Headers["Retry-After"] = "5";
            if (managed.Status == "pending")
                return StatusCode(503, new
                {
                    code = "task_file_copies_pending",
                    taskId = id,
                    uploadKey,
                    fileId = (int?)null,
                    message = "Файл сохранён, обязательные копии ещё не готовы. Вложение пока не добавлено; повторная отправка файла не требуется.",
                });
            return StatusCode(503, new { message = "Обязательные копии файла ещё не готовы или загрузка временно отключена. Вложение пока не добавлено; повторите отправку того же файла позже." });
        }

        // Serialize publication against task reassignment and changes to the actor's
        // account, role and permissions. Recheck under the lock before persisting.
        await using var uploadLease = await TaskDeadlineRequestLease.TryAcquireAsync(_db, access.UserId, id, ct);
        if (uploadLease is null)
            return StatusCode(423, new { message = "Задача или доступ сейчас изменяются. Повторите загрузку файла." });
        await _db.Entry(entity).ReloadAsync(ct);
        if (!await _taskFilePublicationAuthorization.CanPublishAsync(access.UserId, id, ct)) return Forbid();

        var isNewDocument = normalizedDocumentKey is null;
        if (isNewDocument)
        {
            normalizedDocumentKey = Guid.NewGuid().ToString("N");
        }

        var latestVersion = isNewDocument
            ? 0
            : await _db.TaskJournalFiles
                .Where(item => item.TaskJournalItemId == id && item.DocumentKey == normalizedDocumentKey)
                .MaxAsync(item => (int?)item.Version, ct) ?? 0;

        if (!isNewDocument && latestVersion == 0)
        {
            return BadRequest(new { message = "Документ для новой версии не найден." });
        }

        var version = latestVersion + 1;
        var safeFileName = SanitizeFileName(uploadFile.FileName);
        var storedFileName = BuildStoredFileName(normalizedDocumentKey!, version, safeFileName);
        var relativePath = Path.Combine(id.ToString(), storedFileName);
        var fullPath = ResolveTaskFilePath(relativePath);
        Directory.CreateDirectory(Path.GetDirectoryName(fullPath)!);
        string? caseDocumentStoragePath = null;
        var commitStarted = false;
        var taskFileCreated = false;
        var caseFileSaved = false;

        try
        {
            await using (var stream = new FileStream(fullPath, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                taskFileCreated = true;
                await UploadValidationHelper.CopyValidatedAsync(uploadFile, stream, MaxTaskFileBytes, ct);
            }

            // A request may have been revoked while its bytes were received.
            if (!await _taskFilePublicationAuthorization.CanPublishAsync(access.UserId, id, ct))
            {
                TryDeletePhysicalFile(fullPath);
                taskFileCreated = false;
                return Forbid();
            }

            var taskFile = new TaskJournalFile
            {
                TaskJournalItemId = id,
                DocumentKey = normalizedDocumentKey!,
                Version = version,
                OriginalFileName = safeFileName,
                StoredFileName = storedFileName,
                StoragePath = relativePath,
                ContentType = string.IsNullOrWhiteSpace(uploadFile.ContentType) ? "application/octet-stream" : uploadFile.ContentType,
                SizeBytes = uploadFile.Length,
                UploadedByUserId = access.UserId,
                UploadedByName = access.DisplayName,
                UploadedAt = DateTime.UtcNow,
            };

            _db.TaskJournalFiles.Add(taskFile);
            if (entity.ClientCaseId.HasValue)
            {
                var caseDocumentKey = BuildTaskCaseDocumentKey(entity.Id, normalizedDocumentKey!);
                var latestCaseVersion = await _db.ClientCaseDocuments
                    .Where(item => item.ClientCaseId == entity.ClientCaseId.Value && item.DocumentKey == caseDocumentKey)
                    .MaxAsync(item => (int?)item.Version, ct) ?? 0;
                var caseDocumentVersion = latestCaseVersion + 1;
                var caseStoredFileName = BuildStoredFileName(caseDocumentKey, caseDocumentVersion, safeFileName);
                caseDocumentStoragePath = _caseDocumentStorage.BuildRelativePath(entity.ClientCaseId.Value, caseStoredFileName);
                await using (var caseStream = new FileStream(fullPath, FileMode.Open, FileAccess.Read, FileShare.Read))
                {
                    await _caseDocumentStorage.SaveAsync(caseDocumentStoragePath, caseStream, ct);
                    caseFileSaved = true;
                }

                var caseDocument = new ClientCaseDocument
                {
                    ClientCaseId = entity.ClientCaseId.Value,
                    DocumentKey = caseDocumentKey,
                    Version = caseDocumentVersion,
                    DocumentType = "Документ задачи",
                    Status = "Загружен",
                    OriginalFileName = safeFileName,
                    StoredFileName = caseStoredFileName,
                    StoragePath = caseDocumentStoragePath,
                    ContentType = taskFile.ContentType,
                    SizeBytes = taskFile.SizeBytes,
                    UploadedByUserId = taskFile.UploadedByUserId,
                    UploadedByName = taskFile.UploadedByName,
                    UploadedAt = taskFile.UploadedAt,
                };
                _db.ClientCaseDocuments.Add(caseDocument);
                taskFile.ClientCaseDocument = caseDocument;
            }

            entity.UpdatedAt = DateTime.UtcNow;
            AddTaskHistory(
                entity,
                access,
                isNewDocument
                    ? $"Добавлен файл: {safeFileName}."
                    : $"Загружена новая версия файла: {safeFileName} (v{version}).",
                new { fileName = safeFileName, documentKey = normalizedDocumentKey, version });

            await _db.SaveChangesAsync(ct);
            commitStarted = true;
            await uploadLease.CommitAsync(ct);
            await _realtimePublisher.PublishTaskJournalChangedAsync(ct);

            var caseDocumentIds = await ResolveTaskCaseDocumentIdsAsync(entity.ClientCaseId, [taskFile], ct);
            return Created($"/api/tasks/{entity.Id}/files/{taskFile.Id}", MapFile(
                taskFile,
                true,
                caseDocumentIds.TryGetValue(taskFile.Id, out var caseId) ? caseId : null));
        }
        catch (Exception ex)
        {
            // A commit acknowledgement or a realtime failure must not delete
            // bytes already referenced by committed task/case records.
            if (!commitStarted)
            {
                if (taskFileCreated) TryDeletePhysicalFile(fullPath);
                if (caseFileSaved && caseDocumentStoragePath is not null)
                {
                    _caseDocumentStorage.DeleteIfExists(caseDocumentStoragePath);
                }
            }

            if (ex is InvalidDataException)
                return BadRequest(new { message = "Файл повреждён или его размер неверен. Допустимый размер — до 25 МБ." });
            throw;
        }
    }

    [HttpGet("{id:int}/files/{fileId:int}/download")]
    public async Task<IActionResult> DownloadFile(int id, int fileId, CancellationToken ct)
    {
        var access = await GetTaskAccessAsync(ct);
        if (access is null)
        {
            return Unauthorized();
        }

        if (!access.IsAdmin && access.Permission?.CanView != true)
        {
            return Forbid();
        }

        var exists = await BuildVisibleTasksQuery(access).AnyAsync(item => item.Id == id, ct);
        if (!exists)
        {
            return NotFound();
        }

        var taskFile = await _db.TaskJournalFiles
            .AsNoTracking()
            .FirstOrDefaultAsync(item => item.Id == fileId && item.TaskJournalItemId == id, ct);
        if (taskFile is null)
        {
            return NotFound();
        }

        if (_productStorageReader is not null)
        {
            var managed = await _productStorageReader.OpenReadAsync(LegacyStorageSources.TaskFiles, taskFile.Id,
                taskFile.OriginalFileName, taskFile.ContentType, ct);
            if (managed.Status == ProductStorageReadStatus.Available && managed.File is { } file)
                return new FileStreamResult(file.Content, taskFile.ContentType)
                {
                    FileDownloadName = taskFile.OriginalFileName,
                    EnableRangeProcessing = true,
                };
            if (managed.Status == ProductStorageReadStatus.Deleted) return NotFound();
            if (managed.Status != ProductStorageReadStatus.Legacy)
                return StatusCode(StatusCodes.Status503ServiceUnavailable,
                    new { message = "Проверенная копия файла временно недоступна. Повторите скачивание позже." });
        }

        var fullPath = ResolveTaskFilePath(taskFile.StoragePath);
        if (!System.IO.File.Exists(fullPath))
        {
            return NotFound(new { message = "Файл не найден в хранилище." });
        }

        return PhysicalFile(fullPath, taskFile.ContentType, taskFile.OriginalFileName);
    }

    [HttpDelete("{id:int}/files/{fileId:int}")]
    public async Task<IActionResult> DeleteFile(int id, int fileId, CancellationToken ct)
    {
        var access = await GetTaskAccessAsync(ct);
        if (access is null)
        {
            return Unauthorized();
        }

        if (!access.IsAdmin && access.Permission?.CanView != true)
        {
            return Forbid();
        }

        var entity = await BuildVisibleTasksQuery(access).FirstOrDefaultAsync(item => item.Id == id, ct);
        if (entity is null)
        {
            return NotFound();
        }

        if (!CanPostTaskComment(entity, access))
        {
            return Forbid();
        }

        if (ShouldRestrictExecutorFullEdit(entity, access, await GetTaskJournalSettingsAsync(ct)))
        {
            return Forbid();
        }

        var taskFile = await _db.TaskJournalFiles
            .FirstOrDefaultAsync(item => item.Id == fileId && item.TaskJournalItemId == id, ct);
        if (taskFile is null)
        {
            return NotFound();
        }

        var fullPath = ResolveTaskFilePath(taskFile.StoragePath);
        await using var deleteTransaction = await _db.Database.BeginTransactionAsync(ct);
        if (await _db.TaskJournalItems.Where(t => t.Id == id).ExecuteUpdateAsync(s => s.SetProperty(t => t.UpdatedAt, t => t.UpdatedAt), ct) != 1)
            return NotFound();
        await _db.Entry(taskFile).ReloadAsync(ct);
        if (_db.Entry(taskFile).State == EntityState.Detached) return NotFound();
        fullPath = ResolveTaskFilePath(taskFile.StoragePath);
        var deletion = _productStorageDeletion is null ? "legacy" : await _productStorageDeletion.DeleteAsync(
            LegacyStorageSources.TaskFiles, taskFile.Id, taskFile.OriginalFileName, taskFile.ContentType, fullPath, access.UserId, ct);
        if (deletion is not ("legacy" or "deleted"))
            return StatusCode(deletion == "conflict" ? 409 : 503, new { message = "Не удалось безопасно удалить файл. Запись сохранена." });
        _db.TaskJournalFiles.Remove(taskFile);
        entity.UpdatedAt = DateTime.UtcNow;
        AddTaskHistory(
            entity,
            access,
            $"Удален файл: {taskFile.OriginalFileName} (v{taskFile.Version}).",
            new { fileName = taskFile.OriginalFileName, taskFile.DocumentKey, taskFile.Version });
        await _db.SaveChangesAsync(ct);
        await deleteTransaction.CommitAsync(ct);
        if (deletion == "legacy") TryDeletePhysicalFile(fullPath);
        await _realtimePublisher.PublishTaskJournalChangedAsync(ct);

        return NoContent();
    }

    [HttpGet("billing-context")]
    public async Task<ActionResult<TaskBillingContextDto>> GetBillingContext(
        [FromQuery] int? clientId,
        [FromQuery] int? legalEntityId,
        [FromQuery] int clientCaseId,
        CancellationToken ct)
    {
        var access = await GetTaskAccessAsync(ct);
        if (access is null)
        {
            return Unauthorized();
        }

        if (!access.IsAdmin && access.Permission?.CanCreate != true)
        {
            return Forbid();
        }

        if (clientCaseId <= 0 || (clientId is > 0) == (legalEntityId is > 0))
        {
            return BadRequest(new { message = "Укажите одного клиента или юридическое лицо и дело." });
        }

        var clientCase = await _db.ClientCases
            .AsNoTracking()
            .Where(item => item.Id == clientCaseId)
            .Select(item => new { item.Id, item.ClientId, item.LegalEntityId, item.Title })
            .FirstOrDefaultAsync(ct);
        if (clientCase is null
            || (clientId is > 0 && clientCase.ClientId != clientId)
            || (legalEntityId is > 0 && clientCase.LegalEntityId != legalEntityId))
        {
            return BadRequest(new { message = "Выбранное дело не относится к указанному клиенту." });
        }

        var contractsQuery = CurrentTaskContracts(clientId, legalEntityId);

        var contracts = await contractsQuery
            .OrderByDescending(contract => contract.Status == ContractStatus.Concluded)
            .ThenByDescending(contract => contract.Date)
            .ThenByDescending(contract => contract.Id)
            .Select(contract => new TaskBillingContractOptionDto
            {
                Id = contract.Id,
                Number = contract.Number,
                Title = contract.Title ?? string.Empty,
                BillingMode = contract.BillingMode,
                Status = contract.Status,
                Amount = contract.Amount,
                Date = ToIso(contract.Date),
            })
            .ToListAsync(ct);

        return Ok(new TaskBillingContextDto
        {
            RequireContractOnTaskCreation = contracts.Any(c => c.Status == ContractStatus.Concluded)
                && ParseBoolSetting(await _db.SystemSettings.AsNoTracking().Where(s => s.Key == RequireContractOnCreationKey)
                    .Select(s => s.Value).SingleOrDefaultAsync(ct), true),
            ClientId = clientId,
            LegalEntityId = legalEntityId,
            ClientCaseId = clientCase.Id,
            ClientCaseTitle = clientCase.Title,
            Contracts = contracts,
        });
    }

    private IQueryable<Contract> CurrentTaskContracts(int? clientId, int? legalEntityId)
    {
        var today = DateTime.UtcNow.Date;
        var query = _db.Contracts.AsNoTracking()
            .Where(c => c.Status != ContractStatus.Cancelled && c.Status != ContractStatus.Terminated)
            .Where(c => c.Date <= today && (!c.ValidUntil.HasValue || c.ValidUntil.Value >= today));
        return clientId is > 0
            ? query.Where(c => c.ClientContracts.Any(link => link.ClientId == clientId.Value))
            : query.Where(c => legalEntityId.HasValue && c.LegalEntityContracts.Any(link => link.LegalEntityId == legalEntityId.Value));
    }

    [HttpPost]
    public async Task<ActionResult<TaskJournalItemDto>> CreateTask([FromBody] UpsertTaskJournalItemRequest request, CancellationToken ct)
    {
        var access = await GetTaskAccessAsync(ct);
        if (access is null)
        {
            return Unauthorized();
        }

        if (!access.IsAdmin && access.Permission?.CanCreate != true)
        {
            return Forbid();
        }

        if (request.CalendarChange is { } calendar &&
            (calendar.Operation is not null || calendar.ConflictPolicy is not ("warn" or "block")))
            return BadRequest(new { message = "Проверьте настройки календаря для новой задачи." });

        var validation = ValidateRequest(request);
        if (validation is not null)
        {
            return BadRequest(new { message = validation });
        }

        var binding = await ResolveClientBindingAsync(request, ct);
        if (binding.Error is not null)
        {
            return BadRequest(new { message = binding.Error });
        }

        var billing = await ResolveTaskBillingDecisionAsync(request, binding, ct);
        if (billing.Error is not null)
        {
            return BadRequest(new { message = billing.Error });
        }

        var participants = await ResolveParticipantsAsync(request, access.UserId, ct);
        if (participants.Error is not null)
        {
            return BadRequest(new { message = participants.Error });
        }

        var contractorPaymentValidation = await ValidateContractorPaymentRequestAsync(request, participants.PrimaryAssigneeUserId, ct);
        if (contractorPaymentValidation is not null)
        {
            return BadRequest(new { message = contractorPaymentValidation });
        }

        var nextStatus = NormalizeEnumValue(request.Status, AllowedStatuses, "new");
        var settings = await GetTaskJournalSettingsAsync(ct);
        if (settings.RequireContractOnTaskCreation && binding.ClientCaseId.HasValue && !request.IsInternal)
        {
            var concluded = CurrentTaskContracts(binding.ClientId, binding.LegalEntityId)
                .Where(c => c.Status == ContractStatus.Concluded);
            // No inferred contract: a counterparty can have several unrelated matters.
            if (await concluded.AnyAsync(ct) && (!billing.ContractId.HasValue
                || !await concluded.AnyAsync(c => c.Id == billing.ContractId.Value, ct)))
                return BadRequest(new { message = "Выберите действующий заключённый договор. Для внутренней задачи без клиента уберите привязку к делу." });
        }
        var cancellation = ResolveCancellation(null, nextStatus, request.CancellationReason);
        if (cancellation.Error is not null) return cancellation.Error;
        var requiresApproval = IsCompletionApprovalRequired(settings, CompletionAssigneeIds(participants));
        if (CompletionApprovalPreventsStatusChange(null, nextStatus, requiresApproval))
            return BadRequest(new { message = CompletionApprovalRequiredMessage });

        var nextResult = NormalizeCompletionResult(nextStatus, request.Result);
        var approvalFallback = await PrepareApprovalParticipantsAsync(
            participants, access.UserId, nextStatus, requiresApproval, access, settings, ct);
        participants = approvalFallback.Participants;
        if (participants.Error is not null) return BadRequest(new { message = participants.Error });
        var statusValidation = ValidateStatusRules(nextStatus, nextResult, participants.Items, settings.RequireCompletionResult);
        if (statusValidation is not null)
        {
            return BadRequest(new { message = statusValidation });
        }

        participants = await AdmitNewObserversAsync(participants, binding, access.UserId, billing.ContractId, null, access.UserId, ct);
        var createdAt = DateTime.UtcNow;
        var normalizedDueAt = NormalizeUtcInstant(request.DueAt);
        var approvalDueAt = ResolveApprovalDueAt(nextStatus, request.ApprovalDueAt, settings.ApprovalDueDays, createdAt);
        var revisionDueAtValidation = ValidateRevisionDueAt(nextStatus, normalizedDueAt, createdAt);
        if (revisionDueAtValidation is not null)
        {
            return BadRequest(new { message = revisionDueAtValidation });
        }

        var entity = new TaskJournalItem
        {
            ClientId = binding.ClientId,
            LegalEntityId = binding.LegalEntityId,
            ClientCaseId = binding.ClientCaseId,
            ClientBillingClassification = billing.Classification,
            BillingContractId = billing.ContractId,
            BillingModeSnapshot = billing.BillingMode,
            BillingDecisionAt = billing.DecisionAt,
            ObjectName = BuildObjectName(binding.OwnerName, binding.ClientCaseTitle),
            Title = request.Title.Trim(),
            Description = NormalizeOptional(request.Description),
            AssigneeUserId = participants.PrimaryAssigneeUserId,
            AssigneeName = participants.PrimaryAssigneeName,
            AuthorUserId = access.UserId,
            AuthorName = access.DisplayName,
            DueAt = normalizedDueAt,
            ApprovalDueAt = approvalDueAt,
            PlannedDurationMinutes = NormalizeTaskDuration(request.PlannedDurationMinutes),
            ContractorPaymentEnabled = request.ContractorPaymentEnabled,
            ContractorPaymentAmount = NormalizeMoneyAmount(request.ContractorPaymentAmount),
            ContractorPaymentDueDate = NormalizeDateOnly(request.ContractorPaymentDueDate),
            ContractorPaymentOnResult = request.ContractorPaymentOnResult,
            ContractorPaymentResultDelayDays = NormalizeContractorPaymentResultDelayDays(request.ContractorPaymentResultDelayDays),
            Type = NormalizeEnumValue(request.Type, AllowedTypes, "task"),
            Priority = NormalizeEnumValue(request.Priority, AllowedPriorities, "normal"),
            Status = nextStatus,
            IsUnderControl = request.IsUnderControl,
            ControlMarkedAt = request.IsUnderControl ? DateTime.UtcNow : null,
            ControlMarkedByUserId = request.IsUnderControl ? access.UserId : null,
            ControlMarkedByUserName = request.IsUnderControl ? access.DisplayName : string.Empty,
            Result = nextResult,
            RemindersJson = SerializeTaskReminders(request.Reminders),
            ChannelsJson = SerializeList(request.Channels, AllowedChannels, ["inApp"]),
            TagsJson = SerializeTaskTags(request.Tags),
            RecurrenceSequence = 0,
            CreatedAt = createdAt,
            UpdatedAt = createdAt,
            Participants = participants.Items.Select(ToParticipantEntity).ToList(),
        };
        ApplyRecurrenceConfiguration(entity, request, normalizedDueAt > createdAt ? normalizedDueAt : createdAt);

        AddTaskHistory(entity, access, "Задача создана.");
        AddCancellationHistory(entity, access, cancellation.Reason);
        if (!request.BillingContractId.HasValue)
            TaskBillingDefaults.Apply(entity, settings, createdAt);
        if (approvalFallback.Added)
        {
            AddTaskHistory(entity, access, requiresApproval
                ? "CRM добавила согласующего по правилу закрытия задач."
                : "Отдельный согласующий не выбран: постановщик автоматически добавлен как согласующий.");
        }
        TaskStatusNotificationOutbox? statusNotification = null;
        IReadOnlyList<TaskJournalItem>? calendarConflicts = null;
        await using (var createTransaction = _db.Database.IsRelational() && _db.Database.CurrentTransaction is null
            ? await _db.Database.BeginTransactionAsync(ct)
            : null)
        {
            if (request.CalendarChange is { } change && ActiveTaskStatuses.Contains(nextStatus))
            {
                var check = await CheckCalendarSlotAsync(change, access, 0, normalizedDueAt, entity.PlannedDurationMinutes,
                    TaskCalendarAvailability.Executors(entity), true, ct);
                if (check.Error is not null) return check.Error;
                calendarConflicts = check.Conflicts;
            }
            _db.TaskJournalItems.Add(entity);
            if (IsApprovalActiveStatus(entity.Status))
            {
                statusNotification = new TaskStatusNotificationOutbox
                {
                    TaskJournalItem = entity,
                    EventKey = $"task:new:status:{Guid.NewGuid():N}",
                    EventType = "approval",
                    ApprovalParticipant = GetPendingTaskApprover(entity),
                    StatusTransitionToken = entity.StatusTransitionToken,
                    ActorUserId = access.UserId,
                    ActorName = access.DisplayName,
                    CreatedAt = createdAt,
                };
                _db.TaskStatusNotificationOutboxes.Add(statusNotification);
            }
            await _db.SaveChangesAsync(ct);
            await SyncContractorPaymentAsync(entity, await ResolveContractorPaymentResultBaseDateAsync(null, nextStatus, entity.CreatedAt, ct), ct);
            await _db.SaveChangesAsync(ct);
            if (createTransaction is not null) await createTransaction.CommitAsync(ct);
        }
        await _notificationService.NotifyTaskAssignedAsync(entity, access.DisplayName, access.UserId, ct);
        await NotifyTaskScheduleConflictIfNeededAsync(entity, access, ct, calendarConflicts);
        await SafeSyncExternalCalendarTaskAsync(entity.Id, ct);
        await _realtimePublisher.PublishTaskJournalChangedAsync(ct);
        if (statusNotification is not null && _notificationService is IDurableTaskStatusNotificationService durableNotifications)
        {
            try
            {
                var processor = new TaskStatusNotificationDispatchProcessor(_db, durableNotifications, logger: _statusDispatchLogger);
                await processor.ProcessAsync(statusNotification.Id, ct);
            }
            catch (Exception error) when (error is not OperationCanceledException)
            {
                _statusDispatchLogger?.LogWarning(error, "Task status notification event {EventId} remains queued.", statusNotification.Id);
            }
        }
        var created = Map(entity, binding, completionApprovalRequired: requiresApproval);
        created.CalendarConflict = calendarConflicts is null ? null : calendarConflicts.Count > 0;
        return Created($"/api/tasks/{entity.Id}", created);
    }

    [HttpPut("{id:int}/billing-classification")]
    public async Task<ActionResult<TaskJournalItemDto>> UpdateTaskBillingClassification(
        int id,
        [FromBody] UpdateTaskBillingClassificationRequest request,
        CancellationToken ct)
    {
        var access = await GetTaskAccessAsync(ct);
        if (access is null)
        {
            return Unauthorized();
        }

        var existingBilling = await BuildVisibleTaskBaseQuery(access).AsNoTracking()
            .Where(item => item.Id == id)
            .Select(item => new { item.BillingContractId, item.BillingModeSnapshot }).FirstOrDefaultAsync(ct);
        if (existingBilling is null) return NotFound();
        var preservesContract = existingBilling.BillingContractId.HasValue || !string.IsNullOrEmpty(existingBilling.BillingModeSnapshot);
        if (request.BillingReason?.Length > 300 || (request.CoveredByContract || request.ConfirmedContractReview) && !preservesContract)
            return BadRequest(new { message = "Проверьте договор и причину смены учёта (до 300 символов)." });
        if (preservesContract || request.HasExpectedUpdatedAt && request.BillingContractId == existingBilling.BillingContractId)
        {
            if (!request.HasExpectedUpdatedAt)
                return BadRequest(new { message = "Обновите задачу перед сменой договорного учёта." });
            if (request.BillingContractId != existingBilling.BillingContractId)
                return BadRequest(new { message = "Смена типа учёта сохраняет договор. Изменение договорной связи требует отдельной проверки." });
            var operation = await BulkUpdateTaskBillingAsync(new BulkUpdateTaskJournalItemsRequest
            {
                Ids = [id],
                BillingClassification = request.Classification,
                IncludeCompleted = true,
                AllowContractClassification = request.AllowContractClassification,
                BillingReason = request.BillingReason,
                CoveredByContract = request.CoveredByContract,
                ConfirmedContractReview = request.ConfirmedContractReview,
                ExpectedUpdatedAtById = new Dictionary<int, string?> { [id] = request.ExpectedUpdatedAt },
            }, access, ct);
            if (operation.Result is not OkObjectResult { Value: TaskBulkBillingResultDto result })
                return operation.Result!;
            var row = result.Items.Single();
            if (row.Outcome == "conflict") return Conflict(new { message = "Задача изменилась. Обновите сведения и подтвердите решение заново." });
            if (row.Outcome == "skipped")
            {
                if (row.Reason == "notAvailable") return NotFound();
                if (row.Reason == "forbidden") return Forbid();
                return BadRequest(new { message = row.ContractDetail ?? DescribeTaskBillingProtection(row.Reason, row.ContractBlock) });
            }
            var freshAccess = await GetTaskAccessAsync(ct);
            if (freshAccess is null) return Unauthorized();
            var updated = await BuildVisibleTasksQuery(freshAccess).AsNoTracking().FirstOrDefaultAsync(item => item.Id == id, ct);
            return updated is null ? NotFound() : Ok(Map(updated));
        }

        await using var transaction = await _db.Database.BeginTransactionAsync(IsolationLevel.ReadCommitted, ct);
        if (_db.Database.IsNpgsql())
        {
            await _db.Database.SqlQuery<int>($"SELECT 1 FROM \"TaskJournalItems\" WHERE \"Id\" = {id} FOR UPDATE")
                .ToListAsync(ct);
        }
        var currentAccess = await GetTaskAccessAsync(ct);
        if (currentAccess is null) return Unauthorized();
        access = currentAccess;
        var entity = await BuildVisibleTasksQuery(access).FirstOrDefaultAsync(item => item.Id == id, ct);
        if (entity is null)
        {
            return NotFound();
        }

        if (!CanFullyModifyTask(entity, access,
                access.Permission?.CanEdit == true,
                access.Permission?.CanEditOthers == true,
                await GetTaskJournalSettingsAsync(ct)))
        {
            return Forbid();
        }

        // The binding may have changed after the preliminary read. Never clear a newly attached contract.
        if (entity.BillingContractId.HasValue || !string.IsNullOrEmpty(entity.BillingModeSnapshot))
            return Conflict(new { message = "Договорная связь задачи изменилась. Обновите сведения перед сменой учёта." });
        if (request.HasExpectedUpdatedAt && (!TryReadTaskVersion(request.ExpectedUpdatedAt, out var expectedVersion)
                || entity.UpdatedAt?.Ticks != expectedVersion?.Ticks))
            return Conflict(new { message = "Задача изменилась. Обновите сведения перед сменой учёта." });
        if (!TaskClientBillingClassification.IsDecision(request.Classification))
        {
            return BadRequest(new { message = "Выберите платную или неоплачиваемую задачу." });
        }

        var classification = TaskClientBillingClassification.NormalizeDecision(request.Classification);
        if (classification == TaskClientBillingClassification.Billable
            && !entity.ClientId.HasValue && !entity.LegalEntityId.HasValue)
        {
            return BadRequest(new { message = "Для платной задачи сначала выберите клиента и дело." });
        }
        if (entity.BillingInvoiceId.HasValue
            && (classification != entity.ClientBillingClassification
                || request.BillingContractId != entity.BillingContractId))
        {
            return BadRequest(new { message = "Задача уже включена в счёт. Сначала исправьте или аннулируйте счёт через финансовый раздел." });
        }

        var binding = TaskClientBinding.Valid(
            entity.ClientId,
            entity.Client?.Name ?? string.Empty,
            entity.LegalEntityId,
            GetLegalEntityName(entity.LegalEntity),
            entity.ClientCaseId,
            entity.ClientCase?.Title);
        var billing = await ResolveTaskBillingDecisionAsync(new UpsertTaskJournalItemRequest
        {
            IsInternal = !entity.ClientId.HasValue && !entity.LegalEntityId.HasValue,
            ClientBillingClassification = classification,
            BillingContractId = request.BillingContractId,
        }, binding, ct);
        if (billing.Error is not null)
        {
            return BadRequest(new { message = billing.Error });
        }

        if (entity.ClientBillingClassification == billing.Classification
            && entity.BillingContractId == billing.ContractId
            && entity.BillingModeSnapshot == billing.BillingMode)
        {
            return Ok(Map(entity));
        }

        var previousStatus = ResolveTaskBillingStatus(entity);
        entity.ClientBillingClassification = billing.Classification;
        entity.BillingContractId = billing.ContractId;
        entity.BillingModeSnapshot = billing.BillingMode;
        entity.BillingDecisionAt = DateTime.UtcNow;
        entity.UpdatedAt = entity.BillingDecisionAt;
        var nextStatus = ResolveTaskBillingStatus(entity);
        AddTaskHistory(entity, access,
            $"Учёт задачи изменён: {DescribeTaskBillingStatus(previousStatus)} → {DescribeTaskBillingStatus(nextStatus)}."
                + BillingReasonText(request.BillingReason, false),
            new { previousStatus, nextStatus, billing.ContractId, request.BillingReason });
        await _db.SaveChangesAsync(ct);
        await transaction.CommitAsync(ct);
        await _realtimePublisher.PublishTaskJournalChangedAsync(ct);

        return Ok(Map(entity));
    }

    [HttpGet("{id:int}/billing-invoices")]
    public async Task<ActionResult<IReadOnlyList<TaskBillingInvoiceOptionDto>>> GetTaskBillingInvoices(
        int id,
        [FromQuery] string? search,
        CancellationToken ct)
    {
        var access = await GetTaskAccessAsync(ct);
        if (access is null)
        {
            return Unauthorized();
        }

        var task = await BuildVisibleTaskBaseQuery(access).AsNoTracking()
            .FirstOrDefaultAsync(item => item.Id == id, ct);
        if (task is null)
        {
            return NotFound();
        }

        if (!await _db.HasUserSectionPermissionAsync(User, RolePermissionCatalog.Accounts,
                permission => permission.CanView, ct))
        {
            return Forbid();
        }

        var visibility = await _db.ResolveDataVisibilityAsync(User, RolePermissionCatalog.Accounts, ct);
        if (visibility is null)
        {
            return Forbid();
        }

        if (!task.ClientCaseId.HasValue && !await TaskInvoiceScope.CanInvoiceAsync(_db, User, [task], task.BillingContractId, ct))
            return Ok(Array.Empty<TaskBillingInvoiceOptionDto>());
        var query = EligibleTaskBillingInvoices(task, visibility).AsNoTracking();
        var term = search?.Trim();
        if (!string.IsNullOrEmpty(term))
        {
            query = query.Where(invoice => invoice.Account != null && invoice.Account.Contains(term));
        }

        var candidates = await query
            .OrderByDescending(invoice => invoice.AccountDate ?? invoice.Date)
            .ThenByDescending(invoice => invoice.Id)
            .Take(50)
            .Select(invoice => new TaskBillingInvoiceOptionDto
            {
                Id = invoice.Id,
                Number = invoice.Account ?? string.Empty,
                Date = ToIso(invoice.AccountDate ?? invoice.Date),
                Amount = invoice.Amount,
                WorkflowStatus = invoice.InvoiceWorkflowStatus,
            })
            .ToListAsync(ct);
        return Ok(candidates);
    }

    [HttpPut("{id:int}/billing-invoice")]
    public async Task<ActionResult<TaskJournalItemDto>> LinkTaskBillingInvoice(
        int id,
        [FromBody] LinkTaskBillingInvoiceRequest request,
        CancellationToken ct)
    {
        var result = await LinkTaskBillingInvoiceAsync([id], request.InvoiceId, request.ConfirmedIncludedInInvoice, null, null, ct);
        return result.Result is { } error ? error : Ok(result.Value![0]);
    }

    [HttpPut("billing-invoice/bulk")]
    public async Task<ActionResult<TaskJournalItemDto[]>> BulkLinkTaskBillingInvoice(
        [FromBody] BulkLinkTaskBillingInvoiceRequest request,
        CancellationToken ct)
    {
        if (request.ExpectedUpdatedAtById is not { Count: > 0 and <= 100 } versions)
        {
            return BadRequest(new { message = "Выберите от 1 до 100 задач." });
        }

        var expected = new Dictionary<int, DateTime?>();
        foreach (var (id, token) in versions)
        {
            if (id <= 0 || !TryReadTaskVersion(token, out var version))
            {
                return BadRequest(new { message = "Некорректная версия выбранной задачи. Обновите список." });
            }

            expected.Add(id, version);
        }

        try
        {
            var result = await LinkTaskBillingInvoiceAsync(expected.Keys.Order().ToArray(), request.InvoiceId,
                request.ConfirmedIncludedInInvoice, expected, request.ExpectedInvoiceUpdatedAt, ct);
            return result.Result is { } error ? error : Ok(result.Value);
        }
        catch (Exception error) when (IsTaskBillingWriteConflict(error))
        {
            return Conflict(new { message = "Данные изменились. Обновите задачи и счёт, затем повторите сверку." });
        }
    }

    private async Task<ActionResult<TaskJournalItemDto[]>> LinkTaskBillingInvoiceAsync(
        int[] ids, int invoiceId, bool confirmed, IReadOnlyDictionary<int, DateTime?>? expected,
        DateTime? expectedInvoiceUpdatedAt, CancellationToken ct)
    {
        var access = await GetTaskAccessAsync(ct);
        if (access is null)
        {
            return Unauthorized();
        }

        if (invoiceId <= 0)
        {
            return BadRequest(new { message = "Выберите счёт." });
        }

        if (!confirmed)
        {
            return BadRequest(new { message = "Подтвердите, что работа по задаче уже учтена в выбранном счёте." });
        }

        if (!await _db.HasUserSectionPermissionAsync(User, RolePermissionCatalog.Accounts,
                permission => permission.CanEdit, ct))
        {
            return Forbid();
        }

        var visibility = await _db.ResolveDataVisibilityAsync(User, RolePermissionCatalog.Accounts, ct);
        if (visibility is null)
        {
            return Forbid();
        }

        if (expected != null)
        {
            if (!access.IsAdmin && access.Permission?.CanEdit != true && access.Permission?.CanEditOthers != true)
            {
                return Forbid();
            }

            if (await BuildVisibleTaskBaseQuery(access).CountAsync(item => ids.Contains(item.Id), ct) != ids.Length)
            {
                return NotFound();
            }

            if (!await ReconciliationInvoiceQuery(_db.Payments.ApplyPaymentVisibility(visibility))
                .AnyAsync(item => item.Id == invoiceId, ct))
            {
                return BadRequest(new { message = "Действующий доходный счёт не найден или недоступен." });
            }
        }

        await using var transaction = await _db.Database.BeginTransactionAsync(IsolationLevel.ReadCommitted, ct);
        if (_db.Database.IsNpgsql())
        {
            await _db.Database.SqlQuery<int>($"SELECT 1 FROM \"Payments\" WHERE \"Id\" = {invoiceId} FOR UPDATE")
                .ToListAsync(ct);
            await _db.Database.SqlQuery<int>($"SELECT 1 FROM \"TaskJournalItems\" WHERE \"Id\" = ANY({ids}) ORDER BY \"Id\" FOR UPDATE")
                .ToListAsync(ct);
        }

        if (expected != null)
        {
            access = await GetTaskAccessAsync(ct);
            if (access is null) return Unauthorized();
            if (!await _db.HasUserSectionPermissionAsync(User, RolePermissionCatalog.Accounts, permission => permission.CanEdit, ct))
            {
                return Forbid();
            }

            visibility = await _db.ResolveDataVisibilityAsync(User, RolePermissionCatalog.Accounts, ct);
            if (visibility is null) return Forbid();
        }

        var entities = await BuildVisibleTasksQuery(access).Where(item => ids.Contains(item.Id)).OrderBy(item => item.Id).ToArrayAsync(ct);
        if (entities.Length != ids.Length)
        {
            return NotFound();
        }

        var settings = await GetTaskJournalSettingsAsync(ct);
        if (entities.Any(entity => !CanFullyModifyTask(entity, access,
                access.Permission?.CanEdit == true, access.Permission?.CanEditOthers == true, settings)))
        {
            return Forbid();
        }

        if (entities.Any(entity => entity.ClientBillingClassification != TaskClientBillingClassification.Billable
            || string.Equals(entity.BillingModeSnapshot, ContractBillingMode.Fixed, StringComparison.OrdinalIgnoreCase)
            || (expected != null && entity.Status == "cancelled")))
        {
            return BadRequest(new { message = "К счёту можно привязать только платную задачу по факту, не включённую в фиксированный договор." });
        }

        var pending = entities.Where(entity => entity.BillingInvoiceId != invoiceId).ToArray();
        if (pending.Length == 0)
        {
            return entities.Select(entity => Map(entity)).ToArray();
        }

        if (pending.Any(entity => entity.BillingInvoiceId.HasValue))
        {
            return BadRequest(new { message = "Задача уже включена в другой счёт." });
        }

        if (expected != null && pending.Any(entity => entity.UpdatedAt != expected[entity.Id]))
        {
            return Conflict(new { message = "Одна из задач изменилась. Обновите список задач перед привязкой." });
        }

        var withoutCase = pending.Any(task => !task.ClientCaseId.HasValue);
        if (withoutCase && !await TaskInvoiceScope.CanInvoiceAsync(_db, User, pending, pending[0].BillingContractId, ct))
            return BadRequest(new { message = TaskInvoiceScope.Mismatch });
        var candidates = EligibleTaskBillingInvoices(pending[0], visibility);
        if (expected != null) candidates = ReconciliationInvoiceQuery(candidates).Include(item => item.Invoice);
        var invoice = await candidates.Include(item => item.InvoiceClientCases).FirstOrDefaultAsync(item => item.Id == invoiceId, ct);
        if (invoice is null)
        {
            return BadRequest(new { message = "Счёт не найден среди действующих счетов этого контрагента и дела." });
        }

        if (expected != null)
        {
            // Line-item-only edits always advance the aggregate, even if payment header fields did not change.
            var headerVersion = _db.Entry(invoice).Property<DateTime?>("UpdatedAt").CurrentValue;
            var aggregateVersion = invoice.Invoice?.UpdatedAt;
            var version = headerVersion is null || aggregateVersion > headerVersion ? aggregateVersion : headerVersion;
            if (version != expectedInvoiceUpdatedAt)
            {
                return Conflict(new { message = "Счёт изменился. Обновите его и ещё раз сверьте работы." });
            }
        }

        var invoiceCaseIds = invoice.InvoiceClientCases.Select(link => link.ClientCaseId).ToHashSet();
        if (pending.Any(entity => entity.ClientId != invoice.ClientId || entity.LegalEntityId != invoice.LegalEntityId
            || (withoutCase ? invoice.ContractId != entity.BillingContractId || invoice.ClientCaseId.HasValue || invoiceCaseIds.Count != 0
                : (invoice.ClientCaseId.HasValue || invoiceCaseIds.Count != 0)
                    && entity.ClientCaseId != invoice.ClientCaseId && !invoiceCaseIds.Contains(entity.ClientCaseId!.Value))))
        {
            return BadRequest(new { message = "Выбранный счёт подходит не всем задачам. Проверьте контрагента и дела." });
        }

        if (expected != null && !withoutCase)
        {
            var selectedCaseIds = pending.Select(entity => entity.ClientCaseId!.Value).Distinct().ToArray();
            if (invoice.ClientId.HasValue == invoice.LegalEntityId.HasValue
                || await _db.ClientCases.CountAsync(item => selectedCaseIds.Contains(item.Id)
                    && item.ClientId == invoice.ClientId && item.LegalEntityId == invoice.LegalEntityId, ct) != selectedCaseIds.Length)
            {
                return BadRequest(new { message = "Дело одной из задач не относится к контрагенту счёта. Данные не изменены." });
            }
        }

        var now = DateTime.UtcNow;
        foreach (var entity in pending)
        {
            entity.BillingInvoiceId = invoice.Id;
            entity.BillingInvoice = invoice;
            entity.UpdatedAt = now;
            AddTaskHistory(entity, access,
                $"Платная задача привязана к ранее выставленному счёту №{invoice.Account}. Сумма и состав счёта не изменены.",
                new { invoiceId = invoice.Id });
        }

        await _db.SaveChangesAsync(ct);
        await transaction.CommitAsync(ct);
        await _realtimePublisher.PublishTaskJournalChangedAsync(ct);
        return entities.Select(entity => Map(entity)).ToArray();
    }

    private IQueryable<Payment> ReconciliationInvoiceQuery(IQueryable<Payment> query) =>
        query.Where(invoice => invoice.DocumentKind == DocumentKind.Invoice
            && invoice.Type == PaymentType.Income
            && invoice.Status != PaymentStatus.Cancelled
            && invoice.InvoiceWorkflowStatus != InvoiceWorkflowStatus.Cancelled)
            .ApplyUnambiguousInvoiceLinks()
            .ApplyInvoiceRepresentativeFilter(_db.Payments);

    private IQueryable<Payment> EligibleTaskBillingInvoices(TaskJournalItem task, DataVisibilityAccess visibility)
    {
        if ((!task.ClientId.HasValue && !task.LegalEntityId.HasValue)
            || !task.ClientCaseId.HasValue && !task.BillingContractId.HasValue)
        {
            return _db.Payments.Where(invoice => false);
        }

        return _db.Payments
            .ApplyPaymentVisibility(visibility)
            .Where(invoice => invoice.DocumentKind == DocumentKind.Invoice
                && invoice.Type == PaymentType.Income
                && invoice.Status != PaymentStatus.Cancelled
                && invoice.InvoiceWorkflowStatus != InvoiceWorkflowStatus.Cancelled
                && invoice.ClientId == task.ClientId
                && invoice.LegalEntityId == task.LegalEntityId
                && !_db.TaskJournalItems.Any(bound => bound.BillingInvoiceId == invoice.Id
                    && (bound.ClientCaseId.HasValue != task.ClientCaseId.HasValue
                        || !task.ClientCaseId.HasValue && (bound.BillingContractId != task.BillingContractId
                            || bound.BillingModeSnapshot != ContractBillingMode.Actual
                            || bound.ClientId != task.ClientId || bound.LegalEntityId != task.LegalEntityId)))
                && (task.ClientCaseId.HasValue
                    ? invoice.ClientCaseId == task.ClientCaseId
                        || invoice.InvoiceClientCases.Any(link => link.ClientCaseId == task.ClientCaseId)
                        || (invoice.ClientCaseId == null && !invoice.InvoiceClientCases.Any())
                    : invoice.ContractId == task.BillingContractId && invoice.ClientCaseId == null && !invoice.InvoiceClientCases.Any()));
    }

    [HttpPut("{id:int}")]
    public Task<ActionResult<TaskJournalItemDto>> UpdateTask(int id, [FromBody] UpsertTaskJournalItemRequest request, CancellationToken ct)
        => UpdateTaskCoreAsync(id, request, previewOnly: false, ct);

    [HttpPost("{id:int}/schedule-preview")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<ActionResult<TaskSchedulePreviewDto>> PreviewTaskSchedule(
        int id, [FromBody] UpsertTaskJournalItemRequest request, CancellationToken ct)
    {
        var preview = await UpdateTaskCoreAsync(id, request, previewOnly: true, ct);
        return preview.Result ?? throw new InvalidOperationException("Ожидался предварительный просмотр расписания.");
    }

    private async Task<ActionResult<TaskJournalItemDto>> UpdateTaskCoreAsync(
        int id, UpsertTaskJournalItemRequest request, bool previewOnly, CancellationToken ct)
    {
        var access = await GetTaskAccessAsync(ct);
        if (access is null)
        {
            return Unauthorized();
        }

        await using var updateTransaction = await _db.Database.BeginTransactionAsync(IsolationLevel.ReadCommitted, ct);
        if (!previewOnly && _db.Database.IsNpgsql())
        {
            // Read the billing binding and task assignment after concurrent writers have finished.
            await _db.Database.SqlQuery<int>($"SELECT 1 FROM \"TaskJournalItems\" WHERE \"Id\" = {id} FOR UPDATE")
                .ToListAsync(ct);
        }
        access = await GetTaskAccessAsync(ct);
        if (access is null) return Forbid();

        var entity = await BuildVisibleTasksQuery(access).FirstOrDefaultAsync(item => item.Id == id, ct);
        if (entity is null)
        {
            return NotFound();
        }

        var settings = await GetTaskJournalSettingsAsync(ct);
        if (!CanFullyModifyTask(
                entity,
                access,
                access.Permission?.CanEdit == true,
                access.Permission?.CanEditOthers == true,
                settings))
        {
            return Forbid();
        }

        if (request.CalendarChange is { } calendar)
        {
            if (calendar.ConflictPolicy is not ("warn" or "block") || !request.ExpectedDueAt.HasValue ||
                calendar.Operation is not (null or "move" or "resize") ||
                !TryReadTaskVersion(calendar.ExpectedUpdatedAt, out var expectedVersion))
                return BadRequest(new { message = "Проверьте настройки переноса и обновите календарь." });
            if (expectedVersion != entity.UpdatedAt || NormalizeUtcInstant(request.ExpectedDueAt.Value) != entity.DueAt)
                return Conflict(new { message = "Задача уже изменена. Обновите календарь и повторите действие.", code = "staleCalendarTask" });
            if (calendar.Operation is not null)
                return await UpdateCalendarTimingAsync(entity, request, calendar, access, settings, updateTransaction, previewOnly, ct);
        }

        var validation = ValidateRequest(request);
        if (validation is not null)
        {
            return BadRequest(new { message = validation });
        }

        var binding = await ResolveClientBindingAsync(request, ct);
        if (binding.Error is not null)
        {
            return BadRequest(new { message = binding.Error });
        }

        var attachCase = CanAddFirstContractCase(entity, binding);
        if (attachCase)
        {
            var destination = await ResolveClientBindingAsync(request, ct, requireVisibleTarget: true);
            if (destination.Error is not null) return BadRequest(new { message = destination.Error });
            var eligible = await TaskInvoiceScope.MatchingTasksAsync(_db, User, [entity.Id], false, ct);
            attachCase = eligible.Contains(entity.Id);
            if (attachCase && await HasHistoricalTaskPayoutAsync([entity.Id], ct))
                return BadRequest(new { message = DescribeTaskBillingProtection("contractorPaymentProtected", null) });
        }
        if (ValidateTaskBindingChange(entity, binding, attachCase) is { } bindingError)
            return BadRequest(new { message = bindingError });

        TaskBillingDecision? newBindingBilling = null;
        if (!entity.ClientId.HasValue && !entity.LegalEntityId.HasValue
            && (binding.ClientId.HasValue || binding.LegalEntityId.HasValue))
        {
            if (!TaskClientBillingClassification.IsDecision(request.ClientBillingClassification))
            {
                return BadRequest(new { message = "При привязке клиента укажите, оплачивается ли задача." });
            }

            newBindingBilling = await ResolveTaskBillingDecisionAsync(request, binding, ct);
            if (newBindingBilling.Error is not null)
            {
                return BadRequest(new { message = newBindingBilling.Error });
            }
        }

        var participants = await ResolveParticipantsAsync(request, entity.AssigneeUserId ?? access.UserId, ct, entity.Participants);
        if (participants.Error is not null)
        {
            return BadRequest(new { message = participants.Error });
        }

        var previousAuthorUserId = entity.AuthorUserId;
        var nextAuthorUserId = entity.AuthorUserId;
        var nextAuthorName = entity.AuthorName;
        var authorChanged = request.AuthorUserId.HasValue && request.AuthorUserId != entity.AuthorUserId;
        if (authorChanged)
        {
            if (!access.IsAdmin)
            {
                return Forbid();
            }

            var nextAuthor = await FindTaskAuthorAsync(request.AuthorUserId!.Value, ct);
            if (nextAuthor is null)
            {
                return BadRequest(new { message = "Выбранный постановщик не найден или неактивен." });
            }

            nextAuthorUserId = nextAuthor.Id;
            nextAuthorName = BuildUserDisplayName(nextAuthor.FullName, nextAuthor.Email);
        }

        var contractorPaymentValidation = await ValidateContractorPaymentRequestAsync(request, participants.PrimaryAssigneeUserId, ct);
        if (contractorPaymentValidation is not null)
        {
            return BadRequest(new { message = contractorPaymentValidation });
        }

        var previousStatus = entity.Status;
        var nextStatus = NormalizeEnumValue(request.Status, AllowedStatuses, "new");
        var cancellation = ResolveCancellation(previousStatus, nextStatus, request.CancellationReason);
        if (cancellation.Error is not null) return cancellation.Error;
        var originalExecutorIds = CompletionAssigneeIds(entity).ToHashSet();
        var requestedExecutorIds = CompletionAssigneeIds(participants).ToHashSet();
        var requiresApproval = IsCompletionApprovalRequired(settings, originalExecutorIds.Concat(requestedExecutorIds));
        if (!IsApprovalActiveStatus(previousStatus) && previousStatus is not ("approved" or "done")
            && (entity.AuthorUserId != nextAuthorUserId || !originalExecutorIds.SetEquals(requestedExecutorIds)
                || !OrderedApprovalSteps(entity).Select(step => step.UserId).SequenceEqual(
                    participants.Items.Where(item => item.Role == "approver").OrderBy(item => item.SortOrder).Select(item => item.UserId))))
            participants = ClearDraftDecisions(participants);
        if (CompletionApprovalPreventsStatusChange(entity, nextStatus, requiresApproval))
            return BadRequest(new { message = CompletionApprovalRequiredMessage });
        if (nextStatus == "done" && previousStatus != "done"
            && entity.Participants.Any(item => item.Role == "approver" && item.ApprovalStatus != "approved"))
            return BadRequest(new { message = "Нельзя завершить задачу, пока все согласующие не согласовали задачу." });

        if (IsCompletionStatus(nextStatus)
            && !string.Equals(previousStatus, nextStatus, StringComparison.OrdinalIgnoreCase)
            && !CanCompleteTask(entity, access, settings)
            && !(requiresApproval && nextStatus == "onApproval"
                && CanExecutorSubmitTaskForApproval(entity, access.UserId)))
        {
            return Forbid();
        }
        var automaticReviewerAdded = false;
        if (!IsApprovalActiveStatus(previousStatus))
        {
            var approvalFallback = await PrepareApprovalParticipantsAsync(
                participants, nextAuthorUserId, nextStatus, requiresApproval, access, settings, ct, originalExecutorIds, entity);
            participants = approvalFallback.Participants;
            if (participants.Error is not null) return BadRequest(new { message = participants.Error });
            automaticReviewerAdded = approvalFallback.Added;
        }
        else if (!requiresApproval && IsApprovalActiveStatus(nextStatus)
            && await ManualQueueErrorAsync(participants.Items.Where(item => item.Role == "approver").Select(item => item.UserId),
                requestedExecutorIds, new(), ct) is { } queueError)
        {
            return BadRequest(new { message = queueError });
        }
        var keepApprovalDecisions = requiresApproval
            && (IsApprovalActiveStatus(previousStatus) || previousStatus == "approved")
            && (IsApprovalActiveStatus(nextStatus) || nextStatus is "approved" or "done");
        if (keepApprovalDecisions)
        {
            var savedApprovers = entity.Participants.Where(item => item.Role == "approver")
                .OrderBy(item => item.SortOrder).ThenBy(item => item.Id).ToArray();
            var requestedApprovers = participants.Items.Where(item => item.Role == "approver")
                .OrderBy(item => item.SortOrder).ToArray();
            if (!savedApprovers.Select(item => item.UserId).SequenceEqual(requestedApprovers.Select(item => item.UserId))
                || !string.Equals(NormalizeOptional(request.Result), NormalizeOptional(entity.Result), StringComparison.Ordinal)
                || !originalExecutorIds.SetEquals(requestedExecutorIds))
            {
                return BadRequest(new { message = "После отправки на согласование изменить результат, исполнителей или согласующих можно после возврата на доработку." });
            }

            participants = participants with
            {
                Items = participants.Items.Where(item => item.Role != "approver")
                    .Concat(savedApprovers.Select(item => new TaskParticipantDraft(item.UserId, item.DisplayName, item.Email,
                        item.Role, item.SortOrder, item.ApprovalStatus, item.Resolution, RespondedAt: item.RespondedAt))).ToArray(),
            };
        }
        var approvalQueueRestarted = ShouldRestartApprovalQueue(previousStatus, nextStatus);
        var approvalEndedBecauseNoApprovers = IsApprovalActiveStatus(previousStatus)
            && !requiresApproval && entity.Participants.Any(item => item.Role == "approver")
            && !participants.Items.Any(participant =>
                string.Equals(participant.Role, "approver", StringComparison.OrdinalIgnoreCase))
            && (IsApprovalActiveStatus(nextStatus)
                || string.Equals(nextStatus, "inProgress", StringComparison.OrdinalIgnoreCase));
        if (approvalEndedBecauseNoApprovers && IsApprovalActiveStatus(nextStatus))
        {
            nextStatus = "inProgress";
            approvalQueueRestarted = false;
        }
        participants = ResetApprovalQueueIfStartingApproval(previousStatus, nextStatus, participants);
        var nextResult = NormalizeCompletionResult(nextStatus, request.Result);
        var statusValidation = ValidateStatusRules(nextStatus, nextResult, participants.Items, settings.RequireCompletionResult);
        if (statusValidation is not null)
        {
            return BadRequest(new { message = statusValidation });
        }

        var becameDone = !string.Equals(entity.Status, "done", StringComparison.OrdinalIgnoreCase)
            && string.Equals(nextStatus, "done", StringComparison.OrdinalIgnoreCase);
        var becameCancelled = !string.Equals(entity.Status, "cancelled", StringComparison.OrdinalIgnoreCase)
            && string.Equals(nextStatus, "cancelled", StringComparison.OrdinalIgnoreCase);
        var requestDueAt = ScheduleInstant(request.DueAt);
        var expectedDueAt = request.ExpectedDueAt is DateTime expected ? ScheduleInstant(expected) : (DateTime?)null;
        // Omitted or unchanged imported minutes must survive a full-card edit.
        var previousDuration = TaskCalendarAvailability.StoredDuration(entity.PlannedDurationMinutes);
        var nextDuration = request.PlannedDurationMinutes is null || request.PlannedDurationMinutes == entity.PlannedDurationMinutes
            ? previousDuration
            : NormalizeTaskDuration(request.PlannedDurationMinutes);
        var resizing = nextDuration != previousDuration;
        var deadlinePolicy = CreateDeadlinePolicy(settings);
        var deadlineExceptions = (requestDueAt != entity.DueAt || resizing) && access.IsAdmin
            ? await deadlinePolicy.GetJournalExceptionsAsync(_db, access.UserId, ct) : default;
        var previousDueAt = entity.DueAt;
        var move = deadlinePolicy.CheckJournalMove(entity, access.UserId, deadlineExceptions, nextAuthorUserId, requestedExecutorIds.Contains(access.UserId));
        // A concurrent editor can have already moved the task onto this exact slot.
        if (expectedDueAt.HasValue && expectedDueAt != previousDueAt)
            return Conflict(new { message = TaskDeadlinePolicy.StaleMessage, code = "staleDeadline" });
        var deadlineRejection = CheckDirectDeadlineChange(deadlinePolicy, entity, requestDueAt, expectedDueAt, move, nextStatus, resizing);
        if (deadlineRejection is not null) return deadlineRejection;
        var revisionDueAtValidation = ValidateRevisionDueAt(nextStatus, requestDueAt, DateTime.UtcNow);
        if (revisionDueAtValidation is not null)
        {
            return BadRequest(new { message = revisionDueAtValidation });
        }

        IReadOnlyList<TaskJournalItem>? calendarConflicts = null;
        if (request.CalendarChange is { } change && ActiveTaskStatuses.Contains(nextStatus))
        {
            var executors = TaskCalendarAvailability.Executors(participants.PrimaryAssigneeUserId, participants.PrimaryAssigneeName,
                participants.Items.Where(p => p.Role == "assignee").Select(p => (p.UserId, p.DisplayName, p.Email)));
            var checkAvailability = requestDueAt != entity.DueAt || nextDuration > previousDuration
                || !ActiveTaskStatuses.Contains(previousStatus) || !executors.SetEquals(TaskCalendarAvailability.Executors(entity));
            var check = await CheckCalendarSlotAsync(change, access, id, requestDueAt, nextDuration, executors, checkAvailability, ct);
            if (check.Error is not null) return check.Error;
            calendarConflicts = check.Conflicts;
        }

        // Check the proposed slot after all edit/deadline decisions and before staging any changes.
        if ((request.ExpectedPlannedDurationMinutes is int expectedDuration && expectedDuration != previousDuration)
            || ((resizing || requestDueAt != previousDueAt) && request.ExpectedScheduleVersion is DateTime expectedSchedule
                && ScheduleInstant(expectedSchedule) != ScheduleInstant(entity.UpdatedAt ?? entity.CreatedAt)))
            return StaleSchedule();

        TaskJournalItem? proposed = null;
        if ((requestDueAt != previousDueAt || nextDuration > previousDuration)
            && ActiveTaskStatuses.Contains(nextStatus, StringComparer.OrdinalIgnoreCase))
        {
            if (requestDueAt > DateTime.MaxValue.AddMinutes(-nextDuration))
                return BadRequest(new { message = "Проверьте дату и длительность задачи." });
            proposed = new TaskJournalItem
            {
                Id = entity.Id,
                DueAt = requestDueAt,
                PlannedDurationMinutes = nextDuration,
                Status = nextStatus,
                AssigneeUserId = participants.PrimaryAssigneeUserId,
                AssigneeName = participants.PrimaryAssigneeName,
                Participants = participants.Items.Where(item => item.Role == "assignee").Select(ToParticipantEntity).ToList()
            };
        }
        var consent = await CheckScheduleConsentAsync(entity, proposed, request, access, previewOnly, ct);
        if (consent.Response is not null) return consent.Response;

        participants = await AdmitNewObserversAsync(participants, binding, nextAuthorUserId,
            newBindingBilling?.ContractId ?? entity.BillingContractId, entity, access.UserId, ct);
        var previousAssigneeUserId = entity.AssigneeUserId;
        var previousAssigneeName = entity.AssigneeName;
        var previousContractorPaymentInputs = GetContractorPaymentInputs(entity);
        var tagsJson = SerializeTaskTags(request.Tags, entity.TagsJson, entity.ClientCaseId == binding.ClientCaseId);
        var changeLabels = BuildTaskChangeLabels(entity, request, binding, participants, nextStatus, nextDuration, tagsJson).ToList();
        var applyCancellationDefault = becameCancelled && TaskBillingDefaults.IsUndecidedWithoutLinks(entity);
        if (newBindingBilling is not null)
        {
            changeLabels.Add(newBindingBilling.Classification == TaskClientBillingClassification.Billable
                ? "Оплата клиента: платная задача"
                : "Оплата клиента: неоплачиваемая задача");
        }
        AddIfChanged(changeLabels, "Постановщик", entity.AuthorName, nextAuthorName);
        var assigneeChanged = HasTaskAssigneeChange(changeLabels);
        IReadOnlyCollection<int>? formerAuthorRecipientIds = authorChanged && previousAuthorUserId.HasValue
            ? [previousAuthorUserId.Value]
            : null;
        var changeComment = NormalizeOptional(request.ChangeComment);
        var updatedAt = DateTime.UtcNow;
        var approvalDueAt = approvalEndedBecauseNoApprovers
            ? null
            : ResolveApprovalDueAt(nextStatus, request.ApprovalDueAt, settings.ApprovalDueDays, updatedAt);

        var sameCaseTags = entity.ClientCaseId == binding.ClientCaseId ? entity.TagsJson : null;
        ApplyTaskClientBinding(entity, binding, newBindingBilling, updatedAt);
        entity.Title = request.Title.Trim();
        entity.Description = NormalizeOptional(request.Description);
        entity.AssigneeUserId = participants.PrimaryAssigneeUserId;
        entity.AssigneeName = participants.PrimaryAssigneeName;
        entity.AuthorUserId = nextAuthorUserId;
        entity.AuthorName = nextAuthorName;
        entity.DueAt = requestDueAt;
        entity.ApprovalDueAt = approvalDueAt;
        entity.PlannedDurationMinutes = nextDuration;
        entity.ContractorPaymentEnabled = request.ContractorPaymentEnabled;
        entity.ContractorPaymentAmount = NormalizeMoneyAmount(request.ContractorPaymentAmount);
        entity.ContractorPaymentDueDate = NormalizeDateOnly(request.ContractorPaymentDueDate);
        entity.ContractorPaymentOnResult = request.ContractorPaymentOnResult;
        entity.ContractorPaymentResultDelayDays = NormalizeContractorPaymentResultDelayDays(request.ContractorPaymentResultDelayDays);
        entity.Type = NormalizeEnumValue(request.Type, AllowedTypes, "task");
        entity.Priority = NormalizeEnumValue(request.Priority, AllowedPriorities, "normal");
        entity.Status = nextStatus;
        ApplyTaskControlState(entity, request.IsUnderControl, access);
        entity.Result = nextResult;
        entity.RemindersJson = SerializeTaskReminders(request.Reminders, entity.RemindersJson);
        entity.ChannelsJson = SerializeList(request.Channels, AllowedChannels, ["inApp"]);
        entity.TagsJson = tagsJson;
        entity.UpdatedAt = updatedAt;
        ApplyRecurrenceConfiguration(entity, request, requestDueAt > updatedAt ? requestDueAt : updatedAt);

        foreach (var participant in entity.Participants.Where(item => !keepApprovalDecisions || item.Role != "approver").ToArray())
        {
            _db.TaskJournalParticipants.Remove(participant);
            entity.Participants.Remove(participant);
        }
        foreach (var participant in participants.Items.Where(item => !keepApprovalDecisions || item.Role != "approver").Select(ToParticipantEntity))
        {
            entity.Participants.Add(participant);
        }

        if (move == TaskDeadlinePolicy.MovePermission.OtherAuthorException && requestDueAt != previousDueAt)
            await SupersedeDeadlineRequestsAsync(new() { [id] = (previousDueAt, requestDueAt) }, access, updatedAt, ct);

        if (changeLabels.Count > 0)
        {
            AddTaskHistory(entity, access, $"Изменены поля: {string.Join(", ", changeLabels)}.");
        }
        AddCancellationHistory(entity, access, cancellation.Reason);
        if (applyCancellationDefault)
            TaskBillingDefaults.Apply(entity, settings, updatedAt);

        if (approvalQueueRestarted)
        {
            AddTaskHistory(entity, access, "Очередь согласования запущена заново: все согласующие снова ожидают решения.");
        }
        if (automaticReviewerAdded)
        {
            AddTaskHistory(entity, access, requiresApproval
                ? "CRM добавила согласующего по правилу закрытия задач."
                : "Отдельный согласующий не выбран: постановщик автоматически добавлен как согласующий.");
        }
        else if (approvalEndedBecauseNoApprovers)
        {
            AddTaskHistory(entity, access, "Последний согласующий удалён: задача автоматически возвращена в работу.");
        }

        TaskJournalComment? userComment = null;
        if (changeComment is not null)
        {
            userComment = CreateTaskComment(entity.Id, access, "comment", changeComment);
            _db.TaskJournalComments.Add(userComment);
        }

        var nextRecurringTask = becameDone
            ? await CreateNextRecurringTaskIfNeededAsync(entity, access, ct)
            : null;
        var preserveCompletedPayment = string.Equals(previousStatus, "done", StringComparison.OrdinalIgnoreCase)
            && string.Equals(nextStatus, "done", StringComparison.OrdinalIgnoreCase)
            && request.Result is not null && previousContractorPaymentInputs == GetContractorPaymentInputs(entity);
        if (!preserveCompletedPayment)
        {
            await SyncContractorPaymentAsync(entity, await ResolveContractorPaymentResultBaseDateAsync(previousStatus, nextStatus, entity.UpdatedAt, ct), ct);
        }
        var approvalRequested = approvalQueueRestarted || (!IsApprovalActiveStatus(previousStatus) && IsApprovalActiveStatus(entity.Status));
        TaskStatusNotificationOutbox? statusNotification = null;
        if (approvalRequested || becameDone)
        {
            statusNotification = new TaskStatusNotificationOutbox
            {
                TaskJournalItemId = entity.Id,
                EventKey = $"task:{entity.Id}:status:{Guid.NewGuid():N}",
                EventType = approvalRequested ? "approval"
                    : becameDone && entity.AuthorUserId.HasValue && entity.AuthorUserId != access.UserId
                        && !assigneeChanged && formerAuthorRecipientIds is null && IsPureTaskCompletionChange(changeLabels, changeComment)
                        ? TaskCompletionNotificationPolicy.CoalescedEventType : TaskCompletionNotificationPolicy.OrdinaryEventType,
                ApprovalParticipant = approvalRequested ? GetPendingTaskApprover(entity) : null,
                StatusTransitionToken = entity.StatusTransitionToken,
                ActorUserId = access.UserId,
                ActorName = access.DisplayName,
                CreatedAt = DateTime.UtcNow,
            };
            _db.TaskStatusNotificationOutboxes.Add(statusNotification);
        }
        await _db.SaveChangesAsync(ct);
        var pendingDeadlineRequests = authorChanged || !originalExecutorIds.SetEquals(requestedExecutorIds)
            ? await ReroutePendingDeadlinesAsync([entity], deadlinePolicy, authorChanged, updatedAt, ct)
            : [];
        await updateTransaction.CommitAsync(ct);
        await updateTransaction.DisposeAsync();
        await TaskChatMembership.SynchronizeExistingAsync(_db, [entity], ct);
        await AppendTaskChatSystemMessagesAsync([(entity.Id, (IReadOnlyList<string>)changeLabels)], access, ct);
        await NotifyRecurringTaskCreatedAsync(nextRecurringTask, access, ct);
        if (changeLabels.Count > 0)
        {
            if (becameCancelled)
            {
                await _notificationService.NotifyTaskCancelledAsync(entity, access.DisplayName, access.UserId, "Отменена", ct);
            }
            else if (assigneeChanged)
            {
                await _notificationService.NotifyTaskReassignedAsync(entity, previousAssigneeUserId, previousAssigneeName, changeLabels, access.DisplayName, access.UserId, changeComment, ct, formerAuthorRecipientIds);
            }
            else
            {
                if (statusNotification?.EventType == TaskCompletionNotificationPolicy.CoalescedEventType)
                    await _notificationService.NotifyTaskChangedForCompletionEventAsync(entity, changeLabels, access.DisplayName, access.UserId, statusNotification.EventKey, ct);
                else
                    await _notificationService.NotifyTaskChangedAsync(entity, changeLabels, access.DisplayName, access.UserId, changeComment, ct, formerAuthorRecipientIds);
            }
        }
        else if (userComment is not null)
        {
            await _notificationService.NotifyTaskCommentAsync(entity, userComment, ct);
        }

        await NotifyTaskScheduleConflictIfNeededAsync(entity, access, ct, calendarConflicts ?? consent.Conflicts);
        await SafeSyncExternalCalendarTaskAsync(entity.Id, ct);
        await _realtimePublisher.PublishTaskJournalChangedAsync(ct);
        if (statusNotification is not null && _notificationService is IDurableTaskStatusNotificationService durableNotifications)
        {
            try
            {
                var processor = new TaskStatusNotificationDispatchProcessor(_db, durableNotifications, logger: _statusDispatchLogger);
                await processor.ProcessAsync(statusNotification.Id, ct);
            }
            catch (Exception error) when (error is not OperationCanceledException)
            {
                _statusDispatchLogger?.LogWarning(error, "Task status notification event {EventId} remains queued.", statusNotification.Id);
            }
        }
        await DispatchDeadlineReviewersAsync(pendingDeadlineRequests, ct);
        var result = Map(entity, binding, completionApprovalRequired:
            IsCompletionApprovalRequired(settings, CompletionAssigneeIds(entity)));
        result.CalendarConflict = calendarConflicts is null ? null : calendarConflicts.Count > 0;
        return Ok(result);
    }

    [HttpPatch("{id:int}/status")]
    public Task<ActionResult<TaskJournalItemDto>> UpdateStatus(int id, [FromBody] UpdateTaskJournalStatusRequest request, CancellationToken ct)
        => UpdateStatusCoreAsync(id, request, null, ct);

    [HttpPost("{id:int}/completion-exception")]
    public Task<ActionResult<TaskJournalItemDto>> CompleteWithoutApproval(
        int id, [FromBody] CompleteTaskWithoutApprovalRequest request, CancellationToken ct)
        => UpdateStatusCoreAsync(id, new UpdateTaskJournalStatusRequest { Status = "done", Result = request.Result },
            request, ct);

    private async Task<ActionResult<TaskJournalItemDto>> UpdateStatusCoreAsync(
        int id, UpdateTaskJournalStatusRequest request, CompleteTaskWithoutApprovalRequest? completionException, CancellationToken ct)
    {
        var access = await GetTaskAccessAsync(ct);
        if (access is null)
        {
            return Unauthorized();
        }

        if (!access.IsAdmin && access.Permission?.CanView != true)
        {
            return Forbid();
        }

        await using var statusLease = await TaskDeadlineRequestLease.TryAcquireAsync(_db, access.UserId, id, ct);
        if (statusLease is null) return StatusCode(423, new { message = "Задача или доступ сейчас изменяются. Повторите действие." });
        access = await GetTaskAccessAsync(ct);
        if (access is null) return User.GetUserId().HasValue ? Forbid() : Unauthorized();
        if (!access.IsAdmin && access.Permission?.CanView != true) return Forbid();

        var entity = await BuildVisibleTasksQuery(access).FirstOrDefaultAsync(item => item.Id == id, ct);
        if (entity is null)
        {
            return NotFound();
        }

        var settings = await GetTaskJournalSettingsAsync(ct);
        var nextStatus = NormalizeEnumValue(request.Status, AllowedStatuses, "new");
        var requiresApproval = IsCompletionApprovalRequired(settings, CompletionAssigneeIds(entity));
        string? exceptionReason = null;
        if (completionException is not null)
        {
            if (!await CanUseCompletionExceptionForTaskAsync(entity, access, settings, ct))
                return Forbid();
            exceptionReason = NormalizeOptional(completionException.Reason);
            if (exceptionReason is null || exceptionReason.Length > 2000)
                return BadRequest(new { message = "Укажите причину завершения без согласования (до 2000 символов)." });
            if (entity.Status is "done" or "cancelled")
                return Conflict(new { message = "Задача уже завершена или отменена." });
        }
        if (exceptionReason is null && CompletionApprovalPreventsStatusChange(entity, nextStatus, requiresApproval))
            return BadRequest(new { message = CompletionApprovalRequiredMessage });

        var canUpdateStatus = CanUpdateTaskStatus(entity, access, settings, nextStatus);
        // A lost response may lead the assigned executor to repeat the exact
        // submission after the task has already entered approval. This is a
        // read-only confirmation, not permission to change a pending result.
        if (!canUpdateStatus && string.Equals(nextStatus, "onApproval", StringComparison.OrdinalIgnoreCase)
            && string.Equals(entity.Status, "onApproval", StringComparison.OrdinalIgnoreCase)
            && IsTaskExecutor(entity, access.UserId)
            && !string.IsNullOrWhiteSpace(request.Result)
            && string.Equals(NormalizeOptional(request.Result), NormalizeOptional(entity.Result), StringComparison.Ordinal)
            && (!request.DueAt.HasValue || NormalizeUtcInstant(request.DueAt.Value) == entity.DueAt))
        {
            return Ok(Map(entity, completionApprovalRequired: requiresApproval));
        }
        if (!canUpdateStatus)
        {
            return Forbid();
        }
        var cancellation = ResolveCancellation(entity.Status, nextStatus, request.CancellationReason);
        if (cancellation.Error is not null) return cancellation.Error;
        // The same completed result may be retried after the server committed
        // but its response was lost. Do not rewrite the task or re-trigger work.
        if (!access.IsAdmin && IsTaskExecutor(entity, access.UserId) && !IsTaskAuthor(entity, access.UserId)
            && string.Equals(nextStatus, "done", StringComparison.OrdinalIgnoreCase)
            && string.Equals(entity.Status, "done", StringComparison.OrdinalIgnoreCase)
            && !string.IsNullOrWhiteSpace(request.Result)
            && string.Equals(NormalizeOptional(request.Result), NormalizeOptional(entity.Result), StringComparison.Ordinal)
            && (!request.DueAt.HasValue || NormalizeUtcInstant(request.DueAt.Value) == entity.DueAt))
        {
            return Ok(Map(entity, completionApprovalRequired: requiresApproval));
        }

        var requestedDueAt = request.DueAt.HasValue ? NormalizeUtcInstant(request.DueAt.Value) : entity.DueAt;
        var deadlinePolicy = CreateDeadlinePolicy(settings);
        var deadlineExceptions = requestedDueAt != entity.DueAt && access.IsAdmin
            ? await deadlinePolicy.GetJournalExceptionsAsync(_db, access.UserId, ct) : default;
        var move = deadlinePolicy.CheckJournalMove(entity, access.UserId, deadlineExceptions, entity.AuthorUserId, IsTaskExecutor(entity, access.UserId));
        var deadlineRejection = CheckDirectDeadlineChange(deadlinePolicy, entity, requestedDueAt, request.ExpectedDueAt, move, nextStatus);
        if (deadlineRejection is not null) return deadlineRejection;
        if (requestedDueAt != entity.DueAt
            && !CanFullyModifyTask(
                entity,
                access,
                access.Permission?.CanEdit == true,
                access.Permission?.CanEditOthers == true,
                settings))
        {
            return Forbid();
        }

        var requestedResult = NormalizeOptional(request.Result);
        var isCompletedResultCorrection = string.Equals(entity.Status, "done", StringComparison.OrdinalIgnoreCase)
            && string.Equals(nextStatus, "done", StringComparison.OrdinalIgnoreCase)
            && request.Result is not null && requestedDueAt == entity.DueAt;
        var nextResult = NormalizeCompletionResult(nextStatus, requestedResult ?? entity.Result);
        if (exceptionReason is null && requiresApproval && (IsApprovalActiveStatus(entity.Status) || entity.Status == "approved")
            && (IsApprovalActiveStatus(nextStatus) || nextStatus is "approved" or "done")
            && !string.Equals(NormalizeOptional(entity.Result), nextResult, StringComparison.Ordinal))
        {
            return BadRequest(new { message = "Результат можно изменить после возврата задачи на доработку." });
        }

        var automaticReviewerAdded = false;
        if (requiresApproval)
        {
            if (ShouldRestartApprovalQueue(entity.Status, nextStatus))
            {
                var route = await ResolveExistingApprovalRouteAsync(entity, CompletionAssigneeIds(entity), access, settings, new(), ct);
                if (route is null) return BadRequest(new { message = CompletionApprovalReviewerUnavailableMessage });
                if (route.Error is not null) return BadRequest(new { message = route.Error });
                automaticReviewerAdded = ApplyCompletionApprovalRoute(entity, route);
            }
        }
        else
        {
            automaticReviewerAdded = await AddAuthorAsApproverIfMissingAsync(entity, nextStatus, ct);
            if (ShouldRestartApprovalQueue(entity.Status, nextStatus)
                && await ManualQueueErrorAsync(OrderedApprovalSteps(entity).Select(item => item.UserId),
                    CompletionAssigneeIds(entity), new(), ct) is { } queueError)
                return BadRequest(new { message = queueError });
        }

        var statusValidation = ValidateStatusRules(nextStatus, nextResult, entity.Participants, settings.RequireCompletionResult, exceptionReason is not null);
        if (statusValidation is not null)
        {
            return BadRequest(new { message = statusValidation });
        }

        var approvalQueueRestarted = ResetApprovalQueueIfStartingApproval(entity.Status, nextStatus, entity.Participants);
        var becameDone = !string.Equals(entity.Status, "done", StringComparison.OrdinalIgnoreCase)
            && string.Equals(nextStatus, "done", StringComparison.OrdinalIgnoreCase);
        var becameCancelled = !string.Equals(entity.Status, "cancelled", StringComparison.OrdinalIgnoreCase)
            && string.Equals(nextStatus, "cancelled", StringComparison.OrdinalIgnoreCase);
        var oldStatus = entity.Status;
        var oldResult = entity.Result;
        var oldDueAt = entity.DueAt;
        var revisionDueAtValidation = ValidateRevisionDueAt(nextStatus, requestedDueAt, DateTime.UtcNow);
        if (revisionDueAtValidation is not null)
        {
            return BadRequest(new { message = revisionDueAtValidation });
        }

        entity.Status = nextStatus;
        entity.DueAt = requestedDueAt;
        if (!IsApprovalActiveStatus(oldStatus) && IsApprovalActiveStatus(nextStatus) && entity.ApprovalDueAt is null)
        {
            entity.ApprovalDueAt = ResolveApprovalDueAt(nextStatus, null, settings.ApprovalDueDays, DateTime.UtcNow);
        }
        if (requestedResult is not null
            || (string.Equals(nextStatus, "done", StringComparison.OrdinalIgnoreCase)
                && string.IsNullOrWhiteSpace(entity.Result)))
        {
            entity.Result = nextResult;
        }
        entity.UpdatedAt = DateTime.UtcNow;

        var statusChanged = !string.Equals(oldStatus, entity.Status, StringComparison.OrdinalIgnoreCase);
        var resultChanged = !string.Equals(NormalizeOptional(oldResult), NormalizeOptional(entity.Result), StringComparison.Ordinal);
        var dueAtChanged = oldDueAt != entity.DueAt;
        if (statusChanged || resultChanged || dueAtChanged)
        {
            var parts = new List<string>();
            if (statusChanged)
            {
                parts.Add($"статус: {TaskStatusLabel(oldStatus)} → {TaskStatusLabel(entity.Status)}");
            }

            if (resultChanged)
            {
                parts.Add("результат обновлён");
            }

            if (dueAtChanged)
            {
                parts.Add($"срок: {FormatHistoryDateTime(oldDueAt)} → {FormatHistoryDateTime(entity.DueAt)}");
            }

            if (approvalQueueRestarted)
            {
                parts.Add("очередь согласования запущена заново");
            }

            if (automaticReviewerAdded)
            {
                parts.Add(requiresApproval
                    ? "согласующий добавлен по правилу закрытия задач"
                    : "постановщик добавлен как согласующий");
            }

            if (exceptionReason is null)
                AddTaskHistory(entity, access, $"Изменено: {string.Join(", ", parts)}.");
            else
                AddTaskHistory(entity, access, $"Завершено без согласования. Причина: {exceptionReason}", new
                {
                    kind = "completionException",
                    actorUserId = access.UserId,
                    actorName = access.DisplayName,
                    reason = exceptionReason,
                    previousStatus = oldStatus
                });
            AddCancellationHistory(entity, access, cancellation.Reason);
            if (becameCancelled)
                TaskBillingDefaults.Apply(entity, settings, entity.UpdatedAt.Value);
        }

        var nextRecurringTask = becameDone
            ? await CreateNextRecurringTaskIfNeededAsync(entity, access, ct)
            : null;
        if (!isCompletedResultCorrection)
        {
            await SyncContractorPaymentAsync(entity, await ResolveContractorPaymentResultBaseDateAsync(oldStatus, entity.Status, entity.UpdatedAt, ct), ct);
        }
        var approvalRequested = (statusChanged || resultChanged || dueAtChanged)
            && (approvalQueueRestarted || (!IsApprovalActiveStatus(oldStatus) && IsApprovalActiveStatus(entity.Status)));
        TaskStatusNotificationOutbox? statusNotification = null;
        if (approvalRequested || becameDone)
        {
            statusNotification = new TaskStatusNotificationOutbox
            {
                TaskJournalItemId = entity.Id,
                EventKey = $"task:{entity.Id}:status:{Guid.NewGuid():N}",
                EventType = approvalRequested ? "approval"
                    : becameDone && entity.AuthorUserId.HasValue && entity.AuthorUserId != access.UserId && !dueAtChanged
                        ? TaskCompletionNotificationPolicy.CoalescedEventType : TaskCompletionNotificationPolicy.OrdinaryEventType,
                ApprovalParticipant = approvalRequested ? GetPendingTaskApprover(entity) : null,
                StatusTransitionToken = entity.StatusTransitionToken,
                ActorUserId = access.UserId,
                ActorName = access.DisplayName,
                CreatedAt = DateTime.UtcNow,
            };
            _db.TaskStatusNotificationOutboxes.Add(statusNotification);
        }
        if (dueAtChanged && move == TaskDeadlinePolicy.MovePermission.OtherAuthorException)
            await SupersedeDeadlineRequestsAsync(new() { [id] = (oldDueAt, requestedDueAt) }, access, DateTime.UtcNow, ct);
        await _db.SaveChangesAsync(ct);
        await statusLease.CommitAsync(ct);
        await TaskChatMembership.SynchronizeExistingAsync(_db, [entity], ct);
        await NotifyRecurringTaskCreatedAsync(nextRecurringTask, access, ct);
        if (statusChanged || resultChanged || dueAtChanged)
        {
            var changeLabels = new List<string>();
            if (statusChanged)
            {
                changeLabels.Add($"Статус: {TaskStatusLabel(oldStatus)} -> {TaskStatusLabel(entity.Status)}");
            }

            if (resultChanged)
            {
                changeLabels.Add($"Результат: {FormatChangeValue(oldResult)} -> {FormatChangeValue(entity.Result)}");
            }

            if (dueAtChanged)
            {
                changeLabels.Add($"Срок: {FormatHistoryDateTime(oldDueAt)} -> {FormatHistoryDateTime(entity.DueAt)}");
            }

            await AppendTaskChatSystemMessagesAsync([(entity.Id, (IReadOnlyList<string>)changeLabels)], access, ct);

            if (!approvalRequested)
            {
                if (becameCancelled)
                {
                    await _notificationService.NotifyTaskCancelledAsync(entity, access.DisplayName, access.UserId, "Отменена", ct);
                }
                else
                {
                    if (statusNotification?.EventType == TaskCompletionNotificationPolicy.CoalescedEventType)
                        await _notificationService.NotifyTaskChangedForCompletionEventAsync(entity, changeLabels, access.DisplayName, access.UserId, statusNotification.EventKey, ct);
                    else
                        await _notificationService.NotifyTaskChangedAsync(entity, changeLabels, access.DisplayName, access.UserId, null, ct);
                }
            }
        }

        await SafeSyncExternalCalendarTaskAsync(entity.Id, ct);
        await _realtimePublisher.PublishTaskJournalChangedAsync(ct);
        if (statusNotification is not null && _notificationService is IDurableTaskStatusNotificationService durableNotifications)
        {
            try
            {
                var processor = new TaskStatusNotificationDispatchProcessor(_db, durableNotifications, logger: _statusDispatchLogger);
                await processor.ProcessAsync(statusNotification.Id, ct);
            }
            catch (Exception error) when (error is not OperationCanceledException)
            {
                _statusDispatchLogger?.LogWarning(error, "Task status notification event {EventId} remains queued.", statusNotification.Id);
            }
        }
        return Ok(Map(entity, completionApprovalRequired: requiresApproval));
    }

    [HttpPatch("{id:int}/control")]
    public async Task<ActionResult<TaskJournalItemDto>> UpdateControl(int id, [FromBody] UpdateTaskJournalControlRequest request, CancellationToken ct)
    {
        var access = await GetTaskAccessAsync(ct);
        if (access is null)
        {
            return Unauthorized();
        }

        if (!access.IsAdmin
            && access.Permission?.CanEdit != true
            && access.Permission?.CanEditOthers != true)
        {
            return Forbid();
        }

        var entity = await BuildVisibleTasksQuery(access).FirstOrDefaultAsync(item => item.Id == id, ct);
        if (entity is null)
        {
            return NotFound();
        }

        var settings = await GetTaskJournalSettingsAsync(ct);
        if (!CanFullyModifyTask(
                entity,
                access,
                access.Permission?.CanEdit == true,
                access.Permission?.CanEditOthers == true,
                settings))
        {
            return Forbid();
        }

        var changed = ApplyTaskControlState(entity, request.IsUnderControl, access);
        var observerAdded = false;
        if (request.IsUnderControl && !IsTaskAuthor(entity, access.UserId) && !IsTaskExecutor(entity, access.UserId))
        {
            observerAdded = await EnsureTaskObserverAsync(entity, access.UserId, ct);
        }

        if (!changed && !observerAdded)
        {
            return Ok(Map(entity));
        }

        entity.UpdatedAt = DateTime.UtcNow;
        AddTaskHistory(
            entity,
            access,
            request.IsUnderControl
                ? "Задача поставлена на контроль."
                : "Задача снята с контроля.",
            new { request.IsUnderControl, observerAdded });
        await _db.SaveChangesAsync(ct);

        await _notificationService.NotifyTaskChangedAsync(
            entity,
            [request.IsUnderControl ? "контроль: включен" : "контроль: выключен"],
            access.DisplayName,
            access.UserId,
            null,
            ct);
        await _realtimePublisher.PublishTaskJournalChangedAsync(ct);
        return Ok(Map(entity));
    }

    private static bool CanRequestBulkEdit(TaskAccess access, BulkUpdateTaskJournalItemsRequest request)
        => access.IsAdmin || (!request.AuthorUserId.HasValue && (access.Permission?.CanEdit == true
            || request.HasClientBinding && access.Permission?.CanEditOthers == true));

    private async Task<(TaskClientBinding? Binding, TaskBillingDecision? FirstBilling, string? Error)>
        PrepareBulkTaskBindingAsync(BulkUpdateTaskJournalItemsRequest request, List<TaskJournalItem> tasks,
            TaskJournalSettingsDto settings, CancellationToken ct)
    {
        if (request.ClientId is <= 0 || request.LegalEntityId is <= 0 || request.ClientCaseId is <= 0
            || request.ClientId.HasValue == request.LegalEntityId.HasValue)
            return (null, null, "Укажите одного контрагента задачи: клиента или юрлицо.");

        var draft = new UpsertTaskJournalItemRequest
        {
            ClientId = request.ClientId,
            LegalEntityId = request.LegalEntityId,
            ClientCaseId = request.ClientCaseId,
            ClientBillingClassification = request.ClientBillingClassification,
        };
        var binding = await ResolveClientBindingAsync(draft, ct, requireVisibleTarget: true);
        if (binding.Error is not null) return (null, null, binding.Error);
        if (BuildObjectName(binding.OwnerName, binding.ClientCaseTitle).Length > 300)
            return (null, null, "Название клиента и дела превышает 300 символов.");

        var changed = tasks.Where(task => ChangesTaskBinding(task, binding)).ToList();
        var attachIds = changed.Where(task => CanAddFirstContractCase(task, binding)).Select(task => task.Id).ToArray();
        var allowed = await TaskInvoiceScope.MatchingTasksAsync(_db, User, attachIds, false, ct);
        foreach (var task in changed)
        {
            if (ValidateTaskBindingChange(task, binding, allowed.Contains(task.Id)) is { } error) return (null, null, error);
            if (task.ContractorPaymentId.HasValue || task.ContractorPaymentEnabled || task.ContractorPaymentOnResult
                || task.ContractorPaymentAmount.GetValueOrDefault() != 0 || task.ContractorPaymentDueDate.HasValue
                || task.ContractorPaymentResultDelayDays.GetValueOrDefault() != 0)
                return (null, null, DescribeTaskBillingProtection("contractorPaymentProtected", null));
            if (!binding.ClientCaseId.HasValue && task.ClientBillingClassification == TaskClientBillingClassification.Billable)
                return (null, null, "Для клиентской платной задачи обязательно выберите дело.");
        }

        TaskBillingDecision? firstBilling = null;
        var firstBinding = changed.Any(task => !task.ClientId.HasValue && !task.LegalEntityId.HasValue);
        if (firstBinding || request.ClientBillingClassification is not null)
        {
            if (!TaskClientBillingClassification.IsDecision(request.ClientBillingClassification))
                return (null, null, "При привязке клиента укажите, оплачивается ли задача.");
            firstBilling = await ResolveTaskBillingDecisionAsync(draft, binding, ct);
            if (firstBilling.Error is not null) return (null, null, firstBilling.Error);
            if (firstBinding && firstBilling.Classification == TaskClientBillingClassification.Billable
                && settings.RequireContractOnTaskCreation && binding.ClientCaseId.HasValue
                && await CurrentTaskContracts(binding.ClientId, binding.LegalEntityId)
                    .AnyAsync(contract => contract.Status == ContractStatus.Concluded, ct))
                return (null, null, "Для привязки задачи к делу откройте карточку и выберите действующий договор.");
        }

        if (changed.Count > 0 && await HasHistoricalTaskPayoutAsync(changed.Select(task => task.Id).ToHashSet(), ct))
            return (null, null, DescribeTaskBillingProtection("contractorPaymentProtected", null));
        return (binding, firstBilling, null);
    }

    private async Task<bool> HasHistoricalTaskPayoutAsync(HashSet<int> ids, CancellationToken ct)
    {
        // Legacy payouts can refer to tasks only through payment notes, even after archival.
        var notes = _db.Payments.IgnoreQueryFilters().AsNoTracking()
            .Where(payment => payment.SystemNotes != null && payment.SystemNotes.Contains(TaskContractorPaymentLinks.Prefix))
            .Select(payment => payment.SystemNotes);
        await foreach (var note in notes.AsAsyncEnumerable().WithCancellation(ct))
            if (ReadContractorPaymentTaskIds(note).Any(ids.Contains)) return true;
        return false;
    }

    [HttpPost("bulk")]
    public async Task<ActionResult<object>> BulkUpdateTasks([FromBody] BulkUpdateTaskJournalItemsRequest request, CancellationToken ct)
    {
        var access = await GetTaskAccessAsync(ct);
        if (access is null)
        {
            return Unauthorized();
        }

        var atomic = request.HasAuthorOrBindingChange;
        if (request.BillingClassification is not null || request.IncludeCompleted
            || !atomic && request.ExpectedUpdatedAtById is not null
            || atomic && request.AllowContractClassification)
        {
            return await BulkUpdateTaskBillingAsync(request, access, ct);
        }

        if (!CanRequestBulkEdit(access, request))
        {
            return Forbid();
        }

        if (atomic && (request.Ids is not { Count: > 0 and <= 500 } || request.Ids.Any(id => id <= 0)))
            return BadRequest(new { message = "Выберите от 1 до 500 задач." });

        var ids = request.Ids
            .Where(id => id > 0)
            .Distinct()
            .Take(500)
            .ToList();
        if (ids.Count == 0)
        {
            return BadRequest(new { message = "Выберите задачи для массового изменения." });
        }

        var hasAssigneeChange = request.AssigneeUserId.HasValue;
        var hasPriorityChange = !string.IsNullOrWhiteSpace(request.Priority);
        var hasStatusChange = !string.IsNullOrWhiteSpace(request.Status);
        var hasDueAtChange = request.DueAt.HasValue;
        if (!atomic && !hasAssigneeChange && !hasPriorityChange && !hasStatusChange && !hasDueAtChange)
        {
            return BadRequest(new { message = "Укажите хотя бы одно массовое изменение." });
        }

        User? assignee = null;
        if (hasAssigneeChange)
        {
            assignee = await _db.Users
                .FirstOrDefaultAsync(item => item.Id == request.AssigneeUserId!.Value && item.IsActive && item.IsApproved, ct);
            if (assignee is null)
            {
                return BadRequest(new { message = "Указанный исполнитель не найден." });
            }
        }

        var nextPriority = hasPriorityChange
            ? NormalizeEnumValue(request.Priority, AllowedPriorities, string.Empty)
            : null;
        if (hasPriorityChange && string.IsNullOrWhiteSpace(nextPriority))
        {
            return BadRequest(new { message = "Некорректный приоритет задачи." });
        }

        var nextStatus = hasStatusChange
            ? NormalizeEnumValue(request.Status, AllowedStatuses, string.Empty)
            : null;
        if (hasStatusChange && string.IsNullOrWhiteSpace(nextStatus))
        {
            return BadRequest(new { message = "Некорректный статус задачи." });
        }

        if (string.Equals(nextStatus, "approved", StringComparison.OrdinalIgnoreCase))
        {
            return BadRequest(new { message = "Массовое согласование задач запрещено. Согласующий должен принимать решение по каждой задаче отдельно." });
        }
        var cancellation = ResolveCancellation(null, nextStatus, request.CancellationReason);
        if (cancellation.Error is not null) return cancellation.Error;

        if (hasDueAtChange && request.DueAt == default)
        {
            return BadRequest(new { message = "Укажите корректный срок задачи." });
        }

        var settings = await GetTaskJournalSettingsAsync(ct);
        // Keep the request count even when PostgreSQL narrows the lock set to visible tasks.
        var requested = ids.Count;
        await using var updateTransaction = atomic || hasAssigneeChange || (settings.RestrictExecutorDeadlineChanges && hasDueAtChange) || cancellation.Reason is not null
            ? await _db.Database.BeginTransactionAsync(IsolationLevel.ReadCommitted, ct)
            : null;
        if (updateTransaction is not null)
        {
            if (_db.Database.IsNpgsql())
            {
                ids = await BuildVisibleTaskBaseQuery(access).Where(task => ids.Contains(task.Id))
                    .Select(task => task.Id).ToListAsync(ct);
                // Chat publication locks threads before tasks. Follow the same order while changing ownership.
                if (atomic && ids.Count > 0)
                    await _db.Database.SqlQuery<int>($"SELECT 1 FROM \"InternalChatThreads\" WHERE \"TaskJournalItemId\" = ANY({ids.ToArray()}) ORDER BY \"Id\" FOR UPDATE").ToListAsync(ct);
                if (ids.Count > 0)
                    await _db.Database.SqlQuery<int>($"SELECT 1 FROM \"TaskJournalItems\" WHERE \"Id\" = ANY({ids.ToArray()}) ORDER BY \"Id\" FOR UPDATE").ToListAsync(ct);
            }
            access = await GetTaskAccessAsync(ct);
            if (access is null || !CanRequestBulkEdit(access, request)) return Forbid();
            settings = await GetTaskJournalSettingsAsync(ct);
        }
        var entities = await BuildVisibleTasksQuery(access)
            .Where(task => ids.Contains(task.Id))
            .ToListAsync(ct);

        User? author = null;
        TaskClientBinding? binding = null;
        TaskBillingDecision? firstBilling = null;
        if (atomic)
        {
            if (entities.Count != requested || entities.Any(task => !CanFullyModifyTask(task, access,
                    access.Permission?.CanEdit == true, access.Permission?.CanEditOthers == true, settings)))
                return Forbid();
            if (request.ExpectedUpdatedAtById is not { } versions || versions.Count != requested)
                return BadRequest(new { message = "Обновите выбранные задачи перед массовым изменением." });
            foreach (var task in entities)
            {
                if (!versions.TryGetValue(task.Id, out var token) || !TryReadTaskVersion(token, out var expected))
                    return BadRequest(new { message = "Некорректная версия выбранной задачи. Обновите список." });
                if (expected?.Ticks != task.UpdatedAt?.Ticks)
                    return Conflict(new { message = "Одна из задач изменилась. Обновите список и повторите операцию." });
            }
            if (request.AuthorUserId is int authorId)
            {
                author = await FindTaskAuthorAsync(authorId, ct);
                if (author is null) return BadRequest(new { message = "Выбранный постановщик не найден или неактивен." });
            }
            if (request.HasClientBinding)
            {
                var prepared = await PrepareBulkTaskBindingAsync(request, entities, settings, ct);
                if (prepared.Error is not null) return BadRequest(new { message = prepared.Error });
                binding = prepared.Binding;
                firstBilling = prepared.FirstBilling;
            }
        }

        var updated = 0;
        var deadlineSkipped = 0;
        var otherAuthorMoves = new Dictionary<int, (DateTime Previous, DateTime Current)>();
        var deadlinePolicy = CreateDeadlinePolicy(settings);
        var deadlineExceptions = hasDueAtChange && access.IsAdmin
            ? await deadlinePolicy.GetJournalExceptionsAsync(_db, access.UserId, ct) : default;
        var approvalReviewers = new Dictionary<int, TaskParticipantDraft?>();
        if (IsApprovalActiveStatus(nextStatus) || (hasAssigneeChange && nextStatus is null))
            await LoadCompletionReviewersAsync(entities.Where(task => IsApprovalActiveStatus(nextStatus ?? task.Status))
                .SelectMany(task => task.Participants.Where(step => step.Role == "approver")
                    .Select(step => step.UserId).Append(author?.Id ?? task.AuthorUserId))
                .Append(settings.CompletionApprovalReviewerUserId).Append(settings.CompletionApprovalBackupUserId), approvalReviewers, ct);
        var notifications = new List<(TaskJournalItem Task, IReadOnlyList<string> ChangeLabels, bool BecameCancelled, bool AssigneeChanged, int? PreviousAssigneeUserId, string? PreviousAssigneeName, TaskStatusNotificationOutbox? StatusNotification)>();
        var formerAuthors = new Dictionary<int, int?>();
        var plans = new List<(TaskJournalItem Task, bool ChangingExecutor, TaskDeadlinePolicy.MovePermission Move,
            string? NextResult, CompletionApprovalRoute? Route)>();
        var requestDueAt = request.DueAt.HasValue ? NormalizeUtcInstant(request.DueAt.Value) : (DateTime?)null;
        var requestedResult = NormalizeOptional(request.Result);
        var now = DateTime.UtcNow;
        foreach (var entity in entities)
        {
            var requiresFullEdit = hasAssigneeChange
                || hasPriorityChange
                || requestDueAt.HasValue && requestDueAt.Value != entity.DueAt
                || (hasStatusChange && !IsCompletionStatus(nextStatus));
            if (!atomic && requiresFullEdit
                && !CanFullyModifyTask(
                    entity,
                    access,
                    access.Permission?.CanEdit == true,
                    access.Permission?.CanEditOthers == true,
                    settings))
            {
                continue;
            }

            var executorIds = CompletionAssigneeIds(entity);
            if (assignee is not null) executorIds = executorIds.Append(assignee.Id);
            var requiresApproval = IsCompletionApprovalRequired(settings, executorIds);
            var changingExecutor = assignee is not null && (assignee.Id != entity.AssigneeUserId
                || CompletionAssigneeIds(entity).Any(id => id != assignee.Id));
            if (nextStatus is not null && (CompletionApprovalPreventsStatusChange(entity, nextStatus, requiresApproval)
                || !CanUpdateTaskStatus(entity, access, settings, nextStatus)))
            {
                continue;
            }

            var expectedDueAt = request.ExpectedDueAtById?.GetValueOrDefault(entity.Id);
            var nextAuthorId = author?.Id ?? entity.AuthorUserId;
            var move = deadlinePolicy.CheckJournalMove(entity, access.UserId, deadlineExceptions, nextAuthorId,
                assignee is null ? IsTaskExecutor(entity, access.UserId) : assignee.Id == access.UserId);
            if (requestDueAt.HasValue && CheckDirectDeadlineChange(deadlinePolicy, entity, requestDueAt.Value, expectedDueAt, move, nextStatus) is { } rejection)
            {
                if (atomic) return rejection;
                deadlineSkipped++;
                continue;
            }
            var nextResult = nextStatus is null ? null : NormalizeCompletionResult(nextStatus, requestedResult ?? entity.Result);
            CompletionApprovalRoute? completionRoute = null;
            if (requiresApproval)
            {
                if (IsApprovalActiveStatus(entity.Status) || entity.Status == "approved")
                {
                    if (hasAssigneeChange || nextStatus is not null
                        && (IsApprovalActiveStatus(nextStatus) || nextStatus is "approved" or "done")
                        && !string.Equals(NormalizeOptional(entity.Result), nextResult, StringComparison.Ordinal))
                        continue;
                }

                if (nextStatus is not null && ShouldRestartApprovalQueue(entity.Status, nextStatus))
                {
                    completionRoute = await ResolveExistingApprovalRouteAsync(entity, executorIds, access, settings, approvalReviewers, ct,
                        changingExecutor, nextAuthorId);
                    if (completionRoute is null || completionRoute.Error is not null) continue;
                }
            }
            else if (IsApprovalActiveStatus(nextStatus ?? entity.Status)
                && (!IsApprovalActiveStatus(entity.Status) || hasAssigneeChange)
                && await ManualQueueErrorAsync(OrderedApprovalSteps(entity).Select(item => item.UserId),
                    assignee is null ? CompletionAssigneeIds(entity) : [assignee.Id], approvalReviewers, ct) is not null)
                continue;

            if (nextStatus is not null)
            {
                var effectiveDueAt = requestDueAt ?? entity.DueAt;
                var statusValidation = completionRoute is null
                    ? ValidateStatusRules(nextStatus, nextResult, entity.Participants, settings.RequireCompletionResult)
                    : ValidateStatusRules(nextStatus, nextResult, 1, false, settings.RequireCompletionResult);
                if (ValidateRevisionDueAt(nextStatus, effectiveDueAt, now) is not null || statusValidation is not null)
                    continue;
            }

            plans.Add((entity, changingExecutor, move, nextResult, completionRoute));
        }

        // Validate the entire selection before changing tracked tasks, participants or history.
        if (atomic && plans.Count != requested)
            return BadRequest(new { message = "Не у всех выбранных задач можно изменить статус или участников. Проверьте результат и согласование." });
        foreach (var (entity, changingExecutor, move, nextResult, completionRoute) in plans)
        {
            var changes = new List<string>();
            var approvalRequested = false;
            var previousAssigneeUserId = entity.AssigneeUserId;
            var previousAssigneeName = entity.AssigneeName;
            var assigneeChanged = false;

            if (author is not null && entity.AuthorUserId != author.Id)
            {
                formerAuthors[entity.Id] = entity.AuthorUserId;
                var nextName = BuildUserDisplayName(author.FullName, author.Email);
                changes.Add($"Постановщик: {FormatChangeValue(entity.AuthorName)} -> {FormatChangeValue(nextName)}");
                entity.AuthorUserId = author.Id;
                entity.AuthorName = nextName;
            }
            if (binding is not null && ChangesTaskBinding(entity, binding))
            {
                var previousObjectName = entity.ObjectName;
                var decision = !entity.ClientId.HasValue && !entity.LegalEntityId.HasValue ? firstBilling : null;
                if (entity.ClientCaseId != binding.ClientCaseId)
                    entity.TagsJson = SerializeTaskTags(DeserializeList(entity.TagsJson));
                ApplyTaskClientBinding(entity, binding, decision, now);
                changes.Add($"Клиент/дело: {FormatChangeValue(previousObjectName)} -> {FormatChangeValue(entity.ObjectName)}");
                if (decision is not null)
                    changes.Add(decision.Classification == TaskClientBillingClassification.Billable
                        ? "Оплата клиента: платная задача" : "Оплата клиента: неоплачиваемая задача");
            }

            if (assignee is not null && ReplacePrimaryAssignee(entity, assignee, now))
            {
                assigneeChanged = true;
                changes.Add($"Исполнитель: {FormatChangeValue(previousAssigneeName)} -> {FormatChangeValue(entity.AssigneeName)}");
            }
            if ((formerAuthors.ContainsKey(entity.Id) || assigneeChanged && changingExecutor)
                && !IsApprovalActiveStatus(entity.Status) && entity.Status is not ("approved" or "done"))
                ClearApprovalDecisions(OrderedApprovalSteps(entity), now);

            if (nextPriority is not null && !string.Equals(entity.Priority, nextPriority, StringComparison.OrdinalIgnoreCase))
            {
                var oldPriority = entity.Priority;
                entity.Priority = nextPriority;
                changes.Add($"Приоритет: {TaskPriorityLabel(oldPriority)} -> {TaskPriorityLabel(entity.Priority)}");
            }

            if (requestDueAt.HasValue && entity.DueAt != requestDueAt.Value)
            {
                if (move == TaskDeadlinePolicy.MovePermission.OtherAuthorException)
                    otherAuthorMoves.Add(entity.Id, (entity.DueAt, requestDueAt.Value));
                changes.Add($"Срок: {FormatHistoryDateTime(entity.DueAt)} -> {FormatHistoryDateTime(requestDueAt.Value)}");
                entity.DueAt = requestDueAt.Value;
            }

            var becameDone = false;
            var becameCancelled = false;
            if (nextStatus is not null)
            {
                var oldStatus = entity.Status;
                var oldResult = entity.Result;
                if (completionRoute is not null) ApplyCompletionApprovalRoute(entity, completionRoute);
                var approvalQueueRestarted = ResetApprovalQueueIfStartingApproval(entity.Status, nextStatus, entity.Participants);
                becameDone = !string.Equals(entity.Status, "done", StringComparison.OrdinalIgnoreCase)
                    && string.Equals(nextStatus, "done", StringComparison.OrdinalIgnoreCase);
                becameCancelled = !string.Equals(entity.Status, "cancelled", StringComparison.OrdinalIgnoreCase)
                    && string.Equals(nextStatus, "cancelled", StringComparison.OrdinalIgnoreCase);
                entity.Status = nextStatus;
                approvalRequested = approvalQueueRestarted
                    || (!IsApprovalActiveStatus(oldStatus) && IsApprovalActiveStatus(entity.Status));
                if (approvalRequested && entity.ApprovalDueAt is null)
                {
                    var oldApprovalDueAt = entity.ApprovalDueAt;
                    entity.ApprovalDueAt = ResolveApprovalDueAt(nextStatus, null, settings.ApprovalDueDays, now);
                    changes.Add($"Срок согласования: {FormatOptionalDateTime(oldApprovalDueAt)} -> {FormatOptionalDateTime(entity.ApprovalDueAt)}");
                }
                if (requestedResult is not null
                    || (string.Equals(nextStatus, "done", StringComparison.OrdinalIgnoreCase)
                        && string.IsNullOrWhiteSpace(oldResult)))
                {
                    entity.Result = nextResult;
                }

                if (!string.Equals(oldStatus, entity.Status, StringComparison.OrdinalIgnoreCase))
                {
                    changes.Add($"Статус: {TaskStatusLabel(oldStatus)} -> {TaskStatusLabel(entity.Status)}");
                }

                if (!string.Equals(NormalizeOptional(oldResult), NormalizeOptional(entity.Result), StringComparison.Ordinal))
                {
                    changes.Add($"Результат: {FormatChangeValue(oldResult)} -> {FormatChangeValue(entity.Result)}");
                }

                if (approvalQueueRestarted)
                {
                    changes.Add("Очередь согласования: запущена заново");
                }
            }

            if (changes.Count == 0)
            {
                continue;
            }

            entity.UpdatedAt = now;
            AddTaskHistory(entity, access, $"Массовое изменение: {string.Join(", ", changes)}.");
            if (becameCancelled)
            {
                AddCancellationHistory(entity, access, cancellation.Reason);
                TaskBillingDefaults.Apply(entity, settings, now);
            }
            TaskStatusNotificationOutbox? statusNotification = null;
            if (approvalRequested || becameDone)
            {
                statusNotification = new TaskStatusNotificationOutbox
                {
                    TaskJournalItemId = entity.Id,
                    EventKey = $"task:{entity.Id}:status:{Guid.NewGuid():N}",
                    EventType = approvalRequested ? "approval"
                        : becameDone && entity.AuthorUserId.HasValue && entity.AuthorUserId != access.UserId
                            && !assigneeChanged && !formerAuthors.ContainsKey(entity.Id) && IsPureTaskCompletionChange(changes, null)
                            ? TaskCompletionNotificationPolicy.CoalescedEventType : TaskCompletionNotificationPolicy.OrdinaryEventType,
                    ApprovalParticipant = approvalRequested ? GetPendingTaskApprover(entity) : null,
                    StatusTransitionToken = entity.StatusTransitionToken,
                    ActorUserId = access.UserId,
                    ActorName = access.DisplayName,
                    CreatedAt = now,
                };
                _db.TaskStatusNotificationOutboxes.Add(statusNotification);
            }
            updated++;
            notifications.Add((entity, changes, becameCancelled, assigneeChanged, previousAssigneeUserId, previousAssigneeName, statusNotification));
        }

        if (otherAuthorMoves.Count > 0)
            await SupersedeDeadlineRequestsAsync(otherAuthorMoves, access, now, ct);
        await _db.SaveChangesAsync(ct);
        var pendingDeadlineRequests = await ReroutePendingDeadlinesAsync(
            notifications.Where(item => item.AssigneeChanged && !formerAuthors.ContainsKey(item.Task.Id)).Select(item => item.Task).ToList(),
            deadlinePolicy, authorChanged: false, now, ct);
        if (formerAuthors.Count > 0)
            pendingDeadlineRequests.AddRange(await ReroutePendingDeadlinesAsync(
                entities.Where(task => formerAuthors.ContainsKey(task.Id)).ToList(), deadlinePolicy, authorChanged: true, now, ct));

        async Task SynchronizeChatsAsync()
        {
            await TaskChatMembership.SynchronizeExistingAsync(_db, notifications.Select(item => item.Task).ToList(), ct);
            await AppendTaskChatSystemMessagesAsync(
                notifications.Select(item => (item.Task.Id, item.ChangeLabels)).ToList(), access, ct);
        }
        if (atomic) await SynchronizeChatsAsync();
        if (updateTransaction is not null)
        {
            await updateTransaction.CommitAsync(ct);
            await updateTransaction.DisposeAsync();
        }
        if (!atomic) await SynchronizeChatsAsync();
        foreach (var notification in notifications)
        {
            IReadOnlyCollection<int>? formerAuthorRecipientIds = formerAuthors.GetValueOrDefault(notification.Task.Id) is int oldAuthor
                ? [oldAuthor] : null;
            if (notification.BecameCancelled)
            {
                await _notificationService.NotifyTaskCancelledAsync(
                    notification.Task,
                    access.DisplayName,
                    access.UserId,
                    "Отменена",
                    ct);
            }
            else if (notification.AssigneeChanged)
            {
                await _notificationService.NotifyTaskReassignedAsync(
                    notification.Task,
                    notification.PreviousAssigneeUserId,
                    notification.PreviousAssigneeName,
                    notification.ChangeLabels,
                    access.DisplayName,
                    access.UserId,
                    null,
                    ct,
                    formerAuthorRecipientIds);
            }
            else
            {
                if (notification.StatusNotification?.EventType == TaskCompletionNotificationPolicy.CoalescedEventType)
                    await _notificationService.NotifyTaskChangedForCompletionEventAsync(notification.Task, notification.ChangeLabels,
                        access.DisplayName, access.UserId, notification.StatusNotification.EventKey, ct);
                else
                    await _notificationService.NotifyTaskChangedAsync(notification.Task, notification.ChangeLabels,
                        access.DisplayName, access.UserId, null, ct, formerAuthorRecipientIds);
            }

            if (notification.StatusNotification is not null && _notificationService is IDurableTaskStatusNotificationService durableNotifications)
            {
                try
                {
                    var processor = new TaskStatusNotificationDispatchProcessor(_db, durableNotifications, logger: _statusDispatchLogger);
                    await processor.ProcessAsync(notification.StatusNotification.Id, ct);
                }
                catch (Exception error) when (error is not OperationCanceledException)
                {
                    _statusDispatchLogger?.LogWarning(error, "Task status notification event {EventId} remains queued.", notification.StatusNotification.Id);
                }
            }

            await NotifyTaskScheduleConflictIfNeededAsync(notification.Task, access, ct);
            await SafeSyncExternalCalendarTaskAsync(notification.Task.Id, ct);
        }
        if (updated > 0)
        {
            await _realtimePublisher.PublishTaskJournalChangedAsync(ct);
        }

        await DispatchDeadlineReviewersAsync(pendingDeadlineRequests, ct);
        return Ok(new
        {
            requested,
            updated,
            skipped = requested - updated,
            deadlineSkipped,
        });
    }

    [HttpPost("bulk/billing-preview")]
    public async Task<ActionResult<object>> PreviewTaskBilling([FromBody] BulkUpdateTaskJournalItemsRequest request, CancellationToken ct)
    {
        var access = await GetTaskAccessAsync(ct);
        return access is null ? Unauthorized() : await BulkUpdateTaskBillingAsync(request, access, ct, preview: true);
    }

    private async Task<ActionResult<object>> BulkUpdateTaskBillingAsync(
        BulkUpdateTaskJournalItemsRequest request,
        TaskAccess access,
        CancellationToken ct,
        bool preview = false)
    {
        if (!access.IsAdmin && access.Permission?.CanEdit != true && access.Permission?.CanEditOthers != true)
        {
            return Forbid();
        }

        if (request.HasAuthorOrBindingChange || !TaskClientBillingClassification.IsDecision(request.BillingClassification)
            || request.AssigneeUserId.HasValue || request.Priority is not null || request.Status is not null
            || request.DueAt.HasValue || request.Result is not null)
        {
            return BadRequest(new { message = "Смена учёта выполняется отдельно от остальных массовых изменений." });
        }

        if (request.Ids is null || request.Ids.Count == 0)
        {
            return BadRequest(new { message = "Выберите задачи для массовой смены учёта." });
        }
        if (request.Ids.Count > 500)
        {
            return BadRequest(new { message = "За один раз можно изменить учёт не более 500 выбранных задач." });
        }
        if (request.Ids.Any(id => id <= 0))
        {
            return BadRequest(new { message = "Выберите задачи для массовой смены учёта." });
        }
        var ids = request.Ids.Distinct().OrderBy(id => id).ToArray();

        if (request.ExpectedUpdatedAtById is null
            || request.ExpectedUpdatedAtById.Count != ids.Length
            || ids.Any(id => !request.ExpectedUpdatedAtById.ContainsKey(id)))
        {
            return BadRequest(new { message = "Обновите выбранные задачи перед сменой учёта." });
        }

        var expected = new Dictionary<int, DateTime?>();
        foreach (var id in ids)
        {
            var token = request.ExpectedUpdatedAtById[id];
            if (token is null)
            {
                expected[id] = null;
            }
            else if (DateTime.TryParseExact(token, "O", CultureInfo.InvariantCulture,
                         DateTimeStyles.RoundtripKind, out var timestamp) && timestamp.Kind == DateTimeKind.Utc)
            {
                expected[id] = timestamp;
            }
            else
            {
                return BadRequest(new { message = "Некорректная версия выбранной задачи. Обновите список." });
            }
        }

        var classification = TaskClientBillingClassification.NormalizeDecision(request.BillingClassification);
        var billingReason = request.BillingReason?.Trim();
        if (request.ConfirmedContractReview && !access.IsAdmin) return Forbid();
        if (request.ConfirmedContractReview && !request.CoveredByContract)
            return BadRequest(new { message = "Сверка истории применяется только к работе, уже учтённой в договоре." });
        if (request.BillingReason?.Length > 300 || request.CoveredByContract
            && (string.IsNullOrWhiteSpace(billingReason) || !request.AllowContractClassification
                || classification != TaskClientBillingClassification.Internal))
            return BadRequest(new { message = "Для отметки об учтённой работе выберите договорную задачу и укажите причину (до 300 символов)." });
        var results = ids.Select(id => new TaskBulkBillingRowResultDto
        {
            Id = id,
            Outcome = "skipped",
            Reason = "notAvailable",
        }).ToDictionary(row => row.Id);
        var changedIds = new List<int>();
        if (!preview && _db.ChangeTracker.HasChanges())
        {
            throw new InvalidOperationException("Bulk task billing requires a context without unrelated pending changes.");
        }
        try
        {
            await using var transaction = preview ? null : _db.Database.IsNpgsql()
                ? await _db.Database.BeginTransactionAsync(IsolationLevel.ReadCommitted, ct)
                : await _db.Database.BeginTransactionAsync(ct);
            var allowContractClassification = false;
            if (request.AllowContractClassification)
            {
                allowContractClassification = (preview || await LockTaskContractBillingPolicyAsync(ct, shared: true) == 1)
                    && await _db.SystemSettings.AsNoTracking()
                    .Where(item => item.Key == ContractTaskBillingModeSettingKey)
                    .Select(item => item.Value).FirstOrDefaultAsync(ct) == AllowFutureContractClassification;
            }
            var preliminary = await BuildVisibleTaskBaseQuery(access).AsNoTracking()
                .Where(task => ids.Contains(task.Id))
                .Select(task => new { task.Id, task.BillingContractId, task.BillingModeSnapshot }).ToArrayAsync(ct);
            var visibleIds = preliminary.Select(task => task.Id).ToArray();
            var preliminaryContractIds = preliminary.Where(task => task.BillingContractId.HasValue)
                .Select(task => task.BillingContractId!.Value).Distinct().OrderBy(id => id).ToArray();
            int[] contractRoots = preview && allowContractClassification ? preliminaryContractIds : [];
            if (!preview && allowContractClassification)
            {
                var contractAccess = await _db.ResolveSectionAccessAsync(User, RolePermissionCatalog.Contracts, ct);
                var preliminaryEligibility = request.ConfirmedContractReview
                    ? await GetContractTaskBillingEligibilityAsync(visibleIds, preliminaryContractIds, contractAccess?.Visibility, ct, confirmedReview: true)
                    : await GetContractTaskBillingEligibilityAsync(visibleIds, preliminaryContractIds, contractAccess?.Visibility, ct);
                // A historical foreign or hidden contract must never grant a raw financial root lease.
                contractRoots = preliminary.Where(task => preliminaryEligibility.Eligible.Contains(task.Id))
                    .Select(task => task.BillingContractId!.Value).Distinct().OrderBy(id => id).ToArray();
            }
            if (!preview && _db.Database.IsNpgsql() && contractRoots.Length > 0)
            {
                // New opt-in path never waits while holding a root needed by a legacy task-first writer.
                await _db.Database.SqlQuery<int>($"SELECT \"Id\" FROM \"Contracts\" WHERE \"Id\" = ANY({contractRoots}) ORDER BY \"Id\" FOR UPDATE NOWAIT")
                    .ToListAsync(ct);
            }
            if (!preview && visibleIds.Length > 0)
            {
                if (_db.Database.IsNpgsql() && contractRoots.Length > 0)
                {
                    await _db.Database.SqlQuery<int>($"SELECT \"Id\" FROM \"TaskJournalItems\" WHERE \"Id\" = ANY({visibleIds}) ORDER BY \"Id\" FOR UPDATE NOWAIT")
                        .ToListAsync(ct);
                }
                else if (_db.Database.IsNpgsql())
                {
                    await _db.Database.SqlQuery<int>($"SELECT \"Id\" FROM \"TaskJournalItems\" WHERE \"Id\" = ANY({visibleIds}) ORDER BY \"Id\" FOR UPDATE")
                        .ToListAsync(ct);
                }
                else if (_db.Database.IsSqlite())
                {
                    // As in bulk deletion, acquire the owned write lock before reading decisions.
                    await _db.TaskJournalItems.Where(task => visibleIds.Contains(task.Id))
                        .ExecuteUpdateAsync(update => update.SetProperty(task => task.UpdatedAt, task => task.UpdatedAt), ct);
                }
            }

            // Authority and persisted row state must be read again after waiting for billing locks.
            var freshAccess = await GetTaskAccessAsync(ct);
            if (freshAccess is null) return Unauthorized();
            access = freshAccess;
            if (!access.IsAdmin && access.Permission?.CanEdit != true && access.Permission?.CanEditOthers != true)
            {
                return Forbid();
            }
            var settings = await GetTaskJournalSettingsAsync(ct);
            var entities = await BuildVisibleTaskBaseQuery(access).AsNoTracking()
                .Include(task => task.Participants)
                .Where(task => visibleIds.Contains(task.Id)).OrderBy(task => task.Id).ToListAsync(ct);
            var freshVisibleIds = entities.Select(task => task.Id).ToArray();
            HashSet<int> validBillableIds = classification == TaskClientBillingClassification.Billable
                ? (await _db.TaskJournalItems.AsNoTracking().Where(task => freshVisibleIds.Contains(task.Id)
                    && task.ClientCaseId.HasValue
                    && (task.ClientId.HasValue && !task.LegalEntityId.HasValue
                        && _db.Clients.Any(client => client.Id == task.ClientId.Value)
                        && _db.ClientCases.Any(clientCase => clientCase.Id == task.ClientCaseId.Value && clientCase.ClientId == task.ClientId.Value)
                        || task.LegalEntityId.HasValue && !task.ClientId.HasValue
                        && _db.LegalEntities.Any(company => company.Id == task.LegalEntityId.Value)
                        && _db.ClientCases.Any(clientCase => clientCase.Id == task.ClientCaseId.Value && clientCase.LegalEntityId == task.LegalEntityId.Value)))
                    .Select(task => task.Id).ToArrayAsync(ct)).ToHashSet()
                : [];
            var originalContracts = preliminary.ToDictionary(task => task.Id);
            var changedContractIds = entities.Where(task => originalContracts[task.Id].BillingContractId != task.BillingContractId
                    || originalContracts[task.Id].BillingModeSnapshot != task.BillingModeSnapshot)
                .Select(task => task.Id).ToHashSet();
            if (request.ConfirmedContractReview && !access.IsAdmin) return Forbid();
            var freshContractAccess = allowContractClassification
                ? await _db.ResolveSectionAccessAsync(User, RolePermissionCatalog.Contracts, ct) : null;
            var contractEligibility = allowContractClassification
                ? await GetContractTaskBillingEligibilityAsync(freshVisibleIds, preliminaryContractIds, freshContractAccess?.Visibility, ct, explainFinancialHistory: true,
                    confirmedReview: request.ConfirmedContractReview)
                : (Eligible: new HashSet<int>(), FinancialHistory: new HashSet<int>());
            var allowedContractRoots = contractRoots.ToHashSet();
            var payoutTaskIds = entities.Where(task => task.ContractorPaymentId.HasValue)
                .GroupBy(task => task.ContractorPaymentId!.Value)
                .ToDictionary(group => group.Key, group => group.Select(task => task.Id).ToArray());
            var payoutIds = payoutTaskIds.Keys.ToArray();
            var selectedIds = freshVisibleIds.ToHashSet();
            var protectedContractorTasks = new HashSet<int>();
            var paidContractorTasks = new HashSet<int>();
            if (freshVisibleIds.Length > 0)
            {
                // One streaming pass, rather than a task/payment cross join or one lookup per
                // task. Raw payout links stay protected even when their payment is unavailable.
                // Legacy markers have no index; scan their candidates once and parse complete
                // decimal IDs so task 1 never matches task 11. No financial navigation is loaded.
                var payoutFacts = _db.Payments.IgnoreQueryFilters().AsNoTracking()
                    .Where(payment => payoutIds.Contains(payment.Id)
                        || payment.SystemNotes != null && payment.SystemNotes.Contains(TaskContractorPaymentLinks.Prefix))
                    .Select(payment => new
                    {
                        payment.Id,
                        payment.SystemNotes,
                        Paid = payment.PaidAmount > 0m || payment.IsPaid || payment.Status == PaymentStatus.Completed
                            || payment.PaidDate.HasValue || payment.LastPaymentDate.HasValue,
                    });
                await foreach (var fact in payoutFacts.AsAsyncEnumerable().WithCancellation(ct))
                {
                    if (payoutTaskIds.TryGetValue(fact.Id, out var linkedTaskIds))
                    {
                        foreach (var id in linkedTaskIds)
                        {
                            protectedContractorTasks.Add(id);
                            if (fact.Paid) paidContractorTasks.Add(id);
                        }
                    }
                    foreach (var id in TaskContractorPaymentLinks.ReadTaskIds(fact.SystemNotes))
                    {
                        if (!selectedIds.Contains(id)) continue;
                        protectedContractorTasks.Add(id);
                        if (fact.Paid) paidContractorTasks.Add(id);
                    }
                }
            }
            var tracked = _db.ChangeTracker.Entries<TaskJournalItem>().ToDictionary(entry => entry.Entity.Id);
            var now = DateTime.UtcNow;
            foreach (var entity in entities)
            {
                var result = results[entity.Id];
                result.UpdatedAt = entity.UpdatedAt.HasValue ? ToIso(entity.UpdatedAt.Value) : null;
                string? reason = null;
                if (!CanFullyModifyTask(entity, access, access.Permission?.CanEdit == true,
                        access.Permission?.CanEditOthers == true, settings)) reason = "forbidden";
                else if (entity.BillingInvoiceId.HasValue) reason = "invoiced";
                else if (paidContractorTasks.Contains(entity.Id)) reason = "paid";
                else if (entity.ContractorPaymentId.HasValue || protectedContractorTasks.Contains(entity.Id)) reason = "contractorPaymentProtected";
                else if (string.Equals(entity.Status, "done", StringComparison.OrdinalIgnoreCase)
                         && entity.ContractorPaymentEnabled && entity.ContractorPaymentOnResult) reason = "contractorPaymentProtected";
                else if (changedContractIds.Contains(entity.Id)) reason = "versionConflict";
                else if (request.CoveredByContract && !entity.BillingContractId.HasValue)
                {
                    reason = "contractual";
                    result.ContractBlock = ContractBillingReviewRequired;
                    result.ContractDetail = "В задаче нет договора. Для разовой работы выберите внутренний учёт.";
                }
                else if ((entity.BillingContractId.HasValue || !string.IsNullOrEmpty(entity.BillingModeSnapshot))
                         && (entity.ContractorPaymentEnabled || entity.ContractorPaymentAmount.HasValue && entity.ContractorPaymentAmount != 0m
                             || entity.ContractorPaymentDueDate.HasValue || entity.ContractorPaymentOnResult
                             || entity.ContractorPaymentResultDelayDays.HasValue && entity.ContractorPaymentResultDelayDays != 0)) reason = "contractorPaymentProtected";
                else if ((entity.BillingContractId.HasValue || !string.IsNullOrEmpty(entity.BillingModeSnapshot))
                         && (!contractEligibility.Eligible.Contains(entity.Id)
                             || entity.BillingContractId is not int billingContractId || !allowedContractRoots.Contains(billingContractId)))
                {
                    reason = "contractual";
                    result.ContractBlock = !request.AllowContractClassification
                        ? ContractBillingNotIncluded
                        : !allowContractClassification ? ContractBillingPolicyDisabled
                        : contractEligibility.FinancialHistory.Contains(entity.Id) ? ContractBillingFinancialHistory
                        : ContractBillingReviewRequired;
                }
                else if (!AllowedStatuses.Contains(entity.Status)) reason = "unsupportedStatus";
                else if (string.Equals(entity.Status, "cancelled", StringComparison.OrdinalIgnoreCase)) reason = "cancelled";
                else if (!request.IncludeCompleted && string.Equals(entity.Status, "done", StringComparison.OrdinalIgnoreCase)) reason = "completedExcluded";
                else if (entity.ClientBillingClassification is not (TaskClientBillingClassification.Legacy
                             or TaskClientBillingClassification.Billable or TaskClientBillingClassification.Internal)) reason = "unknownClassification";
                else if (classification == TaskClientBillingClassification.Billable && !validBillableIds.Contains(entity.Id)) reason = "clientCaseRequired";

                if (reason is not null)
                {
                    result.Reason = reason;
                    if (reason == "versionConflict") result.Outcome = "conflict";
                    continue;
                }
                if (entity.ClientBillingClassification == classification)
                {
                    // A lost response may repeat a completed decision with its old token.
                    result.Outcome = "unchanged";
                    result.Reason = null;
                    continue;
                }
                if (entity.UpdatedAt?.Ticks != expected[entity.Id]?.Ticks)
                {
                    result.Outcome = "conflict";
                    result.Reason = "versionConflict";
                    continue;
                }

                if (preview)
                {
                    result.Outcome = "eligible";
                    result.Reason = null;
                    continue;
                }

                var previousClassification = entity.ClientBillingClassification;
                var previousStatus = DescribeTaskBillingStatus(ResolveTaskBillingStatus(entity), entity.BillingContractId.HasValue);
                var previousDecisionAt = entity.BillingDecisionAt;
                var mutation = entity;
                if (tracked.TryGetValue(entity.Id, out var entry))
                {
                    // The controller may have a previously read task; do not make it authoritative.
                    entry.CurrentValues.SetValues(entity);
                    entry.OriginalValues.SetValues(entity);
                    entry.State = EntityState.Unchanged;
                    mutation = entry.Entity;
                }
                else _db.Entry(mutation).State = EntityState.Unchanged;
                mutation.ClientBillingClassification = classification;
                mutation.BillingDecisionAt = now;
                mutation.UpdatedAt = now;
                AddTaskHistory(mutation, access,
                    $"Учёт задачи изменён: {previousStatus} → {DescribeTaskBillingStatus(ResolveTaskBillingStatus(mutation), mutation.BillingContractId.HasValue)}."
                        + BillingReasonText(billingReason, request.CoveredByContract)
                        + (request.ConfirmedContractReview ? " Администратор подтвердил сверку документов по договору." : string.Empty),
                    new
                    {
                        previousClassification,
                        previousDecisionAt,
                        classification,
                        mutation.BillingContractId,
                        mutation.BillingModeSnapshot,
                        billingReason,
                        request.CoveredByContract,
                        request.ConfirmedContractReview
                    });
                changedIds.Add(entity.Id);
                result.Outcome = "updated";
                result.Reason = null;
            }

            await ExplainContractBlocksAsync(results, freshContractAccess?.Visibility, ct);
            if (changedIds.Count > 0)
            {
                await _db.SaveChangesAsync(ct);
                // Audit may replace UpdatedAt; PostgreSQL also persists only microsecond precision.
                var persisted = await _db.TaskJournalItems.AsNoTracking().Where(task => changedIds.Contains(task.Id))
                    .Select(task => new { task.Id, task.UpdatedAt }).ToListAsync(ct);
                foreach (var row in persisted)
                    results[row.Id].UpdatedAt = row.UpdatedAt.HasValue ? ToIso(row.UpdatedAt.Value) : null;
            }
            if (transaction is not null) await transaction.CommitAsync(ct);
        }
        catch (Exception error) when (IsTaskBillingWriteConflict(error))
        {
            return Conflict(new { message = "Задачи изменились одновременно с другой операцией. Обновите список и повторите смену учёта." });
        }

        // A publisher failure cannot turn an already committed change into a claimed rollback.
        if (changedIds.Count > 0) await _realtimePublisher.PublishTaskJournalChangedAsync(ct);
        var items = ids.Select(id => results[id]).ToArray();
        if (preview)
        {
            return Ok(new TaskBulkBillingPreviewDto
            {
                Requested = ids.Length,
                Items = items,
            });
        }
        return Ok(new TaskBulkBillingResultDto
        {
            Requested = ids.Length,
            Updated = items.Count(row => row.Outcome == "updated"),
            Unchanged = items.Count(row => row.Outcome == "unchanged"),
            Skipped = items.Count(row => row.Outcome == "skipped"),
            Conflicted = items.Count(row => row.Outcome == "conflict"),
            Items = items,
        });
    }

    private static IEnumerable<int> ReadContractorPaymentTaskIds(string? notes)
        => TaskContractorPaymentLinks.ReadTaskIds(notes);

    private static string BillingReasonText(string? reason, bool covered)
        => (covered ? " Работа уже учтена в договоре." : string.Empty)
            + (string.IsNullOrWhiteSpace(reason) ? string.Empty : $" Причина: {reason.Trim()}");

    private async Task ExplainContractBlocksAsync(Dictionary<int, TaskBulkBillingRowResultDto> rows,
        DataVisibilityAccess? visibility, CancellationToken ct)
    {
        if (visibility is null) return;
        var ids = rows.Values.Where(row => row.ContractBlock is ContractBillingReviewRequired or ContractBillingFinancialHistory)
            .Select(row => row.Id).ToArray();
        if (ids.Length == 0) return;
        var today = await TaskInvoiceScope.TodayAsync(_db, User, ct);
        var matches = await (from task in _db.TaskJournalItems.AsNoTracking()
                             join contract in _db.Contracts.AsNoTracking().ApplyContractVisibility(visibility)
                                 on task.BillingContractId equals contract.Id
                             where ids.Contains(task.Id)
                                 && (task.ClientId.HasValue && !task.LegalEntityId.HasValue && contract.ClientContracts.Any(link => link.ClientId == task.ClientId)
                                     || task.LegalEntityId.HasValue && !task.ClientId.HasValue && contract.LegalEntityContracts.Any(link => link.LegalEntityId == task.LegalEntityId))
                             select new
                             {
                                 task.Id,
                                 task.ClientId,
                                 task.LegalEntityId,
                                 task.BillingModeSnapshot,
                                 ContractId = contract.Id,
                                 contract.BillingMode,
                                 contract.Status,
                                 contract.CancelledAt,
                                 contract.TerminationDate,
                                 contract.Date,
                                 contract.StartDate,
                                 contract.ValidUntil
                             }).ToArrayAsync(ct);
        foreach (var match in matches)
        {
            var row = rows[match.Id];
            row.ReviewContractId = match.ContractId;
            row.ContractDetail = match.Status is ContractStatus.Terminated or ContractStatus.Cancelled
                || match.CancelledAt.HasValue || match.TerminationDate.HasValue ? "Договор отменён или расторгнут."
                : match.Date.Date > today || match.StartDate?.Date > today ? "Договор ещё не вступил в силу."
                : match.ValidUntil?.Date < today ? "Срок действия договора истёк."
                : match.BillingModeSnapshot != match.BillingMode ? "Способ оплаты задачи отличается от способа оплаты в договоре."
                : null;
        }

        // Only disclose a currently accessible document of the same counterparty.
        var blocked = matches.Where(match => rows[match.Id].ContractBlock == ContractBillingFinancialHistory).ToArray();
        if (blocked.Length == 0) return;
        var access = await _db.ResolveDataVisibilityAsync(User, RolePermissionCatalog.Accounts, ct);
        if (access is null) return;
        var invoices = ReconciliationInvoiceQuery(_db.Payments.AsNoTracking().ApplyPaymentVisibility(access));
        var financialIds = blocked.Select(match => match.Id).ToArray();
        var links = await _db.TaskJournalItems.AsNoTracking().Where(task => financialIds.Contains(task.Id))
            .Select(task => new
            {
                task.Id,
                Invoice = invoices.Where(invoice =>
                invoice.ContractId == task.BillingContractId && invoice.ClientId == task.ClientId && invoice.LegalEntityId == task.LegalEntityId
                && !_db.TaskJournalItems.Any(other => other.BillingInvoiceId == invoice.Id))
                .OrderByDescending(invoice => invoice.Id).Select(invoice => (int?)invoice.Id).FirstOrDefault()
            })
            .ToArrayAsync(ct);
        var invoiceIds = links.Where(link => link.Invoice.HasValue).Select(link => link.Invoice!.Value).Distinct().ToArray();
        if (invoiceIds.Length == 0) return;
        var numbers = await invoices.Where(invoice => invoiceIds.Contains(invoice.Id))
            .ToDictionaryAsync(invoice => invoice.Id, invoice => invoice.Account, ct);
        foreach (var link in links)
        {
            if (link.Invoice is not int id || !numbers.TryGetValue(id, out var number)) continue;
            rows[link.Id].ReviewInvoiceId = id;
            rows[link.Id].ReviewInvoiceNumber = number;
            rows[link.Id].ContractDetail = "По договору есть счёт без привязки к задачам. Сверьте его состав, чтобы не выставить работу повторно.";
        }
    }

    private async Task<int> LockTaskContractBillingPolicyAsync(CancellationToken ct, bool shared = false)
    {
        if (shared && _db.Database.IsNpgsql())
        {
            // Readers may proceed together; any settings writer must wait until each decision commits.
            return (await _db.Database.SqlQuery<int>($"SELECT \"Id\" FROM \"SystemSettings\" WHERE \"Key\" = {ContractTaskBillingModeSettingKey} FOR SHARE")
                .ToListAsync(ct)).Count;
        }
        // SQLite takes its write lease; a settings writer takes the existing policy row exclusively.
        return await _db.SystemSettings.Where(item => item.Key == ContractTaskBillingModeSettingKey)
            .ExecuteUpdateAsync(update => update.SetProperty(item => item.Value, item => item.Value), ct);
    }

    private async Task<(HashSet<int> Eligible, HashSet<int> FinancialHistory)> GetContractTaskBillingEligibilityAsync(
        int[] taskIds, int[] contractIds, DataVisibilityAccess? contractVisibility, CancellationToken ct,
        bool explainFinancialHistory = false, bool confirmedReview = false)
    {
        if (contractVisibility is null || taskIds.Length == 0 || contractIds.Length == 0) return ([], []);
        // A current invoice with explicit task links can be protected at task level.
        // Unassigned documents and legacy links still protect the whole contract.
        IQueryable<int> TaskLinkedInvoiceIds(IQueryable<Payment> invoices) => invoices
            .Where(invoice => invoice.ContractId.HasValue && contractIds.Contains(invoice.ContractId.Value)
                && invoice.Contract != null && invoice.Contract.BillingMode == ContractBillingMode.Actual
                && invoice.DocumentKind == DocumentKind.Invoice && invoice.Type == PaymentType.Income
                && invoice.InvoiceId.HasValue && !EF.Property<bool>(invoice, "IsDeleted")
                && invoice.Status != PaymentStatus.Cancelled && invoice.InvoiceWorkflowStatus != InvoiceWorkflowStatus.Cancelled
                && _db.TaskJournalItems.Any(linkedTask => linkedTask.BillingInvoiceId == invoice.Id
                    && linkedTask.BillingContractId == invoice.ContractId
                    && linkedTask.BillingModeSnapshot == ContractBillingMode.Actual
                    && linkedTask.ClientBillingClassification == TaskClientBillingClassification.Billable
                    && linkedTask.ClientId == invoice.ClientId && linkedTask.LegalEntityId == invoice.LegalEntityId
                    && !EF.Property<bool>(linkedTask, "IsDeleted")))
            .Select(invoice => invoice.Id);

        var taskLinkedInvoiceIds = TaskLinkedInvoiceIds(_db.Payments.IgnoreQueryFilters().ApplyUnambiguousInvoiceLinks());
        // Raw historical existence is a separate query: IgnoreQueryFilters is query-wide metadata.
        // Each source is bounded by the at-most-500 selected contract roots and returns only their IDs.
        var protectedContractIds = await _db.ContractInvoices.IgnoreQueryFilters()
            .Where(link => contractIds.Contains(link.ContractId)).Select(link => link.ContractId)
            .Union(_db.ContractPayments.IgnoreQueryFilters()
                .Where(link => contractIds.Contains(link.ContractId)).Select(link => link.ContractId))
            .Union(_db.ContractActs.IgnoreQueryFilters()
                .Where(link => contractIds.Contains(link.ContractId)).Select(link => link.ContractId))
            .Union(_db.Payments.IgnoreQueryFilters()
                .Where(payment => payment.ContractId.HasValue && contractIds.Contains(payment.ContractId.Value)
                    && !taskLinkedInvoiceIds.Contains(payment.Id))
                .Select(payment => payment.ContractId!.Value))
            .ToArrayAsync(ct);
        var today = await TaskInvoiceScope.TodayAsync(_db, User, ct);
        var eligibleStatuses = ContractStatus.All.Where(status => status != ContractStatus.Cancelled && status != ContractStatus.Terminated).ToArray();
        var visibleContracts = _db.Contracts.AsNoTracking().ApplyContractVisibility(contractVisibility);
        var matchedTasks = await _db.TaskJournalItems.AsNoTracking().Where(task => taskIds.Contains(task.Id)
            && task.BillingContractId.HasValue && contractIds.Contains(task.BillingContractId.Value)
            && (task.BillingModeSnapshot == ContractBillingMode.Fixed || task.BillingModeSnapshot == ContractBillingMode.Actual)
            && (task.ClientBillingClassification == TaskClientBillingClassification.Billable || task.ClientBillingClassification == TaskClientBillingClassification.Internal)
            // Retaining an existing contract does not need a new case. An existing
            // case must still belong to the same counterparty; billable targets
            // additionally require a case in validBillableIds.
            && (task.ClientId.HasValue && !task.LegalEntityId.HasValue
                    && _db.Clients.Any(client => client.Id == task.ClientId.Value)
                || task.LegalEntityId.HasValue && !task.ClientId.HasValue
                    && _db.LegalEntities.Any(company => company.Id == task.LegalEntityId.Value))
            && (!task.ClientCaseId.HasValue || _db.ClientCases.Any(clientCase => clientCase.Id == task.ClientCaseId.Value
                && (task.ClientId.HasValue && clientCase.ClientId == task.ClientId
                    || task.LegalEntityId.HasValue && clientCase.LegalEntityId == task.LegalEntityId)))
            && visibleContracts.Any(contract => contract.Id == task.BillingContractId.Value
                && contract.BillingMode == task.BillingModeSnapshot
                && eligibleStatuses.Contains(contract.Status) && !contract.CancelledAt.HasValue && !contract.TerminationDate.HasValue
                && contract.Date.Date <= today && (!contract.StartDate.HasValue || contract.StartDate.Value.Date <= today)
                && (!contract.ValidUntil.HasValue || contract.ValidUntil.Value.Date >= today)
                && (task.ClientId.HasValue && contract.ClientContracts.Any(link => link.ClientId == task.ClientId.Value)
                    || task.LegalEntityId.HasValue && contract.LegalEntityContracts.Any(link => link.LegalEntityId == task.LegalEntityId.Value))))
            .Select(task => new { task.Id, ContractId = task.BillingContractId!.Value }).ToArrayAsync(ct);
        var protectedRoots = protectedContractIds.ToHashSet();
        // Only contract-wide history is reviewable. Invoice links, contractor calculations and
        // payouts are always checked per task under the same locks in BulkUpdateTaskBillingAsync.
        if (confirmedReview && contractVisibility.IsAdmin && protectedRoots.Count > 0)
        {
            var concluded = await visibleContracts.Where(c => contractIds.Contains(c.Id)
                && c.Status == ContractStatus.Concluded).Select(c => c.Id).ToArrayAsync(ct);
            protectedRoots.ExceptWith(concluded);
        }
        var eligible = matchedTasks.Where(task => !protectedRoots.Contains(task.ContractId)).Select(task => task.Id).ToHashSet();
        if (!explainFinancialHistory || protectedRoots.Count == 0) return (eligible, []);

        // A hidden or historical source must protect the contract without revealing its existence.
        var matchedProtectedRoots = matchedTasks.Where(task => protectedRoots.Contains(task.ContractId))
            .Select(task => task.ContractId).Distinct().ToArray();
        if (matchedProtectedRoots.Length == 0) return (eligible, []);
        IQueryable<int>? visibleBlockedContracts = null;
        var accountsVisibility = await _db.ResolveDataVisibilityAsync(User, RolePermissionCatalog.Accounts, ct);
        if (accountsVisibility is not null)
        {
            var visibleInvoices = ReconciliationInvoiceQuery(_db.Payments.AsNoTracking().ApplyPaymentVisibility(accountsVisibility));
            var assignedInvoices = TaskLinkedInvoiceIds(visibleInvoices);
            visibleBlockedContracts = visibleInvoices
                .Where(invoice => invoice.ContractId.HasValue && matchedProtectedRoots.Contains(invoice.ContractId.Value)
                    && !assignedInvoices.Contains(invoice.Id))
                .Select(invoice => invoice.ContractId!.Value)
                .Union(_db.ContractInvoices.Where(link => matchedProtectedRoots.Contains(link.ContractId)
                    && visibleInvoices.Any(invoice => invoice.Id == link.InvoiceId)).Select(link => link.ContractId));
        }
        var paymentsVisibility = await _db.ResolveDataVisibilityAsync(User, RolePermissionCatalog.Payments, ct);
        if (paymentsVisibility is not null)
        {
            var visiblePayments = _db.Payments.AsNoTracking().ApplyPaymentVisibility(paymentsVisibility)
                .Where(payment => payment.DocumentKind == DocumentKind.Payment && payment.Status != PaymentStatus.Cancelled);
            var visiblePaymentContracts = visiblePayments
                .Where(payment => payment.ContractId.HasValue && matchedProtectedRoots.Contains(payment.ContractId.Value))
                .Select(payment => payment.ContractId!.Value)
                .Union(_db.ContractPayments.Where(link => matchedProtectedRoots.Contains(link.ContractId)
                    && visiblePayments.Any(payment => payment.Id == link.PaymentId)).Select(link => link.ContractId));
            visibleBlockedContracts = visibleBlockedContracts is null ? visiblePaymentContracts : visibleBlockedContracts.Union(visiblePaymentContracts);
        }
        if (visibleBlockedContracts is null) return (eligible, []);
        var disclosedRoots = (await visibleBlockedContracts.ToArrayAsync(ct)).ToHashSet();
        return (eligible, matchedTasks.Where(task => disclosedRoots.Contains(task.ContractId)).Select(task => task.Id).ToHashSet());
    }

    private static bool TryReadTaskVersion(string? value, out DateTime? version)
    {
        version = null;
        if (value is null) return true;
        if (!DateTime.TryParseExact(value, "O", CultureInfo.InvariantCulture, DateTimeStyles.RoundtripKind, out var parsed)
            || parsed.Kind != DateTimeKind.Utc) return false;
        version = parsed;
        return true;
    }

    private static string DescribeTaskBillingProtection(string? reason, string? contractBlock) => reason switch
    {
        "invoiced" => "Есть связанный счёт. Изменение выполняется в финансовом разделе.",
        "paid" => "Есть фактическая выплата. Учёт защищён.",
        "contractorPaymentProtected" => "Выплата исполнителю или её расчёт требуют отдельной проверки. Учёт защищён.",
        "contractual" when contractBlock == ContractBillingNotIncluded => "Договорные задачи не включены в эту операцию.",
        "contractual" when contractBlock == ContractBillingPolicyDisabled => "Настройка администратора запрещает смену учёта договорных задач.",
        "contractual" when contractBlock == ContractBillingFinancialHistory => "По договору есть финансовые документы или оплаты без однозначной привязки к работе. Сверьте состав существующего счёта.",
        "contractual" when contractBlock == ContractBillingReviewRequired => "Перед сменой учёта нужна отдельная проверка договора и его связи с задачей.",
        "contractual" => "Договорной учёт защищён настройкой или требует отдельной проверки связи. Договор и его суммы не изменены.",
        "clientCaseRequired" => "Для платной задачи нужны клиент и дело.",
        _ => "Эту задачу нельзя изменить выбранной операцией. Обновите сведения и проверьте её состояние.",
    };

    private static bool IsTaskBillingWriteConflict(Exception error)
    {
        for (Exception? current = error; current is not null; current = current.InnerException)
        {
            if (current is DbUpdateConcurrencyException
                || current is PostgresException { SqlState: PostgresErrorCodes.SerializationFailure or PostgresErrorCodes.DeadlockDetected or PostgresErrorCodes.LockNotAvailable }
                || current is SqliteException { SqliteErrorCode: 5 }
                || current is SqliteException { SqliteErrorCode: 6, SqliteExtendedErrorCode: 262 }) return true;
        }
        return false;
    }

    [HttpPost("bulk/delete")]
    public async Task<ActionResult<object>> BulkDeleteTasks([FromBody] BulkDeleteTaskJournalItemsRequest request, CancellationToken ct)
    {
        var access = await GetTaskAccessAsync(ct);
        if (access is null)
        {
            return Unauthorized();
        }

        if (!access.IsAdmin
            && access.Permission?.CanDelete != true
            && access.Permission?.CanDeleteOthers != true)
        {
            return Forbid();
        }

        var ids = request.Ids
            .Where(id => id > 0)
            .Distinct()
            .Take(500)
            .ToList();
        if (ids.Count == 0)
        {
            return BadRequest(new { message = "Выберите задачи для массового удаления." });
        }

        var settings = await GetTaskJournalSettingsAsync(ct);
        await using var deleteTransaction = await _db.Database.BeginTransactionAsync(ct);
        var visibleIds = await BuildVisibleTasksQuery(access).Where(task => ids.Contains(task.Id)).Select(t => t.Id).ToListAsync(ct);
        await _db.TaskJournalItems.Where(task => visibleIds.Contains(task.Id))
            .ExecuteUpdateAsync(s => s.SetProperty(t => t.UpdatedAt, t => t.UpdatedAt), ct);
        var entities = await BuildVisibleTasksQuery(access)
            .Where(task => ids.Contains(task.Id))
            .ToListAsync(ct);

        var toDelete = new List<TaskJournalItem>();
        foreach (var entity in entities)
        {
            if (!CanDeleteTask(entity, access, settings))
            {
                continue;
            }

            toDelete.Add(entity);
        }

        if (await PrepareTaskStorageDeletionAsync(toDelete.Select(t => t.Id).ToArray(), access.UserId, ct) is { } storageFailure)
            return storageFailure;

        foreach (var entity in toDelete)
        {
            if (_externalCalendarSyncCoordinator is not null)
            {
                try
                {
                    await _externalCalendarSyncCoordinator.DeleteTaskForConnectedUsersAsync(entity.Id, cancellationToken: ct);
                }
                catch (InvalidOperationException ex) when (ex.Message.StartsWith("ExternalCalendarTaskDeleteFailed", StringComparison.Ordinal))
                {
                    return Problem(
                        title: "ExternalCalendarTaskDeleteFailed",
                        detail: "Не удалось удалить связанное событие из внешних календарей. Задачи не удалены, проверьте журналы синхронизации календарей и повторите операцию.",
                        statusCode: 409);
                }
            }

        }

        var smsAfterCommit = new List<Func<CancellationToken, Task>>();
        var cascadeTiming = _db.ChangeTracker.CascadeDeleteTiming;
        try
        {
            if (_db.UseObjectAuditModel) _db.ChangeTracker.CascadeDeleteTiming = CascadeTiming.OnSaveChanges;
            foreach (var entity in toDelete)
            {
                await _notificationService.PrepareTaskDeletionNotificationAsync(
                    entity, access.DisplayName, access.UserId, smsAfterCommit, ct);
                _db.TaskJournalItems.Remove(entity);
            }

            if (toDelete.Count > 0)
            {
                await _db.SaveChangesAsync(ct);
                await deleteTransaction.CommitAsync(ct);
            }
        }
        finally
        {
            _db.ChangeTracker.CascadeDeleteTiming = cascadeTiming;
        }

        if (toDelete.Count > 0)
        {
            foreach (var sendSms in smsAfterCommit)
            {
                await sendSms(ct);
            }

            await _realtimePublisher.PublishTaskJournalChangedAsync(ct);
        }

        return Ok(new
        {
            requested = ids.Count,
            updated = toDelete.Count,
            skipped = ids.Count - toDelete.Count,
        });
    }

    [HttpPatch("{id:int}/approval")]
    public async Task<ActionResult<TaskJournalItemDto>> UpdateApproval(int id, [FromBody] UpdateTaskJournalApprovalRequest request, CancellationToken ct)
    {
        var access = await GetTaskAccessAsync(ct);
        if (access is null)
        {
            return User.GetUserId().HasValue ? Forbid() : Unauthorized();
        }

        if (!access.IsAdmin && access.Permission?.CanView != true)
        {
            return Forbid();
        }

        await using var approvalLease = await TaskDeadlineRequestLease.TryAcquireAsync(_db, access.UserId, id, ct);
        if (approvalLease is null) return StatusCode(423, new { message = "Задача или доступ сейчас изменяются. Повторите действие." });
        access = await GetTaskAccessAsync(ct);
        if (access is null) return User.GetUserId().HasValue ? Forbid() : Unauthorized();
        if (!access.IsAdmin && access.Permission?.CanView != true) return Forbid();

        var entity = await BuildVisibleTasksQuery(access).FirstOrDefaultAsync(item => item.Id == id, ct);
        if (entity is null)
        {
            return NotFound();
        }

        var decision = NormalizeEnumValue(request.Decision, AllowedApprovalDecisions, string.Empty);
        if (string.IsNullOrWhiteSpace(decision))
        {
            return BadRequest(new { message = "Укажите решение по согласованию." });
        }

        var approvers = entity.Participants
            .Where(participant => string.Equals(participant.Role, "approver", StringComparison.OrdinalIgnoreCase))
            .OrderBy(participant => participant.SortOrder)
            .ThenBy(participant => participant.Id)
            .ToList();
        if (approvers.Count == 0)
        {
            return BadRequest(new { message = "У задачи нет согласующих." });
        }

        if (!IsApprovalActiveStatus(entity.Status))
        {
            return BadRequest(new { message = "Задача не находится на согласовании." });
        }

        var participant = request.ParticipantId.HasValue
            ? approvers.FirstOrDefault(item => item.Id == request.ParticipantId.Value)
            : approvers.FirstOrDefault(item => item.UserId == access.UserId);
        if (participant is null && request.ParticipantId.HasValue)
            return Conflict(new { message = "Этап согласования изменился. Откройте задачу заново и проверьте результат." });
        if (participant is null && access.IsAdmin)
        {
            participant = approvers.FirstOrDefault(item =>
                !string.Equals(item.ApprovalStatus, "approved", StringComparison.OrdinalIgnoreCase));
        }

        if (participant is null)
        {
            return BadRequest(new { message = "Вы не указаны согласующим по этой задаче." });
        }

        if (!access.IsAdmin && participant.UserId != access.UserId)
        {
            return Forbid();
        }

        var completionPolicy = await GetCompletionApprovalPolicyAsync(ct);
        var requiresApproval = completionPolicy.Requires(CompletionAssigneeIds(entity));
        if (IsTaskExecutor(entity, access.UserId)
            || (participant.UserId is int reviewerId && IsTaskExecutor(entity, reviewerId)))
        {
            return BadRequest(new { message = "По этой задаче решение должен принять другой сотрудник. Обратитесь к администратору, чтобы сменить согласующего." });
        }
        if (requiresApproval && participant.UserId != access.UserId) return Forbid();

        // A resubmission can reuse the same participant ID. Check the displayed task under the lease.
        if (!TryReadTaskVersion(request.ExpectedUpdatedAt, out var expected)
            || entity.UpdatedAt?.Ticks != expected?.Ticks)
            return Conflict(new { message = "Задача изменилась. Откройте её заново и проверьте результат перед решением." });

        if (string.Equals(participant.ApprovalStatus, "approved", StringComparison.OrdinalIgnoreCase))
            return Conflict(new { message = "Решение этого согласующего уже принято. Обновите задачу." });

        var participantIndex = approvers.IndexOf(participant);
        if (participantIndex > 0 && approvers.Take(participantIndex).Any(item =>
                !string.Equals(item.ApprovalStatus, "approved", StringComparison.OrdinalIgnoreCase)))
        {
            return BadRequest(new { message = "Сначала решение должен принять предыдущий согласующий." });
        }

        var oldStatus = entity.Status;
        var resolution = NormalizeOptional(request.Resolution);
        var isRevisionRequested = string.Equals(decision, "revisionRequested", StringComparison.OrdinalIgnoreCase);
        if (isRevisionRequested && string.IsNullOrWhiteSpace(resolution))
        {
            return BadRequest(new { message = "Укажите рецензию: почему задача возвращается на доработку и какие поправки нужно внести." });
        }

        DateTime? revisionDueAt = null;
        if (isRevisionRequested && request.RevisionDueAt.HasValue && request.RevisionDueAt.Value != default)
        {
            revisionDueAt = NormalizeUtcInstant(request.RevisionDueAt.Value);
            if (revisionDueAt != entity.DueAt && IsTaskExecutor(entity, access.UserId)
                && (await TaskDeadlinePolicy.ReadAsync(_db, ct)).AppliesTo(access.UserId))
                return Conflict(new { message = TaskDeadlinePolicy.DirectChangeMessage });
        }

        var finalAction = NormalizeApprovalFinalAction(request.FinalAction);
        var completesTaskAfterApproval = string.Equals(finalAction, "complete", StringComparison.OrdinalIgnoreCase);
        var isFinalApprovalDecision = string.Equals(decision, "approved", StringComparison.OrdinalIgnoreCase)
            && approvers.All(item => ReferenceEquals(item, participant)
                || string.Equals(item.ApprovalStatus, "approved", StringComparison.OrdinalIgnoreCase));
        participant.ApprovalStatus = decision;
        participant.Resolution = resolution;
        participant.RespondedAt = DateTime.UtcNow;
        participant.UpdatedAt = DateTime.UtcNow;

        if (isRevisionRequested)
        {
            entity.Status = "revision";
            if (revisionDueAt.HasValue)
            {
                entity.DueAt = revisionDueAt.Value;
            }
        }
        else if (approvers.All(item => string.Equals(item.ApprovalStatus, "approved", StringComparison.OrdinalIgnoreCase)))
        {
            entity.Status = isFinalApprovalDecision && completesTaskAfterApproval ? "done" : "approved";
            if (string.Equals(entity.Status, "done", StringComparison.OrdinalIgnoreCase)
                && string.IsNullOrWhiteSpace(entity.Result))
            {
                entity.Result = "Задача выполнена.";
            }
        }
        else if (!string.Equals(entity.Status, "overdueApproval", StringComparison.OrdinalIgnoreCase))
        {
            entity.Status = "onApproval";
        }

        entity.UpdatedAt = DateTime.UtcNow;
        var statusNotificationEventKey = $"task:{entity.Id}:status:{Guid.NewGuid():N}";
        AddTaskHistory(
            entity,
            access,
            BuildApprovalHistoryText(decision, participant.DisplayName, resolution, entity.Result),
            new
            {
                kind = "approvalDecision",
                notificationEventKey = statusNotificationEventKey,
                actorUserId = access.UserId,
                actorName = access.DisplayName,
                participantId = participant.Id,
                approverUserId = participant.UserId,
                approverName = participant.DisplayName,
                decision,
                resolution,
                taskResult = NormalizeOptional(entity.Result),
                resultingStatus = entity.Status,
                finalAction,
                revisionDueAt,
                approvalDueAt = entity.ApprovalDueAt,
                respondedAt = participant.RespondedAt
            });
        var nextRecurringTask = !string.Equals(oldStatus, "done", StringComparison.OrdinalIgnoreCase)
            && string.Equals(entity.Status, "done", StringComparison.OrdinalIgnoreCase)
            ? await CreateNextRecurringTaskIfNeededAsync(entity, access, ct)
            : null;
        await SyncContractorPaymentAsync(entity, await ResolveContractorPaymentResultBaseDateAsync(oldStatus, entity.Status, entity.UpdatedAt, ct), ct);
        TaskStatusNotificationOutbox? statusNotification = null;
        var notifyNextApprover = string.Equals(decision, "approved", StringComparison.OrdinalIgnoreCase)
            && IsApprovalActiveStatus(entity.Status);
        if (notifyNextApprover || string.Equals(entity.Status, "done", StringComparison.OrdinalIgnoreCase))
        {
            statusNotification = new TaskStatusNotificationOutbox
            {
                TaskJournalItemId = entity.Id,
                EventKey = statusNotificationEventKey,
                EventType = notifyNextApprover ? "approval" : TaskCompletionNotificationPolicy.ApprovalEventType,
                ApprovalParticipant = notifyNextApprover ? GetPendingTaskApprover(entity) : participant,
                StatusTransitionToken = entity.StatusTransitionToken,
                ActorUserId = access.UserId,
                ActorName = access.DisplayName,
                CreatedAt = DateTime.UtcNow,
            };
            _db.TaskStatusNotificationOutboxes.Add(statusNotification);
        }
        await _db.SaveChangesAsync(ct);
        await approvalLease.CommitAsync(ct);
        await NotifyRecurringTaskCreatedAsync(nextRecurringTask, access, ct);
        if (!notifyNextApprover && !(statusNotification?.EventType == TaskCompletionNotificationPolicy.ApprovalEventType
            && _notificationService is IDurableTaskStatusNotificationService))
        {
            await _notificationService.NotifyTaskApprovalDecisionAsync(
                entity,
                participant,
                decision,
                access.DisplayName,
                access.UserId,
                resolution,
                ct);
        }
        await SafeSyncExternalCalendarTaskAsync(entity.Id, ct);
        await _realtimePublisher.PublishTaskJournalChangedAsync(ct);
        if (statusNotification is not null && _notificationService is IDurableTaskStatusNotificationService durableNotifications)
        {
            try
            {
                var processor = new TaskStatusNotificationDispatchProcessor(_db, durableNotifications, logger: _statusDispatchLogger);
                await processor.ProcessAsync(statusNotification.Id, ct);
            }
            catch (Exception error) when (error is not OperationCanceledException)
            {
                _statusDispatchLogger?.LogWarning(error, "Task status notification event {EventId} remains queued.", statusNotification.Id);
            }
        }
        return Ok(Map(entity, completionApprovalRequired: requiresApproval));
    }

    [HttpDelete("{id:int}")]
    public async Task<IActionResult> DeleteTask(int id, CancellationToken ct)
    {
        var access = await GetTaskAccessAsync(ct);
        if (access is null)
        {
            return Unauthorized();
        }

        if (!access.IsAdmin
            && access.Permission?.CanDelete != true
            && access.Permission?.CanDeleteOthers != true)
        {
            return Forbid();
        }

        await using var deleteTransaction = await _db.Database.BeginTransactionAsync(ct);
        if (!await BuildVisibleTasksQuery(access).AnyAsync(t => t.Id == id, ct)) return NotFound();
        if (await _db.TaskJournalItems.Where(t => t.Id == id)
            .ExecuteUpdateAsync(s => s.SetProperty(t => t.UpdatedAt, t => t.UpdatedAt), ct) != 1)
            return NotFound();
        var entity = await BuildVisibleTasksQuery(access).FirstOrDefaultAsync(item => item.Id == id, ct);
        if (entity is null)
        {
            return NotFound();
        }

        if (!CanDeleteTask(entity, access, await GetTaskJournalSettingsAsync(ct)))
        {
            return Forbid();
        }

        if (await PrepareTaskStorageDeletionAsync([id], access.UserId, ct) is { } storageFailure)
            return storageFailure;

        if (_externalCalendarSyncCoordinator is not null)
        {
            try
            {
                await _externalCalendarSyncCoordinator.DeleteTaskForConnectedUsersAsync(entity.Id, cancellationToken: ct);
            }
            catch (InvalidOperationException ex) when (ex.Message.StartsWith("ExternalCalendarTaskDeleteFailed", StringComparison.Ordinal))
            {
                return Problem(
                    title: "ExternalCalendarTaskDeleteFailed",
                    detail: "Не удалось удалить связанное событие из внешних календарей. Задача не удалена, проверьте журналы синхронизации календарей и повторите операцию.",
                    statusCode: 409);
            }
        }

        var smsAfterCommit = new List<Func<CancellationToken, Task>>();
        await _notificationService.PrepareTaskDeletionNotificationAsync(
            entity, access.DisplayName, access.UserId, smsAfterCommit, ct);
        var cascadeTiming = _db.ChangeTracker.CascadeDeleteTiming;
        try
        {
            if (_db.UseObjectAuditModel) _db.ChangeTracker.CascadeDeleteTiming = CascadeTiming.OnSaveChanges;
            _db.TaskJournalItems.Remove(entity);
            await _db.SaveChangesAsync(ct);
        }
        finally
        {
            _db.ChangeTracker.CascadeDeleteTiming = cascadeTiming;
        }
        await deleteTransaction.CommitAsync(ct);
        foreach (var sendSms in smsAfterCommit)
        {
            await sendSms(ct);
        }

        await _realtimePublisher.PublishTaskJournalChangedAsync(ct);
        return NoContent();
    }

    private async Task<ObjectResult?> PrepareTaskStorageDeletionAsync(int[] taskIds, int actorId, CancellationToken ct)
    {
        // Normal deletion is recoverable soft deletion. Its documents must
        // survive restoration; only a hard-deleted parent tombstones its files.
        if (_db.UseObjectAuditModel || _productStorageDeletion is null || taskIds.Length == 0) return null;
        var lastId = 0;
        while (true)
        {
            var files = await _db.TaskJournalFiles.AsNoTracking()
                .Where(f => taskIds.Contains(f.TaskJournalItemId) && f.Id > lastId)
                .OrderBy(f => f.Id).Take(128).ToListAsync(ct);
            if (files.Count == 0) return null;
            foreach (var file in files)
            {
                var deletion = await _productStorageDeletion.DeleteAsync(LegacyStorageSources.TaskFiles,
                    file.Id, file.OriginalFileName, file.ContentType, ResolveTaskFilePath(file.StoragePath), actorId, ct);
                if (deletion is not ("legacy" or "deleted"))
                    return StatusCode(deletion == "conflict" ? 409 : 503,
                        new { message = "Не удалось безопасно удалить вложения. Задачи сохранены." });
                lastId = file.Id;
            }
        }
    }

    private ConflictObjectResult StaleSchedule() => Conflict(new
    {
        code = "staleSchedule",
        message = "Расписание изменилось. Обновите задачу и проверьте занятость ещё раз."
    });

    private async Task<(ActionResult? Response, IReadOnlyList<TaskJournalItem>? Conflicts)> CheckScheduleConsentAsync(
        TaskJournalItem entity, TaskJournalItem? proposed, UpsertTaskJournalItemRequest request, TaskAccess access,
        bool previewOnly, CancellationToken ct)
    {
        IReadOnlyList<TaskJournalItem>? checkedConflicts = null;
        string? confirmation = null;
        if (proposed is not null)
        {
            if (!previewOnly && !await _scheduleGuard.TryReserveAsync(proposed, ct))
                return (StaleSchedule(), null);
            checkedConflicts = await _scheduleGuard.FindConflictsAsync(proposed, ActiveTaskStatuses, ct);
            if (checkedConflicts.Count > 0 && (request.CalendarChange is null || request.ExpectedPlannedDurationMinutes.HasValue))
                confirmation = _scheduleGuard.RequiredConfirmation(access.UserId, entity, proposed, checkedConflicts,
                    previewOnly ? null : request.ScheduleConfirmationToken);
        }
        if (previewOnly) return (Ok(new TaskSchedulePreviewDto(confirmation)), null);
        if (confirmation is not null)
            return (Conflict(new
            {
                code = "scheduleConflict",
                message = "В это время исполнитель занят. Подтвердите пересечение расписания.",
                scheduleConfirmationToken = confirmation
            }), null);
        if (request.ScheduleConfirmationToken is not null && checkedConflicts is not { Count: > 0 })
            return (StaleSchedule(), null);
        return (null, checkedConflicts);
    }

    // Called with the same task row lock, visibility and editing permissions as the full PUT.
    // Ignore the client's copy of the card. It can omit payment fields, participants or recurrence.
    private async Task<ActionResult<TaskJournalItemDto>> UpdateCalendarTimingAsync(
        TaskJournalItem entity, UpsertTaskJournalItemRequest request, TaskCalendarChange change, TaskAccess access,
        TaskJournalSettingsDto settings, Microsoft.EntityFrameworkCore.Storage.IDbContextTransaction transaction, bool previewOnly, CancellationToken ct)
    {
        if (!ActiveTaskStatuses.Contains(entity.Status, StringComparer.OrdinalIgnoreCase))
            return Conflict(new { message = "Перенос доступен только для активной задачи.", code = "inactiveCalendarTask" });
        var resize = change.Operation == "resize";
        if (resize ? !request.PlannedDurationMinutes.HasValue : request.DueAt == default)
            return BadRequest(new { message = "Укажите новый срок или длительность задачи." });

        var dueAt = resize ? entity.DueAt : NormalizeUtcInstant(request.DueAt);
        var previousDuration = TaskCalendarAvailability.StoredDuration(entity.PlannedDurationMinutes);
        var duration = resize ? NormalizeTaskDuration(request.PlannedDurationMinutes) : previousDuration;
        var policy = CreateDeadlinePolicy(settings);
        var exceptions = (dueAt != entity.DueAt || resize) && access.IsAdmin
            ? await policy.GetJournalExceptionsAsync(_db, access.UserId, ct) : default;
        var move = policy.CheckJournalMove(entity, access.UserId, exceptions, entity.AuthorUserId, IsTaskExecutor(entity, access.UserId));
        if (CheckDirectDeadlineChange(policy, entity, dueAt, request.ExpectedDueAt, move, entity.Status, resize && duration != previousDuration) is { } rejection)
            return rejection;
        if (ValidateRevisionDueAt(entity.Status, dueAt, DateTime.UtcNow) is { } error)
            return BadRequest(new { message = error });

        var check = await CheckCalendarSlotAsync(change, access, entity.Id, dueAt, duration,
            TaskCalendarAvailability.Executors(entity), dueAt != entity.DueAt || duration > previousDuration, ct);
        if (check.Error is not null) return check.Error;

        if ((request.ExpectedPlannedDurationMinutes is int expectedDuration && expectedDuration != previousDuration)
            || (request.ExpectedScheduleVersion is DateTime expectedVersion
                && ScheduleInstant(expectedVersion) != ScheduleInstant(entity.UpdatedAt ?? entity.CreatedAt)))
            return StaleSchedule();

        // The calendar submits a partial change. Never use its copy of the assignees to decide consent.
        var proposed = dueAt != entity.DueAt || duration > previousDuration
            ? new TaskJournalItem
            {
                Id = entity.Id,
                DueAt = dueAt,
                PlannedDurationMinutes = duration,
                Status = entity.Status,
                AssigneeUserId = entity.AssigneeUserId,
                AssigneeName = entity.AssigneeName,
                Participants = entity.Participants
            } : null;
        var consent = await CheckScheduleConsentAsync(entity, proposed, request, access, previewOnly, ct);
        if (consent.Response is not null) return consent.Response;

        if (resize ? duration != entity.PlannedDurationMinutes : dueAt != entity.DueAt)
        {
            var previousDueAt = entity.DueAt;
            var label = resize
                ? $"Длительность: {FormatDurationMinutes(entity.PlannedDurationMinutes)} -> {FormatDurationMinutes(duration)}"
                : $"Срок: {FormatHistoryDateTime(previousDueAt)} -> {FormatHistoryDateTime(dueAt)}";
            var now = DateTime.UtcNow;
            if (resize) entity.PlannedDurationMinutes = duration;
            else entity.DueAt = dueAt;
            entity.UpdatedAt = now;
            if (dueAt != previousDueAt && move == TaskDeadlinePolicy.MovePermission.OtherAuthorException)
                await SupersedeDeadlineRequestsAsync(new() { [entity.Id] = (previousDueAt, dueAt) }, access, now, ct);
            AddTaskHistory(entity, access, $"Изменены поля: {label}.");
            await _db.SaveChangesAsync(ct);
            await transaction.CommitAsync(ct);
            await transaction.DisposeAsync();

            string[] labels = [label];
            await AppendTaskChatSystemMessagesAsync([(entity.Id, (IReadOnlyList<string>)labels)], access, ct);
            await _notificationService.NotifyTaskChangedAsync(entity, labels, access.DisplayName, access.UserId, null, ct);
            await NotifyTaskScheduleConflictIfNeededAsync(entity, access, ct, check.Conflicts);
            await SafeSyncExternalCalendarTaskAsync(entity.Id, ct);
            await _realtimePublisher.PublishTaskJournalChangedAsync(ct);
        }
        var result = Map(entity, completionApprovalRequired: IsCompletionApprovalRequired(settings, CompletionAssigneeIds(entity)));
        result.CalendarConflict = check.Conflicts.Count > 0;
        return Ok(result);
    }

    private async Task<(ActionResult? Error, IReadOnlyList<TaskJournalItem> Conflicts)> CheckCalendarSlotAsync(
        TaskCalendarChange change, TaskAccess access, int taskId, DateTime dueAt, int duration,
        HashSet<(int? UserId, string Name)> executors, bool checkAvailability, CancellationToken ct)
    {
        var scheduleAccess = change.CalendarView ? await GetTaskAccessAsync(ct, RolePermissionCatalog.Calendar) : access;
        if (scheduleAccess is null || (!scheduleAccess.IsAdmin && scheduleAccess.Permission?.CanView != true))
            return (Forbid(), []);
        var visible = BuildVisibleTaskBaseQuery(scheduleAccess);
        if (change.CalendarView && taskId != 0 && !await visible.AnyAsync(task => task.Id == taskId, ct))
            return (Forbid(), []);
        if (dueAt.Ticks < TimeSpan.FromHours(8).Ticks || dueAt > DateTime.MaxValue.AddMinutes(-duration))
            return (BadRequest(new { message = "Укажите допустимую дату задачи." }), []);
        if (!checkAvailability) return (null, []);

        var conflicts = await TaskCalendarAvailability.FindConflictsAsync(_db, visible, taskId, dueAt, duration, executors, ct);
        if (conflicts.Count > 0 && change.ConflictPolicy == "block")
            return (Conflict(new { message = "Исполнитель уже занят в это время. Обновите календарь и выберите другое время.", code = "calendarConflict" }), []);
        return (null, conflicts);
    }

    private async Task NotifyTaskScheduleConflictIfNeededAsync(TaskJournalItem entity, TaskAccess access, CancellationToken ct,
        IReadOnlyList<TaskJournalItem>? calendarConflicts = null)
    {
        if (!ActiveTaskStatuses.Contains(entity.Status, StringComparer.OrdinalIgnoreCase))
        {
            return;
        }

        var conflicts = calendarConflicts ?? await _scheduleGuard.FindConflictsAsync(entity, ActiveTaskStatuses, ct);
        if (conflicts.Count == 0)
        {
            return;
        }

        await _notificationService.NotifyTaskScheduleConflictAsync(entity, conflicts, access.DisplayName, access.UserId, ct);
    }

    private async Task SafeSyncExternalCalendarTaskAsync(int taskId, CancellationToken ct)
    {
        if (_externalCalendarTaskSyncOutbox is not null)
        {
            try
            {
                await _externalCalendarTaskSyncOutbox.EnqueueAsync(taskId, cancellationToken: ct);
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                Console.Error.WriteLine($"[ExternalCalendar] Task sync queue failed for task {taskId}: {ex.Message}");
            }
            return;
        }

        if (_externalCalendarSyncCoordinator is null)
        {
            return;
        }

        try
        {
            await _externalCalendarSyncCoordinator.SyncTaskForConnectedUsersAsync(taskId, cancellationToken: ct);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            Console.Error.WriteLine($"[ExternalCalendar] Task sync failed for task {taskId}: {ex.Message}");
        }
    }

    /// <summary>
    /// Собирает единый запрос списка и сводки задач. Все ограничения применяются
    /// до Count/Skip/Take, чтобы API не читал скрытые или отфильтрованные строки
    /// и не заставлял frontend последовательно выгружать журнал целиком.
    /// </summary>
    private IQueryable<TaskJournalItem> BuildTaskJournalListQuery(
        TaskAccess access,
        string? search,
        string? status,
        string? type,
        int? assigneeUserId,
        DateTime? from,
        DateTime? to,
        int? clientCaseId,
        int? clientId,
        int? legalEntityId,
        string? priority,
        bool? underControl,
        int? authorUserId,
        string? participantRole,
        bool approvalScope,
        string? metric,
        DateTime? todayFrom,
        DateTime? todayTo,
        string? billingStatus = null,
        bool calendarView = false,
        DeadlineReviewScope? deadlineScope = null)
    {
        var normalizedBillingStatus = billingStatus?.Trim().ToLowerInvariant();
        var effectiveStatus = normalizedBillingStatus == "unbilled" ? null : status;
        var query = ApplyTaskJournalFilters(
            BuildVisibleTaskBaseQuery(access).AsNoTracking(),
            search,
            effectiveStatus,
            type,
            assigneeUserId,
            from,
            to,
            clientCaseId,
            clientId,
            legalEntityId,
            priority,
            underControl,
            authorUserId,
            participantRole,
            access.UserId,
            calendarView);

        query = ApplyTaskApprovalScope(query, access, approvalScope, deadlineScope);
        query = ApplyTaskMetricFilter(query, metric, todayFrom, todayTo);
        return ApplyTaskBillingFilter(query, billingStatus);
    }

    private static IQueryable<TaskJournalItem> ApplyTaskUntriagedFilter(IQueryable<TaskJournalItem> query, bool untriaged)
        => !untriaged ? query : query.Where(task =>
            !task.ClientId.HasValue && !task.LegalEntityId.HasValue && !task.AssigneeUserId.HasValue && task.AssigneeName == "");

    private static IQueryable<TaskJournalItem> ApplyTaskBillingFilter(
        IQueryable<TaskJournalItem> query,
        string? billingStatus)
    {
        var normalized = billingStatus?.Trim().ToLowerInvariant();
        if (string.IsNullOrWhiteSpace(normalized))
        {
            return query;
        }

        if (normalized is not ("unbilled" or "fixed" or "invoiced" or "internal" or "legacy"))
        {
            return query;
        }

        return normalized switch
        {
            "unbilled" => query.Where(task =>
                task.Status != "cancelled" &&
                task.ClientBillingClassification == TaskClientBillingClassification.Billable &&
                !task.BillingInvoiceId.HasValue &&
                (task.BillingModeSnapshot == null || task.BillingModeSnapshot.ToLower() != ContractBillingMode.Fixed.ToLower())),
            "fixed" => query.Where(task =>
                task.Status != "done" && task.Status != "cancelled" &&
                task.ClientBillingClassification == TaskClientBillingClassification.Billable &&
                !task.BillingInvoiceId.HasValue &&
                task.BillingModeSnapshot != null &&
                task.BillingModeSnapshot.ToLower() == ContractBillingMode.Fixed.ToLower()),
            "invoiced" => query.Where(task =>
                task.Status != "done" && task.Status != "cancelled" &&
                task.ClientBillingClassification == TaskClientBillingClassification.Billable && task.BillingInvoiceId.HasValue),
            "internal" => query.Where(task =>
                task.Status != "done" && task.Status != "cancelled" &&
                task.ClientBillingClassification == TaskClientBillingClassification.Internal),
            "legacy" => query.Where(task =>
                task.Status != "done" && task.Status != "cancelled" &&
                task.ClientBillingClassification == TaskClientBillingClassification.Legacy),
            _ => query,
        };
    }

    private sealed record DeadlineReviewScope(TaskDeadlinePolicy Policy, IQueryable<int> AuthorReviews, IQueryable<int> FallbackReviews);

    // Use the same pending routes for SQL pagination and page DTOs while the background worker
    // is still catching up. Both subqueries stay in SQL and never expand the viewer's task scope.
    private async Task<DeadlineReviewScope> ReadDeadlineScopeAsync(CancellationToken ct)
    {
        var policy = await TaskDeadlinePolicy.ReadAsync(_db, ct);
        var pending = _db.TaskJournalDeadlineChangeRequests.AsNoTracking().Where(item => item.Status == "pending");

        // A task author sees their own tasks. For sales, also require the separate request
        // visibility check from ApplySalesRequestTaskPrivacy, evaluated for each author.
        var authorReviews =
            from request in pending
            join author in _db.Users on request.TaskJournalItem.AuthorUserId equals (int?)author.Id
            let task = request.TaskJournalItem
            where author.IsActive && author.IsApproved && author.Role != null
                && request.RequestedByUserId != author.Id && task.AssigneeUserId != author.Id
                && !task.Participants.Any(p => p.UserId == author.Id && p.Role.ToLower() == "assignee")
                && (author.Role.Name.ToLower() == "admin" ||
                    author.Role.Permissions.Any(p => p.Section == RolePermissionCatalog.Tasks && p.CanView) &&
                    (task.SalesRequestId == null || author.Role.Permissions.Any(p =>
                        p.Section == RolePermissionCatalog.Requests && p.CanView &&
                        (p.ViewScope == DataVisibilityScope.All || _db.SalesRequests.Any(sale => sale.Id == task.SalesRequestId &&
                            (sale.ResponsibleUserId == author.Id || sale.CreatedByUserId == author.Id ||
                             p.ViewScope == DataVisibilityScope.Department && _db.Users.Any(member => member.IsActive &&
                                (member.Id == sale.ResponsibleUserId || member.Id == sale.CreatedByUserId) &&
                                (author.DepartmentId != null && member.DepartmentId == author.DepartmentId ||
                                 author.Department != null && author.Department.Trim() != "" && member.Department == author.Department.Trim()))))))))
            select request.Id;

        var fallbackId = policy.FallbackReviewerId;
        var fallbackAccess = fallbackId is int id ? await TaskDeadlinePolicy.ResolveTaskAccessAsync(_db, id, ct) : null;
        var visible = _db.TaskJournalItems.AsNoTracking().ApplyTaskVisibility(fallbackAccess?.Visibility, _db);
        var fallbackReviews = pending.Where(request =>
                request.RequestedByUserId != fallbackId && request.TaskJournalItem.AuthorUserId != fallbackId &&
                request.TaskJournalItem.AssigneeUserId != fallbackId && visible.Any(task => task.Id == request.TaskJournalItemId) &&
                !request.TaskJournalItem.Participants.Any(p => p.UserId == fallbackId && p.Role.ToLower() == "assignee"))
            .Select(request => request.Id);
        return new(policy, authorReviews, fallbackReviews);
    }

    private async Task ApplyCurrentDeadlineReviewersAsync(List<TaskJournalItemDto> rows, DeadlineReviewScope scope, CancellationToken ct)
    {
        var requests = rows.SelectMany(item => item.ActiveDeadlineChangeRequests).Where(item => item.RequiresIndependentReviewer).ToList();
        if (requests.Count == 0) return;
        var ids = requests.Select(item => item.Id).ToArray();
        var authors = scope.AuthorReviews;
        var fallback = scope.FallbackReviews;
        var fallbackId = scope.Policy.FallbackReviewerId;
        var routes = await (
            from request in _db.TaskJournalDeadlineChangeRequests.AsNoTracking()
            where ids.Contains(request.Id) && request.Status == "pending"
            let reviewerId = authors.Contains(request.Id) ? request.TaskJournalItem.AuthorUserId
                : fallback.Contains(request.Id) ? fallbackId : null
            join user in _db.Users on reviewerId equals (int?)user.Id
            select new { request.Id, ReviewerId = user.Id, Name = user.FullName == "" ? user.Email : user.FullName })
            .ToDictionaryAsync(item => item.Id, ct);
        foreach (var request in requests)
        {
            var reviewer = routes.GetValueOrDefault(request.Id);
            request.ReviewerUserId = reviewer?.ReviewerId;
            request.ReviewerName = reviewer?.Name ?? string.Empty;
        }
    }

    /// <summary>
    /// Ограничивает режим «Согласования» только задачами, по которым текущий
    /// пользователь действительно принимает следующее решение, либо рассматривает
    /// запрос переноса срока. Администратор видит все активные решения.
    /// </summary>
    private static IQueryable<TaskJournalItem> ApplyTaskApprovalScope(
        IQueryable<TaskJournalItem> query,
        TaskAccess access,
        bool approvalScope,
        DeadlineReviewScope? deadlineScope)
    {
        if (!approvalScope)
        {
            return query;
        }

        if (access.IsAdmin)
        {
            return query.Where(task =>
                (task.Status == "onApproval" || task.Status == "overdueApproval") ||
                task.DeadlineChangeRequests.Any(request => request.Status == "pending"));
        }

        ArgumentNullException.ThrowIfNull(deadlineScope);
        var userId = access.UserId;
        var policy = deadlineScope.Policy;
        var restrictAll = policy.RestrictsEveryone;
        var selected = policy.Restrict ? policy.RestrictedUserIds?.ToArray() ?? [] : Array.Empty<int>();
        var authorReviews = deadlineScope.AuthorReviews;
        var fallbackReviews = deadlineScope.FallbackReviews;
        var isFallback = policy.FallbackReviewerId == userId;
        return query.Where(task =>
            task.DeadlineChangeRequests.Any(request =>
                request.Status == "pending" && (isFallback || request.ReviewerUserId == userId || task.AuthorUserId == userId) &&
                (restrictAll || policy.Restrict && !request.RequestedByUserId.HasValue
                    || request.CreatedComment != null && request.CreatedComment.MetadataJson.Contains(TaskDeadlinePolicy.IndependentReviewerMarker)
                    || request.RequestedByUserId.HasValue && selected.Contains(request.RequestedByUserId.Value)
                    || task.AuthorUserId.HasValue && selected.Contains(task.AuthorUserId.Value)
                        && (task.AssigneeUserId == task.AuthorUserId || task.Participants.Any(participant =>
                            participant.UserId == task.AuthorUserId && participant.Role.ToLower() == "assignee"))
                    ? (authorReviews.Contains(request.Id) ? task.AuthorUserId == userId : isFallback && fallbackReviews.Contains(request.Id))
                    : request.UpdatedAt.HasValue && request.RequestedByUserId.HasValue
                        ? task.AuthorUserId == userId : request.ReviewerUserId == userId)) ||
            ((task.Status == "onApproval" || task.Status == "overdueApproval") &&
             task.Participants.Any(participant =>
                 participant.Role == "approver" &&
                 participant.UserId == userId &&
                 participant.ApprovalStatus != "approved" &&
                 !task.Participants.Any(previous =>
                     previous.Role == "approver" &&
                     previous.ApprovalStatus != "approved" &&
                     (previous.SortOrder < participant.SortOrder ||
                      (previous.SortOrder == participant.SortOrder && previous.Id < participant.Id))))));
    }

    /// <summary>
    /// Применяет выбранную карточку-метрику как SQL-фильтр. Границы «Сегодня»
    /// приходят от frontend в часовом поясе пользователя и сравниваются как
    /// полуинтервал [начало; начало следующего дня).
    /// </summary>
    private static IQueryable<TaskJournalItem> ApplyTaskMetricFilter(
        IQueryable<TaskJournalItem> query,
        string? metric,
        DateTime? todayFrom,
        DateTime? todayTo)
    {
        var normalizedMetric = metric?.Trim();
        if (string.IsNullOrWhiteSpace(normalizedMetric) ||
            string.Equals(normalizedMetric, "none", StringComparison.OrdinalIgnoreCase))
        {
            return query;
        }

        var now = DateTime.UtcNow;
        if (string.Equals(normalizedMetric, "active", StringComparison.OrdinalIgnoreCase))
        {
            return query.Where(task => task.Status != "done" && task.Status != "cancelled");
        }

        if (string.Equals(normalizedMetric, "overdue", StringComparison.OrdinalIgnoreCase))
        {
            return query.Where(task =>
                task.Status != "done" &&
                task.Status != "cancelled" &&
                task.DueAt < now);
        }

        if (string.Equals(normalizedMetric, "today", StringComparison.OrdinalIgnoreCase))
        {
            var from = todayFrom ?? now.Date;
            var to = todayTo is { } requestedTo && requestedTo > from ? requestedTo : from.AddDays(1);
            return query.Where(task =>
                task.Status != "done" &&
                task.Status != "cancelled" &&
                task.DueAt >= from &&
                task.DueAt < to);
        }

        if (string.Equals(normalizedMetric, "highPriority", StringComparison.OrdinalIgnoreCase))
        {
            return query.Where(task =>
                task.Status != "done" &&
                task.Status != "cancelled" &&
                (task.Priority == "high" || task.Priority == "urgent"));
        }

        return query;
    }

    private static IQueryable<TaskJournalItem> ApplyTaskJournalFilters(
        IQueryable<TaskJournalItem> query,
        string? search,
        string? status,
        string? type,
        int? assigneeUserId,
        DateTime? from,
        DateTime? to,
        int? clientCaseId,
        int? clientId,
        int? legalEntityId,
        string? priority = null,
        bool? underControl = null,
        int? authorUserId = null,
        string? participantRole = null,
        int? participantUserId = null,
        bool calendarView = false)
    {
        if (!string.IsNullOrWhiteSpace(status) && !string.Equals(status, "all", StringComparison.OrdinalIgnoreCase))
        {
            if (string.Equals(status, "active", StringComparison.OrdinalIgnoreCase))
            {
                query = query.Where(task => (task.Status == null || task.Status.ToLower() != "done") &&
                    (task.Status == null || task.Status.ToLower() != "cancelled"));
            }
            else if (string.Equals(status, "overdue", StringComparison.OrdinalIgnoreCase))
            {
                var now = DateTime.UtcNow;
                query = query.Where(task =>
                    (task.Status == null || task.Status.ToLower() != "done") &&
                    (task.Status == null || task.Status.ToLower() != "cancelled") &&
                    task.DueAt < now);
            }
            else if (string.Equals(status, "completed", StringComparison.OrdinalIgnoreCase))
            {
                query = query.Where(task => task.Status != null &&
                    (task.Status.ToLower() == "done" || task.Status.ToLower() == "cancelled"));
            }
            else if (string.Equals(status, "cancelled", StringComparison.OrdinalIgnoreCase))
            {
                query = query.Where(task => task.Status != null && task.Status.ToLower() == "cancelled");
            }
            else
            {
                var normalizedStatus = NormalizeEnumValue(status, AllowedStatuses, "new");
                query = query.Where(task => task.Status == normalizedStatus);
            }
        }

        if (!string.IsNullOrWhiteSpace(type) && !string.Equals(type, "all", StringComparison.OrdinalIgnoreCase))
        {
            var normalizedType = NormalizeEnumValue(type, AllowedTypes, "task");
            query = query.Where(task => task.Type == normalizedType);
        }

        if (!string.IsNullOrWhiteSpace(priority) && !string.Equals(priority, "all", StringComparison.OrdinalIgnoreCase))
        {
            if (string.Equals(priority, "highPriority", StringComparison.OrdinalIgnoreCase))
            {
                query = query.Where(task => task.Priority == "high" || task.Priority == "urgent");
            }
            else
            {
                var normalizedPriority = NormalizeEnumValue(priority, AllowedPriorities, "normal");
                query = query.Where(task => task.Priority == normalizedPriority);
            }
        }

        if (underControl.HasValue)
        {
            query = query.Where(task => task.IsUnderControl == underControl.Value);
        }

        if (assigneeUserId.HasValue)
        {
            query = query.Where(task =>
                task.AssigneeUserId == assigneeUserId.Value ||
                task.Participants.Any(participant =>
                    participant.Role == "assignee" &&
                    participant.UserId == assigneeUserId.Value));
        }

        if (authorUserId.HasValue)
        {
            query = query.Where(task => task.AuthorUserId == authorUserId.Value);
        }

        var normalizedParticipantRole = participantRole?.Trim().ToLowerInvariant();
        if (participantUserId.HasValue && normalizedParticipantRole is "observer" or "approver")
        {
            query = query.Where(task => task.Participants.Any(participant =>
                participant.Role == normalizedParticipantRole &&
                participant.UserId == participantUserId.Value));
        }

        if (clientCaseId.HasValue)
        {
            query = query.Where(task => task.ClientCaseId == clientCaseId.Value);
        }

        if (clientId.HasValue)
        {
            query = query.Where(task => task.ClientId == clientId.Value);
        }

        if (legalEntityId.HasValue)
        {
            query = query.Where(task => task.LegalEntityId == legalEntityId.Value);
        }

        if (from.HasValue)
        {
            query = query.Where(task => task.DueAt >= from.Value);
        }

        if (to.HasValue)
        {
            query = query.Where(task => task.DueAt <= to.Value);
        }

        if (!string.IsNullOrWhiteSpace(search))
        {
            var rawTerm = search.Trim();
            var term = rawTerm.ToLower();
            if (calendarView)
            {
                return query.Where(task =>
                    task.ObjectName.ToLower().Contains(term) || task.ObjectName.Contains(rawTerm) ||
                    (task.Client != null && (task.Client.Name.ToLower().Contains(term) || task.Client.Name.Contains(rawTerm))) ||
                    (task.ClientCase != null && (task.ClientCase.Title.ToLower().Contains(term) || task.ClientCase.Title.Contains(rawTerm))) ||
                    task.Title.ToLower().Contains(term) || task.Title.Contains(rawTerm) ||
                    (task.LegalEntity != null &&
                        ((!string.IsNullOrWhiteSpace(task.LegalEntity.ShortName)
                            ? task.LegalEntity.ShortName.Trim()
                            : !string.IsNullOrWhiteSpace(task.LegalEntity.FullName)
                                ? task.LegalEntity.FullName.Trim()
                                : "Юрлицо #" + task.LegalEntity.Id).ToLower().Contains(term) ||
                        (!string.IsNullOrWhiteSpace(task.LegalEntity.ShortName)
                            ? task.LegalEntity.ShortName.Trim()
                            : !string.IsNullOrWhiteSpace(task.LegalEntity.FullName)
                                ? task.LegalEntity.FullName.Trim()
                                : "Юрлицо #" + task.LegalEntity.Id).Contains(rawTerm))));
            }

            query = query.Where(task =>
                task.ObjectName.ToLower().Contains(term) ||
                task.ObjectName.Contains(rawTerm) ||
                (task.Client != null && (
                    task.Client.Name.ToLower().Contains(term) ||
                    task.Client.Name.Contains(rawTerm))) ||
                (task.LegalEntity != null && (
                    task.LegalEntity.ShortName.ToLower().Contains(term) ||
                    task.LegalEntity.ShortName.Contains(rawTerm) ||
                    (task.LegalEntity.FullName ?? "").ToLower().Contains(term) ||
                    (task.LegalEntity.FullName ?? "").Contains(rawTerm) ||
                    (task.LegalEntity.Inn ?? "").ToLower().Contains(term) ||
                    (task.LegalEntity.Inn ?? "").Contains(rawTerm))) ||
                (task.ClientCase != null && (
                    task.ClientCase.Title.ToLower().Contains(term) ||
                    task.ClientCase.Title.Contains(rawTerm))) ||
                task.Title.ToLower().Contains(term) ||
                task.Title.Contains(rawTerm));
        }

        return query;
    }

    private static IQueryable<TaskJournalItem> ApplyTaskJournalSort(
        IQueryable<TaskJournalItem> query,
        string? sortBy,
        string? sortDir)
    {
        var desc = string.Equals(sortDir, "desc", StringComparison.OrdinalIgnoreCase);
        return (sortBy?.Trim().ToLowerInvariant()) switch
        {
            "counterparty" or "client" => desc
                ? query.OrderByDescending(task =>
                        (task.Client != null ? task.Client.Name : null) ??
                        (task.LegalEntity != null ? task.LegalEntity.ShortName ?? task.LegalEntity.FullName : null) ??
                        task.ObjectName)
                    .ThenBy(task => task.ClientCase != null ? task.ClientCase.Title : string.Empty)
                    .ThenBy(task => task.Id)
                : query.OrderBy(task =>
                        (task.Client != null ? task.Client.Name : null) ??
                        (task.LegalEntity != null ? task.LegalEntity.ShortName ?? task.LegalEntity.FullName : null) ??
                        task.ObjectName)
                    .ThenBy(task => task.ClientCase != null ? task.ClientCase.Title : string.Empty)
                    .ThenBy(task => task.Id),
            "title" => desc
                ? query.OrderByDescending(task => task.Title).ThenBy(task => task.Id)
                : query.OrderBy(task => task.Title).ThenBy(task => task.Id),
            "assignee" => desc
                ? query.OrderByDescending(task => task.AssigneeName).ThenBy(task => task.Id)
                : query.OrderBy(task => task.AssigneeName).ThenBy(task => task.Id),
            "author" => desc
                ? query.OrderByDescending(task => task.AuthorName).ThenBy(task => task.Id)
                : query.OrderBy(task => task.AuthorName).ThenBy(task => task.Id),
            "type" => desc
                ? query.OrderByDescending(task => task.Type).ThenBy(task => task.Id)
                : query.OrderBy(task => task.Type).ThenBy(task => task.Id),
            "result" => desc
                ? query.OrderByDescending(task => task.Result ?? string.Empty).ThenBy(task => task.Id)
                : query.OrderBy(task => task.Result ?? string.Empty).ThenBy(task => task.Id),
            "status" => desc
                ? query.OrderByDescending(task => task.Status).ThenBy(task => task.Id)
                : query.OrderBy(task => task.Status).ThenBy(task => task.Id),
            "dueat" or "duedate" or "date" => desc
                ? query.OrderByDescending(task => task.DueAt).ThenBy(task => task.Id)
                : query.OrderBy(task => task.DueAt).ThenBy(task => task.Id),
            _ => desc
                ? query.OrderByDescending(task => task.DueAt).ThenBy(task => task.Id)
                : query.OrderBy(task => task.DueAt).ThenBy(task => task.Id),
        };
    }

    private static string? NormalizePlanningReportFormat(string? format)
    {
        var normalized = (format ?? string.Empty).Trim().TrimStart('.').ToLowerInvariant();
        return normalized switch
        {
            "html" => "html",
            "word" or "doc" or "docx" => "word",
            "pdf" => "pdf",
            _ => null,
        };
    }

    private static string BuildTaskPlanningReportFilterText(
        string? status, string? type, string? priority, DateTime? from, DateTime? to,
        string? search, int? assigneeUserId, int? clientCaseId, int? clientId, int? legalEntityId, TimeZoneInfo timeZone,
        bool? underControl, int? authorUserId, string? participantRole, bool approvalScope, string? metric, string? billingStatus, bool untriaged)
    {
        var parts = new List<string>();
        if (!string.IsNullOrWhiteSpace(search))
        {
            // The same text is used in HTML and Word XML; replace invalid XML controls without changing the actual filter.
            var visibleSearch = new StringBuilder();
            foreach (var rune in search.Trim().EnumerateRunes())
            {
                var value = rune.Value;
                visibleSearch.Append(value is >= 0x20 and <= 0xD7FF or >= 0xE000 and <= 0xFFFD or >= 0x10000 and <= 0x10FFFF
                    ? rune.ToString() : " ");
            }
            parts.Add($"поиск: {visibleSearch.ToString().Trim()}");
        }
        if (assigneeUserId.HasValue) parts.Add(assigneeUserId.Value == -1 ? "исполнитель: условия несовместимы" : $"исполнитель: №{assigneeUserId.Value}");
        if (clientCaseId.HasValue) parts.Add($"дело: №{clientCaseId.Value}");
        if (clientId.HasValue) parts.Add(clientId.Value == -1 ? "клиент: условия несовместимы" : $"клиент: №{clientId.Value}");
        if (legalEntityId.HasValue) parts.Add(legalEntityId.Value == -1 ? "организация: условия несовместимы" : $"организация: №{legalEntityId.Value}");
        if (underControl.HasValue) parts.Add(underControl.Value ? "на контроле" : "без контроля");
        if (authorUserId.HasValue) parts.Add($"автор: №{authorUserId.Value}");
        if (string.Equals(participantRole, "observer", StringComparison.OrdinalIgnoreCase)) parts.Add("участие: наблюдатель");
        if (string.Equals(participantRole, "approver", StringComparison.OrdinalIgnoreCase)) parts.Add("участие: согласующий");
        if (approvalScope) parts.Add("согласования");
        if (untriaged) parts.Add("неразобранные");
        var metricLabel = metric?.Trim().ToLowerInvariant() switch
        {
            "active" => "активные",
            "overdue" => "просроченные",
            "today" => "на сегодня",
            "highpriority" => "высокий или срочный приоритет",
            _ => null,
        };
        if (metricLabel is not null) parts.Add($"показатель: {metricLabel}");
        var billingLabel = billingStatus?.Trim().ToLowerInvariant() switch
        {
            "unbilled" => "платные задачи без счёта",
            "fixed" => "по фиксированному договору",
            "invoiced" => "включённые в счёт",
            "internal" => "неоплачиваемые",
            "legacy" => "требуют распределения",
            _ => null,
        };
        if (billingLabel is not null) parts.Add($"учёт: {billingLabel}");
        if (!string.IsNullOrWhiteSpace(status) && !string.Equals(status, "all", StringComparison.OrdinalIgnoreCase))
        {
            parts.Add(status.ToLowerInvariant() switch
            {
                "active" => "статус: активные",
                "overdue" => "статус: просроченные",
                "completed" => "статус: завершённые и отменённые",
                _ => $"статус: {TaskStatusLabel(NormalizeEnumValue(status, AllowedStatuses, "new")).ToLowerInvariant()}",
            });
        }

        if (!string.IsNullOrWhiteSpace(type) && !string.Equals(type, "all", StringComparison.OrdinalIgnoreCase))
        {
            parts.Add($"тип: {TaskTypeLabel(NormalizeEnumValue(type, AllowedTypes, "task")).ToLowerInvariant()}");
        }

        if (!string.IsNullOrWhiteSpace(priority) && !string.Equals(priority, "all", StringComparison.OrdinalIgnoreCase))
        {
            parts.Add(string.Equals(priority, "highPriority", StringComparison.OrdinalIgnoreCase)
                ? "приоритет: высокий или срочный"
                : $"приоритет: {TaskPriorityLabel(NormalizeEnumValue(priority, AllowedPriorities, "normal")).ToLowerInvariant()}");
        }

        if (from.HasValue || to.HasValue)
        {
            var fromText = from.HasValue ? FormatPlanningDate(from.Value, timeZone) : "без начала";
            var toText = to.HasValue ? FormatPlanningDate(to.Value, timeZone) : "без окончания";
            parts.Add($"срок: {fromText} - {toText}");
        }

        return parts.Count == 0 ? "Все доступные задачи" : string.Join("; ", parts);
    }

    private static string BuildTaskPlanningReportHtml(
        IReadOnlyList<TaskJournalItem> tasks,
        string filterText,
        DateTime generatedAtUtc,
        TimeZoneInfo timeZone,
        bool showGeneratedAt)
    {
        var html = new StringBuilder();
        html.AppendLine("<!doctype html>");
        html.AppendLine("<html lang=\"ru\">");
        html.AppendLine("<head>");
        html.AppendLine("<meta charset=\"utf-8\">");
        html.AppendLine("<title>Планинг по клиентам</title>");
        html.AppendLine("<style>");
        html.AppendLine("@page { size: A4 landscape; margin: 12mm; }");
        html.AppendLine("body { font-family: Arial, sans-serif; color: #111827; font-size: 11px; }");
        html.AppendLine("h1 { margin: 0 0 8px; text-align: center; font-size: 20px; letter-spacing: .04em; }");
        html.AppendLine(".meta { margin: 0 0 14px; color: #475569; text-align: center; }");
        html.AppendLine("table { width: 100%; border-collapse: collapse; table-layout: fixed; }");
        html.AppendLine("thead { display: table-header-group; }");
        html.AppendLine("th, td { border: 1px solid #94a3b8; padding: 6px 7px; vertical-align: top; word-wrap: break-word; }");
        html.AppendLine("th { background: #e2e8f0; text-transform: uppercase; font-size: 9px; letter-spacing: .08em; }");
        html.AppendLine(".client-row td { background: #dbeafe; font-weight: 700; font-size: 12px; }");
        html.AppendLine(".case-row td { background: #f1f5f9; font-weight: 700; }");
        html.AppendLine(".empty-row td { text-align: center; color: #64748b; padding: 18px; }");
        html.AppendLine(".small { color: #64748b; font-size: 10px; margin-top: 3px; }");
        html.AppendLine(".overdue-note { color: #dc2626; font-size: 10px; font-weight: 700; margin-top: 3px; }");
        html.AppendLine(".num { width: 5%; text-align: center; }");
        html.AppendLine(".kind { width: 10%; }");
        html.AppendLine(".task { width: 28%; }");
        html.AppendLine(".due { width: 12%; }");
        html.AppendLine(".status { width: 12%; }");
        html.AppendLine(".assignee { width: 16%; }");
        html.AppendLine(".comment { width: 17%; }");
        html.AppendLine("</style>");
        html.AppendLine("</head>");
        html.AppendLine("<body>");
        html.AppendLine("<h1>ПЛАНИНГ ПО КЛИЕНТАМ</h1>");
        var generatedLabel = showGeneratedAt ? $"Сформировано: {Html(FormatPlanningDate(generatedAtUtc, timeZone))}. " : string.Empty;
        html.AppendLine($"<p class=\"meta\">{generatedLabel}Фильтр: {Html(filterText)}. Задач: {tasks.Count}.</p>");
        if (tasks.Count == 0)
        {
            html.AppendLine("<table><tbody><tr class=\"empty-row\"><td colspan=\"7\">По выбранным фильтрам задач нет.</td></tr></tbody></table>");
        }
        else
        {
            foreach (var clientGroup in tasks
                .GroupBy(GetPlanningClientName)
                .OrderBy(group => group.Key, StringComparer.OrdinalIgnoreCase))
            {
                foreach (var caseGroup in clientGroup
                    .GroupBy(GetPlanningCaseTitle)
                    .OrderBy(group => group.Key, StringComparer.OrdinalIgnoreCase))
                {
                    html.AppendLine("<table><colgroup><col class=\"num\"><col class=\"kind\"><col class=\"task\"><col class=\"due\"><col class=\"status\"><col class=\"assignee\"><col class=\"comment\"></colgroup><thead>");
                    html.AppendLine($"<tr class=\"client-row\"><td colspan=\"7\">КЛИЕНТ | {Html(clientGroup.Key)}</td></tr>");
                    html.AppendLine($"<tr class=\"case-row\"><td colspan=\"7\">ДЕЛО | {Html(caseGroup.Key)}</td></tr>");
                    AppendTaskPlanningHeader(html);
                    html.AppendLine("</thead><tbody>");

                    var rowNumber = 1;
                    foreach (var task in caseGroup.OrderBy(item => item.DueAt).ThenBy(item => item.Id))
                    {
                        var description = Html(task.Title);
                        if (!string.IsNullOrWhiteSpace(task.Description) &&
                            !string.Equals(task.Description.Trim(), task.Title.Trim(), StringComparison.OrdinalIgnoreCase))
                        {
                            description += $"<div class=\"small\">{Html(task.Description)}</div>";
                        }

                        html.AppendLine("<tr>");
                        html.AppendLine($"<td class=\"num\">{rowNumber}</td>");
                        html.AppendLine($"<td class=\"kind\">{Html(TaskTypeLabel(task.Type))}</td>");
                        html.AppendLine($"<td class=\"task\">{description}</td>");
                        html.AppendLine($"<td class=\"due\">{Html(FormatPlanningDate(task.DueAt, timeZone))}</td>");
                        var statusHtml = Html(TaskStatusLabel(ResolveTaskStatus(task)));
                        if (IsTaskDueOverdue(task, generatedAtUtc))
                        {
                            statusHtml += "<div class=\"overdue-note\">Просрочена</div>";
                        }

                        html.AppendLine($"<td class=\"status\">{statusHtml}</td>");
                        html.AppendLine($"<td class=\"assignee\">{Html(GetPlanningAssigneeName(task))}</td>");
                        html.AppendLine($"<td class=\"comment\">{Html(task.Result)}</td>");
                        html.AppendLine("</tr>");
                        rowNumber++;
                    }
                    html.AppendLine("</tbody></table>");
                }
            }
        }

        html.AppendLine("</body>");
        html.AppendLine("</html>");
        return html.ToString();
    }

    private static byte[] BuildTaskPlanningWordDocument(
        IReadOnlyList<TaskJournalItem> tasks,
        string filterText,
        DateTime generatedAtUtc,
        TimeZoneInfo timeZone,
        bool showGeneratedAt)
    {
        var items = tasks.Select(task => new TaskPlanningWordItem(
            GetPlanningClientName(task),
            GetPlanningCaseTitle(task),
            TaskTypeLabel(task.Type),
            task.Title,
            task.Description,
            FormatPlanningDate(task.DueAt, timeZone),
            TaskStatusLabel(ResolveTaskStatus(task)),
            IsTaskDueOverdue(task, generatedAtUtc),
            GetPlanningAssigneeName(task),
            task.Result)).ToArray();

        return TaskPlanningWordDocumentBuilder.Build(
            items,
            showGeneratedAt ? FormatPlanningDate(generatedAtUtc, timeZone) : null,
            filterText);
    }

    private static void AppendTaskPlanningHeader(StringBuilder html)
    {
        html.AppendLine("<tr>");
        html.AppendLine("<th class=\"num\">№ П/П</th>");
        html.AppendLine("<th class=\"kind\">ЗАДАЧА</th>");
        html.AppendLine("<th class=\"task\">ОПИСАНИЕ ЗАДАЧИ</th>");
        html.AppendLine("<th class=\"due\">СРОК</th>");
        html.AppendLine("<th class=\"status\">СТАТУС</th>");
        html.AppendLine("<th class=\"assignee\">ИСПОЛНИТЕЛЬ</th>");
        html.AppendLine("<th class=\"comment\">КОММЕНТАРИЙ</th>");
        html.AppendLine("</tr>");
    }

    private static string GetPlanningClientName(TaskJournalItem task)
    {
        if (task.Client is not null && !string.IsNullOrWhiteSpace(task.Client.Name))
        {
            return task.Client.Name.Trim();
        }

        if (task.LegalEntity is not null)
        {
            var legalEntityName = GetLegalEntityName(task.LegalEntity);
            if (!string.IsNullOrWhiteSpace(legalEntityName))
            {
                return legalEntityName;
            }
        }

        return !string.IsNullOrWhiteSpace(task.ObjectName)
            ? task.ObjectName.Trim()
            : "Без клиента";
    }

    private static string GetPlanningCaseTitle(TaskJournalItem task)
    {
        if (task.ClientCase is not null && !string.IsNullOrWhiteSpace(task.ClientCase.Title))
        {
            return task.ClientCase.Title.Trim();
        }

        return !string.IsNullOrWhiteSpace(task.ObjectName)
            ? task.ObjectName.Trim()
            : "Без дела";
    }

    private static string GetPlanningAssigneeName(TaskJournalItem task)
    {
        var names = new List<string>();
        if (!string.IsNullOrWhiteSpace(task.AssigneeName))
        {
            names.Add(task.AssigneeName.Trim());
        }

        names.AddRange(task.Participants
            .Where(participant => string.Equals(participant.Role, "assignee", StringComparison.OrdinalIgnoreCase))
            .Select(participant => participant.DisplayName)
            .Where(name => !string.IsNullOrWhiteSpace(name))
            .Select(name => name.Trim()));

        var distinct = names
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .ToList();

        return distinct.Count == 0 ? "—" : string.Join(", ", distinct);
    }

    private static string FormatPlanningDate(DateTime value, TimeZoneInfo? timeZone = null)
    {
        var localValue = timeZone is null
            ? value
            : CalendarTimeZoneHelper.ToUserLocal(NormalizeUtcInstant(value), timeZone);
        return localValue.TimeOfDay == TimeSpan.Zero
            ? localValue.ToString("dd.MM.yyyy", CultureInfo.GetCultureInfo("ru-RU"))
            : localValue.ToString("dd.MM.yyyy HH:mm", CultureInfo.GetCultureInfo("ru-RU"));
    }

    private static string Html(string? value)
        => WebUtility.HtmlEncode(string.IsNullOrWhiteSpace(value) ? "—" : value.Trim());

    private IQueryable<TaskJournalItem> BuildVisibleTasksQuery(TaskAccess access)
    {
        return BuildVisibleTaskBaseQuery(access)
            .Include(task => task.Client)
            .Include(task => task.LegalEntity)
            .Include(task => task.ClientCase)
            .Include(task => task.BillingContract)
            .Include(task => task.BillingInvoice)
            .Include(task => task.ContractorPayment)
            .Include(task => task.Participants)
            .AsQueryable();
    }

    private static IQueryable<TaskJournalItem> ProjectTaskReadItems(IQueryable<TaskJournalItem> query)
        => query.Select(task => new TaskJournalItem
        {
            Id = task.Id,
            ClientId = task.ClientId,
            Client = task.Client == null
                ? null
                : new Client
                {
                    Id = task.Client.Id,
                    Name = task.Client.Name,
                },
            LegalEntityId = task.LegalEntityId,
            LegalEntity = task.LegalEntity == null
                ? null
                : new LegalEntity
                {
                    Id = task.LegalEntity.Id,
                    ShortName = task.LegalEntity.ShortName,
                    FullName = task.LegalEntity.FullName,
                },
            ClientCaseId = task.ClientCaseId,
            ClientCase = task.ClientCase == null
                ? null
                : new ClientCase
                {
                    Id = task.ClientCase.Id,
                    Title = task.ClientCase.Title,
                },
            ClientBillingClassification = task.ClientBillingClassification,
            BillingContractId = task.BillingContractId,
            BillingContract = task.BillingContract == null
                ? null
                : new Contract
                {
                    Id = task.BillingContract.Id,
                    Number = task.BillingContract.Number,
                },
            BillingModeSnapshot = task.BillingModeSnapshot,
            BillingInvoiceId = task.BillingInvoiceId,
            BillingInvoice = task.BillingInvoice == null
                ? null
                : new Payment
                {
                    Id = task.BillingInvoice.Id,
                    Account = task.BillingInvoice.Account,
                },
            ObjectName = task.ObjectName,
            Title = task.Title,
            Description = task.Description,
            AssigneeUserId = task.AssigneeUserId,
            AssigneeName = task.AssigneeName,
            AuthorUserId = task.AuthorUserId,
            AuthorName = task.AuthorName,
            DueAt = task.DueAt,
            ApprovalDueAt = task.ApprovalDueAt,
            PlannedDurationMinutes = task.PlannedDurationMinutes,
            ContractorPaymentEnabled = task.ContractorPaymentEnabled,
            ContractorPaymentAmount = task.ContractorPaymentAmount,
            ContractorPaymentDueDate = task.ContractorPaymentDueDate,
            ContractorPaymentOnResult = task.ContractorPaymentOnResult,
            ContractorPaymentResultDelayDays = task.ContractorPaymentResultDelayDays,
            ContractorPaymentId = task.ContractorPaymentId,
            ContractorPayment = task.ContractorPayment == null
                ? null
                : new Payment
                {
                    Id = task.ContractorPayment.Id,
                    Status = task.ContractorPayment.Status,
                },
            Type = task.Type,
            Priority = task.Priority,
            Status = string.Equals(task.Status, "cancelled", StringComparison.OrdinalIgnoreCase)
                ? "cancelled"
                : task.Status,
            IsUnderControl = task.IsUnderControl,
            ControlMarkedAt = task.ControlMarkedAt,
            ControlMarkedByUserId = task.ControlMarkedByUserId,
            ControlMarkedByUserName = task.ControlMarkedByUserName,
            Result = task.Result,
            RemindersJson = task.RemindersJson,
            ChannelsJson = task.ChannelsJson,
            TagsJson = task.TagsJson,
            RecurrenceEnabled = task.RecurrenceEnabled,
            RecurrenceFrequency = task.RecurrenceFrequency,
            RecurrenceInterval = task.RecurrenceInterval,
            RecurrenceDayOfWeek = task.RecurrenceDayOfWeek,
            RecurrenceDayOfMonth = task.RecurrenceDayOfMonth,
            RecurrenceMonth = task.RecurrenceMonth,
            RecurrenceTimeMinutes = task.RecurrenceTimeMinutes,
            RecurrenceSkipWeekends = task.RecurrenceSkipWeekends,
            RecurrenceTimeZoneId = task.RecurrenceTimeZoneId,
            RecurrenceNextAt = task.RecurrenceNextAt,
            RecurrencePreviousTaskId = task.RecurrencePreviousTaskId,
            RecurrenceSequence = task.RecurrenceSequence,
            CreatedAt = task.CreatedAt,
            UpdatedAt = task.UpdatedAt,
            Participants = task.Participants
                .Select(participant => new TaskJournalParticipant
                {
                    Id = participant.Id,
                    TaskJournalItemId = participant.TaskJournalItemId,
                    UserId = participant.UserId,
                    Role = participant.Role,
                    DisplayName = participant.DisplayName,
                    Email = participant.Email,
                    SortOrder = participant.SortOrder,
                    ApprovalStatus = participant.ApprovalStatus,
                    Resolution = participant.Resolution,
                    RespondedAt = participant.RespondedAt,
                })
                .ToList(),
        });

    private IQueryable<TaskJournalItem> BuildVisibleTaskBaseQuery(TaskAccess access)
        => _db.TaskJournalItems.ApplyTaskVisibility(access.Visibility, _db);

    private async Task<SectionAccessContext?> GetTaskReadAccessAsync(CancellationToken ct)
    {
        var userId = User.GetUserId();
        if (!userId.HasValue) return null;
        ct.ThrowIfCancellationRequested();

        var access = await _db.ResolveSectionAccessAsync(User, RolePermissionCatalog.Tasks, ct);
        if (access is not null) return access;

        // Preserve the existing bootstrap fallback only while the user table is empty.
        // An absent, inactive or denied user in a populated database remains unauthorized.
        if (await _db.Users.AsNoTracking().AnyAsync(ct)) return null;
        var isAdmin = User.IsInRole("admin");
        return new SectionAccessContext(
            new DataVisibilityAccess(userId.Value, isAdmin, RolePermissionCatalog.Tasks,
                isAdmin ? DataVisibilityScope.All : DataVisibilityScope.Own, new[] { userId.Value }),
            null);
    }

    private async Task<TaskAccess?> GetTaskAccessAsync(CancellationToken ct, string section = RolePermissionCatalog.Tasks)
    {
        var userId = User.GetUserId();
        if (!userId.HasValue)
        {
            return null;
        }

        ct.ThrowIfCancellationRequested();
        var visibility = await _db.ResolveDataVisibilityAsync(User, section, ct);
        if (visibility is null)
        {
            return null;
        }

        var isAdmin = visibility.IsAdmin;
        var permission = await _db.GetUserSectionPermissionAsync(userId.Value, section, ct);
        return new TaskAccess(userId.Value, User.GetDisplayName(), isAdmin, permission, visibility);
    }

    private async Task<TaskJournalSettingsDto> GetTaskJournalSettingsAsync(CancellationToken ct)
    {
        var settings = await _db.SystemSettings
            .AsNoTracking()
            .Where(item =>
                item.Key == RestrictExecutorEditingSettingKey ||
                item.Key == AllowExecutorDeadlineChangeRequestsSettingKey ||
                item.Key == TaskDeadlinePolicy.RestrictKey || item.Key == TaskDeadlinePolicy.ReviewerKey ||
                item.Key == TaskDeadlinePolicy.ModeKey || item.Key == TaskDeadlinePolicy.RestrictedUsersKey ||
                item.Key == TaskDeadlinePolicy.AdminExceptionRolesKey || item.Key == TaskDeadlinePolicy.AdminOtherAuthorRolesKey ||
                item.Key == ExecutorCompletionAllowedUserIdsSettingKey ||
                item.Key == RequireCompletionApprovalSettingKey ||
                item.Key == CompletionApprovalModeSettingKey ||
                item.Key == CompletionApprovalRequiredUserIdsSettingKey ||
                item.Key == CompletionApprovalReviewerSettingKey ||
                item.Key == TaskCompletionApprovalPolicy.BackupKey || item.Key == TaskCompletionApprovalPolicy.OrderKey ||
                item.Key == TaskCompletionApprovalPolicy.OnRevisionKey ||
                item.Key == TaskCompletionApprovalPolicy.StageOrderKey ||
                item.Key == RequireCompletionResultSettingKey ||
                item.Key == DailyOverdueReminderEnabledSettingKey ||
                item.Key == TaskOverdueEscalation.SettingKey ||
                item.Key == ObserverManagerRolesSettingKey ||
                item.Key == BirthdayTaskAutomationEnabledSettingKey ||
                item.Key == EmployeeBirthdayTaskAutomationEnabledSettingKey ||
                item.Key == BirthdayTaskLeadDaysSettingKey ||
                item.Key == BirthdayClientUseSelectedAssigneeSettingKey ||
                item.Key == BirthdayTaskAssigneeUserIdSettingKey ||
                item.Key == CaseFinalReportAssigneeUserIdSettingKey ||
                item.Key == CourtEventLeaderUserIdSettingKey ||
                item.Key == AllowAdminCompleteAnyTaskSettingKey ||
                item.Key == FinancialDocumentsResponsibleUserSettingKey ||
                item.Key == ApprovalDueDaysSettingKey ||
                item.Key == TaskCardWindowModeSettingKey ||
                item.Key == ContractTaskBillingModeSettingKey ||
                item.Key == TaskInvoiceScope.Setting ||
                item.Key == RequireContractOnCreationKey ||
                item.Key == TaskBillingDefaults.CourtHearingKey ||
                item.Key == TaskBillingDefaults.CourtAttendanceKey ||
                item.Key == TaskBillingDefaults.CaseFinalReportKey ||
                item.Key == TaskBillingDefaults.CancelledKey ||
                item.Key == ApprovalQuickActionModeSettingKey ||
                item.Key == TaskStickerStylesSettingKey ||
                item.Key == CaseInactivityAutomationEnabledSettingKey ||
                item.Key == CaseInactivityAutomationDaysSettingKey ||
                item.Key == CaseInactivityAutomationLimitSettingKey ||
                item.Key == CaseInactivityAutomationDefaultAssigneeSettingKey ||
                item.Key == CaseInactivityAutomationEscalationDaysSettingKey ||
                item.Key == CaseInactivityAutomationEscalationUserSettingKey ||
                item.Key == CaseInactivityAutomationRunLocalTimeSettingKey ||
                item.Key == CaseInactivityAutomationScheduleTimeZoneSettingKey)
            .ToDictionaryAsync(item => item.Key, item => item.Value, ct);

        var defaultAssigneeUserId = ParseIntSetting(settings.GetValueOrDefault(CaseInactivityAutomationDefaultAssigneeSettingKey), 0);
        var escalationUserId = ParseIntSetting(settings.GetValueOrDefault(CaseInactivityAutomationEscalationUserSettingKey), 0);
        var financialDocumentsResponsibleUserId = ParseIntSetting(settings.GetValueOrDefault(FinancialDocumentsResponsibleUserSettingKey), 0);
        var birthdayAssigneeUserId = ParseIntSetting(settings.GetValueOrDefault(BirthdayTaskAssigneeUserIdSettingKey), 0);
        var caseFinalReportAssigneeUserId = ParseIntSetting(settings.GetValueOrDefault(CaseFinalReportAssigneeUserIdSettingKey), 0);
        var courtEventLeaderUserId = ParseIntSetting(settings.GetValueOrDefault(CourtEventLeaderUserIdSettingKey), 0);
        var birthdayAssigneeName = birthdayAssigneeUserId > 0
            ? await _db.Users.AsNoTracking()
                .Where(user => user.Id == birthdayAssigneeUserId && user.IsActive && user.IsApproved)
                .Select(user => user.FullName ?? user.Email)
                .FirstOrDefaultAsync(ct) ?? string.Empty
            : string.Empty;
        var caseFinalReportAssigneeName = caseFinalReportAssigneeUserId > 0
            ? await _db.Users.AsNoTracking()
                .Where(user => user.Id == caseFinalReportAssigneeUserId && user.IsActive && user.IsApproved)
                .Select(user => user.FullName ?? user.Email)
                .FirstOrDefaultAsync(ct) ?? string.Empty
            : string.Empty;
        var courtEventLeaderName = courtEventLeaderUserId > 0
            ? await _db.Users.AsNoTracking()
                .Where(user => user.Id == courtEventLeaderUserId && user.IsActive && user.IsApproved)
                .Select(user => user.FullName ?? user.Email)
                .FirstOrDefaultAsync(ct) ?? string.Empty
            : string.Empty;
        var financialDocumentsResponsibleUserName = financialDocumentsResponsibleUserId > 0
            ? await _db.Users.AsNoTracking()
                .Where(user => user.Id == financialDocumentsResponsibleUserId && user.IsActive && user.IsApproved)
                .Select(user => user.FullName ?? user.Email)
                .FirstOrDefaultAsync(ct) ?? string.Empty
            : string.Empty;
        var effectiveFinancialDocumentsResponsibleUserId = string.IsNullOrWhiteSpace(financialDocumentsResponsibleUserName)
            ? 0
            : financialDocumentsResponsibleUserId;
        var inactivityDays = Math.Clamp(ParseIntSetting(settings.GetValueOrDefault(CaseInactivityAutomationDaysSettingKey), 14), 1, 365);
        var stickerStyles = ParseTaskStickerStyles(settings.GetValueOrDefault(TaskStickerStylesSettingKey));
        var completionApprovalReviewerUserId = ParseIntSetting(settings.GetValueOrDefault(CompletionApprovalReviewerSettingKey), 0);
        var completionApprovalOrder = settings.GetValueOrDefault(TaskCompletionApprovalPolicy.OrderKey);
        var completionApprovalOnRevision = settings.GetValueOrDefault(TaskCompletionApprovalPolicy.OnRevisionKey);
        var completionApprovalStageOrder = settings.GetValueOrDefault(TaskCompletionApprovalPolicy.StageOrderKey);
        var completionApprovalMode = ReadCompletionApprovalMode(settings);
        return new TaskJournalSettingsDto
        {
            RestrictExecutorEditing = ParseBoolSetting(settings.GetValueOrDefault(RestrictExecutorEditingSettingKey), true),
            AllowExecutorDeadlineChangeRequests = ParseBoolSetting(settings.GetValueOrDefault(AllowExecutorDeadlineChangeRequestsSettingKey), true),
            RestrictExecutorDeadlineChanges = ParseBoolSetting(settings.GetValueOrDefault(TaskDeadlinePolicy.RestrictKey), false),
            DeadlineChangeRestrictionMode = TaskDeadlinePolicy.ReadMode(settings),
            DeadlineChangeRestrictedUserIds = ParseUserIdListSetting(settings.GetValueOrDefault(TaskDeadlinePolicy.RestrictedUsersKey)),
            DeadlineChangeReviewerUserId = ParseIntSetting(settings.GetValueOrDefault(TaskDeadlinePolicy.ReviewerKey), 0) is > 0 and var deadlineReviewerId ? deadlineReviewerId : null,
            DeadlineChangeAdminExceptionRoleIds = ParseUserIdListSetting(settings.GetValueOrDefault(TaskDeadlinePolicy.AdminExceptionRolesKey)),
            DeadlineChangeAdminOtherAuthorRoleIds = ParseUserIdListSetting(settings.GetValueOrDefault(TaskDeadlinePolicy.AdminOtherAuthorRolesKey)),
            ExecutorCompletionAllowedUserIds = ParseUserIdListSetting(settings.GetValueOrDefault(ExecutorCompletionAllowedUserIdsSettingKey)),
            RequireCompletionApproval = completionApprovalMode == "all",
            CompletionApprovalMode = completionApprovalMode,
            CompletionApprovalOrder = TaskCompletionApprovalPolicy.IsKnownOrder(completionApprovalOrder) ? completionApprovalOrder! : "authorFirst",
            CompletionApprovalOnRevision = TaskCompletionApprovalPolicy.IsKnownOnRevision(completionApprovalOnRevision) ? completionApprovalOnRevision! : "resume",
            CompletionApprovalStageOrder = TaskCompletionApprovalPolicy.IsKnownStageOrder(completionApprovalStageOrder) ? completionApprovalStageOrder! : "keepOrder",
            CompletionApprovalBackupUserId = ParseIntSetting(settings.GetValueOrDefault(TaskCompletionApprovalPolicy.BackupKey), 0) is > 0 and var backupId ? backupId : null,
            CompletionApprovalRequiredUserIds = ParseUserIdListSetting(settings.GetValueOrDefault(CompletionApprovalRequiredUserIdsSettingKey)),
            CompletionApprovalReviewerUserId = completionApprovalReviewerUserId > 0 ? completionApprovalReviewerUserId : null,
            RequireCompletionResult = ParseBoolSetting(settings.GetValueOrDefault(RequireCompletionResultSettingKey), true),
            OverdueEscalation = TaskOverdueEscalation.ReadRoute(settings.GetValueOrDefault(TaskOverdueEscalation.SettingKey))?.Settings
                ?? new TaskOverdueEscalationSettingsDto(),
            ObserverManagerRoleIds = ParseUserIdListSetting(settings.GetValueOrDefault(ObserverManagerRolesSettingKey)),
            DailyOverdueReminderEnabled = ParseBoolSetting(settings.GetValueOrDefault(DailyOverdueReminderEnabledSettingKey), true),
            BirthdayTaskAutomationEnabled = ParseBoolSetting(settings.GetValueOrDefault(BirthdayTaskAutomationEnabledSettingKey), false),
            EmployeeBirthdayTaskAutomationEnabled = ParseBoolSetting(settings.GetValueOrDefault(EmployeeBirthdayTaskAutomationEnabledSettingKey), false),
            BirthdayTaskLeadDays = Math.Clamp(ParseIntSetting(settings.GetValueOrDefault(BirthdayTaskLeadDaysSettingKey), 7), 0, 60),
            BirthdayClientUseSelectedAssignee = ParseBoolSetting(settings.GetValueOrDefault(BirthdayClientUseSelectedAssigneeSettingKey), false),
            BirthdayTaskAssigneeUserId = string.IsNullOrWhiteSpace(birthdayAssigneeName) ? null : birthdayAssigneeUserId,
            BirthdayTaskAssigneeUserName = birthdayAssigneeName,
            CaseFinalReportAssigneeUserId = string.IsNullOrWhiteSpace(caseFinalReportAssigneeName) ? null : caseFinalReportAssigneeUserId,
            CaseFinalReportAssigneeUserName = caseFinalReportAssigneeName,
            CourtEventLeaderUserId = string.IsNullOrWhiteSpace(courtEventLeaderName) ? null : courtEventLeaderUserId,
            CourtEventLeaderUserName = courtEventLeaderName,
            AllowAdminCompleteAnyTask = ParseBoolSetting(settings.GetValueOrDefault(AllowAdminCompleteAnyTaskSettingKey), true),
            FinancialDocumentsResponsibleUserId = effectiveFinancialDocumentsResponsibleUserId > 0 ? effectiveFinancialDocumentsResponsibleUserId : null,
            FinancialDocumentsResponsibleUserName = financialDocumentsResponsibleUserName,
            ApprovalDueDays = Math.Clamp(ParseIntSetting(settings.GetValueOrDefault(ApprovalDueDaysSettingKey), DefaultApprovalDueDays), 1, 365),
            TaskCardWindowMode = NormalizeTaskCardWindowMode(settings.GetValueOrDefault(TaskCardWindowModeSettingKey)),
            ContractTaskBillingMode = settings.GetValueOrDefault(ContractTaskBillingModeSettingKey) == AllowFutureContractClassification
                ? AllowFutureContractClassification : RetainContractTasks,
            AllowActualInvoicesWithoutCase = TaskInvoiceScope.Enabled(settings.GetValueOrDefault(TaskInvoiceScope.Setting)),
            RequireContractOnTaskCreation = ParseBoolSetting(settings.GetValueOrDefault(RequireContractOnCreationKey), true),
            CourtHearingBillingClassification = TaskBillingDefaults.Read(settings.GetValueOrDefault(TaskBillingDefaults.CourtHearingKey)),
            CourtAttendanceBillingClassification = TaskBillingDefaults.Read(settings.GetValueOrDefault(TaskBillingDefaults.CourtAttendanceKey)),
            CaseFinalReportBillingClassification = TaskBillingDefaults.Read(settings.GetValueOrDefault(TaskBillingDefaults.CaseFinalReportKey)),
            CancelledTaskBillingClassification = TaskBillingDefaults.Read(settings.GetValueOrDefault(TaskBillingDefaults.CancelledKey)),
            ApprovalQuickActionMode = NormalizeApprovalQuickActionMode(settings.GetValueOrDefault(ApprovalQuickActionModeSettingKey)),
            CaseInactivityAutomationEnabled = ParseBoolSetting(settings.GetValueOrDefault(CaseInactivityAutomationEnabledSettingKey), true),
            CaseInactivityDays = inactivityDays,
            CaseInactivityLimit = Math.Clamp(ParseIntSetting(settings.GetValueOrDefault(CaseInactivityAutomationLimitSettingKey), 25), 1, 100),
            CaseInactivityDefaultAssigneeUserId = defaultAssigneeUserId > 0 ? defaultAssigneeUserId : null,
            CaseInactivityEscalationDays = Math.Clamp(ParseIntSetting(settings.GetValueOrDefault(CaseInactivityAutomationEscalationDaysSettingKey), 30), inactivityDays, 365),
            CaseInactivityEscalationUserId = escalationUserId > 0 ? escalationUserId : null,
            CaseInactivityFirstRepeatAfterDays = CaseInactivityControlStateMachine.FirstRepeatOffsetDays,
            CaseInactivityCriticalRepeatAfterDays = CaseInactivityControlStateMachine.SecondRepeatOffsetDays,
            CaseInactivityRunLocalTime = TimeOnly.TryParseExact(
                settings.GetValueOrDefault(CaseInactivityAutomationRunLocalTimeSettingKey),
                "HH:mm",
                CultureInfo.InvariantCulture,
                DateTimeStyles.None,
                out var runLocalTime)
                ? runLocalTime.ToString("HH:mm", CultureInfo.InvariantCulture)
                : "09:00",
            CaseInactivityScheduleTimeZone = CalendarTimeZoneHelper.ResolveIanaTimeZoneId(
                CalendarTimeZoneHelper.ResolveTimeZone(
                    settings.GetValueOrDefault(CaseInactivityAutomationScheduleTimeZoneSettingKey))),
            StickerStyles = stickerStyles,
        };
    }

    private static Dictionary<string, TaskStickerStyle> ParseTaskStickerStyles(string? rawValue)
    {
        if (!string.IsNullOrWhiteSpace(rawValue))
        {
            try
            {
                var storedStyles = JsonSerializer.Deserialize<Dictionary<string, TaskStickerStyle>>(rawValue, JsonOptions);
                if (storedStyles is not null &&
                    TryNormalizeTaskStickerStyles(storedStyles, rejectUnknownKeys: false, out var normalized, out _))
                {
                    return normalized;
                }
            }
            catch (JsonException)
            {
                // Поврежденная настройка не должна ломать журнал задач: возвращаем безопасные значения.
            }
        }

        return CloneDefaultTaskStickerStyles();
    }

    private static bool TryNormalizeTaskStickerStyles(
        IReadOnlyDictionary<string, TaskStickerStyle> requestedStyles,
        bool rejectUnknownKeys,
        out Dictionary<string, TaskStickerStyle> normalizedStyles,
        out string error)
    {
        if (rejectUnknownKeys)
        {
            var unknownKey = requestedStyles.Keys.FirstOrDefault(key => !DefaultTaskStickerStyles.ContainsKey(key));
            if (unknownKey is not null)
            {
                normalizedStyles = [];
                error = $"Неизвестный тип стикера: {unknownKey}.";
                return false;
            }
        }

        normalizedStyles = CloneDefaultTaskStickerStyles();
        foreach (var (key, defaultStyle) in DefaultTaskStickerStyles)
        {
            if (!requestedStyles.TryGetValue(key, out var requestedStyle) || requestedStyle is null)
            {
                continue;
            }

            var label = requestedStyle.Label?.Trim();
            var shortLabel = requestedStyle.ShortLabel?.Trim();
            if (string.IsNullOrWhiteSpace(label) || label.Length > 80)
            {
                error = $"Полное название стикера «{defaultStyle.Label}» должно содержать от 1 до 80 символов.";
                return false;
            }

            if (string.IsNullOrWhiteSpace(shortLabel) || shortLabel.Length > 30)
            {
                error = $"Короткое название стикера «{defaultStyle.Label}» должно содержать от 1 до 30 символов.";
                return false;
            }

            if (!TryNormalizeHexColor(requestedStyle.BackgroundColor, out var backgroundColor) ||
                !TryNormalizeHexColor(requestedStyle.TextColor, out var textColor) ||
                !TryNormalizeHexColor(requestedStyle.BorderColor, out var borderColor))
            {
                error = $"Цвета стикера «{defaultStyle.Label}» должны быть указаны в формате #RRGGBB.";
                return false;
            }

            normalizedStyles[key] = new TaskStickerStyle
            {
                Label = label,
                ShortLabel = shortLabel,
                BackgroundColor = backgroundColor,
                TextColor = textColor,
                BorderColor = borderColor,
            };
        }

        error = string.Empty;
        return true;
    }

    private static Dictionary<string, TaskStickerStyle> CloneDefaultTaskStickerStyles()
        => DefaultTaskStickerStyles.ToDictionary(
            pair => pair.Key,
            pair => new TaskStickerStyle
            {
                Label = pair.Value.Label,
                ShortLabel = pair.Value.ShortLabel,
                BackgroundColor = pair.Value.BackgroundColor,
                TextColor = pair.Value.TextColor,
                BorderColor = pair.Value.BorderColor,
            },
            StringComparer.Ordinal);

    private static bool TryNormalizeHexColor(string? value, out string normalized)
    {
        normalized = value?.Trim().ToLowerInvariant() ?? string.Empty;
        return normalized.Length == 7 &&
               normalized[0] == '#' &&
               normalized.AsSpan(1).IndexOfAnyExcept("0123456789abcdef") < 0;
    }

    private static string NormalizeTaskCardWindowMode(string? value)
    {
        return string.Equals(value, TaskCardWindowModeModern, StringComparison.OrdinalIgnoreCase)
            ? TaskCardWindowModeModern
            : TaskCardWindowModeLegacy;
    }

    private static string NormalizeApprovalQuickActionMode(string? value)
    {
        return string.Equals(value, ApprovalQuickActionModeSeparateButton, StringComparison.OrdinalIgnoreCase)
            ? ApprovalQuickActionModeSeparateButton
            : ApprovalQuickActionModeCompletionButton;
    }

    private static string NormalizeApprovalFinalAction(string? value)
    {
        if (string.Equals(value, "complete", StringComparison.OrdinalIgnoreCase))
        {
            return "complete";
        }

        if (string.Equals(value, "returnToAssignee", StringComparison.OrdinalIgnoreCase))
        {
            return "returnToAssignee";
        }

        return string.Empty;
    }

    private async Task UpsertSystemSettingAsync(string key, string value, DateTime nowUtc, CancellationToken ct)
    {
        var setting = await _db.SystemSettings.FirstOrDefaultAsync(item => item.Key == key, ct);
        if (setting is null)
        {
            _db.SystemSettings.Add(new SystemSetting
            {
                Key = key,
                Value = value,
                CreatedAt = nowUtc,
                UpdatedAt = nowUtc,
            });
            return;
        }

        setting.Value = value;
        setting.UpdatedAt = nowUtc;
    }

    private static bool ParseBoolSetting(string? value, bool fallback)
        => bool.TryParse(value, out var parsed) ? parsed : fallback;

    private static int ParseIntSetting(string? value, int fallback)
        => int.TryParse(value, out var parsed) ? parsed : fallback;

    private static List<int> ParseUserIdListSetting(string? value) => TaskCompletionApprovalPolicy.ParseUserIds(value);

    private async Task<TaskParticipantsResolution> ResolveParticipantsAsync(
        UpsertTaskJournalItemRequest request,
        int fallbackUserId,
        CancellationToken ct,
        ICollection<TaskJournalParticipant>? existingParticipants = null)
    {
        if (request.IsUntriaged)
        {
            if (!request.IsInternal || request.ClientId.HasValue || request.LegalEntityId.HasValue
                || request.ClientCaseId.HasValue || request.AssigneeUserId.HasValue
                || !string.IsNullOrWhiteSpace(request.AssigneeName) || request.Participants.Count > 0)
            {
                return TaskParticipantsResolution.Invalid("Неразобранная задача должна быть внутренней, без клиента и исполнителя.");
            }

            return TaskParticipantsResolution.Valid(null, string.Empty, []);
        }

        var drafts = new List<TaskParticipantDraft>();
        var index = 0;
        var selectedIds = request.Participants.Select(participant => participant.UserId).OfType<int>().Distinct().ToArray();
        var users = await _db.Users.AsNoTracking()
            .Where(user => selectedIds.Contains(user.Id) && user.IsActive && user.IsApproved)
            .ToDictionaryAsync(user => user.Id, ct);

        foreach (var participant in request.Participants)
        {
            var role = NormalizeEnumValue(participant.Role, AllowedParticipantRoles, string.Empty);
            if (string.IsNullOrWhiteSpace(role))
            {
                return TaskParticipantsResolution.Invalid("Участник задачи указан с некорректной ролью.");
            }

            var existingObserver = role == "observer" ? existingParticipants?.FirstOrDefault(item =>
                item.Role == role && item.UserId == participant.UserId
                && (item.UserId.HasValue || string.Equals(item.DisplayName, participant.Name?.Trim(), StringComparison.OrdinalIgnoreCase))) : null;
            if (existingObserver is not null)
            {
                drafts.Add(new TaskParticipantDraft(existingObserver.UserId, existingObserver.DisplayName, existingObserver.Email,
                    role, participant.SortOrder ?? index++, existingObserver.ApprovalStatus, existingObserver.Resolution,
                    existingObserver.IsObserverSubscription));
                continue;
            }

            var user = participant.UserId is int selectedId ? users.GetValueOrDefault(selectedId) : null;
            if (role == "observer" && user is null)
            {
                if (!participant.UserId.HasValue)
                    return TaskParticipantsResolution.Invalid("Выберите наблюдателя из сотрудников CRM.");
                // The selection may have become unavailable while the card was open.
                continue;
            }
            if (participant.UserId.HasValue && user is null)
                return TaskParticipantsResolution.Invalid(role == "approver" ? UnavailableManualReviewerMessage : "Указанный участник задачи не найден.");

            if (string.Equals(role, "approver", StringComparison.OrdinalIgnoreCase) && user is null)
            {
                return TaskParticipantsResolution.Invalid("Согласующий должен быть выбран из пользователей системы.");
            }

            var displayName = user is null
                ? NormalizeOptional(participant.Name)
                : BuildUserDisplayName(user.FullName, user.Email);
            if (string.IsNullOrWhiteSpace(displayName))
            {
                return TaskParticipantsResolution.Invalid("Укажите имя участника задачи.");
            }

            // Only the approval action can record a decision. A full card may carry stale
            // display data, including an old timestamp or an approval from a copied task.
            var savedStep = role == "approver" ? existingParticipants?.FirstOrDefault(step =>
                step.Role == "approver" && step.UserId == user!.Id) : null;

            drafts.Add(new TaskParticipantDraft(
                user?.Id,
                displayName,
                user?.Email ?? string.Empty,
                role,
                participant.SortOrder ?? index,
                savedStep?.ApprovalStatus ?? "pending",
                role == "approver" ? savedStep?.Resolution : NormalizeOptional(participant.Resolution),
                IsObserverSubscription: role == "observer",
                ObserverDepartmentId: role == "observer" ? participant.ObserverDepartmentId : null,
                RespondedAt: savedStep?.RespondedAt));
            index++;
        }

        var primaryAssignee = await ResolveAssigneeAsync(request, fallbackUserId, ct);
        if (primaryAssignee is null)
        {
            return TaskParticipantsResolution.Invalid("Указанный исполнитель не найден.");
        }

        var primaryEmail = string.Empty;
        if (primaryAssignee.Value.UserId.HasValue)
        {
            primaryEmail = await _db.Users
                .AsNoTracking()
                .Where(item => item.Id == primaryAssignee.Value.UserId.Value)
                .Select(item => item.Email)
                .FirstOrDefaultAsync(ct) ?? string.Empty;
        }

        var hasPrimaryAssignee = drafts.Any(item =>
            string.Equals(item.Role, "assignee", StringComparison.OrdinalIgnoreCase)
            && ParticipantMatches(item, primaryAssignee.Value.UserId, primaryAssignee.Value.Name));
        if (!hasPrimaryAssignee)
        {
            drafts.Insert(0, new TaskParticipantDraft(
                primaryAssignee.Value.UserId,
                primaryAssignee.Value.Name,
                primaryEmail,
                "assignee",
                0,
                "pending",
                null));
        }

        var normalized = drafts
            .GroupBy(item => ParticipantKey(item), StringComparer.OrdinalIgnoreCase)
            .Select(group => group.OrderBy(item => item.ObserverDepartmentId.HasValue).First())
            .Select((item, position) => item with { SortOrder = item.SortOrder == 0 && item.Role != "approver" ? position : item.SortOrder })
            .ToList();

        return TaskParticipantsResolution.Valid(
            primaryAssignee.Value.UserId,
            primaryAssignee.Value.Name,
            normalized);
    }

    private async Task<(int? UserId, string Name, string? Error)> ResolveTemplateAssigneeAsync(
        UpsertTaskJournalTemplateRequest request,
        CancellationToken ct)
    {
        if (request.AssigneeUserId.HasValue)
        {
            var user = await _db.Users
                .AsNoTracking()
                .Where(item => item.Id == request.AssigneeUserId.Value && item.IsActive && item.IsApproved)
                .Select(item => new { item.Id, item.FullName, item.Email })
                .FirstOrDefaultAsync(ct);

            if (user is null)
            {
                return (null, string.Empty, "Указанный исполнитель шаблона не найден.");
            }

            return (user.Id, string.IsNullOrWhiteSpace(user.FullName) ? user.Email : user.FullName, null);
        }

        return (null, NormalizeOptional(request.AssigneeName) ?? string.Empty, null);
    }

    private async Task<TaskTemplateParticipantsResolution> ResolveTemplateParticipantsAsync(
        UpsertTaskJournalTemplateRequest request,
        CancellationToken ct)
    {
        var drafts = new List<TaskTemplateParticipantDraft>();
        var index = 0;

        foreach (var participant in request.Participants)
        {
            var role = NormalizeEnumValue(participant.Role, AllowedParticipantRoles, string.Empty);
            if (string.IsNullOrWhiteSpace(role))
            {
                return TaskTemplateParticipantsResolution.Invalid("Участник шаблона указан с некорректной ролью.");
            }

            User? user = null;
            if (participant.UserId.HasValue)
            {
                user = await _db.Users
                    .AsNoTracking()
                    .FirstOrDefaultAsync(item => item.Id == participant.UserId.Value && item.IsActive && item.IsApproved, ct);
                if (user is null)
                {
                    return TaskTemplateParticipantsResolution.Invalid("Указанный участник шаблона не найден.");
                }
            }

            if (string.Equals(role, "approver", StringComparison.OrdinalIgnoreCase) && user is null)
            {
                return TaskTemplateParticipantsResolution.Invalid("Согласующий в шаблоне должен быть выбран из пользователей системы.");
            }

            var displayName = user is null
                ? NormalizeOptional(participant.Name)
                : BuildUserDisplayName(user.FullName, user.Email);
            if (string.IsNullOrWhiteSpace(displayName))
            {
                return TaskTemplateParticipantsResolution.Invalid("Укажите имя участника шаблона.");
            }

            drafts.Add(new TaskTemplateParticipantDraft(
                user?.Id,
                displayName,
                user?.Email ?? string.Empty,
                role,
                participant.SortOrder ?? index));
            index++;
        }

        var normalized = drafts
            .GroupBy(item => $"{item.Role}:{item.UserId?.ToString(CultureInfo.InvariantCulture) ?? item.DisplayName}", StringComparer.OrdinalIgnoreCase)
            .Select(group => group.First())
            .Select((item, position) => item with { SortOrder = item.SortOrder == 0 && item.Role != "approver" ? position : item.SortOrder })
            .ToList();

        return TaskTemplateParticipantsResolution.Valid(normalized);
    }

    private async Task<(int? UserId, string Name)?> ResolveAssigneeAsync(
        UpsertTaskJournalItemRequest request,
        int fallbackUserId,
        CancellationToken ct)
    {
        if (request.AssigneeUserId.HasValue)
        {
            var user = await _db.Users
                .AsNoTracking()
                .Where(item => item.Id == request.AssigneeUserId.Value && item.IsActive && item.IsApproved)
                .Select(item => new { item.Id, item.FullName, item.Email })
                .FirstOrDefaultAsync(ct);

            return user is null
                ? null
                : (user.Id, string.IsNullOrWhiteSpace(user.FullName) ? user.Email : user.FullName);
        }

        var name = NormalizeOptional(request.AssigneeName);
        if (!string.IsNullOrWhiteSpace(name))
        {
            return (null, name);
        }

        var fallback = await _db.Users
            .AsNoTracking()
            .Where(item => item.Id == fallbackUserId && item.IsActive)
            .Select(item => new { item.Id, item.FullName, item.Email })
            .FirstOrDefaultAsync(ct);

        return fallback is null
            ? null
            : (fallback.Id, string.IsNullOrWhiteSpace(fallback.FullName) ? fallback.Email : fallback.FullName);
    }

    private Task<User?> FindTaskAuthorAsync(int id, CancellationToken ct)
        => _db.Users.AsNoTracking().FirstOrDefaultAsync(user => user.Id == id && user.IsActive && user.IsApproved, ct);

    private static bool ChangesTaskBinding(TaskJournalItem task, TaskClientBinding binding)
        => task.ClientId != binding.ClientId || task.LegalEntityId != binding.LegalEntityId
            || task.ClientCaseId != binding.ClientCaseId;

    private static bool CanAddFirstContractCase(TaskJournalItem task, TaskClientBinding binding)
        => task.BillingContractId.HasValue && !task.BillingInvoiceId.HasValue && task.Status != "cancelled"
            && !task.ClientCaseId.HasValue && binding.ClientCaseId.HasValue
            && binding.ClientId == task.ClientId && binding.LegalEntityId == task.LegalEntityId
            && !task.ContractorPaymentId.HasValue && !task.ContractorPaymentEnabled && !task.ContractorPaymentOnResult
            && task.ContractorPaymentAmount.GetValueOrDefault() == 0m && !task.ContractorPaymentDueDate.HasValue
            && task.ContractorPaymentResultDelayDays.GetValueOrDefault() == 0;

    private static string? ValidateTaskBindingChange(TaskJournalItem task, TaskClientBinding binding, bool addFirstCase)
    {
        if (!ChangesTaskBinding(task, binding)) return null;
        if (task.BillingInvoiceId.HasValue)
            return "Задача уже включена в счёт. Сначала исправьте счёт, затем меняйте контрагента или дело задачи.";
        if (!addFirstCase && (task.BillingContractId.HasValue || !string.IsNullOrEmpty(task.BillingModeSnapshot)))
            return "Задача сохраняет договорной учёт. Изменение клиента или дела требует отдельной проверки договорной связи.";
        return null;
    }

    private static void ApplyTaskClientBinding(TaskJournalItem task, TaskClientBinding binding,
        TaskBillingDecision? newBindingBilling, DateTime updatedAt)
    {
        if (task.ClientCaseId != binding.ClientCaseId)
        {
            task.InactivityControlCycleNumber = null;
            task.InactivityControlNextCheckAt = null;
        }
        task.ClientId = binding.ClientId;
        task.LegalEntityId = binding.LegalEntityId;
        task.ClientCaseId = binding.ClientCaseId;
        task.ObjectName = BuildObjectName(binding.OwnerName, binding.ClientCaseTitle);
        if (newBindingBilling is null) return;
        task.ClientBillingClassification = newBindingBilling.Classification;
        task.BillingContractId = newBindingBilling.ContractId;
        task.BillingModeSnapshot = newBindingBilling.BillingMode;
        task.BillingDecisionAt = updatedAt;
    }

    private async Task<TaskClientBinding> ResolveClientBindingAsync(
        UpsertTaskJournalItemRequest request,
        CancellationToken ct,
        bool requireVisibleTarget = false)
    {
        var hasClient = request.ClientId is > 0;
        var hasLegalEntity = request.LegalEntityId is > 0;
        if (request.IsInternal)
        {
            return TaskClientBinding.Valid(null, InternalTaskObjectName, null, string.Empty, null, null);
        }

        if (hasClient == hasLegalEntity)
        {
            return TaskClientBinding.Invalid("Укажите одного контрагента задачи: клиента или юрлицо.");
        }

        var cases = _db.ClientCases.AsNoTracking();
        if (requireVisibleTarget && request.ClientCaseId.HasValue)
            cases = cases.ApplyClientCaseVisibility(await _db.ResolveDataVisibilityAsync(User, RolePermissionCatalog.Cases, ct));

        if (hasClient)
        {
            var clients = _db.Clients.AsNoTracking();
            if (requireVisibleTarget)
                clients = clients.ApplyClientVisibility(await _db.ResolveDataVisibilityAsync(User, RolePermissionCatalog.Clients, ct));
            var client = await clients
                .Where(item => item.Id == request.ClientId!.Value)
                .Select(item => new { item.Id, item.Name })
                .FirstOrDefaultAsync(ct);
            if (client is null)
            {
                return TaskClientBinding.Invalid("Указанный клиент не найден.");
            }

            if (!request.ClientCaseId.HasValue || request.ClientCaseId.Value <= 0)
            {
                return TaskClientBinding.Valid(client.Id, client.Name, null, string.Empty, null, null);
            }

            var clientCase = await cases
                .Where(item => item.Id == request.ClientCaseId.Value)
                .Select(item => new { item.Id, item.ClientId, item.LegalEntityId, item.Title })
                .FirstOrDefaultAsync(ct);
            if (clientCase is null)
            {
                return TaskClientBinding.Invalid("Указанное дело не найдено.");
            }

            if (clientCase.ClientId != client.Id)
            {
                return TaskClientBinding.Invalid("Выбранное дело не относится к указанному клиенту.");
            }

            return TaskClientBinding.Valid(client.Id, client.Name, null, string.Empty, clientCase.Id, clientCase.Title);
        }

        var legalEntities = _db.LegalEntities.AsNoTracking();
        if (requireVisibleTarget)
            legalEntities = legalEntities.ApplyLegalEntityVisibility(await _db.ResolveDataVisibilityAsync(User, RolePermissionCatalog.LegalEntities, ct));
        var legalEntity = await legalEntities
            .Where(item => item.Id == request.LegalEntityId!.Value)
            .Select(item => new { item.Id, item.ShortName, item.FullName })
            .FirstOrDefaultAsync(ct);
        if (legalEntity is null)
        {
            return TaskClientBinding.Invalid("Указанное юрлицо не найдено.");
        }

        var legalEntityName = GetLegalEntityName(legalEntity.Id, legalEntity.ShortName, legalEntity.FullName);
        if (!request.ClientCaseId.HasValue || request.ClientCaseId.Value <= 0)
        {
            return TaskClientBinding.Valid(null, string.Empty, legalEntity.Id, legalEntityName, null, null);
        }

        var legalEntityCase = await cases
            .Where(item => item.Id == request.ClientCaseId.Value)
            .Select(item => new { item.Id, item.ClientId, item.LegalEntityId, item.Title })
            .FirstOrDefaultAsync(ct);
        if (legalEntityCase is null)
        {
            return TaskClientBinding.Invalid("Указанное дело не найдено.");
        }

        if (legalEntityCase.LegalEntityId != legalEntity.Id)
        {
            return TaskClientBinding.Invalid("Выбранное дело не относится к указанному юрлицу.");
        }

        return TaskClientBinding.Valid(null, string.Empty, legalEntity.Id, legalEntityName, legalEntityCase.Id, legalEntityCase.Title);
    }

    private static string BuildObjectName(string clientName, string? caseTitle)
        => string.IsNullOrWhiteSpace(clientName)
            ? InternalTaskObjectName
            : string.IsNullOrWhiteSpace(caseTitle)
                ? clientName.Trim()
                : $"{clientName.Trim()} - {caseTitle.Trim()}";

    private async Task<TaskBillingDecision> ResolveTaskBillingDecisionAsync(
        UpsertTaskJournalItemRequest request,
        TaskClientBinding binding,
        CancellationToken ct)
    {
        if (!TaskClientBillingClassification.IsDecision(request.ClientBillingClassification))
        {
            return TaskBillingDecision.Legacy();
        }

        var classification = TaskClientBillingClassification.NormalizeDecision(request.ClientBillingClassification);
        if (classification == TaskClientBillingClassification.Internal || request.IsInternal)
        {
            return TaskBillingDecision.Valid(TaskClientBillingClassification.Internal, null, null);
        }

        if (!binding.ClientCaseId.HasValue)
        {
            return TaskBillingDecision.Invalid("Для клиентской платной задачи обязательно выберите дело.");
        }

        if (!request.BillingContractId.HasValue)
        {
            return TaskBillingDecision.Valid(TaskClientBillingClassification.Billable, null, null);
        }

        var contract = await _db.Contracts
            .AsNoTracking()
            .Where(item => item.Id == request.BillingContractId.Value)
            .Select(item => new
            {
                item.Id,
                item.BillingMode,
                item.Status,
                item.Date,
                item.ValidUntil,
                HasClient = binding.ClientId.HasValue && item.ClientContracts.Any(link => link.ClientId == binding.ClientId.Value),
                HasLegalEntity = binding.LegalEntityId.HasValue && item.LegalEntityContracts.Any(link => link.LegalEntityId == binding.LegalEntityId.Value),
            })
            .FirstOrDefaultAsync(ct);
        if (contract is null || (!contract.HasClient && !contract.HasLegalEntity))
        {
            return TaskBillingDecision.Invalid("Выбранный договор не относится к клиенту задачи.");
        }

        if (contract.Status is ContractStatus.Cancelled or ContractStatus.Terminated)
        {
            return TaskBillingDecision.Invalid("Нельзя использовать расторгнутый или отменённый договор.");
        }

        var today = DateTime.UtcNow.Date;
        if (contract.Date.Date > today || (contract.ValidUntil.HasValue && contract.ValidUntil.Value.Date < today))
        {
            return TaskBillingDecision.Invalid("Нельзя использовать договор, который ещё не начал действовать или уже истёк.");
        }

        return TaskBillingDecision.Valid(
            TaskClientBillingClassification.Billable,
            contract.Id,
            ContractBillingMode.Normalize(contract.BillingMode));
    }

    private static string ResolveTaskBillingStatus(TaskJournalItem entity)
    {
        if (entity.ClientBillingClassification == TaskClientBillingClassification.Legacy)
        {
            return "legacy";
        }

        if (entity.ClientBillingClassification == TaskClientBillingClassification.Internal)
        {
            return "internal";
        }

        if (entity.BillingInvoiceId.HasValue)
        {
            return "invoiced";
        }

        return entity.BillingModeSnapshot == ContractBillingMode.Fixed ? "fixed" : "unbilled";
    }

    private static string DescribeTaskBillingStatus(string status, bool hasContract = false)
        => status switch
        {
            "internal" when hasContract => "неоплачиваемая по договору",
            "internal" => "неоплачиваемая",
            "invoiced" => "включена в счёт",
            "fixed" => "по фиксированному договору",
            "unbilled" => "платная без счёта",
            _ => "без выбранного учёта",
        };

    private static DateTime ResolveLastCaseActivity(
        ClientCase clientCase,
        DateTime? lastTaskAt,
        DateTime? lastTaskCommentAt,
        DateTime? lastDocumentAt,
        DateTime? lastCourtEventAt)
        => ResolveLastCaseActivity(
            clientCase.CreatedAt,
            clientCase.LastViewedAt,
            clientCase.ActivityConfirmedAt,
            lastTaskAt,
            lastTaskCommentAt,
            lastDocumentAt,
            lastCourtEventAt);

    private static DateTime ResolveLastCaseActivity(
        DateTime createdAt,
        DateTime? lastViewedAt,
        DateTime? activityConfirmedAt,
        DateTime? lastTaskAt,
        DateTime? lastTaskCommentAt,
        DateTime? lastDocumentAt,
        DateTime? lastCourtEventAt)
        => CaseMeaningfulActivityResolver.Resolve(
            new CaseMeaningfulActivitySignals(
                createdAt,
                LastTaskAt: lastTaskAt,
                LastTaskCommentAt: lastTaskCommentAt,
                LastDocumentAt: lastDocumentAt,
                LastCourtEventAt: lastCourtEventAt,
                LastResponsibleViewAt: lastViewedAt,
                LastActivityConfirmationAt: activityConfirmedAt))
            .At;

    private async Task<bool> HasAvailableAutomationUserAsync(
        int userId,
        HashSet<int> vacationUserIds,
        CancellationToken ct)
    {
        if (userId <= 0 || vacationUserIds.Contains(userId))
        {
            return false;
        }

        return await _db.Users
            .AsNoTracking()
            .AnyAsync(user => user.Id == userId && user.IsActive && user.IsApproved, ct);
    }

    private static TaskClientBinding BuildCaseBinding(ClientCase clientCase)
    {
        if (clientCase.ClientId.HasValue && clientCase.Client is not null)
        {
            return TaskClientBinding.Valid(
                clientCase.ClientId.Value,
                clientCase.Client.Name,
                null,
                string.Empty,
                clientCase.Id,
                clientCase.Title);
        }

        if (clientCase.LegalEntityId.HasValue && clientCase.LegalEntity is not null)
        {
            return TaskClientBinding.Valid(
                null,
                string.Empty,
                clientCase.LegalEntityId.Value,
                GetLegalEntityName(clientCase.LegalEntity),
                clientCase.Id,
                clientCase.Title);
        }

        return TaskClientBinding.Invalid("У дела нет владельца.");
    }

    private static TaskClientBinding BuildCaseBinding(CaseInactivityAutomationCaseRow clientCase)
    {
        if (clientCase.ClientId.HasValue)
        {
            return TaskClientBinding.Valid(
                clientCase.ClientId.Value,
                clientCase.ClientName,
                null,
                string.Empty,
                clientCase.Id,
                clientCase.Title);
        }

        if (clientCase.LegalEntityId.HasValue)
        {
            return TaskClientBinding.Valid(
                null,
                string.Empty,
                clientCase.LegalEntityId.Value,
                clientCase.LegalEntityName,
                clientCase.Id,
                clientCase.Title);
        }

        return TaskClientBinding.Invalid("У дела нет владельца.");
    }

    private static string GetLegalEntityName(LegalEntity? entity)
        => entity is null
            ? string.Empty
            : GetLegalEntityName(entity.Id, entity.ShortName, entity.FullName);

    private static string GetLegalEntityName(int id, string? shortName, string? fullName)
        => !string.IsNullOrWhiteSpace(shortName)
            ? shortName.Trim()
            : !string.IsNullOrWhiteSpace(fullName)
                ? fullName.Trim()
                : $"Юрлицо #{id}";

    private static string? ValidateRequest(UpsertTaskJournalItemRequest request)
    {
        var hasClient = request.ClientId is > 0;
        var hasLegalEntity = request.LegalEntityId is > 0;
        if (request.IsInternal)
        {
            if (hasClient || hasLegalEntity || request.ClientCaseId is > 0)
            {
                return "Для внутренней задачи не выбирайте контрагента или дело.";
            }
        }
        else if (hasClient == hasLegalEntity)
        {
            return "Укажите одного контрагента задачи: клиента или юрлицо.";
        }

        if (string.IsNullOrWhiteSpace(request.Title))
        {
            return "Укажите наименование задачи.";
        }

        if (request.DueAt == default)
        {
            return "Укажите дату и время исполнения.";
        }

        if (request.ApprovalDueAt.HasValue && request.ApprovalDueAt.Value == default)
        {
            return "Укажите корректный срок согласования.";
        }

        if (request.ContractorPaymentEnabled)
        {
            if (NormalizeMoneyAmount(request.ContractorPaymentAmount) is null)
            {
                return "Укажите сумму оплаты исполнителю.";
            }

            var hasPaymentDate = NormalizeDateOnly(request.ContractorPaymentDueDate) is not null;
            if (request.ContractorPaymentOnResult && hasPaymentDate)
            {
                return "Укажите либо точную дату оплаты, либо оплату по результату. Одновременно эти поля заполнять нельзя.";
            }

            if (request.ContractorPaymentOnResult)
            {
                if (NormalizeContractorPaymentResultDelayDays(request.ContractorPaymentResultDelayDays) is null)
                {
                    return "Укажите количество дней для оплаты по результату.";
                }
            }
            else if (!hasPaymentDate)
            {
                return "Укажите дату оплаты исполнителю.";
            }
        }

        var changeComment = NormalizeOptional(request.ChangeComment);
        if (changeComment is { Length: > 4000 })
        {
            return "Комментарий к изменению не должен превышать 4000 символов.";
        }

        if (request.RecurrenceEnabled)
        {
            var recurrenceValidation = TaskRecurrencePolicy.Validate(BuildRecurrenceRule(request));
            if (recurrenceValidation is not null)
            {
                return recurrenceValidation;
            }
        }

        return null;
    }

    private static TaskRecurrenceRule? BuildRecurrenceRule(UpsertTaskJournalItemRequest request)
    {
        if (!request.RecurrenceEnabled)
        {
            return null;
        }

        return new TaskRecurrenceRule(
            request.RecurrenceFrequency?.Trim().ToLowerInvariant() ?? string.Empty,
            request.RecurrenceInterval ?? 1,
            request.RecurrenceDayOfWeek,
            request.RecurrenceDayOfMonth,
            request.RecurrenceMonth,
            request.RecurrenceTimeMinutes ?? 9 * 60,
            request.RecurrenceSkipWeekends,
            string.IsNullOrWhiteSpace(request.RecurrenceTimeZoneId)
                ? CalendarTimeZoneHelper.DefaultTimeZoneId
                : request.RecurrenceTimeZoneId.Trim());
    }

    private static TaskRecurrenceRule? BuildRecurrenceRule(TaskJournalItem entity)
    {
        if (!entity.RecurrenceEnabled)
        {
            return null;
        }

        return new TaskRecurrenceRule(
            entity.RecurrenceFrequency ?? string.Empty,
            entity.RecurrenceInterval,
            entity.RecurrenceDayOfWeek,
            entity.RecurrenceDayOfMonth,
            entity.RecurrenceMonth,
            entity.RecurrenceTimeMinutes ?? 9 * 60,
            entity.RecurrenceSkipWeekends,
            string.IsNullOrWhiteSpace(entity.RecurrenceTimeZoneId)
                ? CalendarTimeZoneHelper.DefaultTimeZoneId
                : entity.RecurrenceTimeZoneId.Trim());
    }

    private static void ApplyRecurrenceConfiguration(
        TaskJournalItem entity,
        UpsertTaskJournalItemRequest request,
        DateTime afterUtc)
    {
        var rule = BuildRecurrenceRule(request);
        entity.RecurrenceEnabled = rule is not null;
        entity.RecurrenceFrequency = rule?.Frequency;
        entity.RecurrenceInterval = rule?.Interval ?? 1;
        entity.RecurrenceDayOfWeek = rule?.DayOfWeek;
        entity.RecurrenceDayOfMonth = rule?.DayOfMonth;
        entity.RecurrenceMonth = rule?.Month;
        entity.RecurrenceTimeMinutes = rule?.TimeMinutes;
        entity.RecurrenceSkipWeekends = rule?.SkipWeekends ?? false;
        entity.RecurrenceTimeZoneId = rule?.TimeZoneId;
        entity.RecurrenceNextAt = rule is null ? null : TaskRecurrencePolicy.CalculateNextUtc(rule, afterUtc);
    }

    private async Task<TaskJournalItem?> CreateNextRecurringTaskIfNeededAsync(
        TaskJournalItem source,
        TaskAccess access,
        CancellationToken ct)
    {
        var rule = BuildRecurrenceRule(source);
        if (rule is null || TaskRecurrencePolicy.Validate(rule) is not null)
        {
            return null;
        }

        var alreadyCreated = await _db.TaskJournalItems
            .IgnoreQueryFilters()
            .AsNoTracking()
            .AnyAsync(item => item.RecurrencePreviousTaskId == source.Id, ct);
        if (alreadyCreated)
        {
            return null;
        }

        var now = DateTime.UtcNow;
        var scheduledAt = source.RecurrenceNextAt.HasValue && source.RecurrenceNextAt.Value > now
            ? CalendarTimeZoneHelper.NormalizeUtcInstant(source.RecurrenceNextAt.Value)
            : TaskRecurrencePolicy.CalculateNextUtc(rule, now);
        var nextTask = new TaskJournalItem
        {
            ClientId = source.ClientId,
            LegalEntityId = source.LegalEntityId,
            ClientCaseId = source.ClientCaseId,
            ClientBillingClassification = source.ClientBillingClassification,
            BillingContractId = source.BillingContractId,
            BillingModeSnapshot = source.BillingModeSnapshot,
            BillingDecisionAt = now,
            ObjectName = source.ObjectName,
            Title = source.Title,
            Description = source.Description,
            AssigneeUserId = source.AssigneeUserId,
            AssigneeName = source.AssigneeName,
            AuthorUserId = source.AuthorUserId,
            AuthorName = source.AuthorName,
            DueAt = scheduledAt,
            ApprovalDueAt = null,
            PlannedDurationMinutes = source.PlannedDurationMinutes,
            // Повторение создает рабочую задачу, но не должно автоматически создавать
            // новое финансовое обязательство перед исполнителем.
            ContractorPaymentEnabled = false,
            ContractorPaymentAmount = null,
            ContractorPaymentDueDate = null,
            ContractorPaymentOnResult = false,
            ContractorPaymentResultDelayDays = null,
            Type = source.Type,
            Priority = source.Priority,
            Status = "new",
            IsUnderControl = source.IsUnderControl,
            ControlMarkedAt = source.IsUnderControl ? now : null,
            ControlMarkedByUserId = source.IsUnderControl ? access.UserId : null,
            ControlMarkedByUserName = source.IsUnderControl ? access.DisplayName : string.Empty,
            Result = null,
            RemindersJson = source.RemindersJson,
            ChannelsJson = source.ChannelsJson,
            TagsJson = SerializeTaskTags(DeserializeList(source.TagsJson)),
            RecurrenceEnabled = true,
            RecurrenceFrequency = rule.Frequency,
            RecurrenceInterval = rule.Interval,
            RecurrenceDayOfWeek = rule.DayOfWeek,
            RecurrenceDayOfMonth = rule.DayOfMonth,
            RecurrenceMonth = rule.Month,
            RecurrenceTimeMinutes = rule.TimeMinutes,
            RecurrenceSkipWeekends = rule.SkipWeekends,
            RecurrenceTimeZoneId = rule.TimeZoneId,
            RecurrenceNextAt = TaskRecurrencePolicy.CalculateNextUtc(rule, scheduledAt),
            RecurrencePreviousTaskId = source.Id,
            RecurrenceSequence = source.RecurrenceSequence + 1,
            CreatedAt = now,
            UpdatedAt = now,
            Participants = source.Participants.Select(participant => new TaskJournalParticipant
            {
                IsObserverSubscription = participant.IsObserverSubscription,
                UserId = participant.UserId,
                Role = participant.Role,
                DisplayName = participant.DisplayName,
                Email = participant.Email,
                SortOrder = participant.SortOrder,
                ApprovalStatus = "pending",
                Resolution = null,
                RespondedAt = null,
                CreatedAt = now,
                UpdatedAt = now,
            }).ToList(),
        };

        AddTaskHistory(nextTask, access, $"Задача создана автоматически как повторение задачи #{source.Id}.");
        AddTaskHistory(source, access, $"После завершения создано следующее повторение со сроком {FormatHistoryDateTime(scheduledAt)}.");
        _db.TaskJournalItems.Add(nextTask);
        return nextTask;
    }

    private async Task NotifyRecurringTaskCreatedAsync(
        TaskJournalItem? task,
        TaskAccess access,
        CancellationToken ct)
    {
        if (task is null)
        {
            return;
        }

        await _notificationService.NotifyTaskAssignedAsync(task, access.DisplayName, access.UserId, ct);
        await NotifyTaskScheduleConflictIfNeededAsync(task, access, ct);
        await SafeSyncExternalCalendarTaskAsync(task.Id, ct);
    }

    private static string? ValidateTemplateRequest(UpsertTaskJournalTemplateRequest request)
    {
        if (string.IsNullOrWhiteSpace(request.Name))
        {
            return "Укажите название шаблона задачи.";
        }

        if (request.Name.Trim().Length > 200)
        {
            return "Название шаблона не должно превышать 200 символов.";
        }

        if (string.IsNullOrWhiteSpace(request.Title))
        {
            return "Укажите наименование задачи в шаблоне.";
        }

        if (request.Title.Trim().Length > 500)
        {
            return "Наименование задачи в шаблоне не должно превышать 500 символов.";
        }

        if (NormalizeEnumValue(request.Type, AllowedTypes, string.Empty) == string.Empty)
        {
            return "Некорректный тип задачи в шаблоне.";
        }

        if (NormalizeEnumValue(request.Priority, AllowedPriorities, string.Empty) == string.Empty)
        {
            return "Некорректный приоритет задачи в шаблоне.";
        }

        if (NormalizeEnumValue(request.BindingType, AllowedTemplateBindingTypes, string.Empty) == string.Empty)
        {
            return "Некорректная привязка шаблона задачи.";
        }

        var bindingType = NormalizeEnumValue(request.BindingType, AllowedTemplateBindingTypes, "none");
        if (!string.Equals(bindingType, "none", StringComparison.OrdinalIgnoreCase)
            && string.IsNullOrWhiteSpace(request.BindingKey))
        {
            return "Укажите этап или тип дела для привязанного шаблона.";
        }

        return null;
    }

    private async Task<IReadOnlyDictionary<int, IReadOnlyList<TaskJournalDeadlineChangeRequest>>> LoadActiveDeadlineChangeRequestsAsync(
        IReadOnlyCollection<int> taskIds,
        CancellationToken ct)
    {
        if (taskIds.Count == 0)
        {
            return new Dictionary<int, IReadOnlyList<TaskJournalDeadlineChangeRequest>>();
        }

        var requests = await _db.TaskJournalDeadlineChangeRequests
            .AsNoTracking().Include(item => item.CreatedComment)
            .Where(item => taskIds.Contains(item.TaskJournalItemId) && item.Status == "pending")
            .OrderByDescending(item => item.CreatedAt)
            .ThenByDescending(item => item.Id)
            .ToListAsync(ct);

        return requests
            .GroupBy(item => item.TaskJournalItemId)
            .ToDictionary(
                group => group.Key,
                group => (IReadOnlyList<TaskJournalDeadlineChangeRequest>)group.ToList());
    }

    // PostgreSQL stores whole microseconds. Return the same tokens that the next write will compare.
    private string TaskTimestamp(DateTime value)
    {
        if (_db.Database.IsNpgsql() && value != DateTime.MinValue && value != DateTime.MaxValue)
        {
            var sinceEpoch = value.Ticks - new DateTime(2000, 1, 1, 0, 0, 0, DateTimeKind.Utc).Ticks;
            value = value.AddTicks(-(sinceEpoch % TimeSpan.TicksPerMicrosecond));
        }
        return ToIso(value);
    }

    private TaskJournalItemDto Map(
        TaskJournalItem entity,
        TaskClientBinding? binding = null,
        IReadOnlyList<TaskJournalDeadlineChangeRequest>? activeDeadlineChangeRequests = null,
        bool? completionApprovalRequired = null,
        TaskDeadlinePolicy? deadlinePolicy = null,
        int? reviewingAdminId = null)
        => new()
        {
            Id = entity.Id,
            ClientId = entity.ClientId,
            ClientName = binding?.ClientName ?? entity.Client?.Name ?? string.Empty,
            LegalEntityId = entity.LegalEntityId,
            LegalEntityName = binding?.LegalEntityName ?? GetLegalEntityName(entity.LegalEntity),
            IsInternal = !entity.ClientId.HasValue && !entity.LegalEntityId.HasValue,
            SalesRequestId = entity.SalesRequestId,
            ClientCaseId = entity.ClientCaseId,
            ClientCaseTitle = binding?.ClientCaseTitle ?? entity.ClientCase?.Title ?? string.Empty,
            ClientBillingClassification = entity.ClientBillingClassification,
            BillingContractId = entity.BillingContractId,
            BillingContractNumber = entity.BillingContract?.Number ?? string.Empty,
            BillingMode = entity.BillingModeSnapshot ?? string.Empty,
            BillingInvoiceId = entity.BillingInvoiceId,
            BillingInvoiceNumber = entity.BillingInvoice?.Account ?? string.Empty,
            BillingStatus = ResolveTaskBillingStatus(entity),
            ObjectName = entity.ObjectName,
            Title = entity.Title,
            Description = entity.Description ?? string.Empty,
            AssigneeUserId = entity.AssigneeUserId,
            AssigneeName = entity.AssigneeName,
            AuthorUserId = entity.AuthorUserId,
            AuthorName = entity.AuthorName,
            DueAt = TaskTimestamp(entity.DueAt),
            ApprovalDueAt = entity.ApprovalDueAt.HasValue ? ToIso(entity.ApprovalDueAt.Value) : null,
            CompletionApprovalRequired = completionApprovalRequired,
            PlannedDurationMinutes = entity.PlannedDurationMinutes,
            ContractorPaymentEnabled = entity.ContractorPaymentEnabled,
            ContractorPaymentAmount = entity.ContractorPaymentAmount,
            ContractorPaymentDueDate = entity.ContractorPaymentDueDate.HasValue ? ToIso(entity.ContractorPaymentDueDate.Value) : null,
            ContractorPaymentOnResult = entity.ContractorPaymentOnResult,
            ContractorPaymentResultDelayDays = entity.ContractorPaymentResultDelayDays,
            ContractorPaymentId = entity.ContractorPaymentId,
            ContractorPaymentStatus = entity.ContractorPayment?.Status.ToString() ?? string.Empty,
            Type = entity.Type,
            Priority = entity.Priority,
            Status = ResolveTaskStatus(entity),
            IsUnderControl = entity.IsUnderControl,
            ControlMarkedAt = entity.ControlMarkedAt.HasValue ? ToIso(entity.ControlMarkedAt.Value) : null,
            ControlMarkedByUserId = entity.ControlMarkedByUserId,
            ControlMarkedByUserName = entity.ControlMarkedByUserName,
            Result = entity.Result ?? string.Empty,
            Reminders = DeserializeList(entity.RemindersJson),
            Channels = DeserializeList(entity.ChannelsJson),
            Tags = DeserializeList(entity.TagsJson),
            RecurrenceEnabled = entity.RecurrenceEnabled,
            RecurrenceFrequency = entity.RecurrenceFrequency,
            RecurrenceInterval = entity.RecurrenceInterval,
            RecurrenceDayOfWeek = entity.RecurrenceDayOfWeek,
            RecurrenceDayOfMonth = entity.RecurrenceDayOfMonth,
            RecurrenceMonth = entity.RecurrenceMonth,
            RecurrenceTimeMinutes = entity.RecurrenceTimeMinutes,
            RecurrenceSkipWeekends = entity.RecurrenceSkipWeekends,
            RecurrenceTimeZoneId = entity.RecurrenceTimeZoneId,
            RecurrenceNextAt = entity.RecurrenceNextAt.HasValue ? ToIso(entity.RecurrenceNextAt.Value) : null,
            RecurrencePreviousTaskId = entity.RecurrencePreviousTaskId,
            RecurrenceSequence = entity.RecurrenceSequence,
            Participants = entity.Participants
                .OrderBy(ParticipantRoleOrder)
                .ThenBy(participant => participant.SortOrder)
                .ThenBy(participant => participant.Id)
                .Select(participant => new TaskJournalParticipantDto
                {
                    Id = participant.Id,
                    UserId = participant.UserId,
                    Role = participant.Role,
                    DisplayName = participant.DisplayName,
                    Email = participant.Email,
                    SortOrder = participant.SortOrder,
                    ApprovalStatus = participant.ApprovalStatus,
                    Resolution = participant.Resolution ?? string.Empty,
                    RespondedAt = participant.RespondedAt.HasValue ? ToIso(participant.RespondedAt.Value) : null,
                })
                .ToList(),
            ActiveDeadlineChangeRequests = (activeDeadlineChangeRequests ?? entity.DeadlineChangeRequests
                    .Where(request => string.Equals(request.Status, "pending", StringComparison.OrdinalIgnoreCase))
                    .OrderByDescending(request => request.CreatedAt)
                    .ThenByDescending(request => request.Id)
                    .ToList())
                .Select(request => MapDeadlineChangeRequest(request, entity, deadlinePolicy, reviewingAdminId))
                .ToList(),
            CreatedAt = ToIso(entity.CreatedAt),
            UpdatedAt = entity.UpdatedAt.HasValue ? TaskTimestamp(entity.UpdatedAt.Value) : null,
        };

    private static TaskJournalTemplateDto MapTemplate(TaskJournalTemplate entity)
        => new()
        {
            Id = entity.Id,
            Name = entity.Name,
            Description = entity.Description ?? string.Empty,
            Title = entity.Title,
            TaskDescription = entity.TaskDescription ?? string.Empty,
            Type = entity.Type,
            Priority = entity.Priority,
            PlannedDurationMinutes = entity.PlannedDurationMinutes,
            DueOffsetMinutes = entity.DueOffsetMinutes,
            AssigneeUserId = entity.AssigneeUserId,
            AssigneeName = entity.AssigneeName,
            BindingType = entity.BindingType,
            BindingKey = entity.BindingKey,
            IsActive = entity.IsActive,
            Reminders = DeserializeList(entity.RemindersJson),
            Channels = DeserializeList(entity.ChannelsJson),
            Tags = DeserializeList(entity.TagsJson),
            Participants = entity.Participants
                .OrderBy(participant => ParticipantRoleOrder(participant.Role))
                .ThenBy(participant => participant.SortOrder)
                .ThenBy(participant => participant.Id)
                .Select(participant => new TaskJournalTemplateParticipantDto
                {
                    Id = participant.Id,
                    UserId = participant.UserId,
                    Role = participant.Role,
                    DisplayName = participant.DisplayName,
                    Email = participant.Email,
                    SortOrder = participant.SortOrder,
                })
                .ToList(),
            CreatedByUserId = entity.CreatedByUserId,
            CreatedByName = entity.CreatedByName,
            CreatedAt = ToIso(entity.CreatedAt),
            UpdatedAt = entity.UpdatedAt.HasValue ? ToIso(entity.UpdatedAt.Value) : null,
        };

    private static string ResolveTaskStatus(TaskJournalItem entity)
    {
        if (string.Equals(entity.Status, "done", StringComparison.OrdinalIgnoreCase)
            || string.Equals(entity.Status, "cancelled", StringComparison.OrdinalIgnoreCase))
        {
            return entity.Status;
        }

        var approvers = entity.Participants
            .Where(participant => string.Equals(participant.Role, "approver", StringComparison.OrdinalIgnoreCase))
            .ToList();
        var allApproved = approvers.Count > 0
            && approvers.All(participant => string.Equals(participant.ApprovalStatus, "approved", StringComparison.OrdinalIgnoreCase));

        if (allApproved)
        {
            return "approved";
        }

        if ((string.Equals(entity.Status, "onApproval", StringComparison.OrdinalIgnoreCase)
                || string.Equals(entity.Status, "overdueApproval", StringComparison.OrdinalIgnoreCase))
            && GetApprovalDueAt(entity) < DateTime.UtcNow)
        {
            return "overdueApproval";
        }

        return entity.Status;
    }

    private static bool IsTaskDueOverdue(TaskJournalItem entity, DateTime asOfUtc)
    {
        var status = ResolveTaskStatus(entity);
        return ActiveTaskStatuses.Contains(status)
            && entity.DueAt < asOfUtc;
    }

    private static DateTime GetApprovalDueAt(TaskJournalItem entity)
        => entity.ApprovalDueAt ?? entity.DueAt;

    private static string ToIso(DateTime value)
        => DateTime.SpecifyKind(value, DateTimeKind.Utc).ToString("O");

    private static string? NormalizeOptional(string? value)
        => string.IsNullOrWhiteSpace(value) ? null : value.Trim();

    private static string? NormalizeCompletionResult(string status, string? result)
        => NormalizeOptional(result);

    private static DateTime NormalizeUtcInstant(DateTime value)
        => CalendarTimeZoneHelper.NormalizeUtcInstant(value);

    private DateTime ScheduleInstant(DateTime value)
    {
        var utc = NormalizeUtcInstant(value);
        if (!_db.Database.IsNpgsql()) return utc;
        // Npgsql stores whole microseconds relative to its epoch. A just-saved DTO may still have the last tick.
        var epoch = new DateTime(2000, 1, 1, 0, 0, 0, DateTimeKind.Utc);
        return utc.AddTicks(-((utc.Ticks - epoch.Ticks) % TimeSpan.TicksPerMicrosecond));
    }

    private static DateTime? NormalizeApprovalDueAt(DateTime? value)
        => value.HasValue && value.Value != default ? NormalizeUtcInstant(value.Value) : null;

    private static DateTime? ResolveApprovalDueAt(
        string status,
        DateTime? requestedApprovalDueAt,
        int approvalDueDays,
        DateTime baseUtc)
    {
        var normalized = NormalizeApprovalDueAt(requestedApprovalDueAt);
        if (normalized.HasValue || !IsApprovalActiveStatus(status))
        {
            return normalized;
        }

        return baseUtc.AddDays(Math.Clamp(approvalDueDays, 1, 365));
    }

    private static string? ValidateRevisionDueAt(string? status, DateTime dueAt, DateTime nowUtc)
        => string.Equals(status, "revision", StringComparison.OrdinalIgnoreCase) && dueAt <= nowUtc
            ? "Укажите новый срок доработки позже текущего времени."
            : null;

    private static decimal? NormalizeMoneyAmount(decimal? value)
    {
        if (!value.HasValue)
        {
            return null;
        }

        var normalized = Math.Round(value.Value, 2, MidpointRounding.AwayFromZero);
        return normalized > 0m ? normalized : null;
    }

    private static DateTime? NormalizeDateOnly(DateTime? value)
        => value.HasValue && value.Value != default ? value.Value.Date : null;

    private static int? NormalizeContractorPaymentResultDelayDays(int? value)
    {
        if (!value.HasValue)
        {
            return null;
        }

        return value.Value is >= 0 and <= 365 ? value.Value : null;
    }

    private async Task<string?> ValidateContractorPaymentRequestAsync(
        UpsertTaskJournalItemRequest request,
        int? assigneeUserId,
        CancellationToken ct)
    {
        if (!request.ContractorPaymentEnabled)
        {
            return null;
        }

        if (!assigneeUserId.HasValue)
        {
            return "Для оплаты исполнителю выберите исполнителя из списка пользователей.";
        }

        var isExternalContractor = await _db.Users
            .AsNoTracking()
            .Where(user => user.Id == assigneeUserId.Value)
            .Select(user => user.IsExternalContractor)
            .FirstOrDefaultAsync(ct);

        return isExternalContractor
            ? null
            : "В профиле выбранного исполнителя не включен признак привлеченного исполнителя.";
    }

    private static string NormalizeEnumValue(string? value, HashSet<string> allowedValues, string fallback)
    {
        var normalized = NormalizeOptional(value);
        if (normalized is null)
        {
            return fallback;
        }

        return allowedValues.FirstOrDefault(allowed => string.Equals(allowed, normalized, StringComparison.OrdinalIgnoreCase))
            ?? fallback;
    }

    private static int NormalizeTaskDuration(int? value) => TaskCalendarAvailability.NormalizeDuration(value);

    private static int NormalizeTemplateDueOffsetMinutes(int? value)
    {
        var minutes = value.GetValueOrDefault(1440);
        minutes = Math.Clamp(minutes, 0, 365 * 24 * 60);
        return (int)Math.Round(minutes / 15m, MidpointRounding.AwayFromZero) * 15;
    }

    private static string NormalizeTemplateBindingKey(string? bindingType, string? bindingKey)
    {
        var normalizedBindingType = NormalizeEnumValue(bindingType, AllowedTemplateBindingTypes, "none");
        if (string.Equals(normalizedBindingType, "none", StringComparison.OrdinalIgnoreCase))
        {
            return string.Empty;
        }

        return (NormalizeOptional(bindingKey) ?? string.Empty).Length > 120
            ? (NormalizeOptional(bindingKey) ?? string.Empty)[..120]
            : NormalizeOptional(bindingKey) ?? string.Empty;
    }

    private static (int? ClientId, int? LegalEntityId, int? CaseId, string Title, int? AssigneeId,
        string? AssigneeName, bool Enabled, decimal? Amount, DateTime? DueDate, bool OnResult, int? DelayDays)
        GetContractorPaymentInputs(TaskJournalItem task)
        => (task.ClientId, task.LegalEntityId, task.ClientCaseId, task.Title, task.AssigneeUserId,
            task.AssigneeName, task.ContractorPaymentEnabled, task.ContractorPaymentAmount,
            task.ContractorPaymentDueDate, task.ContractorPaymentOnResult, task.ContractorPaymentResultDelayDays);

    private async Task SyncContractorPaymentAsync(TaskJournalItem entity, DateTime? resultBaseDate, CancellationToken ct)
    {
        var links = await TaskContractorPaymentLinks.ResolveAsync(_db, [entity], ct);
        if (!links.TryGetValue(entity.Id, out var link)) return;
        var payment = link.Payment;
        if (payment is not null)
        {
            if (payment.Type != PaymentType.Expense) return;
            entity.ContractorPayment = payment;
            entity.ContractorPaymentId = payment.Id;
            if (!link.Editable) return;
        }
        var shouldHavePayment = await ShouldCreateOrKeepContractorPaymentAsync(entity, ct);

        if (!shouldHavePayment)
        {
            if (payment is not null && payment.Status != PaymentStatus.Cancelled
                && TaskContractorPaymentLinks.HasExactMarker(payment.SystemNotes, entity.Id))
            {
                payment.Status = PaymentStatus.Cancelled;
                payment.IsPaid = false;
                payment.PaidAmount = 0m;
                payment.PaidDate = null;
                payment.LastPaymentDate = null;
                payment.SystemNotes = AppendContractorPaymentNote(payment.SystemNotes, "Автоматический платеж отменен из карточки задачи.");
            }

            return;
        }

        var dueDate = ResolveContractorPaymentDueDate(entity, payment, resultBaseDate);
        if (dueDate is null)
        {
            return;
        }

        var amount = NormalizeMoneyAmount(entity.ContractorPaymentAmount)!.Value;
        var description = BuildContractorPaymentDescription(entity);
        var assigneeName = string.IsNullOrWhiteSpace(entity.AssigneeName) ? "Исполнитель" : entity.AssigneeName.Trim();

        if (payment is null)
        {
            payment = new Payment
            {
                Type = PaymentType.Expense,
                Status = PaymentStatus.Pending,
                Amount = amount,
                PaidAmount = 0m,
                Date = dueDate.Value,
                PlannedDate = dueDate.Value,
                Description = description,
                CounterpartyName = assigneeName,
                Notes = "Автоматически создано из задачи.",
                SystemNotes = BuildContractorPaymentSystemNotes(entity),
                ClientId = null,
                LegalEntityId = null,
                ExpenseClientId = entity.ClientId,
                ExpenseLegalEntityId = entity.LegalEntityId,
                ClientCaseId = entity.ClientCaseId,
                DocumentKind = DocumentKind.Payment,
                InvoiceWorkflowStatus = InvoiceWorkflowStatus.Draft,
                CreatedAt = DateTime.UtcNow,
                IsPaid = false,
            };

            if (entity.AssigneeUserId.HasValue)
            {
                payment.Responsibles.Add(new PaymentResponsible
                {
                    UserId = entity.AssigneeUserId.Value,
                });
            }

            _db.Payments.Add(payment);
            entity.ContractorPayment = payment;
            return;
        }

        if (!TaskContractorPaymentLinks.HasExactMarker(payment.SystemNotes, entity.Id))
        {
            // Old accepted-result tasks can have a cancelled payout linked only by FK.
            // Preserve its original details and never turn a manual link into an auto-payment.
            if (entity.ContractorPaymentOnResult && resultBaseDate.HasValue
                && payment.Status == PaymentStatus.Cancelled && payment.Amount == amount
                && payment.Responsibles.Count == 1 && payment.Responsibles.Single().UserId == entity.AssigneeUserId)
            {
                payment.Status = PaymentStatus.Pending;
                payment.Date = dueDate.Value;
                payment.PlannedDate = dueDate.Value;
            }
            return;
        }

        payment.Type = PaymentType.Expense;
        payment.Status = PaymentStatus.Pending;
        payment.Amount = amount;
        payment.Date = dueDate.Value;
        payment.PlannedDate = dueDate.Value;
        payment.Description = description;
        payment.CounterpartyName = assigneeName;
        payment.ExpenseClientId = entity.ClientId;
        payment.ExpenseLegalEntityId = entity.LegalEntityId;
        payment.ClientId = null;
        payment.LegalEntityId = null;
        payment.ClientCaseId = entity.ClientCaseId;
        payment.IsPaid = false;
        payment.PaidAmount = 0m;
        payment.PaidDate = null;
        payment.LastPaymentDate = null;

        if (entity.AssigneeUserId.HasValue && !payment.Responsibles.Any(item => item.UserId == entity.AssigneeUserId.Value))
        {
            payment.Responsibles.Add(new PaymentResponsible
            {
                PaymentId = payment.Id,
                UserId = entity.AssigneeUserId.Value,
            });
        }
    }

    private async Task<bool> ShouldCreateOrKeepContractorPaymentAsync(TaskJournalItem entity, CancellationToken ct)
    {
        if (!entity.ContractorPaymentEnabled
            || !entity.AssigneeUserId.HasValue
            || NormalizeMoneyAmount(entity.ContractorPaymentAmount) is null)
        {
            return false;
        }

        if (entity.ContractorPaymentOnResult)
        {
            if (NormalizeContractorPaymentResultDelayDays(entity.ContractorPaymentResultDelayDays) is null)
            {
                return false;
            }

            if (!IsContractorPaymentResultTriggerStatus(entity.Status))
            {
                return false;
            }
        }
        else if (NormalizeDateOnly(entity.ContractorPaymentDueDate) is null)
        {
            return false;
        }

        return await _db.Users
            .AsNoTracking()
            .AnyAsync(user => user.Id == entity.AssigneeUserId.Value && user.IsExternalContractor, ct);
    }

    private static bool IsContractorPaymentResultTriggerStatus(string? status)
        => string.Equals(status, "done", StringComparison.OrdinalIgnoreCase);

    private async Task<DateTime?> ResolveContractorPaymentResultBaseDateAsync(
        string? oldStatus,
        string? nextStatus,
        DateTime? changedAt,
        CancellationToken ct)
    {
        if (!IsContractorPaymentResultTriggerStatus(nextStatus)
            || string.Equals(oldStatus, nextStatus, StringComparison.OrdinalIgnoreCase))
        {
            return null;
        }

        var timeZone = await CalendarTimeZoneHelper.ResolveUserTimeZoneAsync(_db, User.GetUserId(), ct);
        return CalendarTimeZoneHelper.ToUserLocal(changedAt ?? DateTime.UtcNow, timeZone).Date;
    }

    private static DateTime? ResolveContractorPaymentDueDate(TaskJournalItem entity, Payment? payment, DateTime? resultBaseDate)
    {
        if (!entity.ContractorPaymentOnResult)
        {
            return NormalizeDateOnly(entity.ContractorPaymentDueDate);
        }

        var delayDays = NormalizeContractorPaymentResultDelayDays(entity.ContractorPaymentResultDelayDays);
        if (delayDays is null)
        {
            return null;
        }

        if (resultBaseDate is null && payment is not null && payment.Date != default)
        {
            return payment.Date.Date;
        }

        var baseDate = (resultBaseDate ?? entity.UpdatedAt ?? entity.CreatedAt).Date;
        return baseDate.AddDays(delayDays.Value);
    }

    private static string BuildContractorPaymentSystemNotes(TaskJournalItem entity)
        => string.Join('\n', new[]
        {
            TaskContractorPaymentLinks.Marker(entity.Id),
            "Автоматический платеж исполнителю из задачи.",
        });

    private static string BuildContractorPaymentDescription(TaskJournalItem entity)
    {
        var title = string.IsNullOrWhiteSpace(entity.Title) ? $"задаче #{entity.Id}" : $"задаче «{entity.Title.Trim()}»";
        return Truncate($"Оплата исполнителю по {title}", 500);
    }

    private static string AppendContractorPaymentNote(string? currentNotes, string note)
    {
        var normalized = NormalizeOptional(currentNotes);
        return string.IsNullOrWhiteSpace(normalized)
            ? note
            : $"{normalized}\n{note}";
    }

    private static string Truncate(string value, int maxLength)
        => value.Length <= maxLength ? value : value[..maxLength];

    private async Task<CalendarSyncSettingsDto> LoadCalendarSyncSettingsAsync(CancellationToken ct)
    {
        var setting = await _db.SystemSettings
            .AsNoTracking()
            .FirstOrDefaultAsync(item => item.Key == CalendarSyncSettingsKey, ct);
        if (setting is null || string.IsNullOrWhiteSpace(setting.Value))
        {
            return CalendarSyncProviderRegistry.BuildDefaultSettings();
        }

        try
        {
            var settings = JsonSerializer.Deserialize<CalendarSyncSettingsDto>(setting.Value, JsonOptions);
            return settings is null
                ? CalendarSyncProviderRegistry.BuildDefaultSettings()
                : CalendarSyncProviderRegistry.NormalizeSettings(settings);
        }
        catch (JsonException)
        {
            return CalendarSyncProviderRegistry.BuildDefaultSettings();
        }
    }

    private static string BuildIcsCalendar(IEnumerable<TaskJournalItem> tasks, IReadOnlyList<int>? reminderMinutes = null, TimeZoneInfo? timeZone = null)
    {
        var now = DateTime.UtcNow;
        var reminders = reminderMinutes is { Count: > 0 } ? reminderMinutes : IcsReminderOptions.DefaultReminderMinutes;
        var calendarTimeZone = timeZone ?? CalendarTimeZoneHelper.ResolveTimeZone(null);
        var builder = new StringBuilder();
        builder.AppendLine("BEGIN:VCALENDAR");
        builder.AppendLine("VERSION:2.0");
        builder.AppendLine("PRODID:-//PayPlanner//Task Journal//RU");
        builder.AppendLine("CALSCALE:GREGORIAN");
        builder.AppendLine("METHOD:PUBLISH");
        builder.AppendLine("X-WR-CALNAME:Журнал задач");

        foreach (var task in tasks)
        {
            var start = CalendarTimeZoneHelper.ToExternalUtc(task.DueAt, calendarTimeZone);
            var end = start.AddMinutes(NormalizeTaskDuration(task.PlannedDurationMinutes));
            var description = string.Join("\\n", new[]
            {
                task.Client?.Name,
                GetLegalEntityName(task.LegalEntity),
                task.ClientCase?.Title,
                TaskStatusLabel(task.Status),
                task.Description,
            }.Where(value => !string.IsNullOrWhiteSpace(value)));

            builder.AppendLine("BEGIN:VEVENT");
            builder.AppendLine($"UID:payplanner-task-{task.Id}@crm.elitpravo.com");
            builder.AppendLine($"DTSTAMP:{FormatIcsDate(now, calendarTimeZone)}");
            builder.AppendLine($"DTSTART:{FormatIcsDate(start, calendarTimeZone)}");
            builder.AppendLine($"DTEND:{FormatIcsDate(end, calendarTimeZone)}");
            var cancelled = string.Equals(task.Status?.Trim(), "cancelled", StringComparison.OrdinalIgnoreCase);
            var title = cancelled ? $"[Отменена] {task.Title}" : task.Title;
            builder.AppendLine($"SUMMARY:{EscapeIcsText(title)}");
            builder.AppendLine($"DESCRIPTION:{EscapeIcsText(description)}");
            builder.AppendLine($"STATUS:{(string.Equals(task.Status?.Trim(), "done", StringComparison.OrdinalIgnoreCase) ? "COMPLETED" : "CONFIRMED")}");
            foreach (var minutes in reminders)
            {
                AppendIcsAlarm(builder, task, IcsReminderOptions.ToTriggerDuration(minutes));
            }
            builder.AppendLine("END:VEVENT");
        }

        builder.AppendLine("END:VCALENDAR");
        return builder.ToString().ReplaceLineEndings("\r\n");
    }

    private static void AppendIcsAlarm(StringBuilder builder, TaskJournalItem task, string triggerBeforeStart)
    {
        builder.AppendLine("BEGIN:VALARM");
        builder.AppendLine("ACTION:DISPLAY");
        builder.AppendLine($"DESCRIPTION:{EscapeIcsText($"Напоминание: {task.Title}")}");
        builder.AppendLine($"TRIGGER:-{triggerBeforeStart}");
        builder.AppendLine("END:VALARM");
    }

    private static string FormatIcsDate(DateTime value, TimeZoneInfo timeZone)
        => CalendarTimeZoneHelper.FormatUtcIcsDateTime(value, timeZone);

    private static string EscapeIcsText(string? value)
        => (value ?? string.Empty)
            .Replace("\\", "\\\\", StringComparison.Ordinal)
            .Replace(";", "\\;", StringComparison.Ordinal)
            .Replace(",", "\\,", StringComparison.Ordinal)
            .Replace("\r\n", "\\n", StringComparison.Ordinal)
            .Replace("\n", "\\n", StringComparison.Ordinal)
            .Replace("\r", "\\n", StringComparison.Ordinal);

    private async Task<IReadOnlyDictionary<int, User>> LoadAvailableAutomationUsersAsync(
        IEnumerable<int?> userIds,
        CancellationToken ct)
    {
        var normalizedUserIds = userIds
            .Where(userId => userId.HasValue && userId.Value > 0)
            .Select(userId => userId!.Value)
            .Distinct()
            .ToArray();
        if (normalizedUserIds.Length == 0)
        {
            return new Dictionary<int, User>();
        }

        return await _db.Users
            .AsNoTracking()
            .Where(user => normalizedUserIds.Contains(user.Id) && user.IsActive && user.IsApproved)
            .Select(user => new User
            {
                Id = user.Id,
                FullName = user.FullName,
                Email = user.Email,
            })
            .ToDictionaryAsync(user => user.Id, ct);
    }

    private static User? GetAvailableAutomationUser(
        IReadOnlyDictionary<int, User> availableUsers,
        int? userId)
        => userId.HasValue && availableUsers.TryGetValue(userId.Value, out var user)
            ? user
            : null;

    private static TaskParticipantDraft BuildAutomationAssignee(
        int? responsibleUserId,
        IReadOnlyDictionary<int, User> availableUsers,
        User? configuredDefaultAssignee,
        TaskAccess fallbackAccess)
    {
        var user = GetAvailableAutomationUser(availableUsers, responsibleUserId)
            ?? configuredDefaultAssignee;
        return user is null
            ? BuildAutomationFallbackAssignee(fallbackAccess)
            : new TaskParticipantDraft(
                user.Id,
                BuildUserDisplayName(user.FullName, user.Email),
                user.Email,
                "assignee",
                0,
                "pending",
                null);
    }

    private static int? ResolveAutomationResponsibleUserId(ClientCase clientCase)
        => clientCase.ResponsibleUserId ?? clientCase.Client?.ResponsibleUserId ?? clientCase.LegalEntity?.ResponsibleUserId;

    private static TaskParticipantDraft BuildAutomationFallbackAssignee(TaskAccess fallbackAccess)
        => new(
            fallbackAccess.UserId,
            fallbackAccess.DisplayName,
            string.Empty,
            "assignee",
            0,
            "pending",
            null);

    private async Task<User?> ResolveConfiguredAutomationUserAsync(int? configuredUserId, CancellationToken ct)
    {
        if (!configuredUserId.HasValue || configuredUserId.Value <= 0)
        {
            return null;
        }

        return await _db.Users
            .AsNoTracking()
            .FirstOrDefaultAsync(user =>
                user.Id == configuredUserId.Value &&
                user.IsActive &&
                user.IsApproved,
                ct);
    }

    private static string ResolveAutomationPriority(int daysWithoutActiveTask, int inactiveDays, int escalationDays)
    {
        if (daysWithoutActiveTask >= escalationDays)
        {
            return "urgent";
        }

        return daysWithoutActiveTask >= inactiveDays ? "high" : "normal";
    }

    private static string BuildAutomationTaskDescription(bool isEscalated)
        => isEscalated
            ? "Автоконтроль: по делу давно нет активной задачи, сработала эскалация. Срочно проверьте текущее состояние и зафиксируйте следующий шаг."
            : "Автоконтроль: по делу нет активной задачи. Проверьте текущее состояние и зафиксируйте следующий шаг.";

    private static void AddEscalationObserver(TaskJournalItem task, User? escalationUser, int? assigneeUserId, DateTime nowUtc)
    {
        if (escalationUser is null || escalationUser.Id == assigneeUserId)
        {
            return;
        }

        task.Participants.Add(new TaskJournalParticipant
        {
            UserId = escalationUser.Id,
            Role = "observer",
            IsObserverSubscription = true,
            DisplayName = BuildUserDisplayName(escalationUser.FullName, escalationUser.Email),
            Email = escalationUser.Email,
            SortOrder = task.Participants.Count,
            ApprovalStatus = "pending",
            CreatedAt = nowUtc,
            UpdatedAt = nowUtc,
        });
    }

    private async Task<DateTime> BuildDefaultTaskDueAtUtcAsync(int? userId, CancellationToken ct)
    {
        var timeZone = await CalendarTimeZoneHelper.ResolveUserTimeZoneAsync(_db, userId, ct);
        return BuildDefaultTaskDueAtUtc(DateTime.UtcNow, timeZone);
    }

    private static DateTime BuildDefaultTaskDueAtUtc(DateTime nowUtc, TimeZoneInfo timeZone)
    {
        var localNow = CalendarTimeZoneHelper.ToUserLocal(nowUtc, timeZone);
        var localDueAt = localNow.Date.AddDays(1).AddHours(9);
        return CalendarTimeZoneHelper.FromUserLocalToUtc(localDueAt, timeZone);
    }

    private static TaskJournalItem BuildAutomationTaskEntity(
        CaseInactivityAutomationCaseRow clientCase,
        TaskClientBinding binding,
        TaskAccess access,
        TaskParticipantDraft assignee,
        TaskJournalSettingsDto settings,
        User? escalationUser,
        DateTime dueAt,
        DateTime now,
        DateTime? lastTaskAt,
        DateTime? lastTaskCommentAt,
        DateTime? lastDocumentAt,
        DateTime? lastCourtEventAt)
        => BuildAutomationTaskEntity(
            new ClientCase
            {
                Id = clientCase.Id,
                Title = clientCase.Title,
                CreatedAt = clientCase.CreatedAt,
                LastViewedAt = clientCase.LastViewedAt,
                ActivityConfirmedAt = clientCase.ActivityConfirmedAt,
            },
            binding,
            access,
            assignee,
            settings,
            escalationUser,
            dueAt,
            now,
            lastTaskAt,
            lastTaskCommentAt,
            lastDocumentAt,
            lastCourtEventAt);

    private static TaskJournalItem BuildAutomationTaskEntity(
        ClientCase clientCase,
        TaskClientBinding binding,
        TaskAccess access,
        TaskParticipantDraft assignee,
        TaskJournalSettingsDto settings,
        User? escalationUser,
        DateTime dueAt,
        DateTime now,
        DateTime? lastTaskAt,
        DateTime? lastTaskCommentAt,
        DateTime? lastDocumentAt,
        DateTime? lastCourtEventAt)
    {
        var lastActivity = ResolveLastCaseActivity(
            clientCase,
            lastTaskAt,
            lastTaskCommentAt,
            lastDocumentAt,
            lastCourtEventAt);
        var daysWithoutActiveTask = Math.Max(0, (int)Math.Floor((now - lastActivity).TotalDays));
        var isEscalated = daysWithoutActiveTask >= settings.CaseInactivityEscalationDays;

        var task = new TaskJournalItem
        {
            ClientId = binding.ClientId,
            LegalEntityId = binding.LegalEntityId,
            ClientCaseId = clientCase.Id,
            ClientBillingClassification = TaskClientBillingClassification.Internal,
            ObjectName = BuildObjectName(binding.OwnerName, clientCase.Title),
            Title = "Проверить движение по делу",
            Description = BuildAutomationTaskDescription(isEscalated),
            AssigneeUserId = assignee.UserId,
            AssigneeName = assignee.DisplayName,
            AuthorUserId = access.UserId,
            AuthorName = access.DisplayName,
            DueAt = dueAt,
            PlannedDurationMinutes = 60,
            Type = "control",
            Priority = ResolveAutomationPriority(daysWithoutActiveTask, settings.CaseInactivityDays, settings.CaseInactivityEscalationDays),
            Status = "new",
            Result = null,
            RemindersJson = SerializeList(["before1d", "atDue"], AllowedReminders, ["atDue"]),
            ChannelsJson = SerializeList(["inApp"], AllowedChannels, ["inApp"]),
            TagsJson = SerializeFreeList([CaseInactivityAutomationTag]),
            InactivityControlCycleNumber = 1,
            InactivityControlNextCheckAt = now.AddDays(CaseInactivityControlStateMachine.FirstRepeatOffsetDays),
            CreatedAt = now,
            UpdatedAt = now,
            Participants = [ToParticipantEntity(assignee)],
        };

        AddEscalationObserver(task, isEscalated ? escalationUser : null, assignee.UserId, now);
        return task;
    }

    private static string SerializeTaskReminders(IReadOnlyCollection<string>? values, string? previous = null)
    {
        // Omitted on an older client: keep the existing selection. Only a new task defaults to atDue.
        if (previous is not null && values is null) return previous;
        // Refund and final act workflows manage their own reminder keys.
        if (previous is not null && DeserializeList(previous).Any(key =>
                TerminationRefundControl.IsManagedReminder(key) || TerminationFinalActTasks.IsSendControlReminder(key)))
            return previous;
        return values is { Count: 0 } ? "[]" : SerializeList(values, AllowedReminders, ["atDue"]);
    }

    private static string SerializeList(IEnumerable<string>? values, HashSet<string> allowedValues, IReadOnlyCollection<string> fallback)
    {
        var normalized = (values ?? Array.Empty<string>())
            .Select(value => NormalizeEnumValue(value, allowedValues, string.Empty))
            .Where(value => !string.IsNullOrWhiteSpace(value))
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .ToList();

        return JsonSerializer.Serialize(normalized.Count > 0 ? normalized : fallback, JsonOptions);
    }

    private static string SerializeTaskTags(IEnumerable<string>? values, string? previous = null, bool sameCase = true)
    {
        static bool IsCaseTag(string? tag) => ClientCaseDeadlineTaskSyncService.IsReservedTag(tag)
            || string.Equals(tag?.Trim(), CaseInactivityAutomationTag, StringComparison.OrdinalIgnoreCase);
        // Birthday keys belong to the original task even when the case changes.
        var reserved = DeserializeList(previous).Where(tag =>
            ClientBirthdayTaskSchedulerService.IsReservedTag(tag) || sameCase && IsCaseTag(tag));
        var editable = (values ?? []).Where(tag => !IsCaseTag(tag) && !ClientBirthdayTaskSchedulerService.IsReservedTag(tag));
        return SerializeFreeList(reserved.Concat(editable));
    }

    private static string SerializeFreeList(IEnumerable<string>? values)
    {
        var normalized = (values ?? Array.Empty<string>())
            .Select(NormalizeOptional)
            .Where(value => !string.IsNullOrWhiteSpace(value))
            .Select(value => value!)
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .Take(20)
            .ToList();

        return JsonSerializer.Serialize(normalized, JsonOptions);
    }

    private static IReadOnlyList<string> DeserializeList(string? value)
    {
        if (string.IsNullOrWhiteSpace(value))
        {
            return Array.Empty<string>();
        }

        try
        {
            return JsonSerializer.Deserialize<List<string>>(value, JsonOptions) ?? new List<string>();
        }
        catch
        {
            return Array.Empty<string>();
        }
    }

    private static TaskJournalParticipant ToParticipantEntity(TaskParticipantDraft draft)
        => new()
        {
            UserId = draft.UserId,
            Role = draft.Role,
            IsObserverSubscription = draft.IsObserverSubscription,
            DisplayName = draft.DisplayName,
            Email = draft.Email,
            SortOrder = draft.SortOrder,
            ApprovalStatus = draft.ApprovalStatus,
            Resolution = draft.Resolution,
            RespondedAt = draft.ApprovalStatus == "pending" ? null : draft.RespondedAt,
            CreatedAt = DateTime.UtcNow,
            UpdatedAt = DateTime.UtcNow,
        };

    private static TaskJournalTemplateParticipant ToTemplateParticipantEntity(TaskTemplateParticipantDraft draft)
        => new()
        {
            UserId = draft.UserId,
            Role = draft.Role,
            DisplayName = draft.DisplayName,
            Email = draft.Email,
            SortOrder = draft.SortOrder,
            CreatedAt = DateTime.UtcNow,
            UpdatedAt = DateTime.UtcNow,
        };

    private static string? ValidateStatusRules(
        string status,
        string? result,
        IEnumerable<TaskParticipantDraft> participants,
        bool requireCompletionResult,
        bool allowPendingApproverCompletion = false)
    {
        var approvers = participants
            .Where(participant => string.Equals(participant.Role, "approver", StringComparison.OrdinalIgnoreCase))
            .ToList();

        return ValidateStatusRules(
            status,
            result,
            approvers.Count,
            approvers.Count == 0 || approvers.All(participant =>
            string.Equals(participant.ApprovalStatus, "approved", StringComparison.OrdinalIgnoreCase)),
            requireCompletionResult,
            allowPendingApproverCompletion);
    }

    private static TaskParticipantsResolution ClearDraftDecisions(TaskParticipantsResolution participants)
        => participants with
        {
            Items = participants.Items.Select(item => item.Role == "approver"
                ? item with { ApprovalStatus = "pending", Resolution = null, RespondedAt = null }
                : item).ToArray(),
        };

    private static void ClearApprovalDecisions(IEnumerable<TaskJournalParticipant> steps, DateTime now)
    {
        foreach (var step in steps)
        {
            step.ApprovalStatus = "pending";
            step.Resolution = null;
            step.RespondedAt = null;
            step.UpdatedAt = now;
        }
    }

    private static TaskParticipantsResolution ResetApprovalQueueIfStartingApproval(
        string? currentStatus,
        string nextStatus,
        TaskParticipantsResolution participants)
    {
        if (!ShouldRestartApprovalQueue(currentStatus, nextStatus))
        {
            return participants;
        }

        if (!participants.Items.Any(item => item.Role == "approver" && item.ApprovalStatus != "approved"))
            return ClearDraftDecisions(participants);

        var resetItems = participants.Items
            .Select(participant => string.Equals(participant.Role, "approver", StringComparison.OrdinalIgnoreCase)
                                   && !string.Equals(participant.ApprovalStatus, "approved", StringComparison.OrdinalIgnoreCase)
                ? participant with { ApprovalStatus = "pending", Resolution = null, RespondedAt = null }
                : participant)
            .ToList();

        return TaskParticipantsResolution.Valid(
            participants.PrimaryAssigneeUserId,
            participants.PrimaryAssigneeName,
            resetItems);
    }

    private static bool ResetApprovalQueueIfStartingApproval(
        string? currentStatus,
        string nextStatus,
        IEnumerable<TaskJournalParticipant> participants)
    {
        if (!ShouldRestartApprovalQueue(currentStatus, nextStatus))
        {
            return false;
        }

        var restarted = false;
        var now = DateTime.UtcNow;
        var steps = participants.Where(item => string.Equals(item.Role, "approver", StringComparison.OrdinalIgnoreCase)).ToArray();
        if (steps.Length > 0 && steps.All(item => item.ApprovalStatus == "approved"))
        {
            ClearApprovalDecisions(steps, now);
            return true;
        }
        foreach (var participant in steps)
        {
            if (string.Equals(participant.ApprovalStatus, "approved", StringComparison.OrdinalIgnoreCase))
            {
                continue;
            }

            if (!string.Equals(participant.ApprovalStatus, "pending", StringComparison.OrdinalIgnoreCase)
                || participant.Resolution is not null
                || participant.RespondedAt is not null)
            {
                restarted = true;
            }

            participant.ApprovalStatus = "pending";
            participant.Resolution = null;
            participant.RespondedAt = null;
            participant.UpdatedAt = now;
        }

        return restarted;
    }

    private static bool ShouldRestartApprovalQueue(string? currentStatus, string nextStatus)
        => IsApprovalActiveStatus(nextStatus) && !IsApprovalActiveStatus(currentStatus);

    private static bool IsApprovalActiveStatus(string? status)
        => string.Equals(status, "onApproval", StringComparison.OrdinalIgnoreCase)
           || string.Equals(status, "overdueApproval", StringComparison.OrdinalIgnoreCase);

    private static TaskJournalParticipant? GetPendingTaskApprover(TaskJournalItem task)
        => task.Participants.Where(participant => string.Equals(participant.Role, "approver", StringComparison.OrdinalIgnoreCase)
                && !string.Equals(participant.ApprovalStatus, "approved", StringComparison.OrdinalIgnoreCase))
            .OrderBy(participant => participant.SortOrder).ThenBy(participant => participant.Id).FirstOrDefault();

    private static string? ValidateStatusRules(
        string status,
        string? result,
        IEnumerable<TaskJournalParticipant> participants,
        bool requireCompletionResult,
        bool allowPendingApproverCompletion = false)
    {
        var approvers = participants
            .Where(participant => string.Equals(participant.Role, "approver", StringComparison.OrdinalIgnoreCase))
            .ToList();

        return ValidateStatusRules(
            status,
            result,
            approvers.Count,
            approvers.Count == 0 || approvers.All(participant =>
                string.Equals(participant.ApprovalStatus, "approved", StringComparison.OrdinalIgnoreCase)),
            requireCompletionResult,
            allowPendingApproverCompletion);
    }

    private static string? ValidateStatusRules(
        string status,
        string? result,
        int approverCount,
        bool allApproversApproved,
        bool requireCompletionResult,
        bool allowPendingApproverCompletion = false)
    {
        if (string.Equals(status, "done", StringComparison.OrdinalIgnoreCase)
            && requireCompletionResult
            && string.IsNullOrWhiteSpace(result))
        {
            return "Перед завершением задачи заполните результат.";
        }

        if (IsApprovalActiveStatus(status)
            && requireCompletionResult
            && string.IsNullOrWhiteSpace(result))
        {
            return "Перед отправкой задачи на согласование заполните результат.";
        }

        if (string.Equals(status, "done", StringComparison.OrdinalIgnoreCase)
            && approverCount > 0
            && !allApproversApproved
            && !allowPendingApproverCompletion)
        {
            return "Нельзя завершить задачу, пока все согласующие не согласовали задачу.";
        }

        if (IsApprovalActiveStatus(status) && approverCount == 0)
        {
            return "Для отправки задачи на согласование добавьте хотя бы одного согласующего.";
        }

        if (string.Equals(status, "approved", StringComparison.OrdinalIgnoreCase)
            && approverCount == 0)
        {
            return "Для статуса \"Согласовано\" добавьте хотя бы одного согласующего.";
        }

        if (string.Equals(status, "approved", StringComparison.OrdinalIgnoreCase)
            && !allApproversApproved)
        {
            return "Статус \"Согласовано\" доступен только после согласования всеми согласующими.";
        }

        return null;
    }

    private static bool ParticipantMatches(TaskParticipantDraft participant, int? userId, string displayName)
    {
        if (participant.UserId.HasValue && userId.HasValue)
        {
            return participant.UserId.Value == userId.Value;
        }

        return string.Equals(participant.DisplayName, displayName, StringComparison.OrdinalIgnoreCase);
    }

    private static string ParticipantKey(TaskParticipantDraft participant)
        => participant.UserId.HasValue
            ? $"{participant.Role}:user:{participant.UserId.Value}"
            : $"{participant.Role}:name:{participant.DisplayName.Trim().ToLowerInvariant()}";

    private static string BuildUserDisplayName(string? fullName, string email)
        => string.IsNullOrWhiteSpace(fullName) ? email : fullName.Trim();

    private static (string? Reason, BadRequestObjectResult? Error) ResolveCancellation(
        string? currentStatus, string? nextStatus, string? reason)
    {
        if (!string.Equals(nextStatus, "cancelled", StringComparison.OrdinalIgnoreCase)
            || string.Equals(currentStatus, "cancelled", StringComparison.OrdinalIgnoreCase))
        {
            return (null, null);
        }

        var normalized = NormalizeOptional(reason);
        return normalized is not null && normalized.Length <= 2000
            ? (normalized, null)
            : (null, new BadRequestObjectResult(new { message = "Укажите причину отмены задачи (до 2000 символов)." }));
    }

    private void AddCancellationHistory(TaskJournalItem task, TaskAccess access, string? reason)
    {
        if (reason is null) return;
        AddTaskHistory(task, access, $"Задача отменена. Причина: {reason}", new { kind = "cancellation", reason });
    }

    private void AddTaskHistory(TaskJournalItem entity, TaskAccess access, string text, object? metadata = null)
    {
        var comment = CreateTaskComment(
            entity.Id,
            access,
            "system",
            text,
            metadata is null ? "{}" : JsonSerializer.Serialize(metadata, JsonOptions));

        if (entity.Id <= 0)
        {
            entity.Comments.Add(comment);
        }
        else
        {
            _db.TaskJournalComments.Add(comment);
        }
    }

    private async Task AppendTaskChatSystemMessagesAsync(
        IReadOnlyCollection<(int TaskId, IReadOnlyList<string> ChangeLabels)> changes,
        TaskAccess access,
        CancellationToken ct)
    {
        var relevant = changes
            .Select(item => (item.TaskId, Labels: item.ChangeLabels
                .Where(label => label.StartsWith("Статус", StringComparison.OrdinalIgnoreCase)
                    || label.StartsWith("Исполнитель", StringComparison.OrdinalIgnoreCase))
                .ToList()))
            .Where(item => item.TaskId > 0 && item.Labels.Count > 0)
            .ToList();
        if (relevant.Count == 0) return;

        var taskIds = relevant.Select(item => item.TaskId).Distinct().ToList();
        var threads = await _db.InternalChatThreads
            .Where(thread => thread.TaskJournalItemId.HasValue && taskIds.Contains(thread.TaskJournalItemId.Value))
            .ToDictionaryAsync(thread => thread.TaskJournalItemId!.Value, ct);
        if (threads.Count == 0) return;

        await using var transaction = _db.Database.CurrentTransaction is null
            ? await _db.Database.BeginTransactionAsync(ct) : null;
        var locked = new HashSet<int>();
        foreach (var threadId in threads.Values.Select(thread => thread.Id).Distinct().OrderBy(id => id))
            if (await InternalChatThreadLock.AcquireAsync(_db, threadId, ct)) locked.Add(threadId);
        var now = DateTime.UtcNow;
        foreach (var item in relevant)
        {
            if (!threads.TryGetValue(item.TaskId, out var thread) || !locked.Contains(thread.Id)) continue;
            _db.InternalChatMessages.Add(new InternalChatMessage
            {
                ThreadId = thread.Id,
                AuthorUserId = access.UserId,
                Kind = InternalChatMessageKinds.System,
                Text = $"{access.DisplayName}: {string.Join("; ", item.Labels)}",
                CreatedAt = now
            });
            thread.LastMessageAt = now;
            thread.UpdatedAt = now;
        }
        await _db.SaveChangesAsync(ct);
        if (transaction is not null) await transaction.CommitAsync(ct);
    }

    private static TaskJournalComment CreateTaskComment(
        int taskId,
        TaskAccess access,
        string kind,
        string text,
        string metadataJson = "{}")
        => new()
        {
            TaskJournalItemId = taskId,
            AuthorUserId = access.UserId,
            AuthorName = access.DisplayName,
            Kind = kind,
            Text = text,
            MetadataJson = metadataJson,
            CreatedAt = DateTime.UtcNow,
            UpdatedAt = DateTime.UtcNow,
        };

    private static TaskJournalCommentDto MapComment(TaskJournalComment comment)
        => new()
        {
            Id = comment.Id,
            TaskJournalItemId = comment.TaskJournalItemId,
            AuthorUserId = comment.AuthorUserId,
            AuthorName = comment.AuthorName,
            Kind = comment.Kind,
            Text = comment.Text,
            IsExternalCalendarVisible = comment.IsExternalCalendarVisible,
            ExternalSource = comment.ExternalSource,
            ExternalAuthorTrust = comment.ExternalAuthorTrust,
            MetadataJson = string.IsNullOrWhiteSpace(comment.MetadataJson)
                || (comment.Kind == "comment" && comment.MetadataJson.StartsWith("{\"commentRequestId\":", StringComparison.Ordinal))
                ? "{}" : comment.MetadataJson,
            CreatedAt = ToIso(comment.CreatedAt),
            UpdatedAt = comment.UpdatedAt.HasValue ? ToIso(comment.UpdatedAt.Value) : null,
        };

    private static TaskJournalDeadlineChangeRequestDto MapDeadlineChangeRequest(TaskJournalDeadlineChangeRequest request,
        TaskJournalItem? task = null, TaskDeadlinePolicy? policy = null, int? reviewingAdminId = null)
    {
        var detail = new TaskJournalDeadlineChangeRequestDto()
        {
            Id = request.Id,
            TaskJournalItemId = request.TaskJournalItemId,
            RequestedByUserId = request.RequestedByUserId,
            RequestedByName = request.RequestedByName,
            ReviewerUserId = request.ReviewerUserId,
            ReviewerName = request.ReviewerName,
            DeadlineRestrictionAppliesToRequester = policy?.AppliesTo(request.RequestedByUserId),
            RequiresIndependentReviewer = request.CreatedComment?.MetadataJson.Contains(TaskDeadlinePolicy.IndependentReviewerMarker, StringComparison.Ordinal) == true
                || (task is not null && policy?.RequiresIndependentReviewer(task, request.RequestedByUserId, reviewingAdminId) == true),
            CurrentDueAt = ToIso(request.CurrentDueAt),
            RequestedDueAt = ToIso(request.RequestedDueAt),
            Reason = request.Reason,
            Status = request.Status,
            DecisionDueAt = request.DecisionDueAt.HasValue ? ToIso(request.DecisionDueAt.Value) : null,
            DecisionComment = request.DecisionComment ?? string.Empty,
            DecidedByUserId = request.DecidedByUserId,
            DecidedByName = request.DecidedByName ?? string.Empty,
            DecidedAt = request.DecidedAt.HasValue ? ToIso(request.DecidedAt.Value) : null,
            CreatedCommentId = request.CreatedCommentId,
            DecisionCommentId = request.DecisionCommentId,
            CreatedAt = ToIso(request.CreatedAt),
            UpdatedAt = request.UpdatedAt.HasValue ? ToIso(request.UpdatedAt.Value) : null,
        };
        if (task is not null && policy is not null && !detail.RequiresIndependentReviewer
            && TaskDeadlinePolicy.HasReassignedReviewer(request, task.AuthorUserId))
        {
            detail.ReviewerUserId = task.AuthorUserId;
            detail.ReviewerName = task.AuthorName;
        }
        return detail;
    }

    private async Task<Dictionary<int, int>> ResolveTaskCaseDocumentIdsAsync(
        int? clientCaseId,
        IReadOnlyCollection<TaskJournalFile> files,
        CancellationToken ct)
    {
        if (!clientCaseId.HasValue || files.Count == 0)
        {
            return [];
        }

        var exactIds = files.Where(file => file.ClientCaseDocumentId.HasValue)
            .Select(file => file.ClientCaseDocumentId!.Value).Distinct().ToArray();
        if (exactIds.Length == 0) return [];

        var candidates = await _db.ClientCaseDocuments
            .AsNoTracking()
            .Where(item => item.ClientCaseId == clientCaseId.Value
                && exactIds.Contains(item.Id))
            .Select(item => item.Id)
            .ToListAsync(ct);
        var available = candidates.ToHashSet();
        var result = new Dictionary<int, int>();
        foreach (var file in files)
        {
            if (file.ClientCaseDocumentId is { } exactId)
            {
                if (available.Contains(exactId)) result[file.Id] = exactId;
            }
        }
        return result;
    }

    private static IReadOnlyList<TaskJournalFileDto> MapFiles(
        IReadOnlyCollection<TaskJournalFile> files,
        IReadOnlyDictionary<int, int>? caseDocumentIds = null)
    {
        var latestVersions = files
            .GroupBy(file => file.DocumentKey, StringComparer.OrdinalIgnoreCase)
            .ToDictionary(
                group => group.Key,
                group => group.Max(file => file.Version),
                StringComparer.OrdinalIgnoreCase);

        return files
            .Select(file => MapFile(
                file,
                latestVersions.TryGetValue(file.DocumentKey, out var latest) && file.Version == latest,
                caseDocumentIds is not null && caseDocumentIds.TryGetValue(file.Id, out var caseId) ? caseId : null))
            .ToList();
    }

    private static TaskJournalFileDto MapFile(TaskJournalFile file, bool isLatestVersion, int? clientCaseDocumentId = null)
        => new()
        {
            Id = file.Id,
            TaskJournalItemId = file.TaskJournalItemId,
            DocumentKey = file.DocumentKey,
            Version = file.Version,
            OriginalFileName = file.OriginalFileName,
            ContentType = file.ContentType,
            SizeBytes = file.SizeBytes,
            UploadedByUserId = file.UploadedByUserId,
            UploadedByName = file.UploadedByName,
            UploadedAt = ToIso(file.UploadedAt),
            IsLatestVersion = isLatestVersion,
            ClientCaseDocumentId = clientCaseDocumentId,
        };

    private static string? NormalizeDocumentKey(string? value)
    {
        var normalized = NormalizeOptional(value);
        if (normalized is null)
        {
            return null;
        }

        if (normalized.Length > 64)
        {
            return null;
        }

        return normalized.All(ch => char.IsLetterOrDigit(ch) || ch is '-' or '_')
            ? normalized
            : null;
    }

    private static string SanitizeFileName(string? value)
    {
        var rawValue = value ?? string.Empty;
        try
        {
            rawValue = Uri.UnescapeDataString(rawValue);
        }
        catch (UriFormatException)
        {
            // Keep the original name if it is not a valid URI-escaped string.
        }

        var fileName = rawValue
            .Split(['\\', '/'], StringSplitOptions.RemoveEmptyEntries)
            .LastOrDefault()
            ?.Trim() ?? string.Empty;
        if (string.IsNullOrWhiteSpace(fileName))
        {
            fileName = "file";
        }

        fileName = fileName.Replace("..", "_", StringComparison.Ordinal);

        foreach (var invalidChar in Path.GetInvalidFileNameChars())
        {
            fileName = fileName.Replace(invalidChar, '_');
        }

        return fileName.Length <= 260 ? fileName : fileName[^260..];
    }

    private static string BuildStoredFileName(string documentKey, int version, string originalFileName)
    {
        var extension = Path.GetExtension(originalFileName);
        if (extension.Length > 24)
        {
            extension = string.Empty;
        }

        return $"{documentKey}-v{version}-{Guid.NewGuid():N}{extension}";
    }

    private static string BuildTaskCaseDocumentKey(int taskId, string taskDocumentKey)
    {
        var prefix = $"task-{taskId}-";
        var maxSuffixLength = Math.Max(1, 64 - prefix.Length);
        var suffix = taskDocumentKey.Length <= maxSuffixLength
            ? taskDocumentKey
            : taskDocumentKey[..maxSuffixLength];

        return prefix + suffix;
    }

    private string ResolveTaskFilePath(string storagePath)
    {
        var root = Path.GetFullPath(_taskFilesRoot);
        var fullPath = Path.GetFullPath(Path.Combine(root, storagePath));
        if (!fullPath.StartsWith(root + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase)
            && !string.Equals(fullPath, root, StringComparison.OrdinalIgnoreCase))
        {
            throw new InvalidOperationException("Некорректный путь файла задачи.");
        }

        return fullPath;
    }

    private bool IsTaskFileAvailable(TaskJournalFile file)
    {
        try
        {
            return System.IO.File.Exists(ResolveTaskFilePath(file.StoragePath));
        }
        catch (Exception exception) when (
            exception is InvalidOperationException
            or ArgumentException
            or NotSupportedException)
        {
            return false;
        }
    }

    private static void TryDeletePhysicalFile(string fullPath)
    {
        try
        {
            if (System.IO.File.Exists(fullPath))
            {
                System.IO.File.Delete(fullPath);
            }
        }
        catch
        {
            // Файл уже удален или временно занят. Запись в БД важнее физической уборки.
        }
    }

    private static bool IsTaskAuthor(TaskJournalItem entity, int userId)
        => entity.AuthorUserId == userId;

    private static bool IsTaskExecutor(TaskJournalItem entity, int userId)
        => TaskDeadlinePolicy.IsExecutor(entity, userId);

    private static void RecordDeadlineReviewer(TaskJournalDeadlineChangeRequest request, TaskDeadlinePolicy.Reviewer reviewer)
    {
        request.ReviewerUserId = reviewer.Id;
        request.ReviewerName = reviewer.Name;
        request.ReviewerDispatchPending = false;
    }

    private static TaskDeadlinePolicy CreateDeadlinePolicy(TaskJournalSettingsDto settings) => new(
        settings.RestrictExecutorDeadlineChanges, settings.AllowExecutorDeadlineChangeRequests,
        settings.DeadlineChangeReviewerUserId, settings.DeadlineChangeAdminExceptionRoleIds, settings.DeadlineChangeAdminOtherAuthorRoleIds,
        settings.DeadlineChangeRestrictionMode ?? "all", settings.DeadlineChangeRestrictedUserIds?.ToHashSet());

    private static ConflictObjectResult? CheckDirectDeadlineChange(TaskDeadlinePolicy policy, TaskJournalItem task,
        DateTime proposed, DateTime? expected, TaskDeadlinePolicy.MovePermission move, string? nextStatus, bool resizing = false)
    {
        var current = task.DueAt;
        if (proposed == current && !resizing) return null;
        if (expected.HasValue && NormalizeUtcInstant(expected.Value) != current)
            return new ConflictObjectResult(new { message = TaskDeadlinePolicy.StaleMessage, code = "staleDeadline" });
        if (move == TaskDeadlinePolicy.MovePermission.RequestRequired)
            return new ConflictObjectResult(new { message = TaskDeadlinePolicy.DirectChangeMessage, code = "deadlineRequestRequired" });
        if (!expected.HasValue && policy.Restrict)
            return new ConflictObjectResult(new { message = TaskDeadlinePolicy.StaleMessage, code = "staleDeadline" });
        if (move == TaskDeadlinePolicy.MovePermission.OtherAuthorException
            && (!ActiveTaskStatuses.Contains(task.Status, StringComparer.OrdinalIgnoreCase)
                || !ActiveTaskStatuses.Contains(nextStatus ?? task.Status, StringComparer.OrdinalIgnoreCase)))
            return new ConflictObjectResult(new { message = "Перенос по этому исключению доступен только для активных задач.", code = "inactiveDeadlineMove" });
        return null;
    }

    private void MarkDeadlineRequestSuperseded(TaskJournalDeadlineChangeRequest request, DateTime now)
    {
        request.Status = "superseded";
        request.UpdatedAt = now;
        request.ReviewerDispatchPending = false;
        request.ReviewerDispatchLeaseToken = null;
        request.ReviewerDispatchLeaseUntil = null;
        var entry = _db.Entry(request);
        entry.Property(item => item.ReviewerDispatchPending).IsModified = true;
        entry.Property(item => item.ReviewerDispatchLeaseToken).IsModified = true;
        entry.Property(item => item.ReviewerDispatchLeaseUntil).IsModified = true;
    }

    // Task visibility reads persisted participants. Run after saving them, while holding the task locks.
    private async Task<List<TaskJournalDeadlineChangeRequest>> ReroutePendingDeadlinesAsync(
        IReadOnlyList<TaskJournalItem> tasks, TaskDeadlinePolicy policy, bool authorChanged, DateTime updatedAt, CancellationToken ct)
    {
        if (tasks.Count == 0) return [];
        var byId = tasks.ToDictionary(task => task.Id);
        var ids = byId.Keys.ToArray();
        var pending = await _db.TaskJournalDeadlineChangeRequests
            .Where(item => ids.Contains(item.TaskJournalItemId) && item.Status == "pending")
            .Select(item => new
            {
                Request = item,
                Protected = item.CreatedComment != null && item.CreatedComment.MetadataJson.Contains(TaskDeadlinePolicy.IndependentReviewerMarker),
            })
            .ToListAsync(ct);
        bool NeedsReview(TaskJournalDeadlineChangeRequest request, bool marked) =>
            marked || policy.RequiresIndependentReviewer(byId[request.TaskJournalItemId], request.RequestedByUserId);
        var reviewers = await policy.ResolveReviewersAsync(_db, pending
            .Where(item => NeedsReview(item.Request, item.Protected))
            .Select(item => (item.Request.Id, byId[item.Request.TaskJournalItemId], item.Request.RequestedByUserId))
            .ToList(), ct);
        var changed = new List<TaskJournalDeadlineChangeRequest>();
        foreach (var item in pending)
        {
            var independent = NeedsReview(item.Request, item.Protected);
            if (!independent && !authorChanged) continue;
            var deadlineRequest = item.Request;
            var task = byId[deadlineRequest.TaskJournalItemId];
            var reviewer = reviewers.GetValueOrDefault(deadlineRequest.Id);
            var reviewerId = independent ? reviewer?.Id : task.AuthorUserId;
            if (deadlineRequest.ReviewerUserId == reviewerId) continue;
            deadlineRequest.ReviewerUserId = reviewerId;
            deadlineRequest.ReviewerName = independent ? reviewer?.Name ?? string.Empty : task.AuthorName;
            deadlineRequest.UpdatedAt = TaskDeadlinePolicy.NextReviewerAssignmentTime(deadlineRequest.UpdatedAt, updatedAt);
            deadlineRequest.ReviewerDispatchPending = reviewerId.HasValue;
            deadlineRequest.ReviewerDispatchLeaseToken = null;
            deadlineRequest.ReviewerDispatchLeaseUntil = null;
            deadlineRequest.ReviewerDispatchAttempts = 0;
            // A concurrent delivery claim may have changed these columns after the read.
            var deadlineEntry = _db.Entry(deadlineRequest);
            deadlineEntry.Property(item => item.ReviewerDispatchPending).IsModified = true;
            deadlineEntry.Property(item => item.ReviewerDispatchLeaseToken).IsModified = true;
            deadlineEntry.Property(item => item.ReviewerDispatchLeaseUntil).IsModified = true;
            deadlineEntry.Property(item => item.ReviewerDispatchAttempts).IsModified = true;
            changed.Add(deadlineRequest);
        }
        if (changed.Count > 0) await _db.SaveChangesAsync(ct);
        return changed;
    }

    private async Task DispatchDeadlineReviewersAsync(List<TaskJournalDeadlineChangeRequest> pendingDeadlineRequests, CancellationToken ct)
    {
        // Batch delivery belongs to the durable worker, which clears its context between attempts.
        if (pendingDeadlineRequests is not [{ ReviewerDispatchPending: true } pending]) return;
        var reviewerDispatch = new TaskDeadlineReviewerDispatchProcessor(_db, _notificationService, logger: _reviewerDispatchLogger);
        try { await reviewerDispatch.ProcessAsync(pending.Id, ct); }
        catch (Exception error) when (error is not OperationCanceledException)
        {
            _reviewerDispatchLogger?.LogWarning(error, "Deadline reviewer notification for request {RequestId} remains queued.", pending.Id);
        }
        await _db.Entry(pending).ReloadAsync(ct);
    }

    // Вызывается только для фактических переносов по новому исключению. Карточка, статус и пакет
    // уже заблокировали задачи в транзакции. Возврат прежней даты не должен оживлять старый запрос.
    private async Task SupersedeDeadlineRequestsAsync(
        Dictionary<int, (DateTime Previous, DateTime Current)> moves, TaskAccess access, DateTime now, CancellationToken ct)
    {
        var ids = moves.Keys.ToArray();
        var pending = await _db.TaskJournalDeadlineChangeRequests
            .Where(item => ids.Contains(item.TaskJournalItemId) && item.Status == "pending")
            .ToListAsync(ct);
        foreach (var request in pending)
        {
            var (previous, current) = moves[request.TaskJournalItemId];
            // Status — токен конкурентности. Не записываем согласие/отказ от имени согласующего.
            MarkDeadlineRequestSuperseded(request, now);
            _db.TaskJournalComments.Add(CreateTaskComment(request.TaskJournalItemId, access, "system",
                $"Запрос №{request.Id} заменён: администратор-исполнитель изменил срок напрямую с {FormatHistoryDateTime(previous)} на {FormatHistoryDateTime(current)}. Решение по запросу не принималось.",
                JsonSerializer.Serialize(new
                {
                    type = "deadlineChangeSuperseded",
                    deadlineChangeRequestId = request.Id,
                    actorUserId = access.UserId,
                    previousDueAt = ToIso(previous),
                    currentDueAt = ToIso(current),
                    requestedDueAt = ToIso(request.RequestedDueAt)
                }, JsonOptions)));
        }
    }

    private static bool IsTaskOwnedByUser(TaskJournalItem entity, int userId)
        => IsTaskAuthor(entity, userId) || IsTaskExecutor(entity, userId);

    private static bool ShouldRestrictExecutorFullEdit(
        TaskJournalItem entity,
        TaskAccess access,
        TaskJournalSettingsDto settings)
        => settings.RestrictExecutorEditing &&
           !access.IsAdmin &&
           IsTaskExecutor(entity, access.UserId) &&
           !IsTaskAuthor(entity, access.UserId);

    private static bool CanFullyModifyTask(
        TaskJournalItem entity,
        TaskAccess access,
        bool hasOwnCapability,
        bool hasOtherCapability,
        TaskJournalSettingsDto settings)
        => TaskModificationPolicy.Allows(entity, access.UserId, access.IsAdmin, hasOwnCapability,
            hasOtherCapability, settings.RestrictExecutorEditing);

    private static bool CanCompleteTask(
        TaskJournalItem entity,
        TaskAccess access,
        TaskJournalSettingsDto settings)
    {
        if (access.IsAdmin)
        {
            return true;
        }

        if (!IsTaskOwnedByUser(entity, access.UserId))
        {
            return access.Permission?.CanCompleteOthers == true;
        }

        if (CanExecutorResubmitReturnedTask(entity, access.UserId))
        {
            return true;
        }

        if (CanFullyModifyTask(
                entity,
                access,
                access.Permission?.CanEdit == true,
                access.Permission?.CanEditOthers == true,
                settings))
        {
            return true;
        }

        return IsTaskExecutor(entity, access.UserId)
            && settings.ExecutorCompletionAllowedUserIds.Contains(access.UserId);
    }

    private static bool CanDeleteTask(
        TaskJournalItem entity,
        TaskAccess access,
        TaskJournalSettingsDto settings)
        => CanFullyModifyTask(
            entity,
            access,
            access.Permission?.CanDelete == true,
            access.Permission?.CanDeleteOthers == true,
            settings);

    private async Task<TaskCompletionRouteDto> GetActiveApprovalRouteAsync(
        TaskJournalItem task, TaskAccess access, CancellationToken ct)
    {
        // Required describes a new submission. An active queue only exposes its current stage.
        var pending = GetPendingTaskApprover(task);
        var reviewer = pending?.UserId is int id && !IsTaskExecutor(task, id)
            ? await FindCompletionReviewerAsync(id, ct) : null;
        if (reviewer is not null)
            return new(false, reviewer.DisplayName, "manual", false, null, Active: true, ReviewerUserId: reviewer.UserId);
        var canReturn = access.IsAdmin && await _db.Users.AsNoTracking()
            .AnyAsync(user => user.Id == access.UserId && user.IsApproved && user.IsActive, ct);
        var issue = pending is null ? "В очереди нет ожидающего согласующего." : "Текущий согласующий не может принять решение.";
        return new(false, null, null, false,
            issue + (canReturn
                ? " Верните задачу в работу, исправьте состав согласующих и повторно отправьте результат. Файлы и результат сохранятся."
                : " Обратитесь к администратору для исправления маршрута."),
            Active: true, BlockedParticipantId: pending?.Id, CanReturnForCorrection: canReturn);
    }

    private async Task<string?> ManualQueueErrorAsync(IEnumerable<int?> steps, IEnumerable<int> executorIds,
        Dictionary<int, TaskParticipantDraft?> reviewers, CancellationToken ct)
    {
        var ids = steps.ToArray();
        if (ids.OfType<int>().Intersect(executorIds).Any())
            return "Согласующий не может одновременно быть исполнителем задачи. Выберите другого сотрудника.";
        await LoadCompletionReviewersAsync(ids, reviewers, ct);
        return ids.All(id => id.HasValue && reviewers[id.Value] is not null) ? null : UnavailableManualReviewerMessage;
    }

    private async Task LoadCompletionReviewersAsync(IEnumerable<int?> ids,
        Dictionary<int, TaskParticipantDraft?> reviewers, CancellationToken ct)
    {
        var missing = ids.OfType<int>().Distinct().Where(id => !reviewers.ContainsKey(id)).ToArray();
        if (missing.Length == 0) return;
        var rows = await _db.Users.AsNoTracking()
            .Where(user => missing.Contains(user.Id) && user.IsActive && user.IsApproved)
            .Select(user => new
            {
                user.Id,
                user.FullName,
                user.Email,
                RoleName = user.Role != null ? user.Role.Name : "",
                CanView = _db.RolePermissions.Any(grant => grant.RoleId == user.RoleId
                    && grant.Section == RolePermissionCatalog.Tasks && grant.CanView),
            }).ToListAsync(ct);
        foreach (var id in missing) reviewers[id] = null;
        foreach (var row in rows)
        {
            if (!row.CanView && !string.Equals(row.RoleName, "admin", StringComparison.OrdinalIgnoreCase)) continue;
            reviewers[row.Id] = new TaskParticipantDraft(row.Id, BuildUserDisplayName(row.FullName, row.Email),
                row.Email, "approver", 0, "pending", null);
        }
    }

    private async Task<TaskParticipantDraft?> FindCompletionReviewerAsync(int userId, CancellationToken ct)
    {
        var reviewers = new Dictionary<int, TaskParticipantDraft?>();
        await LoadCompletionReviewersAsync([userId], reviewers, ct);
        return reviewers[userId];
    }

    private const string CompletionApprovalRequiredMessage = "Для завершения задачи отправьте результат на согласование.";
    private const string CompletionApprovalReviewerUnavailableMessage = "Для задачи нужен согласующий, который не является исполнителем или отправителем результата. Если вы отправляете за исполнителя, попросите его отправить результат самостоятельно. Администратор может назначить резервного согласующего в настройках журнала задач.";

    private static string ReadCompletionApprovalMode(IReadOnlyDictionary<string, string> settings)
        => TaskCompletionApprovalPolicy.ReadMode(settings);

    private Task<TaskCompletionApprovalPolicy> GetCompletionApprovalPolicyAsync(CancellationToken ct)
        => TaskCompletionApprovalPolicy.ReadAsync(_db, ct);

    private static bool IsCompletionApprovalRequired(TaskJournalSettingsDto settings, IEnumerable<int> assigneeIds)
        => settings.CompletionApprovalMode == "all"
            || (settings.CompletionApprovalMode == "selected" && assigneeIds.Any(settings.CompletionApprovalRequiredUserIds.Contains));

    private async Task<TaskJournalSettingsDto> SettingsForViewerAsync(TaskJournalSettingsDto settings, TaskAccess access, CancellationToken ct)
    {
        settings.CompletionApprovalRequiredForCurrentUser = IsCompletionApprovalRequired(settings, [access.UserId]);
        settings.CanCompleteWithoutApproval = CanUseCompletionException(access, settings);
        var deadlinePolicy = CreateDeadlinePolicy(settings);
        settings.ExecutorDeadlineRestrictionApplies = deadlinePolicy.AppliesTo(access.UserId);
        var deadlineExceptions = access.IsAdmin
            ? await deadlinePolicy.GetJournalExceptionsAsync(_db, access.UserId, ct) : default;
        settings.CanDirectlyMoveSelfAssignedDeadline = deadlineExceptions.SelfAssigned;
        settings.CanDirectlyMoveOtherAuthorDeadline = deadlineExceptions.OtherAuthor;
        if (!access.IsAdmin)
        {
            settings.CompletionApprovalRequiredUserIds = [];
            settings.CompletionApprovalBackupUserId = null;
            settings.DeadlineChangeRestrictionMode = null;
            settings.DeadlineChangeRestrictedUserIds = null;
            settings.DeadlineChangeReviewerUserId = null;
            settings.DeadlineChangeAdminExceptionRoleIds = null;
            settings.DeadlineChangeAdminOtherAuthorRoleIds = null;
            settings.OverdueEscalation = null;
            settings.ObserverManagerRoleIds = null;
        }
        return settings;
    }

    private static bool CompletionApprovalPreventsStatusChange(
        TaskJournalItem? task, string nextStatus, bool requiresApproval)
    {
        if (!requiresApproval || task?.Status == nextStatus) return false;
        if (task?.Status == "approved" && nextStatus == "onApproval") return true;
        if (nextStatus is "approved" or "overdueApproval") return true;
        if (IsApprovalActiveStatus(task?.Status) && nextStatus is "new" or "waiting" or "inProgress" or "revision")
            return true;
        if (nextStatus != "done") return false;

        return task?.Status != "approved" || !task.Participants.Any(item => item.UserId.HasValue
            && item.Role == "approver" && item.ApprovalStatus == "approved" && item.RespondedAt.HasValue
            && !IsTaskExecutor(task, item.UserId.Value));
    }

    private static IEnumerable<int> CompletionAssigneeIds(TaskJournalItem task)
        => task.Participants.Where(item => item.Role == "assignee" && item.UserId.HasValue)
            .Select(item => item.UserId!.Value).Concat(task.AssigneeUserId.HasValue ? [task.AssigneeUserId.Value] : []);

    private static IEnumerable<int> CompletionAssigneeIds(TaskParticipantsResolution participants)
        => participants.Items.Where(item => item.Role == "assignee" && item.UserId.HasValue)
            .Select(item => item.UserId!.Value).Concat(participants.PrimaryAssigneeUserId.HasValue ? [participants.PrimaryAssigneeUserId.Value] : []);

    private const string UnavailableManualReviewerMessage =
        "Один из согласующих в карточке недоступен. Замените его в участниках задачи или обратитесь к администратору.";

    private static TaskJournalParticipant[] OrderedApprovalSteps(TaskJournalItem task)
        => task.Participants.Where(item => item.Role == "approver").OrderBy(item => item.SortOrder).ThenBy(item => item.Id).ToArray();

    private static HashSet<int> CompletedRevisionSteps(IEnumerable<TaskJournalParticipant> steps)
    {
        if (!steps.Any(item => item.ApprovalStatus == "revisionRequested")) return [];
        return steps.Where(item => item.UserId.HasValue && item.ApprovalStatus == "approved" && item.RespondedAt.HasValue)
            .Select(item => item.UserId!.Value).ToHashSet();
    }

    private Task<CompletionApprovalRoute?> ResolveExistingApprovalRouteAsync(
        TaskJournalItem task, IEnumerable<int> assigneeIds, TaskAccess access, TaskJournalSettingsDto settings,
        Dictionary<int, TaskParticipantDraft?> reviewers, CancellationToken ct, bool changingExecutor = false,
        int? nextAuthorId = null)
    {
        var steps = OrderedApprovalSteps(task);
        var authorId = nextAuthorId ?? task.AuthorUserId;
        return ResolveCompletionApprovalRouteAsync(authorId, assigneeIds, access, settings, reviewers,
            steps.Select(step => step.UserId), changingExecutor || authorId != task.AuthorUserId ? [] : CompletedRevisionSteps(steps), ct);
    }

    private async Task<CompletionApprovalRoute?> ResolveCompletionApprovalRouteAsync(
        int? authorUserId, IEnumerable<int> assigneeIds, TaskAccess access, TaskJournalSettingsDto settings,
        Dictionary<int, TaskParticipantDraft?> reviewers, IEnumerable<int?> manualSteps, HashSet<int> completed, CancellationToken ct)
    {
        var excluded = assigneeIds.Append(access.UserId).ToHashSet();
        var author = (Id: authorUserId, Source: "author");
        var manager = (Id: settings.CompletionApprovalReviewerUserId, Source: "manager");
        var backup = (Id: settings.CompletionApprovalBackupUserId, Source: "backup");
        (int? Id, string Source)[] candidates = settings.CompletionApprovalOrder switch
        {
            "managerFirst" => [manager, author, backup],
            "managerOnly" => [manager, backup],
            _ => [author, manager, backup],
        };
        var stages = manualSteps.Where(id => id is null || !excluded.Contains(id.Value)).ToList();
        await LoadCompletionReviewersAsync(candidates.Select(c => c.Id).Concat(stages), reviewers, ct);
        foreach (var (candidate, source) in candidates)
        {
            if (candidate is not int id || excluded.Contains(id) || reviewers[id] is not { } reviewer) continue;
            var requiredFirst = settings.CompletionApprovalStageOrder == "requiredFirst";
            PlaceRequiredReviewer(stages, id, step => step, requiredFirst);
            if (settings.CompletionApprovalOnRevision == "restart") completed.Clear();
            var pending = stages.Where(step => !step.HasValue || !completed.Contains(step.Value)).ToArray();
            if (pending.Length == 0)
            {
                // The returned step may itself have been removed or excluded.
                completed.Clear();
                pending = stages.ToArray();
            }
            if (pending.Any(step => step is null || reviewers[step.Value] is null))
                return new(reviewer, excluded, source, null, completed, UnavailableManualReviewerMessage);
            var first = pending[0]!.Value;
            return new(reviewer, excluded, first == id ? source : "manual", reviewers[first], completed, null, requiredFirst);
        }

        return null;
    }

    // Keep the saved participant (and its decision) when moving an existing stage.
    private static bool PlaceRequiredReviewer<T>(List<T> stages, T required, Func<T, int?> identify, bool requiredFirst)
    {
        var id = identify(required);
        var index = stages.FindIndex(item => identify(item) == id);
        if (index >= 0)
        {
            if (!requiredFirst || index == 0) return false;
            required = stages[index];
            stages.RemoveAt(index);
        }
        stages.Insert(0, required);
        return index < 0;
    }

    private async Task<(TaskParticipantsResolution Participants, bool Added)> PrepareApprovalParticipantsAsync(
        TaskParticipantsResolution participants, int? authorUserId, string nextStatus,
        bool requiresApproval, TaskAccess access, TaskJournalSettingsDto settings, CancellationToken ct,
        IEnumerable<int>? previousAssigneeIds = null, TaskJournalItem? previous = null)
    {
        if (!IsApprovalActiveStatus(nextStatus)) return (participants, false);
        if (!requiresApproval)
        {
            var (queue, autoAdded) = await AddAuthorAsApproverIfMissingAsync(participants, authorUserId, nextStatus, ct);
            if (await ManualQueueErrorAsync(queue.Items.Where(item => item.Role == "approver").Select(item => item.UserId),
                CompletionAssigneeIds(queue), new(), ct) is { } queueError)
                return (TaskParticipantsResolution.Invalid(queueError), false);
            return (queue, autoAdded);
        }

        var manual = participants.Items.Where(item => item.Role == "approver").OrderBy(item => item.SortOrder).ToArray();
        var saved = previous is null ? [] : OrderedApprovalSteps(previous);
        var unchanged = previous is not null && previous.AuthorUserId == authorUserId
            && CompletionAssigneeIds(previous).ToHashSet().SetEquals(CompletionAssigneeIds(participants))
            && saved.Select(step => step.UserId).SequenceEqual(manual.Select(step => step.UserId));
        var route = await ResolveCompletionApprovalRouteAsync(
            authorUserId, CompletionAssigneeIds(participants).Concat(previousAssigneeIds ?? []), access, settings, new(),
            manual.Select(item => item.UserId), unchanged ? CompletedRevisionSteps(saved) : [], ct);
        if (route is null) return (TaskParticipantsResolution.Invalid(CompletionApprovalReviewerUnavailableMessage), false);
        if (route.Error is not null) return (TaskParticipantsResolution.Invalid(route.Error), false);

        var otherParticipants = participants.Items.Where(item => item.Role != "approver");
        var approvers = participants.Items.Where(item => item.Role == "approver" && item.UserId.HasValue
            && !route.ExcludedUserIds.Contains(item.UserId.Value)).OrderBy(item => item.SortOrder).ToList();
        var added = PlaceRequiredReviewer(approvers, route.Reviewer, item => item.UserId, route.RequiredFirst);
        return (participants with
        {
            Items = otherParticipants.Concat(approvers.Select((item, position) =>
                route.Completed.Contains(item.UserId!.Value)
                    ? item with { SortOrder = position }
                    : item with { SortOrder = position, ApprovalStatus = "pending", Resolution = null, RespondedAt = null })).ToArray(),
        }, added);
    }

    private bool ApplyCompletionApprovalRoute(TaskJournalItem entity, CompletionApprovalRoute route)
    {
        foreach (var participant in entity.Participants.Where(item => item.Role == "approver"
            && (!item.UserId.HasValue || route.ExcludedUserIds.Contains(item.UserId.Value))).ToArray())
        {
            _db.TaskJournalParticipants.Remove(participant);
            entity.Participants.Remove(participant);
        }

        var approvers = entity.Participants.Where(item => item.Role == "approver")
            .OrderBy(item => item.SortOrder).ThenBy(item => item.Id).ToList();
        foreach (var stage in approvers.Where(item => item.ApprovalStatus == "approved" && !route.Completed.Contains(item.UserId!.Value)))
        {
            stage.ApprovalStatus = "pending";
            stage.Resolution = null;
            stage.RespondedAt = null;
            stage.UpdatedAt = DateTime.UtcNow;
        }
        var reviewer = ToParticipantEntity(route.Reviewer);
        var added = PlaceRequiredReviewer(approvers, reviewer, item => item.UserId, route.RequiredFirst);
        if (added) entity.Participants.Add(reviewer);
        for (var index = 0; index < approvers.Count; index++)
            approvers[index].SortOrder = index;
        return added;
    }

    private static bool IsCompletionStatus(string? status)
        => string.Equals(status, "done", StringComparison.OrdinalIgnoreCase)
           || string.Equals(status, "onApproval", StringComparison.OrdinalIgnoreCase);

    private static bool CanExecutorSubmitTaskForApproval(TaskJournalItem entity, int userId)
        => IsTaskExecutor(entity, userId)
           && !string.Equals(entity.Status, "done", StringComparison.OrdinalIgnoreCase)
           && !string.Equals(entity.Status, "cancelled", StringComparison.OrdinalIgnoreCase)
           && !string.Equals(entity.Status, "approved", StringComparison.OrdinalIgnoreCase)
           && !IsApprovalActiveStatus(entity.Status);

    private async Task<(TaskParticipantsResolution Participants, bool Added)> AddAuthorAsApproverIfMissingAsync(
        TaskParticipantsResolution participants,
        int? authorUserId,
        string nextStatus,
        CancellationToken ct)
    {
        var authorApprover = await ResolveAuthorApproverIfMissingAsync(
            authorUserId,
            nextStatus,
            participants.Items.Any(participant =>
                string.Equals(participant.Role, "approver", StringComparison.OrdinalIgnoreCase)),
            ct);
        if (authorApprover is null)
        {
            return (participants, false);
        }

        var items = participants.Items.ToList();
        items.Add(authorApprover with
        {
            SortOrder = items.Count == 0
                ? 0
                : items.Max(participant => participant.SortOrder) + 1,
        });
        return (TaskParticipantsResolution.Valid(
            participants.PrimaryAssigneeUserId,
            participants.PrimaryAssigneeName,
            items), true);
    }

    private async Task<bool> AddAuthorAsApproverIfMissingAsync(
        TaskJournalItem entity,
        string nextStatus,
        CancellationToken ct)
    {
        var authorApprover = await ResolveAuthorApproverIfMissingAsync(
            entity.AuthorUserId,
            nextStatus,
            entity.Participants.Any(participant =>
                string.Equals(participant.Role, "approver", StringComparison.OrdinalIgnoreCase)),
            ct);
        if (authorApprover is null)
        {
            return false;
        }

        entity.Participants.Add(new TaskJournalParticipant
        {
            UserId = authorApprover.UserId,
            Role = authorApprover.Role,
            DisplayName = authorApprover.DisplayName,
            Email = authorApprover.Email,
            SortOrder = entity.Participants.Count == 0
                ? 0
                : entity.Participants.Max(participant => participant.SortOrder) + 1,
            ApprovalStatus = authorApprover.ApprovalStatus,
            CreatedAt = DateTime.UtcNow,
            UpdatedAt = DateTime.UtcNow,
        });
        return true;
    }

    private async Task<TaskParticipantDraft?> ResolveAuthorApproverIfMissingAsync(
        int? authorUserId,
        string nextStatus,
        bool hasApprover,
        CancellationToken ct)
    {
        if (!string.Equals(nextStatus, "onApproval", StringComparison.OrdinalIgnoreCase)
            || hasApprover
            || !authorUserId.HasValue)
        {
            return null;
        }

        var author = await _db.Users
            .AsNoTracking()
            .Where(user => user.Id == authorUserId.Value && user.IsActive && user.IsApproved)
            .Select(user => new
            {
                user.Id,
                user.FullName,
                user.Email,
            })
            .SingleOrDefaultAsync(ct);
        if (author is null)
        {
            return null;
        }

        return new TaskParticipantDraft(
            author.Id,
            string.IsNullOrWhiteSpace(author.FullName) ? author.Email : author.FullName.Trim(),
            author.Email,
            "approver",
            0,
            "pending",
            null);
    }

    private static bool CanUpdateTaskStatus(
        TaskJournalItem entity,
        TaskAccess access,
        TaskJournalSettingsDto settings,
        string nextStatus)
    {
        if (access.IsAdmin)
        {
            return true;
        }

        var isCompletionAction = IsCompletionStatus(nextStatus);
        if (!IsTaskOwnedByUser(entity, access.UserId))
        {
            return isCompletionAction
                ? access.Permission?.CanCompleteOthers == true
                : access.Permission?.CanEditOthers == true;
        }

        if (string.Equals(nextStatus, "onApproval", StringComparison.OrdinalIgnoreCase)
            && CanExecutorSubmitTaskForApproval(entity, access.UserId))
        {
            return true;
        }

        if (CanFullyModifyTask(
                entity,
                access,
                access.Permission?.CanEdit == true,
                access.Permission?.CanEditOthers == true,
                settings))
        {
            return true;
        }

        if (isCompletionAction && IsTaskExecutor(entity, access.UserId) && !IsTaskAuthor(entity, access.UserId))
        {
            return settings.ExecutorCompletionAllowedUserIds.Contains(access.UserId);
        }

        // A comment permission is not a general status-edit permission. A restricted
        // executor may accept an open task, but approval decisions and cancellation
        // must remain behind their dedicated actions or full edit permission.
        return IsTaskExecutor(entity, access.UserId)
            && string.Equals(nextStatus, "inProgress", StringComparison.OrdinalIgnoreCase)
            && (string.Equals(entity.Status, "new", StringComparison.OrdinalIgnoreCase)
                || string.Equals(entity.Status, "waiting", StringComparison.OrdinalIgnoreCase)
                || string.Equals(entity.Status, "revision", StringComparison.OrdinalIgnoreCase)
                || string.Equals(entity.Status, "inProgress", StringComparison.OrdinalIgnoreCase));
    }

    private static bool CanUploadTaskFile(
        TaskJournalItem entity,
        TaskAccess access,
        TaskJournalSettingsDto settings)
    {
        if (!ShouldRestrictExecutorFullEdit(entity, access, settings))
        {
            return true;
        }

        return IsTaskExecutor(entity, access.UserId);
    }

    /// <summary>
    /// Возврат согласующим создаёт обязательный обратный путь: назначенный исполнитель
    /// может повторно сдать исправленный результат, даже если ему запрещено самостоятельно
    /// завершать остальные задачи. Одобренные ранее шаги очереди при этом сохраняются.
    /// </summary>
    private static bool CanExecutorResubmitReturnedTask(TaskJournalItem entity, int userId)
        => IsTaskExecutor(entity, userId)
           && (string.Equals(entity.Status, "revision", StringComparison.OrdinalIgnoreCase)
               || string.Equals(entity.Status, "inProgress", StringComparison.OrdinalIgnoreCase)
               || string.Equals(entity.Status, "waiting", StringComparison.OrdinalIgnoreCase))
           && entity.Participants.Any(participant =>
               string.Equals(participant.Role, "approver", StringComparison.OrdinalIgnoreCase)
               && string.Equals(participant.ApprovalStatus, "revisionRequested", StringComparison.OrdinalIgnoreCase));

    private async Task<bool> CanUseCompletionExceptionForTaskAsync(
        TaskJournalItem task, TaskAccess access, TaskJournalSettingsDto settings, CancellationToken ct)
        => CanUseCompletionException(access, settings) && !IsTaskExecutor(task, access.UserId)
           && CompletionAssigneeIds(task).Any()
           && await _db.Users.AsNoTracking().AnyAsync(user => user.Id == access.UserId && user.IsActive && user.IsApproved, ct);

    private static bool CanUseCompletionException(TaskAccess access, TaskJournalSettingsDto settings)
        => access.IsAdmin
           && access.Permission?.CanCompleteOthers == true
           && settings.AllowAdminCompleteAnyTask;

    private static bool CanPostTaskComment(TaskJournalItem entity, TaskAccess access)
        => CanPostTaskComment(entity, access.Visibility, access.Permission?.CanEdit == true);

    private static bool CanPostTaskComment(TaskJournalItem entity, DataVisibilityAccess visibility, bool canEdit)
        => TaskCollaborationPermission.CanContribute(visibility, canEdit,
            entity.AuthorUserId == visibility.UserId, entity.AssigneeUserId == visibility.UserId,
            entity.Participants.Any(participant => participant.UserId == visibility.UserId
                && !string.Equals(participant.Role, "observer", StringComparison.OrdinalIgnoreCase)));

    private bool ReplacePrimaryAssignee(TaskJournalItem entity, User assignee, DateTime nowUtc)
    {
        var displayName = BuildUserDisplayName(assignee.FullName, assignee.Email);
        var currentAssignees = entity.Participants
            .Where(participant => string.Equals(participant.Role, "assignee", StringComparison.OrdinalIgnoreCase))
            .ToList();
        var alreadySame =
            entity.AssigneeUserId == assignee.Id &&
            string.Equals(entity.AssigneeName, displayName, StringComparison.Ordinal) &&
            currentAssignees.Count == 1 &&
            currentAssignees[0].UserId == assignee.Id &&
            string.Equals(currentAssignees[0].DisplayName, displayName, StringComparison.Ordinal);
        if (alreadySame)
        {
            return false;
        }

        if (currentAssignees.Count > 0)
        {
            _db.TaskJournalParticipants.RemoveRange(currentAssignees);
            foreach (var participant in currentAssignees)
            {
                entity.Participants.Remove(participant);
            }
        }

        entity.AssigneeUserId = assignee.Id;
        entity.AssigneeName = displayName;
        entity.Participants.Add(new TaskJournalParticipant
        {
            UserId = assignee.Id,
            Role = "assignee",
            DisplayName = displayName,
            Email = assignee.Email,
            SortOrder = 0,
            ApprovalStatus = "pending",
            CreatedAt = nowUtc,
            UpdatedAt = nowUtc,
        });

        return true;
    }

    private static bool ApplyTaskControlState(TaskJournalItem entity, bool isUnderControl, TaskAccess access)
    {
        if (entity.IsUnderControl == isUnderControl)
        {
            return false;
        }

        entity.IsUnderControl = isUnderControl;
        if (isUnderControl)
        {
            entity.ControlMarkedAt = DateTime.UtcNow;
            entity.ControlMarkedByUserId = access.UserId;
            entity.ControlMarkedByUserName = access.DisplayName;
        }
        else
        {
            entity.ControlMarkedAt = null;
            entity.ControlMarkedByUserId = null;
            entity.ControlMarkedByUserName = string.Empty;
        }

        return true;
    }

    private async Task<bool> EnsureTaskObserverAsync(TaskJournalItem entity, int userId, CancellationToken ct)
    {
        if (entity.Participants.Any(participant => participant.UserId == userId && participant.Role == "observer")
            || !(await TaskObserverAccess.EligibleAsync(_db, TaskObserverAccess.ScopeOf(entity), [userId], ct)).Contains(userId))
        {
            return false;
        }

        var user = await _db.Users.AsNoTracking().FirstOrDefaultAsync(item => item.Id == userId, ct);
        if (user is null)
        {
            return false;
        }

        var now = DateTime.UtcNow;
        entity.Participants.Add(new TaskJournalParticipant
        {
            UserId = user.Id,
            Role = "observer",
            IsObserverSubscription = true,
            DisplayName = BuildUserDisplayName(user.FullName, user.Email),
            Email = user.Email,
            SortOrder = entity.Participants.Count,
            ApprovalStatus = "pending",
            CreatedAt = now,
            UpdatedAt = now,
        });

        return true;
    }

    private static IReadOnlyList<string> BuildTaskChangeLabels(
        TaskJournalItem entity,
        UpsertTaskJournalItemRequest request,
        TaskClientBinding binding,
        TaskParticipantsResolution participants,
        string nextStatus,
        int nextDuration,
        string tagsJson)
    {
        var changes = new List<string>();

        var nextObjectName = BuildObjectName(binding.OwnerName, binding.ClientCaseTitle);
        AddIfChanged(changes, "Клиент/дело", entity.ObjectName, nextObjectName);
        AddIfChanged(changes, "Наименование", entity.Title, request.Title.Trim());
        AddIfChanged(changes, "Описание", NormalizeOptional(entity.Description), NormalizeOptional(request.Description));
        AddIfChanged(changes, "Исполнитель", entity.AssigneeName, participants.PrimaryAssigneeName);
        if (entity.IsUnderControl != request.IsUnderControl)
        {
            changes.Add(request.IsUnderControl ? "контроль: включен" : "контроль: выключен");
        }
        var nextDueAt = NormalizeUtcInstant(request.DueAt);
        if (entity.DueAt != nextDueAt)
        {
            changes.Add($"Срок: {FormatHistoryDateTime(entity.DueAt)} -> {FormatHistoryDateTime(nextDueAt)}");
        }
        var nextApprovalDueAt = NormalizeApprovalDueAt(request.ApprovalDueAt);
        if (entity.ApprovalDueAt != nextApprovalDueAt)
        {
            changes.Add($"Срок согласования: {FormatOptionalDateTime(entity.ApprovalDueAt)} -> {FormatOptionalDateTime(nextApprovalDueAt)}");
        }
        if (entity.PlannedDurationMinutes != nextDuration)
        {
            changes.Add($"Длительность: {FormatDurationMinutes(entity.PlannedDurationMinutes)} -> {FormatDurationMinutes(nextDuration)}");
        }

        AddIfChanged(changes, "Тип", TaskTypeLabel(entity.Type), TaskTypeLabel(NormalizeEnumValue(request.Type, AllowedTypes, "task")));
        AddIfChanged(changes, "Приоритет", TaskPriorityLabel(entity.Priority), TaskPriorityLabel(NormalizeEnumValue(request.Priority, AllowedPriorities, "normal")));
        AddIfChanged(changes, "Статус", TaskStatusLabel(entity.Status), TaskStatusLabel(nextStatus));
        AddIfChanged(changes, "Результат", NormalizeOptional(entity.Result), NormalizeOptional(request.Result));
        var currentReminders = DeserializeList(entity.RemindersJson);
        var nextReminders = DeserializeList(SerializeTaskReminders(request.Reminders, entity.RemindersJson));
        if (!SameStringSet(currentReminders, nextReminders))
        {
            changes.Add($"Напоминания: {FormatReminderList(currentReminders)} -> {FormatReminderList(nextReminders)}");
        }

        var currentChannels = DeserializeList(entity.ChannelsJson);
        var nextChannels = SerializeListForCompare(request.Channels, AllowedChannels, ["inApp"]);
        if (!SameStringSet(currentChannels, nextChannels))
        {
            changes.Add($"Каналы уведомлений: {FormatChannelList(currentChannels)} -> {FormatChannelList(nextChannels)}");
        }

        var currentTags = DeserializeList(entity.TagsJson);
        var nextTags = DeserializeList(tagsJson);
        if (!SameStringSet(currentTags, nextTags))
        {
            changes.Add($"Теги: {FormatStringList(currentTags)} -> {FormatStringList(nextTags)}");
        }

        if (!SameParticipants(entity.Participants, participants.Items))
        {
            changes.Add("Участники: список обновлен");
        }

        AddIfChanged(changes, "Оплата исполнителю", FormatYesNo(entity.ContractorPaymentEnabled), FormatYesNo(request.ContractorPaymentEnabled));
        AddIfChanged(changes, "Сумма оплаты исполнителю", FormatMoney(NormalizeMoneyAmount(entity.ContractorPaymentAmount)), FormatMoney(NormalizeMoneyAmount(request.ContractorPaymentAmount)));
        AddIfChanged(changes, "Дата оплаты исполнителю", FormatOptionalDate(NormalizeDateOnly(entity.ContractorPaymentDueDate)), FormatOptionalDate(NormalizeDateOnly(request.ContractorPaymentDueDate)));
        AddIfChanged(changes, "Оплата по результату", FormatYesNo(entity.ContractorPaymentOnResult), FormatYesNo(request.ContractorPaymentOnResult));
        AddIfChanged(changes, "Срок оплаты по результату", FormatOptionalNumber(entity.ContractorPaymentResultDelayDays), FormatOptionalNumber(NormalizeContractorPaymentResultDelayDays(request.ContractorPaymentResultDelayDays)));

        var currentRecurrence = FormatRecurrence(entity);
        var nextRecurrence = FormatRecurrence(request);
        AddIfChanged(changes, "Повторение", currentRecurrence, nextRecurrence);

        return changes;
    }

    private static string FormatRecurrence(TaskJournalItem entity)
        => entity.RecurrenceEnabled
            ? FormatRecurrence(
                entity.RecurrenceFrequency,
                entity.RecurrenceInterval,
                entity.RecurrenceDayOfWeek,
                entity.RecurrenceDayOfMonth,
                entity.RecurrenceMonth,
                entity.RecurrenceTimeMinutes,
                entity.RecurrenceSkipWeekends,
                entity.RecurrenceTimeZoneId)
            : "выключено";

    private static string FormatRecurrence(UpsertTaskJournalItemRequest request)
        => request.RecurrenceEnabled
            ? FormatRecurrence(
                request.RecurrenceFrequency,
                request.RecurrenceInterval ?? 1,
                request.RecurrenceDayOfWeek,
                request.RecurrenceDayOfMonth,
                request.RecurrenceMonth,
                request.RecurrenceTimeMinutes ?? 9 * 60,
                request.RecurrenceSkipWeekends,
                request.RecurrenceTimeZoneId)
            : "выключено";

    private static string FormatRecurrence(
        string? frequency,
        int interval,
        int? dayOfWeek,
        int? dayOfMonth,
        int? month,
        int? timeMinutes,
        bool skipWeekends,
        string? timeZoneId)
    {
        var normalizedFrequency = frequency?.Trim().ToLowerInvariant();
        var frequencyLabel = normalizedFrequency switch
        {
            "daily" => "ежедневно",
            "weekly" => "еженедельно",
            "monthly" => "ежемесячно",
            "yearly" => "ежегодно",
            _ => "по расписанию",
        };
        var details = new List<string> { frequencyLabel };
        if (interval > 1)
        {
            details.Add($"интервал {interval}");
        }
        if (normalizedFrequency == "weekly" && dayOfWeek.HasValue)
        {
            var weekDays = new[] { "воскресенье", "понедельник", "вторник", "среда", "четверг", "пятница", "суббота" };
            details.Add(weekDays[Math.Clamp(dayOfWeek.Value, 0, 6)]);
        }
        if ((normalizedFrequency == "monthly" || normalizedFrequency == "yearly") && dayOfMonth.HasValue)
        {
            details.Add($"число {dayOfMonth.Value}");
        }
        if (normalizedFrequency == "yearly" && month.HasValue)
        {
            details.Add($"месяц {month.Value}");
        }
        if (timeMinutes.HasValue)
        {
            details.Add($"время {timeMinutes.Value / 60:00}:{timeMinutes.Value % 60:00}");
        }
        if (skipWeekends)
        {
            details.Add("выходные переносятся на понедельник");
        }
        details.Add($"часовой пояс {timeZoneId?.Trim() ?? "UTC"}");
        return string.Join(", ", details);
    }

    private static void AddIfChanged<T>(ICollection<string> changes, string label, T current, T next)
    {
        if (!EqualityComparer<T>.Default.Equals(current, next))
        {
            changes.Add($"{label}: {FormatChangeValue(current)} -> {FormatChangeValue(next)}");
        }
    }

    private static bool IsPureTaskCompletionChange(IReadOnlyList<string> changes, string? comment)
        => string.IsNullOrWhiteSpace(comment) && changes.Count > 0
            && changes.All(change => change.StartsWith("Статус:", StringComparison.OrdinalIgnoreCase)
                || change.StartsWith("Результат:", StringComparison.OrdinalIgnoreCase));

    private static bool HasTaskAssigneeChange(IEnumerable<string> changes)
        => changes.Any(change =>
        {
            var normalized = change.Trim();
            return normalized.Equals("Исполнитель", StringComparison.OrdinalIgnoreCase)
                || normalized.StartsWith("Исполнитель:", StringComparison.OrdinalIgnoreCase);
        });

    private static string FormatChangeValue<T>(T value)
    {
        if (value is null)
        {
            return "не указано";
        }

        var text = value.ToString();
        return string.IsNullOrWhiteSpace(text) ? "не указано" : text.Trim();
    }

    private static string FormatOptionalDateTime(DateTime? value)
        => value.HasValue ? FormatHistoryDateTime(value.Value) : "не указано";

    private static string FormatOptionalDate(DateTime? value)
        => value.HasValue ? value.Value.ToString("dd.MM.yyyy") : "не указано";

    private static string FormatDurationMinutes(int minutes)
        => minutes <= 0 ? "не указано" : $"{minutes} мин.";

    private static string FormatMoney(decimal? value)
        => value.HasValue ? value.Value.ToString("N2", CultureInfo.GetCultureInfo("ru-RU")) + " ₽" : "не указано";

    private static string FormatOptionalNumber(int? value)
        => value.HasValue ? value.Value.ToString(CultureInfo.InvariantCulture) : "не указано";

    private static string FormatYesNo(bool value)
        => value ? "да" : "нет";

    private static string FormatStringList(IReadOnlyList<string> values)
        => values.Count == 0 ? "не указано" : string.Join(", ", values);

    private static string FormatReminderList(IReadOnlyList<string> values)
        => values.Count == 0 ? "выключены" : string.Join(", ", values.Select(TaskReminderLabel));

    private static string FormatChannelList(IReadOnlyList<string> values)
        => values.Count == 0 ? "не указано" : string.Join(", ", values.Select(TaskChannelLabel));

    private static IReadOnlyList<string> SerializeListForCompare(
        IEnumerable<string>? values,
        HashSet<string> allowedValues,
        IReadOnlyCollection<string> fallback)
        => DeserializeList(SerializeList(values, allowedValues, fallback));

    private static bool SameStringSet(IReadOnlyList<string> current, IReadOnlyList<string> next)
        => current
            .OrderBy(item => item, StringComparer.OrdinalIgnoreCase)
            .SequenceEqual(next.OrderBy(item => item, StringComparer.OrdinalIgnoreCase), StringComparer.OrdinalIgnoreCase);

    private static bool SameParticipants(IEnumerable<TaskJournalParticipant> current, IEnumerable<TaskParticipantDraft> next)
    {
        var currentKeys = current
            .Select(item => $"{item.Role}:{item.UserId}:{item.DisplayName}:{item.SortOrder}:{item.ApprovalStatus}")
            .OrderBy(item => item, StringComparer.OrdinalIgnoreCase)
            .ToList();
        var nextKeys = next
            .Select(item => $"{item.Role}:{item.UserId}:{item.DisplayName}:{item.SortOrder}:{item.ApprovalStatus}")
            .OrderBy(item => item, StringComparer.OrdinalIgnoreCase)
            .ToList();

        return currentKeys.SequenceEqual(nextKeys, StringComparer.OrdinalIgnoreCase);
    }

    private static string BuildApprovalHistoryText(string decision, string approverName, string? resolution, string? taskResult)
    {
        var text = string.Equals(decision, "approved", StringComparison.OrdinalIgnoreCase)
            ? $"Согласовано: {approverName}."
            : $"Возвращено на доработку: {approverName}.";

        if (!string.IsNullOrWhiteSpace(taskResult))
        {
            text = $"{text} Результат исполнителя: {taskResult.Trim()}";
        }

        return string.IsNullOrWhiteSpace(resolution)
            ? text
            : string.Equals(decision, "revisionRequested", StringComparison.OrdinalIgnoreCase)
                ? $"{text} Рецензия: {resolution}"
                : $"{text} Резолюция: {resolution}";
    }

    private static string BuildDeadlineChangeRequestText(
        TaskJournalItem entity,
        string executorName,
        DateTime requestedDueAt,
        string? reason)
    {
        var text = $"{executorName} запросил перенос срока задачи с {FormatHistoryDateTime(entity.DueAt)} на {FormatHistoryDateTime(requestedDueAt)}.";
        return string.IsNullOrWhiteSpace(reason)
            ? text
            : $"{text} Причина: {reason}";
    }

    private static string BuildDeadlineChangeApprovalText(
        string reviewerName,
        DateTime previousDueAt,
        DateTime approvedDueAt,
        string? decisionComment)
    {
        var text = $"{reviewerName} согласовал перенос срока задачи с {FormatHistoryDateTime(previousDueAt)} на {FormatHistoryDateTime(approvedDueAt)}.";
        return string.IsNullOrWhiteSpace(decisionComment)
            ? text
            : $"{text} Комментарий: {decisionComment}";
    }

    private static string BuildDeadlineChangeRejectionText(
        string reviewerName,
        DateTime requestedDueAt,
        string decisionComment)
        => $"{reviewerName} отказал в переносе срока задачи на {FormatHistoryDateTime(requestedDueAt)}. Причина: {decisionComment}";

    private static string FormatHistoryDateTime(DateTime value)
        => DateTime.SpecifyKind(value, DateTimeKind.Utc).ToString("dd.MM.yyyy HH:mm");

    private static string ClientCaseStatusLabel(ClientCaseStatus status)
        => status switch
        {
            ClientCaseStatus.Open => "Открыто",
            ClientCaseStatus.OnHold => "Приостановлено",
            ClientCaseStatus.Closed => "Закрыто",
            ClientCaseStatus.Lost => "Проиграно",
            _ => status.ToString(),
        };

    private static string TaskStatusLabel(string? status)
        => status switch
        {
            "new" => "Новая",
            "inProgress" => "В работе",
            "waiting" => "Ожидает",
            "onApproval" => "На согласовании",
            "approved" => "Согласовано",
            "revision" => "На доработке",
            "overdueApproval" => "Просрочено на согласовании",
            "done" => "Готово",
            "cancelled" => "Отменена",
            _ => status ?? "—",
        };

    private static string TaskTypeLabel(string? type)
        => type switch
        {
            "task" => "Задача",
            "budget" => "Бюджет",
            "contact" => "Связаться",
            "document" => "Документ",
            "reminder" => "Не забыть",
            "control" => "Контроль",
            "courtHearing" => "Суд. заседание",
            "meeting" => "Встреча",
            _ => type ?? "—",
        };

    private static string TaskPriorityLabel(string? priority)
        => priority switch
        {
            "low" => "Низкий",
            "normal" => "Обычный",
            "high" => "Высокий",
            "urgent" => "Срочно",
            _ => priority ?? "—",
        };

    private static string TaskReminderLabel(string? reminder)
        => reminder switch
        {
            "before15m" => "за 15 минут",
            "before1h" => "за 1 час",
            "before3h" => "за 3 часа",
            "before12h" => "за 12 часов",
            "before1d" => "за 1 день",
            "before3d" => "за 3 дня",
            "before7d" => "за 7 дней",
            "atDue" => "в срок задачи",
            "dailyOverdue" => "ежедневно после просрочки",
            _ => reminder ?? "—",
        };

    private static string TaskChannelLabel(string? channel)
        => channel switch
        {
            "inApp" => "в системе",
            "email" => "Email",
            "telegram" => "Telegram",
            _ => channel ?? "—",
        };

    private static int ParticipantRoleOrder(TaskJournalParticipant participant)
        => ParticipantRoleOrder(participant.Role);

    private static int ParticipantRoleOrder(string role)
        => role switch
        {
            "assignee" => 0,
            "approver" => 1,
            "observer" => 2,
            _ => 3,
        };

    private sealed record TaskAccess(
        int UserId,
        string DisplayName,
        bool IsAdmin,
        RolePermission? Permission,
        DataVisibilityAccess Visibility);

    private sealed record CompletionApprovalRoute(TaskParticipantDraft Reviewer, IReadOnlySet<int> ExcludedUserIds,
        string Source, TaskParticipantDraft? Next, IReadOnlySet<int> Completed, string? Error, bool RequiredFirst = false);

    private sealed record TaskParticipantDraft(
        int? UserId,
        string DisplayName,
        string Email,
        string Role,
        int SortOrder,
        string ApprovalStatus,
        string? Resolution,
        bool IsObserverSubscription = false,
        int? ObserverDepartmentId = null,
        DateTime? RespondedAt = null);

    private sealed record TaskParticipantsResolution(
        int? PrimaryAssigneeUserId,
        string PrimaryAssigneeName,
        IReadOnlyList<TaskParticipantDraft> Items,
        string? Error)
    {
        public static TaskParticipantsResolution Valid(int? primaryAssigneeUserId, string primaryAssigneeName, IReadOnlyList<TaskParticipantDraft> items)
            => new(primaryAssigneeUserId, primaryAssigneeName, items, null);

        public static TaskParticipantsResolution Invalid(string error)
            => new(null, string.Empty, Array.Empty<TaskParticipantDraft>(), error);
    }

    private sealed record TaskTemplateParticipantDraft(
        int? UserId,
        string DisplayName,
        string Email,
        string Role,
        int SortOrder);

    private sealed record TaskTemplateParticipantsResolution(
        IReadOnlyList<TaskTemplateParticipantDraft> Items,
        string? Error)
    {
        public static TaskTemplateParticipantsResolution Valid(IReadOnlyList<TaskTemplateParticipantDraft> items)
            => new(items, null);

        public static TaskTemplateParticipantsResolution Invalid(string error)
            => new(Array.Empty<TaskTemplateParticipantDraft>(), error);
    }

    private sealed record TaskClientBinding(
        int? ClientId,
        string ClientName,
        int? LegalEntityId,
        string LegalEntityName,
        int? ClientCaseId,
        string? ClientCaseTitle,
        string? Error)
    {
        public string OwnerName => !string.IsNullOrWhiteSpace(ClientName) ? ClientName : LegalEntityName;

        public static TaskClientBinding Valid(
            int? clientId,
            string clientName,
            int? legalEntityId,
            string legalEntityName,
            int? clientCaseId,
            string? clientCaseTitle)
            => new(clientId, clientName, legalEntityId, legalEntityName, clientCaseId, clientCaseTitle, null);

        public static TaskClientBinding Invalid(string error)
            => new(null, string.Empty, null, string.Empty, null, null, error);
    }

    private sealed record TaskBillingDecision(
        string Classification,
        int? ContractId,
        string? BillingMode,
        DateTime? DecisionAt,
        string? Error)
    {
        public static TaskBillingDecision Legacy()
            => new(TaskClientBillingClassification.Legacy, null, null, null, null);

        public static TaskBillingDecision Valid(string classification, int? contractId, string? billingMode)
            => new(classification, contractId, billingMode, DateTime.UtcNow, null);

        public static TaskBillingDecision Invalid(string error)
            => new(TaskClientBillingClassification.Legacy, null, null, null, error);
    }

    [HttpPost("{id:int}/approval-reassignment")]
    public async Task<ActionResult<TaskJournalItemDto>> ReassignApproval(
        int id, [FromBody] ReassignTaskApprovalRequest request, CancellationToken ct)
    {
        var access = await GetTaskAccessAsync(ct);
        if (access is null) return Unauthorized();
        if (!access.IsAdmin) return Forbid();
        var reason = NormalizeOptional(request.Reason);
        if (reason is null || reason.Length > 1000)
            return BadRequest(new { message = "Укажите причину смены согласующего от 1 до 1000 символов." });

        await using var lease = await TaskDeadlineRequestLease.TryAcquireAsync(_db, access.UserId, id, ct);
        if (lease is null) return StatusCode(423, new { message = "Задача или доступ сейчас изменяются. Повторите действие." });
        access = await GetTaskAccessAsync(ct);
        if (access?.IsAdmin != true || !await _db.Users.AsNoTracking()
            .AnyAsync(user => user.Id == access.UserId && user.IsApproved && user.IsActive, ct)) return Forbid();

        var task = await BuildVisibleTasksQuery(access).FirstOrDefaultAsync(item => item.Id == id, ct);
        if (task is null) return NotFound();
        var current = GetPendingTaskApprover(task);
        if (!IsApprovalActiveStatus(task.Status) || current is null || current.Id != request.ExpectedParticipantId
            || current.UserId != request.ExpectedReviewerId || current.ApprovalStatus != "pending" || current.RespondedAt.HasValue
            || !TryReadTaskVersion(request.ExpectedUpdatedAt, out var expected) || task.UpdatedAt?.Ticks != expected?.Ticks)
            return Conflict(new { message = "Этап согласования изменился. Обновите задачу перед заменой." });

        var nextId = request.NewReviewerId;
        if (nextId <= 0 || IsTaskExecutor(task, nextId) || task.Participants.Any(p => p.Role == "approver" && p.UserId == nextId))
            return BadRequest(new { message = "Выберите другого сотрудника вне списка исполнителей и текущей очереди согласования." });
        var reviewer = await FindCompletionReviewerAsync(nextId, ct);
        if (reviewer is null) return BadRequest(new { message = "Сотруднику недоступен журнал задач." });

        var formerId = current.UserId;
        var formerName = current.DisplayName;
        var now = DateTime.UtcNow;
        var updated = new DateTime(now.Ticks - now.Ticks % 10, DateTimeKind.Utc);
        current.UserId = nextId;
        current.DisplayName = reviewer.DisplayName;
        current.Email = reviewer.Email;
        current.UpdatedAt = updated;
        task.UpdatedAt = updated;
        // The stage ID survives the replacement. Invalidate undelivered requests to the old reviewer.
        task.StatusTransitionToken = Guid.NewGuid().ToString("N");
        var notification = new TaskStatusNotificationOutbox
        {
            TaskJournalItemId = task.Id,
            EventKey = $"task:{task.Id}:reassign:{Guid.NewGuid():N}",
            EventType = "approval",
            ApprovalParticipant = current,
            StatusTransitionToken = task.StatusTransitionToken,
            ActorUserId = access.UserId,
            ActorName = access.DisplayName,
            CreatedAt = updated,
        };
        _db.TaskStatusNotificationOutboxes.Add(notification);
        AddTaskHistory(task, access, $"Согласующий изменён с «{formerName}» на «{reviewer.DisplayName}». Причина: {reason}",
            new { kind = "approvalReassignment", actorUserId = access.UserId, participantId = current.Id, formerId, nextId, reason });
        var required = (await GetCompletionApprovalPolicyAsync(ct)).Requires(CompletionAssigneeIds(task));
        await _db.SaveChangesAsync(ct);
        await lease.CommitAsync(ct);
        await _realtimePublisher.PublishTaskJournalChangedAsync(ct);
        return Ok(Map(task, completionApprovalRequired: required));
    }
}

public class TaskJournalNotificationDto
{
    public string Id { get; set; } = string.Empty;
    public int TaskId { get; set; }
    public string Title { get; set; } = string.Empty;
    public string Description { get; set; } = string.Empty;
    public string Tone { get; set; } = "blue";
    public string DueAt { get; set; } = string.Empty;
}
