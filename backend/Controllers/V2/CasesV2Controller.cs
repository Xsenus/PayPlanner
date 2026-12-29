using PayPlanner.Api.Services.Cases;
using PayPlanner.Api.Services.Contracts;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.ModelBinding;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.ChangeTracking;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using System.Security.Cryptography;
using System.Security.Claims;
using System.Globalization;
using System.Net;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using PayPlanner.Api.Data;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Documents;
using static PayPlanner.Api.Services.Documents.CaseDocumentTemplateCatalog;
using PayPlanner.Api.Services.Invoices;
using PayPlanner.Api.Services.LegalIntegrations;
using PayPlanner.Api.Services.LegalIntegrations.Models;
using PayPlanner.Api.Services.Notifications;
using PayPlanner.Api.Services.Postal;
using PayPlanner.Api.Services.Storage;
using PayPlanner.Api.Services.Companies;
using PayPlanner.Api.Filters;

namespace PayPlanner.Api.Controllers.V2;

[ApiController]
[Route("api/v2/cases")]
[Authorize]
[DocumentSellerExceptionFilter]
public partial class CasesV2Controller : ControllerBase
{
    private const long MaxCaseDocumentBytes = 25 * 1024 * 1024;
    private const int MaxRegistryPageSize = 200;
    private const string InvalidResponsibleUserIdsMessage = "Выберите не более 500 сотрудников с корректными идентификаторами.";
    private const string InvalidRegistryDueRangeMessage = "Дата начала диапазона срока должна быть не позже даты окончания.";
    private const string RelatedPartySourceClient = "client";
    private const string RelatedPartySourceExternalContact = "externalContact";
    private const string RelatedPartySourceLegalEntity = "legalEntity";
    private const string CaseConversationPrefix = "Внутреннее сообщение:";
    private const string CaseConversationAttachmentsMarker = "Вложения:";
    private const string CaseConversationDocumentType = "Переписка";
    private const string CaseConversationDocumentStatus = "Прикреплен к сообщению";
    private const string CaseHistoryCommentPrefix = "Комментарий по делу:";
    private const string CaseHistoryAuthorMarker = "Автор:";
    private const int CaseDocumentTemplateHistoryObjectId = 4;
    private const string CaseProductionCalendarSettingKey = "cases.productionCalendar";
    private const string CaseInactivityAutomationEnabledSettingKey = "tasks.automation.caseControl.enabled";
    private const string CaseInactivityAutomationDaysSettingKey = "tasks.automation.caseControl.inactiveDays";
    private static readonly string[] ActiveTaskStatuses =
    [
        "new", "inProgress", "waiting", "onApproval", "approved", "revision", "overdueApproval"
    ];
    private static readonly HashSet<string> AllowedCasePriorities = new(StringComparer.OrdinalIgnoreCase)
    {
        "low",
        "normal",
        "high",
        "urgent",
    };
    private static readonly CaseDocumentTemplateTokenDefinition[] CaseDocumentTemplateTokens =
    [
        new("case.id", "Дело", "Внутренний ID дела."),
        new("case.title", "Дело", "Название дела."),
        new("case.number", "Дело", "Номер дела в CRM."),
        new("case.type", "Дело", "Тип дела."),
        new("case.stage", "Дело", "Стадия дела."),
        new("case.priority", "Дело", "Приоритет дела."),
        new("client.name", "Клиент", "Клиент, доверитель или связанное юридическое лицо дела."),
        new("responsible.name", "Команда", "Ответственный юрист или сотрудник."),
        new("court.name", "Суд", "Наименование суда."),
        new("court.caseNumber", "Суд", "Номер судебного дела."),
        new("claimant", "Участники", "Истец или заявитель."),
        new("defendant", "Участники", "Ответчик или должник."),
        new("thirdParties", "Участники", "Третьи лица."),
        new("representatives", "Участники", "Представители по делу."),
        new("judge.name", "Суд", "Судья."),
        new("nextHearingAt", "Сроки", "Дата и время ближайшего заседания."),
        new("claimFiledAt", "Сроки", "Дата подачи заявления."),
        new("courtRegisteredAt", "Сроки", "Дата регистрации заявления судом."),
        new("courtDecisionAt", "Сроки", "Дата судебного решения."),
        new("courtDecisionEffectiveAt", "Сроки", "Дата вступления решения в силу, указанная сотрудником."),
        new("executiveWritReceivedAt", "Сроки", "Дата получения исполнительного листа."),
        new("appealDeadlineAt", "Сроки", "Срок апелляции."),
        new("cassationDeadlineAt", "Сроки", "Срок кассации."),
        new("document.type", "Документ", "Тип формируемого документа."),
        new("today", "Системные", "Текущая дата в формате ДД.ММ.ГГГГ."),
        new("now", "Системные", "Текущая дата и время в формате ДД.ММ.ГГГГ ЧЧ:ММ."),
    ];
    private static readonly string[] DefaultCaseDocumentTypes =
    [
        "Иск",
        "Ходатайство",
        "Жалоба",
        "Возражение",
        "Судебный акт",
        "Сводка судебного события",
        "Доверенность",
        "Исполнительный лист",
        "Переписка",
        "Доказательство",
        "Договорной/финансовый документ",
        "Внутренний служебный файл",
    ];
    private static readonly string[] CourtInstanceOrder =
    [
        "first",
        "appeal",
        "cassation",
        "supreme",
    ];

    private readonly PaymentContext _db;
    private readonly ICaseDocumentStorage _caseDocumentStorage;
    private readonly IInvoiceDocumentPdfService? _pdfService;
    private readonly ISudrfCourtSyncService? _sudrfCourtSyncService;
    private readonly ICourtSyncProviderRegistry? _courtSyncProviderRegistry;
    private readonly IConfiguration _configuration;
    private readonly IOptionsMonitor<AppFeatureFlagsOptions>? _featureFlags;
    private readonly IOptions<PostalTrackingOptions>? _postalTracking;
    private readonly INotificationService? _notificationService;
    private readonly CourtSyncMetrics? _courtSyncMetrics;
    private readonly IExternalWorkOrderApprovalService? _externalWorkOrderApprovalService;
    private readonly IRealtimeNotificationPublisher _realtimePublisher;
    private readonly IProductStorageReader? _productStorageReader;
    private readonly IProductStorageDeletionService? _productStorageDeletion;
    private readonly IManagedCaseDocumentUploadService? _managedCaseUploads;
    private readonly ICaseDocumentUploadStatusReader? _caseUploadStatusReader;
    private readonly CaseDocumentUploadRetirementService _caseUploadRetirement;
    private readonly GeneratedFinancialDocumentPublication? _financialDocumentPublication;
    private Task<SectionAccessContext?>? _casesAccessTask;
    private Task<bool>? _canViewCaseFinanceTask;
    private Task<DataVisibilityAccess?>? _taskVisibilityTask;
    private Task<SectionAccessContext?>? _requestAccessTask;
    private CaseStatusClock? _caseStatusClock;

    public CasesV2Controller(
        PaymentContext db,
        IWebHostEnvironment? environment = null,
        ICaseDocumentStorage? caseDocumentStorage = null,
        ISudrfCourtSyncService? sudrfCourtSyncService = null,
        IInvoiceDocumentPdfService? pdfService = null,
        ICourtSyncProviderRegistry? courtSyncProviderRegistry = null,
        IConfiguration? configuration = null,
        IOptionsMonitor<AppFeatureFlagsOptions>? featureFlags = null,
        INotificationService? notificationService = null,
        CourtSyncMetrics? courtSyncMetrics = null,
        IExternalWorkOrderApprovalService? externalWorkOrderApprovalService = null,
        IRealtimeNotificationPublisher? realtimePublisher = null,
        IProductStorageReader? productStorageReader = null,
        IProductStorageDeletionService? productStorageDeletion = null,
        IManagedCaseDocumentUploadService? managedCaseUploads = null,
        ICaseDocumentUploadStatusReader? caseUploadStatusReader = null,
        CaseDocumentUploadRetirementService? caseUploadRetirement = null,
        GeneratedFinancialDocumentPublication? financialDocumentPublication = null,
        IOptions<PostalTrackingOptions>? postalTracking = null)
    {
        _db = db;
        _productStorageReader = productStorageReader;
        _productStorageDeletion = productStorageDeletion;
        _managedCaseUploads = managedCaseUploads;
        _caseUploadStatusReader = caseUploadStatusReader;
        _caseUploadRetirement = caseUploadRetirement ?? new CaseDocumentUploadRetirementService(db);
        _financialDocumentPublication = financialDocumentPublication;
        _caseDocumentStorage = caseDocumentStorage ?? new LocalCaseDocumentStorage(environment, configuration);
        _pdfService = pdfService;
        _sudrfCourtSyncService = sudrfCourtSyncService;
        _courtSyncProviderRegistry = courtSyncProviderRegistry;
        _configuration = configuration ?? new ConfigurationBuilder().Build();
        _featureFlags = featureFlags;
        _notificationService = notificationService;
        _postalTracking = postalTracking;
        _courtSyncMetrics = courtSyncMetrics;
        _externalWorkOrderApprovalService = externalWorkOrderApprovalService;
        _realtimePublisher = realtimePublisher ?? NoOpRealtimeNotificationPublisher.Instance;
    }

    /// <summary>
    /// Возвращает область видимости дел из единого снимка доступа текущего запроса.
    /// Повторные проверки действия и видимости не создают новые SQL-запросы.
    /// </summary>
    private async Task<DataVisibilityAccess?> ResolveCasesVisibilityAsync(CancellationToken ct)
        => (await ResolveCasesAccessAsync(ct))?.Visibility;

    private Task<SectionAccessContext?> ResolveCasesAccessAsync(CancellationToken ct)
        => _casesAccessTask ??= _db.ResolveSectionAccessAsync(User, RolePermissionCatalog.Cases, ct);

    private ActionResult MissingCasesVisibilityResult()
        => User.GetUserId().HasValue ? Forbid() : Unauthorized();

    private async Task<ActionResult?> RequireCasesPermissionAsync(
        Func<RolePermissionValues, bool> predicate,
        CancellationToken ct)
    {
        var access = await ResolveCasesAccessAsync(ct);
        return access?.Permission is { } permission && predicate(permission) ? null : Forbid();
    }

    private async Task<ActionResult?> RequireDocumentTemplateEditPermissionAsync(CancellationToken ct)
    {
        var userId = User.GetUserId();
        if (!userId.HasValue)
        {
            return Forbid();
        }

        var isAdmin = await _db.IsUserAdminAsync(userId.Value, ct);
        if (isAdmin)
        {
            return null;
        }

        var permission = await _db.GetUserSectionPermissionAsync(userId.Value, RolePermissionCatalog.Dictionaries, ct);
        return permission is not null && permission.CanEdit ? null : Forbid();
    }

    private async Task<ActionResult?> RequireSectionPermissionAsync(
        string section,
        Func<RolePermissionValues, bool> predicate,
        CancellationToken ct)
    {
        return await _db.HasUserSectionPermissionAsync(User, section, predicate, ct)
            ? null
            : Forbid();
    }

    /// <summary>
    /// Возвращает право просмотра финансов дела и сохраняет результат до конца HTTP-запроса.
    /// Это исключает повторное чтение одной роли при составлении нескольких блоков карточки.
    /// </summary>
    private Task<bool> CanViewCaseFinanceAsync(CancellationToken ct)
        => _canViewCaseFinanceTask ??= _db.HasUserSectionPermissionAsync(
            User,
            RolePermissionCatalog.Payments,
            static permission => permission.CanView,
            ct);

    private Task<DataVisibilityAccess?> ResolveTaskVisibilityAsync(CancellationToken ct)
        => _taskVisibilityTask ??= _db.ResolveDataVisibilityAsync(User, RolePermissionCatalog.Tasks, ct);

    private async Task<bool> CanViewAllCaseTasksAsync(CancellationToken ct)
    {
        var access = await ResolveTaskVisibilityAsync(ct);
        if (access?.IsAdmin == true) return true;
        if (access?.SeesAll != true) return false;
        var requestAccess = await (_requestAccessTask ??= _db.ResolveSectionAccessAsync(User, RolePermissionCatalog.Requests, ct, requireApprovedUser: true));
        return requestAccess?.Visibility.SeesAll == true;
    }

    private async Task<bool> CanRevealCaseSensitiveDataAsync(CancellationToken ct)
    {
        // Право Cases уже подтверждено и закэшировано перед загрузкой карточки.
        // Повторные запросы к Users и RolePermissions здесь не нужны.
        var access = await ResolveCasesAccessAsync(ct);
        return access?.Permission?.CanEdit == true;
    }

    private static void HideCaseSensitiveData(ClientCase clientCase)
        => CaseResponsePrivacy.HideSensitiveData(clientCase);

    [HttpGet]
    public async Task<IActionResult> Get(
        [FromQuery] int? clientId,
        [FromQuery] int? legalEntityId,
        [FromQuery] ClientCaseStatus? status,
        [FromQuery] string? search,
        [FromQuery] int? responsibleUserId,
        [FromQuery] string? caseType,
        [FromQuery] string? priority,
        [FromQuery] DateTime? from,
        [FromQuery] DateTime? to,
        [FromQuery] decimal? minFee,
        [FromQuery] decimal? maxFee,
        [FromQuery] string? sortBy,
        [FromQuery] string? sortDir,
        [FromQuery] int page = 1,
        [FromQuery] int pageSize = 50,
        [FromQuery] string? scope = null,
        [FromQuery] string? activity = null,
        [FromQuery] int? inactiveDays = null,
        [FromQuery] bool courtOnly = false,
        [FromQuery] string? courtState = null,
        [FromQuery] string? courtInstance = null,
        CancellationToken ct = default,
        [FromQuery] string? ourCourtRole = null,
        [FromQuery] decimal? minClaimAmount = null,
        [FromQuery] decimal? maxClaimAmount = null,
        [FromQuery] CaseRegistryRefinements? refinements = null,
        [FromQuery] bool includeStatusSummary = false,
        [FromQuery] bool includeSelectionIds = false,
        [FromQuery] bool includeContractNumbers = false,
        [FromQuery] bool scheduledOnly = false,
        [FromQuery] string? timeZoneId = null)
    {
        var visibility = await ResolveCasesVisibilityAsync(ct);
        if (visibility is null)
        {
            return MissingCasesVisibilityResult();
        }

        if (!AreValidCourtClaimAmountBounds(minClaimAmount, maxClaimAmount))
        {
            return BadRequest("Укажите корректный диапазон суммы иска в рублях и копейках.");
        }

        if (GetRegistryDateRangeError(refinements) is { } dateRangeError)
        {
            return BadRequest(dateRangeError);
        }

        if (!AreValidResponsibleUserIds(refinements?.ResponsibleUserIds))
        {
            return BadRequest(new { message = InvalidResponsibleUserIdsMessage });
        }

        var canFilterActivity = await CanViewAllCaseTasksAsync(ct);
        if (activity?.Trim().ToLowerInvariant() is "active" or "inactive" && !canFilterActivity)
        {
            return Forbid();
        }

        page = Math.Max(1, page);
        pageSize = Math.Clamp(pageSize, 1, MaxRegistryPageSize);

        if (includeSelectionIds && await RequireCasesPermissionAsync(static permission => permission.CanEdit || permission.CanExport, ct) is { } forbidden)
        {
            return forbidden;
        }

        var paymentsVisibility = (await ResolveCaseMoneyAccessAsync(ct))?.Visibility;
        var canViewFinance = paymentsVisibility is not null;
        if (canViewFinance && GetRegistryPaymentRangeError(refinements) is { } paymentRangeError)
        {
            return BadRequest(paymentRangeError);
        }
        var paymentFilter = canViewFinance ? GetRegistryPaymentFilter(refinements, sortBy, sortDir) : null;
        var effectiveInactiveDays = await ResolveRegistryInactiveDaysAsync(activity, inactiveDays, ct);
        var filterTimeZone = await ResolveRegistryFilterTimeZoneAsync(refinements, ct);
        var q = BuildRegistryQuery(
            visibility,
            clientId,
            legalEntityId,
            status,
            search,
            responsibleUserId,
            caseType,
            priority,
            from,
            to,
            canViewFinance ? minFee : null,
            canViewFinance ? maxFee : null,
            canViewFinance || !string.Equals(sortBy, "feeAmount", StringComparison.OrdinalIgnoreCase) ? sortBy : null,
            sortDir,
            scope,
            activity,
            effectiveInactiveDays,
            refinements,
            filterTimeZone);

        q = ApplyCourtRegistryFilters(q, courtOnly, courtState, courtInstance, DateTime.UtcNow);
        if (scheduledOnly) q = q.Where(item => item.NextHearingAt != null);
        q = ApplyOurCourtRoleFilter(q, ourCourtRole);
        q = ApplyCourtClaimAmountFilter(q, minClaimAmount, maxClaimAmount);

        var needsContracts = includeContractNumbers || !string.IsNullOrWhiteSpace(refinements?.ContractNumber)
            || string.Equals(sortBy, "contractNumber", StringComparison.OrdinalIgnoreCase);
        var contractLinks = needsContracts ? await ResolveRegistryContractLinksAsync(ct) : null;
        q = ApplyRegistryContractFilters(q, contractLinks, refinements?.ContractNumber, sortBy, sortDir);
        if (courtOnly && string.Equals(sortBy, "nextHearingAt", StringComparison.OrdinalIgnoreCase)
            && !string.IsNullOrWhiteSpace(timeZoneId))
        {
            var zone = await ResolveCaseCalendarTimeZoneAsync(timeZoneId, ct);
            if (zone is null) return BadRequest("Неизвестный часовой пояс расписания.");
            q = await OrderRegistryHearingsAsync(q, zone, sortDir, ct);
        }

        return paymentFilter is null && !includeSelectionIds ? await LoadPageAsync(null)
            : await ReadRegistrySnapshotAsync(() => LoadPageAsync(paymentFilter), ct);

        async Task<IActionResult> LoadPageAsync(RegistryPaymentFilter? filter)
        {
            var paymentSelection = filter is not null
                ? await ReadRegistryPaymentSelectionAsync(q, paymentsVisibility!, filter, ct)
                : null;
            var statusCounts = includeStatusSummary ? paymentSelection?.StatusCounts : null;
            if (includeStatusSummary && paymentSelection is null)
            {
                var groups = await q.GroupBy(item => item.Status)
                    .Select(group => new { Status = group.Key, Count = group.Count() })
                    .ToListAsync(ct);
                statusCounts = groups.ToDictionary(item => item.Status.ToString(), item => item.Count);
            }
            var total = paymentSelection?.CaseIds.Length ?? (statusCounts is null ? await q.CountAsync(ct) : statusCounts.Values.Sum());
            if (includeSelectionIds)
            {
                const int maximum = CaseRegistrySelectionRequest.MaximumCases;
                if (total > maximum) return BadRequest("Для массового действия уточните фильтры и выберите до 500 дел.");
                var selectionIds = paymentSelection?.CaseIds
                    ?? await q.Select(item => item.Id).Take(maximum + 1).ToArrayAsync(ct);
                if (selectionIds.Length > maximum) return BadRequest("Для массового действия уточните фильтры и выберите до 500 дел.");
                return Ok(new { items = Array.Empty<ClientCase>(), total = selectionIds.Length, page, pageSize, selectionIds });
            }

            var offset = (int)Math.Min((long)(page - 1) * pageSize, int.MaxValue);
            var selectedIds = paymentSelection?.CaseIds.Skip(offset).Take(pageSize).ToArray();
            var pageQuery = selectedIds is null ? q.Skip(offset).Take(pageSize) : q.Where(item => selectedIds.Contains(item.Id));
            List<ClientCase> items = selectedIds is { Length: 0 }
                ? []
                : await SelectRegistryCaseRows(pageQuery.AsNoTracking(), includeAuditTimestamp: _db.UseObjectAuditModel).ToListAsync(ct);
            if (selectedIds is { Length: > 0 }) items = OrderRegistryRowsById(items, selectedIds);
            if (courtOnly || !string.IsNullOrWhiteSpace(courtInstance))
            {
                await PopulateCourtInstanceKeysAsync(items, ct);
                await PopulateRegistryHearingsAsync(items, ct);
            }
            if (canViewFinance)
            {
                await ApplyFinanceSummaryAsync(items, ct, paymentsVisibility, q.Select(item => item.Id));
            }
            else
            {
                HideCaseFinanceData(items);
            }
            await PopulateRegistryContractNumbersAsync(items, contractLinks, ct);
            await ApplyTaskSummaryAsync(items, ct, includeInactivityControlSummary: true);
            PopulateResponsibleViewAliases(items);

            return statusCounts is null ? Ok(new { items, total, page, pageSize, canFilterActivity })
                : Ok(new { items, total, page, pageSize, canFilterActivity, statusCounts });
        }
    }

    [HttpGet("court-registry-summary")]
    public async Task<IActionResult> GetCourtRegistrySummary(
        [FromQuery] ClientCaseStatus? status,
        [FromQuery] string? search,
        [FromQuery] int? responsibleUserId,
        [FromQuery] string? scope = null,
        [FromQuery] string? courtState = null,
        CancellationToken ct = default,
        [FromQuery] string? ourCourtRole = null,
        [FromQuery] decimal? minClaimAmount = null,
        [FromQuery] decimal? maxClaimAmount = null)
    {
        var visibility = await ResolveCasesVisibilityAsync(ct);
        if (visibility is null)
        {
            return MissingCasesVisibilityResult();
        }

        if (!AreValidCourtClaimAmountBounds(minClaimAmount, maxClaimAmount))
        {
            return BadRequest("Укажите корректный диапазон суммы иска в рублях и копейках.");
        }

        var now = DateTime.UtcNow;
        var soon = now.AddDays(14);
        var query = BuildRegistryQuery(
            visibility,
            null,
            null,
            status,
            search,
            responsibleUserId,
            null,
            null,
            null,
            null,
            null,
            null,
            "nextHearingAt",
            "asc",
            scope,
            null,
            null);
        query = ApplyCourtRegistryFilters(query, courtOnly: true, courtState, courtInstance: null, now);
        query = ApplyOurCourtRoleFilter(query, ourCourtRole);
        query = ApplyCourtClaimAmountFilter(query, minClaimAmount, maxClaimAmount);

        var summary = await query
            .GroupBy(_ => 1)
            .Select(group => new
            {
                total = group.Count(),
                active = group.Count(item => item.Status == ClientCaseStatus.Open || item.Status == ClientCaseStatus.OnHold),
                upcoming = group.Count(item => item.NextHearingAt != null && item.NextHearingAt >= now),
                soon = group.Count(item => item.NextHearingAt != null && item.NextHearingAt >= now && item.NextHearingAt <= soon),
                withoutHearing = group.Count(item => item.NextHearingAt == null),
                underControl = group.Count(item => item.IsUnderControl),
            })
            .SingleOrDefaultAsync(ct);

        var categories = await query
            .GroupBy(item => item.CaseType == null || item.CaseType == string.Empty ? "Без категории" : item.CaseType)
            .Select(group => new { name = group.Key, count = group.Count() })
            .OrderByDescending(item => item.count)
            .ThenBy(item => item.name)
            .Take(30)
            .ToListAsync(ct);

        return Ok(new
        {
            total = summary?.total ?? 0,
            active = summary?.active ?? 0,
            upcoming = summary?.upcoming ?? 0,
            soon = summary?.soon ?? 0,
            withoutHearing = summary?.withoutHearing ?? 0,
            underControl = summary?.underControl ?? 0,
            categories,
        });
    }

    public sealed record CourtAmountSummaryDto(
        decimal ClaimTotal,
        int ClaimCases,
        decimal AwardedTotal,
        int AwardedCases,
        decimal StateFeeTotal,
        int StateFeeCases);

    public sealed record CourtRecoverySummaryDto(decimal MarkedReceivedTotal, decimal RemainingTotal);

    public sealed record CourtReportGroupDto(
        string Name,
        int Total,
        int Active,
        int Completed,
        int DecisionDurationSampleCount,
        double? AverageDaysFromClaimToDecision,
        CourtAmountSummaryDto Amounts,
        CourtRecoverySummaryDto? Recovery);

    public sealed record CourtReportOverviewDto(
        int Total,
        int Active,
        int Completed,
        CourtAmountSummaryDto Amounts,
        CourtRecoverySummaryDto? Recovery,
        IReadOnlyList<CourtReportGroupDto> ByResponsible,
        IReadOnlyList<CourtReportGroupDto> ByCourt,
        int OtherResponsibleCases,
        int OtherCourtCases);

    [HttpGet("court-report-overview")]
    public async Task<ActionResult<CourtReportOverviewDto>> GetCourtReportOverview(
        [FromQuery] string? search = null,
        [FromQuery] int? responsibleUserId = null,
        [FromQuery] string? caseType = null,
        [FromQuery] string? courtState = null,
        [FromQuery] string? courtInstance = null,
        [FromQuery] DateTime? from = null,
        [FromQuery] DateTime? toExclusive = null,
        CancellationToken ct = default,
        [FromQuery] string? ourCourtRole = null,
        [FromQuery] decimal? minClaimAmount = null,
        [FromQuery] decimal? maxClaimAmount = null)
    {
        var visibility = await ResolveCasesVisibilityAsync(ct);
        if (visibility is null)
        {
            return MissingCasesVisibilityResult();
        }

        if (!AreValidCourtClaimAmountBounds(minClaimAmount, maxClaimAmount))
        {
            return BadRequest("Укажите корректный диапазон суммы иска в рублях и копейках.");
        }

        if (from.HasValue && toExclusive.HasValue && from.Value >= toExclusive.Value)
        {
            return BadRequest("Дата начала не может быть позже даты окончания.");
        }

        var query = BuildRegistryQuery(
            visibility, null, null, null, search, responsibleUserId, caseType,
            null, null, null, null, null, null, null, "all", null, null);
        query = ApplyCourtRegistryFilters(query, courtOnly: true, courtState, courtInstance, DateTime.UtcNow);
        query = ApplyOurCourtRoleFilter(query, ourCourtRole);
        query = ApplyCourtClaimAmountFilter(query, minClaimAmount, maxClaimAmount);
        if (from.HasValue)
        {
            query = query.Where(item => item.CreatedAt >= from.Value);
        }
        if (toExclusive.HasValue)
        {
            query = query.Where(item => item.CreatedAt < toExclusive.Value);
        }

        const int maxGroups = 50;
        var totals = await query.GroupBy(_ => 1).Select(group => new
        {
            Total = group.Count(),
            Active = group.Count(item => item.Status == ClientCaseStatus.Open || item.Status == ClientCaseStatus.OnHold),
            ClaimTotal = group.Sum(item => item.CourtClaimAmount ?? 0m),
            ClaimCases = group.Count(item => item.CourtClaimAmount.HasValue),
            AwardedTotal = group.Sum(item => item.CourtAwardedAmount ?? 0m),
            AwardedCases = group.Count(item => item.CourtAwardedAmount.HasValue),
            StateFeeTotal = group.Sum(item => item.CourtStateFeeAmount ?? 0m),
            StateFeeCases = group.Count(item => item.CourtStateFeeAmount.HasValue),
        }).SingleOrDefaultAsync(ct);

        var responsibleRows = await query
            .GroupBy(item => item.ResponsibleUserId
                ?? (item.Client != null ? item.Client.ResponsibleUserId : null)
                ?? (item.LegalEntity != null ? item.LegalEntity.ResponsibleUserId : null))
            .Select(group => new
            {
                UserId = group.Key,
                Total = group.Count(),
                Active = group.Count(item => item.Status == ClientCaseStatus.Open || item.Status == ClientCaseStatus.OnHold),
                ClaimTotal = group.Sum(item => item.CourtClaimAmount ?? 0m),
                ClaimCases = group.Count(item => item.CourtClaimAmount.HasValue),
                AwardedTotal = group.Sum(item => item.CourtAwardedAmount ?? 0m),
                AwardedCases = group.Count(item => item.CourtAwardedAmount.HasValue),
                StateFeeTotal = group.Sum(item => item.CourtStateFeeAmount ?? 0m),
                StateFeeCases = group.Count(item => item.CourtStateFeeAmount.HasValue),
            })
            .OrderByDescending(row => row.Total)
            .ThenBy(row => row.UserId)
            .Take(maxGroups)
            .ToListAsync(ct);

        var courtRows = await query
            .GroupBy(item => item.CourtName == null || item.CourtName == "" ? "Суд не указан" : item.CourtName)
            .Select(group => new
            {
                Name = group.Key,
                Total = group.Count(),
                Active = group.Count(item => item.Status == ClientCaseStatus.Open || item.Status == ClientCaseStatus.OnHold),
                ClaimTotal = group.Sum(item => item.CourtClaimAmount ?? 0m),
                ClaimCases = group.Count(item => item.CourtClaimAmount.HasValue),
                AwardedTotal = group.Sum(item => item.CourtAwardedAmount ?? 0m),
                AwardedCases = group.Count(item => item.CourtAwardedAmount.HasValue),
                StateFeeTotal = group.Sum(item => item.CourtStateFeeAmount ?? 0m),
                StateFeeCases = group.Count(item => item.CourtStateFeeAmount.HasValue),
            })
            .OrderByDescending(row => row.Total)
            .ThenBy(row => row.Name)
            .Take(maxGroups)
            .ToListAsync(ct);

        var userIds = responsibleRows.Where(row => row.UserId.HasValue).Select(row => row.UserId!.Value).ToArray();
        var userNames = await _db.Users.AsNoTracking()
            .Where(user => userIds.Contains(user.Id))
            .Select(user => new { user.Id, user.FullName })
            .ToDictionaryAsync(user => user.Id, user => user.FullName, ct);

        // Only dates needed for this optional report are streamed. Do not load case cards,
        // documents or histories, and do not let malformed dates affect the average.
        var durationByResponsible = new Dictionary<int, (long Days, int Count)>();
        var durationByCourt = new Dictionary<string, (long Days, int Count)>(StringComparer.Ordinal);
        var visibleResponsibleIds = responsibleRows.Select(row => row.UserId ?? 0).ToHashSet();
        var visibleCourtNames = courtRows.Select(row => row.Name).ToHashSet(StringComparer.Ordinal);

        CourtRecoverySummaryDto? recoveryTotal = null;
        var recoveryByResponsible = new Dictionary<int, (decimal Received, decimal Remaining)>();
        var recoveryByCourt = new Dictionary<string, (decimal Received, decimal Remaining)>(StringComparer.Ordinal);
        var paymentsVisibility = await _db.ResolveDataVisibilityAsync(User, RolePermissionCatalog.Payments, ct);
        if (paymentsVisibility?.SeesAll == true && await CanViewCaseFinanceAsync(ct))
        {
            var visiblePayments = _db.Payments.AsNoTracking().ApplyPaymentVisibility(paymentsVisibility);
            decimal receivedTotal = 0m;
            decimal remainingTotal = 0m;
            await foreach (var row in query.AsNoTracking()
                .Where(item => item.CourtAwardedAmount.HasValue)
                .Select(item => new
                {
                    item.Id,
                    item.CourtAwardedAmount,
                    item.ResponsibleUserId,
                    ClientResponsibleUserId = item.Client != null ? item.Client.ResponsibleUserId : null,
                    LegalEntityResponsibleUserId = item.LegalEntity != null ? item.LegalEntity.ResponsibleUserId : null,
                    item.CourtName,
                    Received = (from link in _db.ClientCaseCourtRecoveryPayments
                                join payment in visiblePayments on link.PaymentId equals payment.Id
                                where link.ClientCaseId == item.Id
                                    && link.AllocatedAmount > 0m
                                    && payment.Status != PaymentStatus.Cancelled
                                    && payment.Type == PaymentType.Income
                                    && payment.DocumentKind == DocumentKind.Payment
                                    && payment.PaidAmount >= link.AllocatedAmount
                                    && (payment.ClientCaseId == item.Id
                                        || payment.InvoiceClientCases.Any(paymentCase => paymentCase.ClientCaseId == item.Id))
                                select (decimal?)link.AllocatedAmount).Sum() ?? 0m,
                })
                .AsAsyncEnumerable()
                .WithCancellation(ct))
            {
                var received = row.Received;
                var remaining = Math.Max(row.CourtAwardedAmount!.Value - received, 0m);
                receivedTotal += received;
                remainingTotal += remaining;

                var responsibleId = row.ResponsibleUserId ?? row.ClientResponsibleUserId ?? row.LegalEntityResponsibleUserId ?? 0;
                if (visibleResponsibleIds.Contains(responsibleId))
                {
                    var current = recoveryByResponsible.GetValueOrDefault(responsibleId);
                    recoveryByResponsible[responsibleId] = (current.Received + received, current.Remaining + remaining);
                }

                var courtName = string.IsNullOrEmpty(row.CourtName) ? "Суд не указан" : row.CourtName;
                if (visibleCourtNames.Contains(courtName))
                {
                    var current = recoveryByCourt.GetValueOrDefault(courtName);
                    recoveryByCourt[courtName] = (current.Received + received, current.Remaining + remaining);
                }
            }
            recoveryTotal = new CourtRecoverySummaryDto(receivedTotal, remainingTotal);
        }

        await foreach (var row in query.AsNoTracking()
            .Where(item => item.ClaimFiledAt.HasValue && item.CourtDecisionAt.HasValue)
            .Select(item => new
            {
                item.ResponsibleUserId,
                ClientResponsibleUserId = item.Client != null ? item.Client.ResponsibleUserId : null,
                LegalEntityResponsibleUserId = item.LegalEntity != null ? item.LegalEntity.ResponsibleUserId : null,
                item.CourtName,
                item.ClaimFiledAt,
                item.CourtDecisionAt,
            })
            .AsAsyncEnumerable()
            .WithCancellation(ct))
        {
            var days = (row.CourtDecisionAt!.Value.Date - row.ClaimFiledAt!.Value.Date).Days;
            if (days < 0) continue;

            var responsibleId = row.ResponsibleUserId ?? row.ClientResponsibleUserId ?? row.LegalEntityResponsibleUserId ?? 0;
            if (visibleResponsibleIds.Contains(responsibleId))
            {
                var current = durationByResponsible.GetValueOrDefault(responsibleId);
                durationByResponsible[responsibleId] = (current.Days + days, current.Count + 1);
            }

            var courtName = string.IsNullOrEmpty(row.CourtName) ? "Суд не указан" : row.CourtName;
            if (visibleCourtNames.Contains(courtName))
            {
                var current = durationByCourt.GetValueOrDefault(courtName);
                durationByCourt[courtName] = (current.Days + days, current.Count + 1);
            }
        }

        var total = totals?.Total ?? 0;
        var active = totals?.Active ?? 0;
        return new CourtReportOverviewDto(
            total,
            active,
            total - active,
            new CourtAmountSummaryDto(
                totals?.ClaimTotal ?? 0m, totals?.ClaimCases ?? 0,
                totals?.AwardedTotal ?? 0m, totals?.AwardedCases ?? 0,
                totals?.StateFeeTotal ?? 0m, totals?.StateFeeCases ?? 0),
            recoveryTotal,
            responsibleRows.Select(row =>
            {
                var duration = durationByResponsible.GetValueOrDefault(row.UserId ?? 0);
                var recovery = recoveryByResponsible.GetValueOrDefault(row.UserId ?? 0);
                return new CourtReportGroupDto(
                    row.UserId.HasValue ? userNames.GetValueOrDefault(row.UserId.Value, "Сотрудник не найден") : "Не назначен",
                    row.Total, row.Active, row.Total - row.Active, duration.Count,
                    duration.Count > 0 ? Math.Round((double)duration.Days / duration.Count, 1) : null,
                    new CourtAmountSummaryDto(row.ClaimTotal, row.ClaimCases, row.AwardedTotal, row.AwardedCases, row.StateFeeTotal, row.StateFeeCases),
                    recoveryTotal is null ? null : new CourtRecoverySummaryDto(recovery.Received, recovery.Remaining));
            }).ToArray(),
            courtRows.Select(row =>
            {
                var duration = durationByCourt.GetValueOrDefault(row.Name);
                var recovery = recoveryByCourt.GetValueOrDefault(row.Name);
                return new CourtReportGroupDto(row.Name, row.Total, row.Active, row.Total - row.Active,
                    duration.Count, duration.Count > 0 ? Math.Round((double)duration.Days / duration.Count, 1) : null,
                    new CourtAmountSummaryDto(row.ClaimTotal, row.ClaimCases, row.AwardedTotal, row.AwardedCases, row.StateFeeTotal, row.StateFeeCases),
                    recoveryTotal is null ? null : new CourtRecoverySummaryDto(recovery.Received, recovery.Remaining));
            }).ToArray(),
            total - responsibleRows.Sum(row => row.Total),
            total - courtRows.Sum(row => row.Total));
    }

    [HttpGet("court-workload")]
    public async Task<IActionResult> GetCourtWorkload([FromQuery] int? caseId, CancellationToken ct = default)
    {
        var access = await ResolveCasesAccessAsync(ct);
        if (access?.Permission?.CanEdit != true || !access.Visibility.SeesAll)
        {
            return Forbid();
        }

        bool? selectedCaseHiddenFromExecutor = null;
        if (caseId.HasValue)
        {
            var selectedCase = await ApplyCourtRegistryFilters(
                    _db.ClientCases.AsNoTracking().ApplyClientCaseVisibility(access.Visibility)
                        .Where(item => item.Id == caseId.Value
                            && (item.Status == ClientCaseStatus.Open || item.Status == ClientCaseStatus.OnHold)),
                    courtOnly: true, courtState: null, courtInstance: null, DateTime.UtcNow)
                .Select(item => new { item.IsHiddenFromExecutor })
                .FirstOrDefaultAsync(ct);
            if (selectedCase is null)
            {
                return NotFound();
            }
            selectedCaseHiddenFromExecutor = selectedCase.IsHiddenFromExecutor;
        }

        var candidates = await _db.Users.AsNoTracking()
            .Where(user => user.IsActive && user.IsApproved && user.Role != null
                && (user.Role.Name == "admin" || user.Role.Permissions.Any(permission =>
                    permission.Section == RolePermissionCatalog.Cases && permission.CanView && permission.CanEdit)))
            .Select(user => new { user.Id, user.FullName, user.Email })
            .ToListAsync(ct);
        var candidateIds = candidates.Select(user => user.Id).ToArray();
        var candidateVisibility = await _db.ResolveDataVisibilitiesForUsersAsync(
            candidateIds, RolePermissionCatalog.Cases, ct);
        var now = DateTime.UtcNow;
        var weekEnd = now.AddDays(7);
        var activeCases = ApplyCourtRegistryFilters(
                _db.ClientCases.AsNoTracking().ApplyClientCaseVisibility(access.Visibility),
                courtOnly: true, courtState: null, courtInstance: null, now)
            .Where(item => item.Status == ClientCaseStatus.Open || item.Status == ClientCaseStatus.OnHold);
        var activeCounts = await activeCases
            .GroupBy(item => item.ResponsibleUserId
                ?? (item.Client != null ? item.Client.ResponsibleUserId : null)
                ?? (item.LegalEntity != null ? item.LegalEntity.ResponsibleUserId : null))
            .Select(group => new { UserId = group.Key, Count = group.Count() })
            .Where(item => item.UserId.HasValue)
            .ToDictionaryAsync(item => item.UserId!.Value, item => item.Count, ct);
        var hearingCounts = await _db.ClientCaseCourtEvents.AsNoTracking()
            .Where(item => item.EventType == CourtSyncNormalization.EventTypes.Hearing
                && item.ScheduledAt >= now && item.ScheduledAt < weekEnd
                && item.MovementStatus != CourtSyncNormalization.MovementStatuses.Cancelled
                && item.MovementStatus != CourtSyncNormalization.MovementStatuses.Archived
                && item.MovementStatus != CourtSyncNormalization.MovementStatuses.Postponed
                && activeCases.Any(clientCase => clientCase.Id == item.ClientCaseId))
            .GroupBy(item => item.ClientCase!.ResponsibleUserId
                ?? (item.ClientCase.Client != null ? item.ClientCase.Client.ResponsibleUserId : null)
                ?? (item.ClientCase.LegalEntity != null ? item.ClientCase.LegalEntity.ResponsibleUserId : null))
            .Select(group => new { UserId = group.Key, Count = group.Count() })
            .Where(item => item.UserId.HasValue)
            .ToDictionaryAsync(item => item.UserId!.Value, item => item.Count, ct);
        var fallbackHearingCounts = await activeCases
            .Where(item => item.NextHearingAt >= now && item.NextHearingAt < weekEnd
                && !item.CourtEvents.Any(courtEvent =>
                    courtEvent.EventType == CourtSyncNormalization.EventTypes.Hearing
                    && courtEvent.ScheduledAt >= now && courtEvent.ScheduledAt < weekEnd
                    && courtEvent.MovementStatus != CourtSyncNormalization.MovementStatuses.Cancelled
                    && courtEvent.MovementStatus != CourtSyncNormalization.MovementStatuses.Archived
                    && courtEvent.MovementStatus != CourtSyncNormalization.MovementStatuses.Postponed))
            .GroupBy(item => item.ResponsibleUserId
                ?? (item.Client != null ? item.Client.ResponsibleUserId : null)
                ?? (item.LegalEntity != null ? item.LegalEntity.ResponsibleUserId : null))
            .Select(group => new { UserId = group.Key, Count = group.Count() })
            .Where(item => item.UserId.HasValue)
            .ToDictionaryAsync(item => item.UserId!.Value, item => item.Count, ct);
        var overdueCounts = await _db.TaskJournalItems.AsNoTracking()
            .Where(task => task.AssigneeUserId.HasValue && task.DueAt < now
                && task.Status != "done" && task.Status != "cancelled"
                && task.ClientCaseId.HasValue
                && activeCases.Any(clientCase => clientCase.Id == task.ClientCaseId.Value))
            .GroupBy(task => task.AssigneeUserId)
            .Select(group => new { UserId = group.Key, Count = group.Count() })
            .Where(item => item.UserId.HasValue)
            .ToDictionaryAsync(item => item.UserId!.Value, item => item.Count, ct);

        var rows = candidates
            .Where(user => candidateVisibility.GetValueOrDefault(user.Id) is not null)
            .Select(user => new CourtWorkloadDto
            {
                UserId = user.Id,
                UserName = string.IsNullOrWhiteSpace(user.FullName) ? user.Email : user.FullName,
                ActiveCases = activeCounts.GetValueOrDefault(user.Id),
                HearingsNextSevenDays = hearingCounts.GetValueOrDefault(user.Id) + fallbackHearingCounts.GetValueOrDefault(user.Id),
                OverdueCourtTasks = overdueCounts.GetValueOrDefault(user.Id),
                CanAssign = selectedCaseHiddenFromExecutor != true
                    || candidateVisibility[user.Id]!.SeesAll,
            })
            .OrderBy(row => row.UserName)
            .ToArray();
        return Ok(rows);
    }

    [HttpPatch("{id:int}/court-assignee")]
    public async Task<IActionResult> AssignCourtCase(int id, [FromBody] AssignCourtCaseRequest request, CancellationToken ct)
    {
        var access = await ResolveCasesAccessAsync(ct);
        if (access?.Permission?.CanEdit != true || !access.Visibility.SeesAll)
        {
            return Forbid();
        }

        var clientCase = await ApplyCourtRegistryFilters(
                _db.ClientCases.ApplyClientCaseVisibility(access.Visibility)
                    .Where(item => item.Id == id
                        && (item.Status == ClientCaseStatus.Open || item.Status == ClientCaseStatus.OnHold)),
                courtOnly: true, courtState: null, courtInstance: null, DateTime.UtcNow)
            .FirstOrDefaultAsync(ct);
        if (clientCase is null)
        {
            return NotFound();
        }

        var assignee = await _db.Users.AsNoTracking()
            .Where(user => user.Id == request.UserId && user.IsActive && user.IsApproved)
            .Select(user => new
            {
                user.Id,
                user.FullName,
                user.Email,
                CanWorkOnCases = user.Role != null && (user.Role.Name == "admin"
                    || user.Role.Permissions.Any(permission => permission.Section == RolePermissionCatalog.Cases
                        && permission.CanView && permission.CanEdit))
            })
            .FirstOrDefaultAsync(ct);
        if (assignee is null)
        {
            return BadRequest("Выберите действующего сотрудника.");
        }
        if (!assignee.CanWorkOnCases)
        {
            return BadRequest("У сотрудника нет права работать с судебными делами.");
        }

        var targetVisibility = await _db.ResolveDataVisibilitiesForUsersAsync(
            [assignee.Id], RolePermissionCatalog.Cases, ct);
        if (targetVisibility.GetValueOrDefault(assignee.Id) is not { } permittedVisibility)
        {
            return BadRequest("У сотрудника нет доступа к судебным делам.");
        }
        if (clientCase.IsHiddenFromExecutor && !permittedVisibility.SeesAll)
        {
            return BadRequest("Дело скрыто от исполнителя. Сначала откройте доступ или выберите сотрудника с полным доступом.");
        }

        if (clientCase.ResponsibleUserId != assignee.Id)
        {
            clientCase.ResponsibleUserId = assignee.Id;
            var assigneeName = string.IsNullOrWhiteSpace(assignee.FullName) ? assignee.Email : assignee.FullName;
            AppendCaseEvent(clientCase, $"Ответственным по судебному делу назначен {assigneeName}. Изменил: {User.GetDisplayName()}.");
            _db.SetAuditReason($"Назначен ответственный по судебному делу #{id}: {assigneeName}.");
            await _db.SaveChangesAsync(ct);
            await ClientCaseDeadlineTaskSyncService.SyncAsync(_db, id, User.GetUserId(), User.GetDisplayName(), ct);
            await _realtimePublisher.PublishTaskJournalChangedAsync(ct);
        }

        return Ok(new { caseId = id, responsibleUserId = assignee.Id });
    }

    public sealed class CourtWorkloadDto
    {
        public int UserId { get; set; }
        public string UserName { get; set; } = string.Empty;
        public int ActiveCases { get; set; }
        public int HearingsNextSevenDays { get; set; }
        public int OverdueCourtTasks { get; set; }
        public bool CanAssign { get; set; }
    }

    public sealed class AssignCourtCaseRequest
    {
        public int UserId { get; set; }
    }

    [HttpGet("court-hearings/tomorrow")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<ActionResult<IReadOnlyList<CourtTomorrowHearingDto>>> GetTomorrowCourtHearings(
        [FromQuery] DateOnly? localDate = null,
        CancellationToken ct = default)
        => await ReadTomorrowCourtHearingsAsync(localDate, null, paged: false, ct);

    [HttpGet("court-hearings/tomorrow/page")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<ActionResult<CourtTomorrowHearingsPageDto>> GetTomorrowCourtHearingsPage(
        [FromQuery] string? cursor = null,
        CancellationToken ct = default)
        => await ReadTomorrowCourtHearingsAsync(null, cursor, paged: true, ct);

    public sealed record CourtTomorrowHearingsPageDto(
        IReadOnlyList<CourtTomorrowHearingDto> Items,
        [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] string? NextCursor,
        string Date);

    private sealed record HearingPosition(bool AllDay, DateTime HearingAt, int CaseId, int EventId);

    private static HearingPosition? ReadHearingPosition(IDataProtector protector, string value)
    {
        if (value.Length is 0 or > 512) return null;
        try
        {
            var bytes = WebEncoders.Base64UrlDecode(value);
            if (WebEncoders.Base64UrlEncode(bytes) != value) return null;
            return JsonSerializer.Deserialize<HearingPosition>(protector.Unprotect(bytes));
        }
        catch (Exception error) when (error is CryptographicException or FormatException or ArgumentException or JsonException)
        {
            return null;
        }
    }

    private async Task<ActionResult> ReadTomorrowCourtHearingsAsync(
        DateOnly? localDate, string? cursor, bool paged, CancellationToken ct)
    {
        var visibility = await ResolveCasesVisibilityAsync(ct);
        if (visibility is null || User.GetUserId() is not { } userId)
        {
            return MissingCasesVisibilityResult();
        }

        const int pageSize = 5;
        var timeZone = await CalendarTimeZoneHelper.ResolveUserTimeZoneAsync(_db, userId, ct);
        var clock = HttpContext.RequestServices?.GetService<TimeProvider>() ?? TimeProvider.System;
        var date = localDate ?? DateOnly.FromDateTime(CalendarTimeZoneHelper.ToUserLocal(clock.GetUtcNow().UtcDateTime, timeZone).AddDays(1));
        if (date == DateOnly.MaxValue)
        {
            return BadRequest(new { message = "Укажите более раннюю дату заседания." });
        }
        var dateKey = date.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
        IDataProtector CursorProtector()
        {
            var services = HttpContext.RequestServices
                ?? throw new InvalidOperationException("Не удалось получить настройки защиты списка заседаний.");
            return services.GetRequiredService<IDataProtectionProvider>()
                .CreateProtector("PayPlanner.Court.Tomorrow.v1", userId.ToString(CultureInfo.InvariantCulture), dateKey, timeZone.Id);
        }
        HearingPosition? after = null;
        if (paged && (cursor is not null || Request.Query.ContainsKey("cursor")))
        {
            after = cursor is null ? null : ReadHearingPosition(CursorProtector(), cursor);
            if (after is null || Request.Query["cursor"].Count > 1)
                return BadRequest(new { message = "Обновите список завтрашних заседаний." });
        }
        var dayStart = date.ToDateTime(TimeOnly.MinValue);
        var nextDayStart = date.AddDays(1).ToDateTime(TimeOnly.MinValue);
        var startUtc = CalendarTimeZoneHelper.FromUserLocalToUtc(dayStart, timeZone);
        var endUtc = CalendarTimeZoneHelper.FromUserLocalToUtc(nextDayStart, timeZone);

        var visibleCases = _db.ClientCases.AsNoTracking()
            .ApplyClientCaseVisibility(visibility)
            .Where(item => item.Status == ClientCaseStatus.Open || item.Status == ClientCaseStatus.OnHold);

        // Both SQL windows and the merge use the same order. All-day timestamps
        // are local dates, so do not compare them to timed UTC instants.
        var eventQuery = _db.ClientCaseCourtEvents.AsNoTracking()
            .Where(item => item.EventType == "hearing"
                && item.MovementStatus != "cancelled"
                && item.MovementStatus != "archived"
                && (item.AllDay
                    ? item.ScheduledAt >= dayStart && item.ScheduledAt < nextDayStart
                    : item.ScheduledAt >= startUtc && item.ScheduledAt < endUtc)
                && visibleCases.Any(clientCase => clientCase.Id == item.ClientCaseId));
        if (after is not null)
        {
            eventQuery = eventQuery.Where(item => (after.AllDay && !item.AllDay)
                || (item.AllDay == after.AllDay && (item.ScheduledAt > after.HearingAt
                    || (item.ScheduledAt == after.HearingAt && (item.ClientCaseId > after.CaseId
                        || (item.ClientCaseId == after.CaseId && item.Id > after.EventId))))));
        }
        var events = await eventQuery
            .OrderByDescending(item => item.AllDay)
            .ThenBy(item => item.ScheduledAt)
            .ThenBy(item => item.ClientCaseId)
            .ThenBy(item => item.Id)
            .Select(item => new CourtTomorrowHearingDto
            {
                CaseId = item.ClientCaseId,
                CourtEventId = item.Id,
                CaseTitle = item.ClientCase.Title,
                PositionReviewed = item.ClientCase.PositionReviewedAt.HasValue,
                HearingAt = item.ScheduledAt,
                AllDay = item.AllDay,
                CourtName = item.CourtName != "" ? item.CourtName : item.ClientCase.CourtName,
                JudgeName = item.JudgeName != "" ? item.JudgeName : item.ClientCase.JudgeName,
                Courtroom = item.Courtroom != "" ? item.Courtroom : item.ClientCase.Courtroom,
            })
            .Take(pageSize + 1)
            .ToListAsync(ct);

        // Suppress legacy duplicates against the entire local day, even when
        // the corresponding event appeared on a previous page.
        var legacyQuery = visibleCases
            .Where(item => item.NextHearingAt != null
                && item.NextHearingAt >= startUtc
                && item.NextHearingAt < endUtc
                && !item.CourtEvents.Any(courtEvent => courtEvent.EventType == "hearing"
                    && (courtEvent.SourceType != "sudrf" || (courtEvent.CourtInstance != "appeal" && courtEvent.CourtInstance != "cassation")
                        || courtEvent.SourceUrl == "" || item.CourtUrl == "" || courtEvent.SourceUrl == item.CourtUrl)
                    && courtEvent.MovementStatus != "cancelled"
                    && courtEvent.MovementStatus != "archived"
                    && (courtEvent.AllDay
                        ? courtEvent.ScheduledAt >= dayStart && courtEvent.ScheduledAt < nextDayStart
                        : courtEvent.ScheduledAt >= startUtc && courtEvent.ScheduledAt < endUtc)));
        if (after is { AllDay: false })
        {
            // Legacy rows have no event ID and sort before a real event in a tie.
            legacyQuery = legacyQuery.Where(item => item.NextHearingAt > after.HearingAt
                || (item.NextHearingAt == after.HearingAt && item.Id > after.CaseId));
        }
        var legacy = await legacyQuery
            .OrderBy(item => item.NextHearingAt)
            .ThenBy(item => item.Id)
            .Select(item => new CourtTomorrowHearingDto
            {
                CaseId = item.Id,
                CaseTitle = item.Title,
                PositionReviewed = item.PositionReviewedAt.HasValue,
                HearingAt = item.NextHearingAt!.Value,
                CourtName = item.CourtName,
                JudgeName = item.JudgeName,
                Courtroom = item.Courtroom,
            })
            .Take(pageSize + 1)
            .ToListAsync(ct);

        var result = events.Concat(legacy)
            .OrderByDescending(item => item.AllDay)
            .ThenBy(item => item.HearingAt)
            .ThenBy(item => item.CaseId)
            .ThenBy(item => item.CourtEventId ?? 0)
            .Take(pageSize + 1)
            .ToList();
        var hasMore = result.Count > pageSize;
        if (hasMore) result.RemoveAt(pageSize);
        if (result.Count > 0)
        {
            var caseIds = result.Select(item => item.CaseId).Distinct().ToArray();
            var preparationDays = (await CourtTaskSettings.LoadAsync(_db, ct)).PreparationDays;
            var expectedDueTimes = result.Select(item => PreparationTaskDueAt(item.HearingAt, item.AllDay, preparationDays)).ToArray();
            var earliestDue = expectedDueTimes.Min();
            var latestDue = expectedDueTimes.Max();
            var preparationTasks = await _db.TaskJournalItems.AsNoTracking()
                .Where(item => item.ClientCaseId.HasValue
                    && caseIds.Contains(item.ClientCaseId.Value)
                    && item.Type == "courtHearing"
                    && item.DueAt >= earliestDue
                    && item.DueAt <= latestDue)
                .Select(item => new { item.ClientCaseId, item.DueAt, item.Status, item.TagsJson })
                .ToListAsync(ct);

            var reviewedMaterials = await LoadReviewedHearingMaterialsAsync(
                result.Select(item => (item.CaseId, item.HearingAt)).ToArray(), ct);

            foreach (var hearing in result)
            {
                var sourceTag = hearing.CourtEventId.HasValue
                    ? $"\"case-deadline:court-event-{hearing.CourtEventId.Value}\""
                    : "\"case-deadline:hearing\"";
                var dueAt = PreparationTaskDueAt(hearing.HearingAt, hearing.AllDay, preparationDays);
                hearing.DocumentsPrepared = preparationTasks.Any(task =>
                    task.ClientCaseId == hearing.CaseId
                    && task.DueAt == dueAt
                    && task.Status == "done"
                    && task.TagsJson.Contains(sourceTag, StringComparison.Ordinal));
                hearing.MaterialsReviewed = reviewedMaterials.Contains((hearing.CaseId, hearing.HearingAt));
            }
        }
        if (!paged) return Ok(result);
        string? nextCursor = null;
        if (hasMore)
        {
            var last = result[^1];
            var position = new HearingPosition(last.AllDay, last.HearingAt, last.CaseId, last.CourtEventId ?? 0);
            nextCursor = WebEncoders.Base64UrlEncode(CursorProtector().Protect(JsonSerializer.SerializeToUtf8Bytes(position)));
        }
        return Ok(new CourtTomorrowHearingsPageDto(result, nextCursor, dateKey));
    }

    private static DateTime PreparationTaskDueAt(DateTime hearingAt, bool allDay, int preparationDays)
    {
        var scheduledAt = hearingAt.Kind == DateTimeKind.Unspecified
            ? DateTime.SpecifyKind(hearingAt, DateTimeKind.Utc)
            : hearingAt.ToUniversalTime();
        var dueAt = scheduledAt.AddDays(-preparationDays);
        return allDay ? dueAt.Date.AddHours(9) : dueAt;
    }

    public sealed class CourtTomorrowHearingDto
    {
        public int CaseId { get; init; }
        [JsonIgnore]
        public int? CourtEventId { get; init; }
        public string CaseTitle { get; init; } = string.Empty;
        public DateTime HearingAt { get; init; }
        public bool AllDay { get; init; }
        public string CourtName { get; init; } = string.Empty;
        public string JudgeName { get; init; } = string.Empty;
        public string Courtroom { get; init; } = string.Empty;
        public bool DocumentsPrepared { get; set; }
        public bool MaterialsReviewed { get; set; }
        public bool PositionReviewed { get; init; }
    }

    [HttpPost("export-selected.csv")]
    public Task<IActionResult> ExportSelectedRegistryCsv([FromBody] CaseRegistrySelectionRequest request, CancellationToken ct)
        => WriteSelectedRegistryReportAsync(request, RegistryReportFormat.Csv, ct);

    [HttpPost("export-selected.xls")]
    public Task<IActionResult> ExportSelectedRegistryExcel([FromBody] CaseRegistrySelectionRequest request, CancellationToken ct)
        => WriteSelectedRegistryReportAsync(request, RegistryReportFormat.Excel, ct);

    [HttpPost("export-selected.pdf")]
    public Task<IActionResult> ExportSelectedRegistryPdf([FromBody] CaseRegistrySelectionRequest request, CancellationToken ct)
        => WriteRegistryPdfAsync(() => ResolveSelectedRegistryExportQueryAsync(request, ct), ct,
            GetRegistryPaymentFilter(null, request.SortBy, request.SortDir), "cases-registry-selected");

    [HttpGet("export.csv")]
    public async Task<IActionResult> ExportRegistryCsv(
        [FromQuery] int? clientId,
        [FromQuery] int? legalEntityId,
        [FromQuery] ClientCaseStatus? status,
        [FromQuery] string? search,
        [FromQuery] int? responsibleUserId,
        [FromQuery] string? caseType,
        [FromQuery] string? priority,
        [FromQuery] DateTime? from,
        [FromQuery] DateTime? to,
        [FromQuery] decimal? minFee,
        [FromQuery] decimal? maxFee,
        [FromQuery] string? sortBy,
        [FromQuery] string? sortDir,
        [FromQuery] string? scope = null,
        [FromQuery] string? activity = null,
        [FromQuery] int? inactiveDays = null,
        CancellationToken ct = default,
        [FromQuery] CaseRegistryRefinements? refinements = null)
    {
        return await WriteRegistryReportAsync(() => ResolveRegistryExportQueryAsync(
            clientId,
            legalEntityId,
            status,
            search,
            responsibleUserId,
            caseType,
            priority,
            from,
            to,
            minFee,
            maxFee,
            sortBy,
            sortDir,
            scope,
            activity,
            inactiveDays,
            refinements,
            ct), RegistryReportFormat.Csv, ct,
            paymentFilter: GetRegistryPaymentFilter(refinements, sortBy, sortDir));
    }

    [HttpGet("export.xls")]
    public async Task<IActionResult> ExportRegistryExcel(
        [FromQuery] int? clientId,
        [FromQuery] int? legalEntityId,
        [FromQuery] ClientCaseStatus? status,
        [FromQuery] string? search,
        [FromQuery] int? responsibleUserId,
        [FromQuery] string? caseType,
        [FromQuery] string? priority,
        [FromQuery] DateTime? from,
        [FromQuery] DateTime? to,
        [FromQuery] decimal? minFee,
        [FromQuery] decimal? maxFee,
        [FromQuery] string? sortBy,
        [FromQuery] string? sortDir,
        [FromQuery] string? scope = null,
        [FromQuery] string? activity = null,
        [FromQuery] int? inactiveDays = null,
        CancellationToken ct = default,
        [FromQuery] CaseRegistryRefinements? refinements = null)
    {
        return await WriteRegistryReportAsync(() => ResolveRegistryExportQueryAsync(
            clientId,
            legalEntityId,
            status,
            search,
            responsibleUserId,
            caseType,
            priority,
            from,
            to,
            minFee,
            maxFee,
            sortBy,
            sortDir,
            scope,
            activity,
            inactiveDays,
            refinements,
            ct), RegistryReportFormat.Excel, ct,
            paymentFilter: GetRegistryPaymentFilter(refinements, sortBy, sortDir));
    }

    [HttpGet("export.pdf")]
    public async Task<IActionResult> ExportRegistryPdf(
        [FromQuery] int? clientId,
        [FromQuery] int? legalEntityId,
        [FromQuery] ClientCaseStatus? status,
        [FromQuery] string? search,
        [FromQuery] int? responsibleUserId,
        [FromQuery] string? caseType,
        [FromQuery] string? priority,
        [FromQuery] DateTime? from,
        [FromQuery] DateTime? to,
        [FromQuery] decimal? minFee,
        [FromQuery] decimal? maxFee,
        [FromQuery] string? sortBy,
        [FromQuery] string? sortDir,
        [FromQuery] string? scope = null,
        [FromQuery] string? activity = null,
        [FromQuery] int? inactiveDays = null,
        CancellationToken ct = default,
        [FromQuery] CaseRegistryRefinements? refinements = null)
    {
        return await WriteRegistryPdfAsync(() => ResolveRegistryExportQueryAsync(
            clientId,
            legalEntityId,
            status,
            search,
            responsibleUserId,
            caseType,
            priority,
            from,
            to,
            minFee,
            maxFee,
            sortBy,
            sortDir,
            scope,
            activity,
            inactiveDays,
            refinements,
            ct), ct, GetRegistryPaymentFilter(refinements, sortBy, sortDir));
    }

    public sealed record RegistryPrintSettingsDto(bool ShowGeneratedAt);
    public sealed record RegistryPrintSettingsRequest(bool? ShowGeneratedAt);

    private async Task<bool> CanManageRegistryPrintAsync(CancellationToken ct)
        => (await _db.ResolveSectionAccessAsync(User, RolePermissionCatalog.Cases, ct, requireApprovedUser: true))
            ?.Visibility.IsAdmin == true;

    private async Task<bool> ShowRegistryGeneratedAtAsync(CancellationToken ct)
        => !await ReportDisplaySettings.Hidden(_db, ReportDisplaySettings.RegistryGeneratedAt).AnyAsync(ct);

    [Authorize(Policy = "Admin")]
    [HttpGet("print/settings")]
    public async Task<ActionResult<RegistryPrintSettingsDto>> GetRegistryPrintSettings(CancellationToken ct)
    {
        if (!await CanManageRegistryPrintAsync(ct)) return Forbid();
        Response.Headers.CacheControl = "no-store";
        return Ok(new RegistryPrintSettingsDto(await ShowRegistryGeneratedAtAsync(ct)));
    }

    [Authorize(Policy = "Admin")]
    [HttpPut("print/settings")]
    public async Task<ActionResult<RegistryPrintSettingsDto>> UpdateRegistryPrintSettings(
        [FromBody] RegistryPrintSettingsRequest request, CancellationToken ct)
    {
        if (!await CanManageRegistryPrintAsync(ct)) return Forbid();
        if (request?.ShowGeneratedAt is not bool show)
            return BadRequest("Укажите, выводить ли дату и время формирования реестра.");
        await ReportDisplaySettings.SetAsync(_db, ReportDisplaySettings.RegistryGeneratedAt, show, ct);
        return Ok(new RegistryPrintSettingsDto(show));
    }

    [HttpGet("print")]
    public async Task<IActionResult> PrintRegistry(
        [FromQuery] int? clientId,
        [FromQuery] int? legalEntityId,
        [FromQuery] ClientCaseStatus? status,
        [FromQuery] string? search,
        [FromQuery] int? responsibleUserId,
        [FromQuery] string? caseType,
        [FromQuery] string? priority,
        [FromQuery] DateTime? from,
        [FromQuery] DateTime? to,
        [FromQuery] decimal? minFee,
        [FromQuery] decimal? maxFee,
        [FromQuery] string? sortBy,
        [FromQuery] string? sortDir,
        [FromQuery] string? scope = null,
        [FromQuery] string? activity = null,
        [FromQuery] int? inactiveDays = null,
        CancellationToken ct = default,
        [FromQuery] CaseRegistryRefinements? refinements = null,
        [FromQuery] string[]? printColumns = null)
    {
        return await WriteRegistryReportAsync(() => ResolveRegistryExportQueryAsync(
            clientId,
            legalEntityId,
            status,
            search,
            responsibleUserId,
            caseType,
            priority,
            from,
            to,
            minFee,
            maxFee,
            sortBy,
            sortDir,
            scope,
            activity,
            inactiveDays,
            refinements,
            ct), RegistryReportFormat.Print, ct,
            paymentFilter: GetRegistryPaymentFilter(refinements, sortBy, sortDir), printColumns: printColumns);
    }

    private async Task<RegistryReportQuery> ResolveRegistryExportQueryAsync(
        int? clientId,
        int? legalEntityId,
        ClientCaseStatus? status,
        string? search,
        int? responsibleUserId,
        string? caseType,
        string? priority,
        DateTime? from,
        DateTime? to,
        decimal? minFee,
        decimal? maxFee,
        string? sortBy,
        string? sortDir,
        string? scope,
        string? activity,
        int? inactiveDays,
        CaseRegistryRefinements? refinements,
        CancellationToken ct)
    {
        if (await RequireCasesPermissionAsync(static permission => permission.CanExport, ct) is { } forbidden)
        {
            return new(forbidden);
        }

        var visibility = await ResolveCasesVisibilityAsync(ct);
        if (visibility is null)
        {
            return new(Unauthorized());
        }

        if (GetRegistryDateRangeError(refinements) is { } dateRangeError)
        {
            return new(BadRequest(dateRangeError));
        }

        if (!AreValidResponsibleUserIds(refinements?.ResponsibleUserIds))
        {
            return new(BadRequest(new { message = InvalidResponsibleUserIdsMessage }));
        }

        if (activity?.Trim().ToLowerInvariant() is "active" or "inactive" && !await CanViewAllCaseTasksAsync(ct))
        {
            return new(Forbid());
        }

        var paymentsVisibility = (await ResolveCaseMoneyAccessAsync(ct))?.Visibility;
        var canViewFinance = paymentsVisibility is not null;
        if (canViewFinance && GetRegistryPaymentRangeError(refinements) is { } paymentRangeError)
        {
            return new(BadRequest(paymentRangeError));
        }
        var effectiveInactiveDays = await ResolveRegistryInactiveDaysAsync(activity, inactiveDays, ct);
        var filterTimeZone = await ResolveRegistryFilterTimeZoneAsync(refinements, ct);
        var registryQuery = BuildRegistryQuery(
                visibility,
                clientId,
                legalEntityId,
                status,
                search,
                responsibleUserId,
                caseType,
                priority,
                from,
                to,
                canViewFinance ? minFee : null,
                canViewFinance ? maxFee : null,
                canViewFinance || !string.Equals(sortBy, "feeAmount", StringComparison.OrdinalIgnoreCase) ? sortBy : null,
                sortDir,
                scope,
                activity,
                effectiveInactiveDays,
                refinements,
                filterTimeZone)
            .AsNoTracking();
        var contractLinks = await ResolveRegistryContractLinksAsync(ct);
        registryQuery = ApplyRegistryContractFilters(registryQuery, contractLinks, refinements?.ContractNumber, sortBy, sortDir);
        return new RegistryReportQuery(registryQuery, paymentsVisibility, contractLinks, null);
    }

    private async Task<List<ClientCase>> LoadRegistryExportBatchAsync(
        IQueryable<ClientCase> query, DataVisibilityAccess? paymentsVisibility, CancellationToken ct, IQueryable<int> registryCaseIds,
        IQueryable<ClientCaseContract>? contractLinks)
    {
        var items = await SelectRegistryCaseRows(query, includeAuditTimestamp: _db.UseObjectAuditModel)
            .ToListAsync(ct);
        if (paymentsVisibility is not null)
        {
            await ApplyFinanceSummaryAsync(items, ct, paymentsVisibility, registryCaseIds);
        }
        else
        {
            HideCaseFinanceData(items);
        }
        await PopulateRegistryContractNumbersAsync(items, contractLinks, ct);
        await ApplyTaskSummaryAsync(items, ct, includeInactivityControlSummary: true);
        PopulateResponsibleViewAliases(items);

        return items;
    }

    private IQueryable<ClientCase> BuildRegistryQuery(
        DataVisibilityAccess visibility,
        int? clientId,
        int? legalEntityId,
        ClientCaseStatus? status,
        string? search,
        int? responsibleUserId,
        string? caseType,
        string? priority,
        DateTime? from,
        DateTime? to,
        decimal? minFee,
        decimal? maxFee,
        string? sortBy,
        string? sortDir,
        string? scope,
        string? activity,
        int? inactiveDays,
        CaseRegistryRefinements? refinements = null,
        TimeZoneInfo? filterTimeZone = null)
    {
        var query = _db.ClientCases.AsQueryable()
            .ApplyClientCaseVisibility(visibility)
            .ApplyCaseRegistryScope(scope, visibility.UserId)
            .ApplyCaseFilters(clientId, legalEntityId, status, search, responsibleUserId, caseType, priority, from, to, minFee, maxFee)
            .ApplyCaseActivityFilter(
                activity,
                inactiveDays,
                _db.TaskJournalItems.IgnoreQueryFilters().WithoutCaseControls(),
                _db.TaskJournalItems.NonControlComments(),
                _db.ClientCaseDocuments,
                _db.ClientCaseCourtEvents);
        if (refinements?.ResponsibleUserIds is { Length: > 0 } responsibleUserIds)
        {
            var selectedUserIds = responsibleUserIds.Distinct().ToArray();
            query = query.Where(item => item.ResponsibleUserId.HasValue && selectedUserIds.Contains(item.ResponsibleUserId.Value));
        }
        if (refinements?.Stage?.Trim() is { Length: > 0 } stage)
        {
            query = query.Where(item => item.Stage == stage);
        }
        if (refinements?.DueFrom is { } dueFrom)
        {
            var start = dueFrom.ToDateTime(TimeOnly.MinValue, DateTimeKind.Utc);
            query = query.Where(item => item.DueDate >= start);
        }
        if (refinements?.DueTo is { } dueTo)
        {
            if (dueTo == DateOnly.MaxValue)
            {
                query = query.Where(item => item.DueDate.HasValue);
            }
            else
            {
                var end = dueTo.AddDays(1).ToDateTime(TimeOnly.MinValue, DateTimeKind.Utc);
                query = query.Where(item => item.DueDate < end);
            }
        }
        if (refinements is not null)
        {
            query = ApplyRegistryTextFilters(query, refinements);
            query = ApplyRegistryTimestampFilters(query, refinements, filterTimeZone);
        }

        if (string.Equals(sortBy, "courtCaseNumber", StringComparison.OrdinalIgnoreCase))
        {
            var withMissingNumberLast = query.OrderBy(item => string.IsNullOrWhiteSpace(item.CourtCaseNumber));
            var byCourtNumber = string.Equals(sortDir, "desc", StringComparison.OrdinalIgnoreCase)
                ? withMissingNumberLast.ThenByDescending(item => string.IsNullOrWhiteSpace(item.CourtCaseNumber) ? string.Empty : item.CourtCaseNumber)
                : withMissingNumberLast.ThenBy(item => string.IsNullOrWhiteSpace(item.CourtCaseNumber) ? string.Empty : item.CourtCaseNumber);
            return byCourtNumber.ThenBy(item => item.Id);
        }

        if (!_db.UseObjectAuditModel || !string.Equals(sortBy, "updatedAt", StringComparison.OrdinalIgnoreCase))
        {
            return query.ApplyCaseSort(sortBy, sortDir).ThenBy(item => item.Id);
        }

        // Old records can have no audit timestamp. Keep them last on both providers,
        // with a stable order when timestamp values match across page boundaries.
        var withMissingLast = query.OrderBy(item => EF.Property<DateTime?>(item, "UpdatedAt") == null);
        return string.Equals(sortDir, "desc", StringComparison.OrdinalIgnoreCase)
            ? withMissingLast.ThenByDescending(item => EF.Property<DateTime?>(item, "UpdatedAt")).ThenBy(item => item.Id)
            : withMissingLast.ThenBy(item => EF.Property<DateTime?>(item, "UpdatedAt")).ThenBy(item => item.Id);
    }

    private static IQueryable<ClientCase> ApplyRegistryTextFilters(IQueryable<ClientCase> query, CaseRegistryRefinements filters)
    {
        if (filters.CaseNumber?.Trim().ToLowerInvariant() is { Length: > 0 } number)
        {
            query = query.Where(item => CaseSearchText.Lower(item.CaseNumber)!.Contains(number));
        }
        if (filters.CaseTitle?.Trim().ToLowerInvariant() is { Length: > 0 } title)
        {
            query = query.Where(item => CaseSearchText.Lower(item.Title)!.Contains(title));
        }
        if (filters.ClientName?.Trim().ToLowerInvariant() is { Length: > 0 } client)
        {
            query = query.Where(item =>
                (item.Client != null && CaseSearchText.Lower(item.Client.Name)!.Contains(client)) ||
                (item.LegalEntity != null &&
                    (CaseSearchText.Lower(item.LegalEntity.ShortName)!.Contains(client) ||
                        (item.LegalEntity.FullName != null && CaseSearchText.Lower(item.LegalEntity.FullName)!.Contains(client)))));
        }
        if (filters.CourtName?.Trim().ToLowerInvariant() is { Length: > 0 } court)
        {
            query = query.Where(item => CaseSearchText.Lower(item.CourtName)!.Contains(court));
        }
        if (filters.CourtCaseNumber?.Trim().ToLowerInvariant() is { Length: > 0 } courtNumber)
        {
            query = query.Where(item => CaseSearchText.Lower(item.CourtCaseNumber)!.Contains(courtNumber));
        }
        return query;
    }

    private IQueryable<ClientCase> ApplyRegistryTimestampFilters(
        IQueryable<ClientCase> query,
        CaseRegistryRefinements refinements,
        TimeZoneInfo? filterTimeZone)
    {
        if (refinements.CreatedFrom is { } createdFrom)
        {
            var start = createdFrom.ToDateTime(TimeOnly.MinValue, DateTimeKind.Utc);
            query = query.Where(item => item.CreatedAt >= start);
        }
        if (refinements.CreatedTo is { } createdTo && createdTo < DateOnly.MaxValue)
        {
            var end = createdTo.AddDays(1).ToDateTime(TimeOnly.MinValue, DateTimeKind.Utc);
            query = query.Where(item => item.CreatedAt < end);
        }
        if (filterTimeZone is null) return query;

        if (refinements.HearingFrom is { } hearingFrom)
        {
            var start = CalendarTimeZoneHelper.FromUserLocalToUtc(hearingFrom.ToDateTime(TimeOnly.MinValue), filterTimeZone);
            query = query.Where(item => item.NextHearingAt >= start);
        }
        if (refinements.HearingTo is { } hearingTo)
        {
            if (hearingTo == DateOnly.MaxValue)
            {
                query = query.Where(item => item.NextHearingAt.HasValue);
            }
            else
            {
                var end = CalendarTimeZoneHelper.FromUserLocalToUtc(hearingTo.AddDays(1).ToDateTime(TimeOnly.MinValue), filterTimeZone);
                query = query.Where(item => item.NextHearingAt < end);
            }
        }

        if (refinements is { UpdatedFrom: null, UpdatedTo: null }) return query;
        if (!_db.UseObjectAuditModel) return query.Where(_ => false);

        if (refinements.UpdatedFrom is { } updatedFrom)
        {
            var start = CalendarTimeZoneHelper.FromUserLocalToUtc(updatedFrom.ToDateTime(TimeOnly.MinValue), filterTimeZone);
            query = query.Where(item => EF.Property<DateTime?>(item, "UpdatedAt") >= start);
        }
        if (refinements.UpdatedTo is { } updatedTo)
        {
            if (updatedTo == DateOnly.MaxValue)
            {
                query = query.Where(item => EF.Property<DateTime?>(item, "UpdatedAt") != null);
            }
            else
            {
                var end = CalendarTimeZoneHelper.FromUserLocalToUtc(updatedTo.AddDays(1).ToDateTime(TimeOnly.MinValue), filterTimeZone);
                query = query.Where(item => EF.Property<DateTime?>(item, "UpdatedAt") < end);
            }
        }
        return query;
    }

    private async Task<TimeZoneInfo?> ResolveRegistryFilterTimeZoneAsync(CaseRegistryRefinements? refinements, CancellationToken ct)
        => refinements is { UpdatedFrom: not null } or { UpdatedTo: not null }
            or { HearingFrom: not null } or { HearingTo: not null }
            ? (await ResolveCaseStatusClockAsync(ct)).TimeZone
            : null;

    private static string? GetRegistryDateRangeError(CaseRegistryRefinements? refinements) => refinements switch
    {
        { DueFrom: { } start, DueTo: { } end } when start > end => InvalidRegistryDueRangeMessage,
        { HearingFrom: { } start, HearingTo: { } end } when start > end =>
            "Начало периода заседаний должно быть не позже его окончания.",
        { CreatedFrom: { } start, CreatedTo: { } end } when start > end =>
            "Начало периода создания дела должно быть не позже его окончания.",
        { UpdatedFrom: { } start, UpdatedTo: { } end } when start > end =>
            "Начало периода обновления дела должно быть не позже его окончания.",
        _ => null,
    };

    private async Task<int?> ResolveRegistryInactiveDaysAsync(
        string? activity,
        int? inactiveDays,
        CancellationToken ct)
    {
        var normalizedActivity = activity?.Trim().ToLowerInvariant();
        if (normalizedActivity is not ("inactive" or "active"))
        {
            return inactiveDays;
        }

        if (inactiveDays.HasValue)
        {
            return Math.Clamp(inactiveDays.Value, 1, 365);
        }

        var configuredValue = await _db.SystemSettings
            .AsNoTracking()
            .Where(setting => setting.Key == CaseInactivityAutomationDaysSettingKey)
            .Select(setting => setting.Value)
            .SingleOrDefaultAsync(ct);

        return int.TryParse(configuredValue, NumberStyles.Integer, CultureInfo.InvariantCulture, out var configuredDays)
            ? Math.Clamp(configuredDays, 1, 365)
            : 14;
    }

    private static IQueryable<ClientCase> ApplyCourtRegistryFilters(
        IQueryable<ClientCase> query,
        bool courtOnly,
        string? courtState,
        string? courtInstance,
        DateTime now)
    {
        if (courtOnly)
        {
            query = query.Where(item =>
                item.CourtName != string.Empty
                || (item.OurCourtRole != null && item.OurCourtRole != string.Empty)
                || item.CourtCaseNumber != string.Empty
                || item.JudicialUid != string.Empty
                || item.CourtUrl != string.Empty
                || item.NextHearingAt != null
                || item.CourtInstances.Any()
                || item.CourtEvents.Any()
                || item.CourtParties.Any(courtParty => !courtParty.IsArchived));
        }

        var normalizedInstance = courtInstance?.Trim().ToLowerInvariant();
        if (normalizedInstance is "first" or "appeal" or "cassation" or "supervision" or "supreme")
        {
            query = normalizedInstance == "first"
                ? query.Where(item =>
                    item.CourtInstances.Any(instance => instance.Instance == "first")
                    || (!item.CourtInstances.Any() && (
                        item.CourtName != string.Empty
                        || item.CourtCaseNumber != string.Empty
                        || item.JudicialUid != string.Empty
                        || item.CourtUrl != string.Empty)))
                : query.Where(item => item.CourtInstances.Any(instance => instance.Instance == normalizedInstance));
        }

        return courtState?.Trim().ToLowerInvariant() switch
        {
            "upcoming" => query.Where(item => item.NextHearingAt != null && item.NextHearingAt >= now),
            "soon" => query.Where(item => item.NextHearingAt != null && item.NextHearingAt >= now && item.NextHearingAt <= now.AddDays(14)),
            "overdue" => query.Where(item => item.NextHearingAt != null && item.NextHearingAt < now),
            "without-hearing" => query.Where(item => item.NextHearingAt == null),
            "under-control" => query.Where(item => item.IsUnderControl),
            _ => query,
        };
    }

    private static IQueryable<ClientCase> ApplyOurCourtRoleFilter(IQueryable<ClientCase> query, string? role)
    {
        return role?.Trim().ToLowerInvariant() switch
        {
            "claimant" => query.Where(item => item.OurCourtRole == "claimant"),
            "respondent" => query.Where(item => item.OurCourtRole == "respondent"),
            "third-party" => query.Where(item => item.OurCourtRole == "third-party"),
            "unknown" => query.Where(item => item.OurCourtRole == null || item.OurCourtRole == ""),
            _ => query,
        };
    }

    private static bool AreValidCourtClaimAmountBounds(decimal? minAmount, decimal? maxAmount)
    {
        const decimal maximum = 999999999999.99m;
        return (!minAmount.HasValue || minAmount.Value >= 0m && minAmount.Value <= maximum && decimal.Round(minAmount.Value, 2) == minAmount.Value)
            && (!maxAmount.HasValue || maxAmount.Value >= 0m && maxAmount.Value <= maximum && decimal.Round(maxAmount.Value, 2) == maxAmount.Value)
            && (!minAmount.HasValue || !maxAmount.HasValue || minAmount.Value <= maxAmount.Value);
    }

    private static IQueryable<ClientCase> ApplyCourtClaimAmountFilter(IQueryable<ClientCase> query, decimal? minAmount, decimal? maxAmount)
    {
        if (minAmount.HasValue) query = query.Where(item => item.CourtClaimAmount >= minAmount.Value);
        if (maxAmount.HasValue) query = query.Where(item => item.CourtClaimAmount <= maxAmount.Value);
        return query;
    }

    private async Task PopulateCourtInstanceKeysAsync(IReadOnlyList<ClientCase> items, CancellationToken ct)
    {
        if (items.Count == 0)
        {
            return;
        }

        var ids = items.Select(static item => item.Id).ToArray();
        var instanceRows = await _db.ClientCaseCourtInstances
            .AsNoTracking()
            .Where(instance => ids.Contains(instance.ClientCaseId))
            .Select(instance => new { instance.ClientCaseId, instance.Instance })
            .ToListAsync(ct);
        var byCase = instanceRows
            .GroupBy(static instance => instance.ClientCaseId)
            .ToDictionary(
                static group => group.Key,
                static group => group.Select(static instance => instance.Instance)
                    .Where(static value => !string.IsNullOrWhiteSpace(value))
                    .Distinct(StringComparer.OrdinalIgnoreCase)
                    .ToList());

        foreach (var item in items)
        {
            item.CourtInstanceKeys = byCase.GetValueOrDefault(item.Id) ?? new List<string>();
            if (item.CourtInstanceKeys.Count == 0
                && (!string.IsNullOrWhiteSpace(item.CourtName)
                    || !string.IsNullOrWhiteSpace(item.CourtCaseNumber)
                    || !string.IsNullOrWhiteSpace(item.JudicialUid)
                    || !string.IsNullOrWhiteSpace(item.CourtUrl)))
            {
                item.CourtInstanceKeys.Add("first");
            }
        }
    }

    private static bool IsDateOnlyHearing(IEnumerable<ClientCaseCourtEvent> matches)
    {
        // Midnight alone does not distinguish an appointment from a date without a time.
        var active = matches.Where(item => item.MovementStatus != CourtSyncNormalization.MovementStatuses.Cancelled
            && item.MovementStatus != CourtSyncNormalization.MovementStatuses.Archived
            && item.MovementStatus != CourtSyncNormalization.MovementStatuses.Postponed).ToList();
        return active.Count > 0 && active.All(item => item.AllDay);
    }

    private static async Task<IQueryable<ClientCase>> OrderRegistryHearingsAsync(
        IQueryable<ClientCase> query, TimeZoneInfo zone, string? direction, CancellationToken ct)
    {
        // Only date-only candidates need a different key. Timed hearings remain UTC instants.
        // Project matching events together so parallel appeals cannot supply a false date-only flag.
        var candidates = await query.AsNoTracking()
            .Where(c => c.NextHearingAt != null && c.CourtEvents.Any(e => e.AllDay
                && e.EventType == CourtSyncNormalization.EventTypes.Hearing && e.ScheduledAt == c.NextHearingAt))
            .SelectMany(c => c.CourtEvents, (c, e) => new { Case = c, Event = e })
            .Where(row => row.Event.EventType == CourtSyncNormalization.EventTypes.Hearing
                && row.Event.ScheduledAt == row.Case.NextHearingAt)
            .Select(row => new
            {
                row.Case.Id,
                row.Case.CourtUrl,
                Hearing = new ClientCaseCourtEvent
                {
                    ScheduledAt = row.Event.ScheduledAt,
                    AllDay = row.Event.AllDay,
                    MovementStatus = row.Event.MovementStatus,
                    SourceType = row.Event.SourceType,
                    SourceUrl = row.Event.SourceUrl,
                    CourtInstance = row.Event.CourtInstance,
                },
            }).ToListAsync(ct);
        if (candidates.Count == 0) return query;

        // UTC offsets can differ across dates (DST). SQL orders by local midnight converted to UTC
        // before Skip/Take, with one conditional per distinct offset, not one query per day.
        var dateOnly = candidates.GroupBy(row => new { row.Id, row.CourtUrl, Day = row.Hearing.ScheduledAt.Date })
            .Where(group =>
            {
                var primary = new ClientCase { CourtUrl = group.Key.CourtUrl };
                return IsDateOnlyHearing(group.Select(row => row.Hearing)
                    .Where(e => ClientCaseDeadlineTaskSyncService.ReplacesPrimaryHearing(primary, e)));
            })
            .GroupBy(group => (CalendarTimeZoneHelper.FromUserLocalToUtc(group.Key.Day, zone) - group.Key.Day).TotalMinutes);
        var keys = query.Select(item => new { Case = item, Time = item.NextHearingAt });
        foreach (var offset in dateOnly)
        {
            var ids = offset.Select(group => group.Key.Id).ToArray();
            var minutes = offset.Key;
            keys = keys.Select(row => new
            {
                row.Case,
                Time = ids.Contains(row.Case.Id) ? row.Case.NextHearingAt!.Value.Date.AddMinutes(minutes) : row.Time,
            });
        }
        var ordered = string.Equals(direction, "desc", StringComparison.OrdinalIgnoreCase)
            ? keys.OrderByDescending(row => row.Time)
            : keys.OrderBy(row => row.Time);
        return ordered.ThenBy(row => row.Case.Id).Select(row => row.Case);
    }

    private async Task PopulateRegistryHearingsAsync(IReadOnlyList<ClientCase> items, CancellationToken ct)
    {
        var now = DateTime.UtcNow;
        var scheduled = items.Where(item => item.NextHearingAt.HasValue).ToList();
        if (scheduled.Count == 0) return;

        var caseIds = scheduled.Select(item => item.Id).ToArray();
        var hearingTimes = scheduled.Select(item => item.NextHearingAt!.Value).Distinct().ToArray();
        var events = await _db.ClientCaseCourtEvents.AsNoTracking()
            .Where(item => caseIds.Contains(item.ClientCaseId)
                && hearingTimes.Contains(item.ScheduledAt)
                && item.EventType == CourtSyncNormalization.EventTypes.Hearing)
            .Select(item => new ClientCaseCourtEvent
            {
                ClientCaseId = item.ClientCaseId,
                ScheduledAt = item.ScheduledAt,
                AllDay = item.AllDay,
                MovementStatus = item.MovementStatus,
                HearingOutcome = item.HearingOutcome,
                HearingOutcomeRecordedAt = item.HearingOutcomeRecordedAt,
                SourceType = item.SourceType,
                SourceUrl = item.SourceUrl,
                CourtInstance = item.CourtInstance,
            })
            .ToListAsync(ct);
        var byCaseAndTime = events.ToLookup(item => (item.ClientCaseId, item.ScheduledAt));
        foreach (var clientCase in scheduled)
        {
            var time = clientCase.NextHearingAt!.Value;
            var matches = byCaseAndTime[(clientCase.Id, time)]
                .Where(item => ClientCaseDeadlineTaskSyncService.ReplacesPrimaryHearing(clientCase, item));
            clientCase.NextHearingAllDay = IsDateOnlyHearing(matches);
            if (time > now) continue;
            clientCase.NextHearingOutcome = matches
                .Where(item => item.HearingOutcome != null)
                .OrderByDescending(item => item.HearingOutcomeRecordedAt)
                .Select(item => item.HearingOutcome)
                .FirstOrDefault();
        }
    }

    private static IQueryable<ClientCase> SelectRegistryCaseRows(IQueryable<ClientCase> query, bool includeAuditTimestamp = false)
        => query.Select(item => new ClientCase
        {
            Id = item.Id,
            ClientId = item.ClientId,
            Client = item.Client == null
                ? null
                : new Client
                {
                    Id = item.Client.Id,
                    Name = item.Client.Name,
                    ResponsibleUserId = item.Client.ResponsibleUserId,
                },
            LegalEntityId = item.LegalEntityId,
            LegalEntity = item.LegalEntity == null
                ? null
                : new LegalEntity
                {
                    Id = item.LegalEntity.Id,
                    ShortName = item.LegalEntity.ShortName,
                    FullName = item.LegalEntity.FullName,
                    ResponsibleUserId = item.LegalEntity.ResponsibleUserId,
                },
            CreatedAt = item.CreatedAt,
            AuditUpdatedAt = includeAuditTimestamp ? EF.Property<DateTime?>(item, "UpdatedAt") : null,
            CaseNumber = item.CaseNumber,
            CaseType = item.CaseType,
            Stage = item.Stage,
            ResponsibleUserId = item.ResponsibleUserId,
            ResponsibleUser = item.ResponsibleUser == null
                ? null
                : new User
                {
                    Id = item.ResponsibleUser.Id,
                    FullName = item.ResponsibleUser.FullName,
                    Email = item.ResponsibleUser.Email,
                },
            StartDate = item.StartDate,
            DueDate = item.DueDate,
            FeeAmount = item.FeeAmount,
            Priority = item.Priority,
            CourtName = item.CourtName,
            OurCourtRole = item.OurCourtRole,
            CourtClaimAmount = item.CourtClaimAmount,
            CourtAwardedAmount = item.CourtAwardedAmount,
            CourtStateFeeAmount = item.CourtStateFeeAmount,
            CourtCaseNumber = item.CourtCaseNumber,
            JudicialUid = item.JudicialUid,
            CourtUrl = item.CourtUrl,
            NextHearingAt = item.NextHearingAt,
            NextHearingConfirmedForAt = item.NextHearingConfirmedForAt,
            NextHearingConfirmedAt = item.NextHearingConfirmedAt,
            NextHearingConfirmedByUserId = item.NextHearingConfirmedByUserId,
            NextHearingConfirmedByName = item.NextHearingConfirmedByName,
            Claimant = item.Claimant,
            ClaimantInn = item.ClaimantInn,
            ClaimantOgrn = item.ClaimantOgrn,
            Defendant = item.Defendant,
            DefendantInn = item.DefendantInn,
            DefendantOgrn = item.DefendantOgrn,
            ThirdParties = item.ThirdParties,
            Representatives = item.Representatives,
            JudgeName = item.JudgeName,
            Courtroom = item.Courtroom,
            CourtSecretaryContacts = item.CourtSecretaryContacts,
            ClaimFiledAt = item.ClaimFiledAt,
            CourtRegisteredAt = item.CourtRegisteredAt,
            CourtDecisionAt = item.CourtDecisionAt,
            CourtDecisionEffectiveAt = item.CourtDecisionEffectiveAt,
            ExecutiveWritReceivedAt = item.ExecutiveWritReceivedAt,
            ExecutiveWritSubmittedAt = item.ExecutiveWritSubmittedAt,
            ExecutiveWritSubmittedTo = item.ExecutiveWritSubmittedTo,
            AppealDeadlineAt = item.AppealDeadlineAt,
            CassationDeadlineAt = item.CassationDeadlineAt,
            MotionDeadlineAt = item.MotionDeadlineAt,
            ObjectionDeadlineAt = item.ObjectionDeadlineAt,
            DocumentsSummary = item.DocumentsSummary,
            EventHistory = item.EventHistory,
            Strategy = item.Strategy,
            PositionReviewedAt = item.PositionReviewedAt,
            PositionReviewedByUserId = item.PositionReviewedByUserId,
            PositionReviewedByName = item.PositionReviewedByName,
            LastViewedAt = item.LastViewedAt,
            LastViewedByUserId = item.LastViewedByUserId,
            LastViewedByUserName = item.LastViewedByUserName,
            ActivityConfirmedAt = item.ActivityConfirmedAt,
            ActivityConfirmedByUserId = item.ActivityConfirmedByUserId,
            ActivityConfirmedByUserName = item.ActivityConfirmedByUserName,
            InactivityRemindersEnabled = item.InactivityRemindersEnabled,
            InactivityRemindersDisabledReason = item.InactivityRemindersDisabledReason,
            IsUnderControl = item.IsUnderControl,
            ControlMarkedAt = item.ControlMarkedAt,
            ControlMarkedByUserId = item.ControlMarkedByUserId,
            ControlMarkedByUserName = item.ControlMarkedByUserName,
            IsHiddenFromExecutor = item.IsHiddenFromExecutor,
            HiddenFromExecutorAt = item.HiddenFromExecutorAt,
            HiddenFromExecutorByUserId = item.HiddenFromExecutorByUserId,
            HiddenFromExecutorByUserName = item.HiddenFromExecutorByUserName,
            AccessRequestedAt = item.AccessRequestedAt,
            AccessRequestedByUserId = item.AccessRequestedByUserId,
            AccessRequestedByUserName = item.AccessRequestedByUserName,
            AccessRequestReason = item.AccessRequestReason,
            Description = item.Description,
            Status = item.Status,
            Title = item.Title,
        });

    private static IQueryable<ClientCase> ApplyClientCaseAccessManagementVisibility(
        IQueryable<ClientCase> query,
        DataVisibilityAccess visibility)
    {
        if (visibility.SeesAll)
        {
            return query;
        }

        var visibleUserIds = visibility.VisibleUserIds.ToArray();
        return query.Where(clientCase =>
            (clientCase.ResponsibleUserId.HasValue
                && visibleUserIds.Contains(clientCase.ResponsibleUserId.Value))
            || (clientCase.Client != null
                && clientCase.Client.ResponsibleUserId.HasValue
                && visibleUserIds.Contains(clientCase.Client.ResponsibleUserId.Value))
            || (clientCase.LegalEntity != null
                && clientCase.LegalEntity.ResponsibleUserId.HasValue
                && visibleUserIds.Contains(clientCase.LegalEntity.ResponsibleUserId.Value)));
    }

    private async Task<IReadOnlyList<int>> ResolveCaseAccessManagerUserIdsAsync(
        ClientCase clientCase,
        int requesterUserId,
        CancellationToken ct)
    {
        var targetUserIds = new HashSet<int>();
        AddIfPositive(targetUserIds, clientCase.ResponsibleUserId);
        AddIfPositive(targetUserIds, clientCase.Client?.ResponsibleUserId);
        AddIfPositive(targetUserIds, clientCase.LegalEntity?.ResponsibleUserId);

        var targetUsers = await _db.Users
            .AsNoTracking()
            .Where(item => targetUserIds.Contains(item.Id))
            .Select(item => new
            {
                item.Id,
                item.DepartmentId,
                item.Department,
            })
            .ToListAsync(ct);

        var candidates = await _db.Users
            .AsNoTracking()
            .Where(item => item.IsActive && item.IsApproved)
            .Select(item => new
            {
                item.Id,
                item.DepartmentId,
                item.Department,
                RoleName = item.Role != null ? item.Role.Name : string.Empty,
                Permission = item.Role == null
                    ? null
                    : item.Role.Permissions
                        .Where(permission => permission.Section == RolePermissionCatalog.Cases)
                        .Select(permission => new
                        {
                            permission.CanView,
                            permission.CanEdit,
                            permission.ViewScope,
                        })
                        .FirstOrDefault(),
            })
            .ToListAsync(ct);

        return candidates
            .Where(candidate => candidate.Id != requesterUserId)
            .Where(candidate =>
            {
                var isAdmin = string.Equals(candidate.RoleName, "admin", StringComparison.OrdinalIgnoreCase);
                if (!isAdmin && candidate.Permission is not { CanView: true, CanEdit: true })
                {
                    return false;
                }

                var scope = isAdmin
                    ? DataVisibilityScope.All
                    : DataVisibilityScope.Normalize(candidate.Permission?.ViewScope, DataVisibilityScope.Own);

                if (string.Equals(scope, DataVisibilityScope.All, StringComparison.OrdinalIgnoreCase))
                {
                    return true;
                }

                if (string.Equals(scope, DataVisibilityScope.Own, StringComparison.OrdinalIgnoreCase))
                {
                    return targetUserIds.Contains(candidate.Id);
                }

                if (!string.Equals(scope, DataVisibilityScope.Department, StringComparison.OrdinalIgnoreCase))
                {
                    return false;
                }

                var candidateDepartment = candidate.Department?.Trim();
                return targetUsers.Any(target =>
                    (candidate.DepartmentId.HasValue
                        && target.DepartmentId.HasValue
                        && candidate.DepartmentId.Value == target.DepartmentId.Value)
                    || (!string.IsNullOrWhiteSpace(candidateDepartment)
                        && !string.IsNullOrWhiteSpace(target.Department)
                        && string.Equals(candidateDepartment, target.Department.Trim(), StringComparison.Ordinal)));
            })
            .Select(candidate => candidate.Id)
            .Distinct()
            .OrderBy(id => id)
            .ToArray();
    }

    private async Task AddCaseUserNotificationAsync(
        int recipientUserId,
        string type,
        string eventKey,
        string title,
        string body,
        string tone,
        ClientCase clientCase,
        object? metadata,
        CancellationToken ct)
    {
        var notificationService = _notificationService ?? CreateFallbackNotificationService();
        await notificationService.NotifyAsync(
            new NotificationEventEnvelope(
                recipientUserId,
                type,
                eventKey,
                title,
                body,
                "case",
                clientCase.Id,
                null,
                tone,
                metadata),
            ct);
    }

    private NotificationService CreateFallbackNotificationService()
        => new(
            _db,
            _configuration,
            new NoopEmailService(),
            new NoopTelegramNotificationService(),
            NullLogger<NotificationService>.Instance);

    private sealed class NoopEmailService : IEmailService
    {
        public Task SendRegistrationPendingEmailAsync(string toEmail, string fullName) => Task.CompletedTask;
        public Task SendRegistrationApprovedEmailAsync(string toEmail, string fullName) => Task.CompletedTask;
        public Task SendRegistrationRejectedEmailAsync(string toEmail, string fullName, string? reason) => Task.CompletedTask;
        public Task SendAdminNewRegistrationNotificationAsync(string adminEmail, string newUserFullName, string newUserEmail) => Task.CompletedTask;

        public Task SendEmailAsync(
            string toEmail,
            string subject,
            string body,
            bool isHtml = false,
            CancellationToken cancellationToken = default,
            EmailSendSettings? settings = null)
            => Task.CompletedTask;

        public Task SendEmailWithAttachmentAsync(string toEmail, string subject, string body, string attachmentFileName, byte[] attachmentBytes, string attachmentContentType)
            => Task.CompletedTask;
    }

    private sealed class NoopTelegramNotificationService : ITelegramNotificationService
    {
        public Task<TelegramSendResult> SendMessageAsync(long chatId, string text, CancellationToken cancellationToken = default)
            => Task.FromResult(new TelegramSendResult(true, NotificationDeliveryStatus.Sent));

        public Task<TelegramSendResult> SendMessageWithTokenAsync(
            long chatId,
            string text,
            string botToken,
            CancellationToken cancellationToken = default,
            TelegramBotConnectionSettings? connection = null)
            => Task.FromResult(new TelegramSendResult(true, NotificationDeliveryStatus.Sent));

        public Task<TelegramNotificationSettingsDto> GetSettingsAsync(CancellationToken cancellationToken = default)
            => Task.FromResult(new TelegramNotificationSettingsDto());
    }

    private static void AddIfPositive(ISet<int> values, int? value)
    {
        if (value.HasValue && value.Value > 0)
        {
            values.Add(value.Value);
        }
    }

    private static string BuildCaseNotificationTitle(ClientCase clientCase)
    {
        if (!string.IsNullOrWhiteSpace(clientCase.CaseNumber))
        {
            return $"№{clientCase.CaseNumber} · {clientCase.Title}";
        }

        return string.IsNullOrWhiteSpace(clientCase.Title)
            ? $"Дело #{clientCase.Id}"
            : clientCase.Title;
    }

    private Task<IReadOnlyCollection<int>> ResolveCaseNotificationRecipientIdsAsync(int clientCaseId, CancellationToken ct)
        => CaseNotificationRecipients.ResolveAsync(_db, clientCaseId, ct);

    private async Task AddCourtEventUserNotificationsAsync(
        ClientCase clientCase,
        ClientCaseCourtEvent courtEvent,
        string action,
        int? actorUserId,
        string actorName,
        CancellationToken ct)
    {
        if (ClientCaseStageClassifier.IsPretrial(clientCase))
        {
            return;
        }

        var recipientUserIds = await ResolveCaseNotificationRecipientIdsAsync(clientCase.Id, ct);
        if (_notificationService is not null)
        {
            await _notificationService.NotifyCaseCourtEventAsync(
                clientCase,
                courtEvent,
                action,
                actorName,
                actorUserId ?? 0,
                recipientUserIds,
                ct);
            return;
        }

        if (recipientUserIds.Count == 0)
        {
            return;
        }

        var isCreated = string.Equals(action, "created", StringComparison.OrdinalIgnoreCase);
        var isRescheduled = string.Equals(action, "rescheduled", StringComparison.OrdinalIgnoreCase);
        var title = isRescheduled
            ? $"Перенесено судебное заседание: {BuildCaseNotificationTitle(clientCase)}"
            : isCreated
                ? $"Новое судебное событие: {BuildCaseNotificationTitle(clientCase)}"
                : $"Обновлено судебное событие: {BuildCaseNotificationTitle(clientCase)}";
        var eventVersionTicks = (courtEvent.UpdatedAt ?? courtEvent.CreatedAt).Ticks;
        var eventKey = $"case:{clientCase.Id}:court-event:{courtEvent.Id}:{action}:{eventVersionTicks}";
        var metadata = new
        {
            clientCaseId = clientCase.Id,
            courtEventId = courtEvent.Id,
            action,
            actorUserId,
            eventType = courtEvent.EventType,
            movementStatus = courtEvent.MovementStatus,
            scheduledAt = courtEvent.ScheduledAt,
            courtName = courtEvent.CourtName,
            courtCaseNumber = courtEvent.CourtCaseNumber,
            clientCaseDocumentId = courtEvent.ClientCaseDocumentId,
            proceduralDeadlineId = courtEvent.ProceduralDeadlineId,
        };

        foreach (var recipientUserId in recipientUserIds.OrderBy(static id => id))
        {
            var recipientTimeZone = await CalendarTimeZoneHelper.ResolveUserTimeZoneAsync(_db, recipientUserId, ct);
            var body = BuildCourtEventNotificationBody(clientCase, courtEvent, isCreated, isRescheduled, actorName, recipientTimeZone);
            await AddCaseUserNotificationAsync(
                recipientUserId,
                UserNotificationTypes.CaseCourtEvent,
                eventKey,
                title,
                body,
                "cyan",
                clientCase,
                metadata,
                ct);
        }
    }

    private async Task NotifyCourtSyncFailedForCaseAsync(
        ClientCase clientCase,
        string providerName,
        string summary,
        int? actorUserId,
        string actorName,
        CancellationToken ct)
    {
        if (_notificationService is null || ClientCaseStageClassifier.IsPretrial(clientCase))
        {
            return;
        }

        if (clientCase.CourtSyncMonitoringEnabled
            && clientCase.CourtSyncFailureStartedAt is { } failureStartedAt
            && failureStartedAt <= DateTime.UtcNow.AddHours(-24))
        {
            await _notificationService.NotifyCourtSyncStalledAsync(clientCase, providerName, ct);
        }

        var recipients = await ResolveCaseNotificationRecipientIdsAsync(clientCase.Id, ct);
        if (recipients.Count == 0)
        {
            return;
        }

        await _notificationService.NotifyCourtSyncFailedAsync(
            clientCase,
            providerName,
            summary,
            actorName,
            CourtNotificationActorId(actorUserId),
            recipients,
            ct);
    }

    private static string BuildCourtEventNotificationBody(
        ClientCase clientCase,
        ClientCaseCourtEvent courtEvent,
        bool isCreated,
        bool isRescheduled,
        string actorName,
        TimeZoneInfo recipientTimeZone)
    {
        var builder = new StringBuilder()
            .Append(isRescheduled
                ? "Судебное заседание перенесено. Проверьте новую дату и подготовку."
                : isCreated ? "Добавлено судебное событие." : "Обновлено судебное событие.")
            .AppendLine()
            .Append("Дело: ")
            .Append(BuildCaseNotificationTitle(clientCase))
            .AppendLine()
            .Append("Событие: ")
            .Append(courtEvent.Title)
            .AppendLine()
            .Append("Дата: ")
            .Append(FormatCaseNotificationDate(courtEvent.ScheduledAt, courtEvent.AllDay, recipientTimeZone))
            .AppendLine()
            .Append("Автор: ")
            .Append(actorName);

        if (!string.IsNullOrWhiteSpace(courtEvent.CourtName))
        {
            builder
                .AppendLine()
                .Append("Суд: ")
                .Append(courtEvent.CourtName);
        }

        if (!string.IsNullOrWhiteSpace(courtEvent.CourtCaseNumber))
        {
            builder
                .AppendLine()
                .Append("Номер в суде: ")
                .Append(courtEvent.CourtCaseNumber);
        }

        if (!string.IsNullOrWhiteSpace(courtEvent.MovementStatus))
        {
            builder
                .AppendLine()
                .Append("Статус: ")
                .Append(courtEvent.MovementStatus);
        }

        return builder.ToString();
    }

    private async Task AddProceduralDeadlineUserNotificationsAsync(
        ClientCase clientCase,
        ClientCaseProceduralDeadline deadline,
        string action,
        int? actorUserId,
        string actorName,
        CancellationToken ct)
    {
        if (ClientCaseStageClassifier.IsPretrial(clientCase))
        {
            return;
        }

        var recipientUserIds = await ResolveCaseNotificationRecipientIdsAsync(clientCase.Id, ct);
        if (recipientUserIds.Count == 0)
        {
            return;
        }

        if (_notificationService is not null)
        {
            await _notificationService.NotifyCaseProceduralDeadlineAsync(
                clientCase,
                deadline,
                action,
                actorName,
                actorUserId ?? 0,
                recipientUserIds,
                ct);
            return;
        }

        var title = action switch
        {
            "created" => $"Новый процессуальный срок: {BuildCaseNotificationTitle(clientCase)}",
            "closed" => $"Закрыт процессуальный срок: {BuildCaseNotificationTitle(clientCase)}",
            _ => $"Обновлен процессуальный срок: {BuildCaseNotificationTitle(clientCase)}",
        };
        var eventVersionTicks = (deadline.UpdatedAt ?? deadline.CreatedAt).Ticks;
        var eventKey = $"case:{clientCase.Id}:procedural-deadline:{deadline.Id}:{action}:{eventVersionTicks}";
        var metadata = new
        {
            clientCaseId = clientCase.Id,
            proceduralDeadlineId = deadline.Id,
            action,
            actorUserId,
            deadlineType = deadline.DeadlineType,
            dueAt = deadline.DueAt,
            status = deadline.Status,
            warningDaysBefore = deadline.WarningDaysBefore,
            taskJournalItemId = deadline.TaskJournalItemId,
            clientCaseDocumentId = deadline.ClientCaseDocumentId,
            sourceType = deadline.SourceType,
            sourceId = deadline.SourceId,
        };

        foreach (var recipientUserId in recipientUserIds.OrderBy(static id => id))
        {
            var recipientTimeZone = await CalendarTimeZoneHelper.ResolveUserTimeZoneAsync(_db, recipientUserId, ct);
            var body = BuildProceduralDeadlineNotificationBody(clientCase, deadline, action, actorName, recipientTimeZone);
            await AddCaseUserNotificationAsync(
                recipientUserId,
                UserNotificationTypes.CaseProceduralDeadline,
                eventKey,
                title,
                body,
                "amber",
                clientCase,
                metadata,
                ct);
        }
    }

    private static string BuildProceduralDeadlineNotificationBody(
        ClientCase clientCase,
        ClientCaseProceduralDeadline deadline,
        string action,
        string actorName,
        TimeZoneInfo recipientTimeZone)
    {
        var actionText = action switch
        {
            "created" => "Добавлен процессуальный срок.",
            "closed" => "Процессуальный срок закрыт.",
            _ => "Процессуальный срок обновлен.",
        };
        var builder = new StringBuilder()
            .Append(actionText)
            .AppendLine()
            .Append("Дело: ")
            .Append(BuildCaseNotificationTitle(clientCase))
            .AppendLine()
            .Append("Срок: ")
            .Append(deadline.Title)
            .AppendLine()
            .Append("Дата: ")
            .Append(FormatCaseNotificationDate(deadline.DueAt, deadline.AllDay, recipientTimeZone))
            .AppendLine()
            .Append("Статус: ")
            .Append(deadline.Status)
            .AppendLine()
            .Append("Автор: ")
            .Append(actorName);

        if (!string.IsNullOrWhiteSpace(deadline.CloseReason))
        {
            builder
                .AppendLine()
                .Append("Причина закрытия: ")
                .Append(deadline.CloseReason);
        }

        if (!string.IsNullOrWhiteSpace(deadline.SourceType) && deadline.SourceId.HasValue)
        {
            builder
                .AppendLine()
                .Append("Источник: ")
                .Append(deadline.SourceType)
                .Append(" #")
                .Append(deadline.SourceId.Value);
        }

        return builder.ToString();
    }

    private static string FormatCaseNotificationDate(DateTime value, bool allDay, TimeZoneInfo recipientTimeZone)
    {
        var culture = CultureInfo.GetCultureInfo("ru-RU");
        if (allDay)
        {
            return DateTime.SpecifyKind(value.Date, DateTimeKind.Unspecified).ToString("dd.MM.yyyy", culture);
        }

        return CalendarTimeZoneHelper
            .ToUserLocal(CalendarTimeZoneHelper.NormalizeUtcInstant(value), recipientTimeZone)
            .ToString("dd.MM.yyyy HH:mm", culture);
    }

    private Task AddCaseDocumentUserNotificationsAsync(ClientCase clientCase, ClientCaseDocument document,
        string action, int? actorUserId, string actorName, CancellationToken ct)
        => CreateCaseDocumentNotifications().NotifyAsync(clientCase, document, action, actorUserId, actorName, ct);

    private CaseDocumentNotificationService CreateCaseDocumentNotifications()
        => new(_db, _notificationService, CreateFallbackNotificationService);

    private async Task AddCaseConversationUserNotificationsAsync(
        ClientCase clientCase,
        string message,
        int attachmentCount,
        int? actorUserId,
        string actorName,
        DateTime occurredAtUtc,
        CancellationToken ct)
    {
        var recipientUserIds = await ResolveCaseNotificationRecipientIdsAsync(clientCase.Id, ct);
        if (recipientUserIds.Count == 0)
        {
            return;
        }

        var notificationService = _notificationService ?? CreateFallbackNotificationService();
        await notificationService.NotifyCaseConversationAsync(
            clientCase,
            message,
            attachmentCount,
            actorName,
            actorUserId ?? 0,
            recipientUserIds,
            occurredAtUtc,
            ct);
    }

    private static string BuildCaseOwnerName(ClientCase clientCase)
        => clientCase.Client?.Name
            ?? clientCase.LegalEntity?.ShortName
            ?? clientCase.LegalEntity?.FullName
            ?? "Контрагент не указан";

    private static string BuildCaseAccessRequestNotificationBody(
        ClientCase clientCase,
        string actorName,
        string? reason)
    {
        var builder = new StringBuilder()
            .Append("Пользователь ")
            .Append(actorName)
            .Append(" запросил доступ к скрытому делу.")
            .AppendLine()
            .Append("Контрагент: ")
            .Append(BuildCaseOwnerName(clientCase))
            .AppendLine()
            .Append("Дело: ")
            .Append(BuildCaseNotificationTitle(clientCase));

        if (!string.IsNullOrWhiteSpace(reason))
        {
            builder
                .AppendLine()
                .Append("Причина: ")
                .Append(reason);
        }

        return builder.ToString();
    }

    private static string BuildCaseAccessResolutionNotificationBody(
        ClientCase clientCase,
        bool granted,
        string actorName,
        string? comment)
    {
        var builder = new StringBuilder()
            .Append(actorName)
            .Append(granted ? " разрешил доступ к делу." : " отклонил запрос доступа к делу.")
            .AppendLine()
            .Append("Контрагент: ")
            .Append(BuildCaseOwnerName(clientCase))
            .AppendLine()
            .Append("Дело: ")
            .Append(BuildCaseNotificationTitle(clientCase));

        if (!string.IsNullOrWhiteSpace(comment))
        {
            builder
                .AppendLine()
                .Append("Комментарий: ")
                .Append(comment);
        }

        return builder.ToString();
    }

    private static string CsvCell(string? value)
        => $"\"{(value ?? string.Empty).Replace("\"", "\"\"", StringComparison.Ordinal)}\"";

    private static string FormatUserGeneratedAt(DateTime localDateTime)
        => localDateTime.ToString("dd.MM.yyyy HH:mm", CultureInfo.GetCultureInfo("ru-RU"));

    private static string FormatUserExportTimestamp(DateTime localDateTime)
        => localDateTime.ToString("yyyyMMdd-HHmmss", CultureInfo.InvariantCulture);

    private static string Html(string? value)
        => WebUtility.HtmlEncode(value ?? string.Empty);

    private static string GetOwnerName(ClientCase clientCase)
        => FirstNonEmpty(clientCase.Client?.Name, clientCase.LegalEntity?.ShortName, clientCase.LegalEntity?.FullName, "—");

    private static string GetResponsibleName(ClientCase clientCase)
        => FirstNonEmpty(clientCase.ResponsibleUser?.FullName, "Ответственный владельца");

    private static string FirstNonEmpty(params string?[] values)
        => values.FirstOrDefault(value => !string.IsNullOrWhiteSpace(value))?.Trim() ?? string.Empty;

    private static string FormatRuDate(DateTime? value)
        => value.HasValue
            ? value.Value.ToString("dd.MM.yyyy", CultureInfo.GetCultureInfo("ru-RU"))
            : string.Empty;

    private static string FormatRuDateTime(DateTime? value, TimeZoneInfo timeZone)
        => value.HasValue
            ? CalendarTimeZoneHelper.FormatUserDateTime(value.Value, timeZone, culture: CultureInfo.GetCultureInfo("ru-RU"))
            : string.Empty;

    private static string FormatMoney(decimal value)
        => value.ToString("N2", CultureInfo.GetCultureInfo("ru-RU")) + " ₽";

    private static DateTime? GetLatestCaseActivityAt(ClientCase clientCase)
    {
        if (clientCase.LastMeaningfulActivityAt.HasValue)
        {
            return clientCase.LastMeaningfulActivityAt;
        }

        var values = new[]
        {
            clientCase.LastTaskAt,
            clientCase.ActivityConfirmedAt,
            clientCase.LastViewedAt,
        }.Where(value => value.HasValue).Select(value => value!.Value).ToArray();

        return values.Length == 0 ? null : values.Max();
    }

    private static string GetCaseStatusLabel(ClientCaseStatus status)
        => status switch
        {
            ClientCaseStatus.Open => "В работе",
            ClientCaseStatus.OnHold => "Приостановлено",
            ClientCaseStatus.Closed => "Закрыто",
            ClientCaseStatus.Lost => "Проиграно",
            _ => status.ToString(),
        };

    private static string GetPriorityLabel(string? priority)
        => priority?.Trim().ToLowerInvariant() switch
        {
            "low" => "Низкий",
            "normal" => "Обычный",
            "high" => "Высокий",
            "urgent" => "Критический",
            _ => priority ?? string.Empty,
        };

    [HttpGet("document-templates")]
    [HttpGet("/api/document-templates")]
    public async Task<ActionResult<IReadOnlyList<CaseDocumentTemplateDefinitionDto>>> GetDocumentTemplates(CancellationToken ct)
    {
        if (await RequireCasesPermissionAsync(static permission => permission.CanView, ct) is { } forbidden)
        {
            return forbidden;
        }

        var templates = (await GetCaseDocumentTemplateLibraryAsync(ct))
            .Select(MapDocumentTemplateDefinition)
            .ToList();

        return Ok(templates);
    }

    [HttpGet("document-template-tokens")]
    [HttpGet("/api/document-template-tokens")]
    public async Task<ActionResult<IReadOnlyList<CaseDocumentTemplateTokenDto>>> GetDocumentTemplateTokens(CancellationToken ct)
    {
        if (await RequireCasesPermissionAsync(static permission => permission.CanView, ct) is { } forbidden)
        {
            return forbidden;
        }

        return Ok(CaseDocumentTemplateTokens
            .Select(static token => new CaseDocumentTemplateTokenDto
            {
                Key = token.Key,
                Category = token.Category,
                Description = token.Description,
                Placeholder = "{{" + token.Key + "}}",
            })
            .ToList());
    }

    [HttpGet("document-templates/history")]
    [HttpGet("/api/document-templates/history")]
    public async Task<ActionResult<IReadOnlyList<DocumentTemplateVersionDto>>> GetDocumentTemplateHistory(CancellationToken ct)
    {
        if (await RequireDocumentTemplateEditPermissionAsync(ct) is { } forbidden)
        {
            return forbidden;
        }

        return Ok(await DocumentTemplateHistoryService.GetVersionsAsync(_db, CaseDocumentTemplateHistoryObjectId, ct));
    }

    [HttpGet("document-templates/history/{versionId:int}")]
    [HttpGet("/api/document-templates/history/{versionId:int}")]
    public async Task<ActionResult<IReadOnlyList<CaseDocumentTemplateDefinitionDto>>> GetDocumentTemplateVersion(
        int versionId,
        CancellationToken ct)
    {
        if (await RequireDocumentTemplateEditPermissionAsync(ct) is { } forbidden)
        {
            return forbidden;
        }

        var settingsJson = await DocumentTemplateHistoryService.GetVersionSettingsAsync(
            _db,
            CaseDocumentTemplateHistoryObjectId,
            versionId,
            ct);
        var templates = DeserializeCaseDocumentTemplateDefinitions(settingsJson);
        return templates is null
            ? NotFound()
            : Ok(templates.Select(MapDocumentTemplateDefinition).ToList());
    }

    [HttpPost("document-templates/history/{versionId:int}/restore")]
    [HttpPost("/api/document-templates/history/{versionId:int}/restore")]
    public async Task<ActionResult<IReadOnlyList<CaseDocumentTemplateDefinitionDto>>> RestoreDocumentTemplateVersion(
        int versionId,
        CancellationToken ct)
    {
        if (await RequireDocumentTemplateEditPermissionAsync(ct) is { } forbidden)
        {
            return forbidden;
        }

        var settingsJson = await DocumentTemplateHistoryService.GetVersionSettingsAsync(
            _db,
            CaseDocumentTemplateHistoryObjectId,
            versionId,
            ct);
        var templates = DeserializeCaseDocumentTemplateDefinitions(settingsJson);
        if (templates is null)
        {
            return NotFound();
        }

        await SaveCaseDocumentTemplateLibraryAsync(templates, ct, versionId);
        var restored = (await GetCaseDocumentTemplateLibraryAsync(ct))
            .Select(MapDocumentTemplateDefinition)
            .ToList();
        return Ok(restored);
    }

    [HttpPost("document-templates")]
    [HttpPost("/api/document-templates")]
    public async Task<ActionResult<CaseDocumentTemplateDefinitionDto>> CreateDocumentTemplate(
        [FromBody] UpsertCaseDocumentTemplateRequest? request,
        CancellationToken ct)
    {
        if (await RequireDocumentTemplateEditPermissionAsync(ct) is { } forbidden)
        {
            return forbidden;
        }

        var validation = BuildCaseDocumentTemplateDefinition(request, existing: null);
        if (validation.Error is not null)
        {
            return BadRequest(new { message = validation.Error });
        }

        var templates = (await GetCaseDocumentTemplateLibraryAsync(ct)).ToList();
        if (templates.Any(item => string.Equals(item.Key, validation.Template.Key, StringComparison.OrdinalIgnoreCase)))
        {
            return Conflict(new { message = "Шаблон с таким кодом уже существует." });
        }

        templates.Add(validation.Template);
        await SaveCaseDocumentTemplateLibraryAsync(templates, ct);

        return Created($"/api/document-templates/{validation.Template.Key}", MapDocumentTemplateDefinition(validation.Template));
    }

    [HttpPatch("document-templates/{templateKey}")]
    [HttpPatch("/api/document-templates/{templateKey}")]
    public async Task<ActionResult<CaseDocumentTemplateDefinitionDto>> UpdateDocumentTemplate(
        string templateKey,
        [FromBody] UpsertCaseDocumentTemplateRequest? request,
        CancellationToken ct)
    {
        if (await RequireDocumentTemplateEditPermissionAsync(ct) is { } forbidden)
        {
            return forbidden;
        }

        var normalizedKey = NormalizeDocumentTemplateCode(templateKey);
        if (normalizedKey is null)
        {
            return BadRequest(new { message = "Некорректный код шаблона." });
        }

        var templates = (await GetCaseDocumentTemplateLibraryAsync(ct)).ToList();
        var index = templates.FindIndex(item => string.Equals(item.Key, normalizedKey, StringComparison.OrdinalIgnoreCase));
        if (index < 0)
        {
            return NotFound();
        }

        var validation = BuildCaseDocumentTemplateDefinition(request, templates[index] with { Key = normalizedKey });
        if (validation.Error is not null)
        {
            return BadRequest(new { message = validation.Error });
        }

        if (CaseDocumentTemplateContentEquals(templates[index], validation.Template))
        {
            return Ok(MapDocumentTemplateDefinition(templates[index]));
        }

        templates[index] = validation.Template;
        await SaveCaseDocumentTemplateLibraryAsync(templates, ct);

        return Ok(MapDocumentTemplateDefinition(validation.Template));
    }

    [HttpPost("document-templates/{templateKey}/render")]
    [HttpPost("/api/document-templates/{templateKey}/render")]
    public async Task<ActionResult<RenderedCaseDocumentTemplateDto>> RenderDocumentTemplate(
        string templateKey,
        [FromBody] RenderCaseDocumentTemplateRequest? request,
        CancellationToken ct)
    {
        if (await RequireCasesPermissionAsync(static permission => permission.CanView, ct) is { } forbidden)
        {
            return forbidden;
        }

        if (request is null || request.ClientCaseId <= 0)
        {
            return BadRequest(new { message = "Укажите дело для автозаполнения шаблона." });
        }

        var normalizedKey = NormalizeDocumentTemplateCode(templateKey);
        if (normalizedKey is null)
        {
            return BadRequest(new { message = "Некорректный код шаблона." });
        }

        var visibility = await ResolveCasesVisibilityAsync(ct);
        if (visibility is null)
        {
            return Unauthorized();
        }

        var clientCase = await _db.ClientCases
            .WithCaseIncludes()
            .ApplyClientCaseVisibility(visibility)
            .AsNoTracking()
            .FirstOrDefaultAsync(item => item.Id == request.ClientCaseId, ct);
        if (clientCase is null)
        {
            return NotFound();
        }

        var templates = await GetCaseDocumentTemplateLibraryAsync(ct);
        var template = templates.FirstOrDefault(item =>
            item.IsActive && string.Equals(item.Key, normalizedKey, StringComparison.OrdinalIgnoreCase));
        if (string.IsNullOrWhiteSpace(template.Key))
        {
            return NotFound();
        }

        if (!IsCaseDocumentTemplateApplicableToCase(template, clientCase))
        {
            return BadRequest(new { message = "Шаблон документа не привязан к типу этого дела." });
        }

        var documentType = NormalizeOptional(request.DocumentType) ?? template.DocumentType;
        var caseNumber = !string.IsNullOrWhiteSpace(clientCase.CaseNumber)
            ? clientCase.CaseNumber.Trim()
            : clientCase.Id.ToString();
        var timeZone = await CalendarTimeZoneHelper.ResolveUserTimeZoneAsync(_db, User.GetUserId(), ct);

        return Ok(new RenderedCaseDocumentTemplateDto
        {
            TemplateKey = template.Key,
            TemplateLabel = template.Title,
            DocumentType = documentType,
            FileName = $"{template.Title} - дело {caseNumber}.html",
            Html = BuildCaseDocumentTemplateHtml(clientCase, template, documentType, timeZone),
        });
    }

    [HttpGet("document-types")]
    public async Task<ActionResult<IReadOnlyList<string>>> GetDocumentTypes(CancellationToken ct)
    {
        if (await RequireCasesPermissionAsync(static permission => permission.CanView, ct) is { } forbidden)
        {
            return forbidden;
        }

        var storedTypes = await _db.ClientCaseDocuments
            .AsNoTracking()
            .Select(item => item.DocumentType)
            .Where(value => value != "")
            .Distinct()
            .ToListAsync(ct);

        var comparer = StringComparer.OrdinalIgnoreCase;
        var templateTypes = (await GetCaseDocumentTemplateLibraryAsync(ct))
            .Where(static item => item.IsActive)
            .Select(item => item.DocumentType);
        var result = DefaultCaseDocumentTypes
            .Concat(templateTypes)
            .Concat(storedTypes)
            .Select(NormalizeOptional)
            .Where(static value => value is not null)
            .Select(static value => value!)
            .Distinct(comparer)
            .OrderBy(value => value, StringComparer.Create(new CultureInfo("ru-RU"), ignoreCase: true))
            .ToList();

        return Ok(result);
    }

    [HttpGet("/api/case-calendar/events")]
    public async Task<ActionResult<IReadOnlyList<CaseCalendarEventDto>>> GetCaseCalendarEvents(
        [FromQuery] DateTime? from,
        [FromQuery] DateTime? to,
        [FromQuery] int? clientCaseId,
        [FromQuery] int? responsibleUserId,
        [FromQuery] bool includeTasks = true,
        CancellationToken ct = default,
        [FromQuery] string? search = null,
        [FromQuery] string? scope = null,
        [FromQuery] string? caseType = null,
        [FromQuery] string? courtState = null,
        [FromQuery] string? courtInstance = null,
        [FromQuery] string? ourCourtRole = null,
        [FromQuery] decimal? minClaimAmount = null,
        [FromQuery] decimal? maxClaimAmount = null,
        [FromQuery] int[]? responsibleUserIds = null,
        [FromQuery] string? timeZoneId = null)
    {
        if (await RequireCasesPermissionAsync(static permission => permission.CanView, ct) is { } forbidden)
        {
            return forbidden;
        }

        var visibility = await ResolveCasesVisibilityAsync(ct);
        if (visibility is null)
        {
            return Unauthorized();
        }

        if (!AreValidCourtClaimAmountBounds(minClaimAmount, maxClaimAmount))
        {
            return BadRequest("Укажите корректный диапазон суммы иска в рублях и копейках.");
        }

        if (!AreValidResponsibleUserIds(responsibleUserIds))
        {
            return BadRequest(new { message = InvalidResponsibleUserIdsMessage });
        }

        var timeZone = await ResolveCaseCalendarTimeZoneAsync(timeZoneId, ct);
        if (timeZone is null)
        {
            return BadRequest(new { message = "Укажите корректный часовой пояс календаря." });
        }

        var range = ResolveCaseCalendarDateRange(from, to, timeZone);
        if (range.ToDate < range.FromDate)
        {
            return BadRequest(new { message = "Дата окончания периода не может быть раньше даты начала." });
        }

        var registryFilters = !string.IsNullOrWhiteSpace(search)
            || !string.IsNullOrWhiteSpace(scope)
            || !string.IsNullOrWhiteSpace(caseType)
            || !string.IsNullOrWhiteSpace(courtState)
            || !string.IsNullOrWhiteSpace(courtInstance)
            || !string.IsNullOrWhiteSpace(ourCourtRole)
            || minClaimAmount.HasValue
            || maxClaimAmount.HasValue
            ? new CourtCalendarRegistryFilters(search, scope, caseType, courtState, courtInstance, ourCourtRole, minClaimAmount, maxClaimAmount)
            : null;
        var events = await QueryCaseCalendarEventsAsync(visibility, range, clientCaseId, responsibleUserId, includeTasks, ct, registryFilters, responsibleUserIds);
        return Ok(events);
    }

    [HttpGet("/api/case-calendar/summary")]
    public async Task<ActionResult<CaseCalendarSummaryDto>> GetCaseCalendarSummary(
        [FromQuery] DateTime? from,
        [FromQuery] DateTime? to,
        [FromQuery] int? clientCaseId,
        [FromQuery] int? responsibleUserId,
        [FromQuery] bool includeTasks = true,
        CancellationToken ct = default,
        [FromQuery] int[]? responsibleUserIds = null,
        [FromQuery] string? timeZoneId = null)
    {
        if (await RequireCasesPermissionAsync(static permission => permission.CanView, ct) is { } forbidden)
        {
            return forbidden;
        }

        var visibility = await ResolveCasesVisibilityAsync(ct);
        if (visibility is null)
        {
            return Unauthorized();
        }

        if (!AreValidResponsibleUserIds(responsibleUserIds))
        {
            return BadRequest(new { message = InvalidResponsibleUserIdsMessage });
        }

        var timeZone = await ResolveCaseCalendarTimeZoneAsync(timeZoneId, ct);
        if (timeZone is null)
        {
            return BadRequest(new { message = "Укажите корректный часовой пояс календаря." });
        }

        var range = ResolveCaseCalendarDateRange(from, to, timeZone);
        if (range.ToDate < range.FromDate)
        {
            return BadRequest(new { message = "Дата окончания периода не может быть раньше даты начала." });
        }

        var events = await QueryCaseCalendarEventsAsync(visibility, range, clientCaseId, responsibleUserId, includeTasks, ct, responsibleUserIds: responsibleUserIds);
        return Ok(BuildCaseCalendarSummary(events, range));
    }

    [HttpGet("/api/case-calendar/events.ics")]
    public async Task<IActionResult> ExportCaseCalendarIcs(
        [FromQuery] DateTime? from,
        [FromQuery] DateTime? to,
        [FromQuery] int? clientCaseId,
        [FromQuery] int? responsibleUserId,
        [FromQuery] bool includeTasks = true,
        [FromQuery] string? reminderMinutes = null,
        CancellationToken ct = default,
        [FromQuery] int[]? responsibleUserIds = null,
        [FromQuery] string? timeZoneId = null)
    {
        if (await RequireCasesPermissionAsync(static permission => permission.CanView, ct) is { } viewForbidden)
        {
            return viewForbidden;
        }

        if (await RequireCasesPermissionAsync(static permission => permission.CanExport, ct) is { } exportForbidden)
        {
            return exportForbidden;
        }

        var visibility = await ResolveCasesVisibilityAsync(ct);
        if (visibility is null)
        {
            return Unauthorized();
        }

        if (!AreValidResponsibleUserIds(responsibleUserIds))
        {
            return BadRequest(new { message = InvalidResponsibleUserIdsMessage });
        }

        var timeZone = await ResolveCaseCalendarTimeZoneAsync(timeZoneId, ct);
        if (timeZone is null)
        {
            return BadRequest(new { message = "Укажите корректный часовой пояс календаря." });
        }

        var range = ResolveCaseCalendarDateRange(from, to, timeZone);
        if (range.ToDate < range.FromDate)
        {
            return BadRequest(new { message = "Дата окончания периода не может быть раньше даты начала." });
        }

        var reminders = IcsReminderOptions.Normalize(reminderMinutes);
        var events = await QueryCaseCalendarEventsAsync(visibility, range, clientCaseId, responsibleUserId, includeTasks, ct, responsibleUserIds: responsibleUserIds);
        _db.ObjectAuditEvents.Add(CalendarExportAudit.CreateExportEvent(
            User,
            "cases",
            $"Выгружен ICS-календарь дел: {events.Count} событий.",
            events.Count,
            reminders,
            new
            {
                from = range.FromDate,
                to = range.ToDate,
                clientCaseId,
                responsibleUserId,
                responsibleUserIds = responsibleUserIds?.Distinct().OrderBy(id => id).ToArray(),
                timeZoneId = timeZone.Id,
                includeTasks,
            }));
        await _db.SaveChangesAsync(ct);

        return File(
            Encoding.UTF8.GetBytes(BuildCaseCalendarIcs(events, reminders, timeZone)),
            "text/calendar; charset=utf-8",
            $"case-calendar-{range.FromDate:yyyyMMdd}-{range.ToDate:yyyyMMdd}.ics");
    }

    [HttpPost("procedural-deadlines/calculate")]
    public async Task<ActionResult<ProceduralDeadlineCalculationDto>> CalculateProceduralDeadlinePreview(
        [FromBody] ProceduralDeadlineCalculationRequest? request,
        CancellationToken ct)
    {
        if (await RequireCasesPermissionAsync(static permission => permission.CanView, ct) is { } forbidden)
        {
            return forbidden;
        }

        var calculationRequest = request ?? new ProceduralDeadlineCalculationRequest();
        var calendarSettings = await GetProductionCalendarSettingsAsync(ct);
        calculationRequest.WorkingDates = MergeCalculationDates(calculationRequest.WorkingDates, calendarSettings.WorkingDates);
        calculationRequest.AdditionalNonWorkingDates = MergeCalculationDates(calculationRequest.AdditionalNonWorkingDates, calendarSettings.NonWorkingDates);
        var result = ProceduralDeadlineCalculator.Calculate(calculationRequest);
        if (result.Error is not null)
        {
            return BadRequest(new { message = result.Error });
        }

        return Ok(new ProceduralDeadlineCalculationDto
        {
            DeadlineAt = result.DeadlineAt,
            Rule = result.Rule,
            MonthsToAdd = result.MonthsToAdd,
            DaysToAdd = result.DaysToAdd,
            RollForwardToWorkingDay = result.RollForwardToWorkingDay,
            StartAt = result.StartAt,
            RawDeadlineAt = result.RawDeadlineAt,
            SkippedNonWorkingDays = result.SkippedNonWorkingDays,
            RollForwardDays = result.RollForwardDays,
            Explanation = result.Explanation,
            CalendarOverrides = MapProductionCalendarSettings(calendarSettings),
        });
    }

    /// <summary>
    /// Возвращает производственный календарь, который используется при расчёте
    /// процессуальных сроков. Настройки доступны только пользователям с правом
    /// просмотра дел и загружаются из общего системного параметра.
    /// </summary>
    [HttpGet("procedural-deadlines/calendar-settings")]
    public async Task<ActionResult<ProceduralDeadlineCalendarSettingsDto>> GetProceduralDeadlineCalendarSettings(CancellationToken ct)
    {
        if (await RequireCasesPermissionAsync(static permission => permission.CanView, ct) is { } forbidden)
        {
            return forbidden;
        }

        return Ok(MapProductionCalendarSettings(await GetProductionCalendarSettingsAsync(ct)));
    }

    [HttpPut("procedural-deadlines/calendar-settings")]
    public async Task<ActionResult<ProceduralDeadlineCalendarSettingsDto>> UpdateProceduralDeadlineCalendarSettings(
        [FromBody] UpsertProceduralDeadlineCalendarSettingsRequest? request,
        CancellationToken ct)
    {
        if (await RequireDocumentTemplateEditPermissionAsync(ct) is { } forbidden)
        {
            return forbidden;
        }

        var validation = BuildProductionCalendarSettings(request);
        if (validation.Error is not null)
        {
            return BadRequest(new { message = validation.Error });
        }

        var storage = validation.Settings;
        var now = DateTime.UtcNow;
        storage.UpdatedAt = now;
        var value = JsonSerializer.Serialize(storage, CaseDocumentTemplateJsonOptions);
        await UpsertSystemSettingAsync(CaseProductionCalendarSettingKey, value, now, ct);
        await _db.SaveChangesAsync(ct);

        return Ok(MapProductionCalendarSettings(storage));
    }

    [HttpGet("court-directory")]
    public async Task<ActionResult<IReadOnlyList<ClientCaseCourtDto>>> GetCourtDirectory(
        [FromQuery] bool includeInactive = false,
        CancellationToken ct = default)
    {
        if (await RequireCasesPermissionAsync(static permission => permission.CanView, ct) is { } forbidden)
        {
            return forbidden;
        }

        var query = _db.ClientCaseCourts.AsNoTracking();
        if (!includeInactive)
        {
            query = query.Where(item => item.IsActive);
        }

        var courts = await query
            .OrderBy(item => item.SortOrder)
            .ThenBy(item => item.Name)
            .ToListAsync(ct);
        var items = courts.Select(MapCourt).ToList();

        return Ok(items);
    }

    [HttpPost("court-directory")]
    public async Task<ActionResult<ClientCaseCourtDto>> CreateCourtDirectoryItem(
        [FromBody] UpsertClientCaseCourtRequest? request,
        CancellationToken ct)
    {
        if (await RequireDocumentTemplateEditPermissionAsync(ct) is { } forbidden)
        {
            return forbidden;
        }

        var validation = ValidateCourtDirectoryRequest(request);
        if (validation.Error is not null)
        {
            return BadRequest(new { message = validation.Error });
        }

        var actorUserId = User.GetUserId();
        var actorName = User.GetDisplayName();
        var now = DateTime.UtcNow;
        var item = new ClientCaseCourt
        {
            Name = validation.Name,
            Instance = validation.Instance,
            Code = validation.Code,
            Url = validation.Url,
            Address = validation.Address,
            Contacts = validation.Contacts,
            IsActive = validation.IsActive,
            SortOrder = validation.SortOrder,
            CreatedAt = now,
            CreatedByUserId = actorUserId,
            CreatedByUserName = Truncate(actorName, 256),
            UpdatedAt = now,
            UpdatedByUserId = actorUserId,
            UpdatedByUserName = Truncate(actorName, 256),
        };

        _db.ClientCaseCourts.Add(item);
        _db.SetAuditReason($"Добавлен суд в справочник: {item.Name}");
        await _db.SaveChangesAsync(ct);

        return Created($"/api/v2/cases/court-directory/{item.Id}", MapCourt(item));
    }

    [HttpPut("court-directory/{courtId:int}")]
    public async Task<ActionResult<ClientCaseCourtDto>> UpdateCourtDirectoryItem(
        int courtId,
        [FromBody] UpsertClientCaseCourtRequest? request,
        CancellationToken ct)
    {
        if (await RequireDocumentTemplateEditPermissionAsync(ct) is { } forbidden)
        {
            return forbidden;
        }

        var item = await _db.ClientCaseCourts.FirstOrDefaultAsync(court => court.Id == courtId, ct);
        if (item is null)
        {
            return NotFound();
        }

        var validation = ValidateCourtDirectoryRequest(request);
        if (validation.Error is not null)
        {
            return BadRequest(new { message = validation.Error });
        }

        item.Name = validation.Name;
        item.Instance = validation.Instance;
        item.Code = validation.Code;
        item.Url = validation.Url;
        item.Address = validation.Address;
        item.Contacts = validation.Contacts;
        item.IsActive = validation.IsActive;
        item.SortOrder = validation.SortOrder;
        item.UpdatedAt = DateTime.UtcNow;
        item.UpdatedByUserId = User.GetUserId();
        item.UpdatedByUserName = Truncate(User.GetDisplayName(), 256);

        _db.SetAuditReason($"Обновлен суд в справочнике: {item.Name}");
        await _db.SaveChangesAsync(ct);

        return Ok(MapCourt(item));
    }

    [HttpGet("{id:int}")]
    public async Task<IActionResult> GetById(int id, CancellationToken ct)
    {
        if (await RequireCasesPermissionAsync(static permission => permission.CanView, ct) is { } forbidden)
        {
            return forbidden;
        }

        var visibility = await ResolveCasesVisibilityAsync(ct);
        if (visibility is null)
        {
            return Unauthorized();
        }

        var access = await ResolveCaseMoneyAccessAsync(ct);
        var paymentsVisibility = access?.Visibility;
        var storedCourtBindings = StoredCourtSourceBindings(id);
        var cases = _db.ClientCases.WithCaseIncludes();
        if (access is not null)
        {
            var authorized = CaseFinanceAccruals.ScopeCompanies(_db,
                _db.Payments.AsNoTracking().ApplyPaymentVisibility(access.Visibility), access.AllowedCompanyIds)
                .Where(payment => payment.ClientCaseId == id).Select(payment => payment.Id);
            cases = cases.Include(item => item.Payments.Where(payment => authorized.Contains(payment.Id)));
        }
        var detail = await cases
            .ApplyClientCaseVisibility(visibility)
            .AsNoTracking()
            .Where(item => item.Id == id)
            .Select(item => new
            {
                Case = item,
                HasStoredCourtInstanceBinding = string.IsNullOrWhiteSpace(item.CourtCaseNumber)
                    && string.IsNullOrWhiteSpace(item.JudicialUid)
                    && string.IsNullOrWhiteSpace(item.CourtUrl)
                    && storedCourtBindings.Any(),
            })
            .FirstOrDefaultAsync(ct);
        if (detail is not null)
        {
            var entity = detail.Case;
            entity.HasStoredCourtInstanceBinding = detail.HasStoredCourtInstanceBinding;
            if (paymentsVisibility is not null)
            {
                await ApplyFinanceSummaryAsync([entity], ct, paymentsVisibility);
            }
            else
            {
                HideCaseFinanceData([entity]);
            }
            await ApplyTaskSummaryAsync([entity], ct, includeInactivityControlSummary: true);
            PopulateResponsibleViewAliases([entity]);
            CaseResponsePrivacy.KeepResponsibleCaption(entity);
            var canRevealSensitiveData = await CanRevealCaseSensitiveDataAsync(ct);
            entity.CanRevealSensitiveData = canRevealSensitiveData;
            if (!canRevealSensitiveData)
            {
                HideCaseSensitiveData(entity);
            }
            return Ok(entity);
        }

        var isHidden = await _db.ClientCases
            .AsNoTracking()
            .AnyAsync(item => item.Id == id && item.IsHiddenFromExecutor, ct);
        if (isHidden)
        {
            return StatusCode(StatusCodes.Status403Forbidden, new
            {
                message = "Дело скрыто от исполнителя. Отправьте запрос доступа ответственному руководителю.",
            });
        }

        return NotFound();
    }

    [HttpGet("{id:int}/procedural-deadlines")]
    public async Task<ActionResult<IReadOnlyList<ClientCaseProceduralDeadlineDto>>> GetProceduralDeadlines(int id, CancellationToken ct)
    {
        if (await RequireCasesPermissionAsync(static permission => permission.CanView, ct) is { } forbidden)
        {
            return forbidden;
        }

        var visibility = await ResolveCasesVisibilityAsync(ct);
        if (visibility is null)
        {
            return Unauthorized();
        }

        var exists = await _db.ClientCases
            .AsNoTracking()
            .ApplyClientCaseVisibility(visibility)
            .AnyAsync(item => item.Id == id, ct);
        if (!exists)
        {
            return NotFound();
        }

        var statusClock = await ResolveCaseStatusClockAsync(ct);
        var deadlines = await _db.ClientCaseProceduralDeadlines
            .AsNoTracking()
            .Where(item => item.ClientCaseId == id)
            .OrderBy(item => item.Status == "closed")
            .ThenBy(item => item.DueAt)
            .ThenBy(item => item.Id)
            .Select(item => MapProceduralDeadline(item, statusClock))
            .ToListAsync(ct);

        return Ok(deadlines);
    }

    [HttpPost("{id:int}/procedural-deadlines")]
    public async Task<ActionResult<ClientCaseProceduralDeadlineDto>> CreateProceduralDeadline(
        int id,
        [FromBody] UpsertClientCaseProceduralDeadlineRequest? request,
        CancellationToken ct)
    {
        var journalChanged = false;
        Func<Task>? notifyAfterCommit = null;
        long? notificationId = null;
        var result = await WithCurrentCourtWriteAsync(id, async clientCase =>
        {
            var validation = ValidateProceduralDeadlineRequest(request);
            if (validation.Error is not null)
            {
                return BadRequest(new { message = validation.Error });
            }

            await PinCourtEventDeadlineRowsAsync(id, ct);
            await PinCourtComplaintDocumentAsync(id, request?.ClientCaseDocumentId, ct);
            var linkError = await ValidateProceduralDeadlineLinksAsync(id, request, ct);
            if (linkError is not null)
            {
                return BadRequest(new { message = linkError });
            }

            var actorUserId = User.GetUserId();
            var actorName = User.GetDisplayName();
            var now = DateTime.UtcNow;
            var deadline = new ClientCaseProceduralDeadline
            {
                ClientCaseId = id,
                DeadlineType = validation.DeadlineType,
                Title = validation.Title,
                Description = validation.Description,
                DueAt = validation.DueAt,
                AllDay = validation.AllDay,
                Status = validation.Status,
                WarningDaysBefore = validation.WarningDaysBefore,
                TaskJournalItemId = request?.TaskJournalItemId,
                ClientCaseDocumentId = request?.ClientCaseDocumentId,
                SourceType = validation.SourceType,
                SourceId = request?.SourceId,
                Notes = validation.Notes,
                CreatedAt = now,
                CreatedByUserId = actorUserId,
                CreatedByUserName = Truncate(actorName, 256),
                UpdatedAt = now,
                UpdatedByUserId = actorUserId,
                UpdatedByUserName = Truncate(actorName, 256),
            };

            _db.ClientCaseProceduralDeadlines.Add(deadline);
            AppendCaseEvent(clientCase, $"Добавлен процессуальный срок «{deadline.Title}» на {deadline.DueAt:dd.MM.yyyy}. Автор: {actorName}.");
            _db.SetAuditReason($"Добавлен процессуальный срок дела: {deadline.Title}");
            await _db.SaveChangesAsync(ct);

            journalChanged = await ClientCaseDeadlineTaskSyncService.SyncAsync(_db, id, actorUserId, actorName, ct);
            await LinkProceduralDeadlineTaskAsync(deadline.Id, ct);
            await SyncDeadlineCourtEventLinkAsync(deadline, null, null, actorUserId, actorName, ct);
            notifyAfterCommit = () => AddProceduralDeadlineUserNotificationsAsync(clientCase, deadline, "created", actorUserId, actorName, ct);
            await _db.SaveChangesAsync(ct);
            notificationId = await QueueCourtNotificationAsync(clientCase, new("deadline", "created", null, deadline, journalChanged), actorUserId, actorName, ct);

            return Created($"/api/v2/cases/{id}/procedural-deadlines/{deadline.Id}", MapProceduralDeadline(deadline, await ResolveCaseStatusClockAsync(ct)));
        }, ct);
        await CompleteCourtWriteAsync(result, journalChanged, notifyAfterCommit, ct, notificationId);
        return (ActionResult)result;
    }

    /// <summary>
    /// Изменяет процессуальный срок видимого дела, проверяет принадлежность всех
    /// связанных объектов этому же делу и синхронизирует задачу и судебное событие.
    /// При закрытии фиксирует автора и причину, а при повторном открытии очищает
    /// прежние реквизиты закрытия.
    /// </summary>
    [HttpPut("{id:int}/procedural-deadlines/{deadlineId:int}")]
    public async Task<ActionResult<ClientCaseProceduralDeadlineDto>> UpdateProceduralDeadline(
        int id,
        int deadlineId,
        [FromBody] UpsertClientCaseProceduralDeadlineRequest? request,
        CancellationToken ct)
    {
        var journalChanged = false;
        Func<Task>? notifyAfterCommit = null;
        long? notificationId = null;
        var result = await WithCurrentCourtWriteAsync(id, async clientCase =>
        {
            await PinCourtEventDeadlineRowsAsync(id, ct);
            var deadline = await _db.ClientCaseProceduralDeadlines
                .FirstOrDefaultAsync(item => item.Id == deadlineId && item.ClientCaseId == id, ct);
            if (deadline is null)
            {
                return NotFound();
            }

            var validation = ValidateProceduralDeadlineRequest(request);
            if (validation.Error is not null)
            {
                return BadRequest(new { message = validation.Error });
            }

            await PinCourtComplaintDocumentAsync(id, request?.ClientCaseDocumentId, ct);
            var linkError = await ValidateProceduralDeadlineLinksAsync(id, request, ct, deadlineId);
            if (linkError is not null)
            {
                return BadRequest(new { message = linkError });
            }

            var actorUserId = User.GetUserId();
            var actorName = User.GetDisplayName();
            var oldDueAt = deadline.DueAt;
            var oldStatus = deadline.Status;
            var oldSourceType = deadline.SourceType;
            var oldSourceId = deadline.SourceId;

            deadline.DeadlineType = validation.DeadlineType;
            deadline.Title = validation.Title;
            deadline.Description = validation.Description;
            deadline.DueAt = validation.DueAt;
            deadline.AllDay = validation.AllDay;
            deadline.Status = validation.Status;
            deadline.WarningDaysBefore = validation.WarningDaysBefore;
            deadline.TaskJournalItemId = request?.TaskJournalItemId;
            deadline.ClientCaseDocumentId = request?.ClientCaseDocumentId;
            deadline.SourceType = validation.SourceType;
            deadline.SourceId = request?.SourceId;
            deadline.Notes = validation.Notes;
            deadline.UpdatedAt = DateTime.UtcNow;
            deadline.UpdatedByUserId = actorUserId;
            deadline.UpdatedByUserName = Truncate(actorName, 256);

            if (deadline.Status == "closed" && oldStatus != "closed")
            {
                deadline.ClosedAt = DateTime.UtcNow;
                deadline.ClosedByUserId = actorUserId;
                deadline.ClosedByUserName = Truncate(actorName, 256);
                deadline.CloseReason = Truncate(NormalizeOptional(request?.CloseReason) ?? string.Empty, 1000);
            }
            else if (deadline.Status != "closed")
            {
                deadline.ClosedAt = null;
                deadline.ClosedByUserId = null;
                deadline.ClosedByUserName = string.Empty;
                deadline.CloseReason = string.Empty;
            }

            var moveSuffix = oldDueAt.Date == deadline.DueAt.Date
                ? string.Empty
                : $" Перенос: {oldDueAt:dd.MM.yyyy} -> {deadline.DueAt:dd.MM.yyyy}.";
            AppendCaseEvent(clientCase, $"Процессуальный срок «{deadline.Title}» обновлен.{moveSuffix} Изменил: {actorName}.");
            _db.SetAuditReason($"Обновлен процессуальный срок дела: {deadline.Title}");
            await _db.SaveChangesAsync(ct);

            journalChanged = await ClientCaseDeadlineTaskSyncService.SyncAsync(_db, id, actorUserId, actorName, ct);
            await LinkProceduralDeadlineTaskAsync(deadline.Id, ct);
            await SyncDeadlineCourtEventLinkAsync(deadline, oldSourceType, oldSourceId, actorUserId, actorName, ct);
            notifyAfterCommit = () => AddProceduralDeadlineUserNotificationsAsync(clientCase, deadline, "updated", actorUserId, actorName, ct);
            await _db.SaveChangesAsync(ct);
            notificationId = await QueueCourtNotificationAsync(clientCase, new("deadline", "updated", null, deadline, journalChanged), actorUserId, actorName, ct);

            return Ok(MapProceduralDeadline(deadline, await ResolveCaseStatusClockAsync(ct)));
        }, ct);
        await CompleteCourtWriteAsync(result, journalChanged, notifyAfterCommit, ct, notificationId);
        return (ActionResult)result;
    }

    [HttpPost("{id:int}/procedural-deadlines/{deadlineId:int}/close")]
    public async Task<ActionResult<ClientCaseProceduralDeadlineDto>> CloseProceduralDeadline(
        int id,
        int deadlineId,
        [FromBody] CloseClientCaseProceduralDeadlineRequest? request,
        CancellationToken ct)
    {
        var journalChanged = false;
        Func<Task>? notifyAfterCommit = null;
        long? notificationId = null;
        var result = await WithCurrentCourtWriteAsync(id, async clientCase =>
        {
            await PinCourtEventDeadlineRowsAsync(id, ct);
            var deadline = await _db.ClientCaseProceduralDeadlines
                .FirstOrDefaultAsync(item => item.Id == deadlineId && item.ClientCaseId == id, ct);
            if (deadline is null)
            {
                return NotFound();
            }

            if (deadline.Status == "closed")
            {
                return Ok(MapProceduralDeadline(deadline, await ResolveCaseStatusClockAsync(ct)));
            }

            var actorUserId = User.GetUserId();
            var actorName = User.GetDisplayName();
            deadline.Status = "closed";
            deadline.ClosedAt = DateTime.UtcNow;
            deadline.ClosedByUserId = actorUserId;
            deadline.ClosedByUserName = Truncate(actorName, 256);
            deadline.CloseReason = Truncate(NormalizeOptional(request?.Reason) ?? string.Empty, 1000);
            deadline.UpdatedAt = deadline.ClosedAt;
            deadline.UpdatedByUserId = actorUserId;
            deadline.UpdatedByUserName = Truncate(actorName, 256);

            AppendCaseEvent(clientCase, $"Процессуальный срок «{deadline.Title}» закрыт. Закрыл: {actorName}.{FormatOptionalComment(deadline.CloseReason)}");
            _db.SetAuditReason($"Закрыт процессуальный срок дела: {deadline.Title}");
            await _db.SaveChangesAsync(ct);

            journalChanged = await ClientCaseDeadlineTaskSyncService.SyncAsync(_db, id, actorUserId, actorName, ct);
            notifyAfterCommit = () => AddProceduralDeadlineUserNotificationsAsync(clientCase, deadline, "closed", actorUserId, actorName, ct);
            await _db.SaveChangesAsync(ct);
            notificationId = await QueueCourtNotificationAsync(clientCase, new("deadline", "closed", null, deadline, journalChanged), actorUserId, actorName, ct);

            return Ok(MapProceduralDeadline(deadline, await ResolveCaseStatusClockAsync(ct)));
        }, ct);
        await CompleteCourtWriteAsync(result, journalChanged, notifyAfterCommit, ct, notificationId);
        return (ActionResult)result;
    }

    [HttpGet("{id:int}/court-instances")]
    public async Task<ActionResult<IReadOnlyList<ClientCaseCourtInstanceDto>>> GetCourtInstances(int id, CancellationToken ct)
    {
        if (await RequireCasesPermissionAsync(static permission => permission.CanView, ct) is { } forbidden)
        {
            return forbidden;
        }

        var visibility = await ResolveCasesVisibilityAsync(ct);
        if (visibility is null)
        {
            return Unauthorized();
        }

        var clientCase = await _db.ClientCases
            .AsNoTracking()
            .ApplyClientCaseVisibility(visibility)
            .FirstOrDefaultAsync(item => item.Id == id, ct);
        if (clientCase is null)
        {
            return NotFound();
        }

        var savedInstances = await _db.ClientCaseCourtInstances
            .AsNoTracking()
            .Include(item => item.Complaints.Where(complaint => complaint.ClientCaseId == id && !complaint.IsArchived))
            .Where(item => item.ClientCaseId == id)
            .ToListAsync(ct);
        var hasSavedLaterInstance = savedInstances.Any(item => item.Instance != "first");

        var items = CourtInstanceOrder
            .Select(instance =>
            {
                var saved = savedInstances.FirstOrDefault(item =>
                    string.Equals(item.Instance, instance, StringComparison.OrdinalIgnoreCase));
                return saved is not null
                    ? MapCourtInstance(saved)
                    : MapCourtInstance(BuildDefaultCourtInstance(clientCase, instance, inheritCaseFields: !hasSavedLaterInstance));
            })
            .ToList();

        return Ok(items);
    }

    [HttpPut("{id:int}/court-instances/{instance}")]
    public async Task<ActionResult<ClientCaseCourtInstanceDto>> UpsertCourtInstance(
        int id,
        string instance,
        [FromBody] UpsertClientCaseCourtInstanceRequest? request,
        CancellationToken ct)
    {
        var result = await WithCurrentCourtWriteAsync(id, async clientCase =>
        {
            var normalizedInstance = NormalizeCourtInstance(instance);
            await PinCourtDirectoryItemAsync(request?.CourtId, ct);
            var court = await ResolveCourtDirectoryItemForRequestAsync(request?.CourtId, ct);
            if (request?.CourtId is not null && court is null)
            {
                return BadRequest(new { message = "Судебная инстанция не найдена в справочнике." });
            }

            var courtInstance = await LoadCourtBindingInstanceAsync(id, normalizedInstance, ct);
            if (courtInstance is not null) await LoadCourtBindingComplaintsAsync(courtInstance, ct);
            var inheritCaseFields = normalizedInstance != "first" || courtInstance is null
                && !await _db.ClientCaseCourtInstances.AsNoTracking()
                    .AnyAsync(item => item.ClientCaseId == id && item.Instance != "first", ct);
            if (request is { ExpectedInstanceId: not null } or { ExpectedCourtUrl: not null })
            {
                var displayedUrl = courtInstance?.CourtUrl
                    ?? (normalizedInstance == "first" && inheritCaseFields ? clientCase.CourtUrl : string.Empty);
                if (request.ExpectedInstanceId != (courtInstance?.Id ?? 0)
                    || !string.Equals(request.ExpectedCourtUrl?.Trim(), displayedUrl.Trim(), StringComparison.Ordinal))
                    return CourtLinkChanged();
            }
            else if (courtInstance is not null && string.IsNullOrWhiteSpace(courtInstance.CourtUrl)
                && !string.IsNullOrWhiteSpace(request?.CourtUrl))
            {
                // An editor loaded before the detach command cannot silently bring a removed link back.
                return CourtLinkChanged();
            }
            var validation = ValidateCourtInstanceRequest(
                request, clientCase, normalizedInstance, court, courtInstance, inheritCaseFields);
            if (validation.Error is not null)
            {
                return BadRequest(new { message = validation.Error });
            }

            var actorUserId = User.GetUserId();
            var actorName = User.GetDisplayName();
            var now = DateTime.UtcNow;
            if (courtInstance is null)
            {
                courtInstance = new ClientCaseCourtInstance
                {
                    ClientCaseId = id,
                    Instance = normalizedInstance,
                    CreatedAt = now,
                    CreatedByUserId = actorUserId,
                    CreatedByUserName = Truncate(actorName, 256),
                };
                _db.ClientCaseCourtInstances.Add(courtInstance);
            }

            courtInstance.CourtId = court?.Id;
            courtInstance.CourtName = validation.CourtName;
            courtInstance.CourtCaseNumber = validation.CourtCaseNumber;
            courtInstance.JudicialUid = validation.JudicialUid;
            courtInstance.CourtUrl = validation.CourtUrl;
            courtInstance.JudgeName = validation.JudgeName;
            courtInstance.Courtroom = validation.Courtroom;
            courtInstance.SecretaryName = validation.SecretaryName;
            courtInstance.Notes = validation.Notes;
            courtInstance.UpdatedAt = now;
            courtInstance.UpdatedByUserId = actorUserId;
            courtInstance.UpdatedByUserName = Truncate(actorName, 256);
            // The case-level UID identifies the currently bound source. Another
            // instance may have its own judicial card and must keep its own UID.
            if (!string.IsNullOrWhiteSpace(validation.JudicialUid)
                && !string.IsNullOrWhiteSpace(courtInstance.CourtUrl)
                && string.Equals(courtInstance.CourtUrl, clientCase.CourtUrl, StringComparison.OrdinalIgnoreCase))
            {
                clientCase.JudicialUid = validation.JudicialUid;
            }

            AppendCaseEvent(clientCase, $"Обновлена судебная инстанция «{ResolveCourtInstanceLabel(normalizedInstance)}». Автор: {actorName}.");
            _db.SetAuditReason($"Обновлена судебная инстанция дела: {ResolveCourtInstanceLabel(normalizedInstance)}");
            await _db.SaveChangesAsync(ct);

            return Ok(MapCourtInstance(courtInstance));
        }, ct);
        return (ActionResult)result;
    }

    [HttpPost("{id:int}/court-instances/{instance}/complaints")]
    public async Task<ActionResult<ClientCaseCourtComplaintDto>> CreateCourtComplaint(
        int id,
        string instance,
        [FromBody] UpsertClientCaseCourtComplaintRequest? request,
        CancellationToken ct)
    {
        var journalChanged = false;
        long? notificationId = null;
        var result = await WithCurrentCourtWriteAsync(id, async clientCase =>
        {
            var normalizedInstance = NormalizeCourtInstance(instance);
            await PinCourtComplaintDocumentAsync(id, request?.ClientCaseDocumentId, ct);
            var validation = await ValidateCourtComplaintRequestAsync(id, normalizedInstance, request, ct);
            if (validation.Error is not null)
            {
                return BadRequest(new { message = validation.Error });
            }

            await CaseEditTransaction.LockLinkedTasksAsync(_db, [id], ct);
            var actorUserId = User.GetUserId();
            var actorName = User.GetDisplayName();
            var now = DateTime.UtcNow;
            var courtInstance = await EnsureCourtInstanceAsync(clientCase, normalizedInstance, actorUserId, actorName, ct);
            var complaint = new ClientCaseCourtComplaint
            {
                ClientCaseId = id,
                CourtInstanceId = courtInstance.Id,
                ComplaintType = validation.ComplaintType,
                Title = validation.Title,
                TargetInstance = validation.TargetInstance,
                FiledAt = validation.FiledAt,
                FiledBy = validation.FiledBy,
                Status = validation.Status,
                ClientCaseDocumentId = validation.ClientCaseDocumentId,
                Notes = validation.Notes,
                CreatedAt = now,
                CreatedByUserId = actorUserId,
                CreatedByUserName = Truncate(actorName, 256),
                UpdatedAt = now,
                UpdatedByUserId = actorUserId,
                UpdatedByUserName = Truncate(actorName, 256),
            };

            _db.ClientCaseCourtComplaints.Add(complaint);
            AppendCaseEvent(clientCase, $"Добавлена жалоба «{complaint.Title}» в блок {ResolveCourtInstanceLabel(normalizedInstance)}. Автор: {actorName}.");
            _db.SetAuditReason($"Добавлена жалоба по судебной инстанции: {complaint.Title}");
            await _db.SaveChangesAsync(ct);
            journalChanged = await ClientCaseDeadlineTaskSyncService.SyncAsync(_db, id, actorUserId, actorName, ct);
            if (journalChanged) notificationId = await QueueCourtNotificationAsync(clientCase, new("journal", "updated", null, null, true), actorUserId, actorName, ct);

            return Created($"/api/v2/cases/{id}/court-instances/{normalizedInstance}/complaints/{complaint.Id}", MapCourtComplaint(complaint));
        }, ct);
        await CompleteCourtWriteAsync(result, journalChanged, null, ct, notificationId);
        return (ActionResult)result;
    }

    [HttpPut("{id:int}/court-instances/{instance}/complaints/{complaintId:int}")]
    public async Task<ActionResult<ClientCaseCourtComplaintDto>> UpdateCourtComplaint(
        int id,
        string instance,
        int complaintId,
        [FromBody] UpsertClientCaseCourtComplaintRequest? request,
        CancellationToken ct)
    {
        var journalChanged = false;
        long? notificationId = null;
        var result = await WithCurrentCourtWriteAsync(id, async clientCase =>
        {
            var normalizedInstance = NormalizeCourtInstance(instance);
            var complaint = await LoadCourtComplaintForWriteAsync(id, normalizedInstance, complaintId, ct);
            if (complaint is null)
            {
                return NotFound();
            }

            await PinCourtComplaintDocumentAsync(id, request?.ClientCaseDocumentId, ct);
            var validation = await ValidateCourtComplaintRequestAsync(id, normalizedInstance, request, ct, complaint.FiledBy);
            if (validation.Error is not null)
            {
                return BadRequest(new { message = validation.Error });
            }

            await CaseEditTransaction.LockLinkedTasksAsync(_db, [id], ct);
            var actorUserId = User.GetUserId();
            var actorName = User.GetDisplayName();
            complaint.ComplaintType = validation.ComplaintType;
            complaint.Title = validation.Title;
            complaint.TargetInstance = validation.TargetInstance;
            complaint.FiledAt = validation.FiledAt;
            complaint.FiledBy = validation.FiledBy;
            complaint.Status = validation.Status;
            complaint.ClientCaseDocumentId = validation.ClientCaseDocumentId;
            complaint.Notes = validation.Notes;
            complaint.UpdatedAt = DateTime.UtcNow;
            complaint.UpdatedByUserId = actorUserId;
            complaint.UpdatedByUserName = Truncate(actorName, 256);

            AppendCaseEvent(clientCase, $"Обновлена жалоба «{complaint.Title}». Автор: {actorName}.");
            _db.SetAuditReason($"Обновлена жалоба по судебной инстанции: {complaint.Title}");
            await _db.SaveChangesAsync(ct);
            journalChanged = await ClientCaseDeadlineTaskSyncService.SyncAsync(_db, id, actorUserId, actorName, ct);
            if (journalChanged) notificationId = await QueueCourtNotificationAsync(clientCase, new("journal", "updated", null, null, true), actorUserId, actorName, ct);

            return Ok(MapCourtComplaint(complaint));
        }, ct);
        await CompleteCourtWriteAsync(result, journalChanged, null, ct, notificationId);
        return (ActionResult)result;
    }

    [HttpDelete("{id:int}/court-instances/{instance}/complaints/{complaintId:int}")]
    public async Task<IActionResult> ArchiveCourtComplaint(
        int id,
        string instance,
        int complaintId,
        CancellationToken ct)
    {
        var journalChanged = false;
        long? notificationId = null;
        var result = await WithCurrentCourtWriteAsync(id, async clientCase =>
        {
            var normalizedInstance = NormalizeCourtInstance(instance);
            var complaint = await LoadCourtComplaintForWriteAsync(id, normalizedInstance, complaintId, ct);
            if (complaint is null)
            {
                return NotFound();
            }

            await CaseEditTransaction.LockLinkedTasksAsync(_db, [id], ct);
            var actorUserId = User.GetUserId();
            var actorName = User.GetDisplayName();
            complaint.IsArchived = true;
            complaint.UpdatedAt = DateTime.UtcNow;
            complaint.UpdatedByUserId = actorUserId;
            complaint.UpdatedByUserName = Truncate(actorName, 256);
            AppendCaseEvent(clientCase, $"Жалоба «{complaint.Title}» перенесена в архив. Автор: {actorName}.");
            _db.SetAuditReason($"Жалоба по судебной инстанции перенесена в архив: {complaint.Title}");
            await _db.SaveChangesAsync(ct);
            journalChanged = await ClientCaseDeadlineTaskSyncService.SyncAsync(_db, id, actorUserId, actorName, ct);
            if (journalChanged) notificationId = await QueueCourtNotificationAsync(clientCase, new("journal", "updated", null, null, true), actorUserId, actorName, ct);

            return NoContent();
        }, ct);
        await CompleteCourtWriteAsync(result, journalChanged, null, ct, notificationId);
        return result;
    }

    [HttpGet("{id:int}/court-events")]
    public async Task<ActionResult<IReadOnlyList<ClientCaseCourtEventDto>>> GetCourtEvents(int id, CancellationToken ct)
    {
        if (await RequireCasesPermissionAsync(static permission => permission.CanView, ct) is { } forbidden)
        {
            return forbidden;
        }

        var visibility = await ResolveCasesVisibilityAsync(ct);
        if (visibility is null)
        {
            return Unauthorized();
        }

        var exists = await _db.ClientCases
            .AsNoTracking()
            .ApplyClientCaseVisibility(visibility)
            .AnyAsync(item => item.Id == id, ct);
        if (!exists)
        {
            return NotFound();
        }

        var statusClock = await ResolveCaseStatusClockAsync(ct);
        var items = await _db.ClientCaseCourtEvents
            .AsNoTracking()
            .Where(item => item.ClientCaseId == id)
            .OrderBy(item => item.ScheduledAt)
            .ThenBy(item => item.Id)
            .Select(item => MapCourtEvent(item, statusClock))
            .ToListAsync(ct);

        return Ok(items);
    }

    [HttpPost("{id:int}/court-events")]
    public async Task<ActionResult<ClientCaseCourtEventDto>> CreateCourtEvent(
        int id,
        [FromBody] UpsertClientCaseCourtEventRequest? request,
        CancellationToken ct)
    {
        var journalChanged = false;
        Func<Task>? notifyAfterCommit = null;
        long? notificationId = null;
        var result = await WithCurrentCourtWriteAsync(id, async clientCase =>
        {
            await PinCourtDirectoryItemAsync(request?.CourtId, ct);
            var court = await ResolveCourtDirectoryItemForRequestAsync(request?.CourtId, ct);
            if (request?.CourtId is not null && court is null)
            {
                return BadRequest(new { message = "Судебная инстанция не найдена в справочнике." });
            }

            var validation = await ValidateCourtEventRequestAsync(request, clientCase, court, null, ct);
            if (validation.Error is not null)
            {
                return BadRequest(new { message = validation.Error });
            }

            await PinCourtEventDeadlineRowsAsync(id, ct);
            await PinCourtComplaintDocumentAsync(id, request?.ClientCaseDocumentId, ct);
            var linkError = await ValidateCourtEventLinksAsync(id, request, ct);
            if (linkError is not null)
            {
                return BadRequest(new { message = linkError });
            }

            var actorUserId = User.GetUserId();
            var actorName = User.GetDisplayName();
            var now = DateTime.UtcNow;
            var courtEvent = new ClientCaseCourtEvent
            {
                ClientCaseId = id,
                EventType = validation.EventType,
                Title = validation.Title,
                Description = validation.Description,
                ScheduledAt = validation.ScheduledAt,
                AllDay = validation.AllDay,
                CourtInstance = validation.CourtInstance,
                CourtId = court?.Id,
                CourtName = validation.CourtName,
                CourtCaseNumber = validation.CourtCaseNumber,
                Courtroom = validation.Courtroom,
                JudgeName = validation.JudgeName,
                SecretaryName = validation.SecretaryName,
                MovementStatus = validation.MovementStatus,
                ResultSummary = validation.ResultSummary,
                SourceType = validation.SourceType,
                ClientCaseDocumentId = request?.ClientCaseDocumentId,
                ProceduralDeadlineId = request?.ProceduralDeadlineId,
                CreatedAt = now,
                CreatedByUserId = actorUserId,
                CreatedByUserName = Truncate(actorName, 256),
                UpdatedAt = now,
                UpdatedByUserId = actorUserId,
                UpdatedByUserName = Truncate(actorName, 256),
            };

            _db.ClientCaseCourtEvents.Add(courtEvent);
            AppendCaseEvent(clientCase, $"Добавлено судебное событие «{courtEvent.Title}» на {courtEvent.ScheduledAt:dd.MM.yyyy HH:mm}. Автор: {actorName}.");
            _db.SetAuditReason($"Добавлено судебное событие дела: {courtEvent.Title}");
            await _db.SaveChangesAsync(ct);

            AddCourtEventHistory(courtEvent, "created", $"Событие создано: {courtEvent.Title}.", actorUserId, actorName);
            await SyncCourtEventDeadlineSourceAsync(courtEvent, null, actorUserId, actorName, ct);
            notifyAfterCommit = () => AddCourtEventUserNotificationsAsync(clientCase, courtEvent, "created", actorUserId, actorName, ct);
            await _db.SaveChangesAsync(ct);
            await ClientCaseDeadlineTaskSyncService.SyncAsync(_db, clientCase.Id, actorUserId, actorName, ct);
            journalChanged = true;
            notificationId = await QueueCourtNotificationAsync(clientCase, new("event", "created", courtEvent, null, journalChanged), actorUserId, actorName, ct);

            return Created($"/api/v2/cases/{id}/court-events/{courtEvent.Id}", MapCourtEvent(courtEvent, await ResolveCaseStatusClockAsync(ct)));
        }, ct);
        await CompleteCourtWriteAsync(result, journalChanged, notifyAfterCommit, ct, notificationId);
        return (ActionResult)result;
    }

    /// <summary>
    /// Обновляет судебное событие видимого дела. Связанные документ и
    /// процессуальный срок принимаются только из того же дела; смена срока
    /// атомарно снимает прежнюю обратную связь и создаёт новую запись истории.
    /// </summary>
    [HttpPut("{id:int}/court-events/{courtEventId:int}")]
    public async Task<ActionResult<ClientCaseCourtEventDto>> UpdateCourtEvent(
        int id,
        int courtEventId,
        [FromBody] UpsertClientCaseCourtEventRequest? request,
        CancellationToken ct)
    {
        var journalChanged = false;
        Func<Task>? notifyAfterCommit = null;
        long? notificationId = null;
        var result = await WithCurrentCourtWriteAsync(id, async clientCase =>
        {
            await PinCourtEventDeadlineRowsAsync(id, ct);
            var courtEvent = await _db.ClientCaseCourtEvents
                .FirstOrDefaultAsync(item => item.Id == courtEventId && item.ClientCaseId == id, ct);
            if (courtEvent is null)
            {
                return NotFound();
            }

            await PinCourtDirectoryItemAsync(request?.CourtId, ct);
            var court = await ResolveCourtDirectoryItemForRequestAsync(request?.CourtId, ct);
            if (request?.CourtId is not null && court is null)
            {
                return BadRequest(new { message = "Судебная инстанция не найдена в справочнике." });
            }

            var validation = await ValidateCourtEventRequestAsync(request, clientCase, court, courtEvent, ct);
            if (validation.Error is not null)
            {
                return BadRequest(new { message = validation.Error });
            }

            await PinCourtComplaintDocumentAsync(id, request?.ClientCaseDocumentId, ct);
            var linkError = await ValidateCourtEventLinksAsync(id, request, ct, courtEventId);
            if (linkError is not null)
            {
                return BadRequest(new { message = linkError });
            }

            var actorUserId = User.GetUserId();
            var actorName = User.GetDisplayName();
            var oldProceduralDeadlineId = courtEvent.ProceduralDeadlineId;
            var previousScheduledAt = courtEvent.ScheduledAt;
            var previousAllDay = courtEvent.AllDay;
            var wasRescheduled = string.Equals(courtEvent.EventType, CourtSyncNormalization.EventTypes.Hearing, StringComparison.OrdinalIgnoreCase)
                && string.Equals(validation.EventType, CourtSyncNormalization.EventTypes.Hearing, StringComparison.OrdinalIgnoreCase)
                && (courtEvent.ScheduledAt != validation.ScheduledAt || courtEvent.AllDay != validation.AllDay);
            if (wasRescheduled)
            {
                courtEvent.PreviousScheduledAt = previousScheduledAt;
                courtEvent.PreviousAllDay = previousAllDay;
            }
            else if (!string.Equals(validation.EventType, CourtSyncNormalization.EventTypes.Hearing, StringComparison.OrdinalIgnoreCase))
            {
                courtEvent.PreviousScheduledAt = null;
                courtEvent.PreviousAllDay = null;
            }
            courtEvent.EventType = validation.EventType;
            courtEvent.Title = validation.Title;
            courtEvent.Description = validation.Description;
            courtEvent.ScheduledAt = validation.ScheduledAt;
            courtEvent.AllDay = validation.AllDay;
            courtEvent.CourtInstance = validation.CourtInstance;
            // Legacy updates can omit both fields. An explicit instance without a court unlinks the directory item.
            if (court is not null || !string.IsNullOrWhiteSpace(request?.CourtInstance))
                courtEvent.CourtId = court?.Id;
            courtEvent.CourtName = validation.CourtName;
            courtEvent.CourtCaseNumber = validation.CourtCaseNumber;
            courtEvent.Courtroom = validation.Courtroom;
            courtEvent.JudgeName = validation.JudgeName;
            courtEvent.SecretaryName = validation.SecretaryName;
            courtEvent.MovementStatus = validation.MovementStatus;
            courtEvent.ResultSummary = validation.ResultSummary;
            courtEvent.SourceType = validation.SourceType;
            courtEvent.ClientCaseDocumentId = request?.ClientCaseDocumentId;
            courtEvent.ProceduralDeadlineId = request?.ProceduralDeadlineId;
            courtEvent.UpdatedAt = DateTime.UtcNow;
            courtEvent.UpdatedByUserId = actorUserId;
            courtEvent.UpdatedByUserName = Truncate(actorName, 256);

            AppendCaseEvent(clientCase, $"Обновлено судебное событие «{courtEvent.Title}». Автор: {actorName}.");
            _db.SetAuditReason($"Обновлено судебное событие дела: {courtEvent.Title}");
            AddCourtEventHistory(courtEvent, wasRescheduled ? "rescheduled" : "updated",
                wasRescheduled
                    ? $"Расписание заседания изменено: {previousScheduledAt:dd.MM.yyyy HH:mm}{(previousAllDay ? " (весь день)" : "")} → {validation.ScheduledAt:dd.MM.yyyy HH:mm}{(validation.AllDay ? " (весь день)" : "")}."
                    : $"Событие обновлено: {courtEvent.Title}.", actorUserId, actorName);
            await SyncCourtEventDeadlineSourceAsync(courtEvent, oldProceduralDeadlineId, actorUserId, actorName, ct);
            notifyAfterCommit = () => AddCourtEventUserNotificationsAsync(clientCase, courtEvent, wasRescheduled ? "rescheduled" : "updated", actorUserId, actorName, ct);
            await _db.SaveChangesAsync(ct);
            await ClientCaseDeadlineTaskSyncService.SyncAsync(_db, clientCase.Id, actorUserId, actorName, ct);
            journalChanged = true;
            notificationId = await QueueCourtNotificationAsync(clientCase, new("event", wasRescheduled ? "rescheduled" : "updated", courtEvent, null, journalChanged), actorUserId, actorName, ct);

            return Ok(MapCourtEvent(courtEvent, await ResolveCaseStatusClockAsync(ct)));
        }, ct);
        await CompleteCourtWriteAsync(result, journalChanged, notifyAfterCommit, ct, notificationId);
        return (ActionResult)result;
    }

    [HttpGet("{id:int}/court-events/{courtEventId:int}/history")]
    public async Task<ActionResult<IReadOnlyList<ClientCaseCourtEventHistoryDto>>> GetCourtEventHistory(
        int id,
        int courtEventId,
        CancellationToken ct)
    {
        if (await RequireCasesPermissionAsync(static permission => permission.CanView, ct) is { } forbidden)
        {
            return forbidden;
        }

        var visibility = await ResolveCasesVisibilityAsync(ct);
        if (visibility is null)
        {
            return Unauthorized();
        }

        var exists = await _db.ClientCaseCourtEvents
            .AsNoTracking()
            .Where(item => item.Id == courtEventId && item.ClientCaseId == id)
            .AnyAsync(item => _db.ClientCases
                .ApplyClientCaseVisibility(visibility)
                .Any(clientCase => clientCase.Id == item.ClientCaseId), ct);
        if (!exists)
        {
            return NotFound();
        }

        var history = await _db.ClientCaseCourtEventHistory
            .AsNoTracking()
            .Where(item => item.ClientCaseCourtEventId == courtEventId && item.ClientCaseId == id)
            .OrderByDescending(item => item.OccurredAt)
            .ThenByDescending(item => item.Id)
            .Select(item => MapCourtEventHistory(item))
            .ToListAsync(ct);

        return Ok(history);
    }

    /// <summary>
    /// Возвращает участников судебного процесса только для видимого пользователю дела.
    /// Проверка дела и загрузка упорядоченного списка выполняются одной SQL-командой.
    /// </summary>
    [HttpGet("{id:int}/court-parties")]
    public async Task<ActionResult<IReadOnlyList<ClientCaseCourtPartyDto>>> GetCourtParties(
        int id,
        [FromQuery] bool includeArchived,
        CancellationToken ct)
    {
        if (await RequireCasesPermissionAsync(static permission => permission.CanView, ct) is { } forbidden)
        {
            return forbidden;
        }

        var visibility = await ResolveCasesVisibilityAsync(ct);
        if (visibility is null)
        {
            return Unauthorized();
        }

        var result = await _db.ClientCases
            .AsNoTracking()
            .ApplyClientCaseVisibility(visibility)
            .Where(item => item.Id == id)
            .Select(item => new
            {
                Parties = item.CourtParties
                    .Where(party => includeArchived || !party.IsArchived)
                    .OrderBy(party => party.IsArchived)
                    .ThenBy(party => party.Side)
                    .ThenBy(party => party.DisplayName)
                    .ThenBy(party => party.Id)
                    .ToList(),
            })
            .FirstOrDefaultAsync(ct);
        if (result is null)
        {
            return NotFound();
        }

        return Ok(result.Parties.Select(MapCourtParty).ToList());
    }

    [HttpPost("{id:int}/court-parties")]
    public async Task<ActionResult<ClientCaseCourtPartyDto>> CreateCourtParty(
        int id,
        [FromBody] UpsertClientCaseCourtPartyRequest? request,
        CancellationToken ct)
    {
        var result = await WithCurrentCourtWriteAsync(id, async clientCase =>
        {
            await PinCourtRelatedPartyAsync(id, request?.RelatedPartyId, ct);
            var validation = await ValidateCourtPartyRequestAsync(id, request, ct);
            if (validation.Error is not null)
            {
                return BadRequest(new { message = validation.Error });
            }

            var actorUserId = User.GetUserId();
            var actorName = User.GetDisplayName();
            var now = DateTime.UtcNow;
            var party = new ClientCaseCourtParty
            {
                ClientCaseId = id,
                RelatedPartyId = validation.RelatedPartyId,
                DisplayName = validation.DisplayName,
                Side = validation.Side,
                ProcessRole = validation.ProcessRole,
                RepresentativeName = validation.RepresentativeName,
                Notes = validation.Notes,
                CreatedAt = now,
                CreatedByUserId = actorUserId,
                CreatedByUserName = Truncate(actorName, 256),
                UpdatedAt = now,
                UpdatedByUserId = actorUserId,
                UpdatedByUserName = Truncate(actorName, 256),
            };

            _db.ClientCaseCourtParties.Add(party);
            AppendCaseEvent(clientCase, $"Добавлена сторона процесса: {party.DisplayName} ({ResolveCourtPartySideLabel(party.Side)}). Автор: {actorName}.");
            _db.SetAuditReason($"Добавлена сторона процесса по делу: {party.DisplayName}");
            await _db.SaveChangesAsync(ct);

            return Created($"/api/v2/cases/{id}/court-parties/{party.Id}", MapCourtParty(party));
        }, ct);
        return (ActionResult)result;
    }

    [HttpDelete("{id:int}/court-parties/{partyId:int}")]
    public async Task<IActionResult> ArchiveCourtParty(int id, int partyId, CancellationToken ct)
    {
        var result = await WithCurrentCourtWriteAsync(id, async clientCase =>
        {
            await PinCourtPartyForWriteAsync(id, partyId, ct);
            var party = await _db.ClientCaseCourtParties
                .FirstOrDefaultAsync(item => item.Id == partyId && item.ClientCaseId == id, ct);
            if (party is null)
            {
                return NotFound();
            }

            if (!party.IsArchived)
            {
                party.IsArchived = true;
                party.UpdatedAt = DateTime.UtcNow;
                party.UpdatedByUserId = User.GetUserId();
                party.UpdatedByUserName = Truncate(User.GetDisplayName(), 256);
                AppendCaseEvent(clientCase, $"Сторона процесса архивирована: {party.DisplayName}. Автор: {User.GetDisplayName()}.");
                _db.SetAuditReason($"Сторона процесса архивирована: {party.DisplayName}");
                await _db.SaveChangesAsync(ct);
            }

            return NoContent();
        }, ct);
        return result;
    }

    [HttpPost("{id:int}/access-request")]
    public async Task<ActionResult<ClientCaseAccessRequestDto>> RequestAccess(
        int id,
        [FromBody] RequestCaseAccessRequest? request,
        CancellationToken ct)
    {
        if (await RequireCasesPermissionAsync(static permission => permission.CanView, ct) is { } forbidden)
        {
            return forbidden;
        }

        var currentUserId = User.GetUserId();
        if (!currentUserId.HasValue)
        {
            return Forbid();
        }

        var clientCase = await _db.ClientCases
            .WithCaseIncludes()
            .FirstOrDefaultAsync(item => item.Id == id, ct);
        if (clientCase is null)
        {
            return NotFound();
        }

        var actorName = User.GetDisplayName();
        var reason = NormalizeOptional(request?.Reason);
        reason = reason is null ? string.Empty : Truncate(NormalizeHistoryText(reason), 1000);
        var now = DateTime.UtcNow;

        clientCase.AccessRequestedAt = now;
        clientCase.AccessRequestedByUserId = currentUserId.Value;
        clientCase.AccessRequestedByUserName = Truncate(actorName, 256);
        clientCase.AccessRequestReason = reason;

        var reasonSuffix = string.IsNullOrWhiteSpace(reason) ? string.Empty : $" Причина: {reason}.";
        AppendCaseEvent(clientCase, $"Запрошен доступ к делу. Автор: {actorName}.{reasonSuffix}");
        _db.SetAuditReason($"Запрошен доступ к делу: {actorName}");

        var managerUserIds = await ResolveCaseAccessManagerUserIdsAsync(clientCase, currentUserId.Value, ct);
        if (_notificationService is not null)
        {
            await _notificationService.NotifyCaseAccessRequestedAsync(
                clientCase,
                actorName,
                currentUserId.Value,
                reason,
                now,
                managerUserIds,
                ct);
        }
        else
        {
            foreach (var managerUserId in managerUserIds)
            {
                await AddCaseUserNotificationAsync(
                    managerUserId,
                    UserNotificationTypes.CaseAccessRequested,
                    $"case:{clientCase.Id}:access-request:{now:yyyyMMddHHmmssfff}:{currentUserId.Value}",
                    $"Запрошен доступ к делу: {BuildCaseNotificationTitle(clientCase)}",
                    BuildCaseAccessRequestNotificationBody(clientCase, actorName, reason),
                    "violet",
                    clientCase,
                    new
                    {
                        requestedByUserId = currentUserId.Value,
                        requestedByUserName = actorName,
                        reason,
                        requestedAt = now,
                    },
                    ct);
            }
        }

        await _db.SaveChangesAsync(ct);

        return Ok(new ClientCaseAccessRequestDto
        {
            ClientCaseId = clientCase.Id,
            RequestedAt = now,
            RequestedByUserId = currentUserId.Value,
            RequestedByUserName = actorName,
            Reason = reason,
            IsHiddenFromExecutor = clientCase.IsHiddenFromExecutor,
        });
    }

    [HttpGet("access-requests")]
    public async Task<ActionResult<IReadOnlyList<ClientCaseAccessRequestListItemDto>>> GetAccessRequests(CancellationToken ct)
    {
        if (await RequireCasesPermissionAsync(static permission => permission.CanEdit, ct) is { } forbidden)
        {
            return forbidden;
        }

        var visibility = await ResolveCasesVisibilityAsync(ct);
        if (visibility is null)
        {
            return Unauthorized();
        }

        var items = await ApplyClientCaseAccessManagementVisibility(_db.ClientCases.AsQueryable(), visibility)
            .Where(item => item.AccessRequestedAt.HasValue)
            .OrderByDescending(item => item.AccessRequestedAt)
            .Take(100)
            .AsNoTracking()
            .Select(item => new ClientCaseAccessRequestRow
            {
                ClientCaseId = item.Id,
                CaseNumber = item.CaseNumber,
                Title = item.Title,
                ClientName = item.Client != null ? item.Client.Name : null,
                LegalEntityShortName = item.LegalEntity != null ? item.LegalEntity.ShortName : null,
                LegalEntityFullName = item.LegalEntity != null ? item.LegalEntity.FullName : null,
                ResponsibleUserId = item.ResponsibleUserId,
                ResponsibleFullName = item.ResponsibleUser != null ? item.ResponsibleUser.FullName : null,
                ResponsibleEmail = item.ResponsibleUser != null ? item.ResponsibleUser.Email : null,
                RequestedAt = item.AccessRequestedAt!.Value,
                AccessRequestedByUserId = item.AccessRequestedByUserId,
                AccessRequestedByUserName = item.AccessRequestedByUserName,
                Reason = item.AccessRequestReason,
                IsHiddenFromExecutor = item.IsHiddenFromExecutor,
            })
            .ToListAsync(ct);

        return Ok(items.Select(MapClientCaseAccessRequest).ToList());
    }

    [HttpPost("{id:int}/access-request/resolve")]
    public async Task<ActionResult<ClientCaseAccessRequestResolutionDto>> ResolveAccessRequest(
        int id,
        [FromBody] ResolveCaseAccessRequest? request,
        CancellationToken ct)
    {
        if (await RequireCasesPermissionAsync(static permission => permission.CanEdit, ct) is { } forbidden)
        {
            return forbidden;
        }

        var visibility = await ResolveCasesVisibilityAsync(ct);
        if (visibility is null)
        {
            return Unauthorized();
        }

        var clientCase = await ApplyClientCaseAccessManagementVisibility(_db.ClientCases.AsQueryable(), visibility)
            .FirstOrDefaultAsync(item => item.Id == id, ct);
        if (clientCase is null)
        {
            return NotFound();
        }

        if (!clientCase.AccessRequestedAt.HasValue)
        {
            return BadRequest(new { message = "По этому делу нет активного запроса доступа." });
        }

        var requestedByUserId = clientCase.AccessRequestedByUserId;
        var requestedByUserName = clientCase.AccessRequestedByUserName;
        var requestReason = clientCase.AccessRequestReason;
        var grant = request?.Grant == true;
        var actorName = User.GetDisplayName();
        var actorUserId = User.GetUserId();
        var resolvedAt = DateTime.UtcNow;
        var comment = NormalizeOptional(request?.Comment);
        comment = comment is null ? string.Empty : Truncate(NormalizeHistoryText(comment), 1000);
        var commentSuffix = string.IsNullOrWhiteSpace(comment) ? string.Empty : $" Комментарий: {comment}.";

        if (grant)
        {
            ApplyHiddenFromExecutorMetadata(clientCase, isHidden: false, User.GetUserId(), actorName);
            AppendCaseEvent(clientCase, $"Запрос доступа разрешен. Решение: {actorName}.{commentSuffix}");
            _db.SetAuditReason($"Запрос доступа к делу разрешен: {actorName}");
        }
        else
        {
            clientCase.AccessRequestedAt = null;
            clientCase.AccessRequestedByUserId = null;
            clientCase.AccessRequestedByUserName = string.Empty;
            clientCase.AccessRequestReason = string.Empty;
            AppendCaseEvent(clientCase, $"Запрос доступа отклонен. Решение: {actorName}.{commentSuffix}");
            _db.SetAuditReason($"Запрос доступа к делу отклонен: {actorName}");
        }

        if (requestedByUserId.HasValue && (!actorUserId.HasValue || requestedByUserId.Value != actorUserId.Value))
        {
            if (_notificationService is not null)
            {
                await _notificationService.NotifyCaseAccessResolvedAsync(
                    clientCase,
                    grant,
                    actorName,
                    actorUserId ?? 0,
                    requestedByUserId.Value,
                    requestedByUserName,
                    requestReason,
                    comment,
                    resolvedAt,
                    ct);
            }
            else
            {
                await AddCaseUserNotificationAsync(
                    requestedByUserId.Value,
                    UserNotificationTypes.CaseAccessResolved,
                    $"case:{clientCase.Id}:access-request:resolved:{(grant ? "granted" : "denied")}:{resolvedAt:yyyyMMddHHmmssfff}:{requestedByUserId.Value}",
                    grant
                        ? $"Доступ к делу разрешен: {BuildCaseNotificationTitle(clientCase)}"
                        : $"Доступ к делу отклонен: {BuildCaseNotificationTitle(clientCase)}",
                    BuildCaseAccessResolutionNotificationBody(clientCase, grant, actorName, comment),
                    grant ? "emerald" : "orange",
                    clientCase,
                    new
                    {
                        requestedByUserId,
                        requestedByUserName,
                        requestReason,
                        resolvedByUserName = actorName,
                        resolvedAt,
                        granted = grant,
                        comment,
                    },
                    ct);
            }
        }

        await _db.SaveChangesAsync(ct);

        return Ok(new ClientCaseAccessRequestResolutionDto
        {
            ClientCaseId = clientCase.Id,
            Granted = grant,
            ResolvedAt = resolvedAt,
            ResolvedByUserName = actorName,
            IsHiddenFromExecutor = clientCase.IsHiddenFromExecutor,
        });
    }

    /// <summary>
    /// Формирует хронологию дела из сохранённой истории с учётом часового пояса пользователя.
    /// История и настройка пояса выбираются одной компактной SQL-проекцией.
    /// </summary>
    [HttpGet("{id:int}/timeline")]
    public async Task<ActionResult<IReadOnlyList<ClientCaseTimelineEntryDto>>> GetTimeline(int id, CancellationToken ct)
    {
        if (await RequireCasesPermissionAsync(static permission => permission.CanView, ct) is { } forbidden)
        {
            return forbidden;
        }

        var visibility = await ResolveCasesVisibilityAsync(ct);
        if (visibility is null)
        {
            return Unauthorized();
        }

        var history = await LoadCaseHistoryAsync(id, visibility, ct);
        if (history is null)
        {
            return NotFound();
        }

        var timeZone = CalendarTimeZoneHelper.ResolveTimeZone(history.TimeZoneId);
        var timeline = SplitCaseHistory(history.EventHistory)
            .Select((line, index) => MapTimelineEntry(history.Id, line, index, timeZone))
            .OrderByDescending(item => item.OccurredAt ?? DateTime.MinValue)
            .ThenByDescending(item => item.Id)
            .ToList();

        return Ok(timeline);
    }

    /// <summary>
    /// Возвращает внутреннюю переписку дела и доступные метаданные её вложений.
    /// Дело и часовой пояс читаются вместе; документы загружаются одним пакетным запросом
    /// только тогда, когда в истории действительно присутствуют ссылки на вложения.
    /// </summary>
    [HttpGet("{id:int}/conversation")]
    public async Task<ActionResult<IReadOnlyList<ClientCaseConversationEntryDto>>> GetConversation(int id, CancellationToken ct)
    {
        if (await RequireCasesPermissionAsync(static permission => permission.CanView, ct) is { } forbidden)
        {
            return forbidden;
        }

        var visibility = await ResolveCasesVisibilityAsync(ct);
        if (visibility is null)
        {
            return Unauthorized();
        }

        var history = await LoadCaseHistoryAsync(id, visibility, ct);
        if (history is null)
        {
            return NotFound();
        }

        var timeZone = CalendarTimeZoneHelper.ResolveTimeZone(history.TimeZoneId);
        var conversation = MapCaseConversation(history.Id, history.EventHistory, timeZone);
        await PopulateConversationAttachmentsAsync(id, conversation, ct);
        return Ok(conversation);
    }

    /// <summary>
    /// Возвращает компактную сводку одного дела, не загружая поля полной карточки.
    /// Суммы и статистика задач рассчитываются пакетными агрегатами.
    /// </summary>
    [HttpGet("{id:int}/summary")]
    public async Task<ActionResult<ClientCaseSummaryDto>> GetSummary(int id, CancellationToken ct)
    {
        if (await RequireCasesPermissionAsync(static permission => permission.CanView, ct) is { } forbidden)
        {
            return forbidden;
        }

        var visibility = await ResolveCasesVisibilityAsync(ct);
        if (visibility is null)
        {
            return Unauthorized();
        }

        var paymentsVisibility = (await ResolveCaseMoneyAccessAsync(ct))?.Visibility;
        var canViewFinance = paymentsVisibility is not null;
        var clientCase = await _db.ClientCases
            .ApplyClientCaseVisibility(visibility)
            .AsNoTracking()
            .Where(item => item.Id == id)
            .Select(item => new ClientCase
            {
                Id = item.Id,
                Title = item.Title,
                CaseNumber = item.CaseNumber,
                Status = item.Status,
                Priority = item.Priority,
                Stage = item.Stage,
                ResponsibleUserId = item.ResponsibleUserId,
                StartDate = item.StartDate,
                DueDate = item.DueDate,
                NextHearingAt = item.NextHearingAt,
                FeeAmount = item.FeeAmount,
                LastViewedAt = item.LastViewedAt,
                LastViewedByUserId = item.LastViewedByUserId,
                LastViewedByUserName = item.LastViewedByUserName,
                Client = item.Client == null
                    ? null
                    : new Client { Id = item.Client.Id, Name = item.Client.Name },
                LegalEntity = item.LegalEntity == null
                    ? null
                    : new LegalEntity
                    {
                        Id = item.LegalEntity.Id,
                        ShortName = item.LegalEntity.ShortName,
                        FullName = item.LegalEntity.FullName,
                    },
                ResponsibleUser = item.ResponsibleUser == null
                    ? null
                    : new User
                    {
                        Id = item.ResponsibleUser.Id,
                        FullName = item.ResponsibleUser.FullName,
                        Email = item.ResponsibleUser.Email,
                    },
            })
            .FirstOrDefaultAsync(ct);
        if (clientCase is null)
        {
            return NotFound();
        }

        if (canViewFinance)
        {
            await ApplyFinanceSummaryAsync([clientCase], ct, paymentsVisibility);
        }
        else
        {
            HideCaseFinanceData([clientCase]);
        }
        await ApplyTaskSummaryAsync([clientCase], ct);

        return Ok(MapCaseSummary(clientCase, canViewFinance));
    }

    /// <summary>
    /// Возвращает финансовую сводку дела: счета, платежи, календарь и договоры.
    /// Карточка дела выбирается компактно, а договоры из разных типов связей объединяются
    /// на стороне БД одной командой без повторной загрузки одинаковых записей.
    /// </summary>
    [HttpGet("{id:int}/finance")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<ActionResult<ClientCaseFinanceDetailDto>> GetFinance(
        int id, CancellationToken ct, [FromQuery] CaseFinanceFilters? filters = null)
    {
        var result = await ReadCaseFinanceAsync(id, filters, export: false, ct);
        return result.Result ?? Ok(result.Value);
    }

    [HttpGet("{id:int}/finance/export.csv")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<IActionResult> ExportCaseFinanceCsv(
        int id, CancellationToken ct, [FromQuery] CaseFinanceFilters? filters = null)
    {
        var result = await ReadCaseFinanceAsync(id, filters, export: true, ct);
        if (result.Result is { } error) return error;
        if (result.Value is not { CanExport: true } detail) return Forbid();

        return File(BuildCaseFinanceCsv(detail, ct), "text/csv; charset=utf-8", $"case-{id}-finance.csv");
    }

    private async Task<ActionResult<ClientCaseFinanceDetailDto>> ReadCaseFinanceAsync(
        int id, CaseFinanceFilters? filters, bool export, CancellationToken ct)
    {
        var cases = await ResolveCasesAccessAsync(ct);
        if (cases?.Permission is not { CanView: true }) return Forbid();
        var paymentsAccess = await PayPlanner.Api.Services.Banking.BankStatementImportAccess.ResolveAsync(_db, User, ct);
        if (paymentsAccess?.Permission is not { CanView: true }) return Forbid();
        var canExport = paymentsAccess.Visibility.IsAdmin
            || cases.Permission.CanExport && paymentsAccess.Section.Permission?.CanExport == true;
        if (export && !canExport) return Forbid();

        if (!CaseFinanceSelection.TryCreate(filters, out var selection))
            return BadRequest(new { message = "Проверьте вид даты, границы периода и поисковую строку (до 200 символов)." });

        var paymentsVisibility = paymentsAccess.Visibility;
        var header = await _db.ClientCases
            .ApplyClientCaseVisibility(cases.Visibility)
            .AsNoTracking()
            .Where(item => item.Id == id)
            .Select(item => new
            {
                Case = new ClientCase
                {
                    Id = item.Id,
                    Title = item.Title,
                    FeeAmount = item.FeeAmount,
                    Client = item.Client == null ? null : new Client { Id = item.Client.Id, Name = item.Client.Name },
                    LegalEntity = item.LegalEntity == null ? null : new LegalEntity
                    {
                        Id = item.LegalEntity.Id,
                        ShortName = item.LegalEntity.ShortName,
                        FullName = item.LegalEntity.FullName,
                    },
                },
                TimeZoneId = _db.UserSettings.Where(setting => setting.UserId == paymentsVisibility.UserId
                    && setting.Key == CalendarTimeZoneHelper.UserTimeZoneSettingKey)
                    .Select(setting => setting.Value).FirstOrDefault(),
                HasPowers = item.Documents.Any(doc => doc.DocumentType == "Доверенность"),
            })
            .FirstOrDefaultAsync(ct);
        if (header is null) return NotFound();
        var clientCase = header.Case;
        var timeZone = CalendarTimeZoneHelper.ResolveTimeZone(header.TimeZoneId);
        var detail = new ClientCaseFinanceDetailDto
        {
            CaseId = clientCase.Id,
            CaseTitle = clientCase.Title,
            OwnerName = ResolveCaseOwnerName(clientCase),
            HasCompletePaymentVisibility = HasCompleteCasePaymentVisibility(paymentsAccess),
            CanExportPayments = canExport,
            Filters = selection.Filters,
        };
        var accounts = new Lazy<Task<SectionAccessContext?>>(() =>
            _db.ResolveSectionAccessAsync(User, RolePermissionCatalog.Accounts, ct));
        var documentsExportable = await AddFinanceDocumentsAsync(detail, selection, header.HasPowers,
            paymentsVisibility, accounts, timeZone, paymentsAccess.AllowedCompanyIds, ct);
        canExport &= documentsExportable;
        if (selection.Filters?.Section is "acts" or "powers")
        {
            detail.CanExport = canExport;
            return detail;
        }

        var accountsAccess = await accounts.Value;
        var accountSources = _db.Payments.ApplyPaymentVisibility(accountsAccess?.Visibility);
        var invoiceCards = accountSources.ApplyInvoiceRepresentativeFilter(_db.Payments);
        var paymentQuery = CaseFinanceAccruals.ScopeCompanies(_db,
                _db.Payments.AsNoTracking().ApplyPaymentVisibility(paymentsVisibility), paymentsAccess.AllowedCompanyIds)
            .ApplyUnambiguousInvoiceLinks()
            .Include(payment => payment.InvoiceClientCases)
            .Include(payment => payment.PaymentSource)
            .Where(payment =>
                (payment.ClientCaseId.HasValue && payment.ClientCaseId.Value == id) ||
                payment.InvoiceClientCases.Any(link => link.ClientCaseId == id));
        var sources = await CaseFinanceAccruals.IncludeCaseAccrualSources(_db, paymentQuery)
            .Select(payment => new
            {
                Payment = payment,
                SellerCompanyId = payment.SellerCompanyId ?? _db.CompanyBranches
                    .Where(branch => branch.Id == payment.SellerBranchId).Select(branch => (int?)branch.LegalEntityId).FirstOrDefault(),
                CanViewInvoice = accountSources.Any(row => row.Id == payment.Id),
                CanOpenInvoice = invoiceCards.Any(row => row.Id == payment.Id),
                ClientName = payment.Client == null ? null : payment.Client.Name,
                EntityName = payment.LegalEntity == null ? null : payment.LegalEntity.ShortName ?? payment.LegalEntity.FullName,
                ExpenseName = payment.ExpenseClient == null ? null : payment.ExpenseClient.Name,
                ExpenseEntity = payment.ExpenseLegalEntity == null ? null : payment.ExpenseLegalEntity.ShortName ?? payment.ExpenseLegalEntity.FullName,
            }).ToListAsync(ct);
        var invoiceSourceIds = sources.Where(row => row.CanViewInvoice).Select(row => row.Payment.Id).ToHashSet();
        var payments = sources.Select(row =>
        {
            var payment = row.Payment;
            payment.SellerCompanyId = row.SellerCompanyId;
            payment.CounterpartyName = NormalizeOptional(payment.CounterpartyName)
                ?? (payment.Type == PaymentType.Expense ? NormalizeOptional(row.ExpenseName) ?? NormalizeOptional(row.ExpenseEntity) : null)
                ?? NormalizeOptional(row.ClientName) ?? NormalizeOptional(row.EntityName);
            return payment;
        }).ToList();

        var accruals = await CaseFinanceAccruals.ReadAsync(_db, payments, paymentsVisibility, ct,
            allowedCompanyIds: paymentsAccess.AllowedCompanyIds);
        var finance = accruals.Project(accruals.SelectCandidates(payments));
        // Исключаем недоступные счета после свёртки графика, чтобы заголовок
        // рассрочки не заменил платежи. У самих платежей права отдельные.
        var paymentBalances = finance.Payments
            .Where(row => row.Source.DocumentKind != DocumentKind.Invoice || invoiceSourceIds.Contains(row.Source.Id))
            .OrderByDescending(payment => selection.Filters?.DateField switch
            {
                "planned" => ResolveFinancePaymentCalendarDate(payment.Source),
                "paid" => payment.Source.PaidDate,
                _ => payment.Source.Date,
            })
            .ThenByDescending(payment => payment.Source.Id)
            .ToList();
        if (paymentBalances.Count != finance.Payments.Count) detail.HasCompletePaymentVisibility = false;
        if (selection.Filters?.Section == "operations")
        {
            // Журнал фактических операций загружается отдельно. Проводки журнала
            // не суммируются повторно с планом и оплатами в сводке дела.
            var canExportOperations = await AddFinanceOperationsAsync(detail, selection, paymentBalances, accountsAccess, ct);
            detail.CanExport = canExport && canExportOperations;
            return detail;
        }

        var visiblePayments = paymentBalances.Select(payment => payment.Source).ToList();

        var cards = sources.Where(row => row.CanOpenInvoice).Select(row => row.Payment).ToList();
        var contractsAccess = await _db.ResolveSectionAccessAsync(User, RolePermissionCatalog.Contracts, ct);
        var linkedContracts = await LoadFinanceContractsAsync(
            id, visiblePayments.Concat(cards).ToList(), paymentsAccess.AllowedCompanyIds, contractsAccess?.Visibility, ct);
        var today = CalendarTimeZoneHelper.ToUserLocal(DateTime.UtcNow, timeZone).Date;

        // Сначала восстанавливаем полный счёт и учитываем сторно. Отбор не должен
        // возвращать в доходы скрытый заголовок рассрочки или менять цену документа.
        var invoices = BuildFinanceInvoices(paymentBalances, cards, linkedContracts, today)
            .Where(invoice => invoiceSourceIds.Contains(invoice.Id) && invoice.SourcePaymentIds.All(invoiceSourceIds.Contains))
            .Where(selection.Includes).ToList();
        var contracts = linkedContracts.Values
            .OrderByDescending(contract => contract.Date)
            .ThenBy(contract => contract.Number)
            .ThenBy(contract => contract.Id)
            .Select(MapFinanceContract)
            .Where(selection.Includes).ToList();
        var balances = new List<CaseFinancePayment>();
        var rows = new List<ClientCaseFinancePaymentDto>();
        foreach (var balance in paymentBalances)
        {
            var row = MapFinancePayment(balance, linkedContracts, today);
            if (!invoiceSourceIds.Contains(row.Id) || row.InvoiceId is int invoiceId && !invoiceSourceIds.Contains(invoiceId))
            {
                row.InvoiceId = null;
                row.InvoiceNumber = null;
                row.InvoiceDate = null;
            }
            if (!selection.Includes(row)) continue;
            balances.Add(balance);
            rows.Add(row);
        }

        if (selection.Filters?.Order == "asc")
        {
            invoices.Reverse();
            contracts.Reverse();
            rows.Reverse();
        }
        detail.Totals = BuildFinanceTotals(clientCase, balances, finance.IncomeReduction, today, selection.Filters?.HasSelection == true);
        detail.Calendar = BuildFinanceCalendar(balances, today);
        detail.Invoices = invoices;
        detail.Payments = rows;
        detail.Contracts = contracts;
        detail.CanExport = canExport && CanExportFinanceDocuments(detail, contractsAccess, accountsAccess);
        return detail;
    }

    /// <summary>
    /// Возвращает страницу финансовых документов дела и сверку по компаниям с учётом всех фильтров.
    /// </summary>
    [HttpGet("{id:int}/finance/registry")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public Task<ActionResult<FinanceRegistryPage>> GetFinanceRegistry(
        int id, [FromQuery] FinanceRegistryQuery query, CancellationToken ct = default)
        => ReadFinanceRegistryAsync(id, query, ct);

    /// <summary>
    /// Выгружает все строки выбранного реестра, сверку и расхождения по компаниям.
    /// </summary>
    [HttpGet("{id:int}/finance/registry/export.xlsx")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public Task<IActionResult> ExportFinanceRegistryExcel(
        int id, [FromQuery] FinanceRegistryQuery query, CancellationToken ct = default)
        => WriteFinanceRegistryAsync(id, query, ct);

    [HttpGet("{id:int}/documents")]
    public async Task<ActionResult<IReadOnlyList<ClientCaseDocumentDto>>> GetDocuments(int id, CancellationToken ct)
    {
        if (await RequireCasesPermissionAsync(static permission => permission.CanView, ct) is { } forbidden)
        {
            return forbidden;
        }

        var visibility = await ResolveCasesVisibilityAsync(ct);
        if (visibility is null)
        {
            return Unauthorized();
        }

        var clientCase = await _db.ClientCases
            .ApplyClientCaseVisibility(visibility)
            .FirstOrDefaultAsync(item => item.Id == id, ct);
        if (clientCase is null)
        {
            return NotFound();
        }

        var storedDocuments = await _db.ClientCaseDocuments
            .AsNoTracking()
            .Where(item => item.ClientCaseId == id)
            .OrderBy(item => item.DocumentType)
            .ThenBy(item => item.OriginalFileName)
            .ThenByDescending(item => item.Version)
            .ThenByDescending(item => item.Id)
            .ToListAsync(ct);
        var documents = storedDocuments
            .Where(IsCaseDocumentAvailable)
            .ToList();

        var templates = await GetCaseDocumentTemplateLibraryAsync(ct);
        return Ok(MapDocuments(documents, templates));
    }

    [HttpGet("/api/case-documents")]
    public async Task<IActionResult> GetDocumentRegistry(
        [FromQuery] int? clientCaseId,
        [FromQuery] string? search,
        [FromQuery] string? documentType,
        [FromQuery] string? status,
        [FromQuery] int? sourceTaskId,
        [FromQuery] int? sourceEventId = null,
        [FromQuery] int? sourceWorkOrderId = null,
        [FromQuery] int? sourceInvoiceId = null,
        [FromQuery] string? sourceStage = null,
        [FromQuery] bool latestOnly = true,
        [FromQuery] int page = 1,
        [FromQuery] int pageSize = 50,
        CancellationToken ct = default)
    {
        if (await RequireCasesPermissionAsync(static permission => permission.CanView, ct) is { } forbidden)
        {
            return forbidden;
        }

        var visibility = await ResolveCasesVisibilityAsync(ct);
        if (visibility is null)
        {
            return Unauthorized();
        }

        page = Math.Max(1, page);
        pageSize = Math.Clamp(pageSize, 1, MaxRegistryPageSize);

        var visibleCaseIds = _db.ClientCases
            .ApplyClientCaseVisibility(visibility)
            .Select(item => item.Id);
        var query = _db.ClientCaseDocuments
            .AsNoTracking()
            .Where(item => visibleCaseIds.Contains(item.ClientCaseId));

        if (clientCaseId.HasValue)
        {
            query = query.Where(item => item.ClientCaseId == clientCaseId.Value);
        }

        var normalizedSearch = NormalizeOptional(search);
        if (normalizedSearch is not null)
        {
            query = query.Where(item =>
                item.OriginalFileName.Contains(normalizedSearch) ||
                item.DocumentType.Contains(normalizedSearch) ||
                item.Status.Contains(normalizedSearch) ||
                item.DocumentKey.Contains(normalizedSearch));
        }

        var normalizedType = NormalizeOptional(documentType);
        if (normalizedType is not null)
        {
            query = query.Where(item => item.DocumentType == normalizedType);
        }

        var normalizedStatus = NormalizeOptional(status);
        if (normalizedStatus is not null)
        {
            query = query.Where(item => item.Status == normalizedStatus);
        }

        if (sourceTaskId.HasValue)
        {
            var prefix = $"task-{sourceTaskId.Value}-";
            query = query.Where(item => EF.Functions.Like(item.DocumentKey, prefix + "%"));
        }

        if (sourceEventId.HasValue)
        {
            var key = BuildCourtEventDocumentKey(sourceEventId.Value);
            query = query.Where(item => item.DocumentKey == key);
        }

        if (sourceWorkOrderId.HasValue)
        {
            var key = BuildWorkOrderDocumentKey(sourceWorkOrderId.Value);
            query = query.Where(item => item.DocumentKey == key);
        }

        if (sourceInvoiceId.HasValue)
        {
            var key = BuildInvoiceDocumentKey(sourceInvoiceId.Value);
            query = query.Where(item => item.DocumentKey == key);
        }

        var normalizedSourceStage = NormalizeDocumentKey(sourceStage);
        if (normalizedSourceStage is not null)
        {
            var prefix = $"stage-{normalizedSourceStage}-";
            query = query.Where(item => EF.Functions.Like(item.DocumentKey, prefix + "%"));
        }

        if (latestOnly)
        {
            query = query.Where(item => item.DocumentKey == null || item.DocumentKey == "" || !_db.ClientCaseDocuments.Any(other =>
                other.ClientCaseId == item.ClientCaseId &&
                other.DocumentKey == item.DocumentKey &&
                other.Version > item.Version));
        }

        var total = await query.CountAsync(ct);
        var documents = await query
            .OrderByDescending(item => item.UploadedAt)
            .ThenByDescending(item => item.Id)
            .Skip((page - 1) * pageSize)
            .Take(pageSize)
            .ToListAsync(ct);
        var items = await MapDocumentsWithLatestAsync(documents, ct);

        return Ok(new { items, total, page, pageSize });
    }

    [HttpGet("/api/case-documents/{documentId:int}")]
    public async Task<ActionResult<ClientCaseDocumentDto>> GetDocumentById(int documentId, CancellationToken ct)
    {
        if (await RequireCasesPermissionAsync(static permission => permission.CanView, ct) is { } forbidden)
        {
            return forbidden;
        }

        var visibility = await ResolveCasesVisibilityAsync(ct);
        if (visibility is null)
        {
            return Unauthorized();
        }

        var document = await _db.ClientCaseDocuments
            .AsNoTracking()
            .FirstOrDefaultAsync(item => item.Id == documentId, ct);
        if (document is null)
        {
            return NotFound();
        }

        var canViewCase = await _db.ClientCases
            .ApplyClientCaseVisibility(visibility)
            .AsNoTracking()
            .AnyAsync(item => item.Id == document.ClientCaseId, ct);
        if (!canViewCase)
        {
            return NotFound();
        }

        var latestVersion = string.IsNullOrEmpty(document.DocumentKey)
            ? document.Version
            : await _db.ClientCaseDocuments
                .Where(item => item.ClientCaseId == document.ClientCaseId && item.DocumentKey == document.DocumentKey)
                .MaxAsync(item => (int?)item.Version, ct) ?? document.Version;

        var templates = await GetCaseDocumentTemplateLibraryAsync(ct);
        return Ok(MapDocument(document, document.Version == latestVersion, templates));
    }

    [HttpGet("{id:int}/documents/uploads")]
    public async Task<ActionResult<IReadOnlyList<CaseDocumentUploadState>>> GetDocumentUploads(int id,
        [FromQuery] Guid[]? uploadKeys, CancellationToken ct)
    {
        Response.Headers.CacheControl = "no-store";
        if (uploadKeys is null || uploadKeys.Length is < 1 or > 50 || uploadKeys.Contains(Guid.Empty))
            return BadRequest(new { message = "Укажите от 1 до 50 корректных идентификаторов загрузки." });
        var actor = User.GetUserId();
        if (actor is null or <= 0) return Unauthorized();
        if (_caseUploadStatusReader is null) return StatusCode(503);
        var states = await _caseUploadStatusReader.ReadAsync(id, actor.Value, uploadKeys, ct);
        return states is null ? Forbid() : Ok(states);
    }

    [HttpPost("{id:int}/documents/uploads/{uploadKey:guid}/retire")]
    public async Task<ActionResult<CaseDocumentUploadState>> RetireDocumentUpload(int id, Guid uploadKey, CancellationToken ct)
    {
        Response.Headers.CacheControl = "no-store";
        var actor = User.GetUserId();
        if (actor is null or <= 0) return Unauthorized();
        if (id <= 0 || uploadKey == Guid.Empty)
            return BadRequest(new { message = "Некорректный идентификатор попытки загрузки." });
        // A retirement result must be independently readable before exposing
        // this action. No file/provider I/O or new upload occurs here.
        if (_caseUploadStatusReader is null) return StatusCode(503);
        var outcome = await _caseUploadRetirement.RetireAsync(id, actor.Value, uploadKey, ct);
        if (outcome == "forbidden") return Forbid();
        if (outcome is "unknown" or "notFound") return NotFound();
        if (outcome is not ("retired" or "published")) return Conflict();
        var states = await _caseUploadStatusReader.ReadAsync(id, actor.Value, [uploadKey], ct);
        if (states is null) return Forbid();
        var state = states.SingleOrDefault(item => item.UploadKey == uploadKey);
        // Published intent alone is not a receipt. An uncertain response cannot
        // authorize the browser to release its old retry identity.
        return state?.Status is "retired" or "uploaded" ? Ok(state) : Conflict(state);
    }

    [HttpGet("{id:int}/documents/uploads/pending")]
    public async Task<ActionResult<CaseDocumentUploadPage>> GetPendingDocumentUploads(int id,
        CancellationToken ct, [FromQuery] string? after = null)
    {
        Response.Headers.CacheControl = "no-store";
        var actor = User.GetUserId();
        if (actor is null or <= 0) return Unauthorized();
        if (_caseUploadStatusReader is null) return StatusCode(503);
        try
        {
            var page = await _caseUploadStatusReader.ListPageAsync(id, actor.Value, ct, after);
            return page is null ? Forbid() : Ok(page);
        }
        catch (ArgumentException) { return BadRequest(new { message = "Некорректный указатель страницы загрузок." }); }
    }

    [HttpPost("{id:int}/documents")]
    [RequestSizeLimit(MaxCaseDocumentBytes + 1024 * 1024)]
    public async Task<ActionResult<ClientCaseDocumentDto>> UploadDocument(
        int id,
        [FromForm] IFormFile? file,
        [FromForm] string? documentType,
        [FromForm] string? status,
        [FromForm] string? documentKey,
        CancellationToken ct,
        [FromForm] Guid? caseFolderBindingVersion = null)
    {
        if (await RequireCasesPermissionAsync(static permission => permission.CanEdit, ct) is { } forbidden)
        {
            return forbidden;
        }

        var visibility = await ResolveCasesVisibilityAsync(ct);
        if (visibility is null)
        {
            return Unauthorized();
        }

        var clientCase = await _db.ClientCases
            .ApplyClientCaseVisibility(visibility)
            .FirstOrDefaultAsync(item => item.Id == id, ct);
        if (clientCase is null)
        {
            return NotFound();
        }

        return await UploadDocumentVersionCore(
            clientCase,
            file,
            documentType,
            status,
            documentKey,
            requireExistingDocument: false,
            ct, caseFolderBindingVersion);
    }

    [HttpPost("/api/case-documents/{documentId:int}/versions")]
    [RequestSizeLimit(MaxCaseDocumentBytes + 1024 * 1024)]
    public async Task<ActionResult<ClientCaseDocumentDto>> UploadDocumentVersionById(
        int documentId,
        [FromForm] IFormFile? file,
        [FromForm] string? documentType,
        [FromForm] string? status,
        CancellationToken ct,
        [FromForm] Guid? caseFolderBindingVersion = null)
    {
        if (await RequireCasesPermissionAsync(static permission => permission.CanEdit, ct) is { } forbidden)
        {
            return forbidden;
        }

        var visibility = await ResolveCasesVisibilityAsync(ct);
        if (visibility is null)
        {
            return Unauthorized();
        }

        var baseDocument = await _db.ClientCaseDocuments
            .AsNoTracking()
            .FirstOrDefaultAsync(item => item.Id == documentId, ct);
        if (baseDocument is null)
        {
            return NotFound();
        }

        var clientCase = await _db.ClientCases
            .ApplyClientCaseVisibility(visibility)
            .FirstOrDefaultAsync(item => item.Id == baseDocument.ClientCaseId, ct);
        if (clientCase is null)
        {
            return NotFound();
        }

        // Never trim a persisted key into another document's version group.
        if (!CaseDocumentKeys.IsValid(baseDocument.DocumentKey))
        {
            return Conflict(new { message = "Не удалось подтвердить ключ исходного документа. Загрузка версии недоступна." });
        }

        return await UploadDocumentVersionCore(
            clientCase,
            file,
            NormalizeOptional(documentType) ?? baseDocument.DocumentType,
            NormalizeOptional(status) ?? baseDocument.Status,
            baseDocument.DocumentKey,
            requireExistingDocument: true,
            ct, caseFolderBindingVersion);
    }

    [HttpPost("{id:int}/documents/generate-template")]
    public async Task<ActionResult<ClientCaseDocumentDto>> GenerateDocumentTemplate(
        int id,
        [FromBody] GenerateCaseDocumentTemplateRequest? request,
        CancellationToken ct)
    {
        if (await RequireCasesPermissionAsync(static permission => permission.CanEdit, ct) is { } forbidden)
        {
            return forbidden;
        }

        var visibility = await ResolveCasesVisibilityAsync(ct);
        if (visibility is null)
        {
            return Unauthorized();
        }

        var clientCase = await _db.ClientCases
            .WithCaseIncludes()
            .ApplyClientCaseVisibility(visibility)
            .FirstOrDefaultAsync(item => item.Id == id, ct);
        if (clientCase is null)
        {
            return NotFound();
        }

        if (_managedCaseUploads?.Enabled == true)
            return await GenerateManagedDocumentTemplateAsync(clientCase, request, ct);

        Guid? legacyUploadKey = null;
        var legacyActorId = User.GetUserId();
        var legacyHeader = Request.Headers["X-Upload-Key"];
        if (legacyActorId is > 0 && legacyHeader.Count == 1 && Guid.TryParse(legacyHeader[0], out var suppliedKey)
            && suppliedKey != Guid.Empty)
        {
            legacyUploadKey = suppliedKey;
            var blocked = await GetLegacyCaseUploadBlockAsync(clientCase.Id, legacyActorId.Value, suppliedKey, ct);
            if (blocked is not null) return LegacyCaseUploadBlockedResult(blocked);
        }

        var templateDefinitionResult = await ResolveCaseDocumentTemplateDefinitionAsync(request, ct);
        if (templateDefinitionResult.Error is not null)
        {
            return templateDefinitionResult.NotFound
                ? NotFound(new { message = templateDefinitionResult.Error })
                : BadRequest(new { message = templateDefinitionResult.Error });
        }

        if (!IsCaseDocumentTemplateApplicableToCase(templateDefinitionResult.Template, clientCase))
        {
            return BadRequest(new { message = "Шаблон документа не привязан к типу этого дела." });
        }

        var timeZone = await CalendarTimeZoneHelper.ResolveUserTimeZoneAsync(_db, User.GetUserId(), ct);
        var template = BuildCaseDocumentTemplate(clientCase, request, templateDefinitionResult.Template, timeZone);
        var latestVersion = await _db.ClientCaseDocuments
            .Where(item => item.ClientCaseId == id && item.DocumentKey == template.DocumentKey)
            .MaxAsync(item => (int?)item.Version, ct) ?? 0;
        var version = latestVersion + 1;
        var safeFileName = SanitizeFileName(template.FileName);
        var storedFileName = BuildStoredFileName(template.DocumentKey, version, safeFileName);
        var relativePath = _caseDocumentStorage.BuildRelativePath(id, storedFileName);

        var content = Encoding.UTF8.GetBytes(template.Html);
        var result = await SaveLegacyCaseUploadAtomicallyAsync(clientCase.Id, legacyActorId, legacyUploadKey, relativePath,
            () => _caseDocumentStorage.SaveAsync(relativePath, content, ct), async () =>
        {
            var document = new ClientCaseDocument
            {
                ClientCaseId = id,
                DocumentKey = template.DocumentKey,
                Version = version,
                DocumentType = template.DocumentType,
                Status = template.Status,
                OriginalFileName = safeFileName,
                StoredFileName = storedFileName,
                StoragePath = relativePath,
                ContentType = "text/html; charset=utf-8",
                SizeBytes = content.LongLength,
                UploadedByUserId = User.GetUserId(),
                UploadedByName = User.GetDisplayName(),
                UploadedAt = DateTime.UtcNow,
            };

            _db.ClientCaseDocuments.Add(document);
            AppendCaseEvent(
                clientCase,
                $"Сформирован шаблон «{document.OriginalFileName}»: тип «{document.DocumentType}», статус «{document.Status}», версия {document.Version}. Автор: {User.GetDisplayName()}.");
            await _db.SaveChangesAsync(ct);
            AddCaseDocumentAuditEvent(clientCase, document, "Generated", $"Сформирован документ из шаблона «{document.OriginalFileName}».");
            await AddCaseDocumentUserNotificationsAsync(
                clientCase,
                document,
                "generated",
                User.GetUserId(),
                User.GetDisplayName(),
                ct);
            await _db.SaveChangesAsync(ct);

            return Created($"/api/v2/cases/{id}/documents/{document.Id}", MapDocument(document, true, [templateDefinitionResult.Template]));
        }, ct);
        await _realtimePublisher.PublishTaskJournalChangedAsync(ct);
        return result;
    }

    private static readonly JsonSerializerOptions ManagedGeneratedDocumentJsonOptions = new(JsonSerializerDefaults.Web);

    private async Task<ActionResult<ClientCaseDocumentDto>> GenerateManagedDocumentTemplateAsync(
        ClientCase clientCase, GenerateCaseDocumentTemplateRequest? request, CancellationToken ct)
    {
        var header = Request.Headers["X-Upload-Key"];
        if (header.Count != 1 || !Guid.TryParse(header[0], out var uploadKey) || uploadKey == Guid.Empty)
            return BadRequest(new { message = "Для формирования документа требуется корректный идентификатор попытки." });
        var actorId = User.GetUserId();
        if (actorId is not > 0) return Unauthorized();
        var normalized = new GenerateCaseDocumentTemplateRequest
        {
            TemplateKey = NormalizeOptional(request?.TemplateKey),
            DocumentType = NormalizeOptional(request?.DocumentType),
            Status = NormalizeRequired(request?.Status, "Подготовлен")
        };
        if (normalized.TemplateKey is { Length: > 64 } || normalized.DocumentType is { Length: > 120 }
            || normalized.Status is { Length: > 120 })
            return BadRequest(new { message = "Проверьте код шаблона, тип и статус документа." });
        var requestJson = JsonSerializer.Serialize(new
        {
            version = 1,
            caseId = clientCase.Id,
            templateKey = normalized.TemplateKey,
            documentType = normalized.DocumentType,
            status = normalized.Status
        }, ManagedGeneratedDocumentJsonOptions);
        var requestHash = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(requestJson))).ToLowerInvariant();
        var notifications = CreateCaseDocumentNotifications();
        var templates = new GeneratedTemplateDocumentPublication(_db, new CaseDocumentPublicationRecords(_db, notifications));
        ManagedCaseDocumentPublication atomic = (path, publish, token) => SaveCaseDocumentAtomicallyAsync(path,
            () => Task.CompletedTask, publish, token, preserveFileOnFailure: true);
        var managed = _managedCaseUploads!;
        var result = await managed.TryResumeGeneratedAsync(clientCase.Id, actorId.Value, uploadKey,
            "template", requestHash, (_, _, _) => Task.FromResult(true), templates.PersistAsync, atomic, ct,
            templates.CanPublishAsync);
        if (result is null)
        {
            var selected = await ResolveCaseDocumentTemplateDefinitionAsync(normalized, ct);
            if (selected.Error is not null)
                return selected.NotFound ? NotFound(new { message = selected.Error }) : BadRequest(new { message = selected.Error });
            if (!IsCaseDocumentTemplateApplicableToCase(selected.Template, clientCase))
                return BadRequest(new { message = "Шаблон документа не привязан к типу этого дела." });
            var timeZone = await CalendarTimeZoneHelper.ResolveUserTimeZoneAsync(_db, actorId, ct);
            var rendered = BuildCaseDocumentTemplate(clientCase, normalized, selected.Template, timeZone);
            var name = SanitizeFileName(rendered.FileName);
            var bytes = Encoding.UTF8.GetBytes(rendered.Html);
            var snapshot = new GeneratedTemplateDocumentSnapshot(1, clientCase.Id, selected.Template.Key,
                selected.Template.Version, normalized.TemplateKey, normalized.DocumentType,
                name, rendered.DocumentType, rendered.Status);
            var generation = new ManagedCaseDocumentGeneration("template", requestHash,
                JsonSerializer.Serialize(snapshot, ManagedGeneratedDocumentJsonOptions));
            using var input = new MemoryStream(bytes, writable: false);
            var file = new FormFile(input, 0, bytes.Length, "file", name)
            { Headers = new HeaderDictionary(), ContentType = "text/html; charset=utf-8" };
            result = await managed.GenerateAsync(new(clientCase.Id, actorId.Value, User.GetDisplayName(), uploadKey,
                file, name, rendered.DocumentType, rendered.Status, rendered.DocumentKey), generation,
                (_, _, _) => Task.FromResult(true), templates.PersistAsync, atomic, ct, templates.CanPublishAsync);
        }
        if (result.Status == "uploaded" && result.DocumentId.HasValue)
        {
            var saved = await _db.ClientCaseDocuments.AsNoTracking()
                .SingleOrDefaultAsync(d => d.Id == result.DocumentId && d.ClientCaseId == clientCase.Id, ct);
            if (saved is null) return NotFound();
            var latest = !await _db.ClientCaseDocuments.AsNoTracking().AnyAsync(d =>
                d.ClientCaseId == clientCase.Id && d.DocumentKey == saved.DocumentKey && d.Version > saved.Version, ct);
            await notifications.FlushCommittedAsync(ct);
            await _realtimePublisher.PublishTaskJournalChangedAsync(ct);
            Response.Headers["X-Upload-Key"] = uploadKey.ToString("D");
            return Created($"/api/v2/cases/{clientCase.Id}/documents/{saved.Id}",
                MapDocument(saved, latest, await GetCaseDocumentTemplateLibraryAsync(ct)));
        }
        if (result.Status == "forbidden") return Forbid();
        if (result.Status == "notFound") return NotFound();
        if (result.Status == "invalid") return BadRequest(new { message = "Проверьте шаблон, тип, статус и размер документа." });
        if (result.Status == "conflict") return Conflict(new { message = "Данные этой попытки формирования документа изменились. Обновите карточку перед новой попыткой." });
        if (result.Status == "retired") return Conflict(new { message = "Эта попытка прекращена. Начните отдельную новую попытку формирования документа." });
        Response.Headers["Retry-After"] = "5";
        return StatusCode(503, new { message = "Обязательные копии документа ещё не готовы или хранилище недоступно. Документ пока не добавлен; повторите тот же запрос позже." });
    }

    [HttpGet("{id:int}/documents/{documentId:int}/download")]
    public async Task<IActionResult> DownloadDocument(int id, int documentId, CancellationToken ct)
    {
        if (await RequireCasesPermissionAsync(static permission => permission.CanView, ct) is { } forbidden)
        {
            return forbidden;
        }

        var visibility = await ResolveCasesVisibilityAsync(ct);
        if (visibility is null)
        {
            return Unauthorized();
        }

        var clientCase = await _db.ClientCases
            .ApplyClientCaseVisibility(visibility)
            .FirstOrDefaultAsync(item => item.Id == id, ct);
        if (clientCase is null)
        {
            return NotFound();
        }

        var document = await _db.ClientCaseDocuments
            .AsNoTracking()
            .FirstOrDefaultAsync(item => item.Id == documentId && item.ClientCaseId == id, ct);
        if (document is null)
        {
            return NotFound();
        }

        if (await TryDownloadManagedDocumentAsync(clientCase, document, ct) is { } managedDownload)
            return managedDownload;

        if (!_caseDocumentStorage.Exists(document.StoragePath))
        {
            return NotFound();
        }

        AddCaseDocumentAuditEvent(clientCase, document, "Downloaded", $"Документ «{document.OriginalFileName}» скачан.");
        await _db.SaveChangesAsync(ct);

        var fullPath = _caseDocumentStorage.ResolvePath(document.StoragePath);
        return PhysicalFile(fullPath, document.ContentType, document.OriginalFileName);
    }

    [HttpGet("/api/case-documents/{documentId:int}/download")]
    public async Task<IActionResult> DownloadDocumentById(int documentId, CancellationToken ct)
    {
        if (await RequireCasesPermissionAsync(static permission => permission.CanView, ct) is { } forbidden)
        {
            return forbidden;
        }

        var visibility = await ResolveCasesVisibilityAsync(ct);
        if (visibility is null)
        {
            return Unauthorized();
        }

        var document = await _db.ClientCaseDocuments
            .AsNoTracking()
            .FirstOrDefaultAsync(item => item.Id == documentId, ct);
        if (document is null)
        {
            return NotFound();
        }

        var clientCase = await _db.ClientCases
            .ApplyClientCaseVisibility(visibility)
            .FirstOrDefaultAsync(item => item.Id == document.ClientCaseId, ct);
        if (clientCase is null)
            return NotFound();
        if (await TryDownloadManagedDocumentAsync(clientCase, document, ct) is { } managedDownload)
            return managedDownload;
        if (!_caseDocumentStorage.Exists(document.StoragePath))
        {
            return NotFound();
        }

        AddCaseDocumentAuditEvent(clientCase, document, "Downloaded", $"Документ «{document.OriginalFileName}» скачан.");
        await _db.SaveChangesAsync(ct);

        var fullPath = _caseDocumentStorage.ResolvePath(document.StoragePath);
        return PhysicalFile(fullPath, document.ContentType, document.OriginalFileName);
    }

    private async Task<IActionResult?> TryDownloadManagedDocumentAsync(ClientCase clientCase, ClientCaseDocument document, CancellationToken ct)
    {
        if (_productStorageReader is null) return null;
        var managed = await _productStorageReader.OpenCaseDocumentReadAsync(clientCase.Id,
            document.Id, document.OriginalFileName, document.ContentType, async token =>
            {
                var access = await _db.ResolveSectionAccessAsync(User, RolePermissionCatalog.Cases, token, requireApprovedUser: true);
                return access?.Permission?.CanView == true && await _db.ClientCases.AsNoTracking()
                    .ApplyClientCaseVisibility(access.Visibility).AnyAsync(c => c.Id == clientCase.Id, token);
            }, ct);
        if (managed.Status == ProductStorageReadStatus.Legacy) return null;
        if (managed.Status == ProductStorageReadStatus.Deleted) return NotFound();
        if (managed.Status != ProductStorageReadStatus.Available || managed.File is not { } file)
            return StatusCode(StatusCodes.Status503ServiceUnavailable,
                new { message = "Проверенная копия документа временно недоступна. Повторите скачивание позже." });
        try
        {
            AddCaseDocumentAuditEvent(clientCase, document, "Downloaded", $"Документ «{document.OriginalFileName}» скачан.");
            await _db.SaveChangesAsync(ct);
            return new FileStreamResult(file.Content, document.ContentType)
            {
                FileDownloadName = document.OriginalFileName,
                EnableRangeProcessing = true,
            };
        }
        catch
        {
            await file.DisposeAsync();
            throw;
        }
    }

    [HttpPatch("/api/case-documents/{documentId:int}")]
    public async Task<ActionResult<ClientCaseDocumentDto>> UpdateDocumentById(
        int documentId,
        [FromBody] UpdateCaseDocumentRequest? request,
        CancellationToken ct)
    {
        if (await RequireCasesPermissionAsync(static permission => permission.CanEdit, ct) is { } forbidden)
        {
            return forbidden;
        }

        var visibility = await ResolveCasesVisibilityAsync(ct);
        if (visibility is null)
        {
            return Unauthorized();
        }

        var document = await _db.ClientCaseDocuments
            .FirstOrDefaultAsync(item => item.Id == documentId, ct);
        if (document is null)
        {
            return NotFound();
        }

        var clientCase = await _db.ClientCases
            .ApplyClientCaseVisibility(visibility)
            .FirstOrDefaultAsync(item => item.Id == document.ClientCaseId, ct);
        if (clientCase is null)
        {
            return NotFound();
        }

        var dto = await UpdateDocumentCore(clientCase, document, request, ct);
        return Ok(dto);
    }

    [HttpPatch("{id:int}/documents/{documentId:int}")]
    public async Task<ActionResult<ClientCaseDocumentDto>> UpdateDocument(
        int id,
        int documentId,
        [FromBody] UpdateCaseDocumentRequest? request,
        CancellationToken ct)
    {
        if (await RequireCasesPermissionAsync(static permission => permission.CanEdit, ct) is { } forbidden)
        {
            return forbidden;
        }

        var visibility = await ResolveCasesVisibilityAsync(ct);
        if (visibility is null)
        {
            return Unauthorized();
        }

        var clientCase = await _db.ClientCases
            .ApplyClientCaseVisibility(visibility)
            .FirstOrDefaultAsync(item => item.Id == id, ct);
        if (clientCase is null)
        {
            return NotFound();
        }

        var document = await _db.ClientCaseDocuments
            .FirstOrDefaultAsync(item => item.Id == documentId && item.ClientCaseId == id, ct);
        if (document is null)
        {
            return NotFound();
        }

        var dto = await UpdateDocumentCore(clientCase, document, request, ct);
        return Ok(dto);
    }

    private async Task<ActionResult<ClientCaseDocumentDto>> UploadDocumentVersionCore(
        ClientCase clientCase,
        IFormFile? file,
        string? documentType,
        string? status,
        string? documentKey,
        bool requireExistingDocument,
        CancellationToken ct, Guid? caseFolderBindingVersion)
    {
        if (caseFolderBindingVersion == Guid.Empty)
            return BadRequest(new { message = "Обновите папку дела и выберите актуальную версию привязки." });
        if (caseFolderBindingVersion is not null && _managedCaseUploads?.Enabled != true)
            return StatusCode(503, new { message = "Проверенная загрузка в папку дела пока недоступна." });
        var uploadError = UploadValidationHelper.ValidateRequiredFile(
            file,
            "Выберите файл для загрузки.",
            MaxCaseDocumentBytes,
            "Файл не должен превышать 25 МБ.");
        if (uploadError is not null)
        {
            return BadRequest(new { message = uploadError.Message });
        }
        var uploadFile = file!;

        var normalizedDocumentKey = CaseDocumentKeys.Normalize(documentKey);
        if (documentKey is not null && normalizedDocumentKey is null)
        {
            return BadRequest(new { message = "Некорректный ключ документа." });
        }

        // A source key from the case form can identify the first document,
        // whereas the version endpoints must always target an existing one.
        // Keep arbitrary/manual keys on the existing-version path.
        var allowInitialSourceDocument = false;
        if (!requireExistingDocument && normalizedDocumentKey is not null
            && ResolveDocumentSourceTaskId(normalizedDocumentKey) is > 0 and var sourceTaskId
            && !await _db.ClientCaseDocuments.AsNoTracking().AnyAsync(document =>
                document.ClientCaseId == clientCase.Id && document.DocumentKey == normalizedDocumentKey, ct))
        {
            var sourcePrefix = $"task-{sourceTaskId}-";
            if (!normalizedDocumentKey.StartsWith(sourcePrefix, StringComparison.Ordinal)
                || normalizedDocumentKey.Length <= sourcePrefix.Length)
            {
                return BadRequest(new { message = "Некорректная связь документа с задачей." });
            }
            var taskAccess = await _db.ResolveSectionAccessAsync(User, RolePermissionCatalog.Tasks, ct);
            if (taskAccess is null || taskAccess.Permission?.CanView != true || !await _db.TaskJournalItems
                .ApplyTaskVisibility(taskAccess.Visibility, _db)
                .AnyAsync(task => task.Id == sourceTaskId && task.ClientCaseId == clientCase.Id, ct))
            {
                return BadRequest(new { message = "Выберите доступную задачу этого дела для источника документа." });
            }
            allowInitialSourceDocument = true;
        }

        if (_managedCaseUploads?.Enabled == true)
        {
            if (requireExistingDocument && normalizedDocumentKey is null)
                return BadRequest(new { message = "Документ для новой версии не найден." });
            var header = Request.Headers["X-Upload-Key"];
            if (header.Count != 1 || !Guid.TryParse(header[0], out var uploadKey) || uploadKey == Guid.Empty)
                return BadRequest(new { message = "Для проверенной загрузки требуется корректный идентификатор попытки." });
            var actorId = User.GetUserId();
            if (actorId is null) return Unauthorized();
            var managed = await _managedCaseUploads.UploadAsync(new(clientCase.Id, actorId.Value, User.GetDisplayName(), uploadKey,
                uploadFile, SanitizeFileName(uploadFile.FileName), NormalizeRequired(documentType, "Документ"),
                NormalizeRequired(status, "Подготовлен"), normalizedDocumentKey, allowInitialSourceDocument, caseFolderBindingVersion), async (document, token) =>
            {
                await new CaseDocumentPublicationRecords(_db, CreateCaseDocumentNotifications())
                    .PersistUploadAsync(clientCase, document, document.Version == 1,
                        actorId.Value, User.GetDisplayName(), ResolveCaseStatusClock().NowLocal, token);
            }, (path, publish, token) => SaveCaseDocumentAtomicallyAsync(path, () => Task.CompletedTask, publish, token,
                preserveFileOnFailure: true), ct);
            if (managed.Status == "uploaded" && managed.DocumentId.HasValue)
            {
                var saved = await _db.ClientCaseDocuments.AsNoTracking()
                    .SingleOrDefaultAsync(d => d.Id == managed.DocumentId && d.ClientCaseId == clientCase.Id, ct);
                if (saved is null) return NotFound();
                var latest = !await _db.ClientCaseDocuments.AsNoTracking().AnyAsync(d =>
                    d.ClientCaseId == clientCase.Id && d.DocumentKey == saved.DocumentKey && d.Version > saved.Version, ct);
                await _realtimePublisher.PublishTaskJournalChangedAsync(ct);
                return Created($"/api/case-documents/{saved.Id}", MapDocument(saved, latest));
            }
            if (managed.Status == "forbidden") return Forbid();
            if (managed.Status == "notFound") return NotFound();
            if (managed.Status == "invalid") return BadRequest(new { message = "Проверьте файл (до 25 МБ), тип, статус и версию документа." });
            if (managed.Status == "conflict") return Conflict(new { message = "Документ или содержимое этой попытки изменились. Обновите карточку перед новой загрузкой." });
            if (managed.Status == "retired") return Conflict(new { message = "От этой попытки загрузки отказались. Она больше не добавит документ; начните отдельную новую загрузку." });
            Response.Headers["Retry-After"] = "5";
            return StatusCode(503, new { message = "Обязательные копии документа ещё не готовы или хранилище недоступно. Документ пока не добавлен; повторите отправку того же файла позже." });
        }

        Guid? legacyUploadKey = null;
        var legacyActorId = User.GetUserId();
        var legacyHeader = Request.Headers["X-Upload-Key"];
        if (legacyActorId is > 0 && legacyHeader.Count == 1 && Guid.TryParse(legacyHeader[0], out var suppliedKey)
            && suppliedKey != Guid.Empty)
        {
            legacyUploadKey = suppliedKey;
            var blocked = await GetLegacyCaseUploadBlockAsync(clientCase.Id, legacyActorId.Value, suppliedKey, ct);
            if (blocked is not null) return LegacyCaseUploadBlockedResult(blocked);
        }

        var isNewDocument = normalizedDocumentKey is null;
        if (isNewDocument)
        {
            if (requireExistingDocument)
            {
                return BadRequest(new { message = "Документ для новой версии не найден." });
            }

            normalizedDocumentKey = Guid.NewGuid().ToString("N");
        }

        var latestVersion = isNewDocument
            ? 0
            : await _db.ClientCaseDocuments
                .Where(item => item.ClientCaseId == clientCase.Id && item.DocumentKey == normalizedDocumentKey)
                .MaxAsync(item => (int?)item.Version, ct) ?? 0;

        if (!isNewDocument && latestVersion == 0 && !allowInitialSourceDocument)
        {
            return BadRequest(new { message = "Документ для новой версии не найден." });
        }

        isNewDocument = isNewDocument || latestVersion == 0;

        var version = latestVersion + 1;
        var safeFileName = SanitizeFileName(uploadFile.FileName);
        var storedFileName = BuildStoredFileName(normalizedDocumentKey!, version, safeFileName);
        var relativePath = _caseDocumentStorage.BuildRelativePath(clientCase.Id, storedFileName);

        var result = await SaveLegacyCaseUploadAtomicallyAsync(clientCase.Id, legacyActorId, legacyUploadKey, relativePath, async () =>
        {
            await using var stream = uploadFile.OpenReadStream();
            await _caseDocumentStorage.SaveAsync(relativePath, stream, ct);
        }, async () =>
        {
            var document = new ClientCaseDocument
            {
                ClientCaseId = clientCase.Id,
                DocumentKey = normalizedDocumentKey!,
                Version = version,
                DocumentType = NormalizeRequired(documentType, "Документ"),
                Status = NormalizeRequired(status, "Подготовлен"),
                OriginalFileName = safeFileName,
                StoredFileName = storedFileName,
                StoragePath = relativePath,
                ContentType = string.IsNullOrWhiteSpace(uploadFile.ContentType) ? "application/octet-stream" : uploadFile.ContentType,
                SizeBytes = uploadFile.Length,
                UploadedByUserId = User.GetUserId(),
                UploadedByName = User.GetDisplayName(),
                UploadedAt = DateTime.UtcNow,
            };

            _db.ClientCaseDocuments.Add(document);
            var eventPrefix = isNewDocument
                ? $"Документ «{document.OriginalFileName}» загружен"
                : $"Документ «{document.OriginalFileName}»: загружена новая версия";
            AppendCaseEvent(
                clientCase,
                $"{eventPrefix}: тип «{document.DocumentType}», статус «{document.Status}», версия {document.Version}. Добавил: {User.GetDisplayName()}.");
            await _db.SaveChangesAsync(ct);
            AddCaseDocumentAuditEvent(
                clientCase,
                document,
                isNewDocument ? "Created" : "VersionCreated",
                isNewDocument
                    ? $"Документ «{document.OriginalFileName}» загружен."
                    : $"Загружена новая версия документа «{document.OriginalFileName}».");
            await AddCaseDocumentUserNotificationsAsync(
                clientCase,
                document,
                isNewDocument ? "uploaded" : "version-created",
                User.GetUserId(),
                User.GetDisplayName(),
                ct);
            await _db.SaveChangesAsync(ct);

            return Created($"/api/case-documents/{document.Id}", MapDocument(document, true));
        }, ct);
        if (result.Result is CreatedResult) await _realtimePublisher.PublishTaskJournalChangedAsync(ct);
        return result;
    }

    private async Task<string?> GetLegacyCaseUploadBlockAsync(int caseId, int actorId, Guid key, CancellationToken ct)
    {
        var attempt = $"case-document:{caseId}:{actorId}:{key:N}";
        var commitKey = StorageObjectService.GetCommitOperationKey(attempt);
        var capacityKey = StorageObjectService.GetCapacityReservationKey(attempt);
        var localResource = StorageCapacityAdmission.ResourceKey("local", null);
        var row = await _db.ClientCases.AsNoTracking().TagWith("case-upload-legacy-fence")
            .Where(item => item.Id == caseId).Select(item => new
            {
                Retired = _db.CaseDocumentUploadRetirements.Any(retired => retired.CaseId == caseId
                    && retired.ActorId == actorId && retired.UploadKey == key),
                Managed = _db.StorageOperations.Any(operation => operation.OperationType == "commit" && operation.IdempotencyKey == commitKey)
                    || _db.StorageCapacityReservations.Any(reserve => reserve.IdempotencyKey == capacityKey
                        && reserve.ResourceKey == localResource && reserve.Status == StorageCapacityReservationStatuses.Pending)
                    || _db.GeneratedFinancialDocumentAttempts.Any(financial => financial.ClientCaseId == caseId
                        && financial.ActorId == actorId && financial.UploadKey == key)
            }).SingleOrDefaultAsync(ct);
        return row is null ? "notFound" : row.Retired ? "retired" : row.Managed ? "managed" : null;
    }

    private ActionResult<ClientCaseDocumentDto> LegacyCaseUploadBlockedResult(string status)
        => status == "retired" ? Conflict(new { message = "От этой попытки загрузки отказались. Начните отдельную новую загрузку." })
            : status == "notFound" ? NotFound()
            : status == "forbidden" ? Forbid()
            : StatusCode(503, new { message = "Эта попытка начата в проверенном хранилище. Она не может перейти в прежний режим записи; проверьте её состояние после восстановления режима хранения." });

    private sealed class LegacyCaseUploadBlockedException(string status) : Exception
    {
        public string Status { get; } = status;
    }

    private async Task<ActionResult<ClientCaseDocumentDto>> SaveLegacyCaseUploadAtomicallyAsync(int caseId, int? actorId, Guid? uploadKey,
        string relativePath, Func<Task> saveFile, Func<Task<ActionResult<ClientCaseDocumentDto>>> saveRecords, CancellationToken ct)
    {
        try
        {
            return await SaveCaseDocumentAtomicallyAsync(relativePath, saveFile, async () =>
            {
                if (actorId is > 0 && uploadKey.HasValue)
                {
                    await RequireLegacyCaseUploadAttemptAsync(caseId, actorId.Value, uploadKey.Value, ct);
                }
                return await saveRecords();
            }, ct);
        }
        catch (LegacyCaseUploadBlockedException failure) { return LegacyCaseUploadBlockedResult(failure.Status); }
    }

    private async Task RequireLegacyCaseUploadAttemptAsync(int caseId, int actorId, Guid key, CancellationToken ct)
    {
        if (await _db.ClientCases.Where(item => item.Id == caseId)
                .ExecuteUpdateAsync(setters => setters.SetProperty(item => item.Title, item => item.Title), ct) != 1)
            throw new LegacyCaseUploadBlockedException("notFound");
        if (!await CaseDocumentUploadAuthorization.CanPublishAsync(_db, actorId, caseId, ct))
            throw new LegacyCaseUploadBlockedException("forbidden");
        var blocked = await GetLegacyCaseUploadBlockAsync(caseId, actorId, key, ct);
        if (blocked is not null) throw new LegacyCaseUploadBlockedException(blocked);
    }

    private async Task<T> SaveCaseDocumentAtomicallyAsync<T>(
        string relativePath, Func<Task> saveFile, Func<Task<T>> saveRecords, CancellationToken ct, bool preserveFileOnFailure = false,
        CaseDocumentAtomicPersistence<T>? persistence = null)
    {
        var result = await CaseDocumentAtomicSave.SaveAsync(_db, _caseDocumentStorage, relativePath, saveFile, saveRecords, ct, preserveFileOnFailure, persistence);
        await CreateCaseDocumentNotifications().FlushCommittedAsync(ct);
        return result;
    }

    private async Task<ActionResult<IReadOnlyList<ClientCaseConversationEntryDto>>> AddConversationEntryCore(
        ClientCase clientCase,
        string message,
        IReadOnlyList<IFormFile> files,
        CancellationToken ct)
    {
        var attachmentFiles = files
            .Where(static file => file is not null)
            .ToList();
        foreach (var file in attachmentFiles)
        {
            var uploadError = UploadValidationHelper.ValidateRequiredFile(
                file,
                "Прикрепленный файл пустой.",
                MaxCaseDocumentBytes,
                "Файл вложения не должен превышать 25 МБ.");
            if (uploadError is not null)
            {
                return BadRequest(new { message = uploadError.Message });
            }
        }

        var storedPaths = new List<string>();
        Microsoft.EntityFrameworkCore.Storage.IDbContextTransaction? transaction = null;
        var commitStarted = false;
        try
        {
            var documents = new List<ClientCaseDocument>();
            foreach (var file in attachmentFiles)
            {
                var document = await SaveConversationAttachmentDocumentAsync(clientCase, file, ct);
                documents.Add(document);
                storedPaths.Add(document.StoragePath);
            }

            // Do not hold a database transaction while clients stream their files.
            transaction = await _db.Database.BeginTransactionAsync(ct);
            if (documents.Count > 0)
            {
                await _db.SaveChangesAsync(ct);
            }

            var attachmentsText = documents.Count == 0
                ? string.Empty
                : $" {CaseConversationAttachmentsMarker} {string.Join(", ", documents.Select(static document => document.Id))}.";
            var actorUserId = User.GetUserId();
            var actorName = User.GetDisplayName();
            var occurredAtUtc = DateTime.UtcNow;
            AppendCaseEvent(
                clientCase,
                $"{CaseConversationPrefix} {message}.{attachmentsText} {CaseHistoryAuthorMarker} {actorName}.");

            foreach (var document in documents)
            {
                AddCaseDocumentAuditEvent(
                    clientCase,
                    document,
                    "ConversationAttached",
                    $"Файл «{document.OriginalFileName}» прикреплен к сообщению переписки дела.");
            }

            await AddCaseConversationUserNotificationsAsync(
                clientCase,
                message,
                documents.Count,
                actorUserId,
                actorName,
                occurredAtUtc,
                ct);

            await _db.SaveChangesAsync(ct);
            commitStarted = true;
            await transaction.CommitAsync(ct);
        }
        catch
        {
            // A failed commit acknowledgement can follow a successful commit.
            // Never remove files that may already have committed document links.
            if (!commitStarted)
            {
                if (transaction is not null)
                {
                    using var rollbackTimeout = new CancellationTokenSource(TimeSpan.FromSeconds(5));
                    await transaction.RollbackAsync(rollbackTimeout.Token);
                }
                foreach (var path in storedPaths)
                {
                    _caseDocumentStorage.DeleteIfExists(path);
                }
                _db.ChangeTracker.Clear();
            }

            throw;
        }
        finally
        {
            if (transaction is not null) await transaction.DisposeAsync();
        }

        if (storedPaths.Count > 0)
        {
            await _realtimePublisher.PublishTaskJournalChangedAsync(ct);
        }

        var timeZone = await CalendarTimeZoneHelper.ResolveUserTimeZoneAsync(_db, User.GetUserId(), ct);
        var conversation = MapCaseConversation(clientCase.Id, clientCase.EventHistory, timeZone);
        await PopulateConversationAttachmentsAsync(clientCase.Id, conversation, ct);
        return Ok(conversation);
    }

    private async Task<ClientCaseDocument> SaveConversationAttachmentDocumentAsync(
        ClientCase clientCase,
        IFormFile file,
        CancellationToken ct)
    {
        var documentKey = Guid.NewGuid().ToString("N");
        var safeFileName = SanitizeFileName(file.FileName);
        var storedFileName = BuildStoredFileName(documentKey, 1, safeFileName);
        var relativePath = _caseDocumentStorage.BuildRelativePath(clientCase.Id, storedFileName);

        await using var stream = file.OpenReadStream();
        await _caseDocumentStorage.SaveAsync(relativePath, stream, ct);

        var document = new ClientCaseDocument
        {
            ClientCaseId = clientCase.Id,
            DocumentKey = documentKey,
            Version = 1,
            DocumentType = CaseConversationDocumentType,
            Status = CaseConversationDocumentStatus,
            OriginalFileName = safeFileName,
            StoredFileName = storedFileName,
            StoragePath = relativePath,
            ContentType = string.IsNullOrWhiteSpace(file.ContentType) ? "application/octet-stream" : file.ContentType,
            SizeBytes = file.Length,
            UploadedByUserId = User.GetUserId(),
            UploadedByName = User.GetDisplayName(),
            UploadedAt = DateTime.UtcNow,
        };

        _db.ClientCaseDocuments.Add(document);
        return document;
    }

    private async Task<ClientCaseDocument> SaveGeneratedCaseDocumentAsync(
        ClientCase clientCase,
        string documentKey,
        string documentType,
        string status,
        string fileName,
        string html,
        string auditAction,
        string auditDescription,
        string caseEventText,
        CancellationToken ct,
        bool publishTaskJournalChanged = true, Guid? legacyUploadKey = null, CourtPublicationPlan? courtPublication = null,
        (int ActorId, Guid UploadKey, int ActId)? actCreate = null)
    {
        if (courtPublication is not null)
            clientCase = await RequireCourtPublicationAsync(clientCase.Id, courtPublication, ct);
        var latestVersion = await _db.ClientCaseDocuments
            .Where(item => item.ClientCaseId == clientCase.Id && item.DocumentKey == documentKey)
            .MaxAsync(item => (int?)item.Version, ct) ?? 0;
        if (courtPublication is not null && latestVersion != 0)
            throw new CourtPublicationRejectedException(Conflict(new { message = "Сводка уже добавлена или получила новую версию. Обновите дело перед повторной проверкой." }));
        var version = latestVersion + 1;
        var safeFileName = SanitizeFileName(fileName);
        var storedFileName = BuildStoredFileName(documentKey, version, safeFileName);
        var relativePath = _caseDocumentStorage.BuildRelativePath(clientCase.Id, storedFileName);
        var content = Encoding.UTF8.GetBytes(html);

        CaseDocumentAtomicPersistence<ClientCaseDocument>? persistence = null;
        if (courtPublication is not null)
        {
            persistence = async (saveRecords, commitStarting, token) =>
            {
                var result = await WithCurrentCourtPublicationAsync(clientCase.Id, courtPublication, async currentCase =>
                {
                    clientCase = currentCase;
                    var currentVersion = await _db.ClientCaseDocuments.Where(item => item.ClientCaseId == clientCase.Id && item.DocumentKey == documentKey)
                        .MaxAsync(item => (int?)item.Version, token) ?? 0;
                    if (currentVersion != latestVersion)
                        return Conflict(new { message = "Сводка уже добавлена или получила новую версию. Обновите дело перед повторной проверкой." });
                    return Ok(await saveRecords());
                }, token, commitStarting);
                return result is OkObjectResult { Value: ClientCaseDocument document } ? document
                    : throw new CourtPublicationRejectedException((ActionResult)result);
            };
        }

        var savedDocument = await SaveCaseDocumentAtomicallyAsync(relativePath,
            () => _caseDocumentStorage.SaveAsync(relativePath, content, ct), async () =>
        {
            if (legacyUploadKey.HasValue && User.GetUserId() is { } actorId)
                await RequireLegacyCaseUploadAttemptAsync(clientCase.Id, actorId, legacyUploadKey.Value, ct);
            var document = new ClientCaseDocument
            {
                ClientCaseId = clientCase.Id,
                DocumentKey = documentKey,
                Version = version,
                DocumentType = documentType,
                Status = status,
                OriginalFileName = safeFileName,
                StoredFileName = storedFileName,
                StoragePath = relativePath,
                ContentType = "text/html; charset=utf-8",
                SizeBytes = content.LongLength,
                UploadedByUserId = User.GetUserId(),
                UploadedByName = User.GetDisplayName(),
                UploadedAt = DateTime.UtcNow,
            };

            _db.ClientCaseDocuments.Add(document);
            AppendCaseEvent(clientCase, caseEventText);
            await _db.SaveChangesAsync(ct);
            if (actCreate is { } proof)
            {
                // Publish the receipt marker with document metadata. It survives
                // explicit document deletion and distinguishes it from lost I/O.
                if (documentKey != BuildWorkOrderActDocumentKey(proof.ActId)
                    || await _db.ActCreateReceipts.Where(receipt => receipt.ActorUserId == proof.ActorId
                        && receipt.UploadKey == proof.UploadKey && receipt.Operation == "work-order"
                        && receipt.CaseId == clientCase.Id && receipt.ActId == proof.ActId && receipt.PublishedDocumentId == null)
                        .ExecuteUpdateAsync(setters => setters.SetProperty(receipt => receipt.PublishedDocumentId, document.Id), ct) != 1)
                    throw new InvalidOperationException("Состояние публикации акта изменилось. Откройте сохранённый акт.");
            }
            AddCaseDocumentAuditEvent(clientCase, document, auditAction, auditDescription);
            await AddCaseDocumentUserNotificationsAsync(
                clientCase,
                document,
                string.Equals(auditAction, "Created", StringComparison.OrdinalIgnoreCase) ? "uploaded" : "generated",
                User.GetUserId(),
                User.GetDisplayName(),
                ct);
            await _db.SaveChangesAsync(ct);
            return document;
        }, ct, persistence: persistence);
        if (publishTaskJournalChanged)
        {
            await _realtimePublisher.PublishTaskJournalChangedAsync(ct);
        }
        return savedDocument;
    }

    private async Task<ManagedCaseDocumentUploadResult> GenerateManagedCourtDocumentAsync(
        CourtDocumentSourceReceipt receipt, CourtPublicationPlan? plan, IReadOnlyCollection<CourtDocumentControlState> controls, CancellationToken ct)
    {
        if (_managedCaseUploads is null) return new("disabled");
        var registry = new CourtDocumentSourceRegistry(_db);
        var notifications = CreateCaseDocumentNotifications();
        var publication = new GeneratedCourtDocumentPublication(_db,
            new CaseDocumentPublicationRecords(_db, notifications), registry);
        var snapshot = receipt.Snapshot;
        if (plan is not null) await RequireCourtPublicationAsync(snapshot.CaseId, plan, ct);
        var ownerUsed = false;
        CaseDocumentAtomicPersistence<ManagedCaseDocumentUploadResult>? persistence = null;
        if (plan is not null)
        {
            persistence = async (publish, commitStarting, token) =>
            {
                ownerUsed = true;
                var owned = await WithCurrentCourtPublicationAsync(snapshot.CaseId, plan, async _ =>
                {
                    var before = await ReadCourtPublicationControlsAsync(snapshot.CaseId, controls, token);
                    if (before.Failure is not null) return before.Failure;
                    var published = await publish();
                    if (published.Status != "uploaded" || !published.DocumentId.HasValue)
                        return Conflict(new { message = "Публикация сводки изменилась. Обновите дело перед повторной проверкой." });
                    foreach (var control in controls)
                    {
                        var currentLink = before.Links[control.Id];
                        if (currentLink != control.DocumentId && currentLink != published.DocumentId)
                            return Conflict(new { message = "Связь процессуального срока изменена другим сотрудником. Обновите дело перед повторной проверкой." });
                        if (control.Status != "archived") plan.Controls[control.Id] = control with { DocumentId = published.DocumentId };
                    }
                    return Ok(published);
                }, token, commitStarting);
                return owned is OkObjectResult { Value: ManagedCaseDocumentUploadResult committed } ? committed
                    : throw new CourtPublicationRejectedException((ActionResult)owned);
            };
        }
        async Task<bool> AuthorizeRequestAsync(int actorId, int caseId, CancellationToken token)
            => actorId == snapshot.ActorId && caseId == snapshot.CaseId
                && (plan is null || await CanContinueCourtPublicationAsync(caseId, plan, token));
        ManagedCaseDocumentPublication atomic = (path, publish, token) => SaveCaseDocumentAtomicallyAsync(path,
            () => Task.CompletedTask, publish, token, preserveFileOnFailure: true, persistence: persistence);
        var result = await _managedCaseUploads.TryResumeGeneratedAsync(snapshot.CaseId, snapshot.ActorId,
            snapshot.AttemptId, receipt.Generation.Kind, receipt.Generation.RequestSha256,
            AuthorizeRequestAsync, publication.PersistAsync, atomic, ct, publication.CanPublishAsync);
        if (result is null)
        {
            var source = GeneratedCourtDocumentPublication.GenerationSource(receipt.Generation);
            if (source is null) return new("invalid");
            var bytes = await registry.ReadContentAsync(source, ct);
            if (bytes is null) return new("forbidden");
            using var stream = new MemoryStream(bytes, writable: false);
            var file = new FormFile(stream, 0, bytes.Length, "file", source.FileName)
            { Headers = new HeaderDictionary(), ContentType = source.ContentType };
            result = await _managedCaseUploads.GenerateAsync(new(source.CaseId, source.ActorId, snapshot.ActorName,
                source.UploadKey, file, source.FileName, source.DocumentType, source.Status, source.DocumentKey),
                receipt.Generation, AuthorizeRequestAsync, publication.PersistAsync, atomic, ct,
                publication.CanPublishAsync);
        }
        if (result.Status == "uploaded")
        {
            if (plan is not null && !ownerUsed && result.DocumentId.HasValue)
                await AdoptCourtReplayLinksAsync(snapshot.CaseId, result.DocumentId.Value, plan, controls, ct);
            await notifications.FlushCommittedAsync(ct);
        }
        return result;
    }

    private async Task<ClientCaseDocumentDto> UpdateDocumentCore(
        ClientCase clientCase,
        ClientCaseDocument document,
        UpdateCaseDocumentRequest? request,
        CancellationToken ct)
    {
        var changes = new List<string>();
        var nextType = NormalizeOptional(request?.DocumentType);
        var nextStatus = NormalizeOptional(request?.Status);

        if (nextType is not null && !string.Equals(document.DocumentType, nextType, StringComparison.Ordinal))
        {
            changes.Add($"тип «{document.DocumentType}» → «{nextType}»");
            document.DocumentType = nextType;
        }

        if (nextStatus is not null && !string.Equals(document.Status, nextStatus, StringComparison.Ordinal))
        {
            changes.Add($"статус «{document.Status}» → «{nextStatus}»");
            document.Status = nextStatus;
        }

        if (changes.Count > 0)
        {
            AppendCaseEvent(
                clientCase,
                $"Документ «{document.OriginalFileName}»: {string.Join(", ", changes)}. Изменил: {User.GetDisplayName()}.");
            AddCaseDocumentAuditEvent(
                clientCase,
                document,
                "Updated",
                $"Документ «{document.OriginalFileName}»: {string.Join(", ", changes)}.");
            await AddCaseDocumentUserNotificationsAsync(
                clientCase,
                document,
                "updated",
                User.GetUserId(),
                User.GetDisplayName(),
                ct);
            await _db.SaveChangesAsync(ct);
        }

        var latestVersion = await _db.ClientCaseDocuments
            .Where(item => item.ClientCaseId == clientCase.Id && item.DocumentKey == document.DocumentKey)
            .MaxAsync(item => (int?)item.Version, ct) ?? document.Version;

        return MapDocument(document, document.Version == latestVersion);
    }

    [HttpDelete("{id:int}/documents/{documentId:int}")]
    public async Task<IActionResult> DeleteDocument(int id, int documentId, CancellationToken ct)
    {
        if (await RequireCasesPermissionAsync(static permission => permission.CanDelete, ct) is { } forbidden)
        {
            return forbidden;
        }

        var visibility = await ResolveCasesVisibilityAsync(ct);
        if (visibility is null)
        {
            return Unauthorized();
        }

        var clientCase = await _db.ClientCases
            .ApplyClientCaseVisibility(visibility)
            .FirstOrDefaultAsync(item => item.Id == id, ct);
        if (clientCase is null)
        {
            return NotFound();
        }

        var document = await _db.ClientCaseDocuments
            .FirstOrDefaultAsync(item => item.Id == documentId && item.ClientCaseId == id, ct);
        if (document is null)
        {
            return NotFound();
        }

        var storagePath = document.StoragePath;
        await using var deleteTransaction = await _db.Database.BeginTransactionAsync(ct);
        if (await _db.ClientCases.Where(c => c.Id == id).ExecuteUpdateAsync(s => s.SetProperty(c => c.Title, c => c.Title), ct) != 1)
            return NotFound();
        await _db.Entry(document).ReloadAsync(ct);
        if (_db.Entry(document).State == EntityState.Detached) return NotFound();
        storagePath = document.StoragePath;
        if (await _db.ContractTerminationProcesses.AsNoTracking().AnyAsync(process => process.ConfirmationDocumentId == documentId, ct))
            return Conflict(new { message = "Документ приложен к расторжению договора. Его нужно сохранить." });
        if (await _db.BankLateInvoiceReceipts.IgnoreQueryFilters().AsNoTracking()
            .AnyAsync(receipt => receipt.ConsentDocumentId == documentId, ct))
            return Conflict(new { message = "Документ подтверждает зачисление на баланс клиента. Его нужно сохранить." });
        if (await _db.ClientReconciliationSignatures.AsNoTracking().AnyAsync(signature => signature.SignedDocumentId == documentId, ct))
            return Conflict(new { message = "Документ приложен как подписанный экземпляр итогового акта сверки." });
        if (await _db.ContractTerminationReconciliationSignatures.IgnoreQueryFilters().AsNoTracking()
            .AnyAsync(signature => signature.SignedDocumentId == documentId, ct))
            return Conflict(new { message = "Документ приложен как подписанный экземпляр акта сверки при расторжении." });
        if (await _db.ContractTerminationFinalActSignatures.IgnoreQueryFilters().AsNoTracking()
            .AnyAsync(signature => signature.SignedDocumentId == documentId, ct))
            return Conflict(new { message = "Документ приложен как подписанный итоговый акт сверки при расторжении." });
        if (await _db.ContractTerminationReconciliationSignatureExceptions.AsNoTracking().AnyAsync(approval => approval.DocumentId == documentId, ct))
            return Conflict(new { message = "Документ приложен как переписка к решению о расторжении договора." });
        if (await _db.ContractTerminationReconciliationDisputeProtocols.AsNoTracking().AnyAsync(protocol =>
                protocol.SignedDocumentId == documentId || protocol.ProtocolDocumentId == documentId, ct))
            return Conflict(new { message = "Документ сохранён в разногласиях по акту сверки при расторжении." });
        var deletion = _productStorageDeletion is null ? "legacy" : await _productStorageDeletion.DeleteAsync(
            LegacyStorageSources.CaseDocuments, document.Id, document.OriginalFileName, document.ContentType,
            _caseDocumentStorage.ResolvePath(storagePath), User.GetUserId(), ct);
        if (deletion is not ("legacy" or "deleted"))
            return StatusCode(deletion == "conflict" ? 409 : 503, new { message = "Не удалось безопасно удалить документ. Запись сохранена." });
        var affectedPreparations = await _db.ClientCaseHearingPreparations
            .Where(item => item.ClientCaseId == id && item.Documents.Any(link => link.ClientCaseDocumentId == documentId))
            .ToListAsync(ct);
        var deletedAt = DateTime.UtcNow;
        foreach (var preparation in affectedPreparations)
        {
            preparation.MaterialsCheckedAt = null;
            preparation.MaterialsCheckedByUserId = null;
            preparation.MaterialsCheckedByName = string.Empty;
            preparation.UpdatedAt = deletedAt;
        }
        _db.ClientCaseDocuments.Remove(document);
        AppendCaseEvent(
            clientCase,
            $"Документ «{document.OriginalFileName}» удален. Удалил: {User.GetDisplayName()}.");
        AddCaseDocumentAuditEvent(clientCase, document, "Deleted", $"Документ «{document.OriginalFileName}» удален.");
        await AddCaseDocumentUserNotificationsAsync(
            clientCase,
            document,
            "deleted",
            User.GetUserId(),
            User.GetDisplayName(),
            ct);
        await _db.SaveChangesAsync(ct);
        await deleteTransaction.CommitAsync(ct);
        if (deletion == "legacy") _caseDocumentStorage.DeleteIfExists(storagePath);
        await _realtimePublisher.PublishTaskJournalChangedAsync(ct);

        return NoContent();
    }

    private void AddCaseDocumentAuditEvent(ClientCase clientCase, ClientCaseDocument document, string action, string description)
        => CaseDocumentPublicationRecords.AddAuditEvent(_db, clientCase, document, action, description,
            User.GetUserId(), User.GetDisplayName());

    private readonly record struct CaseCalendarDateRange(
        DateTime FromDate,
        DateTime ToDate,
        DateTime ToDateExclusive,
        DateTime FromInstantUtc,
        DateTime ToInstantExclusiveUtc,
        DateTime TodayDate,
        DateTime NowInstantUtc);

    private readonly record struct CaseStatusClock(DateTime TodayDate, DateTime NowInstantUtc, DateTime NowLocal, TimeZoneInfo TimeZone);

    private sealed record CaseHistoryReadModel(int Id, string EventHistory, string? TimeZoneId);

    /// <summary>
    /// Загружает только историю видимого дела и настройку часового пояса пользователя.
    /// Скалярный подзапрос к настройкам входит в ту же SQL-команду, поэтому timeline и
    /// переписка не выполняют отдельное обращение к UserSettings.
    /// </summary>
    private Task<CaseHistoryReadModel?> LoadCaseHistoryAsync(
        int id,
        DataVisibilityAccess visibility,
        CancellationToken ct)
        => _db.ClientCases
            .AsNoTracking()
            .ApplyClientCaseVisibility(visibility)
            .Where(item => item.Id == id)
            .Select(item => new CaseHistoryReadModel(
                item.Id,
                item.EventHistory,
                _db.UserSettings
                    .Where(setting =>
                        setting.UserId == visibility.UserId &&
                        setting.Key == CalendarTimeZoneHelper.UserTimeZoneSettingKey)
                    .Select(setting => setting.Value)
                    .FirstOrDefault()))
            .FirstOrDefaultAsync(ct);

    private async Task<CaseStatusClock> ResolveCaseStatusClockAsync(CancellationToken ct)
    {
        if (_caseStatusClock is { } cachedClock)
        {
            return cachedClock;
        }

        var nowUtc = DateTime.UtcNow;
        var timeZone = await CalendarTimeZoneHelper.ResolveUserTimeZoneAsync(_db, User.GetUserId(), ct);
        var nowLocal = CalendarTimeZoneHelper.ToUserLocal(nowUtc, timeZone);
        var clock = new CaseStatusClock(nowLocal.Date, nowUtc, nowLocal, timeZone);
        _caseStatusClock = clock;
        return clock;
    }

    private CaseStatusClock ResolveCaseStatusClock()
    {
        if (_caseStatusClock is { } cachedClock)
        {
            return cachedClock;
        }

        var nowUtc = DateTime.UtcNow;
        var userId = User.GetUserId();
        var timeZoneId = userId.HasValue
            ? _db.UserSettings
                .AsNoTracking()
                .Where(item => item.UserId == userId.Value && item.Key == CalendarTimeZoneHelper.UserTimeZoneSettingKey)
                .Select(item => item.Value)
                .FirstOrDefault()
            : null;
        var timeZone = CalendarTimeZoneHelper.ResolveTimeZone(timeZoneId);
        var nowLocal = CalendarTimeZoneHelper.ToUserLocal(nowUtc, timeZone);
        var clock = new CaseStatusClock(nowLocal.Date, nowUtc, nowLocal, timeZone);
        _caseStatusClock = clock;
        return clock;
    }

    private static CaseCalendarDateRange ResolveCaseCalendarDateRange(DateTime? from, DateTime? to, TimeZoneInfo timeZone)
    {
        var nowUtc = DateTime.UtcNow;
        var localToday = CalendarTimeZoneHelper.ToUserLocal(nowUtc, timeZone).Date;
        var fromDate = (from ?? localToday.AddDays(-30)).Date;
        var toDate = (to ?? fromDate.AddDays(90)).Date;
        var toDateExclusive = toDate.AddDays(1);

        return new CaseCalendarDateRange(
            fromDate,
            toDate,
            toDateExclusive,
            CalendarTimeZoneHelper.FromUserLocalToUtc(fromDate, timeZone),
            CalendarTimeZoneHelper.FromUserLocalToUtc(toDateExclusive, timeZone),
            localToday,
            nowUtc);
    }

    private async Task<TimeZoneInfo?> ResolveCaseCalendarTimeZoneAsync(string? timeZoneId, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(timeZoneId))
        {
            return await CalendarTimeZoneHelper.ResolveUserTimeZoneAsync(_db, User.GetUserId(), ct);
        }

        return timeZoneId.Length <= 128 && CalendarTimeZoneHelper.TryResolveTimeZone(timeZoneId, out var timeZone)
            ? timeZone
            : null;
    }

    private static bool AreValidResponsibleUserIds(int[]? responsibleUserIds)
        => responsibleUserIds is null || (responsibleUserIds.Length <= 500 && responsibleUserIds.All(id => id > 0));

    private async Task<IReadOnlyList<CaseCalendarEventDto>> QueryCaseCalendarEventsAsync(
        DataVisibilityAccess visibility,
        CaseCalendarDateRange range,
        int? clientCaseId,
        int? responsibleUserId,
        bool includeTasks,
        CancellationToken ct,
        CourtCalendarRegistryFilters? registryFilters = null,
        int[]? responsibleUserIds = null)
    {
        // Preserve Cases-only access to ordinary task metadata; sales-linked tasks keep their separate live Requests scope.
        var calendarTasks = _db.TaskJournalItems.ApplySalesRequestTaskPrivacy(visibility, _db);
        IQueryable<ClientCase> caseQuery = registryFilters is null
            ? _db.ClientCases.ApplyClientCaseVisibility(visibility)
            : ApplyCourtClaimAmountFilter(
                ApplyOurCourtRoleFilter(
                    ApplyCourtRegistryFilters(
                        BuildRegistryQuery(visibility, null, null, null, registryFilters.Search, responsibleUserId,
                            registryFilters.CaseType, null, null, null, null, null, null, null,
                            registryFilters.Scope, null, null),
                        courtOnly: true, registryFilters.CourtState, registryFilters.CourtInstance, DateTime.UtcNow),
                    registryFilters.OurCourtRole),
                registryFilters.MinClaimAmount, registryFilters.MaxClaimAmount);
        caseQuery = caseQuery
            .AsNoTracking()
            .Include(item => item.Client)
            .Include(item => item.LegalEntity)
            .Include(item => item.ResponsibleUser)
            .Include(item => item.CourtEvents)
            .Include(item => item.ProceduralDeadlines)
            .AsQueryable();

        if (clientCaseId.HasValue)
        {
            caseQuery = caseQuery.Where(item => item.Id == clientCaseId.Value);
        }

        if (responsibleUserId.HasValue)
        {
            caseQuery = caseQuery.Where(item => item.ResponsibleUserId == responsibleUserId.Value);
        }

        if (responsibleUserIds is { Length: > 0 })
        {
            var selectedUserIds = responsibleUserIds.Distinct().ToArray();
            caseQuery = caseQuery.Where(item => item.ResponsibleUserId.HasValue && selectedUserIds.Contains(item.ResponsibleUserId.Value));
        }

        caseQuery = caseQuery.Where(item =>
            (item.DueDate.HasValue && item.DueDate.Value >= range.FromDate && item.DueDate.Value < range.ToDateExclusive) ||
            (item.NextHearingAt.HasValue && item.NextHearingAt.Value >= range.FromInstantUtc && item.NextHearingAt.Value < range.ToInstantExclusiveUtc) ||
            (item.ClaimFiledAt.HasValue && item.ClaimFiledAt.Value >= range.FromDate && item.ClaimFiledAt.Value < range.ToDateExclusive) ||
            (item.CourtDecisionAt.HasValue && item.CourtDecisionAt.Value >= range.FromDate && item.CourtDecisionAt.Value < range.ToDateExclusive) ||
            (item.CourtDecisionEffectiveAt.HasValue && item.CourtDecisionEffectiveAt.Value >= range.FromDate && item.CourtDecisionEffectiveAt.Value < range.ToDateExclusive) ||
            (item.ExecutiveWritReceivedAt.HasValue && item.ExecutiveWritReceivedAt.Value >= range.FromDate && item.ExecutiveWritReceivedAt.Value < range.ToDateExclusive) ||
            (item.ExecutiveWritSubmittedAt.HasValue && item.ExecutiveWritSubmittedAt.Value >= range.FromDate && item.ExecutiveWritSubmittedAt.Value < range.ToDateExclusive) ||
            (item.AppealDeadlineAt.HasValue && item.AppealDeadlineAt.Value >= range.FromDate && item.AppealDeadlineAt.Value < range.ToDateExclusive) ||
            (item.CassationDeadlineAt.HasValue && item.CassationDeadlineAt.Value >= range.FromDate && item.CassationDeadlineAt.Value < range.ToDateExclusive) ||
            (item.MotionDeadlineAt.HasValue && item.MotionDeadlineAt.Value >= range.FromDate && item.MotionDeadlineAt.Value < range.ToDateExclusive) ||
            (item.ObjectionDeadlineAt.HasValue && item.ObjectionDeadlineAt.Value >= range.FromDate && item.ObjectionDeadlineAt.Value < range.ToDateExclusive) ||
            _db.ClientCaseCourtEvents.Any(courtEvent =>
                courtEvent.ClientCaseId == item.Id &&
                courtEvent.MovementStatus != "cancelled" &&
                courtEvent.MovementStatus != "archived" &&
                (courtEvent.AllDay
                    ? courtEvent.ScheduledAt >= range.FromDate && courtEvent.ScheduledAt < range.ToDateExclusive
                    : courtEvent.ScheduledAt >= range.FromInstantUtc && courtEvent.ScheduledAt < range.ToInstantExclusiveUtc)) ||
            _db.ClientCaseProceduralDeadlines.Any(deadline =>
                deadline.ClientCaseId == item.Id &&
                deadline.Status != "closed" &&
                deadline.Status != "cancelled" &&
                deadline.Status != "archived" &&
                (deadline.AllDay
                    ? deadline.DueAt >= range.FromDate && deadline.DueAt < range.ToDateExclusive
                    : deadline.DueAt >= range.FromInstantUtc && deadline.DueAt < range.ToInstantExclusiveUtc)) ||
            (includeTasks && calendarTasks.Any(task =>
                task.ClientCaseId == item.Id &&
                task.DueAt >= range.FromInstantUtc &&
                task.DueAt < range.ToInstantExclusiveUtc &&
                task.Status != "done" &&
                task.Status != "cancelled")));

        var cases = await caseQuery
            .OrderBy(item => item.NextHearingAt ?? item.DueDate ?? item.AppealDeadlineAt ?? item.MotionDeadlineAt ?? item.ObjectionDeadlineAt ?? item.CourtDecisionAt ?? item.CourtDecisionEffectiveAt ?? item.ExecutiveWritReceivedAt ?? item.ExecutiveWritSubmittedAt ?? item.StartDate ?? DateTime.MaxValue)
            .ThenBy(item => item.Id)
            .Take(1000)
            .ToListAsync(ct);

        var missingCourtFields = cases.Where(item => item.CourtEvents.Any(courtEvent =>
            string.IsNullOrWhiteSpace(courtEvent.CourtName) || string.IsNullOrWhiteSpace(courtEvent.CourtCaseNumber)))
            .Select(item => item.Id).ToArray();
        var courtSources = await LoadCourtEventSourcesAsync(missingCourtFields, ct);
        var events = new List<CaseCalendarEventDto>();
        foreach (var clientCase in cases)
        {
            var separateDeadlineTypes = clientCase.ProceduralDeadlines
                .Select(item => item.DeadlineType)
                .ToHashSet(StringComparer.OrdinalIgnoreCase);
            if (clientCase.CourtEvents.Any(item => item.EventType == "hearing"
                && ClientCaseDeadlineTaskSyncService.ReplacesPrimaryHearing(clientCase, item)))
            {
                separateDeadlineTypes.Add("hearing");
            }

            AddCaseCalendarDateEvents(events, clientCase, separateDeadlineTypes, range);
            AddCaseCalendarCourtEvents(events, clientCase, courtSources[clientCase.Id], range);
            AddCaseCalendarProceduralDeadlineEvents(events, clientCase, range);
        }

        if (includeTasks && cases.Count > 0)
        {
            var visibleCaseIds = cases.Select(item => item.Id).ToArray();
            var tasks = await calendarTasks
                .AsNoTracking()
                .Where(item => item.ClientCaseId.HasValue && visibleCaseIds.Contains(item.ClientCaseId.Value))
                .Where(item => item.DueAt >= range.FromInstantUtc && item.DueAt < range.ToInstantExclusiveUtc)
                .Where(item => item.Status != "done" && item.Status != "cancelled")
                .OrderBy(item => item.DueAt)
                .ThenBy(item => item.Id)
                .Take(2000)
                .ToListAsync(ct);
            var casesById = cases.ToDictionary(item => item.Id);
            foreach (var task in tasks)
            {
                if (task.ClientCaseId.HasValue && casesById.TryGetValue(task.ClientCaseId.Value, out var clientCase))
                {
                    events.Add(MapTaskCalendarEvent(clientCase, task, range));
                }
            }
        }

        // The calendar uses the same per-hearing preparation rule as the
        // tomorrow dialog. Fetch candidates once for the whole visible range.
        var hearings = events
            .Where(item => item.Kind == "court" && item.SourceType == "hearing")
            .ToArray();
        if (hearings.Length > 0)
        {
            var hearingCaseIds = hearings.Select(item => item.ClientCaseId).Distinct().ToArray();
            var preparationDays = (await CourtTaskSettings.LoadAsync(_db, ct)).PreparationDays;
            var dueTimes = hearings.Select(item => PreparationTaskDueAt(item.StartAt, item.AllDay, preparationDays)).ToArray();
            var earliestDue = dueTimes.Min();
            var latestDue = dueTimes.Max();
            var preparationTasks = await _db.TaskJournalItems.AsNoTracking()
                .Where(item => item.ClientCaseId.HasValue
                    && hearingCaseIds.Contains(item.ClientCaseId.Value)
                    && item.Type == "courtHearing"
                    && item.Status == "done"
                    && item.DueAt >= earliestDue
                    && item.DueAt <= latestDue)
                .Select(item => new { item.ClientCaseId, item.DueAt, item.TagsJson })
                .ToListAsync(ct);
            var completedTasksByHearing = preparationTasks
                .ToLookup(item => (item.ClientCaseId!.Value, item.DueAt));
            var reviewedMaterials = await LoadReviewedHearingMaterialsAsync(
                hearings.Select(item => (item.ClientCaseId, item.StartAt)).ToArray(), ct);

            foreach (var hearing in hearings)
            {
                var sourceTag = hearing.SourceId.HasValue
                    ? $"\"case-deadline:court-event-{hearing.SourceId.Value}\""
                    : "\"case-deadline:hearing\"";
                var dueAt = PreparationTaskDueAt(hearing.StartAt, hearing.AllDay, preparationDays);
                hearing.DocumentsPrepared = completedTasksByHearing[(hearing.ClientCaseId, dueAt)]
                    .Any(task => task.TagsJson.Contains(sourceTag, StringComparison.Ordinal));
                hearing.MaterialsReviewed = reviewedMaterials.Contains((hearing.ClientCaseId, hearing.StartAt));
            }
        }

        return events
            .OrderBy(item => item.StartAt)
            .ThenBy(item => item.Kind, StringComparer.Ordinal)
            .ThenBy(item => item.Title, StringComparer.CurrentCulture)
            .ToList();
    }

    private sealed record CourtCalendarRegistryFilters(
        string? Search,
        string? Scope,
        string? CaseType,
        string? CourtState,
        string? CourtInstance,
        string? OurCourtRole,
        decimal? MinClaimAmount,
        decimal? MaxClaimAmount);

    private static CaseCalendarSummaryDto BuildCaseCalendarSummary(
        IReadOnlyCollection<CaseCalendarEventDto> events,
        CaseCalendarDateRange range)
    {
        return new CaseCalendarSummaryDto
        {
            From = range.FromDate,
            To = range.ToDate,
            TotalEventCount = events.Count,
            OverdueCount = events.Count(static item => item.IsOverdue),
            WarningCount = events.Count(static item => item.IsWarning),
            CourtEventCount = events.Count(static item => item.Kind == "court"),
            ProceduralDeadlineCount = events.Count(static item => item.Kind == "procedural-deadline"),
            CaseDeadlineCount = events.Count(static item => item.Kind == "case-deadline"),
            TaskCount = events.Count(static item => item.Kind == "task"),
            NearestEvent = events
                .Where(item => item.AllDay
                    ? item.StartAt.Date >= range.TodayDate
                    : item.StartAt >= range.NowInstantUtc)
                .OrderBy(static item => item.StartAt)
                .FirstOrDefault()
                ?? events.OrderByDescending(static item => item.StartAt).FirstOrDefault(),
        };
    }

    private static string BuildCaseCalendarIcs(IEnumerable<CaseCalendarEventDto> events, IReadOnlyList<int>? reminderMinutes = null, TimeZoneInfo? timeZone = null)
    {
        var now = DateTime.UtcNow;
        var reminders = reminderMinutes is { Count: > 0 } ? reminderMinutes : IcsReminderOptions.DefaultReminderMinutes;
        var calendarTimeZone = timeZone ?? CalendarTimeZoneHelper.ResolveTimeZone(null);
        var builder = new StringBuilder();
        builder.AppendLine("BEGIN:VCALENDAR");
        builder.AppendLine("VERSION:2.0");
        builder.AppendLine("PRODID:-//PayPlanner//Case Calendar//RU");
        builder.AppendLine("CALSCALE:GREGORIAN");
        builder.AppendLine("METHOD:PUBLISH");
        builder.AppendLine("X-WR-CALNAME:Календарь дел");

        foreach (var item in events)
        {
            builder.AppendLine("BEGIN:VEVENT");
            builder.AppendLine($"UID:payplanner-case-calendar-{EscapeIcsText(item.Id)}@crm.elitpravo.com");
            builder.AppendLine($"DTSTAMP:{FormatIcsDateTime(now, calendarTimeZone)}");

            if (item.AllDay)
            {
                var start = DateTime.SpecifyKind(item.StartAt.Date, DateTimeKind.Utc);
                var end = DateTime.SpecifyKind(item.EndAt.Date, DateTimeKind.Utc);
                if (end <= start)
                {
                    end = start.AddDays(1);
                }

                builder.AppendLine($"DTSTART;VALUE=DATE:{start:yyyyMMdd}");
                builder.AppendLine($"DTEND;VALUE=DATE:{end:yyyyMMdd}");
            }
            else
            {
                var start = item.StartAt;
                var end = item.EndAt;
                if (end <= start)
                {
                    end = start.AddHours(1);
                }

                builder.AppendLine($"DTSTART:{FormatIcsDateTime(start, calendarTimeZone)}");
                builder.AppendLine($"DTEND:{FormatIcsDateTime(end, calendarTimeZone)}");
            }

            builder.AppendLine($"SUMMARY:{EscapeIcsText(item.Title)}");
            builder.AppendLine($"DESCRIPTION:{EscapeIcsText(BuildCaseCalendarIcsDescription(item))}");
            builder.AppendLine("STATUS:CONFIRMED");
            if (!item.AllDay)
            {
                foreach (var minutes in reminders)
                {
                    AppendCaseCalendarIcsAlarm(builder, item, IcsReminderOptions.ToTriggerDuration(minutes));
                }
            }

            builder.AppendLine("END:VEVENT");
        }

        builder.AppendLine("END:VCALENDAR");
        return builder.ToString().ReplaceLineEndings("\r\n");
    }

    private static void AppendCaseCalendarIcsAlarm(StringBuilder builder, CaseCalendarEventDto item, string triggerBeforeStart)
    {
        builder.AppendLine("BEGIN:VALARM");
        builder.AppendLine("ACTION:DISPLAY");
        builder.AppendLine($"DESCRIPTION:{EscapeIcsText($"Напоминание: {item.Title}")}");
        builder.AppendLine($"TRIGGER:-{triggerBeforeStart}");
        builder.AppendLine("END:VALARM");
    }

    private static string BuildCaseCalendarIcsDescription(CaseCalendarEventDto item)
        => string.Join("\\n", new[]
        {
            item.CaseTitle,
            item.ClientName,
            item.LegalEntityName,
            item.ResponsibleName,
            item.CourtName,
            item.CourtCaseNumber,
            item.Kind,
            item.DeadlineType,
        }.Where(value => !string.IsNullOrWhiteSpace(value)));

    private static string FormatIcsDateTime(DateTime value, TimeZoneInfo timeZone)
        => CalendarTimeZoneHelper.FormatUtcIcsDateTime(value, timeZone);

    private static string EscapeIcsText(string? value)
        => (value ?? string.Empty)
            .Replace("\\", "\\\\", StringComparison.Ordinal)
            .Replace(";", "\\;", StringComparison.Ordinal)
            .Replace(",", "\\,", StringComparison.Ordinal)
            .Replace("\r\n", "\\n", StringComparison.Ordinal)
            .Replace("\n", "\\n", StringComparison.Ordinal)
            .Replace("\r", "\\n", StringComparison.Ordinal);

    private static void AddCaseCalendarDateEvents(
        ICollection<CaseCalendarEventDto> events,
        ClientCase clientCase,
        IReadOnlySet<string> separateDeadlineTypes,
        CaseCalendarDateRange range)
    {
        AddCaseCalendarEvent(events, clientCase, "case-deadline", "due", "Крайний срок по делу", clientCase.DueDate, true, range);
        if (!separateDeadlineTypes.Contains("hearing"))
        {
            AddCaseCalendarEvent(events, clientCase, "court", "hearing", "Судебное заседание", clientCase.NextHearingAt, false, range);
        }

        AddCaseCalendarEvent(events, clientCase, "court", "claim", "Подача иска", clientCase.ClaimFiledAt, true, range);
        AddCaseCalendarEvent(events, clientCase, "court", "decision", "Судебное решение", clientCase.CourtDecisionAt, true, range);
        AddCaseCalendarEvent(events, clientCase, "court", "decision-effective", "Решение вступило в силу", clientCase.CourtDecisionEffectiveAt, true, range);
        AddCaseCalendarEvent(events, clientCase, "court", "writ-received", "Исполнительный лист получен", clientCase.ExecutiveWritReceivedAt, true, range);
        AddCaseCalendarEvent(events, clientCase, "court", "writ-submitted", clientCase.ExecutiveWritSubmittedTo == "bank" ? "Исполнительный лист подан в банк" : "Исполнительный лист подан в ФССП", clientCase.ExecutiveWritSubmittedAt, true, range);
        AddLegacyProceduralCalendarEvent(events, clientCase, separateDeadlineTypes, "appeal", "Срок апелляции", clientCase.AppealDeadlineAt, range);
        AddLegacyProceduralCalendarEvent(events, clientCase, separateDeadlineTypes, "cassation", "Срок кассации", clientCase.CassationDeadlineAt, range);
        AddLegacyProceduralCalendarEvent(events, clientCase, separateDeadlineTypes, "motion", "Срок подачи ходатайства", clientCase.MotionDeadlineAt, range);
        AddLegacyProceduralCalendarEvent(events, clientCase, separateDeadlineTypes, "objection", "Срок подачи возражений", clientCase.ObjectionDeadlineAt, range);
    }

    private static void AddLegacyProceduralCalendarEvent(
        ICollection<CaseCalendarEventDto> events,
        ClientCase clientCase,
        IReadOnlySet<string> separateDeadlineTypes,
        string sourceType,
        string title,
        DateTime? startAt,
        CaseCalendarDateRange range)
    {
        if (separateDeadlineTypes.Contains(sourceType))
        {
            return;
        }

        AddCaseCalendarEvent(events, clientCase, "procedural-deadline", sourceType, title, startAt, true, range);
    }

    private static void AddCaseCalendarProceduralDeadlineEvents(
        ICollection<CaseCalendarEventDto> events,
        ClientCase clientCase,
        CaseCalendarDateRange range)
    {
        foreach (var deadline in clientCase.ProceduralDeadlines
            .Where(item => item.Status != "closed" && item.Status != "cancelled" && item.Status != "archived")
            .Where(item => item.AllDay
                ? item.DueAt >= range.FromDate && item.DueAt < range.ToDateExclusive
                : item.DueAt >= range.FromInstantUtc && item.DueAt < range.ToInstantExclusiveUtc)
            .OrderBy(item => item.DueAt)
            .ThenBy(item => item.Id))
        {
            var normalizedStart = NormalizeCaseCalendarStart(deadline.DueAt, deadline.AllDay);
            events.Add(new CaseCalendarEventDto
            {
                Id = $"procedural-deadline:{deadline.Id}",
                Kind = "procedural-deadline",
                SourceType = deadline.DeadlineType,
                SourceId = deadline.Id,
                Title = deadline.Title,
                StartAt = normalizedStart,
                EndAt = deadline.AllDay ? normalizedStart.Date.AddDays(1) : normalizedStart.AddHours(1),
                AllDay = deadline.AllDay,
                ClientCaseId = clientCase.Id,
                CaseTitle = clientCase.Title,
                ClientName = clientCase.Client?.Name,
                LegalEntityName = ResolveLegalEntityName(clientCase.LegalEntity),
                ResponsibleUserId = clientCase.ResponsibleUserId,
                ResponsibleName = ResolveCaseResponsibleName(clientCase),
                Status = deadline.Status,
                Priority = clientCase.Priority,
                DeadlineType = deadline.DeadlineType,
                IsOverdue = IsCalendarEventOverdue(normalizedStart, deadline.AllDay, range),
                IsWarning = IsCalendarEventInWarningPeriod(normalizedStart, deadline.AllDay, Math.Max(0, deadline.WarningDaysBefore), range),
                CourtName = NormalizeOptional(clientCase.CourtName),
                CourtCaseNumber = NormalizeOptional(clientCase.CourtCaseNumber),
            });
        }
    }

    private static void AddCaseCalendarCourtEvents(
        ICollection<CaseCalendarEventDto> events,
        ClientCase clientCase,
        IEnumerable<CourtEventSource> sources,
        CaseCalendarDateRange range)
    {
        foreach (var courtEvent in clientCase.CourtEvents
            .Where(item => item.MovementStatus != "cancelled" && item.MovementStatus != "archived")
            .Where(item => item.AllDay
                ? item.ScheduledAt >= range.FromDate && item.ScheduledAt < range.ToDateExclusive
                : item.ScheduledAt >= range.FromInstantUtc && item.ScheduledAt < range.ToInstantExclusiveUtc)
            .OrderBy(item => item.ScheduledAt)
            .ThenBy(item => item.Id))
        {
            var normalizedStart = NormalizeCaseCalendarStart(courtEvent.ScheduledAt, courtEvent.AllDay);
            var fallback = ResolveCourtEventFields(clientCase, sources, NormalizeCourtInstance(courtEvent.CourtInstance), courtEvent.CourtId);
            events.Add(new CaseCalendarEventDto
            {
                Id = $"court-event:{courtEvent.Id}",
                Kind = "court",
                SourceType = courtEvent.EventType,
                SourceId = courtEvent.Id,
                Title = courtEvent.Title,
                StartAt = normalizedStart,
                EndAt = courtEvent.AllDay ? normalizedStart.Date.AddDays(1) : normalizedStart.AddHours(1),
                AllDay = courtEvent.AllDay,
                ClientCaseId = clientCase.Id,
                CaseTitle = clientCase.Title,
                ClientName = clientCase.Client?.Name,
                LegalEntityName = ResolveLegalEntityName(clientCase.LegalEntity),
                ResponsibleUserId = clientCase.ResponsibleUserId,
                ResponsibleName = ResolveCaseResponsibleName(clientCase),
                Status = courtEvent.MovementStatus,
                Priority = clientCase.Priority,
                DeadlineType = courtEvent.EventType,
                IsOverdue = IsCalendarEventOverdue(normalizedStart, courtEvent.AllDay, range) && courtEvent.MovementStatus is not "held" and not "completed",
                IsWarning = IsCalendarEventInWarningPeriod(normalizedStart, courtEvent.AllDay, 7, range),
                CourtName = NormalizeOptional(courtEvent.CourtName) ?? fallback.Name,
                CourtCaseNumber = NormalizeOptional(courtEvent.CourtCaseNumber) ?? fallback.Number,
                SourceCheckedAt = courtEvent.SourceCheckedAt.HasValue
                    ? CalendarTimeZoneHelper.NormalizeUtcInstant(courtEvent.SourceCheckedAt.Value)
                    : null,
                PreviousScheduledAt = courtEvent.PreviousScheduledAt.HasValue
                    ? NormalizeCaseCalendarStart(courtEvent.PreviousScheduledAt.Value, courtEvent.PreviousAllDay == true)
                    : null,
                PreviousAllDay = courtEvent.PreviousAllDay,
            });
        }
    }

    private static void AddCaseCalendarEvent(
        ICollection<CaseCalendarEventDto> events,
        ClientCase clientCase,
        string kind,
        string sourceType,
        string title,
        DateTime? startAt,
        bool allDay,
        CaseCalendarDateRange range)
    {
        var rangeStart = allDay ? range.FromDate : range.FromInstantUtc;
        var rangeEnd = allDay ? range.ToDateExclusive : range.ToInstantExclusiveUtc;
        if (!startAt.HasValue || startAt.Value < rangeStart || startAt.Value >= rangeEnd)
        {
            return;
        }

        var normalizedStart = NormalizeCaseCalendarStart(startAt.Value, allDay);
        events.Add(new CaseCalendarEventDto
        {
            Id = $"{kind}:{sourceType}:{clientCase.Id}",
            Kind = kind,
            SourceType = sourceType,
            Title = title,
            StartAt = normalizedStart,
            EndAt = allDay ? normalizedStart.Date.AddDays(1) : normalizedStart.AddHours(1),
            AllDay = allDay,
            ClientCaseId = clientCase.Id,
            CaseTitle = clientCase.Title,
            ClientName = clientCase.Client?.Name,
            LegalEntityName = ResolveLegalEntityName(clientCase.LegalEntity),
            ResponsibleUserId = clientCase.ResponsibleUserId,
            ResponsibleName = ResolveCaseResponsibleName(clientCase),
            Status = clientCase.Status.ToString(),
            Priority = clientCase.Priority,
            DeadlineType = sourceType,
            IsOverdue = kind.Contains("deadline", StringComparison.OrdinalIgnoreCase) && IsCalendarEventOverdue(normalizedStart, allDay, range),
            IsWarning = kind.Contains("deadline", StringComparison.OrdinalIgnoreCase) && IsCalendarEventInWarningPeriod(normalizedStart, allDay, 7, range),
            CourtName = NormalizeOptional(clientCase.CourtName),
            CourtCaseNumber = NormalizeOptional(clientCase.CourtCaseNumber),
        });
    }

    private static CaseCalendarEventDto MapTaskCalendarEvent(ClientCase clientCase, TaskJournalItem task, CaseCalendarDateRange range)
    {
        var durationMinutes = task.PlannedDurationMinutes > 0 ? task.PlannedDurationMinutes : 60;
        var normalizedStart = NormalizeCaseCalendarStart(task.DueAt, allDay: false);
        return new CaseCalendarEventDto
        {
            Id = $"task:{task.Id}",
            Kind = "task",
            SourceType = task.Type,
            SourceId = task.Id,
            Title = task.Title,
            StartAt = normalizedStart,
            EndAt = normalizedStart.AddMinutes(durationMinutes),
            AllDay = false,
            ClientCaseId = clientCase.Id,
            CaseTitle = clientCase.Title,
            ClientName = clientCase.Client?.Name,
            LegalEntityName = ResolveLegalEntityName(clientCase.LegalEntity),
            ResponsibleUserId = task.AssigneeUserId ?? clientCase.ResponsibleUserId,
            ResponsibleName = string.IsNullOrWhiteSpace(task.AssigneeName) ? ResolveCaseResponsibleName(clientCase) : task.AssigneeName,
            Status = task.Status,
            Priority = task.Priority,
            DeadlineType = null,
            IsOverdue = normalizedStart < range.NowInstantUtc
                && !string.Equals(task.Status, "done", StringComparison.OrdinalIgnoreCase)
                && !string.Equals(task.Status, "cancelled", StringComparison.OrdinalIgnoreCase),
            IsWarning = normalizedStart >= range.NowInstantUtc && normalizedStart <= range.NowInstantUtc.AddDays(7),
            CourtName = NormalizeOptional(clientCase.CourtName),
            CourtCaseNumber = NormalizeOptional(clientCase.CourtCaseNumber),
        };
    }

    private static DateTime NormalizeCaseCalendarStart(DateTime value, bool allDay)
        => allDay
            ? value.Date
            : CalendarTimeZoneHelper.NormalizeUtcInstant(value);

    private static bool IsCalendarEventOverdue(DateTime startAt, bool allDay, CaseCalendarDateRange range)
        => allDay
            ? startAt.Date < range.TodayDate
            : startAt < range.NowInstantUtc;

    private static bool IsCalendarEventInWarningPeriod(DateTime startAt, bool allDay, int warningDays, CaseCalendarDateRange range)
    {
        var normalizedWarningDays = Math.Max(0, warningDays);
        return allDay
            ? startAt.Date >= range.TodayDate && startAt.Date <= range.TodayDate.AddDays(normalizedWarningDays)
            : startAt >= range.NowInstantUtc && startAt <= range.NowInstantUtc.AddDays(normalizedWarningDays);
    }

    private static string ResolveCaseResponsibleName(ClientCase clientCase)
        => !string.IsNullOrWhiteSpace(clientCase.ResponsibleUser?.FullName)
            ? clientCase.ResponsibleUser.FullName
            : clientCase.ResponsibleUser?.Email ?? string.Empty;

    private static string? ResolveLegalEntityName(LegalEntity? legalEntity)
        => legalEntity is null
            ? null
            : NormalizeOptional(legalEntity.ShortName) ?? NormalizeOptional(legalEntity.FullName);

    [HttpPost("{id:int}/activity")]
    public async Task<ActionResult<ClientCaseActivityDto>> MarkActivity(
        int id,
        [FromBody] MarkClientCaseActivityRequest? request,
        CancellationToken ct)
    {
        if (await RequireCasesPermissionAsync(static permission => permission.CanView, ct) is { } forbidden)
        {
            return forbidden;
        }

        var visibility = await ResolveCasesVisibilityAsync(ct);
        if (visibility is null)
        {
            return Unauthorized();
        }

        var clientCase = await _db.ClientCases
            .Include(item => item.Client)
            .Include(item => item.LegalEntity)
            .ApplyClientCaseVisibility(visibility)
            .FirstOrDefaultAsync(item => item.Id == id, ct);
        if (clientCase is null)
        {
            return NotFound();
        }

        var now = DateTime.UtcNow;
        var userId = User.GetUserId();
        var displayName = User.GetDisplayName();
        var responsibleUserId = clientCase.ResponsibleUserId ?? clientCase.Client?.ResponsibleUserId ?? clientCase.LegalEntity?.ResponsibleUserId;
        var resetsInactivityTimer = responsibleUserId.HasValue && responsibleUserId == userId;
        if (resetsInactivityTimer)
        {
            clientCase.LastViewedAt = now;
            clientCase.LastViewedByUserId = userId;
            clientCase.LastViewedByUserName = displayName;
            PopulateResponsibleViewAliases([clientCase]);
        }

        if (request?.Confirmed == true)
        {
            clientCase.ActivityConfirmedAt = now;
            clientCase.ActivityConfirmedByUserId = userId;
            clientCase.ActivityConfirmedByUserName = displayName;
            AppendCaseEvent(clientCase, $"Активность по делу подтверждена. Подтвердил: {displayName}.");
        }

        await _db.SaveChangesAsync(ct);
        await ApplyTaskSummaryAsync([clientCase], ct, includeInactivityControlSummary: true);
        if (resetsInactivityTimer || request?.Confirmed == true)
        {
            await _realtimePublisher.PublishTaskJournalChangedAsync(ct);
        }

        return Ok(new ClientCaseActivityDto
        {
            LastViewedAt = clientCase.LastViewedAt,
            LastViewedByUserId = clientCase.LastViewedByUserId,
            LastViewedByUserName = clientCase.LastViewedByUserName,
            LastViewedByResponsibleAt = clientCase.LastViewedAt,
            LastViewedByResponsibleUserId = clientCase.LastViewedByUserId,
            LastViewedByResponsibleUserName = clientCase.LastViewedByUserName,
            ActivityConfirmedAt = clientCase.ActivityConfirmedAt,
            ActivityConfirmedByUserId = clientCase.ActivityConfirmedByUserId,
            ActivityConfirmedByUserName = clientCase.ActivityConfirmedByUserName,
            InactivityRemindersEnabled = clientCase.InactivityRemindersEnabled,
            InactivityRemindersDisabledReason = clientCase.InactivityRemindersDisabledReason,
            LastMeaningfulActivityAt = clientCase.LastMeaningfulActivityAt,
            NextInactivityControlAt = clientCase.NextInactivityControlAt,
            InactivityControlExclusionReason = clientCase.InactivityControlExclusionReason,
            EventHistory = clientCase.EventHistory,
        });
    }

    [HttpPost("{id:int}/history")]
    public async Task<ActionResult<ClientCaseActivityDto>> AddHistoryEntry(
        int id,
        [FromBody] AddClientCaseHistoryEntryRequest request,
        CancellationToken ct)
    {
        if (await RequireCasesPermissionAsync(static permission => permission.CanEdit, ct) is { } forbidden)
        {
            return forbidden;
        }

        var visibility = await ResolveCasesVisibilityAsync(ct);
        if (visibility is null)
        {
            return Unauthorized();
        }

        var message = NormalizeOptional(request.Text);
        if (message is null)
        {
            return BadRequest(new { message = "Введите текст комментария по делу." });
        }

        if (message.Length > 2000)
        {
            return BadRequest(new { message = "Комментарий по делу не должен превышать 2000 символов." });
        }

        var clientCase = await _db.ClientCases
            .Include(item => item.Client)
            .Include(item => item.LegalEntity)
            .ApplyClientCaseVisibility(visibility)
            .FirstOrDefaultAsync(item => item.Id == id, ct);
        if (clientCase is null)
        {
            return NotFound();
        }

        var displayName = User.GetDisplayName();
        AppendCaseEvent(clientCase, $"Комментарий по делу: {message}. Автор: {displayName}.");

        await _db.SaveChangesAsync(ct);

        return Ok(new ClientCaseActivityDto
        {
            LastViewedAt = clientCase.LastViewedAt,
            LastViewedByUserId = clientCase.LastViewedByUserId,
            LastViewedByUserName = clientCase.LastViewedByUserName,
            LastViewedByResponsibleAt = clientCase.LastViewedAt,
            LastViewedByResponsibleUserId = clientCase.LastViewedByUserId,
            LastViewedByResponsibleUserName = clientCase.LastViewedByUserName,
            ActivityConfirmedAt = clientCase.ActivityConfirmedAt,
            ActivityConfirmedByUserId = clientCase.ActivityConfirmedByUserId,
            ActivityConfirmedByUserName = clientCase.ActivityConfirmedByUserName,
            InactivityRemindersEnabled = clientCase.InactivityRemindersEnabled,
            InactivityRemindersDisabledReason = clientCase.InactivityRemindersDisabledReason,
            EventHistory = clientCase.EventHistory,
        });
    }

    [HttpPost("{id:int}/conversation")]
    [Consumes("application/json")]
    public async Task<ActionResult<IReadOnlyList<ClientCaseConversationEntryDto>>> AddConversationEntry(
        int id,
        [FromBody] AddClientCaseConversationEntryRequest request,
        CancellationToken ct)
    {
        if (await RequireCasesPermissionAsync(static permission => permission.CanEdit, ct) is { } forbidden)
        {
            return forbidden;
        }

        var visibility = await ResolveCasesVisibilityAsync(ct);
        if (visibility is null)
        {
            return Unauthorized();
        }

        var messageResult = NormalizeConversationMessage(request.Text);
        if (messageResult.Error is not null)
        {
            return BadRequest(new { message = messageResult.Error });
        }

        var clientCase = await _db.ClientCases
            .Include(item => item.Client)
            .Include(item => item.LegalEntity)
            .ApplyClientCaseVisibility(visibility)
            .FirstOrDefaultAsync(item => item.Id == id, ct);
        if (clientCase is null)
        {
            return NotFound();
        }

        return await AddConversationEntryCore(clientCase, messageResult.Text!, [], ct);
    }

    [HttpPost("{id:int}/conversation")]
    [Consumes("multipart/form-data")]
    [RequestSizeLimit(MaxCaseDocumentBytes)]
    public async Task<ActionResult<IReadOnlyList<ClientCaseConversationEntryDto>>> AddConversationEntryWithAttachments(
        int id,
        [FromForm] AddClientCaseConversationEntryFormRequest request,
        CancellationToken ct)
    {
        if (await RequireCasesPermissionAsync(static permission => permission.CanEdit, ct) is { } forbidden)
        {
            return forbidden;
        }

        var visibility = await ResolveCasesVisibilityAsync(ct);
        if (visibility is null)
        {
            return Unauthorized();
        }

        var messageResult = NormalizeConversationMessage(request.Text);
        if (messageResult.Error is not null)
        {
            return BadRequest(new { message = messageResult.Error });
        }

        var clientCase = await _db.ClientCases
            .Include(item => item.Client)
            .Include(item => item.LegalEntity)
            .ApplyClientCaseVisibility(visibility)
            .FirstOrDefaultAsync(item => item.Id == id, ct);
        if (clientCase is null)
        {
            return NotFound();
        }

        return await AddConversationEntryCore(clientCase, messageResult.Text!, request.Files ?? [], ct);
    }

    [HttpGet("{id:int}/related-parties")]
    public async Task<ActionResult<IReadOnlyList<ClientCaseRelatedPartyDto>>> GetRelatedParties(
        int id,
        [FromQuery] bool includeArchived,
        CancellationToken ct)
    {
        if (await RequireCasesPermissionAsync(static permission => permission.CanView, ct) is { } forbidden)
        {
            return forbidden;
        }

        var visibility = await ResolveCasesVisibilityAsync(ct);
        if (visibility is null)
        {
            return Unauthorized();
        }

        var exists = await _db.ClientCases
            .AsNoTracking()
            .ApplyClientCaseVisibility(visibility)
            .AnyAsync(item => item.Id == id, ct);
        if (!exists)
        {
            return NotFound();
        }

        var query = _db.ClientCaseRelatedParties
            .AsNoTracking()
            .Where(item => item.ClientCaseId == id);
        if (!includeArchived)
        {
            query = query.Where(item => !item.IsArchived);
        }

        var items = await query
            .OrderBy(item => item.IsArchived)
            .ThenByDescending(item => item.CreatedAt)
            .ThenByDescending(item => item.Id)
            .ToListAsync(ct);

        var canRevealSensitiveData = await CanRevealCaseSensitiveDataAsync(ct);

        return Ok(items.Select(item => MapRelatedParty(item, canRevealSensitiveData)).ToList());
    }

    [HttpPost("{id:int}/related-parties")]
    public async Task<ActionResult<ClientCaseRelatedPartyDto>> AddRelatedParty(
        int id,
        [FromBody] UpsertClientCaseRelatedPartyRequest request,
        CancellationToken ct)
    {
        return (ActionResult)await CaseRelatedPartyTransaction.AddAsync(_db, User, id, NormalizeRelatedPartySourceType(request.SourceType), request.SourceId, async (clientCase, directory) =>
        {
            var sourceType = directory.Kind;
            var role = NormalizeRequired(request.Role, "Участник");
            var notes = NormalizeOptional(request.Notes) ?? string.Empty;
            ClientCaseRelatedParty? relatedParty = null;
            LegalEntity? autoLegalEntity = null;
            ExternalContact? autoContactOrganization = null;

            if (sourceType == RelatedPartySourceClient)
            {
                var client = directory.Client!;

                if (await _db.ClientCaseRelatedParties.AnyAsync(item =>
                        item.ClientCaseId == id &&
                        item.SourceType == RelatedPartySourceClient &&
                        !item.IsArchived &&
                        item.ClientId == client.Id, ct))
                {
                    return Conflict(new { message = "Это физическое лицо уже связано с делом." });
                }

                var archivedParty = await _db.ClientCaseRelatedParties
                    .FirstOrDefaultAsync(item =>
                        item.ClientCaseId == id &&
                        item.SourceType == RelatedPartySourceClient &&
                        item.IsArchived &&
                        item.ClientId == client.Id, ct);
                if (archivedParty is not null)
                {
                    await CaseRelatedPartyTransaction.LockPartyAsync(_db, archivedParty.Id, ct);
                    archivedParty.DisplayName = client.Name;
                    archivedParty.Role = role;
                    archivedParty.OrganizationName = client.LegalEntity?.ShortName ?? client.Company ?? string.Empty;
                    archivedParty.Phone = client.Phone;
                    archivedParty.Email = client.Email;
                    archivedParty.Notes = notes;
                    RestoreRelatedParty(archivedParty);
                    _db.SetAuditReason($"Связанное лицо восстановлено в деле #{id}: {archivedParty.DisplayName} ({archivedParty.Role}).");
                    AppendCaseEvent(clientCase, $"Связь с делом восстановлена: {archivedParty.DisplayName} ({archivedParty.Role}). Восстановил: {User.GetDisplayName()}.");
                    await _db.SaveChangesAsync(ct);
                    return Ok(MapRelatedParty(archivedParty));
                }
                relatedParty = new ClientCaseRelatedParty
                {
                    ClientCaseId = id,
                    SourceType = RelatedPartySourceClient,
                    ClientId = client.Id,
                    DisplayName = client.Name,
                    Role = role,
                    OrganizationName = client.LegalEntity?.ShortName ?? client.Company ?? string.Empty,
                    Phone = client.Phone,
                    Email = client.Email,
                    Notes = notes,
                    CreatedByUserId = User.GetUserId(),
                    CreatedByUserName = User.GetDisplayName(),
                };
                autoLegalEntity = client.LegalEntity;
            }
            else if (sourceType == RelatedPartySourceExternalContact)
            {
                var contact = directory.Contact!;
                var organizationName = NormalizeOptional(contact.LegalEntity?.ShortName)
                    ?? NormalizeOptional(contact.LegalEntity?.FullName)
                    ?? contact.ParentContact?.FullName
                    ?? string.Empty;

                if (await _db.ClientCaseRelatedParties.AnyAsync(item =>
                        item.ClientCaseId == id &&
                        item.SourceType == RelatedPartySourceExternalContact &&
                        !item.IsArchived &&
                        item.ExternalContactId == contact.Id, ct))
                {
                    return Conflict(new { message = "Этот контакт уже связан с делом." });
                }

                var archivedContactParty = await _db.ClientCaseRelatedParties
                    .FirstOrDefaultAsync(item =>
                        item.ClientCaseId == id &&
                        item.SourceType == RelatedPartySourceExternalContact &&
                        item.IsArchived &&
                        item.ExternalContactId == contact.Id, ct);
                if (archivedContactParty is not null)
                {
                    await CaseRelatedPartyTransaction.LockPartyAsync(_db, archivedContactParty.Id, ct);
                    archivedContactParty.DisplayName = contact.FullName;
                    archivedContactParty.Role = role;
                    archivedContactParty.OrganizationName = organizationName;
                    archivedContactParty.Phone = contact.Phone ?? string.Empty;
                    archivedContactParty.Email = contact.Email ?? string.Empty;
                    archivedContactParty.Notes = notes;
                    RestoreRelatedParty(archivedContactParty);
                    _db.SetAuditReason($"Связанное лицо восстановлено в деле #{id}: {archivedContactParty.DisplayName} ({archivedContactParty.Role}).");
                    AppendCaseEvent(clientCase, $"Связь с делом восстановлена: {archivedContactParty.DisplayName} ({archivedContactParty.Role}). Восстановил: {User.GetDisplayName()}.");
                    await _db.SaveChangesAsync(ct);
                    return Ok(MapRelatedParty(archivedContactParty));
                }

                relatedParty = new ClientCaseRelatedParty
                {
                    ClientCaseId = id,
                    SourceType = RelatedPartySourceExternalContact,
                    ExternalContactId = contact.Id,
                    DisplayName = contact.FullName,
                    Role = role,
                    OrganizationName = organizationName,
                    Phone = contact.Phone ?? string.Empty,
                    Email = contact.Email ?? string.Empty,
                    Notes = notes,
                    CreatedByUserId = User.GetUserId(),
                    CreatedByUserName = User.GetDisplayName(),
                };
                autoLegalEntity = contact.LegalEntity;
                autoContactOrganization = contact.LegalEntity is null ? contact.ParentContact : null;
            }
            else if (sourceType == RelatedPartySourceLegalEntity)
            {
                var legalEntity = directory.LegalEntity!;

                if (await _db.ClientCaseRelatedParties.AnyAsync(item =>
                        item.ClientCaseId == id &&
                        item.SourceType == RelatedPartySourceLegalEntity &&
                        !item.IsArchived &&
                        item.LegalEntityId == legalEntity.Id, ct))
                {
                    return Conflict(new { message = "Эта организация уже связана с делом." });
                }

                var archivedLegalEntityParty = await _db.ClientCaseRelatedParties
                    .FirstOrDefaultAsync(item =>
                        item.ClientCaseId == id &&
                        item.SourceType == RelatedPartySourceLegalEntity &&
                        item.IsArchived &&
                        item.LegalEntityId == legalEntity.Id, ct);
                if (archivedLegalEntityParty is not null)
                {
                    await CaseRelatedPartyTransaction.LockPartyAsync(_db, archivedLegalEntityParty.Id, ct);
                    archivedLegalEntityParty.DisplayName = !string.IsNullOrWhiteSpace(legalEntity.ShortName) ? legalEntity.ShortName : legalEntity.FullName ?? $"Юрлицо #{legalEntity.Id}";
                    archivedLegalEntityParty.Role = role;
                    archivedLegalEntityParty.OrganizationName = legalEntity.FullName ?? string.Empty;
                    archivedLegalEntityParty.Phone = legalEntity.Phone ?? string.Empty;
                    archivedLegalEntityParty.Email = legalEntity.Email ?? string.Empty;
                    archivedLegalEntityParty.Notes = notes;
                    RestoreRelatedParty(archivedLegalEntityParty);
                    _db.SetAuditReason($"Связанное лицо восстановлено в деле #{id}: {archivedLegalEntityParty.DisplayName} ({archivedLegalEntityParty.Role}).");
                    AppendCaseEvent(clientCase, $"Связь с делом восстановлена: {archivedLegalEntityParty.DisplayName} ({archivedLegalEntityParty.Role}). Восстановил: {User.GetDisplayName()}.");
                    await _db.SaveChangesAsync(ct);
                    return Ok(MapRelatedParty(archivedLegalEntityParty));
                }

                relatedParty = new ClientCaseRelatedParty
                {
                    ClientCaseId = id,
                    SourceType = RelatedPartySourceLegalEntity,
                    LegalEntityId = legalEntity.Id,
                    DisplayName = !string.IsNullOrWhiteSpace(legalEntity.ShortName) ? legalEntity.ShortName : legalEntity.FullName ?? $"Юрлицо #{legalEntity.Id}",
                    Role = role,
                    OrganizationName = legalEntity.FullName ?? string.Empty,
                    Phone = legalEntity.Phone ?? string.Empty,
                    Email = legalEntity.Email ?? string.Empty,
                    Notes = notes,
                    CreatedByUserId = User.GetUserId(),
                    CreatedByUserName = User.GetDisplayName(),
                };
            }

            if (relatedParty is null)
            {
                return BadRequest(new { message = "Не удалось определить тип связи." });
            }

            _db.ClientCaseRelatedParties.Add(relatedParty);
            _db.SetAuditReason($"Связанное лицо добавлено к делу #{id}: {relatedParty.DisplayName} ({relatedParty.Role}).");
            AppendCaseEvent(clientCase, $"Связь с делом добавлена: {relatedParty.DisplayName} ({relatedParty.Role}). Добавил: {User.GetDisplayName()}.");
            var autoRelatedParty = await BuildAutoLegalEntityRelatedPartyAsync(
                id,
                clientCase.LegalEntityId,
                autoLegalEntity,
                directory.LegalVisibility ?? directory.CaseVisibility,
                User.GetUserId(),
                User.GetDisplayName(),
                ct);
            if (autoRelatedParty is null && autoContactOrganization is { } organization
                && !await _db.ClientCaseRelatedParties.AnyAsync(item => item.ClientCaseId == id
                    && item.SourceType == RelatedPartySourceExternalContact && item.ExternalContactId == organization.Id, ct))
            {
                autoRelatedParty = new ClientCaseRelatedParty
                {
                    ClientCaseId = id,
                    SourceType = RelatedPartySourceExternalContact,
                    ExternalContactId = organization.Id,
                    DisplayName = organization.FullName,
                    Role = "Организация участника",
                    CreatedByUserId = User.GetUserId(),
                    CreatedByUserName = User.GetDisplayName(),
                };
            }
            if (autoRelatedParty is not null)
            {
                _db.ClientCaseRelatedParties.Add(autoRelatedParty);
                AppendCaseEvent(
                    clientCase,
                    $"Связь с организацией участника добавлена автоматически: {autoRelatedParty.DisplayName}. Добавил: {User.GetDisplayName()}.");
            }

            await _db.SaveChangesAsync(ct);

            return Created($"/api/v2/cases/{id}/related-parties/{relatedParty.Id}", MapRelatedParty(relatedParty));
        }, ct);
    }

    [HttpDelete("{id:int}/related-parties/{partyId:int}")]
    public async Task<IActionResult> DeleteRelatedParty(int id, int partyId, CancellationToken ct)
    {
        return await CaseRelatedPartyTransaction.EditAsync(_db, User, id, async (clientCase, _) =>
        {
            var relatedParty = await _db.ClientCaseRelatedParties
                .FirstOrDefaultAsync(item => item.Id == partyId && item.ClientCaseId == id, ct);
            if (relatedParty is null)
            {
                return NotFound();
            }

            await CaseRelatedPartyTransaction.LockPartyAsync(_db, relatedParty.Id, ct);

            if (relatedParty.IsArchived)
            {
                return NoContent();
            }

            relatedParty.IsArchived = true;
            relatedParty.ArchivedAt = DateTime.UtcNow;
            relatedParty.ArchivedByUserId = User.GetUserId();
            relatedParty.ArchivedByUserName = User.GetDisplayName();
            relatedParty.ArchiveReason = "Archived from case card";
            _db.SetAuditReason($"Связанное лицо архивировано в деле #{id}: {relatedParty.DisplayName}.");
            AppendCaseEvent(clientCase, $"Связь с делом удалена: {relatedParty.DisplayName}. Удалил: {User.GetDisplayName()}.");
            await _db.SaveChangesAsync(ct);

            return NoContent();
        }, ct);
    }

    [HttpGet("{id:int}/work-order")]
    public async Task<ActionResult<ClientCaseWorkOrderDto>> GetWorkOrder(int id, CancellationToken ct)
    {
        if (await RequireCasesPermissionAsync(static permission => permission.CanView, ct) is { } forbidden)
        {
            return forbidden;
        }

        var visibility = await ResolveCasesVisibilityAsync(ct);
        if (visibility is null)
        {
            return Unauthorized();
        }

        var exists = await _db.ClientCases
            .AsNoTracking()
            .ApplyClientCaseVisibility(visibility)
            .AnyAsync(item => item.Id == id, ct);
        if (!exists)
        {
            return NotFound();
        }

        var workOrder = await _db.ClientCaseWorkOrders
            .AsNoTracking()
            .Include(item => item.Items)
            .FirstOrDefaultAsync(item => item.ClientCaseId == id, ct);

        return Ok(workOrder is null
            ? ClientCaseWorkOrderDto.Empty(id)
            : MapWorkOrder(workOrder));
    }

    [HttpGet("{id:int}/work-order/external-approval")]
    public async Task<ActionResult<ExternalWorkOrderApprovalStatusDto?>> GetExternalWorkOrderApproval(
        int id,
        CancellationToken ct)
    {
        if (await RequireCasesPermissionAsync(static permission => permission.CanView, ct) is { } forbidden)
        {
            return forbidden;
        }

        if (!await CanAccessCaseAsync(id, ct))
        {
            return NotFound();
        }

        if (_externalWorkOrderApprovalService is null)
        {
            return StatusCode(StatusCodes.Status503ServiceUnavailable, new { message = "Модуль внешнего согласования недоступен." });
        }

        try
        {
            var status = await _externalWorkOrderApprovalService.GetLatestStatusAsync(id, ct);
            return status is null ? NoContent() : Ok(status);
        }
        catch (ExternalWorkOrderApprovalException ex)
        {
            return MapExternalWorkOrderApprovalError(ex);
        }
    }

    [HttpGet("{id:int}/work-order/external-approval/history")]
    public async Task<ActionResult<ExternalWorkOrderApprovalHistoryDto>> GetExternalWorkOrderApprovalHistory(
        int id, [FromQuery] int? beforeVersion, CancellationToken ct)
    {
        if (await RequireCasesPermissionAsync(static permission => permission.CanView, ct) is { } forbidden)
            return forbidden;
        if (!await CanAccessCaseAsync(id, ct))
            return NotFound();
        if (_externalWorkOrderApprovalService is null)
            return StatusCode(StatusCodes.Status503ServiceUnavailable, new { message = "Модуль внешнего согласования недоступен." });

        try
        {
            return Ok(await _externalWorkOrderApprovalService.GetHistoryAsync(id, beforeVersion, ct));
        }
        catch (ExternalWorkOrderApprovalException ex)
        {
            return MapExternalWorkOrderApprovalError(ex);
        }
    }

    [HttpPost("{id:int}/work-order/external-approval/preview")]
    public async Task<ActionResult<ExternalWorkOrderApprovalPreviewDto>> PreviewExternalWorkOrderApproval(
        int id, [FromBody] CreateExternalWorkOrderApprovalRequest? request, CancellationToken ct)
    {
        if (await RequireCasesPermissionAsync(static permission => permission.CanEdit, ct) is { } forbidden)
            return forbidden;
        if (!await CanAccessCaseAsync(id, ct))
            return NotFound();
        if (_externalWorkOrderApprovalService is null)
            return StatusCode(StatusCodes.Status503ServiceUnavailable, new { message = "Модуль внешнего согласования недоступен." });

        try
        {
            return Ok(await _externalWorkOrderApprovalService.PreviewAsync(
                id, request ?? new CreateExternalWorkOrderApprovalRequest(), ct));
        }
        catch (ExternalWorkOrderApprovalException ex)
        {
            return MapExternalWorkOrderApprovalError(ex);
        }
    }

    [HttpPost("{id:int}/work-order/external-approval")]
    public async Task<ActionResult<ExternalWorkOrderApprovalStatusDto>> CreateExternalWorkOrderApproval(
        int id,
        [FromBody] CreateExternalWorkOrderApprovalRequest? request,
        CancellationToken ct)
    {
        if (await RequireCasesPermissionAsync(static permission => permission.CanEdit, ct) is { } forbidden)
        {
            return forbidden;
        }

        if (!await CanAccessCaseAsync(id, ct))
        {
            return NotFound();
        }

        if (_externalWorkOrderApprovalService is null)
        {
            return StatusCode(StatusCodes.Status503ServiceUnavailable, new { message = "Модуль внешнего согласования недоступен." });
        }

        try
        {
            var status = await _externalWorkOrderApprovalService.CreateAsync(
                id,
                request ?? new CreateExternalWorkOrderApprovalRequest(),
                User.GetUserId(),
                User.GetDisplayName(),
                ct);
            return Ok(status);
        }
        catch (ExternalWorkOrderApprovalException ex)
        {
            return MapExternalWorkOrderApprovalError(ex);
        }
    }

    [HttpDelete("{id:int}/work-order/external-approval")]
    public async Task<IActionResult> RevokeExternalWorkOrderApproval(
        int id, CancellationToken ct, [FromQuery] Guid? expectedPublicId = null)
    {
        if (await RequireCasesPermissionAsync(static permission => permission.CanEdit, ct) is { } forbidden)
        {
            return forbidden;
        }

        if (!await CanAccessCaseAsync(id, ct))
        {
            return NotFound();
        }

        if (_externalWorkOrderApprovalService is null)
        {
            return StatusCode(StatusCodes.Status503ServiceUnavailable, new { message = "Модуль внешнего согласования недоступен." });
        }

        try
        {
            return await _externalWorkOrderApprovalService.RevokeAsync(
                id,
                User.GetUserId(),
                User.GetDisplayName(),
                ct,
                expectedPublicId)
                ? NoContent()
                : NotFound(new { message = "Активный запрос внешнего согласования не найден." });
        }
        catch (ExternalWorkOrderApprovalException ex)
        {
            return MapExternalWorkOrderApprovalError(ex);
        }
    }

    private async Task<bool> CanAccessCaseAsync(int id, CancellationToken ct)
    {
        var visibility = await ResolveCasesVisibilityAsync(ct);
        return visibility is not null && await _db.ClientCases
            .AsNoTracking()
            .ApplyClientCaseVisibility(visibility)
            .AnyAsync(item => item.Id == id, ct);
    }

    private ActionResult MapExternalWorkOrderApprovalError(ExternalWorkOrderApprovalException ex)
        => ex.Code switch
        {
            "feature_disabled" => StatusCode(StatusCodes.Status503ServiceUnavailable, new { ex.Code, message = ex.Message }),
            "work_order_not_found" => NotFound(new { ex.Code, message = ex.Message }),
            "validation_error" or "work_order_empty" => BadRequest(new { ex.Code, message = ex.Message }),
            _ => Conflict(new { ex.Code, message = ex.Message }),
        };

    [HttpGet("{id:int}/work-order/print")]
    public async Task<IActionResult> PrintWorkOrder(int id, CancellationToken ct)
    {
        if (await RequireCasesPermissionAsync(static permission => permission.CanView, ct) is { } forbidden)
        {
            return forbidden;
        }

        var visibility = await ResolveCasesVisibilityAsync(ct);
        if (visibility is null)
        {
            return Unauthorized();
        }

        var clientCase = await _db.ClientCases
            .AsNoTracking()
            .Include(item => item.Client)
            .Include(item => item.LegalEntity)
            .Include(item => item.ResponsibleUser)
            .ApplyClientCaseVisibility(visibility)
            .FirstOrDefaultAsync(item => item.Id == id, ct);
        if (clientCase is null)
        {
            return NotFound();
        }

        var workOrder = await _db.ClientCaseWorkOrders
            .AsNoTracking()
            .Include(item => item.Items)
            .FirstOrDefaultAsync(item => item.ClientCaseId == id, ct);
        if (workOrder is null)
        {
            return NotFound(new { message = "По делу еще нет заказ-наряда." });
        }

        return Content(BuildWorkOrderPrintHtml(clientCase, workOrder), "text/html; charset=utf-8", Encoding.UTF8);
    }

    [HttpPost("{id:int}/work-order/generate-document")]
    public async Task<ActionResult<ClientCaseDocumentDto>> GenerateWorkOrderDocument(int id, CancellationToken ct)
    {
        if (await RequireCasesPermissionAsync(static permission => permission.CanEdit, ct) is { } forbidden)
        {
            return forbidden;
        }

        var visibility = await ResolveCasesVisibilityAsync(ct);
        if (visibility is null)
        {
            return Unauthorized();
        }

        var clientCase = await _db.ClientCases
            .Include(item => item.Client)
            .Include(item => item.LegalEntity)
            .Include(item => item.ResponsibleUser)
            .ApplyClientCaseVisibility(visibility)
            .FirstOrDefaultAsync(item => item.Id == id, ct);
        if (clientCase is null)
        {
            return NotFound();
        }

        if (_managedCaseUploads?.Enabled == true)
            return await GenerateManagedWorkOrderDocumentAsync(clientCase, ct);

        Guid? legacyUploadKey = null;
        var legacyActorId = User.GetUserId();
        var legacyHeader = Request.Headers["X-Upload-Key"];
        if (legacyActorId is > 0 && legacyHeader.Count == 1 && Guid.TryParse(legacyHeader[0], out var suppliedKey)
            && suppliedKey != Guid.Empty)
        {
            legacyUploadKey = suppliedKey;
            var blocked = await GetLegacyCaseUploadBlockAsync(id, legacyActorId.Value, suppliedKey, ct);
            if (blocked is not null) return LegacyCaseUploadBlockedResult(blocked);
        }

        var workOrder = await _db.ClientCaseWorkOrders
            .Include(item => item.Items)
            .FirstOrDefaultAsync(item => item.ClientCaseId == id, ct);
        if (workOrder is null)
        {
            return NotFound(new { message = "По делу еще нет заказ-наряда." });
        }

        try
        {
            var document = await SaveGeneratedCaseDocumentAsync(
                clientCase,
                BuildWorkOrderDocumentKey(workOrder.Id),
                "Заказ-наряд",
                NormalizeWorkOrderStatus(workOrder.Status) == "approved" ? "Согласован" : "Подготовлен",
                $"case-{id}-work-order.html",
                BuildWorkOrderPrintHtml(clientCase, workOrder),
                "Generated",
                $"Сформирована печатная форма заказ-наряда «{workOrder.Title}».",
                $"Заказ-наряд «{workOrder.Title}» сохранен в документы дела. Автор: {User.GetDisplayName()}.",
                ct, legacyUploadKey: legacyUploadKey);

            return Created($"/api/v2/cases/{id}/documents/{document.Id}", MapDocument(document, true));
        }
        catch (LegacyCaseUploadBlockedException failure) { return LegacyCaseUploadBlockedResult(failure.Status); }
    }

    private async Task<ActionResult<ClientCaseDocumentDto>> GenerateManagedWorkOrderDocumentAsync(ClientCase clientCase, CancellationToken ct)
    {
        var header = Request.Headers["X-Upload-Key"];
        if (header.Count != 1 || !Guid.TryParse(header[0], out var uploadKey) || uploadKey == Guid.Empty)
            return BadRequest(new { message = "Для формирования заказ-наряда требуется корректный идентификатор попытки." });
        var actorId = User.GetUserId();
        if (actorId is not > 0) return Unauthorized();
        var requestJson = JsonSerializer.Serialize(new { version = 1, caseId = clientCase.Id, kind = "work-order" }, ManagedGeneratedDocumentJsonOptions);
        var requestHash = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(requestJson))).ToLowerInvariant();
        var notifications = CreateCaseDocumentNotifications();
        var orders = new GeneratedWorkOrderDocumentPublication(_db, new CaseDocumentPublicationRecords(_db, notifications));
        ManagedCaseDocumentPublication atomic = (path, publish, token) => SaveCaseDocumentAtomicallyAsync(path,
            () => Task.CompletedTask, publish, token, preserveFileOnFailure: true);
        var managed = _managedCaseUploads!;
        var result = await managed.TryResumeGeneratedAsync(clientCase.Id, actorId.Value, uploadKey,
            "work-order", requestHash, (_, _, _) => Task.FromResult(true), orders.PersistAsync, atomic, ct, orders.CanPublishAsync);
        if (result is null)
        {
            var workOrder = await _db.ClientCaseWorkOrders.Include(item => item.Items)
                .FirstOrDefaultAsync(item => item.ClientCaseId == clientCase.Id, ct);
            if (workOrder is null) return NotFound(new { message = "По делу еще нет заказ-наряда." });
            var status = NormalizeWorkOrderStatus(workOrder.Status) == "approved" ? "Согласован" : "Подготовлен";
            var name = $"case-{clientCase.Id}-work-order.html";
            var bytes = Encoding.UTF8.GetBytes(BuildWorkOrderPrintHtml(clientCase, workOrder));
            var snapshot = new GeneratedWorkOrderDocumentSnapshot(1, clientCase.Id, workOrder.Id, workOrder.Title, status);
            var generation = new ManagedCaseDocumentGeneration("work-order", requestHash,
                JsonSerializer.Serialize(snapshot, ManagedGeneratedDocumentJsonOptions));
            using var input = new MemoryStream(bytes, writable: false);
            var file = new FormFile(input, 0, bytes.Length, "file", name)
            { Headers = new HeaderDictionary(), ContentType = "text/html; charset=utf-8" };
            result = await managed.GenerateAsync(new(clientCase.Id, actorId.Value, User.GetDisplayName(), uploadKey,
                file, name, "Заказ-наряд", status, BuildWorkOrderDocumentKey(workOrder.Id)), generation,
                (_, _, _) => Task.FromResult(true), orders.PersistAsync, atomic, ct, orders.CanPublishAsync);
        }
        if (result.Status == "uploaded" && result.DocumentId.HasValue)
        {
            var saved = await _db.ClientCaseDocuments.AsNoTracking()
                .SingleOrDefaultAsync(d => d.Id == result.DocumentId && d.ClientCaseId == clientCase.Id, ct);
            if (saved is null) return NotFound();
            var latest = !await _db.ClientCaseDocuments.AsNoTracking().AnyAsync(d =>
                d.ClientCaseId == clientCase.Id && d.DocumentKey == saved.DocumentKey && d.Version > saved.Version, ct);
            await notifications.FlushCommittedAsync(ct);
            await _realtimePublisher.PublishTaskJournalChangedAsync(ct);
            Response.Headers["X-Upload-Key"] = uploadKey.ToString("D");
            return Created($"/api/v2/cases/{clientCase.Id}/documents/{saved.Id}", MapDocument(saved, latest));
        }
        if (result.Status == "forbidden") return Forbid();
        if (result.Status == "notFound") return NotFound();
        if (result.Status == "invalid") return BadRequest(new { message = "Проверьте данные и размер заказ-наряда." });
        if (result.Status == "conflict") return Conflict(new { message = "Данные этой попытки формирования изменились. Обновите карточку перед новой попыткой." });
        if (result.Status == "retired") return Conflict(new { message = "Эта попытка прекращена. Начните отдельное новое формирование." });
        Response.Headers["Retry-After"] = "5";
        return StatusCode(503, new { message = "Обязательные копии заказ-наряда ещё не готовы или хранилище недоступно. Документ пока не добавлен; повторите тот же запрос позже." });
    }

    [HttpPost("{id:int}/work-order")]
    public async Task<ActionResult<ClientCaseWorkOrderDto>> CreateWorkOrder(
        int id,
        [FromBody] UpsertClientCaseWorkOrderRequest? request,
        CancellationToken ct)
    {
        if (await RequireCasesPermissionAsync(static permission => permission.CanEdit, ct) is { } forbidden)
        {
            return forbidden;
        }

        var visibility = await ResolveCasesVisibilityAsync(ct);
        if (visibility is null)
        {
            return Unauthorized();
        }

        var clientCase = await _db.ClientCases
            .ApplyClientCaseVisibility(visibility)
            .FirstOrDefaultAsync(item => item.Id == id, ct);
        if (clientCase is null)
        {
            return NotFound();
        }

        var existing = await _db.ClientCaseWorkOrders
            .Include(item => item.Items)
            .FirstOrDefaultAsync(item => item.ClientCaseId == id, ct);
        if (existing is not null)
        {
            return Conflict(new { message = "По делу уже есть предварительный расчет." });
        }

        var now = DateTime.UtcNow;
        var workOrder = new ClientCaseWorkOrder
        {
            ClientCaseId = id,
            Title = NormalizeRequired(request?.Title, "Предварительный расчет"),
            Status = NormalizeWorkOrderStatus(request?.Status),
            Currency = NormalizeCurrency(request?.Currency),
            Notes = Truncate(NormalizeOptional(request?.Notes) ?? string.Empty, 1000),
            CreatedAt = now,
            CreatedByUserId = User.GetUserId(),
            CreatedByUserName = User.GetDisplayName(),
        };

        _db.ClientCaseWorkOrders.Add(workOrder);
        _db.SetAuditReason($"Предварительный расчет создан в деле #{id}: {workOrder.Title}.");
        AppendCaseEvent(clientCase, $"Создан предварительный расчет «{workOrder.Title}». Автор: {User.GetDisplayName()}.");
        await _db.SaveChangesAsync(ct);

        return Created($"/api/v2/cases/{id}/work-order", MapWorkOrder(workOrder));
    }

    [HttpPatch("{id:int}/work-order")]
    public async Task<ActionResult<ClientCaseWorkOrderDto>> UpdateWorkOrder(
        int id,
        [FromBody] UpsertClientCaseWorkOrderRequest? request,
        CancellationToken ct)
    {
        if (await RequireCasesPermissionAsync(static permission => permission.CanEdit, ct) is { } forbidden)
        {
            return forbidden;
        }

        var (mutation, error) = await BeginWorkOrderMutationAsync(id, ct);
        if (error is not null)
        {
            return error;
        }

        await using var transaction = mutation!;
        var loadResult = await LoadEditableWorkOrderAsync(id, ct, refreshTracking: true);
        if (loadResult.Result is not null)
        {
            return loadResult.Result;
        }

        var (clientCase, workOrder) = loadResult.Value;
        if (IsWorkOrderLockedForEditing(workOrder))
        {
            return BadRequest(new { message = BuildWorkOrderLockedMessage(workOrder.Status) });
        }

        var changes = new List<string>();
        var nextTitle = NormalizeOptional(request?.Title);
        if (nextTitle is not null && !string.Equals(workOrder.Title, nextTitle, StringComparison.Ordinal))
        {
            workOrder.Title = nextTitle;
            changes.Add($"название: {nextTitle}");
        }

        var nextStatus = NormalizeOptional(request?.Status);
        if (nextStatus is not null)
        {
            var normalizedStatus = NormalizeWorkOrderStatus(nextStatus);
            if (IsWorkOrderApprovalManagedStatus(normalizedStatus))
            {
                return BadRequest(new { message = "Статусы согласования заказ-наряда меняются только через действия согласования и создания счета." });
            }

            if (!string.Equals(workOrder.Status, normalizedStatus, StringComparison.OrdinalIgnoreCase))
            {
                workOrder.Status = normalizedStatus;
                changes.Add($"статус: {FormatWorkOrderStatus(normalizedStatus)}");
            }
        }

        var nextCurrency = NormalizeOptional(request?.Currency);
        if (nextCurrency is not null)
        {
            var normalizedCurrency = NormalizeCurrency(nextCurrency);
            if (!string.Equals(workOrder.Currency, normalizedCurrency, StringComparison.Ordinal))
            {
                workOrder.Currency = normalizedCurrency;
                changes.Add($"валюта: {normalizedCurrency}");
            }
        }

        if (request?.Notes is not null)
        {
            workOrder.Notes = Truncate(NormalizeOptional(request.Notes) ?? string.Empty, 1000);
            changes.Add("примечание обновлено");
        }

        if (changes.Count == 0)
        {
            return Ok(MapWorkOrder(workOrder));
        }

        StampWorkOrderUpdate(workOrder);
        _db.SetAuditReason($"Предварительный расчет обновлен в деле #{id}: {string.Join("; ", changes)}.");
        AppendCaseEvent(clientCase, $"Предварительный расчет обновлен: {string.Join("; ", changes)}. Изменил: {User.GetDisplayName()}.");
        await _db.SaveChangesAsync(ct);
        await transaction.CommitAsync(ct);

        return Ok(MapWorkOrder(workOrder));
    }

    [HttpDelete("{id:int}/work-order")]
    public async Task<IActionResult> DeleteWorkOrder(int id, CancellationToken ct)
    {
        if (await RequireCasesPermissionAsync(static permission => permission.CanDelete, ct) is { } forbidden)
        {
            return forbidden;
        }

        var (mutation, error) = await BeginWorkOrderMutationAsync(id, ct);
        if (error is not null)
        {
            return error;
        }

        await using var transaction = mutation!;
        var loadResult = await LoadEditableWorkOrderAsync(id, ct, refreshTracking: true);
        if (loadResult.Result is not null)
        {
            return loadResult.Result;
        }

        var (clientCase, workOrder) = loadResult.Value;
        if (IsWorkOrderLockedForEditing(workOrder))
        {
            return BadRequest(new { message = BuildWorkOrderLockedMessage(workOrder.Status) });
        }
        if (await _db.ExternalWorkOrderApprovalRequests
            .AnyAsync(item => item.ClientCaseWorkOrderId == workOrder.Id, ct))
        {
            return BadRequest(new { message = "Заказ-наряд с историей внешнего согласования нельзя удалить. Создайте новую версию или отзовите активную ссылку." });
        }

        _db.ClientCaseWorkOrders.Remove(workOrder);
        _db.SetAuditReason($"Предварительный расчет удален из дела #{id}: {workOrder.Title}.");
        AppendCaseEvent(clientCase, $"Предварительный расчет «{workOrder.Title}» удален. Удалил: {User.GetDisplayName()}.");
        await _db.SaveChangesAsync(ct);
        await transaction.CommitAsync(ct);

        return NoContent();
    }

    [HttpPost("{id:int}/work-order/items")]
    public async Task<ActionResult<ClientCaseWorkOrderDto>> AddWorkOrderItem(
        int id,
        [FromBody] UpsertClientCaseWorkOrderItemRequest? request,
        CancellationToken ct)
    {
        if (await RequireCasesPermissionAsync(static permission => permission.CanEdit, ct) is { } forbidden)
        {
            return forbidden;
        }

        var result = await CaseEditTransaction.RunAsync(_db, User, id, async (_, _) =>
        {
            if (await ContractTerminationConfirmationState.IsWaitingForCaseAsync(_db, id, ct))
                return Conflict(new { message = "Изменение услуг приостановлено до письменного подтверждения расторжения." });

            await ExternalWorkOrderApprovalTransaction.LockForCaseMutationAsync(_db, id, ct);
            var loadResult = await LoadEditableWorkOrderAsync(id, ct);
            if (loadResult.Result is not null)
            {
                return loadResult.Result;
            }

            var (clientCase, workOrder) = loadResult.Value;
            if (IsWorkOrderLockedForEditing(workOrder))
            {
                return BadRequest(new { message = BuildWorkOrderLockedMessage(workOrder.Status) });
            }

            var (item, itemError) = await BuildWorkOrderItemAsync(workOrder, request, ct);
            if (itemError is not null)
            {
                return BadRequest(new { message = itemError });
            }

            item ??= new ClientCaseWorkOrderItem();
            if (item.ServiceName.Length == 0)
            {
                return BadRequest(new { message = "Укажите услугу или этап работ." });
            }

            workOrder.Items.Add(item);
            RecalculateWorkOrder(workOrder);
            StampWorkOrderUpdate(workOrder);
            _db.SetAuditReason($"В предварительный расчет дела #{id} добавлена услуга: {item.ServiceName}.");
            AppendCaseEvent(clientCase, $"В предварительный расчет добавлена услуга «{item.ServiceName}» на сумму {item.TotalAmount:0.##} {workOrder.Currency}. Добавил: {User.GetDisplayName()}.");
            await _db.SaveChangesAsync(ct);

            return Ok(MapWorkOrder(workOrder));
        }, ct);
        return (ActionResult)result;
    }

    [HttpPatch("{id:int}/work-order/items/{itemId:int}")]
    public async Task<ActionResult<ClientCaseWorkOrderDto>> UpdateWorkOrderItem(
        int id,
        int itemId,
        [FromBody] UpsertClientCaseWorkOrderItemRequest? request,
        CancellationToken ct)
    {
        if (await RequireCasesPermissionAsync(static permission => permission.CanEdit, ct) is { } forbidden)
        {
            return forbidden;
        }

        var result = await CaseEditTransaction.RunAsync(_db, User, id, async (_, _) =>
        {
            if (await ContractTerminationConfirmationState.IsWaitingForCaseAsync(_db, id, ct))
                return Conflict(new { message = "Изменение услуг приостановлено до письменного подтверждения расторжения." });

            await ExternalWorkOrderApprovalTransaction.LockForCaseMutationAsync(_db, id, ct);
            var loadResult = await LoadEditableWorkOrderAsync(id, ct);
            if (loadResult.Result is not null)
            {
                return loadResult.Result;
            }

            var (clientCase, workOrder) = loadResult.Value;
            if (IsWorkOrderLockedForEditing(workOrder))
            {
                return BadRequest(new { message = BuildWorkOrderLockedMessage(workOrder.Status) });
            }

            var item = workOrder.Items.FirstOrDefault(entry => entry.Id == itemId);
            if (item is null)
            {
                return NotFound();
            }

            var itemError = await ApplyWorkOrderItemAsync(item, request, ct);
            if (itemError is not null)
            {
                return BadRequest(new { message = itemError });
            }

            if (item.ServiceName.Length == 0)
            {
                return BadRequest(new { message = "Укажите услугу или этап работ." });
            }

            RecalculateWorkOrder(workOrder);
            StampWorkOrderUpdate(workOrder);
            _db.SetAuditReason($"Позиция предварительного расчета обновлена в деле #{id}: {item.ServiceName}.");
            AppendCaseEvent(clientCase, $"Позиция предварительного расчета «{item.ServiceName}» обновлена. Изменил: {User.GetDisplayName()}.");
            await _db.SaveChangesAsync(ct);

            return Ok(MapWorkOrder(workOrder));
        }, ct);
        return (ActionResult)result;
    }

    [HttpDelete("{id:int}/work-order/items/{itemId:int}")]
    public async Task<ActionResult<ClientCaseWorkOrderDto>> DeleteWorkOrderItem(
        int id,
        int itemId,
        CancellationToken ct)
    {
        if (await RequireCasesPermissionAsync(static permission => permission.CanEdit, ct) is { } forbidden)
        {
            return forbidden;
        }

        var (mutation, error) = await BeginWorkOrderMutationAsync(id, ct);
        if (error is not null)
        {
            return error;
        }

        await using var transaction = mutation!;
        var loadResult = await LoadEditableWorkOrderAsync(id, ct, refreshTracking: true);
        if (loadResult.Result is not null)
        {
            return loadResult.Result;
        }

        var (clientCase, workOrder) = loadResult.Value;
        if (IsWorkOrderLockedForEditing(workOrder))
        {
            return BadRequest(new { message = BuildWorkOrderLockedMessage(workOrder.Status) });
        }

        var item = workOrder.Items.FirstOrDefault(entry => entry.Id == itemId);
        if (item is null)
        {
            return NotFound();
        }

        _db.ClientCaseWorkOrderItems.Remove(item);
        workOrder.Items.Remove(item);
        RecalculateWorkOrder(workOrder);
        StampWorkOrderUpdate(workOrder);
        _db.SetAuditReason($"Позиция предварительного расчета удалена из дела #{id}: {item.ServiceName}.");
        AppendCaseEvent(clientCase, $"Позиция предварительного расчета «{item.ServiceName}» удалена. Удалил: {User.GetDisplayName()}.");
        await _db.SaveChangesAsync(ct);
        await transaction.CommitAsync(ct);

        return Ok(MapWorkOrder(workOrder));
    }

    [HttpPost("{id:int}/work-order/create-invoice")]
    public async Task<ActionResult<ClientCaseWorkOrderInvoiceDto>> CreateInvoiceFromWorkOrder(
        int id,
        [FromBody] CreateClientCaseWorkOrderInvoiceRequest? request,
        CancellationToken ct)
    {
        if (await RequireCasesPermissionAsync(static permission => permission.CanEdit, ct) is { } forbidden)
        {
            return forbidden;
        }

        if (await RequireSectionPermissionAsync(RolePermissionCatalog.Accounts, static permission => permission.CanCreate, ct) is { } accountsForbidden)
        {
            return accountsForbidden;
        }

        if (_managedCaseUploads?.Enabled == true)
            return await GenerateManagedFinancialDocumentAsync(id, GeneratedFinancialDocumentKind.Invoice, request, null, null, ct);
        if (await GuardFinancialLegacyAttemptAsync(id, ct) is { } blocked) return blocked;

        var loadResult = await LoadEditableWorkOrderAsync(id, ct);
        if (loadResult.Result is not null)
        {
            return loadResult.Result;
        }

        var (clientCase, workOrder) = loadResult.Value;
        var legacyAdmission = await BeginLegacyFinancialAsync(clientCase, workOrder, GeneratedFinancialDocumentKind.Invoice, ct);
        if (legacyAdmission.Blocked is { } admissionBlocked) return admissionBlocked;
        await using var legacyFinancialTransaction = legacyAdmission.Transaction!;
        if (!WorkOrderHasPositiveTotal(workOrder))
        {
            return BadRequest(new { message = "Добавьте услуги с ненулевой стоимостью перед созданием счета." });
        }
        if (!string.Equals(NormalizeWorkOrderStatus(workOrder.Status), "approved", StringComparison.Ordinal))
        {
            return BadRequest(new { message = "Перед созданием счета согласуйте заказ-наряд." });
        }

        RecalculateWorkOrder(workOrder);
        var statusClock = await ResolveCaseStatusClockAsync(ct);
        var invoiceDate = request?.Date?.Date ?? statusClock.TodayDate;
        var dueDate = request?.DueDate?.Date ?? invoiceDate;
        var number = await BuildWorkOrderInvoiceNumberAsync(id, workOrder.Id, invoiceDate, request?.Number, ct);
        var now = DateTime.UtcNow;
        var invoice = new Invoice
        {
            Number = number,
            Date = invoiceDate,
            CreatedAt = now,
        };
        var payment = new Payment
        {
            Account = number,
            AccountDate = invoiceDate,
            Invoice = invoice,
            Date = dueDate,
            PlannedDate = dueDate,
            Amount = workOrder.TotalAmount,
            PaidAmount = 0m,
            Status = PaymentStatus.Pending,
            InvoiceWorkflowStatus = InvoiceWorkflowStatus.Draft,
            Type = PaymentType.Income,
            DocumentKind = DocumentKind.Invoice,
            Description = NormalizeOptional(request?.Description)
                ?? $"Счет по заказ-наряду «{workOrder.Title}»",
            ClientId = clientCase.ClientId,
            LegalEntityId = clientCase.LegalEntityId,
            ClientCaseId = clientCase.Id,
            ClientCaseReference = NormalizeOptional(clientCase.CaseNumber) ?? clientCase.Title,
            CreatedAt = now,
        };

        payment.InvoiceClientCases.Add(new InvoiceClientCase
        {
            ClientCaseId = clientCase.Id,
        });

        var responsibleIds = workOrder.Items
            .Where(item => item.ExecutorUserId.HasValue)
            .Select(item => item.ExecutorUserId!.Value)
            .Distinct()
            .ToList();
        foreach (var responsibleId in responsibleIds)
        {
            payment.Responsibles.Add(new PaymentResponsible
            {
                UserId = responsibleId,
            });
        }

        var sortOrder = 1;
        foreach (var item in workOrder.Items.OrderBy(item => item.SortOrder).ThenBy(item => item.Id))
        {
            payment.InvoiceLineItems.Add(new InvoiceLineItem
            {
                Name = item.ServiceName,
                Quantity = item.Quantity,
                Unit = "шт",
                Price = item.UnitPrice,
                SortOrder = sortOrder++,
                CreatedAt = now,
            });
        }

        PaymentDomainService.Normalize(payment);
        var sellerCapture = await CaptureNewFinancialSellerAsync(ct);
        CopyCapturedSeller(sellerCapture.Snapshot, payment);
        workOrder.Status = "invoice_created";
        StampWorkOrderUpdate(workOrder);
        _db.SetAuditReason($"По предварительному расчету дела #{id} создан счет №{number}.");
        AppendCaseEvent(clientCase, $"По предварительному расчету «{workOrder.Title}» создан счет №{number} на сумму {workOrder.TotalAmount:0.##} {workOrder.Currency}. Создал: {User.GetDisplayName()}.");

        _db.Payments.Add(payment);
        await _db.SaveChangesAsync(ct);
        if (await GuardLegacyFinancialSourceAsync(id, workOrder.Id, GeneratedFinancialDocumentKind.Invoice, ct) is { } lateBlocked) return lateBlocked;
        await legacyFinancialTransaction.CommitAsync(ct);
        await legacyFinancialTransaction.DisposeAsync();

        var invoiceDocument = await SaveGeneratedCaseDocumentAsync(
            clientCase,
            BuildInvoiceDocumentKey(payment.Id),
            "Счет",
            "Черновик",
            $"case-{id}-invoice-{payment.Id}.html",
            AppendFinancialSellerHtml(BuildWorkOrderInvoiceDocumentHtml(clientCase, workOrder, payment, number, invoiceDate, dueDate), sellerCapture.Seller),
            "Generated",
            $"Сформирован документ счета №{number} из заказ-наряда «{workOrder.Title}».",
            $"Счет №{number} из заказ-наряда «{workOrder.Title}» сохранен в документы дела. Автор: {User.GetDisplayName()}.",
            ct);

        return Created($"/invoices/{payment.Id}", new ClientCaseWorkOrderInvoiceDto
        {
            PaymentId = payment.Id,
            InvoiceEntityId = payment.InvoiceId ?? invoice.Id,
            Number = number,
            Date = invoiceDate,
            DueDate = dueDate,
            Amount = payment.Amount,
            DocumentId = invoiceDocument.Id,
            WorkOrder = MapWorkOrder(workOrder),
        });
    }

    [HttpPost("{id:int}/work-order/create-act")]
    public async Task<ActionResult<ClientCaseWorkOrderActDto>> CreateActFromWorkOrder(
        int id,
        [FromBody] CreateClientCaseWorkOrderActRequest? request,
        CancellationToken ct)
    {
        try { return await CreateAnnualActFromWorkOrderAsync(id, request, ct); }
        catch (ActAnnualNumberExhaustedException failure)
        {
            return UnprocessableEntity(new { message = failure.Message });
        }
        catch (Npgsql.PostgresException failure) when (failure.SqlState is Npgsql.PostgresErrorCodes.LockNotAvailable
            or Npgsql.PostgresErrorCodes.SerializationFailure or Npgsql.PostgresErrorCodes.DeadlockDetected)
        {
            return Conflict(new { message = "Связанные данные сейчас заняты. Повторите ту же попытку создания акта." });
        }
    }

    private async Task<ActionResult<ClientCaseWorkOrderActDto>> CreateAnnualActFromWorkOrderAsync(
        int id, CreateClientCaseWorkOrderActRequest? request, CancellationToken ct)
    {
        if (await RequireCasesPermissionAsync(static permission => permission.CanEdit, ct) is { } forbidden)
        {
            return forbidden;
        }

        if (await RequireSectionPermissionAsync(RolePermissionCatalog.Acts, static permission => permission.CanCreate, ct) is { } actsForbidden)
        {
            return actsForbidden;
        }

        if (!TryReadWorkOrderActKey(out var uploadKey)) return BadRequest(new { message = "Некорректный идентификатор попытки создания акта." });
        var actorId = User.GetUserId();
        if (uploadKey.HasValue && actorId is not > 0) return Unauthorized();
        var commandHash = FinancialRequestHash(id, GeneratedFinancialDocumentKind.Act, null, request, null);
        if (uploadKey.HasValue && await ReplayWorkOrderActAsync(id, uploadKey.Value, commandHash, ct) is { } replay)
            return replay;
        if (_managedCaseUploads?.Enabled == true)
            return await GenerateManagedFinancialDocumentAsync(id, GeneratedFinancialDocumentKind.Act, null, request, null, ct);
        if (await GuardFinancialLegacyAttemptAsync(id, ct) is { } blocked) return blocked;

        var loadResult = await LoadEditableWorkOrderAsync(id, ct);
        if (loadResult.Result is not null)
        {
            return loadResult.Result;
        }

        var (clientCase, workOrder) = loadResult.Value;
        var legacyAdmission = await BeginLegacyFinancialAsync(clientCase, workOrder, GeneratedFinancialDocumentKind.Act, ct);
        if (legacyAdmission.Blocked is { } admissionBlocked) return admissionBlocked;
        await using var legacyFinancialTransaction = legacyAdmission.Transaction!;
        if (uploadKey.HasValue && (await _db.ActCreateReceipts.AsNoTracking()
            .AnyAsync(item => item.ActorUserId == actorId && item.UploadKey == uploadKey, ct)
            || await _db.GeneratedFinancialDocumentAttempts.AsNoTracking()
                .AnyAsync(item => item.ActorId == actorId && item.UploadKey == uploadKey, ct)))
        {
            await legacyFinancialTransaction.DisposeAsync();
            return await ReplayWorkOrderActAsync(id, uploadKey.Value, commandHash, ct) ?? Conflict();
        }
        RecalculateWorkOrder(workOrder);
        if (workOrder.TotalAmount <= 0m || workOrder.Items.Count == 0)
        {
            return BadRequest(new { message = "Добавьте услуги с ненулевой стоимостью перед созданием акта." });
        }

        var workOrderStatus = NormalizeWorkOrderStatus(workOrder.Status);
        if (workOrderStatus is not ("approved" or "invoice_created"))
        {
            return BadRequest(new { message = "Перед созданием акта согласуйте заказ-наряд." });
        }

        var candidateItems = workOrder.Items
            .OrderBy(item => item.SortOrder)
            .ThenBy(item => item.Id)
            .ToList();
        var candidateSourceKeys = candidateItems
            .Select(item => BuildWorkOrderActLineSourceKey(workOrder.Id, item.Id))
            .ToList();
        var usedSourceKeys = await _db.Set<ActLineItem>()
            .AsNoTracking()
            .Where(item => candidateSourceKeys.Contains(item.SourceKey)
                && item.Act.WorkflowStatus != ActWorkflowStatus.Cancelled
                && item.Act.Status != ActStatus.Terminated)
            .Select(item => item.SourceKey)
            .ToListAsync(ct);
        var usedSourceKeySet = usedSourceKeys.ToHashSet(StringComparer.OrdinalIgnoreCase);
        var actItems = candidateItems
            .Where(item => !usedSourceKeySet.Contains(BuildWorkOrderActLineSourceKey(workOrder.Id, item.Id)))
            .ToList();
        if (actItems.Count == 0)
        {
            return BadRequest(new { message = "Все услуги заказ-наряда уже актированы." });
        }

        var statusClock = await ResolveCaseStatusClockAsync(ct);
        var actDate = request?.Date?.Date ?? statusClock.TodayDate;
        var number = await BuildWorkOrderActNumberAsync(id, workOrder.Id, actDate, request?.Number, ct);
        var amount = decimal.Round(actItems.Sum(item => item.Quantity * item.UnitPrice), 2, MidpointRounding.AwayFromZero);
        var now = DateTime.UtcNow;
        var act = new Act
        {
            Number = number,
            Title = NormalizeOptional(request?.Title) ?? $"Акт по заказ-наряду «{workOrder.Title}»",
            Date = actDate,
            Amount = amount,
            CreationMode = ActCreationMode.Manual,
            Status = ActStatus.Created,
            WorkflowStatus = ActWorkflowStatus.Draft,
            ClientId = clientCase.ClientId,
            LegalEntityId = clientCase.LegalEntityId,
            ResponsibleId = actItems.FirstOrDefault(item => item.ExecutorUserId.HasValue)?.ExecutorUserId,
            Comment = NormalizeOptional(request?.Comment)
                ?? await GetWorkOrderReferenceAsync(workOrder.Id, GeneratedFinancialDocumentKind.Act, ct),
            CreatedAt = now,
        };

        var sortOrder = 1;
        foreach (var item in actItems)
        {
            act.LineItems.Add(new ActLineItem
            {
                SourceKey = BuildWorkOrderActLineSourceKey(workOrder.Id, item.Id),
                SourceSortOrder = item.SortOrder,
                Name = item.ServiceName,
                Quantity = item.Quantity,
                Unit = "шт",
                Price = item.UnitPrice,
                SortOrder = sortOrder++,
                CreatedAt = now,
            });
        }

        var sellerCapture = await CaptureNewFinancialSellerAsync(ct);
        CopyCapturedSeller(sellerCapture.Snapshot, act);
        _db.Acts.Add(act);
        _db.SetAuditReason($"По предварительному расчету дела #{id} создан акт №{number}.");
        AppendCaseEvent(clientCase, $"По предварительному расчету «{workOrder.Title}» создан акт №{number} на сумму {amount:0.##} {workOrder.Currency}. Создал: {User.GetDisplayName()}.");
        await _db.SaveChangesAsync(ct);
        if (uploadKey.HasValue)
        {
            _db.ActCreateReceipts.Add(new ActCreateReceipt
            {
                ActorUserId = actorId!.Value,
                UploadKey = uploadKey.Value,
                Operation = "work-order",
                CaseId = id,
                WorkOrderId = workOrder.Id,
                CommandSha256 = commandHash,
                ActId = act.Id,
            });
            await _db.SaveChangesAsync(ct);
        }
        if (await GuardLegacyFinancialSourceAsync(id, workOrder.Id, GeneratedFinancialDocumentKind.Act, ct) is { } lateBlocked) return lateBlocked;
        await legacyFinancialTransaction.CommitAsync(ct);
        await legacyFinancialTransaction.DisposeAsync();

        return await CompleteLegacyWorkOrderActAsync(clientCase, workOrder, act, uploadKey, ct);
    }

    [HttpPost("{id:int}/work-order/create-contract")]
    public async Task<ActionResult<ClientCaseWorkOrderContractDto>> CreateContractFromWorkOrder(
        int id,
        [FromBody] CreateClientCaseWorkOrderContractRequest? request,
        CancellationToken ct)
    {
        if (await RequireCasesPermissionAsync(static permission => permission.CanEdit, ct) is { } forbidden)
        {
            return forbidden;
        }

        if (await RequireSectionPermissionAsync(RolePermissionCatalog.Contracts, static permission => permission.CanCreate, ct) is { } contractsForbidden)
        {
            return contractsForbidden;
        }

        if (_managedCaseUploads?.Enabled == true)
            return await GenerateManagedFinancialDocumentAsync(id, GeneratedFinancialDocumentKind.Contract, null, null, request, ct);
        if (await GuardFinancialLegacyAttemptAsync(id, ct) is { } blocked) return blocked;

        var loadResult = await LoadEditableWorkOrderAsync(id, ct);
        if (loadResult.Result is not null)
        {
            return loadResult.Result;
        }

        var (clientCase, workOrder) = loadResult.Value;
        var legacyAdmission = await BeginLegacyFinancialAsync(clientCase, workOrder, GeneratedFinancialDocumentKind.Contract, ct);
        if (legacyAdmission.Blocked is { } admissionBlocked) return admissionBlocked;
        await using var legacyFinancialTransaction = legacyAdmission.Transaction!;
        RecalculateWorkOrder(workOrder);
        if (workOrder.TotalAmount <= 0m || workOrder.Items.Count == 0)
        {
            return BadRequest(new { message = "Добавьте услуги с ненулевой стоимостью перед созданием договора." });
        }

        var workOrderStatus = NormalizeWorkOrderStatus(workOrder.Status);
        if (workOrderStatus is not ("approved" or "invoice_created"))
        {
            return BadRequest(new { message = "Перед созданием договора согласуйте заказ-наряд." });
        }

        if (!clientCase.ClientId.HasValue && !clientCase.LegalEntityId.HasValue)
        {
            return BadRequest(new { message = "Для создания договора у дела должен быть указан клиент или юридическое лицо." });
        }

        var statusClock = await ResolveCaseStatusClockAsync(ct);
        var contractDate = request?.Date?.Date ?? statusClock.TodayDate;
        var startDate = request?.StartDate?.Date ?? contractDate;
        var number = await BuildWorkOrderContractNumberAsync(id, workOrder.Id, contractDate, request?.Number, ct);
        var items = workOrder.Items
            .OrderBy(item => item.SortOrder)
            .ThenBy(item => item.Id)
            .ToList();
        var description = NormalizeOptional(request?.Description)
            ?? BuildWorkOrderContractDescription(clientCase, workOrder, items,
                await GetWorkOrderReferenceAsync(workOrder.Id, GeneratedFinancialDocumentKind.Contract, ct));
        var now = DateTime.UtcNow;
        var isOpenEnded = request?.IsOpenEnded ?? (request?.ValidUntil is null);
        var contract = new Contract
        {
            Number = number,
            Title = NormalizeOptional(request?.Title) ?? $"Договор по заказ-наряду «{workOrder.Title}»",
            Date = contractDate,
            StartDate = startDate,
            ValidUntil = request?.ValidUntil?.Date,
            Description = description,
            BillingMode = ContractBillingMode.Fixed,
            Status = ContractStatus.Draft,
            IsOpenEnded = isOpenEnded,
            Amount = workOrder.TotalAmount,
            CreatedAt = now,
        };

        if (clientCase.ClientId.HasValue)
        {
            contract.ClientContracts.Add(new ClientContract
            {
                ClientId = clientCase.ClientId.Value,
                Comment = $"Создан из заказ-наряда «{workOrder.Title}» по делу {clientCase.Title}.",
            });
        }

        if (clientCase.LegalEntityId.HasValue)
        {
            contract.LegalEntityContracts.Add(new LegalEntityContract
            {
                LegalEntityId = clientCase.LegalEntityId.Value,
                Comment = $"Создан из заказ-наряда «{workOrder.Title}» по делу {clientCase.Title}.",
            });
        }

        contract.ClientCaseContracts.Add(new ClientCaseContract
        {
            ClientCaseId = clientCase.Id,
        });

        var sellerCapture = await CaptureNewFinancialSellerAsync(ct);
        CopyCapturedSeller(sellerCapture.Snapshot, contract);
        _db.Contracts.Add(contract);
        _db.SetAuditReason($"По предварительному расчету дела #{id} создан договор №{number}.");
        AppendCaseEvent(clientCase, $"По предварительному расчету «{workOrder.Title}» создан договор №{number} на сумму {workOrder.TotalAmount:0.##} {workOrder.Currency}. Создал: {User.GetDisplayName()}.");
        await _db.SaveChangesAsync(ct);
        if (await GuardLegacyFinancialSourceAsync(id, workOrder.Id, GeneratedFinancialDocumentKind.Contract, ct) is { } lateBlocked) return lateBlocked;
        await legacyFinancialTransaction.CommitAsync(ct);
        await legacyFinancialTransaction.DisposeAsync();

        var contractDocument = await SaveGeneratedCaseDocumentAsync(
            clientCase,
            BuildWorkOrderContractDocumentKey(contract.Id),
            "Договор",
            "Черновик",
            $"case-{id}-contract-{contract.Id}.html",
            AppendFinancialSellerHtml(BuildWorkOrderContractDocumentHtml(clientCase, workOrder, contract, items), sellerCapture.Seller),
            "Generated",
            $"Сформирован документ договора №{number} из заказ-наряда «{workOrder.Title}».",
            $"Договор №{number} из заказ-наряда «{workOrder.Title}» сохранен в документы дела. Автор: {User.GetDisplayName()}.",
            ct);

        return Created($"/contracts/{contract.Id}", new ClientCaseWorkOrderContractDto
        {
            ContractId = contract.Id,
            Number = number,
            Date = contractDate,
            StartDate = startDate,
            Amount = contract.Amount,
            DocumentId = contractDocument.Id,
            ClientId = clientCase.ClientId,
            LegalEntityId = clientCase.LegalEntityId,
            WorkOrder = MapWorkOrder(workOrder),
        });
    }

    [HttpPost("{id:int}/work-order/submit-approval")]
    public async Task<ActionResult<ClientCaseWorkOrderDto>> SubmitWorkOrderApproval(
        int id,
        [FromBody] ClientCaseWorkOrderApprovalRequest? request,
        CancellationToken ct)
    {
        if (await RequireCasesPermissionAsync(static permission => permission.CanEdit, ct) is { } forbidden)
        {
            return forbidden;
        }

        var (mutation, error) = await BeginWorkOrderMutationAsync(id, ct);
        if (error is not null)
        {
            return error;
        }

        await using var transaction = mutation!;
        var loadResult = await LoadEditableWorkOrderAsync(id, ct, refreshTracking: true);
        if (loadResult.Result is not null)
        {
            return loadResult.Result;
        }

        var (clientCase, workOrder) = loadResult.Value;
        if (!WorkOrderHasPositiveTotal(workOrder))
        {
            return BadRequest(new { message = "Добавьте услуги с ненулевой стоимостью перед отправкой заказ-наряда на согласование." });
        }

        RecalculateWorkOrder(workOrder);
        var now = DateTime.UtcNow;
        workOrder.Status = "pending_approval";
        workOrder.ApprovalRequestedAt = now;
        workOrder.ApprovalRequestedByUserId = User.GetUserId();
        workOrder.ApprovalRequestedByUserName = User.GetDisplayName();
        workOrder.ApprovalDecisionAt = null;
        workOrder.ApprovalDecisionByUserId = null;
        workOrder.ApprovalDecisionByUserName = string.Empty;
        workOrder.ApprovalComment = Truncate(NormalizeOptional(request?.Comment) ?? string.Empty, 1000);
        StampWorkOrderUpdate(workOrder);
        _db.SetAuditReason($"Заказ-наряд дела #{id} отправлен на согласование.");
        AppendCaseEvent(clientCase, $"Заказ-наряд «{workOrder.Title}» отправлен на согласование. Инициатор: {User.GetDisplayName()}.{FormatOptionalComment(workOrder.ApprovalComment)}");
        await RevokeSupersededExternalWorkOrderApprovalsAsync(workOrder.Id, "Заказ-наряд направлен на внутреннее согласование.", ct);
        await _db.SaveChangesAsync(ct);
        await transaction.CommitAsync(ct);

        return Ok(MapWorkOrder(workOrder));
    }

    [HttpPost("{id:int}/work-order/approve")]
    public async Task<ActionResult<ClientCaseWorkOrderDto>> ApproveWorkOrder(
        int id,
        [FromBody] ClientCaseWorkOrderApprovalRequest? request,
        CancellationToken ct)
    {
        if (await RequireCasesPermissionAsync(static permission => permission.CanEdit, ct) is { } forbidden)
        {
            return forbidden;
        }

        var (mutation, error) = await BeginWorkOrderMutationAsync(id, ct);
        if (error is not null)
        {
            return error;
        }

        await using var transaction = mutation!;
        var loadResult = await LoadEditableWorkOrderAsync(id, ct, refreshTracking: true);
        if (loadResult.Result is not null)
        {
            return loadResult.Result;
        }

        var (clientCase, workOrder) = loadResult.Value;
        if (!string.Equals(NormalizeWorkOrderStatus(workOrder.Status), "pending_approval", StringComparison.Ordinal))
        {
            return BadRequest(new { message = "Согласовать можно только заказ-наряд в статусе «На согласовании»." });
        }

        ApplyWorkOrderApprovalDecision(workOrder, "approved", request?.Comment);
        _db.SetAuditReason($"Заказ-наряд дела #{id} согласован.");
        AppendCaseEvent(clientCase, $"Заказ-наряд «{workOrder.Title}» согласован. Согласующий: {User.GetDisplayName()}.{FormatOptionalComment(workOrder.ApprovalComment)}");
        await RevokeSupersededExternalWorkOrderApprovalsAsync(workOrder.Id, "Заказ-наряд согласован сотрудником CRM.", ct);
        await _db.SaveChangesAsync(ct);
        await transaction.CommitAsync(ct);

        return Ok(MapWorkOrder(workOrder));
    }

    [HttpPost("{id:int}/work-order/request-revision")]
    public async Task<ActionResult<ClientCaseWorkOrderDto>> RequestWorkOrderRevision(
        int id,
        [FromBody] ClientCaseWorkOrderApprovalRequest? request,
        CancellationToken ct)
    {
        if (await RequireCasesPermissionAsync(static permission => permission.CanEdit, ct) is { } forbidden)
        {
            return forbidden;
        }

        var (mutation, error) = await BeginWorkOrderMutationAsync(id, ct);
        if (error is not null)
        {
            return error;
        }

        await using var transaction = mutation!;
        var loadResult = await LoadEditableWorkOrderAsync(id, ct, refreshTracking: true);
        if (loadResult.Result is not null)
        {
            return loadResult.Result;
        }

        var (clientCase, workOrder) = loadResult.Value;
        var currentStatus = NormalizeWorkOrderStatus(workOrder.Status);
        if (currentStatus is not "pending_approval" and not "approved")
        {
            return BadRequest(new { message = "Вернуть на доработку можно только заказ-наряд в статусе «На согласовании» или «Согласован»." });
        }

        ApplyWorkOrderApprovalDecision(workOrder, "revision_required", request?.Comment);
        _db.SetAuditReason($"Заказ-наряд дела #{id} возвращен на доработку.");
        AppendCaseEvent(clientCase, $"Заказ-наряд «{workOrder.Title}» возвращен на доработку. Согласующий: {User.GetDisplayName()}.{FormatOptionalComment(workOrder.ApprovalComment)}");
        await RevokeSupersededExternalWorkOrderApprovalsAsync(workOrder.Id, "Заказ-наряд возвращён на доработку сотрудником CRM.", ct);
        await _db.SaveChangesAsync(ct);
        await transaction.CommitAsync(ct);

        return Ok(MapWorkOrder(workOrder));
    }

    [HttpGet("{id:int}/court-sync/logs")]
    public async Task<ActionResult<IReadOnlyList<ClientCaseCourtSyncLogDto>>> GetCourtSyncLogs(int id, CancellationToken ct)
    {
        if (await RequireCasesPermissionAsync(static permission => permission.CanView, ct) is { } forbidden)
        {
            return forbidden;
        }

        var visibility = await ResolveCasesVisibilityAsync(ct);
        if (visibility is null)
        {
            return Unauthorized();
        }

        var clientCase = await _db.ClientCases
            .ApplyClientCaseVisibility(visibility)
            .AsNoTracking()
            .FirstOrDefaultAsync(item => item.Id == id, ct);
        if (clientCase is null)
        {
            return NotFound();
        }

        var timeZone = await CalendarTimeZoneHelper.ResolveUserTimeZoneAsync(_db, User.GetUserId(), ct);
        var logs = SplitCaseHistory(clientCase.EventHistory)
            .Where(IsCourtSyncHistoryLine)
            .Select((line, index) => MapCourtSyncLog(clientCase.Id, line, index, timeZone))
            .OrderByDescending(item => item.OccurredAt ?? DateTime.MinValue)
            .ThenByDescending(item => item.Id)
            .ToList();

        return Ok(logs);
    }

    [HttpGet("court-sync/health")]
    public async Task<ActionResult<CourtSyncHealthPageDto>> GetCourtSyncHealth(
        [FromQuery] string status = "failed", [FromQuery] int page = 1, CancellationToken ct = default)
    {
        var access = await ResolveCasesAccessAsync(ct);
        if (access?.Permission?.CanEdit != true || !access.Visibility.SeesAll)
        {
            return Forbid();
        }

        var paused = string.Equals(status, "paused", StringComparison.OrdinalIgnoreCase);
        if (!paused && !string.Equals(status, "failed", StringComparison.OrdinalIgnoreCase))
        {
            return BadRequest("Неизвестный статус судебной синхронизации.");
        }

        const int pageSize = 50;
        var currentPage = Math.Clamp(page, 1, 100_000);
        var cutoff = DateTime.UtcNow.AddHours(-24);
        var query = ApplyCourtRegistryFilters(
                _db.ClientCases.AsNoTracking().ApplyClientCaseVisibility(access.Visibility),
                courtOnly: true, courtState: null, courtInstance: null, DateTime.UtcNow)
            .Where(item => item.Status == ClientCaseStatus.Open && item.CourtUrl != string.Empty);
        query = paused
            ? query.Where(item => !item.CourtSyncMonitoringEnabled)
            : query.Where(item => item.CourtSyncMonitoringEnabled
                && item.CourtSyncFailureStartedAt <= cutoff && item.CourtSyncLastError != string.Empty);

        var total = await query.CountAsync(ct);
        var cases = await query
            .OrderBy(item => item.CourtSyncFailureStartedAt ?? DateTime.MaxValue)
            .ThenBy(item => item.Id)
            .Skip((currentPage - 1) * pageSize)
            .Take(pageSize)
            .Select(item => new CourtSyncHealthCaseDto
            {
                CaseId = item.Id,
                Title = item.Title,
                CaseNumber = item.CourtCaseNumber != string.Empty ? item.CourtCaseNumber : item.CaseNumber,
                CourtUrl = item.CourtUrl,
                LastAttemptAt = item.CourtSyncLastAttemptAt,
                LastSuccessAt = item.CourtSyncLastSuccessAt,
                FailureStartedAt = item.CourtSyncFailureStartedAt,
                LastError = item.CourtSyncLastError,
                MonitoringEnabled = item.CourtSyncMonitoringEnabled,
            })
            .ToListAsync(ct);
        foreach (var item in cases)
        {
            item.ProviderName = ResolveCourtSyncJournalProvider(item.CourtUrl).Label;
        }
        return Ok(new CourtSyncHealthPageDto { Items = cases, Total = total, Page = currentPage, PageSize = pageSize });
    }

    [HttpPatch("{id:int}/court-sync/monitoring")]
    public Task<IActionResult> SetCourtSyncMonitoring(
        int id, [FromBody] SetCourtSyncMonitoringRequest request, CancellationToken ct)
        => WithCurrentCourtHealthCaseAsync(id, request.ExpectedCourtUrl, async clientCase =>
        {
            if (request.Enabled && (string.IsNullOrWhiteSpace(clientCase.CourtUrl)
                || ResolveCourtSyncProvider(clientCase.CourtUrl) is null))
            {
                return BadRequest("Для возобновления мониторинга укажите поддерживаемую ссылку на судебный источник.");
            }

            if (clientCase.CourtSyncMonitoringEnabled != request.Enabled)
            {
                clientCase.CourtSyncMonitoringEnabled = request.Enabled;
                if (request.Enabled)
                {
                    clientCase.CourtSyncFailureStartedAt = null;
                    clientCase.CourtSyncLastError = string.Empty;
                }
                AppendCaseEvent(clientCase, request.Enabled
                    ? $"Автоматический мониторинг судебного дела возобновлен. Изменил: {User.GetDisplayName()}."
                    : $"Автоматический мониторинг судебного дела остановлен. Изменил: {User.GetDisplayName()}.");
                _db.SetAuditReason(request.Enabled
                    ? $"Возобновлен судебный мониторинг дела #{id}."
                    : $"Остановлен судебный мониторинг дела #{id}.");
                await _db.SaveChangesAsync(ct);
            }
            return Ok(new { caseId = id, monitoringEnabled = clientCase.CourtSyncMonitoringEnabled });
        }, ct);

    [HttpPatch("{id:int}/court-sync/case-number")]
    public Task<IActionResult> UpdateCourtSyncCaseNumber(
        int id, [FromBody] UpdateCourtSyncCaseNumberRequest request, CancellationToken ct)
        => WithCurrentCourtHealthCaseAsync(id, request.ExpectedCourtUrl, async clientCase =>
        {
            var number = NormalizeHistoryText(request.CourtCaseNumber ?? string.Empty);
            if (string.IsNullOrWhiteSpace(number) || number.Length > 100)
            {
                return BadRequest("Укажите номер судебного дела длиной до 100 символов.");
            }
            if (string.IsNullOrWhiteSpace(clientCase.CourtUrl)) return CourtLinkChanged();
            var sourceUrl = request.CourtUrl is null ? clientCase.CourtUrl : request.CourtUrl.Trim();
            if (string.IsNullOrWhiteSpace(sourceUrl) || sourceUrl.Length > 1000 || ResolveCourtSyncProvider(sourceUrl) is null)
            {
                return BadRequest("Укажите поддерживаемую ссылку на карточку дела в судебном источнике.");
            }

            var previousNumber = clientCase.CourtCaseNumber;
            var previousUrl = clientCase.CourtUrl;
            if (previousNumber != number || previousUrl != sourceUrl)
            {
                var matchingInstance = await _db.ClientCaseCourtInstances
                    .Where(item => item.ClientCaseId == id
                        && item.CourtCaseNumber == previousNumber && item.CourtUrl == previousUrl)
                    .OrderByDescending(item => item.UpdatedAt ?? item.CreatedAt)
                    .FirstOrDefaultAsync(ct);
                clientCase.CourtCaseNumber = number;
                clientCase.CourtUrl = sourceUrl;
                if (matchingInstance is not null)
                {
                    matchingInstance.CourtCaseNumber = number;
                    matchingInstance.CourtUrl = sourceUrl;
                    matchingInstance.UpdatedAt = DateTime.UtcNow;
                    matchingInstance.UpdatedByUserId = User.GetUserId();
                    matchingInstance.UpdatedByUserName = Truncate(User.GetDisplayName(), 256);
                }
                AppendCaseEvent(clientCase, $"Номер судебного дела для синхронизации исправлен: {number}. Изменил: {User.GetDisplayName()}.");
                _db.SetAuditReason($"Исправлен номер судебного дела #{id} для синхронизации.");
                await _db.SaveChangesAsync(ct);
            }
            return Ok(new { caseId = id, courtCaseNumber = clientCase.CourtCaseNumber, courtUrl = clientCase.CourtUrl });
        }, ct);

    private Task<IActionResult> WithCurrentCourtHealthCaseAsync(int id, string? expectedCourtUrl,
        Func<ClientCase, Task<IActionResult>> write, CancellationToken ct)
        => CaseEditTransaction.RunRelatedAsync(_db, User, id, async (clientCase, _) =>
        {
            if (!await HasCurrentCourtCheckActorAsync(ct)) return Unauthorized();
            if (expectedCourtUrl is not null
                && !string.Equals(expectedCourtUrl.Trim(), clientCase.CourtUrl.Trim(), StringComparison.Ordinal))
                return CourtLinkChanged();
            if (clientCase.Status != ClientCaseStatus.Open || !await ApplyCourtRegistryFilters(
                _db.ClientCases.AsNoTracking().Where(item => item.Id == id),
                courtOnly: true, courtState: null, courtInstance: null, DateTime.UtcNow).AnyAsync(ct))
                return NotFound();
            return await write(clientCase);
        }, ct, requireFullVisibility: true);

    public sealed class CourtSyncHealthPageDto
    {
        public IReadOnlyList<CourtSyncHealthCaseDto> Items { get; set; } = [];
        public int Total { get; set; }
        public int Page { get; set; }
        public int PageSize { get; set; }
    }

    public sealed class CourtSyncHealthCaseDto
    {
        public int CaseId { get; set; }
        public string Title { get; set; } = string.Empty;
        public string CaseNumber { get; set; } = string.Empty;
        public string ProviderName { get; set; } = string.Empty;
        public string CourtUrl { get; set; } = string.Empty;
        public DateTime? LastAttemptAt { get; set; }
        public DateTime? LastSuccessAt { get; set; }
        public DateTime? FailureStartedAt { get; set; }
        public string LastError { get; set; } = string.Empty;
        public bool MonitoringEnabled { get; set; }
    }

    public sealed class SetCourtSyncMonitoringRequest
    {
        public string? ExpectedCourtUrl { get; set; }
        public bool Enabled { get; set; }
    }

    public sealed class UpdateCourtSyncCaseNumberRequest
    {
        public string? ExpectedCourtUrl { get; set; }
        public string? CourtCaseNumber { get; set; }
        public string? CourtUrl { get; set; }
    }

    [HttpGet("court-sync/logs")]
    public async Task<ActionResult<IReadOnlyList<ClientCaseCourtSyncJournalEntryDto>>> GetCourtSyncJournal(
        [FromQuery] int take = 50,
        [FromQuery] string? status = null,
        [FromQuery] string? search = null,
        CancellationToken ct = default,
        [FromQuery] string? provider = null,
        [FromQuery] bool? hasError = null,
        [FromQuery] int? maxAgeDays = null,
        [FromQuery] int? minAgeDays = null)
    {
        if (await RequireCasesPermissionAsync(static permission => permission.CanView, ct) is { } forbidden)
        {
            return forbidden;
        }

        var visibility = await ResolveCasesVisibilityAsync(ct);
        if (visibility is null)
        {
            return Unauthorized();
        }

        var limit = Math.Clamp(take, 1, 200);
        var statusFilter = NormalizeOptional(status);
        var searchFilter = NormalizeOptional(search);
        var providerFilter = NormalizeOptional(provider);
        var normalizedMaxAgeDays = maxAgeDays.HasValue ? Math.Clamp(maxAgeDays.Value, 0, 3650) : (int?)null;
        var normalizedMinAgeDays = minAgeDays.HasValue ? Math.Clamp(minAgeDays.Value, 0, 3650) : (int?)null;
        var utcNow = DateTime.UtcNow;

        var caseQuery = _db.ClientCases
            .ApplyClientCaseVisibility(visibility)
            .AsNoTracking()
            .Where(item => item.EventHistory != null && item.EventHistory != string.Empty);

        if (!string.IsNullOrWhiteSpace(searchFilter))
        {
            var normalizedSearch = searchFilter.ToLower();
            caseQuery = caseQuery.Where(item =>
                item.Title.ToLower().Contains(normalizedSearch)
                || item.CaseNumber.ToLower().Contains(normalizedSearch)
                || item.CourtName.ToLower().Contains(normalizedSearch)
                || item.CourtCaseNumber.ToLower().Contains(normalizedSearch)
                || item.JudicialUid.ToLower().Contains(normalizedSearch)
                || item.CourtUrl.ToLower().Contains(normalizedSearch)
                || item.EventHistory.ToLower().Contains(normalizedSearch)
                || (item.Client != null && item.Client.Name.ToLower().Contains(normalizedSearch))
                || (item.LegalEntity != null
                    && ((item.LegalEntity.ShortName != null && item.LegalEntity.ShortName.ToLower().Contains(normalizedSearch))
                        || (item.LegalEntity.FullName != null && item.LegalEntity.FullName.ToLower().Contains(normalizedSearch)))));
        }

        if (string.Equals(statusFilter, "external-sync-error", StringComparison.OrdinalIgnoreCase)
            || hasError == true)
        {
            caseQuery = caseQuery.Where(item => item.EventHistory.Contains("не выполнена"));
        }
        else if (string.Equals(statusFilter, "manual-check-recorded", StringComparison.OrdinalIgnoreCase))
        {
            caseQuery = caseQuery.Where(item => item.EventHistory.Contains("зафиксирована"));
        }

        var caseRows = await caseQuery
            .OrderByDescending(item => item.Id)
            .Take(5000)
            .Select(item => new CourtSyncJournalCaseRow(
                item.Id,
                item.Title,
                item.CaseNumber,
                item.Client != null
                    ? item.Client.Name
                    : item.LegalEntity != null
                        ? ((item.LegalEntity.ShortName != null && item.LegalEntity.ShortName != string.Empty)
                            ? item.LegalEntity.ShortName
                            : item.LegalEntity.FullName ?? string.Empty)
                        : string.Empty,
                item.CourtName,
                item.CourtCaseNumber,
                item.CourtUrl,
                item.EventHistory))
            .ToListAsync(ct);

        var timeZone = await CalendarTimeZoneHelper.ResolveUserTimeZoneAsync(_db, User.GetUserId(), ct);
        var entries = caseRows
            .SelectMany(row =>
            {
                var providerInfo = ResolveCourtSyncJournalProvider(row.CourtUrl);
                return SplitCaseHistory(row.EventHistory)
                    .Select((line, index) => new { row, line, index })
                    .Where(item => IsCourtSyncHistoryLine(item.line))
                    .Select(item => MapCourtSyncJournalEntry(item.row, item.line, item.index, timeZone, providerInfo, utcNow));
            })
            .Where(item => string.IsNullOrWhiteSpace(statusFilter) || string.Equals(item.Status, statusFilter, StringComparison.OrdinalIgnoreCase))
            .Where(item => string.IsNullOrWhiteSpace(searchFilter) || CourtSyncJournalEntryMatches(item, searchFilter))
            .Where(item => string.IsNullOrWhiteSpace(providerFilter) || string.Equals(item.ProviderKey, providerFilter, StringComparison.OrdinalIgnoreCase))
            .Where(item => !hasError.HasValue || item.HasError == hasError.Value)
            .Where(item => !normalizedMaxAgeDays.HasValue
                || (item.OccurredAt.HasValue && item.OccurredAt.Value >= utcNow.AddDays(-normalizedMaxAgeDays.Value)))
            .Where(item => !normalizedMinAgeDays.HasValue
                || (item.OccurredAt.HasValue && item.OccurredAt.Value < utcNow.AddDays(-normalizedMinAgeDays.Value)))
            .OrderByDescending(item => item.OccurredAt ?? DateTime.MinValue)
            .ThenByDescending(item => item.ClientCaseId)
            .ThenByDescending(item => item.LogId)
            .Take(limit)
            .ToList();

        return Ok(entries);
    }

    [HttpGet("court-sync/settings")]
    public async Task<ActionResult<ClientCaseCourtSyncSettingsDto>> GetCourtSyncSettings(CancellationToken ct)
    {
        if (await RequireCasesPermissionAsync(static permission => permission.CanView, ct) is { } forbidden)
        {
            return forbidden;
        }

        return Ok(await ResolveCourtSyncSettingsAsync(ct));
    }

    [HttpGet("court-sync/providers")]
    public async Task<ActionResult<IReadOnlyList<ClientCaseCourtSyncProviderDto>>> GetCourtSyncProviders(CancellationToken ct)
    {
        if (await RequireCasesPermissionAsync(static permission => permission.CanView, ct) is { } forbidden)
        {
            return forbidden;
        }

        var externalCourtSyncEnabled = _featureFlags?.CurrentValue.Legal.ExternalCourtSync ?? false;
        var providers = _courtSyncProviderRegistry?.GetProviders()
            ?? CourtSyncProviderRegistry.GetDefaultDescriptors(externalCourtSyncEnabled);

        return Ok(providers
            .Select(static provider => new ClientCaseCourtSyncProviderDto
            {
                Key = provider.Key,
                Label = provider.Label,
                SourceType = provider.SourceType,
                SchemaVersion = provider.SchemaVersion,
                Capabilities = provider.Capabilities,
                Status = provider.Status,
                IsAvailable = provider.IsAvailable,
                FeatureFlagEnabled = provider.FeatureFlagEnabled,
                SupportsManualRun = provider.SupportsManualRun,
                SupportsBackgroundSync = provider.SupportsBackgroundSync,
                SupportedHosts = provider.SupportedHosts,
                Message = provider.Message,
            })
            .ToList());
    }

    [HttpPost("{id:int}/court-sync/search")]
    public async Task<ActionResult<IReadOnlyList<ClientCaseCourtSyncSearchResultDto>>> SearchCourtSyncCases(
        int id,
        [FromBody] ClientCaseCourtSyncSearchRequest? request,
        CancellationToken ct)
    {
        var normalizedInstance = NormalizeCourtInstance(request?.Instance);
        // The case summary may still describe a different court. Later instances
        // use only the selected site's search fields, never the first court's number.
        var laterInstance = normalizedInstance != "first";
        CourtSyncCaseSearchRequest ResolveSearch(ClientCase clientCase) => new(
            NormalizeOptional(request?.SourceUrl) ?? (laterInstance ? null : NormalizeOptional(clientCase.CourtUrl)),
            NormalizeOptional(request?.CourtCaseNumber) ?? (laterInstance ? null : NormalizeOptional(clientCase.CourtCaseNumber)),
            NormalizeOptional(request?.JudicialUid),
            NormalizeOptional(request?.CourtName) ?? (laterInstance ? null : NormalizeOptional(clientCase.CourtName)),
            NormalizeOptional(request?.PartyName),
            normalizedInstance);

        Task<ClientCaseCourtInstance?> ReadInstanceAsync() => _db.ClientCaseCourtInstances.AsNoTracking()
            .FirstOrDefaultAsync(item => item.ClientCaseId == id && item.Instance == normalizedInstance, ct);

        // Reuse the current-actor and case locks only for the short reads.
        // The external provider must never run inside a database transaction.
        Task<IActionResult> ReadCurrentAsync(Func<ClientCase, Task<IActionResult>> read)
            => CaseEditTransaction.RunAsync(_db, User, id, async (clientCase, _) =>
            {
                if (!AuthSessionClaims.TryGetTokenVersion(User, out var tokenVersion)
                    || !await _db.Users.AsNoTracking().AnyAsync(user => user.Id == User.GetUserId()
                        && user.AuthTokenVersion == tokenVersion, ct)) return Unauthorized();
                return await read(clientCase);
            }, ct);

        CourtBindingInstanceState? expectedInstance = null;
        var admission = await ReadCurrentAsync(async clientCase =>
        {
            if (laterInstance) expectedInstance = CourtBindingInstanceState.Capture(await ReadInstanceAsync());
            return Ok(ResolveSearch(clientCase));
        });
        if (admission is not OkObjectResult { Value: CourtSyncCaseSearchRequest search }) return (ActionResult)admission;
        if (search.SourceUrl is null)
            return BadRequest(new { message = "Укажите ссылку на судебную карточку или страницу поиска суда." });

        var provider = ResolveCourtSyncProvider(search.SourceUrl);
        if (provider is null)
            return BadRequest(new { message = "Для указанного источника пока нет активного провайдера судебной синхронизации." });
        if (provider is not ICourtSyncCaseSearchProvider searchProvider)
            return BadRequest(new { message = "Выбранный судебный источник не поддерживает поиск карточек." });

        IReadOnlyList<CourtSyncCaseSearchResult>? results = null;
        string? sourceError = null;
        try
        {
            results = await searchProvider.SearchCasesAsync(search, ct);
        }
        catch (SudrfCourtSyncException ex)
        {
            sourceError = ex.Message;
        }
        ct.ThrowIfCancellationRequested();

        var response = await ReadCurrentAsync(async clientCase =>
        {
            if (ResolveSearch(clientCase) != search)
                return Conflict(new { message = "Судебные данные дела изменились во время поиска. Повторите поиск с актуальными данными." });
            var currentCourtInstance = await ReadInstanceAsync();
            if (laterInstance && CourtBindingInstanceState.Capture(currentCourtInstance) != expectedInstance)
                return Conflict(new { message = "Сведения судебной инстанции изменились. Обновите дело и повторите поиск." });
            if (sourceError is not null) return BadRequest(new { message = sourceError });
            // A manually chosen receiving court uses the same isolated binding as
            // an automatically discovered link, including when suggestions are off.
            if (normalizedInstance is "appeal" or "cassation" && string.IsNullOrWhiteSpace(currentCourtInstance?.CourtUrl)
                && provider is SudrfCourtSyncProvider && results is [var candidate]
                && SudrfCourtSyncService.NormalizeUid(search.JudicialUid) is { } uid
                && SudrfCourtSyncService.NormalizeUid(candidate.JudicialUid) == uid)
            {
                var relationship = await ReadRelationshipAsync(clientCase, normalizedInstance, ct);
                var previousUrl = relationship.Previous?.SourceUrl;
                if (relationship.HasSource(previousUrl, uid) && ResolveCourtSyncProvider(previousUrl) is SudrfCourtSyncProvider)
                {
                    if (!CanFillRelatedCourt(relationship.Target, uid, candidate.CaseNumber, candidate.CourtName))
                        return SeparateCourtBindingRequired();
                    if (!SudrfCourtSyncService.CanSyncRelated(clientCase.CourtUrl, uid, normalizedInstance,
                        candidate.SourceUrl, candidate.JudicialUid, candidate.CaseNumber) || candidate.SourceUrl == previousUrl)
                        return Conflict(new { message = "Суд не подтвердил отдельную карточку указанной инстанции." });
                    return Ok(new List<ClientCaseCourtSyncSearchResultDto>
                        { MapCourtSyncSearchResult(clientCase, currentCourtInstance, candidate, previousUrl) });
                }
            }
            if (provider is SudrfCourtSyncProvider && results is [var other]
                && RequiresSeparateCourtBinding(clientCase, normalizedInstance, other.SourceUrl)
                && !IsSavedRelatedCourt(clientCase, currentCourtInstance, other.SourceUrl))
                return SeparateCourtBindingRequired();
            return Ok(results!.Select(item => MapCourtSyncSearchResult(clientCase, currentCourtInstance, item)).ToList());
        });
        if (response is OkObjectResult { Value: List<ClientCaseCourtSyncSearchResultDto> previews }
            && results is [{ HigherCourt: not null } source] && previews.Count == 1
            && provider is SudrfCourtSyncProvider sudrf)
            return await SuggestHigherCourtAsync(id, search, source, previews[0], sudrf, ct);
        return (ActionResult)response;
    }

    [HttpPost("{id:int}/court-sync/detach")]
    public async Task<ActionResult<ClientCaseCourtSyncDetachResultDto>> DetachCourtSyncCase(
        int id, [FromBody] ClientCaseCourtSyncDetachRequest? request, CancellationToken ct = default)
    {
        var result = await WithCurrentCourtWriteAsync(id, async clientCase =>
        {
            if (request?.ExpectedCaseUrl is null)
                return BadRequest(new { message = "Укажите текущую ссылку дела." });
            var caseOnly = request.InstanceId is null && request.InstanceType is null && request.ExpectedInstanceUrl is null;
            if (caseOnly ? string.IsNullOrWhiteSpace(request.ExpectedCaseUrl)
                : request.InstanceId is not > 0 || !CourtInstanceOrder.Contains(request.InstanceType, StringComparer.Ordinal)
                    || string.IsNullOrWhiteSpace(request.ExpectedInstanceUrl))
                return BadRequest(new { message = "Укажите сохранённую ссылку и цель открепления." });

            var currentUrl = clientCase.CourtUrl.Trim();
            if (!string.Equals(currentUrl, request.ExpectedCaseUrl.Trim(), StringComparison.Ordinal))
                return CourtLinkChanged();

            var actorName = User.GetDisplayName();
            ClientCaseCourtInstance? instance = null;
            if (!caseOnly)
            {
                instance = await LoadCourtBindingInstanceAsync(id, request.InstanceType!, ct);
                if (instance is null || instance.Id != request.InstanceId
                    || !string.Equals(instance.CourtUrl.Trim(), request.ExpectedInstanceUrl!.Trim(), StringComparison.Ordinal))
                    return CourtLinkChanged();
            }

            var detachCase = instance is null || string.Equals(instance.CourtUrl.Trim(), currentUrl, StringComparison.Ordinal);
            if (instance is not null)
            {
                instance.CourtUrl = string.Empty;
                instance.UpdatedAt = DateTime.UtcNow;
                instance.UpdatedByUserId = User.GetUserId();
                instance.UpdatedByUserName = Truncate(actorName, 256);
            }
            if (detachCase)
            {
                clientCase.CourtUrl = string.Empty;
                clientCase.CourtSyncMonitoringEnabled = false;
                // These fields describe the active source. Its historical checks stay in the log.
                clientCase.CourtSyncLastAttemptAt = null;
                clientCase.CourtSyncLastSuccessAt = null;
                clientCase.CourtSyncFailureStartedAt = null;
                clientCase.CourtSyncLastError = string.Empty;
            }
            var target = instance is null ? "от дела"
                : $"{(detachCase ? "от дела и " : "")}от инстанции «{ResolveCourtInstanceLabel(instance.Instance)}»";
            var reason = $"Судебный источник откреплён {target}. "
                + (detachCase ? "Мониторинг дела отключён." : "Источник дела не изменён.");
            AppendCaseEvent(clientCase, $"{reason} Инициатор: {actorName}.");
            _db.SetAuditReason(reason);
            await _db.SaveChangesAsync(ct);
            return Ok(new ClientCaseCourtSyncDetachResultDto(id, instance?.Id, detachCase,
                instance is not null, clientCase.CourtSyncMonitoringEnabled));
        }, ct);
        return (ActionResult)result;
    }

    [HttpPost("{id:int}/court-sync/bind")]
    public async Task<ActionResult<ClientCaseCourtSyncBindingDto>> BindCourtSyncCase(
        int id,
        [FromBody] ClientCaseCourtSyncBindRequest? request,
        CancellationToken ct)
    {
        if (!await HasCurrentCourtCheckActorAsync(ct)) return Unauthorized();
        if (request?.RelatedSourceUrl is not null)
            return await SyncRelatedCourtAsync(id, request.Instance, request, ct);
        var normalizedInstance = NormalizeCourtInstance(request?.Instance);
        var admission = await CaseEditTransaction.RunAsync(_db, User, id, async (currentCase, _) =>
        {
            if (!await HasCurrentCourtCheckActorAsync(ct)) return Unauthorized();
            var currentInstance = await LoadCourtBindingInstanceAsync(id, normalizedInstance, ct);
            return Ok(new CourtBindingPlan(currentCase, currentInstance));
        }, ct);
        if (admission is not OkObjectResult { Value: CourtBindingPlan expected }) return (ActionResult)admission;
        var clientCase = expected.Case;
        var courtInstance = expected.Instance;
        var sourceUrl = NormalizeOptional(request?.SourceUrl);
        if (sourceUrl is null)
            return BadRequest(new { message = "Выберите судебную карточку или укажите ссылку на источник." });
        var provider = ResolveCourtSyncProvider(sourceUrl);
        if (provider is null)
            return BadRequest(new { message = "Для указанного источника пока нет активного провайдера судебной синхронизации." });
        if (provider is not ICourtSyncCaseReader caseReader)
            return BadRequest(new { message = "Выбранный судебный источник не поддерживает чтение карточки дела." });
        if (request?.RelatedDraft is not null || request?.ExpectedRelatedInstanceId is not null)
            return BadRequest(new { message = "Сохранить реквизиты можно только при подтверждении отдельной инстанции." });
        if (provider is SudrfCourtSyncProvider && IsSavedRelatedCourt(clientCase, courtInstance, sourceUrl))
            return Conflict(new { message = "Эта инстанция уже привязана отдельно. Для обновления нажмите «Проверить источник»." });
        if (provider is SudrfCourtSyncProvider && RequiresSeparateCourtBinding(clientCase, normalizedInstance, sourceUrl))
            return SeparateCourtBindingRequired();
        var previewDifferences = BuildCourtSyncPreviewDifferences(clientCase, courtInstance, request?.CourtName,
            NormalizeOptional(request?.CourtCaseNumber) ?? NormalizeOptional(request?.JudicialUid), request?.JudgeName, sourceUrl);
        if (previewDifferences.Any(static item => item.Kind == "replace") && request?.ConfirmDifferences != true)
            return Conflict(new
            {
                message = "Найденная судебная карточка отличается от уже заполненных данных дела. Проверьте изменения и подтвердите замену.",
                requiresConfirmation = true,
                differences = previewDifferences,
            });

        var actorUserId = User.GetUserId();
        var actorName = User.GetDisplayName();
        var now = DateTime.UtcNow;
        var courtName = Truncate(NormalizeOptional(request?.CourtName) ?? NormalizeOptional(clientCase.CourtName) ?? string.Empty, 200);
        var courtCaseNumber = Truncate(NormalizeOptional(request?.CourtCaseNumber) ?? NormalizeOptional(request?.JudicialUid)
            ?? NormalizeOptional(clientCase.CourtCaseNumber) ?? string.Empty, 100);
        var judicialUid = NormalizeOptional(request?.JudicialUid);
        var expectedEvents = await ReadCourtEventRevisionsAsync(id, ct);
        SudrfCourtCaseData? courtData = null;
        string? syncError = null;
        try
        {
            // The proposed binding stays outside EF while the external reader waits.
            courtData = await caseReader.ReadCaseAsync(new CourtSyncCaseBinding(Truncate(sourceUrl, 1000), courtCaseNumber, judicialUid, normalizedInstance), ct);
        }
        catch (SudrfCourtSyncException ex) { syncError = ex.Message; }
        ct.ThrowIfCancellationRequested();
        var manualInstance = courtData?.Instance == "unknown";
        if (manualInstance || request?.ConfirmedInstance is not null)
        {
            if (courtData is null)
                return Conflict(new { message = "Не удалось повторно проверить судебную карточку. Повторите поиск перед привязкой." });
            if (request is null || request.Instance != normalizedInstance || request.ConfirmedInstance != normalizedInstance
                || !string.Equals(sourceUrl, courtData.SourceUrl, StringComparison.Ordinal)
                || NormalizeOptional(request.CourtCaseNumber) != NormalizeOptional(courtData.CaseNumber)
                || judicialUid != NormalizeOptional(courtData.JudicialUid))
                return Conflict(new { message = "Карточка изменилась или инстанция не подтверждена. Повторите поиск и подтвердите выбор для этой карточки." });
        }
        if (manualInstance && courtData is not null)
        {
            // Never mutate the shared provider cache when applying a user's choice.
            courtData = courtData with { Instance = normalizedInstance, HigherCourt = null };
        }
        if (courtData is not null && provider.Key == "sudrf"
            && NormalizeCourtInstance(courtData.Instance) != normalizedInstance)
        {
            return Conflict(new { message = "Ссылка ведёт на карточку другой судебной инстанции. Выберите соответствующую инстанцию перед привязкой." });
        }
        if (courtData is not null && judicialUid is not null && !string.IsNullOrWhiteSpace(courtData.JudicialUid)
            && !SameNormalizedCourtSyncText(judicialUid, courtData.JudicialUid))
        {
            return Conflict(new { message = "УИД найденной судебной карточки отличается от УИД дела. Проверьте ссылку перед привязкой." });
        }
        var externalIdSuffix = judicialUid is null ? string.Empty : $" Внешний идентификатор: {Truncate(judicialUid, 120)}.";
        var bindingMessage = $"Привязана судебная карточка «{ResolveCourtInstanceLabel(normalizedInstance)}» через {provider.Label}. Суд: {FormatCaseTextValue(courtName)}; № в суде: {FormatCaseTextValue(courtCaseNumber)}.{externalIdSuffix}";
        var accepted = await WithCurrentCourtCheckAsync(id, expected.Source, async currentCase =>
        {
            if (CourtSyncCaseState.Capture(currentCase) != expected.Fields
                || !await HaveCurrentCourtEventsAsync(id, expectedEvents, ct, primaryUrl: courtData?.SourceUrl ?? sourceUrl))
                return Conflict(new { message = "Судебные сведения дела изменились во время ожидания. Обновите дело перед повторной привязкой." });
            var currentInstance = await LoadCourtBindingInstanceAsync(id, normalizedInstance, ct);
            if (CourtBindingInstanceState.Capture(currentInstance) != expected.InstanceState)
                return Conflict(new { message = "Сведения судебной инстанции изменились. Обновите дело и подтвердите актуальную привязку." });
            var bindingUrl = Truncate(sourceUrl, 1000);
            var resolvedUrl = NormalizeOptional(courtData?.SourceUrl) ?? bindingUrl;
            if (await _db.ClientCaseCourtInstances.AnyAsync(row => row.ClientCaseId == id
                && row.Instance != normalizedInstance && (row.CourtUrl == bindingUrl || row.CourtUrl == resolvedUrl), ct))
                return Conflict(new { message = "Эта ссылка уже сохранена у другой инстанции. Проверьте привязку." });
            currentCase.CourtName = courtName;
            currentCase.CourtCaseNumber = courtCaseNumber;
            if (judicialUid is not null) currentCase.JudicialUid = Truncate(judicialUid, 120);
            currentCase.CourtUrl = bindingUrl;
            if (currentInstance is null)
            {
                currentInstance = new ClientCaseCourtInstance
                {
                    ClientCaseId = id,
                    Instance = normalizedInstance,
                    CreatedAt = now,
                    CreatedByUserId = actorUserId,
                    CreatedByUserName = Truncate(actorName, 256),
                };
                _db.ClientCaseCourtInstances.Add(currentInstance);
            }
            currentInstance.CourtName = courtName;
            currentInstance.CourtCaseNumber = courtCaseNumber;
            if (judicialUid is not null) currentInstance.JudicialUid = Truncate(judicialUid, 120);
            currentInstance.CourtUrl = currentCase.CourtUrl;
            currentInstance.UpdatedAt = now;
            currentInstance.UpdatedByUserId = actorUserId;
            currentInstance.UpdatedByUserName = Truncate(actorName, 256);
            _db.SetAuditReason($"Привязана судебная карточка дела через {provider.Label}.");
            CourtSyncPrepared? prepared = null;
            if (courtData is not null)
            {
                AppendCaseEvent(currentCase, $"{bindingMessage} Автор: {actorName}.");
                var sourceTimeZone = await ResolveCourtSyncSourceTimeZoneAsync(currentCase, ct);
                prepared = await PrepareSudrfCourtSyncAsync(currentCase, courtData, sourceTimeZone, actorName, now, ct, queuePublicationChanges: true);
                prepared.Changes!.BindingInstance = CourtBindingInstanceState.Capture(currentInstance);
            }
            else
            {
                MarkCourtSyncFailure(currentCase, now, syncError!);
                AppendCaseEvent(currentCase, $"{bindingMessage} Автоматическая синхронизация после привязки не выполнена: {syncError} Автор: {actorName}.");
                await _db.SaveChangesAsync(ct);
                await LoadCourtBindingComplaintsAsync(currentInstance, ct);
            }
            return Ok(new CourtBindingAccepted(new CourtBindingPlan(currentCase, currentInstance), prepared));
        }, ct);
        if (accepted is not OkObjectResult { Value: CourtBindingAccepted acceptedBinding }) return (ActionResult)accepted;
        clientCase = acceptedBinding.Binding.Case;
        courtInstance = acceptedBinding.Binding.Instance!;
        CourtSyncApplyResult? syncResult = null;
        string syncMessage;
        if (acceptedBinding.Sync is { } acceptedSync)
        {
            try { syncResult = await acceptedSync.CompleteAsync(); }
            catch (CourtPublicationRejectedException denied) { return denied.Result; }
            syncMessage = !syncResult.Value.HasChanges ? "Судебный источник проверен: новых изменений не найдено."
                : $"Судебный источник обновлен: {FormatCourtSyncResult(syncResult.Value)}";
            var completed = await WithCurrentCourtPublicationAsync(id, acceptedSync.Changes!, async currentCase =>
            {
                var invalid = await ApplyCourtPublicationChangesAsync(id, acceptedSync.Changes!, ct);
                if (invalid is not null) return invalid;
                clientCase = currentCase;
                courtInstance = (await LoadCourtBindingInstanceAsync(id, normalizedInstance, ct))!;
                await LoadCourtBindingComplaintsAsync(courtInstance, ct);
                MarkCourtSyncSuccess(currentCase, now);
                AppendCaseEvent(currentCase, $"{syncMessage} Инициатор: {actorName}.");
                _db.SetAuditReason($"Привязана судебная карточка дела через {provider.Label}.");
                await _db.SaveChangesAsync(ct);
                return Ok(BuildResponse());
            }, ct);
            if (completed is OkObjectResult && syncResult.Value.HasChanges)
                await _realtimePublisher.PublishTaskJournalChangedAsync(ct);
            return (ActionResult)completed;
        }
        syncMessage = $"Автоматическая синхронизация после привязки не выполнена: {syncError}";
        await NotifyCourtSyncFailedForCaseAsync(clientCase, provider.Label, syncMessage, actorUserId, actorName, ct);
        return Ok(BuildResponse());

        ClientCaseCourtSyncBindingDto BuildResponse() => new()
        {
            ClientCaseId = clientCase.Id,
            Instance = courtInstance!.Instance,
            ProviderKey = provider.Key,
            SourceType = provider.SourceType,
            CourtName = clientCase.CourtName,
            CourtCaseNumber = clientCase.CourtCaseNumber,
            CourtUrl = clientCase.CourtUrl,
            JudicialUid = clientCase.JudicialUid,
            Message = syncResult.HasValue
                ? $"Судебная карточка привязана к делу. {syncMessage}"
                : $"Судебная карточка привязана к делу, но синхронизация не выполнена: {syncError}",
            SyncedFromExternalSource = syncResult.HasValue,
            UpdatedFields = syncResult?.ChangedFields ?? [],
            CreatedCourtEvents = syncResult?.CreatedCourtEvents ?? 0,
            UpdatedCourtEvents = syncResult?.UpdatedCourtEvents ?? 0,
            CreatedCourtParties = syncResult?.CreatedCourtParties ?? 0,
            CreatedCourtActDocuments = syncResult?.CreatedCourtActDocuments ?? 0,
            PendingCourtActDocuments = syncResult?.PendingCourtActDocuments ?? 0,
            CreatedProceduralDeadlines = syncResult?.CreatedProceduralDeadlines ?? 0,
            NewItems = syncResult?.NewItems ?? [],
            ChangedItems = syncResult?.ChangedItems ?? [],
            RemovedItems = syncResult?.RemovedItems ?? [],
            ConflictItems = syncResult?.ConflictItems ?? [],
            SyncError = syncError ?? string.Empty,
            CourtInstance = MapCourtInstance(courtInstance!),
        };
    }

    [HttpPut("court-sync/settings")]
    public async Task<ActionResult<ClientCaseCourtSyncSettingsDto>> UpdateCourtSyncSettings(
        UpdateClientCaseCourtSyncSettingsRequest request,
        CancellationToken ct)
    {
        if (await RequireCasesPermissionAsync(static permission => permission.CanEdit, ct) is { } forbidden)
        {
            return forbidden;
        }

        var intervalMinutes = ClientCaseCourtSyncSchedulerService.NormalizeIntervalMinutes(
            request.IntervalMinutes ?? ClientCaseCourtSyncSchedulerService.DefaultIntervalMinutes);
        var batchSize = ClientCaseCourtSyncSchedulerService.NormalizeBatchSize(
            request.BatchSize ?? ClientCaseCourtSyncSchedulerService.DefaultBatchSize);
        var now = DateTime.UtcNow;

        await UpsertSystemSettingAsync(ClientCaseCourtSyncSchedulerService.EnabledSettingKey, request.IsEnabled ? "true" : "false", now, ct);
        await UpsertSystemSettingAsync(ClientCaseCourtSyncSchedulerService.IntervalMinutesSettingKey, intervalMinutes.ToString(CultureInfo.InvariantCulture), now, ct);
        await UpsertSystemSettingAsync(ClientCaseCourtSyncSchedulerService.BatchSizeSettingKey, batchSize.ToString(CultureInfo.InvariantCulture), now, ct);
        await _db.SaveChangesAsync(ct);

        return Ok(await ResolveCourtSyncSettingsAsync(ct));
    }

    [HttpPost("{id:int}/court-sync/run")]
    public async Task<ActionResult<ClientCaseCourtSyncRunDto>> RunCourtSync(
        int id,
        [FromBody(EmptyBodyBehavior = EmptyBodyBehavior.Allow)] ClientCaseCourtSyncRunRequest? request,
        CancellationToken ct)
    {
        if (!await HasCurrentCourtCheckActorAsync(ct)) return Unauthorized();
        if (request?.Instance is not null && !request.ManualOnly)
            return await SyncRelatedCourtAsync(id, request.Instance, null, ct);
        if (await RequireCasesPermissionAsync(static permission => permission.CanView && permission.CanEdit, ct) is { } forbidden)
        {
            return forbidden;
        }

        var visibility = await ResolveCasesVisibilityAsync(ct);
        if (visibility is null)
        {
            return Unauthorized();
        }

        var clientCase = await _db.ClientCases
            .AsNoTracking()
            .ApplyClientCaseVisibility(visibility)
            .FirstOrDefaultAsync(item => item.Id == id, ct);
        if (clientCase is null)
        {
            return NotFound();
        }

        if (User.Identity?.AuthenticationType == "CourtSyncScheduler" && !IsScheduledCourtCheckAllowed(clientCase))
            return Conflict(new { message = "Дело больше не участвует в фоновой проверке." });

        var expectedSource = CourtCheckSource.Capture(clientCase);
        var expectedCourtFields = CourtSyncCaseState.Capture(clientCase);
        var actorName = User.GetDisplayName();
        var checkedAt = DateTime.UtcNow;
        var hasCourtBinding = HasCaseCourtSourceBinding(clientCase);
        var manualOnly = request?.ManualOnly == true;
        var manualComment = NormalizeOptional(request?.Comment);
        manualComment = manualComment is null ? string.Empty : Truncate(NormalizeHistoryText(manualComment), 1000);
        manualComment = manualComment.TrimEnd('.', ';', ' ');
        var manualCommentSuffix = string.IsNullOrWhiteSpace(manualComment)
            ? string.Empty
            : $" Комментарий: {manualComment}.";
        if (!hasCourtBinding && !manualOnly)
            return await RecordCourtCheckAsync(id, expectedSource, checkedAt, actorName, manualOnly, manualCommentSuffix, ct);

        var courtSyncProvider = manualOnly ? null : ResolveCourtSyncProvider(clientCase.CourtUrl);
        if (courtSyncProvider is ICourtSyncCaseReader caseReader && !string.IsNullOrWhiteSpace(clientCase.CourtUrl))
        {
            var expectedEvents = await ReadCourtEventRevisionsAsync(id, ct);
            SudrfCourtCaseData courtData;
            try
            {
                courtData = await caseReader.ReadCaseAsync(
                    new CourtSyncCaseBinding(clientCase.CourtUrl, clientCase.CourtCaseNumber, clientCase.JudicialUid), ct);
            }
            catch (SudrfCourtSyncException ex)
            {
                return await RecordCourtCheckAsync(id, expectedSource, checkedAt, actorName, manualOnly, manualCommentSuffix, ct,
                    failureReason: ex.Message, providerName: courtSyncProvider.Label,
                    expectedEvents: expectedEvents, expectedFields: expectedCourtFields);
            }
            ct.ThrowIfCancellationRequested();
            var needsReview = Conflict(new { message = ReviewHearingMessage });
            const string instanceMessage = "Сайт суда не подтвердил инстанцию. В разделе «Суд» выберите инстанцию и подтвердите привязку карточки.";
            var reviewInstance = Conflict(new { message = instanceMessage });
            var acceptance = await WithCurrentCourtCheckAsync(id, expectedSource, async currentCase =>
            {
                if (CourtSyncCaseState.Capture(currentCase) != expectedCourtFields
                    || !await HaveCurrentCourtEventsAsync(id, expectedEvents, ct, primaryUrl: courtData.SourceUrl))
                    return Conflict(new { message = "Судебные сведения дела изменились во время ожидания. Обновите дело перед повторной проверкой." });
                if (courtData.Instance == "unknown")
                {
                    var matches = await _db.ClientCaseCourtInstances.AsNoTracking()
                        .Where(row => row.ClientCaseId == id && row.CourtUrl == currentCase.CourtUrl)
                        .Select(row => new { row.Instance, row.JudicialUid, row.CourtCaseNumber }).Take(2).ToListAsync(ct);
                    if (matches is not [var saved] || !CourtInstanceOrder.Contains(saved.Instance, StringComparer.Ordinal)
                        || !string.Equals(courtData.SourceUrl, currentCase.CourtUrl, StringComparison.Ordinal)
                        || ConflictingCourtSyncIdentity(saved.JudicialUid, courtData.JudicialUid)
                        || ConflictingCourtSyncIdentity(saved.CourtCaseNumber, courtData.CaseNumber))
                        return reviewInstance;
                    courtData = courtData with { Instance = saved.Instance, HigherCourt = null };
                }
                if (await NeedsHearingReviewAsync(expectedEvents, courtData, checkedAt, ct)) return needsReview;
                var sourceTimeZone = await ResolveCourtSyncSourceTimeZoneAsync(currentCase, ct);
                _db.SetAuditReason($"Обновление дела #{currentCase.Id} из судебного источника {courtSyncProvider.Label}.");
                return Ok(await PrepareSudrfCourtSyncAsync(currentCase, courtData, sourceTimeZone, actorName, checkedAt, ct, queuePublicationChanges: true));
            }, ct);
            if (ReferenceEquals(acceptance, reviewInstance))
                return await RecordCourtCheckAsync(id, expectedSource, checkedAt, actorName, manualOnly, manualCommentSuffix, ct,
                    instanceMessage, courtSyncProvider.Label, expectedEvents, expectedCourtFields);
            if (ReferenceEquals(acceptance, needsReview))
                return await RecordCourtCheckAsync(id, expectedSource, checkedAt, actorName, manualOnly, manualCommentSuffix, ct,
                    ReviewHearingMessage, courtSyncProvider.Label, expectedEvents, expectedCourtFields);
            if (acceptance is not OkObjectResult { Value: CourtSyncPrepared prepared }) return (ActionResult)acceptance;
            clientCase = prepared.Case;
            CourtSyncApplyResult syncResult;
            try { syncResult = await prepared.CompleteAsync(); }
            catch (CourtPublicationRejectedException denied) { return denied.Result; }
            long? completionJournalId = null;
            var completion = await WithCurrentCourtPublicationAsync(id, prepared.Changes!, async currentCase =>
            {
                var invalid = await ApplyCourtPublicationChangesAsync(id, prepared.Changes!, ct);
                if (invalid is not null) return invalid;
                clientCase = currentCase;
                MarkCourtSyncSuccess(clientCase, checkedAt);
                var syncMessage = !syncResult.HasChanges
                    ? $"Судебный источник проверен: новых изменений не найдено. Суд: {FormatCaseTextValue(clientCase.CourtName)}; № в суде: {FormatCaseTextValue(clientCase.CourtCaseNumber)}."
                    : $"Судебный источник обновлен: {FormatCourtSyncResult(syncResult)}";

                AppendCaseEvent(clientCase, $"{syncMessage} Инициатор: {actorName}.");
                _db.SetAuditReason($"Обновление дела #{clientCase.Id} из судебного источника {courtSyncProvider.Label}.");
                await _db.SaveChangesAsync(ct);
                if (syncResult.HasChanges && _notificationService is IDurableCourtNotificationService)
                    completionJournalId = await QueueCourtNotificationAsync(clientCase, new("journal", "updated", null, null, true),
                        User.GetUserId(), actorName, ct);
                return Ok(new ClientCaseCourtSyncRunDto
                {
                    ClientCaseId = clientCase.Id,
                    HigherCourtInstance = courtData.HasExplicitUid && courtData.HigherCourt is { } hint
                        && User.Identity?.AuthenticationType != "CourtSyncScheduler"
                        && (await CourtTaskSettings.LoadAsync(_db, ct)).SuggestHigherCourt ? hint.Instance : null,
                    Status = "external-sync-completed",
                    HasCourtBinding = true,
                    Message = syncMessage,
                    CheckedAt = checkedAt,
                    CheckedByUserId = User.GetUserId(),
                    CheckedByUserName = actorName,
                    CourtName = clientCase.CourtName,
                    CourtCaseNumber = clientCase.CourtCaseNumber,
                    JudicialUid = clientCase.JudicialUid,
                    CourtUrl = clientCase.CourtUrl,
                    SyncedFromExternalSource = true,
                    UpdatedFields = syncResult.ChangedFields,
                    CreatedCourtEvents = syncResult.CreatedCourtEvents,
                    UpdatedCourtEvents = syncResult.UpdatedCourtEvents,
                    CreatedCourtParties = syncResult.CreatedCourtParties,
                    CreatedCourtActDocuments = syncResult.CreatedCourtActDocuments,
                    PendingCourtActDocuments = syncResult.PendingCourtActDocuments,
                    CreatedProceduralDeadlines = syncResult.CreatedProceduralDeadlines,
                    NewItems = syncResult.NewItems,
                    ChangedItems = syncResult.ChangedItems,
                    RemovedItems = syncResult.RemovedItems,
                    ConflictItems = syncResult.ConflictItems,
                    NextHearingAt = clientCase.NextHearingAt,
                });
            }, ct);
            if (completion is OkObjectResult && syncResult.HasChanges)
            {
                if (completionJournalId.HasValue && _notificationService is IDurableCourtNotificationService durable)
                    await DispatchAcceptedCaseEditNotificationsAsync([completionJournalId.Value], durable, ct);
                else await _realtimePublisher.PublishTaskJournalChangedAsync(ct);
            }
            return (ActionResult)completion;
        }

        return await RecordCourtCheckAsync(id, expectedSource, checkedAt, actorName, manualOnly, manualCommentSuffix, ct);
    }

    private static void MarkCourtSyncSuccess(ClientCase clientCase, DateTime checkedAt)
    {
        clientCase.CourtSyncLastAttemptAt = checkedAt;
        clientCase.CourtSyncLastSuccessAt = checkedAt;
        clientCase.CourtSyncFailureStartedAt = null;
        clientCase.CourtSyncLastError = string.Empty;
    }

    private static void MarkCourtSyncFailure(ClientCase clientCase, DateTime checkedAt, string reason)
    {
        clientCase.CourtSyncLastAttemptAt = checkedAt;
        clientCase.CourtSyncFailureStartedAt ??= checkedAt;
        clientCase.CourtSyncLastError = Truncate(NormalizeHistoryText(reason), 1000);
    }

    private async Task<TimeZoneInfo?> ResolveCourtSyncSourceTimeZoneAsync(ClientCase clientCase, CancellationToken ct)
    {
        var userIds = new List<int>();
        if (User.GetUserId() is { } actorUserId)
        {
            userIds.Add(actorUserId);
        }

        if (clientCase.ResponsibleUserId is { } responsibleUserId && !userIds.Contains(responsibleUserId))
        {
            userIds.Add(responsibleUserId);
        }

        if (userIds.Count == 0)
        {
            return null;
        }

        var settings = await _db.UserSettings
            .AsNoTracking()
            .Where(item => userIds.Contains(item.UserId) && item.Key == CalendarTimeZoneHelper.UserTimeZoneSettingKey)
            .Select(item => new { item.UserId, item.Value })
            .ToListAsync(ct);

        foreach (var userId in userIds)
        {
            var timeZoneId = settings
                .FirstOrDefault(item => item.UserId == userId)?.Value;
            if (!string.IsNullOrWhiteSpace(timeZoneId))
            {
                return CalendarTimeZoneHelper.ResolveTimeZone(timeZoneId);
            }
        }

        return null;
    }

    private static DateTime NormalizeCourtSyncSourceDateTime(DateTime value, TimeZoneInfo? sourceTimeZone, bool dateOnly)
    {
        if (dateOnly)
        {
            return DateTime.SpecifyKind(value.Date, DateTimeKind.Utc);
        }

        if (sourceTimeZone is null)
        {
            return CalendarTimeZoneHelper.NormalizeUtcInstant(value);
        }

        return value.Kind switch
        {
            DateTimeKind.Utc => value,
            DateTimeKind.Local => value.ToUniversalTime(),
            _ => CalendarTimeZoneHelper.FromUserLocalToUtc(value, sourceTimeZone),
        };
    }

    private async Task<CourtSyncPrepared> PrepareSudrfCourtSyncAsync(
        ClientCase clientCase,
        SudrfCourtCaseData courtData,
        TimeZoneInfo? sourceTimeZone,
        string actorName,
        DateTime checkedAt,
        CancellationToken ct, bool queuePublicationChanges = false, bool instanceOnly = false)
    {
        var notificationsAfterCommit = new List<Func<Task>>();
        var notificationRequests = new List<CaseCourtNotificationRequest>();
        var actorUserId = User.GetUserId();
        var previousNextHearingAt = clientCase.NextHearingAt;
        var previousCourtDecisionAt = clientCase.CourtDecisionAt;
        var changedFields = new List<string>();
        var createdEvents = new List<ClientCaseCourtEvent>();
        var updatedEvents = new List<ClientCaseCourtEvent>();
        var silentUpdatedEventIds = new HashSet<int>();
        var updatedCourtEvents = 0;
        var createdCourtParties = 0;
        var createdCourtActDocuments = 0;
        var pendingCourtActDocumentKeys = new HashSet<string>(StringComparer.Ordinal);
        var createdProceduralDeadlines = 0;
        var newItems = new List<string>();
        var changedItems = new List<string>();
        var removedItems = new List<string>();
        var conflictItems = new List<string>();
        var requiresDeadlineTaskSync = false;
        var courtEventTaskSyncChanged = false;
        var restoredDeadlineIds = new HashSet<int>();

        UpdateString("суд", clientCase.CourtName, courtData.CourtName, value => clientCase.CourtName = value, 200);
        UpdateString("номер дела в суде", clientCase.CourtCaseNumber, courtData.CaseNumber, value => clientCase.CourtCaseNumber = value, 100);
        UpdateString("UID судебного дела", clientCase.JudicialUid, courtData.JudicialUid, value => clientCase.JudicialUid = value, 120);
        UpdateString("ссылка на источник", clientCase.CourtUrl, courtData.SourceUrl, value => clientCase.CourtUrl = value, 1000);
        UpdateString("судья", clientCase.JudgeName, courtData.JudgeName, value => clientCase.JudgeName = value, 200);
        UpdateString("зал/место заседания", clientCase.Courtroom, courtData.NextHearingPlace, value => clientCase.Courtroom = value, 120);
        UpdateString("истец/заявитель", clientCase.Claimant, JoinParticipants(courtData.Participants, "ИСТЕЦ", "ЗАЯВИТЕЛ"), value => clientCase.Claimant = value, 300);
        UpdateString("ответчик", clientCase.Defendant, JoinParticipants(courtData.Participants, "ОТВЕТЧИК", "ДОЛЖНИК"), value => clientCase.Defendant = value, 300);
        UpdateString("третьи лица", clientCase.ThirdParties, JoinParticipants(courtData.Participants, "ТРЕТ", "ЗАИНТЕРЕС"), value => clientCase.ThirdParties = value, 1000);
        UpdateString("представители", clientCase.Representatives, JoinParticipants(courtData.Participants, "ПРЕДСТАВИТЕЛ"), value => clientCase.Representatives = value, 1000);

        var sourceInstance = NormalizeCourtInstance(courtData.Instance);
        await SyncCourtInstanceReferenceAsync(
            sourceInstance, courtData.CourtName, courtData.CaseNumber, courtData.SourceUrl,
            courtData.JudgeName, courtData.JudicialUid, "карточка текущей инстанции");
        if (!instanceOnly && sourceInstance == "appeal"
            && (!string.IsNullOrWhiteSpace(courtData.LowerCourtName)
                || !string.IsNullOrWhiteSpace(courtData.LowerCourtCaseNumber)))
        {
            // An appeal card names the lower court, but does not prove its decision.
            // Keep that reference separate and leave the result and source URL unknown.
            await SyncCourtInstanceReferenceAsync(
                "first", courtData.LowerCourtName, courtData.LowerCourtCaseNumber,
                string.Empty, string.Empty, string.Empty, "первая инстанция (реквизиты из апелляции)");
        }

        var nextHearingAt = courtData.NextHearingAt.HasValue
            ? NormalizeCourtSyncSourceDateTime(courtData.NextHearingAt.Value, sourceTimeZone, courtData.NextHearingAt.Value.TimeOfDay == TimeSpan.Zero)
            : (DateTime?)null;
        var previousHearingStillScheduled = previousNextHearingAt.HasValue && courtData.MovementEvents.Any(movement =>
            movement.ScheduledAt.HasValue
            && NormalizeCourtSyncSourceDateTime(
                movement.ScheduledAt.Value,
                sourceTimeZone,
                movement.ScheduledAt.Value.TimeOfDay == TimeSpan.Zero) == previousNextHearingAt.Value
            && string.Equals(ResolveSudrfCourtEventType(movement), CourtSyncNormalization.EventTypes.Hearing, StringComparison.OrdinalIgnoreCase)
            && string.Equals(
                ResolveSudrfCourtMovementStatus(movement, CourtSyncNormalization.EventTypes.Hearing),
                CourtSyncNormalization.MovementStatuses.Scheduled,
                StringComparison.OrdinalIgnoreCase));
        var nextHearingRescheduled = !instanceOnly && previousNextHearingAt.HasValue
            && previousNextHearingAt.Value > checkedAt
            && nextHearingAt.HasValue
            && nextHearingAt.Value != previousNextHearingAt.Value
            && !previousHearingStillScheduled;
        if (!instanceOnly && clientCase.NextHearingAt != nextHearingAt
            && (nextHearingAt.HasValue || courtData.MovementEvents.Any(static movement => movement.ScheduledAt.HasValue)))
        {
            if (nextHearingAt.HasValue)
            {
                (clientCase.NextHearingAt.HasValue ? changedItems : newItems).Add("ближайшее заседание");
            }
            else
            {
                removedItems.Add("прошедшее ближайшее заседание");
            }
            ResetNextHearingConfirmation(clientCase);
            clientCase.NextHearingAt = nextHearingAt;
            changedFields.Add("ближайшее заседание");
        }

        var courtDecisionAt = courtData.DecisionAt.HasValue
            ? NormalizeCourtSyncSourceDateTime(courtData.DecisionAt.Value, sourceTimeZone, dateOnly: true)
            : (DateTime?)null;
        if (!instanceOnly && courtDecisionAt.HasValue && clientCase.CourtDecisionAt != courtDecisionAt)
        {
            (clientCase.CourtDecisionAt.HasValue ? changedItems : newItems).Add("решение суда");
            clientCase.CourtDecisionAt = courtDecisionAt;
            changedFields.Add("решение суда");
        }

        var movements = courtData.MovementEvents
            .Where(static item => item.ScheduledAt.HasValue && !string.IsNullOrWhiteSpace(item.Title))
            .OrderBy(static item => item.ScheduledAt)
            .ToList();
        var movementCountBySchedule = movements
            .GroupBy(item => NormalizeCourtSyncSourceDateTime(
                item.ScheduledAt!.Value, sourceTimeZone, item.ScheduledAt.Value.TimeOfDay == TimeSpan.Zero))
            .ToDictionary(group => group.Key, group => group.Count());
        var existingEvents = await _db.ClientCaseCourtEvents
            .Where(item => item.ClientCaseId == clientCase.Id)
            .ToListAsync(ct);
        var existingEventsByExternalKey = existingEvents
            .Where(static item => !string.IsNullOrWhiteSpace(item.ExternalKey))
            .GroupBy(static item => item.ExternalKey!, StringComparer.Ordinal)
            .ToDictionary(static group => group.Key, static group => group.First(), StringComparer.Ordinal);
        var currentEventExternalKeys = new HashSet<string>(StringComparer.Ordinal);

        foreach (var movement in movements)
        {
            var sourceScheduledAt = movement.ScheduledAt!.Value;
            var allDay = sourceScheduledAt.TimeOfDay == TimeSpan.Zero;
            var scheduledAt = NormalizeCourtSyncSourceDateTime(sourceScheduledAt, sourceTimeZone, allDay);
            var title = Truncate(NormalizeOptional(movement.Title) ?? "Движение дела", 200);
            var externalKey = BuildSudrfCourtEventExternalKey(courtData, sourceScheduledAt, title);
            currentEventExternalKeys.Add(externalKey);
            var existing = existingEventsByExternalKey.GetValueOrDefault(externalKey);
            if (instanceOnly && existing is not null && (existing.CourtInstance != sourceInstance
                || existing.SourceType != "sudrf" || !IsCurrentCourtSyncSource(existing.SourceUrl)
                || existing.ScheduledAt != scheduledAt || existing.HearingOutcomeRecordedAt.HasValue
                || existing.UpdatedAt > existing.SourceCheckedAt || existing.MovementStatus == "archived"))
            {
                conflictItems.Add($"Сохранены собственные данные события «{title}»");
                continue;
            }
            if (!instanceOnly && existing is null && movementCountBySchedule[scheduledAt] == 1)
            {
                var fallbackMatches = existingEvents
                    .Where(item => CourtEventMatchesSudrfMovement(item, scheduledAt, title, courtData, movement))
                    .Take(2)
                    .ToList();
                if (fallbackMatches.Count == 1)
                {
                    existing = fallbackMatches[0];
                }
            }
            var summary = Truncate(movement.SourceSummary, 1000);
            var eventType = ResolveSudrfCourtEventType(movement);
            var resultSummary = string.Equals(eventType, CourtSyncNormalization.EventTypes.Decision, StringComparison.OrdinalIgnoreCase)
                && !string.IsNullOrWhiteSpace(courtData.CaseOutcome)
                    ? courtData.CaseOutcome
                    : BuildSudrfCourtMovementResult(movement);
            var movementStatus = ResolveSudrfCourtMovementStatus(movement, eventType);

            if (existing is null)
            {
                var courtEvent = new ClientCaseCourtEvent
                {
                    ClientCaseId = clientCase.Id,
                    EventType = eventType,
                    Title = title,
                    Description = Truncate(movement.SourceSummary, 1000),
                    ScheduledAt = scheduledAt,
                    AllDay = allDay,
                    CourtInstance = courtData.Instance,
                    CourtName = Truncate(NormalizeOptional(courtData.CourtName) ?? clientCase.CourtName, 200),
                    CourtCaseNumber = Truncate(NormalizeOptional(courtData.CaseNumber) ?? clientCase.CourtCaseNumber, 100),
                    Courtroom = Truncate(movement.Place, 120),
                    JudgeName = Truncate(NormalizeOptional(courtData.JudgeName) ?? (instanceOnly ? "" : clientCase.JudgeName), 200),
                    SecretaryName = Truncate(NormalizeOptional(movement.SecretaryName) ?? courtData.SecretaryName, 200),
                    MovementStatus = movementStatus,
                    ResultSummary = Truncate(resultSummary, 1000),
                    SourceType = "sudrf",
                    SourceUrl = Truncate(courtData.SourceUrl, 1000),
                    SourceCheckedAt = checkedAt,
                    SourceConfidence = "official-source",
                    ExternalKey = externalKey,
                    CreatedAt = checkedAt,
                    CreatedByUserId = actorUserId,
                    CreatedByUserName = Truncate(actorName, 256),
                    UpdatedAt = checkedAt,
                    UpdatedByUserId = actorUserId,
                    UpdatedByUserName = Truncate(actorName, 256),
                };
                _db.ClientCaseCourtEvents.Add(courtEvent);
                existingEvents.Add(courtEvent);
                existingEventsByExternalKey[externalKey] = courtEvent;
                createdEvents.Add(courtEvent);
                courtEventTaskSyncChanged = true;
                newItems.Add($"судебное событие «{title}»");
                continue;
            }

            if (!string.Equals(existing.SourceType, "sudrf", StringComparison.OrdinalIgnoreCase))
            {
                conflictItems.Add($"ручное событие «{existing.Title}» совпало с событием источника «{title}»");
                continue;
            }

            var wasFallbackHearing = string.IsNullOrWhiteSpace(existing.ExternalKey)
                && string.Equals(existing.Description, "Новая дата ближайшего заседания получена из карточки судебного источника.", StringComparison.Ordinal);
            var updated = false;
            if (string.IsNullOrWhiteSpace(existing.ExternalKey))
            {
                existing.ExternalKey = externalKey;
                existingEventsByExternalKey[externalKey] = existing;
            }
            existing.SourceUrl = Truncate(courtData.SourceUrl, 1000);
            existing.SourceCheckedAt = checkedAt;
            existing.SourceConfidence = "official-source";
            if (!string.Equals(existing.EventType, eventType, StringComparison.OrdinalIgnoreCase))
            {
                existing.EventType = eventType;
                if (!string.Equals(eventType, CourtSyncNormalization.EventTypes.Hearing, StringComparison.OrdinalIgnoreCase))
                {
                    existing.PreviousScheduledAt = null;
                    existing.PreviousAllDay = null;
                }
                updated = true;
            }
            updated |= UpdateCourtEventString(existing.CourtName, courtData.CourtName, value => existing.CourtName = value, 200);
            updated |= UpdateCourtEventString(existing.CourtCaseNumber, courtData.CaseNumber, value => existing.CourtCaseNumber = value, 100);
            updated |= UpdateCourtEventString(existing.Courtroom, movement.Place, value => existing.Courtroom = value, 120);
            updated |= UpdateCourtEventString(existing.JudgeName, courtData.JudgeName, value => existing.JudgeName = value, 200);
            updated |= UpdateCourtEventString(existing.SecretaryName, FirstNonEmpty(movement.SecretaryName, courtData.SecretaryName), value => existing.SecretaryName = value, 200);
            var materialUpdated = updated;
            var descriptionUpdated = UpdateCourtEventString(existing.Description, movement.SourceSummary, value => existing.Description = value, 1000);
            updated |= descriptionUpdated;
            var resultUpdated = UpdateCourtEventString(existing.ResultSummary, resultSummary, value => existing.ResultSummary = value, 1000);
            updated |= resultUpdated;
            materialUpdated |= resultUpdated;
            if (!existing.MovementStatus.Equals(movementStatus, StringComparison.OrdinalIgnoreCase))
            {
                existing.MovementStatus = movementStatus;
                updated = true;
                materialUpdated = true;
            }

            if (updated)
            {
                existing.UpdatedAt = checkedAt;
                existing.UpdatedByUserId = actorUserId;
                existing.UpdatedByUserName = Truncate(actorName, 256);
                AddCourtEventHistory(existing, "updated", $"Событие обновлено из ГАС «Правосудие»: {summary}.", actorUserId, actorName);
                updatedEvents.Add(existing);
                if (wasFallbackHearing && !materialUpdated)
                {
                    silentUpdatedEventIds.Add(existing.Id);
                }
                courtEventTaskSyncChanged = true;
                updatedCourtEvents++;
                changedItems.Add($"судебное событие «{existing.Title}»");
            }
        }

        foreach (var missingEvent in existingEvents.Where(item => !instanceOnly &&
                     string.Equals(item.SourceType, "sudrf", StringComparison.OrdinalIgnoreCase)
                     && IsCurrentCourtSyncSource(item.SourceUrl)
                     && !string.IsNullOrWhiteSpace(item.ExternalKey)
                     && !string.Equals(item.MovementStatus, "archived", StringComparison.OrdinalIgnoreCase)
                     && !currentEventExternalKeys.Contains(item.ExternalKey)))
        {
            removedItems.Add($"судебное событие «{missingEvent.Title}»");
            missingEvent.MovementStatus = "archived";
            courtEventTaskSyncChanged = true;
            missingEvent.UpdatedAt = checkedAt;
            missingEvent.UpdatedByUserId = actorUserId;
            missingEvent.UpdatedByUserName = Truncate(actorName, 256);
            AddCourtEventHistory(
                missingEvent,
                "archived",
                "Событие перемещено в архив: оно исчезло из судебного источника.",
                actorUserId,
                actorName);
        }

        // Simultaneous sittings in different courts are distinct. Only this card can
        // supply the previous date or receive its rescheduling history and notification.
        bool SameHearingSource(ClientCaseCourtEvent item)
            => !ConflictingCourtSyncIdentity(item.CourtInstance, courtData.Instance)
                && (!string.Equals(item.SourceType, "sudrf", StringComparison.OrdinalIgnoreCase)
                    || IsCurrentCourtSyncSource(item.SourceUrl));

        if (nextHearingRescheduled && nextHearingAt.HasValue
            && !createdEvents.Concat(updatedEvents).Any(item =>
                item.ScheduledAt == nextHearingAt.Value
                && (string.Equals(item.EventType, CourtSyncNormalization.EventTypes.Hearing, StringComparison.OrdinalIgnoreCase)
                    || item.Title.Contains("заседан", StringComparison.OrdinalIgnoreCase)))
            && !existingEvents.Any(item =>
                SameHearingSource(item) && item.ScheduledAt == nextHearingAt.Value
                && string.Equals(item.EventType, CourtSyncNormalization.EventTypes.Hearing, StringComparison.OrdinalIgnoreCase)
                && !string.Equals(item.MovementStatus, "archived", StringComparison.OrdinalIgnoreCase)))
        {
            var hearingEvent = new ClientCaseCourtEvent
            {
                ClientCaseId = clientCase.Id,
                EventType = CourtSyncNormalization.EventTypes.Hearing,
                Title = "Судебное заседание",
                Description = "Новая дата ближайшего заседания получена из карточки судебного источника.",
                ScheduledAt = nextHearingAt.Value,
                AllDay = nextHearingAt.Value.TimeOfDay == TimeSpan.Zero,
                CourtInstance = courtData.Instance,
                CourtName = Truncate(NormalizeOptional(courtData.CourtName) ?? clientCase.CourtName, 200),
                CourtCaseNumber = Truncate(NormalizeOptional(courtData.CaseNumber) ?? clientCase.CourtCaseNumber, 100),
                Courtroom = Truncate(courtData.NextHearingPlace, 120),
                JudgeName = Truncate(NormalizeOptional(courtData.JudgeName) ?? clientCase.JudgeName, 200),
                SourceType = "sudrf",
                SourceUrl = Truncate(courtData.SourceUrl, 1000),
                SourceCheckedAt = checkedAt,
                SourceConfidence = "official-source",
                CreatedAt = checkedAt,
                CreatedByUserId = actorUserId,
                CreatedByUserName = Truncate(actorName, 256),
                UpdatedAt = checkedAt,
                UpdatedByUserId = actorUserId,
                UpdatedByUserName = Truncate(actorName, 256),
            };
            _db.ClientCaseCourtEvents.Add(hearingEvent);
            existingEvents.Add(hearingEvent);
            createdEvents.Add(hearingEvent);
            courtEventTaskSyncChanged = true;
            newItems.Add("судебное событие «Судебное заседание»");
        }

        ClientCaseCourtEvent? movedHearingForHistory = null;
        if (nextHearingRescheduled && previousNextHearingAt.HasValue && nextHearingAt.HasValue)
        {
            var movedHearings = existingEvents
                .Where(item => SameHearingSource(item) && string.Equals(item.SourceType, "sudrf", StringComparison.OrdinalIgnoreCase)
                    && string.Equals(item.EventType, CourtSyncNormalization.EventTypes.Hearing, StringComparison.OrdinalIgnoreCase)
                    && !string.Equals(item.MovementStatus, "archived", StringComparison.OrdinalIgnoreCase)
                    && item.ScheduledAt == nextHearingAt.Value)
                .ToList();
            if (movedHearings.Count == 1)
            {
                var movedHearing = movedHearings[0];
                var oldHearing = existingEvents.FirstOrDefault(item =>
                    SameHearingSource(item) && string.Equals(item.SourceType, "sudrf", StringComparison.OrdinalIgnoreCase)
                    && string.Equals(item.EventType, CourtSyncNormalization.EventTypes.Hearing, StringComparison.OrdinalIgnoreCase)
                    && item.ScheduledAt == previousNextHearingAt.Value);
                movedHearing.PreviousScheduledAt = previousNextHearingAt.Value;
                movedHearing.PreviousAllDay = oldHearing?.AllDay ?? previousNextHearingAt.Value.TimeOfDay == TimeSpan.Zero;
                movedHearingForHistory = movedHearing;
            }
        }

        if (createdEvents.Count > 0)
        {
            await _db.SaveChangesAsync(ct);
            foreach (var courtEvent in createdEvents)
            {
                AddCourtEventHistory(courtEvent, "created", $"Событие создано из ГАС «Правосудие»: {courtEvent.Title}.", actorUserId, actorName);
            }
        }

        if (movedHearingForHistory is not null)
        {
            AddCourtEventHistory(movedHearingForHistory, "rescheduled",
                $"Судебный источник перенёс ближайшее заседание с {previousNextHearingAt!.Value:dd.MM.yyyy HH:mm} на {nextHearingAt!.Value:dd.MM.yyyy HH:mm}.",
                actorUserId, actorName);
        }

        var rescheduleNotificationSent = false;
        foreach (var courtEvent in createdEvents.Where(ShouldNotifyAboutSyncedCourtEvent))
        {
            var isRescheduledHearing = !rescheduleNotificationSent
                && ReferenceEquals(courtEvent, movedHearingForHistory);
            notificationsAfterCommit.Add(() => AddCourtEventUserNotificationsAsync(
                clientCase, courtEvent, isRescheduledHearing ? "rescheduled" : "created", CourtNotificationActorId(actorUserId), actorName, ct));
            notificationRequests.Add(new("event", isRescheduledHearing ? "rescheduled" : "created", courtEvent, null, false));
            rescheduleNotificationSent |= isRescheduledHearing;
        }

        foreach (var courtEvent in updatedEvents.Where(item =>
                     ShouldNotifyAboutSyncedCourtEvent(item) && !silentUpdatedEventIds.Contains(item.Id)))
        {
            var isRescheduledHearing = !rescheduleNotificationSent
                && ReferenceEquals(courtEvent, movedHearingForHistory);
            notificationsAfterCommit.Add(() => AddCourtEventUserNotificationsAsync(
                clientCase, courtEvent, isRescheduledHearing ? "rescheduled" : "updated", CourtNotificationActorId(actorUserId), actorName, ct));
            notificationRequests.Add(new("event", isRescheduledHearing ? "rescheduled" : "updated", courtEvent, null, false));
            rescheduleNotificationSent |= isRescheduledHearing;
        }

        // A linked card supplies its own movements and hearing tasks. It is not
        // authoritative for the main card's parties, decisions, deadlines or files.
        if (instanceOnly)
        {
            await _db.SaveChangesAsync(ct);
            var changedTasks = await ClientCaseDeadlineTaskSyncService.SyncInstanceHearingsAsync(
                _db, clientCase.Id, sourceInstance, courtData.SourceUrl, actorUserId, actorName, ct);
            var queued = await QueueNotificationsAsync(changedTasks);
            return new CourtSyncPrepared(clientCase, async () =>
            {
                await DeliverNotificationsAsync(queued, changedTasks);
                return new CourtSyncApplyResult(changedFields, createdEvents.Count, updatedCourtEvents, 0, 0, 0, 0,
                    newItems, changedItems, removedItems, conflictItems, courtEventTaskSyncChanged);
            }, null);
        }
        var partyCandidates = BuildSudrfCourtPartyCandidates(courtData.Participants);
        var existingParties = await _db.ClientCaseCourtParties
            .Where(item => item.ClientCaseId == clientCase.Id)
            .ToListAsync(ct);
        var currentPartyIdentities = partyCandidates
            .Select(static candidate => BuildCourtPartyIdentity(candidate.DisplayName, candidate.Side, candidate.ProcessRole))
            .ToHashSet(StringComparer.OrdinalIgnoreCase);
        foreach (var candidate in partyCandidates)
        {
            var existing = existingParties.FirstOrDefault(item =>
                string.Equals(NormalizeCourtPartyName(item.DisplayName), NormalizeCourtPartyName(candidate.DisplayName), StringComparison.OrdinalIgnoreCase)
                && string.Equals(item.Side, candidate.Side, StringComparison.OrdinalIgnoreCase)
                && string.Equals(NormalizeCourtPartyName(item.ProcessRole), NormalizeCourtPartyName(candidate.ProcessRole), StringComparison.OrdinalIgnoreCase));
            if (existing is not null)
            {
                if (!string.Equals(existing.SourceType, "sudrf", StringComparison.OrdinalIgnoreCase))
                {
                    conflictItems.Add($"ручной участник «{existing.DisplayName}» совпал с участником источника");
                    continue;
                }

                existing.SourceUrl = Truncate(courtData.SourceUrl, 1000);
                existing.SourceCheckedAt = checkedAt;
                existing.SourceConfidence = "official-source";
                if (existing.IsArchived)
                {
                    existing.IsArchived = false;
                    existing.UpdatedAt = checkedAt;
                    existing.UpdatedByUserId = actorUserId;
                    existing.UpdatedByUserName = Truncate(actorName, 256);
                    changedItems.Add($"участник процесса «{existing.DisplayName}»");
                }

                continue;
            }

            var courtParty = new ClientCaseCourtParty
            {
                ClientCaseId = clientCase.Id,
                DisplayName = candidate.DisplayName,
                Side = candidate.Side,
                ProcessRole = candidate.ProcessRole,
                RepresentativeName = candidate.RepresentativeName,
                Notes = candidate.Notes,
                SourceType = "sudrf",
                SourceUrl = Truncate(courtData.SourceUrl, 1000),
                SourceCheckedAt = checkedAt,
                SourceConfidence = "official-source",
                CreatedAt = checkedAt,
                CreatedByUserId = actorUserId,
                CreatedByUserName = Truncate(actorName, 256),
                UpdatedAt = checkedAt,
                UpdatedByUserId = actorUserId,
                UpdatedByUserName = Truncate(actorName, 256),
            };
            _db.ClientCaseCourtParties.Add(courtParty);
            existingParties.Add(courtParty);
            createdCourtParties++;
            newItems.Add($"участник процесса «{courtParty.DisplayName}»");
        }

        foreach (var missingParty in existingParties.Where(item =>
                     string.Equals(item.SourceType, "sudrf", StringComparison.OrdinalIgnoreCase)
                     && IsCurrentCourtSyncSource(item.SourceUrl)
                     && !item.IsArchived
                     && !currentPartyIdentities.Contains(BuildCourtPartyIdentity(item.DisplayName, item.Side, item.ProcessRole))))
        {
            removedItems.Add($"участник процесса «{missingParty.DisplayName}»");
            missingParty.IsArchived = true;
            missingParty.UpdatedAt = checkedAt;
            missingParty.UpdatedByUserId = actorUserId;
            missingParty.UpdatedByUserName = Truncate(actorName, 256);
        }

        if (createdCourtParties > 0)
        {
            changedFields.Add("участники процесса");
        }

        var courtActsWithKeys = courtData.CourtActs
            .Select(courtAct => new
            {
                CourtAct = courtAct,
                DocumentKey = BuildSudrfCourtActDocumentKey(courtAct),
                LegacyDocumentKey = BuildLegacySudrfCourtActDocumentKey(courtAct),
                FileName = BuildSudrfCourtActFileName(courtAct),
            })
            .ToList();
        var courtActDocumentKeys = courtActsWithKeys
            .SelectMany(static item => new[] { item.DocumentKey, item.LegacyDocumentKey })
            .Distinct(StringComparer.Ordinal)
            .ToList();
        var currentCourtActDocumentKeys = courtActDocumentKeys.ToHashSet(StringComparer.Ordinal);
        var existingCourtActDocuments = await _db.ClientCaseDocuments
            .Where(item =>
                item.ClientCaseId == clientCase.Id
                && (item.SourceType == "sudrf"
                    || courtActDocumentKeys.Contains(item.DocumentKey)
                    || item.DocumentType == CourtSyncNormalization.DocumentTypes.CourtEventSummary
                    || item.DocumentType == CourtSyncNormalization.DocumentTypes.CourtAct))
            .OrderByDescending(item => item.Version)
            .ToListAsync(ct);
        var recoverableCourtDocumentIds = await FindRecoverableCourtDocumentsAsync(existingCourtActDocuments, currentCourtActDocumentKeys, ct);
        var existingCourtActDocumentsByKey = existingCourtActDocuments
            .GroupBy(static item => item.DocumentKey, StringComparer.Ordinal)
            .ToDictionary(static group => group.Key, static group => group.First(), StringComparer.Ordinal);
        var existingCourtActDocumentsByFileName = existingCourtActDocuments
            .Where(static item => item.DocumentType is CourtSyncNormalization.DocumentTypes.CourtAct
                or CourtSyncNormalization.DocumentTypes.CourtEventSummary)
            .GroupBy(static item => item.OriginalFileName, StringComparer.OrdinalIgnoreCase)
            .ToDictionary(static group => group.Key, static group => group.ToArray(), StringComparer.OrdinalIgnoreCase);
        var existingCourtActDeadlines = await _db.ClientCaseProceduralDeadlines
            .Where(item => item.ClientCaseId == clientCase.Id && item.SourceType == "sudrf")
            .ToListAsync(ct);
        var currentDeadlineIdentities = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var preparedCourtActs = new List<(SudrfCourtAct Act, string Key, string LegacyKey, string FileName,
            ClientCaseDocument? Document, IReadOnlyList<ClientCaseProceduralDeadline> Deadlines, bool FileConflict)>();

        foreach (var courtActWithKey in courtActsWithKeys)
        {
            var courtAct = courtActWithKey.CourtAct;
            var documentKey = courtActWithKey.DocumentKey;
            var documentByKnownKey = existingCourtActDocumentsByKey.GetValueOrDefault(documentKey)
                ?? existingCourtActDocumentsByKey.GetValueOrDefault(courtActWithKey.LegacyDocumentKey);
            var fileNameCandidates = existingCourtActDocumentsByFileName.GetValueOrDefault(SanitizeCourtSummaryFileName(courtActWithKey.FileName))
                ?? existingCourtActDocumentsByFileName.GetValueOrDefault(courtActWithKey.FileName)
                ?? [];
            // Only an older summary from the same source may use the name fallback.
            // A different canonical key identifies another event, even if its name is identical.
            var documentByFileName = (existingCourtActDocumentsByFileName.GetValueOrDefault(courtActWithKey.FileName) ?? [])
                .FirstOrDefault(item =>
                    string.Equals(item.SourceType, "sudrf", StringComparison.OrdinalIgnoreCase)
                    && string.Equals(NormalizeOptional(item.SourceUrl),
                        NormalizeOptional(FirstNonEmpty(courtAct.SourceUrl, courtData.SourceUrl)), StringComparison.Ordinal)
                    && item.DocumentKey.Length == 34 && item.DocumentKey.StartsWith("sudrf-act-", StringComparison.Ordinal)
                    && item.DocumentKey.Skip(10).All(c => c is >= '0' and <= '9' or >= 'a' and <= 'f'))
                ?? fileNameCandidates.FirstOrDefault(item => !string.Equals(item.SourceType, "sudrf", StringComparison.OrdinalIgnoreCase));
            var document = documentByKnownKey ?? documentByFileName;
            var fileConflict = document is not null
                && !string.Equals(document.SourceType, "sudrf", StringComparison.OrdinalIgnoreCase)
                && !recoverableCourtDocumentIds.Contains(document.Id);
            if (fileConflict)
            {
                conflictItems.Add($"ручной документ «{document!.OriginalFileName}» совпал с судебным актом «{courtAct.Title}»");
                // File-name ambiguity cannot cancel controls from accepted court evidence.
                document = null;
            }

            var associatedDeadlines = new List<ClientCaseProceduralDeadline>();
            var createdDeadlinesForAct = await SyncSudrfCourtActDeadlinesAsync(
                clientCase,
                courtData,
                courtAct,
                documentKey,
                courtActWithKey.LegacyDocumentKey,
                document,
                actorUserId,
                actorName,
                checkedAt,
                existingCourtActDeadlines,
                currentDeadlineIdentities,
                changedItems,
                conflictItems,
                restoredDeadlineIds,
                associatedDeadlines,
                ct, notificationsAfterCommit, notificationRequests);
            var legacyDocumentKey = document is not null && document.DocumentKey.Length == 34
                ? document.DocumentKey : courtActWithKey.LegacyDocumentKey;
            preparedCourtActs.Add((courtAct, documentKey, legacyDocumentKey, courtActWithKey.FileName, document, associatedDeadlines, fileConflict));
            createdProceduralDeadlines += createdDeadlinesForAct;
            if (createdDeadlinesForAct > 0)
            {
                requiresDeadlineTaskSync = true;
                newItems.Add($"процессуальные сроки по судебному событию «{courtAct.Title}» ({createdDeadlinesForAct})");
            }
        }

        foreach (var missingDeadline in existingCourtActDeadlines.Where(item =>
                     IsCurrentCourtSyncSource(item.SourceUrl)
                     && !string.Equals(item.Status, "archived", StringComparison.OrdinalIgnoreCase)
                     && (item.SourceDocumentKey is not null || item.ClientCaseDocumentId.HasValue)
                     && !(item.SourceDocumentKey is not null && currentDeadlineIdentities.Contains(
                         BuildCourtDeadlineIdentity(item.SourceDocumentKey, item.DeadlineType)))
                     && !(item.ClientCaseDocumentId.HasValue && currentDeadlineIdentities.Contains(
                         BuildCourtDeadlineIdentity(item.ClientCaseDocumentId.Value, item.DeadlineType)))))
        {
            removedItems.Add($"процессуальный срок «{missingDeadline.Title}»");
            missingDeadline.Status = "archived";
            missingDeadline.UpdatedAt = checkedAt;
            missingDeadline.UpdatedByUserId = actorUserId;
            missingDeadline.UpdatedByUserName = Truncate(actorName, 256);
            requiresDeadlineTaskSync = true;
        }
        requiresDeadlineTaskSync |= restoredDeadlineIds.Count > 0 || courtEventTaskSyncChanged;

        // All accepted source deadlines and their control tasks must be committed
        // before any summary file can fail or wait for its mandatory copies.
        await _db.SaveChangesAsync(ct);
        var taskJournalChanged = await ClientCaseDeadlineTaskSyncService.SyncAsync(_db, clientCase.Id, actorUserId, actorName, ct);
        var acceptedCourtControls = preparedCourtActs.SelectMany(act => act.Deadlines).DistinctBy(deadline => deadline.Id)
            .Select(CourtDocumentControlState.Capture).ToDictionary(control => control.Id);
        CourtPublicationPlan? publicationChanges = null;
        if (queuePublicationChanges)
        {
            await _db.Entry(clientCase).ReloadAsync(ct);
            publicationChanges = new CourtPublicationPlan(clientCase, await ReadCourtEventRevisionsAsync(clientCase.Id, ct));
            foreach (var control in acceptedCourtControls.Values)
                publicationChanges.Controls.Add(control.Id, control);
        }
        var queuedNotificationIds = await QueueNotificationsAsync(taskJournalChanged);
        return new CourtSyncPrepared(clientCase, CompleteAsync, publicationChanges);

        async Task<IReadOnlyList<long>> QueueNotificationsAsync(bool tasksChanged)
        {
            if (_notificationService is not IDurableCourtNotificationService) return [];
            if (ClientCaseStageClassifier.IsPretrial(clientCase)) notificationRequests.Clear();
            notificationRequests.AddRange(CaseCourtNotificationQueue.CaseDateSupersessionMarkers(clientCase, previousNextHearingAt, previousCourtDecisionAt));
            if (tasksChanged) notificationRequests.Add(new("journal", "updated", null, null, true));
            return await new CaseCourtNotificationQueue(_db).EnqueueBatchAsync(clientCase,
                CourtNotificationActorId(actorUserId), actorName, notificationRequests, ct);
        }

        async Task DeliverNotificationsAsync(IReadOnlyList<long> queued, bool tasksChanged)
        {
            if (_notificationService is IDurableCourtNotificationService durable)
            {
                await DispatchAcceptedCaseEditNotificationsAsync(queued, durable, ct);
            }
            else
            {
                foreach (var notify in notificationsAfterCommit) await notify();
                if (notificationsAfterCommit.Count > 0) await _db.SaveChangesAsync(ct);
                if (tasksChanged) await _realtimePublisher.PublishTaskJournalChangedAsync(ct);
            }
        }

        async Task<CourtSyncApplyResult> CompleteAsync()
        {
            await DeliverNotificationsAsync(queuedNotificationIds, taskJournalChanged);
            // Keep existing durable attempts behind the copy gate even when routing is disabled.
            var useCourtSourceRegistry = _managedCaseUploads?.Enabled == true
                || await _db.CourtDocumentSources.AsNoTracking().AnyAsync(s => s.ClientCaseId == clientCase.Id, ct);
            CourtDocumentSourceBatchResult? courtSourceBatch = null;
            if (useCourtSourceRegistry && actorUserId is > 0)
            {
                courtSourceBatch = await CaptureCourtSourceBatchAsync(
                    clientCase.Id, actorUserId.Value, actorName, clientCase.CourtUrl, checkedAt,
                    preparedCourtActs.Where(p => !p.FileConflict).Select(p => new CourtDocumentSourceInput(p.Key, SanitizeCourtSummaryFileName(p.FileName),
                        p.Act.Title, FirstNonEmpty(p.Act.SourceUrl, courtData.SourceUrl),
                        BuildSudrfCourtActHtml(clientCase, courtData, p.Act), p.LegacyKey)).ToArray(), publicationChanges,
                    preparedCourtActs.Where(p => !p.FileConflict).SelectMany(p => p.Deadlines).DistinctBy(deadline => deadline.Id)
                        .Select(deadline => acceptedCourtControls[deadline.Id]).ToArray(), ct);
            }
            var courtReceipts = courtSourceBatch?.Sources.ToDictionary(r => r.Snapshot.DocumentKey, StringComparer.Ordinal)
                ?? new Dictionary<string, CourtDocumentSourceReceipt>(StringComparer.Ordinal);
            var existingCourtDocumentIds = existingCourtActDocuments.Select(d => (long)d.Id).ToArray();
            var managedCourtDocumentIds = (await _db.StorageProductBindings.AsNoTracking()
                .Where(b => b.Source == LegacyStorageSources.CaseDocuments
                    && existingCourtDocumentIds.Contains(b.SourceId))
                .Select(b => b.SourceId).ToListAsync(ct)).ToHashSet();

            foreach (var prepared in preparedCourtActs)
            {
                // Excluded from publication eligibility, not from deadline synchronization.
                if (prepared.FileConflict) continue;
                var courtAct = prepared.Act;
                var documentKey = prepared.Key;
                // Repeated source rows share the outcome created earlier in this pass.
                var document = existingCourtActDocumentsByKey.GetValueOrDefault(documentKey) ?? prepared.Document;
                if (document is null)
                {
                    if (useCourtSourceRegistry)
                    {
                        if (!courtReceipts.TryGetValue(documentKey, out var receipt))
                        {
                            conflictItems.Add($"сводка судебного события «{courtAct.Title}» требует проверки источника ({courtSourceBatch?.Status ?? "forbidden"})");
                            continue;
                        }
                        // Earlier legacy metadata/link changes must not enter the writer's transaction.
                        await _db.SaveChangesAsync(ct);
                        var controls = publicationChanges is null ? Array.Empty<CourtDocumentControlState>()
                            : prepared.Deadlines.Select(deadline => publicationChanges.Controls[deadline.Id]).ToArray();
                        var outcome = await GenerateManagedCourtDocumentAsync(receipt, publicationChanges, controls, ct);
                        if (outcome.Status != "uploaded" || !outcome.DocumentId.HasValue)
                        {
                            if (outcome.Status is "pending" or "disabled" or "unavailable")
                                pendingCourtActDocumentKeys.Add(documentKey);
                            else conflictItems.Add($"сводка судебного события «{courtAct.Title}» не добавлена ({outcome.Status})");
                            continue;
                        }
                        document = await _db.ClientCaseDocuments.SingleAsync(d => d.Id == outcome.DocumentId
                            && d.ClientCaseId == clientCase.Id, ct);
                        managedCourtDocumentIds.Add(document.Id);
                        if (!outcome.IsReplay)
                        {
                            createdCourtActDocuments++;
                            _courtSyncMetrics?.RecordDocument(document.SizeBytes);
                            newItems.Add($"сводка судебного события «{courtAct.Title}»");
                        }
                    }
                    else
                    {
                        document = await SaveGeneratedCaseDocumentAsync(clientCase, documentKey,
                            CourtSyncNormalization.DocumentTypes.CourtEventSummary, "received", prepared.FileName,
                            BuildSudrfCourtActHtml(clientCase, courtData, courtAct), "Created",
                            $"Сводка судебного события «{courtAct.Title}» добавлена из ГАС «Правосудие»; текст акта не загружен.",
                            $"Сводка судебного события «{courtAct.Title}» добавлена из ГАС «Правосудие»; текст акта не загружен.",
                            ct, publishTaskJournalChanged: false, courtPublication: publicationChanges);
                        createdCourtActDocuments++;
                        _courtSyncMetrics?.RecordDocument(document.SizeBytes);
                        newItems.Add($"сводка судебного события «{courtAct.Title}»");
                    }
                }
                var metadata = CurrentCourtDocumentMetadata(publicationChanges, document);
                if (!string.Equals(metadata.DocumentKey, documentKey, StringComparison.Ordinal))
                {
                    metadata = metadata with { DocumentKey = documentKey };
                    changedItems.Add($"сводка судебного события «{courtAct.Title}»");
                }
                if (string.Equals(metadata.Status, "archived", StringComparison.OrdinalIgnoreCase))
                {
                    metadata = metadata with { Status = "received" };
                    changedItems.Add($"сводка судебного события «{courtAct.Title}» восстановлена из архива");
                }
                if (!managedCourtDocumentIds.Contains(document.Id))
                {
                    metadata = metadata with
                    {
                        SourceType = "sudrf",
                        DocumentType = CourtSyncNormalization.DocumentTypes.CourtEventSummary,
                        OriginalFileName = prepared.FileName,
                        SourceUrl = Truncate(FirstNonEmpty(courtAct.SourceUrl, courtData.SourceUrl), 1000),
                        SourceCheckedAt = checkedAt,
                        SourceConfidence = "official-source",
                    };
                }
                StageCourtDocumentMetadata(publicationChanges, document, metadata);
                existingCourtActDocumentsByKey[documentKey] = document;
                foreach (var deadline in prepared.Deadlines)
                {
                    if (publicationChanges is null) deadline.ClientCaseDocumentId = document.Id;
                    else publicationChanges.Deadlines[deadline.Id] = new CourtDeadlineLink(
                        publicationChanges.Controls[deadline.Id].DocumentId, deadline.SourceDocumentKey, deadline.SourceType, deadline.SourceUrl, document.Id);
                }
            }

            var removedCourtActDocumentIds = existingCourtActDocuments
                .Where(item => string.Equals(item.SourceType, "sudrf", StringComparison.OrdinalIgnoreCase)
                    && IsCurrentCourtSyncSource(item.SourceUrl)
                    && !string.Equals(item.Status, "archived", StringComparison.OrdinalIgnoreCase)
                    && !currentCourtActDocumentKeys.Contains(item.DocumentKey))
                .Select(static item => item.Id).ToHashSet();
            foreach (var missingDocument in existingCourtActDocuments.Where(item => removedCourtActDocumentIds.Contains(item.Id)))
            {
                removedItems.Add($"сводка судебного события «{missingDocument.OriginalFileName}»");
                StageCourtDocumentMetadata(publicationChanges, missingDocument,
                    CurrentCourtDocumentMetadata(publicationChanges, missingDocument) with { Status = "archived" });
            }

            if (createdCourtActDocuments > 0)
            {
                changedFields.Add("сводки судебных событий");
            }

            if (createdProceduralDeadlines > 0)
            {
                changedFields.Add("процессуальные сроки");
            }

            return new CourtSyncApplyResult(
                changedFields,
                createdEvents.Count,
                updatedCourtEvents,
                createdCourtParties,
                createdCourtActDocuments,
                pendingCourtActDocumentKeys.Count,
                createdProceduralDeadlines,
                newItems.Distinct(StringComparer.OrdinalIgnoreCase).ToList(),
                changedItems.Distinct(StringComparer.OrdinalIgnoreCase).ToList(),
                removedItems.Distinct(StringComparer.OrdinalIgnoreCase).ToList(),
                conflictItems.Distinct(StringComparer.OrdinalIgnoreCase).ToList(),
                requiresDeadlineTaskSync);

        }

        async Task SyncCourtInstanceReferenceAsync(
            string instance, string courtName, string caseNumber, string sourceUrl,
            string judgeName, string judicialUid, string label)
        {
            var reference = _db.ClientCaseCourtInstances.Local
                .FirstOrDefault(item => item.ClientCaseId == clientCase.Id && item.Instance == instance)
                ?? await _db.ClientCaseCourtInstances
                    .FirstOrDefaultAsync(item => item.ClientCaseId == clientCase.Id && item.Instance == instance, ct);
            if (instance == "first" && sourceInstance == "appeal" && reference is not null
                && !string.IsNullOrWhiteSpace(reference.CourtUrl)
                && SameNormalizedCourtSyncText(reference.CourtUrl, courtData.SourceUrl))
            {
                conflictItems.Add("У первой инстанции указана ссылка на апелляцию. Для загрузки её хронологии нужна отдельная ссылка на карточку первой инстанции.");
            }

            var created = reference is null;
            if (created)
            {
                reference = new ClientCaseCourtInstance
                {
                    ClientCaseId = clientCase.Id,
                    Instance = instance,
                    CreatedAt = checkedAt,
                    CreatedByUserId = actorUserId,
                    CreatedByUserName = Truncate(actorName, 256),
                };
                _db.ClientCaseCourtInstances.Add(reference);
            }

            var changed = false;
            MergeField("суд", reference!.CourtName, courtName, value => reference.CourtName = value, 200);
            MergeField("номер дела", reference.CourtCaseNumber, caseNumber, value => reference.CourtCaseNumber = value, 100);
            MergeField("ссылка", reference.CourtUrl, sourceUrl, value => reference.CourtUrl = value, 1000);
            MergeField("судья", reference.JudgeName, judgeName, value => reference.JudgeName = value, 200);
            MergeField("UID", reference.JudicialUid, judicialUid, value => reference.JudicialUid = value, 120);
            if (created || changed)
            {
                reference.UpdatedAt = checkedAt;
                reference.UpdatedByUserId = actorUserId;
                reference.UpdatedByUserName = Truncate(actorName, 256);
                (created ? newItems : changedItems).Add(label);
                changedFields.Add(label);
            }

            void MergeField(string field, string current, string incoming, Action<string> assign, int maxLength)
            {
                var value = NormalizeOptional(incoming);
                if (value is null) return;
                var truncated = Truncate(value, maxLength);
                if (string.IsNullOrWhiteSpace(current))
                {
                    assign(truncated);
                    changed = true;
                }
                else if (!SameNormalizedCourtSyncText(current, truncated))
                {
                    conflictItems.Add($"{label}: {field} в источнике отличается от сохранённого значения");
                }
            }
        }

        void UpdateString(string label, string currentValue, string sourceValue, Action<string> setValue, int maxLength)
        {
            if (instanceOnly) return;
            var normalized = NormalizeOptional(sourceValue);
            if (normalized is null)
            {
                return;
            }

            var next = Truncate(normalized, maxLength);
            if (string.Equals(currentValue, next, StringComparison.Ordinal))
            {
                return;
            }

            setValue(next);
            changedFields.Add(label);
            (string.IsNullOrWhiteSpace(currentValue) ? newItems : changedItems).Add(label);
        }

        static string BuildCourtPartyIdentity(string displayName, string side, string processRole)
            => string.Join(
                "|",
                NormalizeCourtPartyName(displayName),
                NormalizeOptional(side)?.ToLowerInvariant() ?? string.Empty,
                NormalizeCourtPartyName(processRole));

        bool IsCurrentCourtSyncSource(string? sourceUrl)
            => string.Equals(
                NormalizeOptional(sourceUrl),
                NormalizeOptional(courtData.SourceUrl),
                StringComparison.OrdinalIgnoreCase);

        static bool UpdateCourtEventString(string currentValue, string sourceValue, Action<string> setValue, int maxLength)
        {
            var normalized = NormalizeOptional(sourceValue);
            if (normalized is null)
            {
                return false;
            }

            var next = Truncate(normalized, maxLength);
            if (string.Equals(currentValue, next, StringComparison.Ordinal))
            {
                return false;
            }

            setValue(next);
            return true;
        }

    }

    private static bool CourtEventMatchesSudrfMovement(
        ClientCaseCourtEvent existing,
        DateTime scheduledAt,
        string title,
        SudrfCourtCaseData courtData,
        SudrfCourtMovementEvent movement)
    {
        if (existing.ScheduledAt != scheduledAt)
        {
            return false;
        }

        // Time and title are not an identity: separate courts or instances may
        // schedule hearings for the same case at exactly the same moment.
        if (ConflictingCourtSyncIdentity(existing.CourtInstance, courtData.Instance)
            || ConflictingCourtSyncIdentity(existing.CourtCaseNumber, courtData.CaseNumber)
            || ConflictingCourtSyncIdentity(existing.CourtName, courtData.CourtName)
            || (string.Equals(existing.SourceType, "sudrf", StringComparison.OrdinalIgnoreCase)
                && ConflictingCourtSyncIdentity(existing.SourceUrl, courtData.SourceUrl)))
        {
            return false;
        }

        var existingTitle = NormalizeCourtSyncText(existing.Title);
        var sourceTitle = NormalizeCourtSyncText(title);
        if (string.Equals(existingTitle, sourceTitle, StringComparison.OrdinalIgnoreCase))
        {
            return true;
        }

        var sourceIsHearing = title.Contains("судебное заседание", StringComparison.OrdinalIgnoreCase);
        var existingIsHearing =
            string.Equals(existing.EventType, CourtSyncNormalization.EventTypes.Hearing, StringComparison.OrdinalIgnoreCase)
            || existingTitle.Contains("судебное заседание", StringComparison.OrdinalIgnoreCase);
        if (!sourceIsHearing || !existingIsHearing)
        {
            return false;
        }

        if (string.Equals(existing.SourceType, "sudrf", StringComparison.OrdinalIgnoreCase))
        {
            return true;
        }

        return SameNormalizedCourtSyncText(existing.CourtCaseNumber, courtData.CaseNumber)
            || SameNormalizedCourtSyncText(existing.Courtroom, movement.Place)
            || SameNormalizedCourtSyncText(existing.CourtName, courtData.CourtName);
    }

    private static bool ConflictingCourtSyncIdentity(string? left, string? right)
    {
        var normalizedLeft = NormalizeCourtSyncText(left);
        var normalizedRight = NormalizeCourtSyncText(right);
        return normalizedLeft.Length > 0
            && normalizedRight.Length > 0
            && !string.Equals(normalizedLeft, normalizedRight, StringComparison.Ordinal);
    }

    private static string ResolveSudrfCourtEventType(SudrfCourtMovementEvent movement)
    {
        var text = $"{movement.Title} {movement.Result} {movement.Reason}";
        if (ContainsCourtSyncText(text, "приостанов"))
        {
            return CourtSyncNormalization.EventTypes.Suspension;
        }

        if (ContainsCourtSyncText(text, "отлож", "перенес"))
        {
            return CourtSyncNormalization.EventTypes.Postponement;
        }

        if (ContainsCourtSyncText(movement.Title, "регистрация иска", "принят к производству", "решение вопроса о принятии"))
        {
            return CourtSyncNormalization.EventTypes.Claim;
        }

        if (IsSudrfAppealMovement(text))
        {
            return CourtSyncNormalization.EventTypes.Movement;
        }

        if (ContainsCourtSyncText(
                text,
                "решение суда",
                "решение по делу",
                "вынесено решение",
                "мотивированное решение",
                "иск удовлетвор",
                "заявление удовлетвор",
                "жалоба удовлетвор",
                "в удовлетворении отказ",
                "производство прекращено",
                "оставлено без рассмотрения"))
        {
            return CourtSyncNormalization.EventTypes.Decision;
        }

        return movement.Title.Contains("судебное заседание", StringComparison.OrdinalIgnoreCase)
            ? CourtSyncNormalization.EventTypes.Hearing
            : CourtSyncNormalization.EventTypes.Movement;
    }

    private static string ResolveSudrfCourtMovementStatus(SudrfCourtMovementEvent movement, string eventType)
    {
        var sourceText = $"{movement.Result} {movement.Reason}";
        var status = CourtSyncNormalization.ResolveMovementStatusFromResult(sourceText);
        if (string.Equals(eventType, CourtSyncNormalization.EventTypes.Decision, StringComparison.OrdinalIgnoreCase)
            && !CourtSyncNormalization.IsConfirmedDecisionMovement(movement.Title, movement.Result, movement.Reason))
        {
            return status is CourtSyncNormalization.MovementStatuses.Postponed
                or CourtSyncNormalization.MovementStatuses.Cancelled
                ? status
                : CourtSyncNormalization.MovementStatuses.Scheduled;
        }

        if (status != CourtSyncNormalization.MovementStatuses.Scheduled)
        {
            return status;
        }

        return string.Equals(eventType, CourtSyncNormalization.EventTypes.Hearing, StringComparison.OrdinalIgnoreCase)
            ? status
            : CourtSyncNormalization.MovementStatuses.Completed;
    }

    private static string BuildSudrfCourtMovementResult(SudrfCourtMovementEvent movement)
    {
        if (string.IsNullOrWhiteSpace(movement.Result))
        {
            return movement.Reason;
        }

        return string.IsNullOrWhiteSpace(movement.Reason)
            ? movement.Result
            : $"{movement.Result}. Основание: {movement.Reason}";
    }

    private static bool ShouldNotifyAboutSyncedCourtEvent(ClientCaseCourtEvent courtEvent)
        => !string.Equals(courtEvent.EventType, CourtSyncNormalization.EventTypes.Movement, StringComparison.OrdinalIgnoreCase)
            && !string.Equals(courtEvent.EventType, CourtSyncNormalization.EventTypes.Claim, StringComparison.OrdinalIgnoreCase);

    private static bool ContainsCourtSyncText(string value, params string[] fragments)
        => fragments.Any(fragment => value.Contains(fragment, StringComparison.OrdinalIgnoreCase));

    private static bool IsSudrfAppealMovement(string value)
        => ContainsCourtSyncText(
            value,
            "апелляционная жалоба",
            "апелляционное представление",
            "кассационная жалоба",
            "обжалование",
            "обжалован",
            "обжалуется",
            "жалоба на решение");

    private async Task<int> SyncSudrfCourtActDeadlinesAsync(
        ClientCase clientCase,
        SudrfCourtCaseData courtData,
        SudrfCourtAct courtAct,
        string documentKey,
        string legacyDocumentKey,
        ClientCaseDocument? document,
        int? actorUserId,
        string actorName,
        DateTime checkedAt,
        IList<ClientCaseProceduralDeadline> existingDeadlines,
        ISet<string> currentDeadlineIdentities,
        ICollection<string> changedItems,
        ICollection<string> conflictItems,
        ISet<int> restoredDeadlineIds,
        ICollection<ClientCaseProceduralDeadline> associatedDeadlines,
        CancellationToken ct, ICollection<Func<Task>> notificationsAfterCommit,
        ICollection<CaseCourtNotificationRequest> notificationRequests)
    {
        if (!courtAct.ActDate.HasValue)
        {
            return 0;
        }

        var deadlineSpecs = BuildSudrfCourtActDeadlineSpecs(courtData, courtAct).ToList();
        if (deadlineSpecs.Count == 0)
        {
            return 0;
        }

        foreach (var spec in deadlineSpecs)
        {
            currentDeadlineIdentities.Add(BuildCourtDeadlineIdentity(documentKey, spec.DeadlineType));
            currentDeadlineIdentities.Add(BuildCourtDeadlineIdentity(legacyDocumentKey, spec.DeadlineType));
            if (document is not null)
                currentDeadlineIdentities.Add(BuildCourtDeadlineIdentity(document.Id, spec.DeadlineType));
        }

        var created = 0;
        var createdDeadlines = new List<ClientCaseProceduralDeadline>();
        foreach (var spec in deadlineSpecs)
        {
            // A deadline can outlive its optional summary link. Preserve historical
            // duplicates instead of choosing one and claiming their source silently.
            var matches = existingDeadlines.Where(item => item.DeadlineType == spec.DeadlineType
                && (item.SourceDocumentKey == documentKey || item.SourceDocumentKey == legacyDocumentKey
                    || document is not null && item.ClientCaseDocumentId == document.Id)).Take(2).ToArray();
            if (matches.Length > 1 || matches is [var inconsistent]
                && inconsistent.SourceDocumentKey is not null
                && inconsistent.SourceDocumentKey != documentKey && inconsistent.SourceDocumentKey != legacyDocumentKey)
            {
                conflictItems.Add($"неоднозначный источник процессуального срока «{spec.Title}» по судебному событию «{courtAct.Title}»");
                continue;
            }
            var existing = matches.SingleOrDefault();
            if (existing is not null)
            {
                associatedDeadlines.Add(existing);
                existing.SourceDocumentKey = documentKey;
                if (document is not null) existing.ClientCaseDocumentId = document.Id;
                existing.SourceUrl = Truncate(FirstNonEmpty(courtAct.SourceUrl, courtData.SourceUrl), 1000);
                existing.SourceCheckedAt = checkedAt;
                existing.SourceConfidence = "official-source";
                if (string.Equals(existing.Status, "archived", StringComparison.OrdinalIgnoreCase))
                {
                    existing.Status = "active";
                    existing.UpdatedAt = checkedAt;
                    existing.UpdatedByUserId = actorUserId;
                    existing.UpdatedByUserName = Truncate(actorName, 256);
                    changedItems.Add($"процессуальный срок «{existing.Title}» восстановлен из архива");
                    restoredDeadlineIds.Add(existing.Id);
                }

                continue;
            }

            var deadline = new ClientCaseProceduralDeadline
            {
                ClientCaseId = clientCase.Id,
                DeadlineType = spec.DeadlineType,
                Title = spec.Title,
                Description = spec.Description,
                DueAt = spec.DueAt,
                AllDay = true,
                Status = "active",
                WarningDaysBefore = 7,
                ClientCaseDocumentId = document?.Id,
                SourceType = "sudrf",
                SourceDocumentKey = documentKey,
                SourceUrl = Truncate(FirstNonEmpty(courtAct.SourceUrl, courtData.SourceUrl), 1000),
                SourceCheckedAt = checkedAt,
                SourceConfidence = "official-source",
                Notes = $"Создано автоматически по данным карточки ГАС «Правосудие». Текст судебного акта не загружен; проверьте срок по официальному документу. Событие: {courtAct.Title}.",
                CreatedAt = checkedAt,
                CreatedByUserId = actorUserId,
                CreatedByUserName = Truncate(actorName, 256),
                UpdatedAt = checkedAt,
                UpdatedByUserId = actorUserId,
                UpdatedByUserName = Truncate(actorName, 256),
            };
            _db.ClientCaseProceduralDeadlines.Add(deadline);
            existingDeadlines.Add(deadline);
            createdDeadlines.Add(deadline);
            associatedDeadlines.Add(deadline);
            created++;

            if (spec.DeadlineType == "appeal")
            {
                clientCase.CourtDecisionAt ??= courtAct.ActDate.Value.Date;
                clientCase.AppealDeadlineAt ??= spec.DueAt.Date;
            }
            else if (spec.DeadlineType == "cassation")
            {
                clientCase.CassationDeadlineAt ??= spec.DueAt.Date;
            }
        }

        if (created > 0)
        {
            AppendCaseEvent(clientCase, $"Предварительные процессуальные сроки по судебному событию «{courtAct.Title}» добавлены из ГАС «Правосудие». Текст судебного акта не загружен; проверьте срок по официальному документу. Добавлено: {created}.");
            await _db.SaveChangesAsync(ct);

            foreach (var deadline in createdDeadlines)
            {
                notificationsAfterCommit.Add(() => AddProceduralDeadlineUserNotificationsAsync(clientCase, deadline, "created", CourtNotificationActorId(actorUserId), actorName, ct));
                notificationRequests.Add(new("deadline", "created", null, deadline, false));
            }
        }

        return created;
    }

    private static string BuildCourtDeadlineIdentity(int documentId, string deadlineType)
        => $"{documentId}:{NormalizeOptional(deadlineType)?.ToLowerInvariant()}";

    private static string BuildCourtDeadlineIdentity(string documentKey, string deadlineType)
        => $"source:{documentKey}:{NormalizeOptional(deadlineType)?.ToLowerInvariant()}";

    private static IEnumerable<SudrfCourtActDeadlineSpec> BuildSudrfCourtActDeadlineSpecs(
        SudrfCourtCaseData courtData,
        SudrfCourtAct courtAct)
    {
        if (!courtAct.ActDate.HasValue)
        {
            yield break;
        }

        var title = courtAct.Title;
        var result = $"{courtAct.Title} {courtAct.Result}";
        if (courtData.Instance.Equals("appeal", StringComparison.OrdinalIgnoreCase)
            || result.Contains("апелляцион", StringComparison.OrdinalIgnoreCase))
        {
            var dueAt = ProceduralDeadlineCalculator.CalculateByMonths(courtAct.ActDate.Value, 3);
            yield return new SudrfCourtActDeadlineSpec(
                "cassation",
                "Срок кассационного обжалования",
                $"Предварительный срок рассчитан от даты судебного события «{title}» в ГАС «Правосудие». Проверьте по тексту судебного акта.",
                dueAt);
            yield break;
        }

        if (result.Contains("решение", StringComparison.OrdinalIgnoreCase))
        {
            var dueAt = ProceduralDeadlineCalculator.CalculateByMonths(courtAct.ActDate.Value, 1);
            yield return new SudrfCourtActDeadlineSpec(
                "appeal",
                "Срок апелляционного обжалования",
                $"Предварительный срок рассчитан от даты судебного события «{title}» в ГАС «Правосудие». Проверьте по тексту судебного акта.",
                dueAt);
        }
    }

    private static string BuildSudrfCourtActDocumentKey(SudrfCourtAct courtAct)
    {
        var hash = BuildStableCourtSyncHash(
            courtAct.SourceUrl,
            NormalizeCourtSyncText(courtAct.Title),
            courtAct.ActDate?.ToString("O", CultureInfo.InvariantCulture));
        return $"sudrf-act-{hash}";
    }

    private static string BuildLegacySudrfCourtActDocumentKey(SudrfCourtAct courtAct)
    {
        var raw = $"{courtAct.Title}|{courtAct.ActDate:yyyy-MM-dd}|{courtAct.Result}|{courtAct.SourceUrl}";
        var hash = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(raw))).ToLowerInvariant();
        return $"sudrf-act-{hash[..24]}";
    }

    private static string BuildSudrfCourtEventExternalKey(
        SudrfCourtCaseData courtData,
        DateTime sourceScheduledAt,
        string title)
        => $"sudrf-event-{BuildStableCourtSyncHash(
            courtData.SourceUrl,
            NormalizeCourtSyncText(courtData.CaseNumber),
            NormalizeCourtSyncText(courtData.Instance),
            sourceScheduledAt.ToString("O", CultureInfo.InvariantCulture),
            NormalizeCourtSyncText(title))}";

    private static string BuildStableCourtSyncHash(params string?[] parts)
    {
        var raw = string.Join(
            '\u001f',
            parts.Select(static part => NormalizeOptional(part)?.Trim() ?? string.Empty));
        return Convert
            .ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(raw)))
            .ToLowerInvariant()[..32];
    }

    private static string BuildSudrfCourtActFileName(SudrfCourtAct courtAct)
    {
        var date = courtAct.ActDate?.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture) ?? "без-даты";
        return $"{date} - Сводка - {courtAct.Title}.html";
    }

    private static string SanitizeCourtSummaryFileName(string fileName)
        => SanitizeFileName(new string(fileName.Select(c => char.IsControl(c) || "<>:\"/\\|?*".Contains(c) ? '_' : c).ToArray()));

    private static string BuildSudrfCourtActHtml(ClientCase clientCase, SudrfCourtCaseData courtData, SudrfCourtAct courtAct)
        => $"""
           <!doctype html>
           <html lang="ru">
           <head>
             <meta charset="utf-8">
             <title>Сводка судебного события: {Html(courtAct.Title)}</title>
           </head>
           <body>
             <h1>Сводка судебного события: {Html(courtAct.Title)}</h1>
             <p><strong>Это автоматически составленная сводка сведений судебной карточки, а не опубликованный текст судебного акта.</strong></p>
             <p><strong>Дело CRM:</strong> {Html(clientCase.Title)}</p>
             <p><strong>Суд:</strong> {Html(courtData.CourtName)}</p>
             <p><strong>Номер дела в суде:</strong> {Html(courtData.CaseNumber)}</p>
             <p><strong>Дата судебного события:</strong> {Html(FormatTemplateDate(courtAct.ActDate))}</p>
             <p><strong>Дата записи в карточке суда:</strong> {Html(FormatTemplateDate(courtAct.PostedAt))}</p>
             <p><strong>Результат:</strong> {Html(courtAct.Result)}</p>
             <p><strong>Источник:</strong> <a href="{Html(courtAct.SourceUrl)}">{Html(courtAct.SourceUrl)}</a></p>
             <hr>
             <p>{Html(courtAct.Summary)}</p>
           </body>
           </html>
           """;

    private static string FormatCourtSyncResult(CourtSyncApplyResult result)
    {
        var parts = new List<string>();
        if (result.NewItems.Count > 0)
        {
            parts.Add($"новые данные: {result.NewItems.Count}");
        }

        if (result.ChangedItems.Count > 0)
        {
            parts.Add($"измененные данные: {result.ChangedItems.Count}");
        }

        if (result.ChangedFields.Count > 0)
        {
            parts.Add($"обновлены поля: {string.Join(", ", result.ChangedFields.Distinct(StringComparer.OrdinalIgnoreCase))}");
        }

        if (result.CreatedCourtEvents > 0)
        {
            parts.Add($"добавлено судебных событий: {result.CreatedCourtEvents}");
        }

        if (result.UpdatedCourtEvents > 0)
        {
            parts.Add($"обновлено судебных событий: {result.UpdatedCourtEvents}");
        }

        if (result.CreatedCourtParties > 0)
        {
            parts.Add($"добавлено участников процесса: {result.CreatedCourtParties}");
        }

        if (result.CreatedCourtActDocuments > 0)
        {
            parts.Add($"добавлено сводок судебных событий: {result.CreatedCourtActDocuments}");
        }

        if (result.CreatedProceduralDeadlines > 0)
        {
            parts.Add($"добавлено процессуальных сроков: {result.CreatedProceduralDeadlines}");
        }

        if (result.PendingCourtActDocuments > 0)
            parts.Add($"ожидают обязательных копий сводки судебных событий: {result.PendingCourtActDocuments}; сроки и напоминания сохранены");

        if (result.RemovedItems.Count > 0)
        {
            parts.Add($"исчезло из источника: {result.RemovedItems.Count}");
        }

        if (result.ConflictItems.Count > 0)
        {
            parts.Add($"требует проверки конфликтов: {result.ConflictItems.Count}");
        }

        return string.Join("; ", parts) + ".";
    }

    private static IReadOnlyList<SudrfCourtPartyCandidate> BuildSudrfCourtPartyCandidates(
        IReadOnlyList<SudrfCourtParticipant> participants)
    {
        var candidates = new List<SudrfCourtPartyCandidate>();
        foreach (var participant in participants)
        {
            var name = NormalizeOptional(participant.Name);
            if (name is null)
            {
                continue;
            }

            var side = CourtSyncNormalization.ResolvePartySideFromRole(participant.Role);
            var processRole = Truncate(NormalizeOptional(participant.Role) ?? "Участник процесса", 120);
            var notesParts = new List<string> { "Добавлено из ГАС «Правосудие»." };
            if (!string.IsNullOrWhiteSpace(participant.Role))
            {
                notesParts.Add($"Роль на сайте суда: {participant.Role}.");
            }

            if (!string.IsNullOrWhiteSpace(participant.Details))
            {
                notesParts.Add(participant.Details);
            }

            candidates.Add(new SudrfCourtPartyCandidate(
                Truncate(name, 300),
                side,
                processRole,
                string.Empty,
                Truncate(string.Join(' ', notesParts), 1000)));
        }

        return candidates
            .GroupBy(static item => new
            {
                Name = NormalizeCourtPartyName(item.DisplayName),
                item.Side,
                Role = NormalizeCourtPartyName(item.ProcessRole),
            })
            .Select(static group => group.First())
            .ToList();
    }

    private static string NormalizeCourtPartyName(string value)
        => NormalizeHistoryText(value).ToUpperInvariant();

    private static string JoinParticipants(
        IReadOnlyList<SudrfCourtParticipant> participants,
        params string[] roleMarkers)
    {
        var names = participants
            .Where(item => roleMarkers.Any(marker => item.Role.Contains(marker, StringComparison.OrdinalIgnoreCase)))
            .Select(static item => item.Name)
            .Where(static name => !string.IsNullOrWhiteSpace(name))
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .ToList();

        return string.Join("; ", names);
    }

    [HttpPost]
    public async Task<IActionResult> Create([FromBody] ClientCase model, CancellationToken ct)
    {
        IReadOnlyList<long> queuedCaseNotifications = [];
        var result = await CaseEditTransaction.RunCreateAsync(_db, User, model, async () =>
        {
            if (!IsValidOurCourtRole(model.OurCourtRole)) return BadRequest("Укажите допустимую роль в судебном деле.");
            if (!IsValidCourtPartyIdentifiers(model)) return BadRequest("ИНН должен содержать 10 или 12 цифр, ОГРН/ОГРНИП — 13 или 15 цифр.");
            if (!IsValidCourtAmounts(model)) return BadRequest("Судебные суммы должны быть неотрицательными и содержать не более двух знаков после запятой.");
            if (ClientCaseWritSubmissionRules.Validate(model.ClearExecutiveWritReceivedAt ? null : model.ExecutiveWritReceivedAt,
                    model.ClearExecutiveWritSubmission ? null : model.ExecutiveWritSubmittedAt,
                    model.ClearExecutiveWritSubmission ? null : model.ExecutiveWritSubmittedTo) is { } writError) return BadRequest(writError);
            if (!TryNormalizeInactivityReminderState(
                    model.InactivityRemindersEnabled,
                    model.InactivityRemindersDisabledReason,
                    existingReason: null,
                    requireNewReason: !model.InactivityRemindersEnabled,
                    out var inactivityDisabledReason,
                    out var inactivityValidationError))
            {
                return BadRequest(inactivityValidationError);
            }
            model.InactivityRemindersDisabledReason = inactivityDisabledReason;
            ApplyCaseDetails(model, model);
            if (!await CanViewCaseFinanceAsync(ct))
            {
                model.FeeAmount = 0m;
            }
            _db.ClientCases.Add(model);
            await _db.SaveChangesAsync(ct);
            await ClientCaseDeadlineTaskSyncService.SyncAsync(_db, model.Id, User.GetUserId(), User.GetDisplayName(), ct);
            if (_notificationService is IDurableCourtNotificationService)
                queuedCaseNotifications = await new CaseCourtNotificationQueue(_db).EnqueueCaseEditAsync(model, null, null,
                    User.GetUserId() ?? 0, User.GetDisplayName(), ct);
            return Created($"/api/v2/cases/{model.Id}", CaseEditSnapshot.ForReply(model));
        }, ct);
        if (result is not CreatedResult) return result;
        if (_notificationService is IDurableCourtNotificationService durable)
            await DispatchAcceptedCaseEditNotificationsAsync(queuedCaseNotifications, durable, ct);
        else
        {
            IReadOnlyCollection<int>? caseNotificationRecipients = null;
            if (_notificationService is not null
                && !ClientCaseStageClassifier.IsPretrial(model)
                && model.NextHearingAt.HasValue)
            {
                caseNotificationRecipients ??= await ResolveCaseNotificationRecipientIdsAsync(model.Id, ct);
                await _notificationService.NotifyCaseHearingDateChangedAsync(
                    model,
                    null,
                    model.NextHearingAt.Value,
                    User.GetDisplayName(),
                    User.GetUserId() ?? 0,
                    caseNotificationRecipients,
                    DateTime.UtcNow,
                    ct);
            }
            if (_notificationService is not null
                && !ClientCaseStageClassifier.IsPretrial(model)
                && model.CourtDecisionAt.HasValue)
            {
                caseNotificationRecipients ??= await ResolveCaseNotificationRecipientIdsAsync(model.Id, ct);
                await _notificationService.NotifyCaseDecisionDateChangedAsync(
                    model,
                    null,
                    model.CourtDecisionAt,
                    User.GetDisplayName(),
                    User.GetUserId() ?? 0,
                    caseNotificationRecipients,
                    DateTime.UtcNow,
                    ct);
            }
            await _realtimePublisher.PublishTaskJournalChangedAsync(ct);
        }
        return result;
    }

    [HttpPut("{id:int}")]
    [HttpPut("{id:int}/checked")]
    public Task<IActionResult> UpdateWithSource(int id, [FromBody] CaseEditRequest model, CancellationToken ct)
        => model.ExpectedSource is null
            ? Task.FromResult<IActionResult>(BadRequest(new { message = "Для сохранения нужны исходные данные дела. Обновите карточку." }))
            : Update(id, model, ct, model.ExpectedSource);

    // In-process business entry point; HTTP commands must use UpdateWithSource.
    [NonAction]
    public async Task<IActionResult> Update(int id, ClientCase model, CancellationToken ct, ClientCase? expectedSource = null)
    {
        DateTime? previousNextHearingAt = null, previousCourtDecisionAt = null;
        IReadOnlyList<long> queuedCaseNotifications = [];
        var result = await CaseEditTransaction.RunAsync(_db, User, id, async (e, access) =>
        {
            _casesAccessTask = Task.FromResult<SectionAccessContext?>(access);
            _canViewCaseFinanceTask = null;
            var canViewFinance = await CanViewCaseFinanceAsync(ct);
            if (expectedSource is not null && !CaseEditSnapshot.TryMerge(e, model, expectedSource, canViewFinance, legacy: false))
                return Conflict(new { message = "Дело изменилось после открытия редактора. Обновите данные перед сохранением." });
            var visibility = access.Visibility;
            var validation = await CaseEditTransaction.ValidateEditedLinksAsync(_db, e, model, visibility, ct);
            if (validation is not null) return validation;
            if (!IsValidOurCourtRole(model.OurCourtRole)) return BadRequest("Укажите допустимую роль в судебном деле.");
            if (!IsValidCourtPartyIdentifiers(model)) return BadRequest("ИНН должен содержать 10 или 12 цифр, ОГРН/ОГРНИП — 13 или 15 цифр.");
            if (!IsValidCourtAmounts(model)) return BadRequest("Судебные суммы должны быть неотрицательными и содержать не более двух знаков после запятой.");
            var submittedAt = model.ClearExecutiveWritSubmission ? null : model.ExecutiveWritSubmittedAt ?? e.ExecutiveWritSubmittedAt;
            var submittedTo = model.ClearExecutiveWritSubmission ? null : model.ExecutiveWritSubmittedTo ?? e.ExecutiveWritSubmittedTo;
            var receivedAt = model.ClearExecutiveWritReceivedAt ? null : model.ExecutiveWritReceivedAt ?? e.ExecutiveWritReceivedAt;
            if (ClientCaseWritSubmissionRules.ValidateEdit(e, receivedAt, submittedAt, submittedTo) is { } writError) return BadRequest(writError);
            var inactivityStateChanged = e.InactivityRemindersEnabled != model.InactivityRemindersEnabled;
            if (!TryNormalizeInactivityReminderState(
                    model.InactivityRemindersEnabled,
                    model.InactivityRemindersDisabledReason,
                    e.InactivityRemindersDisabledReason,
                    requireNewReason: inactivityStateChanged && !model.InactivityRemindersEnabled,
                    out var inactivityDisabledReason,
                    out var inactivityValidationError))
            {
                return BadRequest(inactivityValidationError);
            }
            model.InactivityRemindersDisabledReason = inactivityDisabledReason;

            var shouldCloseLinkedTasks = !IsFinishedCaseStatus(e.Status) && IsFinishedCaseStatus(model.Status);
            var shouldCancelFinalReport = IsFinishedCaseStatus(e.Status) && !IsFinishedCaseStatus(model.Status);
            var isCourtCase = shouldCloseLinkedTasks && (ClientCaseFinalReportTaskService.HasCourtFields(model)
                || (await ClientCaseFinalReportTaskService.FilterCourtCaseIdsAsync(_db, [e], ct)).Contains(e.Id));
            var finalReportAssignee = isCourtCase
                ? await ClientCaseFinalReportTaskService.ResolveAssigneeAsync(_db, ct)
                : null;
            if (isCourtCase && finalReportAssignee is null)
            {
                return BadRequest("Перед закрытием дела выберите в настройках журнала задач ответственного за итоговые отчёты с доступом ко всем делам.");
            }
            if (finalReportAssignee is not null && finalReportAssignee.Id != User.GetUserId())
                await CaseEditTransaction.LockUserAccessAsync(_db, finalReportAssignee.Id, ct);
            previousNextHearingAt = e.NextHearingAt;
            previousCourtDecisionAt = e.CourtDecisionAt;
            var previousWritSubmittedAt = e.ExecutiveWritSubmittedAt;
            var previousWritSubmittedTo = e.ExecutiveWritSubmittedTo;
            var previousFeeAmount = e.FeeAmount;
            e.Title = model.Title;
            e.Description = model.Description;
            e.Status = model.Status;
            e.ClientId = model.ClientId;
            e.LegalEntityId = model.LegalEntityId;
            var previousHiddenFromExecutor = e.IsHiddenFromExecutor;
            ApplyCaseDetails(e, model, preserveExistingText: true);
            CaseConfirmationResetPersistence.Apply(_db, e);
            if (previousWritSubmittedAt != e.ExecutiveWritSubmittedAt
                || !string.Equals(previousWritSubmittedTo, e.ExecutiveWritSubmittedTo, StringComparison.Ordinal))
            {
                var destination = e.ExecutiveWritSubmittedTo == "bank" ? "банк" : "ФССП";
                AppendCaseEvent(e, e.ExecutiveWritSubmittedAt.HasValue
                    ? $"Исполнительный лист подан {e.ExecutiveWritSubmittedAt.Value:dd.MM.yyyy} в {destination}. Отметил: {User.GetDisplayName()}."
                    : $"Отметка о подаче исполнительного листа снята. Изменил: {User.GetDisplayName()}.");
            }
            if (!canViewFinance)
            {
                e.FeeAmount = previousFeeAmount;
            }
            ApplyCaseControlState(e, model.IsUnderControl, User.GetUserId(), User.GetDisplayName());
            if (previousHiddenFromExecutor != e.IsHiddenFromExecutor)
            {
                ApplyHiddenFromExecutorMetadata(e, e.IsHiddenFromExecutor, User.GetUserId(), User.GetDisplayName());
            }
            if (inactivityStateChanged)
            {
                var inactivityAuditReason = e.InactivityRemindersEnabled
                    ? "Автоконтроль дела включен."
                    : $"Автоконтроль дела выключен. Причина: {e.InactivityRemindersDisabledReason}";
                AppendCaseEvent(e, $"{inactivityAuditReason} Изменил: {User.GetDisplayName()}.");
                _db.SetAuditReason(inactivityAuditReason);
            }

            await CaseEditTransaction.LockLinkedTasksAsync(_db, [e.Id], ct);
            if (shouldCloseLinkedTasks)
            {
                await ClientCaseTaskSyncService.CloseActiveTasksForClosedCaseAsync(_db, e.Id, User.GetUserId(), User.GetDisplayName(), ct);
                if (isCourtCase)
                {
                    await ClientCaseFinalReportTaskService.CreateForClosedCasesAsync(_db, [e.Id], finalReportAssignee!, User.GetUserId(), User.GetDisplayName(), ct);
                }
            }
            if (shouldCancelFinalReport)
            {
                await ClientCaseFinalReportTaskService.CancelForReopenedCasesAsync(_db, [e.Id], User.GetUserId(), User.GetDisplayName(), ct);
            }

            await _db.SaveChangesAsync(ct);
            await ClientCaseDeadlineTaskSyncService.SyncAsync(_db, e.Id, User.GetUserId(), User.GetDisplayName(), ct);
            await _db.Entry(e).ReloadAsync(ct);
            if (_notificationService is IDurableCourtNotificationService)
                queuedCaseNotifications = await new CaseCourtNotificationQueue(_db).EnqueueCaseEditAsync(e, previousNextHearingAt, previousCourtDecisionAt,
                    User.GetUserId() ?? 0, User.GetDisplayName(), ct);
            return Ok(e);
        }, ct);
        if (result is not OkObjectResult { Value: ClientCase savedCase }) return result;
        if (_notificationService is IDurableCourtNotificationService durable)
            await DispatchAcceptedCaseEditNotificationsAsync(queuedCaseNotifications, durable, ct);
        else
        {
            IReadOnlyCollection<int>? caseNotificationRecipients = null;
            if (_notificationService is not null
                && !ClientCaseStageClassifier.IsPretrial(savedCase)
                && savedCase.NextHearingAt.HasValue
                && previousNextHearingAt != savedCase.NextHearingAt)
            {
                caseNotificationRecipients ??= await ResolveCaseNotificationRecipientIdsAsync(savedCase.Id, ct);
                await _notificationService.NotifyCaseHearingDateChangedAsync(
                    savedCase,
                    previousNextHearingAt,
                    savedCase.NextHearingAt.Value,
                    User.GetDisplayName(),
                    User.GetUserId() ?? 0,
                    caseNotificationRecipients,
                    DateTime.UtcNow,
                    ct);
            }
            if (_notificationService is not null
                && !ClientCaseStageClassifier.IsPretrial(savedCase)
                && previousCourtDecisionAt?.Date != savedCase.CourtDecisionAt?.Date)
            {
                caseNotificationRecipients ??= await ResolveCaseNotificationRecipientIdsAsync(savedCase.Id, ct);
                await _notificationService.NotifyCaseDecisionDateChangedAsync(
                    savedCase,
                    previousCourtDecisionAt,
                    savedCase.CourtDecisionAt,
                    User.GetDisplayName(),
                    User.GetUserId() ?? 0,
                    caseNotificationRecipients,
                    DateTime.UtcNow,
                    ct);
            }
            await _realtimePublisher.PublishTaskJournalChangedAsync(ct);
        }
        var reply = SelectRegistryCaseRows(new[] { savedCase }.AsQueryable()).Single();
        if (!await CanViewCaseFinanceAsync(ct)) HideCaseFinanceData([reply]);
        reply.CanRevealSensitiveData = true;
        PopulateResponsibleViewAliases([reply]);
        return Ok(reply);
    }

    [HttpPatch("{id:int}/control")]
    public async Task<IActionResult> UpdateControl(int id, [FromBody] UpdateClientCaseControlRequest request, CancellationToken ct)
    {
        if (await RequireCasesPermissionAsync(static permission => permission.CanEdit, ct) is { } forbidden)
        {
            return forbidden;
        }

        var visibility = await ResolveCasesVisibilityAsync(ct);
        if (visibility is null)
        {
            return Unauthorized();
        }

        var clientCase = await _db.ClientCases
            .ApplyClientCaseVisibility(visibility)
            .FirstOrDefaultAsync(item => item.Id == id, ct);
        if (clientCase is null)
        {
            return NotFound();
        }

        if (!ApplyCaseControlState(clientCase, request.IsUnderControl, User.GetUserId(), User.GetDisplayName()))
        {
            return Ok(clientCase);
        }

        AppendCaseEvent(
            clientCase,
            request.IsUnderControl
                ? $"Дело поставлено на контроль. Автор: {User.GetDisplayName()}."
                : $"Дело снято с контроля. Автор: {User.GetDisplayName()}.");
        _db.SetAuditReason(request.IsUnderControl
            ? $"Дело поставлено на контроль: {clientCase.Title}"
            : $"Дело снято с контроля: {clientCase.Title}");
        await _db.SaveChangesAsync(ct);
        return Ok(clientCase);
    }

    [HttpDelete("{id:int}")]
    public async Task<IActionResult> Delete(int id, CancellationToken ct)
    {
        var result = await CaseEditTransaction.RunDeleteAsync(_db, User, id, async (e, _) =>
        {
            if (await ContractTerminationConfirmationState.IsWaitingForCaseAsync(_db, id, ct))
                return Conflict(new { message = "По делу ожидается письменное подтверждение расторжения договора." });
            if (await _db.ContractTerminationProcesses.AsNoTracking().AnyAsync(process => process.ConfirmationCaseId == id, ct))
                return Conflict(new { message = "В деле есть документ, приложенный к расторжению договора. Его нужно сохранить." });
            if (await _db.ContractTerminationReconciliationSignatureExceptions.AsNoTracking().AnyAsync(approval => approval.CaseId == id, ct))
                return Conflict(new { message = "В деле сохранена переписка к решению о расторжении договора." });
            if (await _db.ContractTerminationReconciliationDisputeProtocols.AsNoTracking().AnyAsync(protocol =>
                    protocol.SignedCaseId == id || protocol.ProtocolCaseId == id, ct))
                return Conflict(new { message = "В деле есть акт сверки или протокол разногласий при расторжении. Эти документы нужно сохранить." });
            if (await _db.BankLateInvoiceReceipts.IgnoreQueryFilters().AsNoTracking().AnyAsync(receipt => receipt.ConsentDocument != null
                    && receipt.ConsentDocument.ClientCaseId == id, ct))
                return Conflict(new { message = "В деле есть согласие клиента на зачисление на баланс. Его нужно сохранить." });
            // Soft-deleted cases can be restored from the audit; their document
            // objects must stay intact. A hard delete follows attachment retention.
            if (!_db.UseObjectAuditModel && _productStorageDeletion is not null)
            {
                var lastId = 0;
                while (true)
                {
                    var documents = await _db.ClientCaseDocuments.AsNoTracking().Where(d => d.ClientCaseId == id && d.Id > lastId)
                        .OrderBy(d => d.Id).Take(128).ToListAsync(ct);
                    if (documents.Count == 0) break;
                    foreach (var document in documents)
                    {
                        var deletion = await _productStorageDeletion.DeleteAsync(LegacyStorageSources.CaseDocuments,
                            document.Id, document.OriginalFileName, document.ContentType,
                            _caseDocumentStorage.ResolvePath(document.StoragePath), User.GetUserId(), ct);
                        if (deletion is not ("legacy" or "deleted"))
                            return StatusCode(deletion == "conflict" ? 409 : 503,
                                new { message = "Не удалось безопасно удалить документы. Дело и связи платежей сохранены." });
                        lastId = document.Id;
                    }
                }
            }

            var payments = await _db.Payments.Where(p => p.ClientCaseId == id).ToListAsync(ct);
            foreach (var p in payments) p.ClientCaseId = null;
            await _db.SaveChangesAsync(ct);

            var cascadeTiming = _db.ChangeTracker.CascadeDeleteTiming;
            try
            {
                if (_db.UseObjectAuditModel) _db.ChangeTracker.CascadeDeleteTiming = CascadeTiming.OnSaveChanges;
                _db.ClientCases.Remove(e);
                await _db.SaveChangesAsync(ct);
            }
            finally
            {
                _db.ChangeTracker.CascadeDeleteTiming = cascadeTiming;
            }
            return NoContent();
        }, ct);
        if (result is NoContentResult) await _realtimePublisher.PublishTaskJournalChangedAsync(ct);
        return result;
    }

    [HttpPost("bulk-update")]
    public async Task<IActionResult> BulkUpdate([FromBody] BulkUpdateCasesRequest request, CancellationToken ct)
    {
        var ids = (request.Ids ?? Array.Empty<int>()).Where(id => id > 0).Distinct().Take(501).Order().ToArray();
        var changedCasesCount = 0;
        var result = await CaseEditTransaction.RunManyAsync(_db, User, ids, async (cases, access) =>
        {
            if (request.Status.HasValue && !Enum.IsDefined(request.Status.Value)) return BadRequest("Некорректный статус дела.");
            var nextStage = NormalizeOptional(request.Stage);
            var nextPriority = NormalizeOptional(request.Priority);
            if (request.Status is null
                && !request.ResponsibleUserId.HasValue
                && nextStage is null
                && nextPriority is null
                && !request.IsHiddenFromExecutor.HasValue
                && !request.InactivityRemindersEnabled.HasValue
                && !request.IsUnderControl.HasValue)
            {
                return BadRequest("Укажите новый статус, ответственного, стадию, приоритет, режим доступа, автоконтроль или контроль.");
            }

            User? nextResponsible = null;
            if (request.ResponsibleUserId.HasValue)
            {
                await CaseEditTransaction.LockUsersAsync(_db, [request.ResponsibleUserId.Value], ct);
                nextResponsible = await _db.Users
                    .AsNoTracking()
                    .FirstOrDefaultAsync(user => user.Id == request.ResponsibleUserId.Value && user.IsActive, ct);
            }

            if (request.ResponsibleUserId.HasValue && nextResponsible is null)
            {
                return BadRequest($"Unknown responsibleUserId {request.ResponsibleUserId.Value}");
            }

            if (nextStage is not null && nextStage.Length > 160)
            {
                return BadRequest("Стадия дела слишком длинная.");
            }

            if (nextPriority is not null && !AllowedCasePriorities.Contains(nextPriority))
            {
                return BadRequest("Некорректный приоритет дела.");
            }

            var requiresInactivityDisableReason =
                request.InactivityRemindersEnabled == false &&
                cases.Any(item => item.InactivityRemindersEnabled);
            if (requiresInactivityDisableReason &&
                string.IsNullOrWhiteSpace(request.InactivityRemindersDisabledReason))
            {
                return BadRequest("Укажите причину выключения автоконтроля.");
            }
            var inactivityDisabledReason = request.InactivityRemindersEnabled == false
                ? Truncate(request.InactivityRemindersDisabledReason?.Trim() ?? string.Empty, 1000)
                : string.Empty;

            var casesClosedByUpdate = new List<int>();
            var casesReopenedByUpdate = new List<int>();
            var courtCaseIds = request.Status.HasValue && IsFinishedCaseStatus(request.Status.Value)
                ? await ClientCaseFinalReportTaskService.FilterCourtCaseIdsAsync(_db, cases, ct)
                : [];
            var requiresFinalReportAssignee = request.Status.HasValue && IsFinishedCaseStatus(request.Status.Value)
                && cases.Any(item => !IsFinishedCaseStatus(item.Status) && courtCaseIds.Contains(item.Id));
            var finalReportAssignee = request.Status.HasValue && IsFinishedCaseStatus(request.Status.Value)
                && requiresFinalReportAssignee
                    ? await ClientCaseFinalReportTaskService.ResolveAssigneeAsync(_db, ct)
                    : null;
            if (requiresFinalReportAssignee && finalReportAssignee is null)
            {
                return BadRequest("Перед закрытием дел выберите в настройках журнала задач ответственного за итоговые отчёты с доступом ко всем делам.");
            }
            if (finalReportAssignee is not null && finalReportAssignee.Id != User.GetUserId())
                await CaseEditTransaction.LockUserAccessAsync(_db, finalReportAssignee.Id, ct);

            var actorUserId = User.GetUserId();
            var actorName = User.GetDisplayName();
            foreach (var item in cases)
            {
                var changes = new List<string>();
                if (request.Status is not null)
                {
                    if (!IsFinishedCaseStatus(item.Status) && IsFinishedCaseStatus(request.Status.Value))
                    {
                        casesClosedByUpdate.Add(item.Id);
                    }
                    if (IsFinishedCaseStatus(item.Status) && !IsFinishedCaseStatus(request.Status.Value))
                    {
                        casesReopenedByUpdate.Add(item.Id);
                    }

                    if (item.Status != request.Status.Value)
                    {
                        changes.Add($"статус «{FormatCaseStatus(item.Status)}» → «{FormatCaseStatus(request.Status.Value)}»");
                        item.Status = request.Status.Value;
                    }
                }

                if (request.ResponsibleUserId.HasValue)
                {
                    if (item.ResponsibleUserId != request.ResponsibleUserId.Value)
                    {
                        changes.Add($"ответственный «{FormatCaseResponsible(item.ResponsibleUser)}» → «{FormatCaseResponsible(nextResponsible)}»");
                        item.ResponsibleUserId = request.ResponsibleUserId.Value;
                    }
                }

                if (nextStage is not null && !string.Equals(item.Stage, nextStage, StringComparison.Ordinal))
                {
                    changes.Add($"стадия «{FormatCaseTextValue(item.Stage)}» → «{nextStage}»");
                    item.Stage = nextStage;
                }

                if (nextPriority is not null && !string.Equals(item.Priority, nextPriority, StringComparison.OrdinalIgnoreCase))
                {
                    changes.Add($"приоритет «{FormatCasePriority(item.Priority)}» → «{FormatCasePriority(nextPriority)}»");
                    item.Priority = nextPriority;
                }

                if (request.IsHiddenFromExecutor.HasValue && item.IsHiddenFromExecutor != request.IsHiddenFromExecutor.Value)
                {
                    var nextHidden = request.IsHiddenFromExecutor.Value;
                    changes.Add(nextHidden ? "доступ: скрыто от исполнителя" : "доступ: открыто исполнителю");
                    item.IsHiddenFromExecutor = nextHidden;
                    if (nextHidden)
                    {
                        ApplyHiddenFromExecutorMetadata(item, true, actorUserId, actorName);
                    }
                    else
                    {
                        ApplyHiddenFromExecutorMetadata(item, false, actorUserId, actorName);
                    }
                }

                if (request.InactivityRemindersEnabled.HasValue && item.InactivityRemindersEnabled != request.InactivityRemindersEnabled.Value)
                {
                    var nextEnabled = request.InactivityRemindersEnabled.Value;
                    changes.Add(nextEnabled
                        ? "автоконтроль: включен"
                        : $"автоконтроль: выключен, причина «{inactivityDisabledReason}»");
                    item.InactivityRemindersEnabled = nextEnabled;
                    item.InactivityRemindersDisabledReason = nextEnabled ? string.Empty : inactivityDisabledReason;
                }

                if (request.IsUnderControl.HasValue && ApplyCaseControlState(item, request.IsUnderControl.Value, actorUserId, actorName))
                {
                    changes.Add(request.IsUnderControl.Value ? "контроль: включен" : "контроль: выключен");
                }

                if (changes.Count > 0)
                {
                    changedCasesCount++;
                    AppendCaseEvent(item, $"Массовое изменение: {string.Join("; ", changes)}. Изменил: {actorName}.");
                }
            }

            if (changedCasesCount > 0)
            {
                _db.SetAuditReason(BuildBulkUpdateAuditReason(request, nextResponsible, nextStage, nextPriority, changedCasesCount));
            }

            await CaseEditTransaction.LockLinkedTasksAsync(_db, casesClosedByUpdate.Concat(casesReopenedByUpdate).Distinct().Order().ToArray(), ct);
            if (casesClosedByUpdate.Count > 0)
            {
                await ClientCaseTaskSyncService.CloseActiveTasksForClosedCasesAsync(_db, casesClosedByUpdate, User.GetUserId(), User.GetDisplayName(), ct);
                var courtCasesClosedByUpdate = casesClosedByUpdate.Where(courtCaseIds.Contains).ToArray();
                if (courtCasesClosedByUpdate.Length > 0)
                {
                    await ClientCaseFinalReportTaskService.CreateForClosedCasesAsync(_db, courtCasesClosedByUpdate, finalReportAssignee!, actorUserId, actorName, ct);
                }
            }
            if (casesReopenedByUpdate.Count > 0)
            {
                await ClientCaseFinalReportTaskService.CancelForReopenedCasesAsync(_db, casesReopenedByUpdate, actorUserId, actorName, ct);
            }

            await _db.SaveChangesAsync(ct);
            return Ok(new { updated = cases.Count, requested = ids.Length });
        }, ct);
        if (result is OkObjectResult && changedCasesCount > 0) await _realtimePublisher.PublishTaskJournalChangedAsync(ct);
        return result;
    }

    private static void ApplyCaseDetails(ClientCase target, ClientCase source, bool preserveExistingText = false)
    {
        string Text(string? existing, string? incoming) => preserveExistingText && string.Equals(existing, incoming, StringComparison.Ordinal)
            ? existing!
            : incoming?.Trim() ?? string.Empty;

        var previousCourtDecisionAt = target.CourtDecisionAt;
        var previousAppealDeadlineAt = target.AppealDeadlineAt;
        var previousCassationDeadlineAt = target.CassationDeadlineAt;

        target.CaseNumber = Text(target.CaseNumber, source.CaseNumber);
        target.CaseType = Text(target.CaseType, source.CaseType);
        target.Stage = Text(target.Stage, source.Stage);
        target.ResponsibleUserId = source.ResponsibleUserId;
        target.StartDate = source.StartDate;
        target.DueDate = source.DueDate;
        target.FeeAmount = source.FeeAmount;
        target.Priority = string.IsNullOrWhiteSpace(source.Priority) ? "normal" : source.Priority.Trim();
        target.CourtName = Text(target.CourtName, source.CourtName);
        // Старые клиенты не передают поле: при обновлении сохраняем уже выбранную роль.
        if (source.OurCourtRole is not null)
        {
            target.OurCourtRole = source.OurCourtRole.Trim().ToLowerInvariant();
        }
        if (source.CourtClaimAmount.HasValue) target.CourtClaimAmount = source.CourtClaimAmount;
        else if (source.ClearCourtClaimAmount) target.CourtClaimAmount = null;
        if (source.CourtAwardedAmount.HasValue) target.CourtAwardedAmount = source.CourtAwardedAmount;
        else if (source.ClearCourtAwardedAmount) target.CourtAwardedAmount = null;
        if (source.CourtStateFeeAmount.HasValue) target.CourtStateFeeAmount = source.CourtStateFeeAmount;
        else if (source.ClearCourtStateFeeAmount) target.CourtStateFeeAmount = null;
        target.CourtCaseNumber = Text(target.CourtCaseNumber, source.CourtCaseNumber);
        target.JudicialUid = Text(target.JudicialUid, source.JudicialUid);
        target.CourtUrl = Text(target.CourtUrl, source.CourtUrl);
        if (target.NextHearingAt != source.NextHearingAt)
        {
            ResetNextHearingConfirmation(target);
        }
        target.NextHearingAt = source.NextHearingAt;
        target.Claimant = Text(target.Claimant, source.Claimant);
        if (source.ClaimantInn is not null) target.ClaimantInn = Text(target.ClaimantInn, source.ClaimantInn);
        if (source.ClaimantOgrn is not null) target.ClaimantOgrn = Text(target.ClaimantOgrn, source.ClaimantOgrn);
        target.Defendant = Text(target.Defendant, source.Defendant);
        if (source.DefendantInn is not null) target.DefendantInn = Text(target.DefendantInn, source.DefendantInn);
        if (source.DefendantOgrn is not null) target.DefendantOgrn = Text(target.DefendantOgrn, source.DefendantOgrn);
        target.ThirdParties = Text(target.ThirdParties, source.ThirdParties);
        target.Representatives = Text(target.Representatives, source.Representatives);
        target.JudgeName = Text(target.JudgeName, source.JudgeName);
        target.Courtroom = Text(target.Courtroom, source.Courtroom);
        target.CourtSecretaryContacts = Text(target.CourtSecretaryContacts, source.CourtSecretaryContacts);
        target.ClaimFiledAt = source.ClaimFiledAt;
        if (source.CourtRegisteredAt.HasValue) target.CourtRegisteredAt = source.CourtRegisteredAt;
        else if (source.ClearCourtRegisteredAt) target.CourtRegisteredAt = null;
        target.CourtDecisionAt = source.CourtDecisionAt;
        if (source.CourtDecisionEffectiveAt.HasValue) target.CourtDecisionEffectiveAt = source.CourtDecisionEffectiveAt;
        else if (source.ClearCourtDecisionEffectiveAt) target.CourtDecisionEffectiveAt = null;
        if (source.ExecutiveWritReceivedAt.HasValue) target.ExecutiveWritReceivedAt = source.ExecutiveWritReceivedAt;
        else if (source.ClearExecutiveWritReceivedAt) target.ExecutiveWritReceivedAt = null;
        if (source.ClearExecutiveWritSubmission)
        {
            target.ExecutiveWritSubmittedAt = null;
            target.ExecutiveWritSubmittedTo = null;
        }
        else
        {
            if (source.ExecutiveWritSubmittedAt.HasValue) target.ExecutiveWritSubmittedAt = source.ExecutiveWritSubmittedAt;
            if (source.ExecutiveWritSubmittedTo is not null && (!preserveExistingText || source.ExecutiveWritSubmittedTo != target.ExecutiveWritSubmittedTo))
                target.ExecutiveWritSubmittedTo = source.ExecutiveWritSubmittedTo.Trim().ToLowerInvariant();
        }
        target.AppealDeadlineAt = ResolveProceduralDeadline(
            source.AppealDeadlineAt,
            target.CourtDecisionAt,
            previousCourtDecisionAt,
            previousAppealDeadlineAt,
            monthsToAdd: 1);
        target.CassationDeadlineAt = ResolveProceduralDeadline(
            source.CassationDeadlineAt,
            target.CourtDecisionAt,
            previousCourtDecisionAt,
            previousCassationDeadlineAt,
            monthsToAdd: 3);
        target.MotionDeadlineAt = source.MotionDeadlineAt;
        target.ObjectionDeadlineAt = source.ObjectionDeadlineAt;
        target.DocumentsSummary = Text(target.DocumentsSummary, source.DocumentsSummary);
        target.EventHistory = Text(target.EventHistory, source.EventHistory);
        var updatedStrategy = Text(target.Strategy, source.Strategy);
        if (!string.Equals(target.Strategy, updatedStrategy, StringComparison.Ordinal))
        {
            target.PositionReviewedAt = null;
            target.PositionReviewedByUserId = null;
            target.PositionReviewedByName = string.Empty;
        }
        target.Strategy = updatedStrategy;
        target.InactivityRemindersEnabled = source.InactivityRemindersEnabled;
        target.InactivityRemindersDisabledReason = source.InactivityRemindersEnabled
            ? string.Empty
            : Truncate(source.InactivityRemindersDisabledReason?.Trim() ?? string.Empty, 1000);
        target.IsHiddenFromExecutor = source.IsHiddenFromExecutor;
    }

    private static bool IsValidOurCourtRole(string? role)
    {
        return role is null || role.Trim().ToLowerInvariant() is "" or "claimant" or "respondent" or "third-party";
    }

    private static bool IsValidCourtPartyIdentifiers(ClientCase model)
    {
        return IsValidIdentifier(model.ClaimantInn, 10, 12)
            && IsValidIdentifier(model.DefendantInn, 10, 12)
            && IsValidIdentifier(model.ClaimantOgrn, 13, 15)
            && IsValidIdentifier(model.DefendantOgrn, 13, 15);
    }

    private static bool IsValidCourtAmounts(ClientCase model)
    {
        const decimal maximum = 999999999999.99m;
        return IsValidAmount(model.CourtClaimAmount)
            && IsValidAmount(model.CourtAwardedAmount)
            && IsValidAmount(model.CourtStateFeeAmount);

        static bool IsValidAmount(decimal? value)
            => !value.HasValue || value.Value >= 0m && value.Value <= maximum && decimal.Round(value.Value, 2) == value.Value;
    }

    private static bool IsValidIdentifier(string? value, int firstLength, int secondLength)
    {
        if (string.IsNullOrWhiteSpace(value)) return true;
        var trimmed = value.Trim();
        return (trimmed.Length == firstLength || trimmed.Length == secondLength)
            && trimmed.All(static character => character is >= '0' and <= '9');
    }

    private static bool TryNormalizeInactivityReminderState(
        bool enabled,
        string? requestedReason,
        string? existingReason,
        bool requireNewReason,
        out string normalizedReason,
        out string error)
    {
        normalizedReason = string.Empty;
        error = string.Empty;
        if (enabled)
        {
            return true;
        }

        var reason = requestedReason?.Trim();
        if (string.IsNullOrWhiteSpace(reason) && !requireNewReason)
        {
            reason = existingReason?.Trim();
        }

        if (string.IsNullOrWhiteSpace(reason))
        {
            error = "Укажите причину выключения автоконтроля.";
            return false;
        }

        normalizedReason = Truncate(reason, 1000);
        return true;
    }

    private static bool ApplyCaseControlState(
        ClientCase clientCase,
        bool isUnderControl,
        int? actorUserId,
        string actorName)
    {
        if (clientCase.IsUnderControl == isUnderControl
            && (!isUnderControl || clientCase.ControlMarkedAt.HasValue))
        {
            return false;
        }

        clientCase.IsUnderControl = isUnderControl;
        if (isUnderControl)
        {
            clientCase.ControlMarkedAt = DateTime.UtcNow;
            clientCase.ControlMarkedByUserId = actorUserId;
            clientCase.ControlMarkedByUserName = Truncate(actorName, 256);
        }
        else
        {
            clientCase.ControlMarkedAt = null;
            clientCase.ControlMarkedByUserId = null;
            clientCase.ControlMarkedByUserName = string.Empty;
        }

        return true;
    }

    private static void ApplyHiddenFromExecutorMetadata(
        ClientCase clientCase,
        bool isHidden,
        int? actorUserId,
        string actorName)
    {
        clientCase.IsHiddenFromExecutor = isHidden;
        if (isHidden)
        {
            clientCase.HiddenFromExecutorAt = DateTime.UtcNow;
            clientCase.HiddenFromExecutorByUserId = actorUserId;
            clientCase.HiddenFromExecutorByUserName = Truncate(actorName, 256);
            return;
        }

        clientCase.HiddenFromExecutorAt = null;
        clientCase.HiddenFromExecutorByUserId = null;
        clientCase.HiddenFromExecutorByUserName = string.Empty;
        clientCase.AccessRequestedAt = null;
        clientCase.AccessRequestedByUserId = null;
        clientCase.AccessRequestedByUserName = string.Empty;
        clientCase.AccessRequestReason = string.Empty;
    }

    private static DateTime? ResolveProceduralDeadline(
        DateTime? requestedDeadline,
        DateTime? courtDecisionAt,
        DateTime? previousCourtDecisionAt,
        DateTime? previousDeadline,
        int monthsToAdd)
    {
        if (requestedDeadline.HasValue)
        {
            return requestedDeadline.Value;
        }

        if (!courtDecisionAt.HasValue)
        {
            return null;
        }

        if (previousDeadline.HasValue && SameDate(previousCourtDecisionAt, courtDecisionAt))
        {
            return null;
        }

        if (previousCourtDecisionAt.HasValue && previousDeadline.HasValue)
        {
            var previousCalculated = ProceduralDeadlineCalculator.CalculateByMonths(previousCourtDecisionAt.Value, monthsToAdd);
            if (!SameDate(previousDeadline, previousCalculated))
            {
                return null;
            }
        }

        return ProceduralDeadlineCalculator.CalculateByMonths(courtDecisionAt.Value, monthsToAdd);
    }

    private static bool SameDate(DateTime? left, DateTime? right)
        => left.HasValue == right.HasValue && (!left.HasValue || left.Value.Date == right!.Value.Date);

    private async Task ApplyFinanceSummaryAsync(
        IReadOnlyCollection<ClientCase> cases,
        CancellationToken ct,
        DataVisibilityAccess? paymentsVisibility = null, IQueryable<int>? registryCaseIds = null)
    {
        var access = await ResolveCaseMoneyAccessAsync(ct);
        paymentsVisibility ??= access?.Visibility;
        if (access is null || paymentsVisibility is null)
        {
            HideCaseFinanceData(cases);
            return;
        }

        foreach (var clientCase in cases)
        {
            clientCase.HasCompletePaymentVisibility = HasCompleteCasePaymentVisibility(access);
        }

        var caseIds = cases
            .Select(item => item.Id)
            .Where(id => id > 0)
            .Distinct()
            .ToArray();
        if (caseIds.Length == 0)
        {
            return;
        }

        var caseById = cases.ToDictionary(item => item.Id);
        var caseIdSet = caseIds.ToHashSet();
        var scoped = CaseFinanceAccruals.ScopeSummaryPayments(_db, paymentsVisibility, access.AllowedCompanyIds);
        var allowedPayments = CaseFinanceAccruals.IncludeCaseAccrualSources(_db, scoped);
        var batchPayments = allowedPayments.Where(payment =>
            (payment.ClientCaseId.HasValue && caseIds.Contains(payment.ClientCaseId.Value))
            || payment.InvoiceClientCases.Any(link => caseIds.Contains(link.ClientCaseId)));
        var payments = await SelectRegistryPaymentFacts(batchPayments).ToListAsync(ct);

        var paymentIds = payments.Select(payment => payment.Id).ToArray();
        if (paymentIds.Length > 0)
        {
            var links = await _db.InvoiceClientCases
                .AsNoTracking()
                .Where(link => paymentIds.Contains(link.PaymentId) && caseIds.Contains(link.ClientCaseId))
                .Select(link => new
                {
                    link.PaymentId,
                    link.ClientCaseId,
                })
                .ToListAsync(ct);
            var paymentById = payments.ToDictionary(payment => payment.Id);
            foreach (var link in links)
            {
                paymentById[link.PaymentId].InvoiceClientCases.Add(new InvoiceClientCase
                {
                    PaymentId = link.PaymentId,
                    ClientCaseId = link.ClientCaseId,
                });
            }
        }

        var classificationPayments = registryCaseIds is null ? payments
            : await CompleteRegistryPaymentGroupsAsync(allowedPayments, payments, caseIdSet, registryCaseIds, ct);
        var batchPaymentIds = paymentIds.ToHashSet();
        var accruals = await CaseFinanceAccruals.ReadAsync(_db, payments, paymentsVisibility, ct,
            allowedCompanyIds: access.AllowedCompanyIds);
        foreach (var group in accruals.GroupByCase(classificationPayments, caseIdSet))
        {
            var clientCase = caseById[group.Key];
            var finance = accruals.Project(group.Where(payment => batchPaymentIds.Contains(payment.Id)));
            clientCase.IncomeAccrualReduction = finance.IncomeReduction;
            foreach (var payment in finance.Payments)
            {
                if (payment.Source.Type == PaymentType.Income)
                {
                    clientCase.IncomeTotal += payment.Amount;
                    clientCase.IncomePaid += payment.PaidAmount;
                    clientCase.IncomeOutstanding += payment.OutstandingAmount;
                    clientCase.IncomeCount += 1;
                }
                else
                {
                    clientCase.ExpenseTotal += payment.Amount;
                    clientCase.ExpensePaid += payment.PaidAmount;
                    clientCase.ExpenseOutstanding += payment.OutstandingAmount;
                    clientCase.ExpenseCount += 1;
                }
            }
        }
    }

    private static void HideCaseFinanceData(IEnumerable<ClientCase> cases)
        => CaseResponsePrivacy.HideFinanceData(cases);

    private async Task ApplyTaskSummaryAsync(
        IReadOnlyCollection<ClientCase> cases,
        CancellationToken ct,
        bool includeInactivityControlSummary = false)
    {
        var caseIds = cases
            .Select(item => item.Id)
            .Where(id => id > 0)
            .Distinct()
            .ToArray();
        if (caseIds.Length == 0)
        {
            return;
        }

        var now = DateTime.UtcNow;
        var summaryByCaseId = await _db.TaskJournalItems
            .IgnoreQueryFilters()
            .AsNoTracking()
            .Where(task => task.ClientCaseId.HasValue && caseIds.Contains(task.ClientCaseId.Value))
            .WithCaseControlMarker()
            .GroupBy(row => row.Task.ClientCaseId!.Value)
            .Select(group => new
            {
                CaseId = group.Key,
                Total = group.Count(row => !EF.Property<bool>(row.Task, "IsDeleted")),
                Open = group.Count(row =>
                    !EF.Property<bool>(row.Task, "IsDeleted") &&
                    row.Task.Status != "done" &&
                    row.Task.Status != "cancelled"),
                Completed = group.Count(row =>
                    !EF.Property<bool>(row.Task, "IsDeleted") &&
                    (row.Task.Status == "done" || row.Task.Status == "cancelled")),
                Overdue = group.Count(row =>
                    !EF.Property<bool>(row.Task, "IsDeleted") &&
                    row.Task.Status != "done" &&
                    row.Task.Status != "cancelled" &&
                    row.Task.DueAt < now),
                LastTaskAt = group.Max(row =>
                    !EF.Property<bool>(row.Task, "IsDeleted")
                        ? (DateTime?)(row.Task.UpdatedAt ?? row.Task.CreatedAt)
                        : null),
                LastMeaningfulTaskAt = group.Max(row =>
                    !EF.Property<bool>(row.Task, "IsDeleted") &&
                    !row.IsControl
                        ? (DateTime?)(row.Task.UpdatedAt ?? row.Task.CreatedAt)
                        : null),
                LastControlCycleEndedAt = group.Max(row =>
                    row.IsControl &&
                    (EF.Property<bool>(row.Task, "IsDeleted") ||
                     row.Task.Status == "done" ||
                     row.Task.Status == "cancelled")
                        ? EF.Property<DateTime?>(row.Task, "DeletedAt") ??
                          row.Task.UpdatedAt ??
                          (DateTime?)row.Task.CreatedAt
                        : null),
                ActiveOtherTaskCount = group.Count(row =>
                    !EF.Property<bool>(row.Task, "IsDeleted") &&
                    ActiveTaskStatuses.Contains(row.Task.Status) &&
                    !row.IsControl),
                ActiveControlNextCheckAt = group.Min(row =>
                    !EF.Property<bool>(row.Task, "IsDeleted") &&
                    ActiveTaskStatuses.Contains(row.Task.Status) &&
                    row.IsControl
                        ? row.Task.InactivityControlNextCheckAt
                        : null),
            })
            .ToDictionaryAsync(item => item.CaseId, ct);

        foreach (var clientCase in cases)
        {
            if (!summaryByCaseId.TryGetValue(clientCase.Id, out var summary))
            {
                continue;
            }

            clientCase.OpenTaskCount = summary.Open;
            clientCase.CompletedTaskCount = summary.Completed;
            clientCase.OverdueTaskCount = summary.Overdue;
            clientCase.LastTaskAt = summary.LastTaskAt;
            clientCase.TaskProgressPercent = summary.Total == 0
                ? 0
                : (int)Math.Round(summary.Completed * 100m / summary.Total, MidpointRounding.AwayFromZero);
        }

        if (!includeInactivityControlSummary)
        {
            await RestrictTaskSummaryAsync(cases, caseIds, now, false, ct);
            return;
        }

        const int commentActivitySource = 1;
        const int documentActivitySource = 2;
        const int courtEventActivitySource = 3;
        // Последние комментарии, документы и судебные события нужны вместе для
        // расчёта активности. UNION ALL сохраняет три независимых источника, но
        // отправляет их в БД одной агрегирующей командой вместо трёх запросов.
        var lastExternalActivity = await _db.TaskJournalItems.NonControlComments()
            .AsNoTracking()
            .Where(comment =>
                comment.TaskJournalItem.ClientCaseId.HasValue &&
                caseIds.Contains(comment.TaskJournalItem.ClientCaseId.Value))
            .Select(comment => new
            {
                CaseId = comment.TaskJournalItem.ClientCaseId!.Value,
                Source = commentActivitySource,
                At = (DateTime?)(comment.UpdatedAt ?? comment.CreatedAt),
            })
            .Concat(_db.ClientCaseDocuments
                .AsNoTracking()
                .Where(document => caseIds.Contains(document.ClientCaseId))
                .Select(document => new
                {
                    CaseId = document.ClientCaseId,
                    Source = documentActivitySource,
                    At = (DateTime?)document.UploadedAt,
                }))
            .Concat(_db.ClientCaseCourtEvents
                .AsNoTracking()
                .Where(courtEvent => caseIds.Contains(courtEvent.ClientCaseId))
                .Select(courtEvent => new
                {
                    CaseId = courtEvent.ClientCaseId,
                    Source = courtEventActivitySource,
                    At = (DateTime?)(courtEvent.UpdatedAt ?? courtEvent.CreatedAt),
                }))
            .GroupBy(item => new { item.CaseId, item.Source })
            .Select(group => new
            {
                group.Key.CaseId,
                group.Key.Source,
                LastAt = group.Max(item => item.At),
            })
            .ToListAsync(ct);
        var lastCommentByCaseId = lastExternalActivity
            .Where(item => item.Source == commentActivitySource)
            .ToDictionary(item => item.CaseId, item => item.LastAt);
        var lastDocumentByCaseId = lastExternalActivity
            .Where(item => item.Source == documentActivitySource)
            .ToDictionary(item => item.CaseId, item => item.LastAt);
        var lastCourtEventByCaseId = lastExternalActivity
            .Where(item => item.Source == courtEventActivitySource)
            .ToDictionary(item => item.CaseId, item => item.LastAt);

        var automationSettings = await _db.SystemSettings
            .AsNoTracking()
            .Where(setting =>
                setting.Key == CaseInactivityAutomationEnabledSettingKey ||
                setting.Key == CaseInactivityAutomationDaysSettingKey)
            .ToDictionaryAsync(setting => setting.Key, setting => setting.Value, ct);
        var automationEnabled = !automationSettings.TryGetValue(
                CaseInactivityAutomationEnabledSettingKey,
                out var automationEnabledRaw) ||
            !bool.TryParse(automationEnabledRaw, out var parsedAutomationEnabled) ||
            parsedAutomationEnabled;
        var inactivityDays = automationSettings.TryGetValue(
                CaseInactivityAutomationDaysSettingKey,
                out var inactivityDaysRaw) &&
            int.TryParse(inactivityDaysRaw, NumberStyles.Integer, CultureInfo.InvariantCulture, out var parsedInactivityDays)
                ? Math.Clamp(parsedInactivityDays, 1, 365)
                : 14;
        var effectiveResponsibleUserIds = cases
            .Select(ResolveEffectiveCaseResponsibleUserId)
            .Where(userId => userId.HasValue)
            .Select(userId => userId!.Value)
            .Distinct()
            .ToArray();
        var vacationUserIds = await CaseInactivityResponsibleAvailabilityService.GetUsersOnVacationAsync(
            _db,
            now,
            effectiveResponsibleUserIds,
            ct);

        foreach (var clientCase in cases)
        {
            summaryByCaseId.TryGetValue(clientCase.Id, out var taskSummary);
            var meaningfulActivity = CaseMeaningfulActivityResolver.Resolve(
                new CaseMeaningfulActivitySignals(
                    clientCase.CreatedAt,
                    taskSummary?.LastMeaningfulTaskAt,
                    lastCommentByCaseId.GetValueOrDefault(clientCase.Id),
                    lastDocumentByCaseId.GetValueOrDefault(clientCase.Id),
                    lastCourtEventByCaseId.GetValueOrDefault(clientCase.Id),
                    clientCase.LastViewedAt,
                    clientCase.ActivityConfirmedAt));
            clientCase.LastMeaningfulActivityAt = meaningfulActivity.At;
            clientCase.NextInactivityControlAt = null;
            clientCase.InactivityControlExclusionReason = string.Empty;

            if (!automationEnabled)
            {
                clientCase.InactivityControlExclusionReason = "Автоконтроль отключён администратором";
                continue;
            }

            if (!clientCase.InactivityRemindersEnabled)
            {
                clientCase.InactivityControlExclusionReason =
                    clientCase.InactivityRemindersDisabledReason.Trim();
                continue;
            }

            if (CaseInactivityControlCyclePolicy.ExcludedCaseStatuses.Contains(clientCase.Status))
            {
                clientCase.InactivityControlExclusionReason =
                    clientCase.Status == ClientCaseStatus.OnHold
                        ? "Дело приостановлено"
                        : "Дело завершено";
                continue;
            }

            var responsibleUserId = ResolveEffectiveCaseResponsibleUserId(clientCase);
            if (responsibleUserId.HasValue && vacationUserIds.Contains(responsibleUserId.Value))
            {
                clientCase.InactivityControlExclusionReason = "Ответственный в отпуске";
                continue;
            }

            if (taskSummary is { ActiveOtherTaskCount: > 0 })
            {
                clientCase.InactivityControlExclusionReason = "Есть активная задача";
                continue;
            }

            if (taskSummary?.ActiveControlNextCheckAt is { } storedNextCheckAt)
            {
                clientCase.NextInactivityControlAt = storedNextCheckAt;
                continue;
            }

            var nextCycleBase = taskSummary?.LastControlCycleEndedAt is { } cycleEndedAt &&
                cycleEndedAt > meaningfulActivity.At
                    ? cycleEndedAt
                    : meaningfulActivity.At;
            clientCase.NextInactivityControlAt = nextCycleBase.AddDays(inactivityDays);
        }

        await RestrictTaskSummaryAsync(cases, caseIds, now, true, ct);
    }

    private static string FormatTaskSummaryValue(ClientCase item, int value, bool percent = false)
    {
        if (item.TaskSummaryVisibility == "none") return "Недоступно";
        var formatted = value.ToString(CultureInfo.InvariantCulture) + (percent ? "%" : string.Empty);
        return item.TaskSummaryVisibility == "partial" ? $"{formatted} (доступные)" : formatted;
    }

    private async Task RestrictTaskSummaryAsync(
        IReadOnlyCollection<ClientCase> cases, int[] caseIds, DateTime now, bool includesInactivity, CancellationToken ct)
    {
        var access = await ResolveTaskVisibilityAsync(ct);
        if (await CanViewAllCaseTasksAsync(ct))
        {
            foreach (var clientCase in cases) clientCase.TaskSummaryVisibility = "full";
            return;
        }

        var visible = access is null
            ? null
            : await _db.TaskJournalItems.AsNoTracking()
                .ApplyTaskVisibility(access, _db)
                .Where(task => task.ClientCaseId.HasValue && caseIds.Contains(task.ClientCaseId.Value))
                .GroupBy(task => task.ClientCaseId!.Value)
                .Select(group => new
                {
                    CaseId = group.Key,
                    Total = group.Count(),
                    Open = group.Count(task => task.Status != "done" && task.Status != "cancelled"),
                    Completed = group.Count(task => task.Status == "done" || task.Status == "cancelled"),
                    Overdue = group.Count(task => task.Status != "done" && task.Status != "cancelled" && task.DueAt < now),
                    Last = group.Max(task => (DateTime?)(task.UpdatedAt ?? task.CreatedAt)),
                })
                .ToDictionaryAsync(item => item.CaseId, ct);

        foreach (var clientCase in cases)
        {
            var summary = visible?.GetValueOrDefault(clientCase.Id);
            clientCase.TaskSummaryVisibility = access is null ? "none" : "partial";
            clientCase.OpenTaskCount = summary?.Open ?? 0;
            clientCase.CompletedTaskCount = summary?.Completed ?? 0;
            clientCase.OverdueTaskCount = summary?.Overdue ?? 0;
            clientCase.LastTaskAt = summary?.Last;
            clientCase.TaskProgressPercent = summary is null || summary.Total == 0
                ? 0 : (int)Math.Round(summary.Completed * 100m / summary.Total, MidpointRounding.AwayFromZero);
            if (includesInactivity)
            {
                clientCase.LastMeaningfulActivityAt = null;
                clientCase.NextInactivityControlAt = null;
                clientCase.InactivityControlExclusionReason = "Сведения автоконтроля недоступны из-за ограничений доступа";
            }
        }
    }

    private static int? ResolveEffectiveCaseResponsibleUserId(ClientCase clientCase)
        => clientCase.ResponsibleUserId
           ?? clientCase.Client?.ResponsibleUserId
           ?? clientCase.LegalEntity?.ResponsibleUserId;


    private static CaseDocumentTemplate BuildCaseDocumentTemplate(
        ClientCase clientCase,
        GenerateCaseDocumentTemplateRequest? request,
        CaseDocumentTemplateDefinition definition,
        TimeZoneInfo timeZone)
    {
        var documentType = NormalizeOptional(request?.DocumentType) ?? definition.DocumentType;
        var status = NormalizeRequired(request?.Status, "Подготовлен");
        var caseNumber = !string.IsNullOrWhiteSpace(clientCase.CaseNumber)
            ? clientCase.CaseNumber.Trim()
            : clientCase.Id.ToString();
        var fileName = $"{definition.Title} - дело {caseNumber}.html";

        return new CaseDocumentTemplate(
            $"template-{definition.Key}",
            documentType,
            status,
            fileName,
            BuildCaseDocumentTemplateHtml(clientCase, definition, documentType, timeZone));
    }


    private Task<IReadOnlyList<CaseDocumentTemplateDefinition>> GetCaseDocumentTemplateLibraryAsync(CancellationToken ct)
        => new CaseDocumentTemplateCatalog(_db).ReadAsync(ct);

    private async Task<(CaseDocumentTemplateDefinition Template, string? Error, bool NotFound)> ResolveCaseDocumentTemplateDefinitionAsync(
        GenerateCaseDocumentTemplateRequest? request, CancellationToken ct)
        => CaseDocumentTemplateCatalog.Resolve(await GetCaseDocumentTemplateLibraryAsync(ct), request?.TemplateKey, request?.DocumentType);

    private async Task SaveCaseDocumentTemplateLibraryAsync(
        IReadOnlyCollection<CaseDocumentTemplateDefinition> templates,
        CancellationToken ct,
        int? restoredFromVersionId = null)
    {
        var now = DateTime.UtcNow;
        var value = SerializeCaseDocumentTemplateLibrary(templates, now);
        var defaultValue = SerializeCaseDocumentTemplateLibrary(CaseDocumentTemplateDefinitions, null);
        var actorUserId = User.GetUserId();
        var actorUserName = actorUserId.HasValue
            ? await _db.Users
                .AsNoTracking()
                .Where(item => item.Id == actorUserId.Value)
                .Select(item => item.FullName)
                .FirstOrDefaultAsync(ct)
            : null;

        await DocumentTemplateHistoryService.SaveRawVersionedSettingAsync(
            _db,
            CaseDocumentTemplatesSettingKey,
            CaseDocumentTemplateHistoryObjectId,
            "case-document",
            defaultValue,
            value,
            ReadCaseDocumentTemplateVersionSummary,
            actorUserId,
            actorUserName,
            now,
            restoredFromVersionId,
            ct);

        await _db.SaveChangesAsync(ct);
    }



    private static DocumentTemplateHistoryService.DocumentTemplateVersionSummary ReadCaseDocumentTemplateVersionSummary(string settingsJson)
    {
        var templates = DeserializeCaseDocumentTemplateDefinitions(settingsJson) ?? [];
        return new DocumentTemplateHistoryService.DocumentTemplateVersionSummary(
            string.Empty,
            templates.Select(item => item.Title).ToList());
    }

    private static bool CaseDocumentTemplateContentEquals(
        CaseDocumentTemplateDefinition left,
        CaseDocumentTemplateDefinition right)
        => string.Equals(left.Key, right.Key, StringComparison.Ordinal)
            && string.Equals(left.Title, right.Title, StringComparison.Ordinal)
            && string.Equals(left.DocumentType, right.DocumentType, StringComparison.Ordinal)
            && string.Equals(left.Heading, right.Heading, StringComparison.Ordinal)
            && string.Equals(left.Description, right.Description, StringComparison.Ordinal)
            && string.Equals(left.Content, right.Content, StringComparison.Ordinal)
            && left.IsActive == right.IsActive
            && NormalizeCaseDocumentTemplateCaseTypes(left.CaseTypes)
                .SequenceEqual(NormalizeCaseDocumentTemplateCaseTypes(right.CaseTypes), StringComparer.Ordinal);

    private async Task<ClientCaseCourtSyncSettingsDto> ResolveCourtSyncSettingsAsync(CancellationToken ct)
    {
        var settings = await _db.SystemSettings
            .AsNoTracking()
            .Where(item =>
                item.Key == ClientCaseCourtSyncSchedulerService.EnabledSettingKey ||
                item.Key == ClientCaseCourtSyncSchedulerService.IntervalMinutesSettingKey ||
                item.Key == ClientCaseCourtSyncSchedulerService.BatchSizeSettingKey)
            .ToDictionaryAsync(item => item.Key, item => item.Value, ct);

        var configEnabled = _configuration.GetValue("LegalIntegrations:CourtSyncScheduler:Enabled", false);
        var configInterval = _configuration.GetValue<int?>("LegalIntegrations:CourtSyncScheduler:IntervalMinutes")
            ?? ClientCaseCourtSyncSchedulerService.DefaultIntervalMinutes;
        var configBatchSize = _configuration.GetValue<int?>("LegalIntegrations:CourtSyncScheduler:BatchSize")
            ?? ClientCaseCourtSyncSchedulerService.DefaultBatchSize;

        return new ClientCaseCourtSyncSettingsDto
        {
            IsEnabled = ParseBoolSetting(settings.GetValueOrDefault(ClientCaseCourtSyncSchedulerService.EnabledSettingKey), configEnabled),
            FeatureFlagEnabled = _featureFlags?.CurrentValue.Legal.ExternalCourtSync ?? false,
            IntervalMinutes = ClientCaseCourtSyncSchedulerService.NormalizeIntervalMinutes(
                ParseIntSetting(settings.GetValueOrDefault(ClientCaseCourtSyncSchedulerService.IntervalMinutesSettingKey), configInterval)),
            BatchSize = ClientCaseCourtSyncSchedulerService.NormalizeBatchSize(
                ParseIntSetting(settings.GetValueOrDefault(ClientCaseCourtSyncSchedulerService.BatchSizeSettingKey), configBatchSize)),
            MinIntervalMinutes = ClientCaseCourtSyncSchedulerService.MinIntervalMinutes,
            MaxIntervalMinutes = ClientCaseCourtSyncSchedulerService.MaxIntervalMinutes,
            MinBatchSize = ClientCaseCourtSyncSchedulerService.MinBatchSize,
            MaxBatchSize = ClientCaseCourtSyncSchedulerService.MaxBatchSize,
        };
    }

    private ICourtSyncProvider? ResolveCourtSyncProvider(string? sourceUrl)
    {
        var provider = _courtSyncProviderRegistry?.Resolve(sourceUrl);
        if (provider is not null)
        {
            return provider;
        }

        return _sudrfCourtSyncService is not null && _sudrfCourtSyncService.CanHandle(sourceUrl)
            ? new SudrfCourtSyncProvider(_sudrfCourtSyncService)
            : null;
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
        => int.TryParse(value, NumberStyles.Integer, CultureInfo.InvariantCulture, out var parsed) ? parsed : fallback;

    private async Task<ProductionCalendarSettingsStorage> GetProductionCalendarSettingsAsync(CancellationToken ct)
    {
        var rawJson = await _db.SystemSettings
            .AsNoTracking()
            .Where(setting => setting.Key == CaseProductionCalendarSettingKey)
            .Select(setting => setting.Value)
            .FirstOrDefaultAsync(ct);

        return NormalizeProductionCalendarSettings(DeserializeProductionCalendarSettings(rawJson));
    }

    private static ProductionCalendarSettingsStorage? DeserializeProductionCalendarSettings(string? rawJson)
    {
        if (string.IsNullOrWhiteSpace(rawJson))
        {
            return null;
        }

        try
        {
            return JsonSerializer.Deserialize<ProductionCalendarSettingsStorage>(rawJson, CaseDocumentTemplateJsonOptions);
        }
        catch
        {
            return null;
        }
    }

    private static (ProductionCalendarSettingsStorage Settings, string? Error) BuildProductionCalendarSettings(
        UpsertProceduralDeadlineCalendarSettingsRequest? request)
    {
        var workingDates = NormalizeProductionCalendarDates(request?.WorkingDates, out var workingError);
        if (workingError is not null)
        {
            return (new ProductionCalendarSettingsStorage(), workingError);
        }

        var nonWorkingDates = NormalizeProductionCalendarDates(request?.NonWorkingDates, out var nonWorkingError);
        if (nonWorkingError is not null)
        {
            return (new ProductionCalendarSettingsStorage(), nonWorkingError);
        }

        var workingKeys = workingDates.Select(static item => item.Date).ToHashSet(StringComparer.Ordinal);
        var duplicate = nonWorkingDates.FirstOrDefault(item => workingKeys.Contains(item.Date));
        if (duplicate is not null)
        {
            return (new ProductionCalendarSettingsStorage(), $"Дата {duplicate.Date} не может быть одновременно рабочей и нерабочей.");
        }

        return (NormalizeProductionCalendarSettings(new ProductionCalendarSettingsStorage
        {
            WorkingDates = workingDates,
            NonWorkingDates = nonWorkingDates,
        }), null);
    }

    private static ProductionCalendarSettingsStorage NormalizeProductionCalendarSettings(ProductionCalendarSettingsStorage? storage)
        => new()
        {
            WorkingDates = NormalizeProductionCalendarDates(storage?.WorkingDates, out _),
            NonWorkingDates = NormalizeProductionCalendarDates(storage?.NonWorkingDates, out _),
            UpdatedAt = storage?.UpdatedAt,
        };

    private static List<ProductionCalendarDateStorage> NormalizeProductionCalendarDates(
        IEnumerable<ProceduralDeadlineCalendarDateRequest>? dates,
        out string? error)
        => NormalizeProductionCalendarDates(
            dates?.Select(static item => new ProductionCalendarDateStorage { Date = item.Date, Note = item.Note }),
            out error);

    private static List<ProductionCalendarDateStorage> NormalizeProductionCalendarDates(
        IEnumerable<ProductionCalendarDateStorage>? dates,
        out string? error)
    {
        error = null;
        var result = new Dictionary<string, ProductionCalendarDateStorage>(StringComparer.Ordinal);
        foreach (var date in dates ?? [])
        {
            if (!TryNormalizeProductionCalendarDate(date.Date, out var key))
            {
                error = "Укажите даты производственного календаря в формате ГГГГ-ММ-ДД.";
                return [];
            }

            result[key] = new ProductionCalendarDateStorage
            {
                Date = key,
                Note = NormalizeOptional(date.Note),
            };
        }

        return result.Values.OrderBy(static item => item.Date, StringComparer.Ordinal).ToList();
    }

    private static bool TryNormalizeProductionCalendarDate(string? value, out string normalized)
    {
        normalized = string.Empty;
        if (string.IsNullOrWhiteSpace(value))
        {
            return false;
        }

        var source = value.Trim();
        if (source.Length >= 10)
        {
            source = source[..10];
        }

        if (!DateTime.TryParseExact(source, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var parsed))
        {
            return false;
        }

        normalized = parsed.Date.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
        return true;
    }

    private static List<DateTime> MergeCalculationDates(
        IReadOnlyCollection<DateTime>? requestDates,
        IReadOnlyCollection<ProductionCalendarDateStorage> settingDates)
    {
        var result = new HashSet<string>(StringComparer.Ordinal);
        foreach (var date in requestDates ?? [])
        {
            result.Add(date.Date.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture));
        }

        foreach (var date in settingDates)
        {
            result.Add(date.Date);
        }

        return result
            .OrderBy(static item => item, StringComparer.Ordinal)
            .Select(static item => DateTime.SpecifyKind(DateTime.ParseExact(item, "yyyy-MM-dd", CultureInfo.InvariantCulture), DateTimeKind.Utc))
            .ToList();
    }

    private static ProceduralDeadlineCalendarSettingsDto MapProductionCalendarSettings(ProductionCalendarSettingsStorage storage)
        => new()
        {
            WorkingDates = storage.WorkingDates
                .Select(static item => new ProceduralDeadlineCalendarDateDto { Date = item.Date, Note = item.Note })
                .ToList(),
            NonWorkingDates = storage.NonWorkingDates
                .Select(static item => new ProceduralDeadlineCalendarDateDto { Date = item.Date, Note = item.Note })
                .ToList(),
            UpdatedAt = storage.UpdatedAt,
        };





    private static (CaseDocumentTemplateDefinition Template, string? Error) BuildCaseDocumentTemplateDefinition(
        UpsertCaseDocumentTemplateRequest? request,
        CaseDocumentTemplateDefinition? existing)
    {
        var key = existing?.Key ?? NormalizeDocumentTemplateCode(request?.Key);
        if (key is null)
        {
            return (default, "Укажите код шаблона латиницей: буквы, цифры, дефис или подчеркивание.");
        }

        var label = NormalizeOptional(request?.Label)
            ?? NormalizeOptional(request?.Name)
            ?? existing?.Title;
        if (string.IsNullOrWhiteSpace(label))
        {
            return (default, "Укажите название шаблона.");
        }

        var documentType = NormalizeOptional(request?.DocumentType) ?? existing?.DocumentType ?? "Документ";
        var heading = NormalizeOptional(request?.Heading) ?? existing?.Heading ?? label;
        var caseTypes = request?.CaseTypes is null
            ? NormalizeCaseDocumentTemplateCaseTypes(existing?.CaseTypes)
            : NormalizeCaseDocumentTemplateCaseTypes(request.CaseTypes);
        var now = DateTime.UtcNow;

        return (new CaseDocumentTemplateDefinition(
            key,
            label,
            documentType,
            heading,
            caseTypes,
            request?.Description ?? existing?.Description,
            request?.Content ?? request?.Html ?? existing?.Content,
            existing.HasValue ? existing.Value.Version + 1 : 1,
            request?.IsActive ?? existing?.IsActive ?? true,
            now), null);
    }

    private static CaseDocumentTemplateDefinitionDto MapDocumentTemplateDefinition(CaseDocumentTemplateDefinition template)
        => new()
        {
            Key = template.Key,
            Label = template.Title,
            DocumentType = template.DocumentType,
            Heading = template.Heading,
            CaseTypes = NormalizeCaseDocumentTemplateCaseTypes(template.CaseTypes),
            Description = template.Description,
            Content = template.Content,
            Version = template.Version <= 0 ? 1 : template.Version,
            IsActive = template.IsActive,
            UpdatedAt = template.UpdatedAt,
        };

    private static CaseDocumentTemplateDefinition GetCaseDocumentTemplateDefinition(string key)
    {
        var definition = CaseDocumentTemplateDefinitions.FirstOrDefault(item => item.Key == key);
        return string.IsNullOrWhiteSpace(definition.Key) ? CaseDocumentTemplateDefinitions[0] : definition;
    }



    private static string BuildCaseDocumentTemplateHtml(
        ClientCase clientCase,
        CaseDocumentTemplateDefinition definition,
        string documentType,
        TimeZoneInfo timeZone)
    {
        var ownerName = ResolveCaseOwnerName(clientCase);
        var responsibleName = clientCase.ResponsibleUser?.FullName ?? string.Empty;
        var now = CalendarTimeZoneHelper.ToUserLocal(DateTime.UtcNow, timeZone);
        if (!string.IsNullOrWhiteSpace(definition.Content))
        {
            return BuildCustomCaseDocumentTemplateHtml(clientCase, definition, ownerName, responsibleName, documentType, now, timeZone);
        }

        var html = new StringBuilder();
        html.Append("""
<!doctype html>
<html lang="ru">
<head>
  <meta charset="utf-8">
  <title>
""");
        html.Append(E(definition.Title));
        html.Append("""
</title>
  <style>
    body { font-family: Arial, sans-serif; margin: 32px; color: #111827; line-height: 1.45; }
    .document-template { max-width: 780px; margin: 0 auto; }
    h1 { font-size: 22px; text-align: center; margin: 28px 0; text-transform: uppercase; }
    h2 { font-size: 15px; margin: 24px 0 8px; }
    .meta { width: 100%; border-collapse: collapse; margin: 16px 0 24px; }
    .meta td { border: 1px solid #d1d5db; padding: 8px 10px; vertical-align: top; }
    .meta td:first-child { width: 34%; font-weight: 700; background: #f9fafb; }
    .recipient { text-align: right; margin-bottom: 28px; }
    .body p { margin: 0 0 12px; }
    .signature { margin-top: 42px; display: flex; justify-content: space-between; gap: 24px; }
    .muted { color: #6b7280; font-size: 12px; }
  </style>
</head>
<body>
  <div class="document-template">
""");

        if (!string.IsNullOrWhiteSpace(clientCase.CourtName))
        {
            html.AppendLine("""    <div class="recipient">""");
            html.Append("      <div>В ");
            html.Append(E(clientCase.CourtName));
            html.AppendLine("</div>");
            if (!string.IsNullOrWhiteSpace(clientCase.CourtCaseNumber))
            {
                html.Append("      <div>по делу № ");
                html.Append(E(clientCase.CourtCaseNumber));
                html.AppendLine("</div>");
            }
            html.AppendLine("    </div>");
        }

        html.Append("    <h1>");
        html.Append(E(definition.Heading));
        html.AppendLine("</h1>");
        html.AppendLine("    <table class=\"meta\">");
        AppendTemplateRow(html, "Карточка дела", clientCase.Title);
        AppendTemplateRow(html, "Номер дела", clientCase.CaseNumber);
        AppendTemplateRow(html, "Клиент / доверитель", ownerName);
        AppendTemplateRow(html, "Тип дела", clientCase.CaseType);
        AppendTemplateRow(html, "Стадия", clientCase.Stage);
        AppendTemplateRow(html, "Ответственный", responsibleName);
        AppendTemplateRow(html, "Истец / заявитель", clientCase.Claimant);
        AppendTemplateRow(html, "Ответчик / должник", clientCase.Defendant);
        AppendTemplateRow(html, "Третьи лица", clientCase.ThirdParties);
        AppendTemplateRow(html, "Представители", clientCase.Representatives);
        AppendTemplateRow(html, "Судья", clientCase.JudgeName);
        AppendTemplateRow(html, "Ближайшее заседание", FormatTemplateDateTime(clientCase.NextHearingAt, timeZone));
        AppendTemplateRow(html, "Дата подачи заявления", FormatTemplateDate(clientCase.ClaimFiledAt));
        AppendTemplateRow(html, "Дата регистрации в суде", FormatTemplateDate(clientCase.CourtRegisteredAt));
        AppendTemplateRow(html, "Дата решения суда", FormatTemplateDate(clientCase.CourtDecisionAt));
        AppendTemplateRow(html, "Решение вступило в силу", FormatTemplateDate(clientCase.CourtDecisionEffectiveAt));
        AppendTemplateRow(html, "Исполнительный лист получен", FormatTemplateDate(clientCase.ExecutiveWritReceivedAt));
        AppendTemplateRow(html, "Исполнительный лист подан", clientCase.ExecutiveWritSubmittedAt.HasValue
            ? $"{FormatTemplateDate(clientCase.ExecutiveWritSubmittedAt)} ({(clientCase.ExecutiveWritSubmittedTo == "bank" ? "банк" : "ФССП")})"
            : string.Empty);
        AppendTemplateRow(html, "Срок апелляции", FormatTemplateDate(clientCase.AppealDeadlineAt));
        AppendTemplateRow(html, "Срок кассации", FormatTemplateDate(clientCase.CassationDeadlineAt));
        html.AppendLine("    </table>");

        html.AppendLine("    <div class=\"body\">");
        html.AppendLine("      <h2>Текст документа</h2>");
        foreach (var paragraph in BuildTemplateParagraphs(definition.Key, clientCase, ownerName, documentType, timeZone))
        {
            html.Append("      <p>");
            html.Append(E(paragraph));
            html.AppendLine("</p>");
        }
        html.AppendLine("    </div>");
        html.AppendLine("    <div class=\"signature\">");
        html.Append("      <div>Дата: ");
        html.Append(E(now.ToString("dd.MM.yyyy")));
        html.AppendLine("</div>");
        html.AppendLine("      <div>Подпись: ____________________</div>");
        html.AppendLine("    </div>");
        html.Append("    <p class=\"muted\">Сформировано автоматически из карточки дела CRM ");
        html.Append(E(now.ToString("dd.MM.yyyy HH:mm")));
        html.AppendLine(".</p>");
        html.AppendLine("  </div>");
        html.AppendLine("</body>");
        html.AppendLine("</html>");

        return html.ToString();
    }

    private static string BuildCustomCaseDocumentTemplateHtml(
        ClientCase clientCase,
        CaseDocumentTemplateDefinition definition,
        string ownerName,
        string responsibleName,
        string documentType,
        DateTime now,
        TimeZoneInfo timeZone)
    {
        var renderedContent = ReplaceCaseDocumentTemplateTokens(
            definition.Content ?? string.Empty,
            clientCase,
            ownerName,
            responsibleName,
            documentType,
            now,
            timeZone);
        if (renderedContent.Contains("<html", StringComparison.OrdinalIgnoreCase))
        {
            return renderedContent;
        }

        var contentHtml = renderedContent.Contains('<')
            ? renderedContent
            : string.Join("<br>", renderedContent
                .Replace("\r\n", "\n", StringComparison.Ordinal)
                .Split('\n')
                .Select(E));

        var html = new StringBuilder();
        html.Append("""
<!doctype html>
<html lang="ru">
<head>
  <meta charset="utf-8">
  <title>
""");
        html.Append(E(definition.Title));
        html.Append("""
</title>
  <style>
    body { font-family: Arial, sans-serif; margin: 32px; color: #111827; line-height: 1.45; }
    .document-template { max-width: 780px; margin: 0 auto; }
    h1 { font-size: 22px; text-align: center; margin: 28px 0; text-transform: uppercase; }
    .body { margin-top: 24px; }
    .muted { color: #6b7280; font-size: 12px; margin-top: 36px; }
  </style>
</head>
<body>
  <div class="document-template">
    <h1>
""");
        html.Append(E(definition.Heading));
        html.AppendLine("</h1>");
        html.AppendLine("    <div class=\"body\">");
        html.Append(contentHtml);
        html.AppendLine();
        html.Append("    </div><p class=\"muted\">Сформировано автоматически из карточки дела CRM ");
        html.Append(E(now.ToString("dd.MM.yyyy HH:mm")));
        html.AppendLine(".</p>");
        html.AppendLine("  </div>");
        html.AppendLine("</body>");
        html.AppendLine("</html>");
        return html.ToString();
    }

    private static string ReplaceCaseDocumentTemplateTokens(
        string content,
        ClientCase clientCase,
        string ownerName,
        string responsibleName,
        string documentType,
        DateTime now,
        TimeZoneInfo timeZone)
    {
        var values = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
        {
            ["{{case.id}}"] = clientCase.Id.ToString(CultureInfo.InvariantCulture),
            ["{{case.title}}"] = clientCase.Title,
            ["{{case.number}}"] = clientCase.CaseNumber ?? string.Empty,
            ["{{case.type}}"] = clientCase.CaseType ?? string.Empty,
            ["{{case.stage}}"] = clientCase.Stage ?? string.Empty,
            ["{{case.priority}}"] = clientCase.Priority ?? string.Empty,
            ["{{client.name}}"] = ownerName,
            ["{{responsible.name}}"] = responsibleName,
            ["{{court.name}}"] = clientCase.CourtName ?? string.Empty,
            ["{{court.caseNumber}}"] = clientCase.CourtCaseNumber ?? string.Empty,
            ["{{claimant}}"] = clientCase.Claimant ?? string.Empty,
            ["{{defendant}}"] = clientCase.Defendant ?? string.Empty,
            ["{{thirdParties}}"] = clientCase.ThirdParties ?? string.Empty,
            ["{{representatives}}"] = clientCase.Representatives ?? string.Empty,
            ["{{judge.name}}"] = clientCase.JudgeName ?? string.Empty,
            ["{{nextHearingAt}}"] = FormatTemplateDateTime(clientCase.NextHearingAt, timeZone),
            ["{{claimFiledAt}}"] = FormatTemplateDate(clientCase.ClaimFiledAt),
            ["{{courtRegisteredAt}}"] = FormatTemplateDate(clientCase.CourtRegisteredAt),
            ["{{courtDecisionAt}}"] = FormatTemplateDate(clientCase.CourtDecisionAt),
            ["{{courtDecisionEffectiveAt}}"] = FormatTemplateDate(clientCase.CourtDecisionEffectiveAt),
            ["{{executiveWritReceivedAt}}"] = FormatTemplateDate(clientCase.ExecutiveWritReceivedAt),
            ["{{appealDeadlineAt}}"] = FormatTemplateDate(clientCase.AppealDeadlineAt),
            ["{{cassationDeadlineAt}}"] = FormatTemplateDate(clientCase.CassationDeadlineAt),
            ["{{document.type}}"] = documentType,
            ["{{today}}"] = now.ToString("dd.MM.yyyy"),
            ["{{now}}"] = now.ToString("dd.MM.yyyy HH:mm"),
        };

        var result = content;
        foreach (var pair in values)
        {
            result = result.Replace(pair.Key, pair.Value, StringComparison.OrdinalIgnoreCase);
        }

        return result;
    }

    private static IReadOnlyList<string> BuildTemplateParagraphs(
        string templateKey,
        ClientCase clientCase,
        string ownerName,
        string documentType,
        TimeZoneInfo timeZone)
        => templateKey switch
        {
            "claim" =>
            [
                $"В интересах доверителя {ValueOrDash(ownerName)} подготовлено исковое заявление по делу «{ValueOrDash(clientCase.Title)}».",
                "Прошу суд принять заявление к производству, рассмотреть приложенные материалы и вынести судебный акт с учетом фактических обстоятельств дела.",
                "Основания, требования и перечень приложений необходимо уточнить перед отправкой документа."
            ],
            "motion" =>
            [
                $"По делу «{ValueOrDash(clientCase.Title)}» заявляется ходатайство.",
                "Прошу суд рассмотреть настоящее ходатайство и приобщить его к материалам дела.",
                "Конкретную просьбу и правовое основание необходимо заполнить перед направлением документа."
            ],
            "objection" =>
            [
                $"По делу «{ValueOrDash(clientCase.Title)}» подготовлены возражения.",
                "С доводами противоположной стороны не согласны по основаниям, которые подлежат уточнению в тексте документа.",
                "Прошу учесть настоящие возражения при рассмотрении дела."
            ],
            "court-letter" =>
            [
                $"Направляем информацию по делу «{ValueOrDash(clientCase.Title)}».",
                "Просим принять документ к сведению и при необходимости приобщить к материалам дела.",
                "Реквизиты адресата, исходящий номер и приложения необходимо уточнить перед отправкой."
            ],
            "power-of-attorney" =>
            [
                $"Доверитель {ValueOrDash(ownerName)} уполномочивает представителя по делу «{ValueOrDash(clientCase.Title)}».",
                $"Представитель вправе готовить, подписывать и подавать процессуальные документы, получать материалы дела, участвовать в заседаниях и совершать иные действия, необходимые для защиты интересов доверителя. Ответственный по делу: {ValueOrDash(clientCase.ResponsibleUser?.FullName)}.",
                "Срок действия, паспортные данные доверителя и представителя, а также перечень специальных полномочий необходимо проверить и заполнить перед подписанием."
            ],
            "application" =>
            [
                $"По делу «{ValueOrDash(clientCase.Title)}» подготовлено заявление от имени {ValueOrDash(ownerName)}.",
                $"Прошу рассмотреть настоящее заявление, учесть обстоятельства дела и приобщить документ к материалам. Адресат: {ValueOrDash(clientCase.CourtName)}.",
                "Просительную часть, приложения и процессуальные основания необходимо уточнить перед направлением."
            ],
            "procedural-document" =>
            [
                $"Процессуальный документ подготовлен по делу «{ValueOrDash(clientCase.Title)}».",
                $"Документ связан со стадией «{ValueOrDash(clientCase.Stage)}», ближайшее заседание: {ValueOrDash(FormatTemplateDateTime(clientCase.NextHearingAt, timeZone))}.",
                "Перед подачей необходимо проверить процессуальный срок, адресата, полномочия подписанта, список приложений и доказательств."
            ],
            _ =>
            [
                $"Справка сформирована по карточке дела «{ValueOrDash(clientCase.Title)}».",
                $"Клиент / доверитель: {ValueOrDash(ownerName)}.",
                $"Тип документа: {ValueOrDash(documentType)}. Данные предназначены для подготовки рабочего документа и последующей ручной проверки."
            ],
        };

    private static void AppendTemplateRow(StringBuilder html, string label, string? value)
    {
        if (string.IsNullOrWhiteSpace(value))
        {
            return;
        }

        html.Append("      <tr><td>");
        html.Append(E(label));
        html.Append("</td><td>");
        html.Append(E(value));
        html.AppendLine("</td></tr>");
    }

    private static string ResolveCaseOwnerName(ClientCase clientCase)
    {
        if (clientCase.Client is not null && !string.IsNullOrWhiteSpace(clientCase.Client.Name))
        {
            return clientCase.Client.Name;
        }

        if (clientCase.LegalEntity is not null)
        {
            if (!string.IsNullOrWhiteSpace(clientCase.LegalEntity.ShortName))
            {
                return clientCase.LegalEntity.ShortName;
            }

            if (!string.IsNullOrWhiteSpace(clientCase.LegalEntity.FullName))
            {
                return clientCase.LegalEntity.FullName;
            }
        }

        return string.Empty;
    }

    private static string FormatTemplateDate(DateTime? value)
        => value.HasValue ? value.Value.ToString("dd.MM.yyyy") : string.Empty;

    private static string FormatTemplateDateTime(DateTime? value, TimeZoneInfo timeZone)
        => value.HasValue ? CalendarTimeZoneHelper.FormatUserDateTime(value.Value, timeZone) : string.Empty;

    private static string ValueOrDash(string? value)
        => string.IsNullOrWhiteSpace(value) ? "—" : value.Trim();

    private static string E(string? value)
        => WebUtility.HtmlEncode(value ?? string.Empty);

    private bool IsCaseDocumentAvailable(ClientCaseDocument document)
    {
        try
        {
            return _caseDocumentStorage.Exists(document.StoragePath);
        }
        catch (Exception exception) when (
            exception is InvalidOperationException
            or ArgumentException
            or NotSupportedException)
        {
            return false;
        }
    }

    private static IReadOnlyList<ClientCaseDocumentDto> MapDocuments(
        IReadOnlyCollection<ClientCaseDocument> documents,
        IReadOnlyCollection<CaseDocumentTemplateDefinition>? templates = null)
    {
        var versionGroups = documents
            .Where(item => !string.IsNullOrEmpty(item.DocumentKey))
            .GroupBy(item => item.DocumentKey, StringComparer.OrdinalIgnoreCase)
            .ToDictionary(
                group => group.Key,
                group => new { LatestVersion = group.Max(item => item.Version), GroupId = group.Min(item => item.Id) },
                StringComparer.OrdinalIgnoreCase);

        return documents
            .Select(item =>
            {
                if (string.IsNullOrEmpty(item.DocumentKey)) return MapDocument(item, true, templates);
                var group = versionGroups[item.DocumentKey];
                var dto = MapDocument(item, item.Version == group.LatestVersion, templates);
                dto.VersionGroupId = group.GroupId;
                return dto;
            })
            .ToList();
    }

    private async Task<IReadOnlyList<ClientCaseDocumentDto>> MapDocumentsWithLatestAsync(
        IReadOnlyCollection<ClientCaseDocument> documents,
        CancellationToken ct)
    {
        if (documents.Count == 0)
        {
            return Array.Empty<ClientCaseDocumentDto>();
        }

        var caseIds = documents.Select(item => item.ClientCaseId).Distinct().ToArray();
        var documentKeys = documents.Where(item => !string.IsNullOrEmpty(item.DocumentKey))
            .Select(item => item.DocumentKey).Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
        var latestVersions = await _db.ClientCaseDocuments
            .AsNoTracking()
            .Where(item => caseIds.Contains(item.ClientCaseId) && documentKeys.Contains(item.DocumentKey))
            .GroupBy(item => new { item.ClientCaseId, item.DocumentKey })
            .Select(group => new
            {
                group.Key.ClientCaseId,
                group.Key.DocumentKey,
                Version = group.Max(item => item.Version),
            })
            .ToListAsync(ct);
        var latestByKey = latestVersions.ToDictionary(
            item => $"{item.ClientCaseId}:{item.DocumentKey}",
            item => item.Version,
            StringComparer.OrdinalIgnoreCase);

        var templates = await GetCaseDocumentTemplateLibraryAsync(ct);

        return documents
            .Select(item => MapDocument(
                item,
                string.IsNullOrEmpty(item.DocumentKey) ||
                    latestByKey.TryGetValue($"{item.ClientCaseId}:{item.DocumentKey}", out var latest) && item.Version == latest,
                templates))
            .ToList();
    }

    private static ClientCaseDocumentDto MapDocument(
        ClientCaseDocument document,
        bool isLatestVersion,
        IReadOnlyCollection<CaseDocumentTemplateDefinition>? templates = null)
    {
        var template = ResolveDocumentTemplate(document.DocumentKey, templates);

        return new ClientCaseDocumentDto
        {
            Id = document.Id,
            ClientCaseId = document.ClientCaseId,
            DocumentKey = document.DocumentKey,
            TemplateKey = template?.Key,
            TemplateLabel = template?.Title,
            SourceTaskId = ResolveDocumentSourceTaskId(document.DocumentKey),
            SourceEventId = ResolveDocumentSourceId(document.DocumentKey, "court-event-"),
            SourceWorkOrderId = ResolveDocumentSourceId(document.DocumentKey, "work-order-"),
            SourceInvoiceId = ResolveDocumentSourceId(document.DocumentKey, "invoice-"),
            SourceStage = ResolveDocumentSourceStage(document.DocumentKey),
            Version = document.Version,
            DocumentType = document.DocumentType,
            Status = document.Status,
            OriginalFileName = document.OriginalFileName,
            ContentType = document.ContentType,
            SizeBytes = document.SizeBytes,
            SourceType = document.SourceType,
            SourceUrl = document.SourceUrl,
            SourceCheckedAt = document.SourceCheckedAt.HasValue
                ? CalendarTimeZoneHelper.NormalizeUtcInstant(document.SourceCheckedAt.Value)
                : null,
            SourceConfidence = document.SourceConfidence,
            UploadedByUserId = document.UploadedByUserId,
            UploadedByName = document.UploadedByName,
            UploadedAt = CalendarTimeZoneHelper.NormalizeUtcInstant(document.UploadedAt),
            IsLatestVersion = isLatestVersion,
        };
    }

    private static CaseDocumentTemplateDefinition? ResolveDocumentTemplate(
        string documentKey,
        IReadOnlyCollection<CaseDocumentTemplateDefinition>? templates = null)
    {
        const string templatePrefix = "template-";
        if (!documentKey.StartsWith(templatePrefix, StringComparison.OrdinalIgnoreCase))
        {
            return null;
        }

        var templateKey = documentKey[templatePrefix.Length..];
        var definitions = templates is { Count: > 0 }
            ? templates
            : CaseDocumentTemplateDefinitions;
        var definition = definitions.FirstOrDefault(item =>
            string.Equals(item.Key, templateKey, StringComparison.OrdinalIgnoreCase));
        return string.IsNullOrWhiteSpace(definition.Key) ? null : definition;
    }

    private static string BuildWorkOrderDocumentKey(int workOrderId)
        => $"work-order-{workOrderId}";

    private static string BuildInvoiceDocumentKey(int paymentId)
        => $"invoice-{paymentId}";

    private static string BuildWorkOrderActDocumentKey(int actId)
        => $"act-{actId}";

    private static string BuildWorkOrderActLineSourceKey(int workOrderId, int workOrderItemId)
        => $"work-order:{workOrderId}:item:{workOrderItemId}";

    private static string BuildWorkOrderContractDocumentKey(int contractId)
        => $"contract-{contractId}";

    private static string BuildCourtEventDocumentKey(int courtEventId)
        => $"court-event-{courtEventId}";

    private static int? ResolveDocumentSourceTaskId(string documentKey)
    {
        const string taskPrefix = "task-";
        if (!documentKey.StartsWith(taskPrefix, StringComparison.OrdinalIgnoreCase))
        {
            return null;
        }

        var rest = documentKey[taskPrefix.Length..];
        var separatorIndex = rest.IndexOf('-', StringComparison.Ordinal);
        if (separatorIndex <= 0)
        {
            return null;
        }

        return int.TryParse(rest[..separatorIndex], NumberStyles.Integer, CultureInfo.InvariantCulture, out var taskId)
            ? taskId
            : null;
    }

    private static int? ResolveDocumentSourceId(string documentKey, string prefix)
    {
        if (!documentKey.StartsWith(prefix, StringComparison.OrdinalIgnoreCase))
        {
            return null;
        }

        var rest = documentKey[prefix.Length..];
        var separatorIndex = rest.IndexOf('-', StringComparison.Ordinal);
        var rawId = separatorIndex < 0 ? rest : rest[..separatorIndex];
        return int.TryParse(rawId, NumberStyles.Integer, CultureInfo.InvariantCulture, out var sourceId)
            ? sourceId
            : null;
    }

    private static string? ResolveDocumentSourceStage(string documentKey)
    {
        const string stagePrefix = "stage-";
        if (!documentKey.StartsWith(stagePrefix, StringComparison.OrdinalIgnoreCase))
        {
            return null;
        }

        var rest = documentKey[stagePrefix.Length..];
        var separatorIndex = rest.IndexOf('-', StringComparison.Ordinal);
        var sourceStage = separatorIndex < 0 ? rest : rest[..separatorIndex];
        return string.IsNullOrWhiteSpace(sourceStage) ? null : sourceStage;
    }

    private static ClientCaseSummaryDto MapCaseSummary(ClientCase clientCase, bool canViewFinance = true)
    {
        if (!canViewFinance)
        {
            return new ClientCaseSummaryDto
            {
                Id = clientCase.Id,
                Title = clientCase.Title,
                CaseNumber = clientCase.CaseNumber,
                Status = clientCase.Status.ToString(),
                StatusLabel = FormatCaseStatus(clientCase.Status),
                Priority = clientCase.Priority,
                PriorityLabel = FormatCasePriority(clientCase.Priority),
                Stage = clientCase.Stage,
                OwnerName = clientCase.Client?.Name
                    ?? clientCase.LegalEntity?.ShortName
                    ?? clientCase.LegalEntity?.FullName
                    ?? string.Empty,
                ResponsibleUserId = clientCase.ResponsibleUserId,
                ResponsibleName = FormatCaseResponsible(clientCase.ResponsibleUser),
                StartDate = clientCase.StartDate,
                DueDate = clientCase.DueDate,
                NextHearingAt = clientCase.NextHearingAt,
                OpenTaskCount = clientCase.OpenTaskCount,
                OverdueTaskCount = clientCase.OverdueTaskCount,
                CompletedTaskCount = clientCase.CompletedTaskCount,
                TaskProgressPercent = clientCase.TaskProgressPercent,
                TaskSummaryVisibility = clientCase.TaskSummaryVisibility,
                FeeAmount = null,
                PaidAmount = 0m,
                DebtAmount = 0m,
                LastTaskAt = clientCase.LastTaskAt,
                LastViewedAt = clientCase.LastViewedAt,
                LastViewedByResponsibleAt = clientCase.LastViewedAt,
                LastViewedByResponsibleUserId = clientCase.LastViewedByUserId,
                LastViewedByResponsibleUserName = clientCase.LastViewedByUserName,
            };
        }

        var paidAmount = clientCase.IncomePaid;
        var debtAmount = CaseFinanceAccruals.ResolveCaseDebt(
            clientCase.FeeAmount, paidAmount, clientCase.IncomeOutstanding, clientCase.IncomeAccrualReduction);

        return new ClientCaseSummaryDto
        {
            Id = clientCase.Id,
            HasCompletePaymentVisibility = clientCase.HasCompletePaymentVisibility,
            Title = clientCase.Title,
            CaseNumber = clientCase.CaseNumber,
            Status = clientCase.Status.ToString(),
            StatusLabel = FormatCaseStatus(clientCase.Status),
            Priority = clientCase.Priority,
            PriorityLabel = FormatCasePriority(clientCase.Priority),
            Stage = clientCase.Stage,
            OwnerName = clientCase.Client?.Name
                ?? clientCase.LegalEntity?.ShortName
                ?? clientCase.LegalEntity?.FullName
                ?? string.Empty,
            ResponsibleUserId = clientCase.ResponsibleUserId,
            ResponsibleName = FormatCaseResponsible(clientCase.ResponsibleUser),
            StartDate = clientCase.StartDate,
            DueDate = clientCase.DueDate,
            NextHearingAt = clientCase.NextHearingAt,
            OpenTaskCount = clientCase.OpenTaskCount,
            OverdueTaskCount = clientCase.OverdueTaskCount,
            CompletedTaskCount = clientCase.CompletedTaskCount,
            TaskProgressPercent = clientCase.TaskProgressPercent,
            TaskSummaryVisibility = clientCase.TaskSummaryVisibility,
            FeeAmount = clientCase.FeeAmount,
            PaidAmount = paidAmount,
            DebtAmount = debtAmount,
            LastTaskAt = clientCase.LastTaskAt,
            LastViewedAt = clientCase.LastViewedAt,
            LastViewedByResponsibleAt = clientCase.LastViewedAt,
            LastViewedByResponsibleUserId = clientCase.LastViewedByUserId,
            LastViewedByResponsibleUserName = clientCase.LastViewedByUserName,
        };
    }

    private static void PopulateResponsibleViewAliases(IEnumerable<ClientCase> cases)
    {
        foreach (var clientCase in cases)
        {
            clientCase.LastViewedByResponsibleAt = clientCase.LastViewedAt;
            clientCase.LastViewedByResponsibleUserId = clientCase.LastViewedByUserId;
            clientCase.LastViewedByResponsibleUserName = clientCase.LastViewedByUserName;
        }
    }

    private static ClientCaseAccessRequestListItemDto MapClientCaseAccessRequest(ClientCaseAccessRequestRow clientCase)
        => new()
        {
            ClientCaseId = clientCase.ClientCaseId,
            CaseNumber = clientCase.CaseNumber,
            Title = clientCase.Title,
            OwnerName = clientCase.ClientName
                ?? clientCase.LegalEntityShortName
                ?? clientCase.LegalEntityFullName
                ?? string.Empty,
            ResponsibleUserId = clientCase.ResponsibleUserId,
            ResponsibleName = FormatCaseResponsible(clientCase.ResponsibleFullName, clientCase.ResponsibleEmail),
            RequestedAt = clientCase.RequestedAt,
            RequestedByUserId = clientCase.AccessRequestedByUserId,
            RequestedByUserName = clientCase.AccessRequestedByUserName,
            Reason = clientCase.Reason,
            IsHiddenFromExecutor = clientCase.IsHiddenFromExecutor,
        };

    private static ClientCaseFinanceTotalsDto BuildFinanceTotals(ClientCase clientCase, IReadOnlyCollection<CaseFinancePayment> payments,
        decimal incomeReduction, DateTime today, bool filtered)
    {
        var totals = new ClientCaseFinanceTotalsDto
        {
            FeeAmount = filtered ? 0m : clientCase.FeeAmount,
        };

        foreach (var payment in payments)
        {
            var status = ResolveFinancePaymentDisplayStatus(payment, today);
            var open = !payment.ClosedByReversal && status is not (PaymentStatus.Completed or PaymentStatus.Cancelled);
            var overdue = open && status == PaymentStatus.Overdue ? payment.OutstandingAmount : 0m;
            var planned = open && status != PaymentStatus.Overdue ? payment.OutstandingAmount : 0m;
            if (payment.Source.Type == PaymentType.Income)
            {
                totals.IncomeTotal += payment.Amount;
                totals.IncomePaid += payment.PaidAmount;
                totals.IncomeOutstanding += payment.OutstandingAmount;
                totals.IncomeCount += 1;
                totals.IncomePlanned += planned;
                totals.IncomeOverdue += overdue;
            }
            else
            {
                totals.ExpenseTotal += payment.Amount;
                totals.ExpensePaid += payment.PaidAmount;
                totals.ExpenseOutstanding += payment.OutstandingAmount;
                totals.ExpenseCount += 1;
                totals.ExpensePlanned += planned;
                totals.ExpenseOverdue += overdue;
            }
        }

        totals.PlannedMargin = totals.IncomeTotal - totals.ExpenseTotal;
        totals.PaidMargin = totals.IncomePaid - totals.ExpensePaid;
        // Гонорар и уменьшение при сторно относятся ко всему делу, а не к периоду.
        totals.OutstandingBalance = filtered ? totals.IncomeOutstanding : CaseFinanceAccruals.ResolveCaseDebt(
            clientCase.FeeAmount, totals.IncomePaid, totals.IncomeOutstanding, incomeReduction);
        return totals;
    }

    private static ClientCaseFinanceCalendarDto BuildFinanceCalendar(IReadOnlyCollection<CaseFinancePayment> payments, DateTime today)
    {
        var calendar = new ClientCaseFinanceCalendarDto();

        foreach (var payment in payments)
        {
            var outstanding = payment.OutstandingAmount;
            calendar.PaymentCount += 1;
            calendar.PlanTotal += payment.Amount;
            calendar.PaidTotal += payment.PaidAmount;
            calendar.OutstandingTotal += outstanding;

            if (payment.ClosedByReversal)
            {
                continue;
            }
            if (payment.Source.Status == PaymentStatus.Cancelled)
            {
                calendar.CancelledCount += 1;
                continue;
            }

            if (outstanding <= 0m || payment.Source.Status == PaymentStatus.Completed)
            {
                calendar.PaidCount += 1;
                continue;
            }

            var plannedDate = ResolveFinancePaymentCalendarDate(payment.Source).Date;
            if (payment.Source.Status == PaymentStatus.Overdue || plannedDate < today)
            {
                calendar.OverdueCount += 1;
                calendar.OverdueTotal += outstanding;
                continue;
            }

            calendar.PlannedCount += 1;
            calendar.NextPaymentDate = calendar.NextPaymentDate is null || plannedDate < calendar.NextPaymentDate.Value.Date
                ? plannedDate
                : calendar.NextPaymentDate;
        }

        return calendar;
    }

    private static IReadOnlyList<ClientCaseFinanceInvoiceDto> BuildFinanceInvoices(
        IReadOnlyCollection<CaseFinancePayment> payments,
        IReadOnlyCollection<Payment> cards,
        IReadOnlyDictionary<int, Contract> contractsById,
        DateTime today)
    {
        // Заголовок рассрочки нужен для ссылки и даты счёта, но не входит в сумму графика.
        var documents = cards.ToLookup(BuildFinanceInvoiceKey, StringComparer.OrdinalIgnoreCase);
        return payments
            .Where(payment => payment.IsReversedInvoice || IsFinanceInvoiceCandidate(payment.Source))
            .GroupBy(payment => payment.IsReversedInvoice ? $"invoice:{payment.Source.InvoiceId}" : BuildFinanceInvoiceKey(payment.Source),
                StringComparer.OrdinalIgnoreCase)
            .Select(group => MapFinanceInvoice(group.ToList(), documents[group.Key].MinBy(row => row.Id), contractsById, today))
            .OrderByDescending(invoice => invoice.Date ?? DateTime.MinValue)
            .ThenBy(invoice => invoice.Number)
            .ThenBy(invoice => invoice.Id)
            .ToList();
    }

    private static bool IsFinanceInvoiceCandidate(Payment payment)
        => payment.DocumentKind == DocumentKind.Invoice
           || !string.IsNullOrWhiteSpace(payment.Account)
           || !string.IsNullOrWhiteSpace(payment.LegacyAccountNumber);

    private static string BuildFinanceInvoiceKey(Payment payment)
    {
        if (payment.InvoiceId is > 0) return $"invoice:{payment.InvoiceId}";
        var number = NormalizeFinanceInvoiceNumber(payment.LegacyAccountNumber ?? payment.Account);
        var date = payment.LegacyAccountDate ?? payment.AccountDate;
        if (!string.IsNullOrWhiteSpace(number))
        {
            var client = payment.Type == PaymentType.Expense ? payment.ExpenseClientId ?? payment.ClientId : payment.ClientId;
            var company = payment.Type == PaymentType.Expense ? payment.ExpenseLegalEntityId ?? payment.LegalEntityId : payment.LegalEntityId;
            var period = date?.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture) ?? payment.Date.Year.ToString(CultureInfo.InvariantCulture);
            return $"{payment.SellerCompanyId}:{payment.SellerBranchId}:{client}:{company}:{payment.Type}:{number}:{period}";
        }

        return $"payment:{payment.Id}";
    }

    private static ClientCaseFinanceInvoiceDto MapFinanceInvoice(
        IReadOnlyCollection<CaseFinancePayment> group,
        Payment? document,
        IReadOnlyDictionary<int, Contract> contractsById,
        DateTime today)
    {
        var representative = document ?? group.Select(payment => payment.Source)
            .OrderByDescending(payment => payment.DocumentKind == DocumentKind.Invoice)
            .ThenBy(payment => payment.Id)
            .First();
        var contract = representative.ContractId.HasValue && contractsById.TryGetValue(representative.ContractId.Value, out var directContract)
            ? directContract
            : null;

        var amount = group.Sum(payment => payment.Amount);
        var paidAmount = group.Sum(payment => payment.PaidAmount);
        var outstandingAmount = group.Sum(payment => payment.OutstandingAmount);

        return new ClientCaseFinanceInvoiceDto
        {
            Id = document?.Id ?? group.Select(payment => payment.InvoiceDocumentId).FirstOrDefault(id => id.HasValue) ?? representative.Id,
            CanOpen = document != null,
            Number = ResolveFinanceInvoiceNumber(representative),
            CounterpartyName = representative.CounterpartyName,
            SourcePaymentIds = group.Select(row => row.Source.Id).ToArray(),
            Date = representative.LegacyAccountDate ?? representative.AccountDate ?? representative.Date,
            Amount = amount,
            PaidAmount = paidAmount,
            OutstandingAmount = outstandingAmount,
            Status = outstandingAmount == 0m && group.Any(payment => payment.IsReversedInvoice)
                ? PostedInvoiceAccrualReversal.ClosedStatus : ResolveFinanceGroupStatus(group, today),
            WorkflowStatus = representative.InvoiceWorkflowStatus,
            ContractId = contract?.Id,
            ContractNumber = contract?.Number,
        };
    }

    private static string ResolveFinanceInvoiceNumber(Payment payment)
    {
        var number = payment.LegacyAccountNumber ?? payment.Account;
        return !string.IsNullOrWhiteSpace(number)
            ? number.Trim()
            : $"#{payment.Id}";
    }

    private static string ResolveFinanceGroupStatus(IReadOnlyCollection<CaseFinancePayment> payments, DateTime today)
    {
        if (payments.Any(payment => ResolveFinancePaymentDisplayStatus(payment, today) == PaymentStatus.Overdue))
        {
            return PaymentStatus.Overdue.ToString();
        }

        if (payments.All(payment => ResolveFinancePaymentDisplayStatus(payment, today) == PaymentStatus.Completed))
        {
            return PaymentStatus.Completed.ToString();
        }

        if (payments.Any(payment => payment.Source.Status == PaymentStatus.Processing))
        {
            return PaymentStatus.Processing.ToString();
        }

        return PaymentStatus.Pending.ToString();
    }

    private static ClientCaseFinancePaymentDto MapFinancePayment(
        CaseFinancePayment balance,
        IReadOnlyDictionary<int, Contract> visibleContracts,
        DateTime today)
    {
        var payment = balance.Source;
        return new()
        {
            Id = payment.Id,
            DocumentKind = payment.DocumentKind.ToString(),
            Type = payment.Type.ToString(),
            Amount = balance.Amount,
            PaidAmount = balance.PaidAmount,
            OutstandingAmount = balance.OutstandingAmount,
            Status = balance.ClosedByReversal ? PostedInvoiceAccrualReversal.ClosedStatus
                : ResolveFinancePaymentDisplayStatus(balance, today).ToString(),
            Date = payment.Date,
            PlannedDate = ResolveFinancePaymentCalendarDate(payment),
            PaidDate = payment.PaidDate,
            CounterpartyName = payment.CounterpartyName,
            InvoiceId = balance.InvoiceDocumentId ?? (payment.DocumentKind == DocumentKind.Invoice ? payment.Id : null),
            InvoiceNumber = IsFinanceInvoiceCandidate(payment) ? ResolveFinanceInvoiceNumber(payment) : null,
            InvoiceDate = IsFinanceInvoiceCandidate(payment) ? payment.LegacyAccountDate ?? payment.AccountDate ?? payment.Date : null,
            ContractId = payment.ContractId.HasValue && visibleContracts.ContainsKey(payment.ContractId.Value)
                ? payment.ContractId
                : null,
            ContractNumber = payment.ContractId.HasValue && visibleContracts.TryGetValue(payment.ContractId.Value, out var contract)
                ? contract.Number
                : null,
            PaymentSourceName = payment.PaymentSource?.Name,
            PaymentOrderNumber = payment.PaymentOrderNumber,
            PaymentDocumentDate = payment.PaymentDocumentDate,
            Description = FinanceDescription(payment.Description),
        };
    }

    private static PaymentStatus ResolveFinancePaymentDisplayStatus(CaseFinancePayment balance, DateTime today)
    {
        var payment = balance.Source;
        if (payment.Status is PaymentStatus.Completed or PaymentStatus.Cancelled)
        {
            return payment.Status;
        }

        if (balance.OutstandingAmount <= 0m)
        {
            return PaymentStatus.Completed;
        }

        var plannedDate = ResolveFinancePaymentCalendarDate(payment).Date;
        return payment.Status == PaymentStatus.Overdue || plannedDate < today
            ? PaymentStatus.Overdue
            : payment.Status;
    }

    private static ClientCaseFinanceContractDto MapFinanceContract(Contract contract)
        => new()
        {
            Id = contract.Id,
            Number = contract.Number,
            Title = contract.Title,
            Date = contract.Date,
            Amount = contract.Amount,
            Status = contract.Status,
        };

    private static DateTime ResolveFinancePaymentCalendarDate(Payment payment)
        => payment.PlannedDate != default
            ? payment.PlannedDate
            : payment.Date;

    private static string? NormalizeFinanceInvoiceNumber(string? value)
        => string.IsNullOrWhiteSpace(value) ? null : value.Trim().ToLowerInvariant();

    private async Task<(ExternalWorkOrderApprovalTransaction? Transaction, ActionResult? Error)> BeginWorkOrderMutationAsync(
        int id, CancellationToken ct)
    {
        var visibility = await ResolveCasesVisibilityAsync(ct);
        if (visibility is null)
            return (null, Unauthorized());
        if (!await _db.ClientCases.AsNoTracking()
            .ApplyClientCaseVisibility(visibility).AnyAsync(item => item.Id == id, ct))
            return (null, NotFound());

        try
        {
            return (await ExternalWorkOrderApprovalTransaction.BeginForCaseAsync(_db, id, ct, clearTracker: false), null);
        }
        catch (ExternalWorkOrderApprovalException ex) when (ex.Code == "approval_busy")
        {
            return (null, MapExternalWorkOrderApprovalError(ex));
        }
    }

    private async Task RevokeSupersededExternalWorkOrderApprovalsAsync(int workOrderId, string reason, CancellationToken ct)
    {
        var active = await _db.ExternalWorkOrderApprovalRequests
            .Where(item => item.ClientCaseWorkOrderId == workOrderId && (item.Status == "pending" || item.Status == "opened"))
            .ToListAsync(ct);
        var actorId = User.GetUserId();
        var actorName = User.GetDisplayName();
        foreach (var request in active)
            ExternalWorkOrderApprovalService.Revoke(request, actorId, actorName, reason);
    }

    private async Task<ActionResult<(ClientCase ClientCase, ClientCaseWorkOrder WorkOrder)>> LoadEditableWorkOrderAsync(
        int id,
        CancellationToken ct,
        bool refreshTracking = false)
    {
        var visibility = await ResolveCasesVisibilityAsync(ct);
        if (visibility is null)
        {
            return Unauthorized();
        }

        if (refreshTracking)
        {
            var trackedCase = _db.ClientCases.Local.SingleOrDefault(item => item.Id == id);
            if (trackedCase is not null) await _db.Entry(trackedCase).ReloadAsync(ct);
            // The Include below must load the current order and all its items in one query.
            var trackedOrder = _db.ClientCaseWorkOrders.Local.SingleOrDefault(item => item.ClientCaseId == id);
            var orderId = trackedOrder?.Id;
            if (orderId is null && _db.ClientCaseWorkOrderItems.Local.Count > 0)
                orderId = await _db.ClientCaseWorkOrders.Where(item => item.ClientCaseId == id)
                    .Select(item => (int?)item.Id).SingleOrDefaultAsync(ct);
            if (orderId.HasValue)
            {
                var trackedItems = _db.ClientCaseWorkOrderItems.Local
                    .Where(item => item.ClientCaseWorkOrderId == orderId.Value).ToArray();
                foreach (var item in trackedItems) _db.Entry(item).State = EntityState.Detached;
            }
            if (trackedOrder is not null) _db.Entry(trackedOrder).State = EntityState.Detached;
        }

        var clientCase = await _db.ClientCases
            .ApplyClientCaseVisibility(visibility)
            .Include(item => item.Client)
            .Include(item => item.LegalEntity)
            .Include(item => item.ResponsibleUser)
            .FirstOrDefaultAsync(item => item.Id == id, ct);
        if (clientCase is null)
        {
            return NotFound();
        }

        var workOrder = await _db.ClientCaseWorkOrders
            .Include(item => item.Items)
            .FirstOrDefaultAsync(item => item.ClientCaseId == id, ct);
        if (workOrder is null)
        {
            return NotFound();
        }

        return (clientCase, workOrder);
    }

    private async Task<(ClientCaseWorkOrderItem? Item, string? Error)> BuildWorkOrderItemAsync(
        ClientCaseWorkOrder workOrder,
        UpsertClientCaseWorkOrderItemRequest? request,
        CancellationToken ct)
    {
        var nextSortOrder = workOrder.Items.Count == 0 ? 1 : workOrder.Items.Max(item => item.SortOrder) + 1;
        var item = new ClientCaseWorkOrderItem
        {
            ClientCaseWorkOrderId = workOrder.Id,
            SortOrder = request?.SortOrder > 0 ? request.SortOrder.Value : nextSortOrder,
        };
        var error = await ApplyWorkOrderItemAsync(item, request, ct);
        return (item, error);
    }

    private async Task<string?> ApplyWorkOrderItemAsync(
        ClientCaseWorkOrderItem item,
        UpsertClientCaseWorkOrderItemRequest? request,
        CancellationToken ct)
    {
        item.ServiceName = Truncate(NormalizeRequired(request?.ServiceName, item.ServiceName), 200);
        item.Description = Truncate(NormalizeOptional(request?.Description) ?? item.Description, 1000);
        item.DueDate = request?.DueDate ?? item.DueDate;
        item.Quantity = NormalizePositiveMoney(request?.Quantity, item.Quantity <= 0 ? 1 : item.Quantity);
        item.UnitPrice = NormalizeNonNegativeMoney(request?.UnitPrice, item.UnitPrice);
        item.TotalAmount = decimal.Round(item.Quantity * item.UnitPrice, 2, MidpointRounding.AwayFromZero);
        if (request?.SortOrder is > 0)
        {
            item.SortOrder = request.SortOrder.Value;
        }

        if (request?.ExecutorUserId is not null)
        {
            if (request.ExecutorUserId <= 0)
            {
                item.ExecutorUserId = null;
                item.ExecutorName = string.Empty;
            }
            else
            {
                var executor = await _db.Users
                    .AsNoTracking()
                    .FirstOrDefaultAsync(user => user.Id == request.ExecutorUserId.Value && user.IsActive, ct);
                if (executor is null)
                {
                    return "Исполнитель услуги не найден или неактивен.";
                }

                item.ExecutorUserId = executor.Id;
                item.ExecutorName = executor.FullName;
            }
        }
        else if (NormalizeOptional(request?.ExecutorName) is { } executorName)
        {
            item.ExecutorName = Truncate(executorName, 256);
        }

        return null;
    }

    private static void RecalculateWorkOrder(ClientCaseWorkOrder workOrder)
    {
        foreach (var item in workOrder.Items)
        {
            item.TotalAmount = CalculateWorkOrderItemTotal(item);
        }

        workOrder.TotalAmount = decimal.Round(workOrder.Items.Sum(item => item.TotalAmount), 2, MidpointRounding.AwayFromZero);
    }

    private static bool WorkOrderHasPositiveTotal(ClientCaseWorkOrder workOrder)
        => decimal.Round(workOrder.Items.Sum(CalculateWorkOrderItemTotal), 2, MidpointRounding.AwayFromZero) > 0m;

    private static decimal CalculateWorkOrderItemTotal(ClientCaseWorkOrderItem item)
        => decimal.Round(item.Quantity * item.UnitPrice, 2, MidpointRounding.AwayFromZero);

    private void StampWorkOrderUpdate(ClientCaseWorkOrder workOrder)
    {
        workOrder.UpdatedAt = DateTime.UtcNow;
        workOrder.UpdatedByUserId = User.GetUserId();
        workOrder.UpdatedByUserName = User.GetDisplayName();
    }

    private void ApplyWorkOrderApprovalDecision(ClientCaseWorkOrder workOrder, string status, string? comment)
    {
        workOrder.Status = status;
        workOrder.ApprovalDecisionAt = DateTime.UtcNow;
        workOrder.ApprovalDecisionByUserId = User.GetUserId();
        workOrder.ApprovalDecisionByUserName = User.GetDisplayName();
        workOrder.ApprovalComment = Truncate(NormalizeOptional(comment) ?? string.Empty, 1000);
        StampWorkOrderUpdate(workOrder);
    }

    private static string FormatOptionalComment(string? comment)
    {
        var normalized = NormalizeOptional(comment);
        return normalized is null ? string.Empty : $" Комментарий: {normalized}.";
    }

    private static ClientCaseWorkOrderDto MapWorkOrder(ClientCaseWorkOrder workOrder)
    {
        RecalculateWorkOrder(workOrder);
        return new ClientCaseWorkOrderDto
        {
            Id = workOrder.Id,
            ClientCaseId = workOrder.ClientCaseId,
            Title = workOrder.Title,
            Status = workOrder.Status,
            StatusLabel = FormatWorkOrderStatus(workOrder.Status),
            Currency = workOrder.Currency,
            Notes = workOrder.Notes,
            TotalAmount = workOrder.TotalAmount,
            CreatedAt = workOrder.CreatedAt,
            CreatedByUserId = workOrder.CreatedByUserId,
            CreatedByUserName = workOrder.CreatedByUserName,
            UpdatedAt = workOrder.UpdatedAt,
            UpdatedByUserId = workOrder.UpdatedByUserId,
            UpdatedByUserName = workOrder.UpdatedByUserName,
            ApprovalRequestedAt = workOrder.ApprovalRequestedAt,
            ApprovalRequestedByUserId = workOrder.ApprovalRequestedByUserId,
            ApprovalRequestedByUserName = workOrder.ApprovalRequestedByUserName,
            ApprovalDecisionAt = workOrder.ApprovalDecisionAt,
            ApprovalDecisionByUserId = workOrder.ApprovalDecisionByUserId,
            ApprovalDecisionByUserName = workOrder.ApprovalDecisionByUserName,
            ApprovalComment = workOrder.ApprovalComment,
            Items = workOrder.Items
                .OrderBy(item => item.SortOrder)
                .ThenBy(item => item.Id)
                .Select(MapWorkOrderItem)
                .ToList(),
        };
    }

    private static ClientCaseWorkOrderItemDto MapWorkOrderItem(ClientCaseWorkOrderItem item)
        => new()
        {
            Id = item.Id,
            ClientCaseWorkOrderId = item.ClientCaseWorkOrderId,
            ServiceName = item.ServiceName,
            Description = item.Description,
            ExecutorUserId = item.ExecutorUserId,
            ExecutorName = item.ExecutorName,
            DueDate = item.DueDate,
            Quantity = item.Quantity,
            UnitPrice = item.UnitPrice,
            TotalAmount = item.TotalAmount,
            SortOrder = item.SortOrder,
        };

    private static string BuildWorkOrderPrintHtml(ClientCase clientCase, ClientCaseWorkOrder workOrder)
    {
        RecalculateWorkOrder(workOrder);
        var rows = string.Join(Environment.NewLine, workOrder.Items
            .OrderBy(item => item.SortOrder)
            .ThenBy(item => item.Id)
            .Select((item, index) => $"""
              <tr>
                <td>{index + 1}</td>
                <td>
                  <strong>{Html(item.ServiceName)}</strong>
                  <div class="muted">{Html(item.Description)}</div>
                </td>
                <td>{Html(item.ExecutorName)}</td>
                <td>{Html(FormatRuDate(item.DueDate))}</td>
                <td class="num">{Html(item.Quantity.ToString("N2", CultureInfo.GetCultureInfo("ru-RU")))}</td>
                <td class="num">{Html(FormatMoney(item.UnitPrice))}</td>
                <td class="num">{Html(FormatMoney(item.TotalAmount))}</td>
              </tr>
            """));
        if (string.IsNullOrWhiteSpace(rows))
        {
            rows = """<tr><td colspan="7" class="empty">Услуги пока не добавлены.</td></tr>""";
        }

        return $$"""
<!doctype html>
<html lang="ru">
<head>
  <meta charset="utf-8" />
  <title>Заказ-наряд {{Html(workOrder.Title)}}</title>
  <style>
    :root { color-scheme: light; font-family: Inter, Arial, sans-serif; color: #0f172a; }
    body { margin: 0; padding: 32px; background: #f8fafc; }
    main { max-width: 1100px; margin: 0 auto; background: #fff; border: 1px solid #e2e8f0; border-radius: 12px; padding: 28px; }
    h1 { margin: 0; font-size: 28px; line-height: 1.2; }
    h2 { margin: 28px 0 10px; font-size: 16px; text-transform: uppercase; letter-spacing: .08em; color: #64748b; }
    .meta { margin-top: 8px; color: #64748b; font-size: 13px; }
    .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; margin-top: 20px; }
    .stat { border: 1px solid #e2e8f0; border-radius: 10px; padding: 12px; background: #f8fafc; }
    .stat span { display: block; color: #64748b; font-size: 12px; text-transform: uppercase; letter-spacing: .08em; }
    .stat strong { display: block; margin-top: 6px; font-size: 18px; }
    table { width: 100%; border-collapse: collapse; margin-top: 12px; font-size: 13px; }
    th, td { border-bottom: 1px solid #e2e8f0; padding: 10px 8px; text-align: left; vertical-align: top; }
    th { color: #475569; font-size: 11px; text-transform: uppercase; letter-spacing: .08em; background: #f8fafc; }
    .num { text-align: right; white-space: nowrap; }
    .muted { margin-top: 3px; color: #64748b; font-size: 12px; }
    .empty { text-align: center; color: #64748b; padding: 24px; }
    .total { margin-top: 18px; display: flex; justify-content: flex-end; font-size: 20px; font-weight: 700; }
    @media print { body { padding: 0; background: #fff; } main { border: 0; border-radius: 0; } }
  </style>
</head>
<body>
  <main>
    <h1>Заказ-наряд / предварительный расчет</h1>
    <div class="grid">
      <div class="stat"><span>Дело</span><strong>{{Html(clientCase.Title)}}</strong><div class="muted">{{Html(clientCase.CaseNumber)}}</div></div>
      <div class="stat"><span>Клиент</span><strong>{{Html(GetOwnerName(clientCase))}}</strong></div>
      <div class="stat"><span>Ответственный</span><strong>{{Html(GetResponsibleName(clientCase))}}</strong></div>
      <div class="stat"><span>Статус</span><strong>{{Html(FormatWorkOrderStatus(workOrder.Status))}}</strong></div>
      <div class="stat"><span>Валюта</span><strong>{{Html(workOrder.Currency)}}</strong></div>
      <div class="stat"><span>Итого</span><strong>{{Html(FormatMoney(workOrder.TotalAmount))}}</strong></div>
    </div>
    <h2>{{Html(workOrder.Title)}}</h2>
    <div class="meta">{{Html(workOrder.Notes)}}</div>
    <table>
      <thead>
        <tr>
          <th>№</th>
          <th>Услуга</th>
          <th>Исполнитель</th>
          <th>Срок</th>
          <th class="num">Кол-во</th>
          <th class="num">Цена</th>
          <th class="num">Сумма</th>
        </tr>
      </thead>
      <tbody>
{{rows}}
      </tbody>
    </table>
    <div class="total">Итого: {{Html(FormatMoney(workOrder.TotalAmount))}}</div>
  </main>
</body>
</html>
""";
    }

    private static string BuildWorkOrderInvoiceDocumentHtml(
        ClientCase clientCase,
        ClientCaseWorkOrder workOrder,
        Payment payment,
        string number,
        DateTime invoiceDate,
        DateTime dueDate)
    {
        var rows = string.Join(Environment.NewLine, payment.InvoiceLineItems
            .OrderBy(item => item.SortOrder)
            .ThenBy(item => item.Id)
            .Select((item, index) => $"""
              <tr>
                <td>{index + 1}</td>
                <td>{Html(item.Name)}</td>
                <td class="num">{Html(item.Quantity.ToString("N2", CultureInfo.GetCultureInfo("ru-RU")))}</td>
                <td>{Html(item.Unit)}</td>
                <td class="num">{Html(FormatMoney(item.Price))}</td>
                <td class="num">{Html(FormatMoney(item.Quantity * item.Price))}</td>
              </tr>
            """));
        if (string.IsNullOrWhiteSpace(rows))
        {
            rows = """<tr><td colspan="6" class="empty">Позиции счета пока не добавлены.</td></tr>""";
        }

        return $$"""
<!doctype html>
<html lang="ru">
<head>
  <meta charset="utf-8" />
  <title>Счет №{{Html(number)}}</title>
  <style>
    :root { color-scheme: light; font-family: Inter, Arial, sans-serif; color: #0f172a; }
    body { margin: 0; padding: 32px; background: #f8fafc; }
    main { max-width: 1000px; margin: 0 auto; background: #fff; border: 1px solid #e2e8f0; border-radius: 12px; padding: 28px; }
    h1 { margin: 0; font-size: 28px; line-height: 1.2; }
    .meta { margin-top: 8px; color: #64748b; font-size: 13px; }
    .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; margin-top: 20px; }
    .stat { border: 1px solid #e2e8f0; border-radius: 10px; padding: 12px; background: #f8fafc; }
    .stat span { display: block; color: #64748b; font-size: 12px; text-transform: uppercase; letter-spacing: .08em; }
    .stat strong { display: block; margin-top: 6px; font-size: 18px; }
    table { width: 100%; border-collapse: collapse; margin-top: 18px; font-size: 13px; }
    th, td { border-bottom: 1px solid #e2e8f0; padding: 10px 8px; text-align: left; vertical-align: top; }
    th { color: #475569; font-size: 11px; text-transform: uppercase; letter-spacing: .08em; background: #f8fafc; }
    .num { text-align: right; white-space: nowrap; }
    .empty { text-align: center; color: #64748b; padding: 24px; }
    .total { margin-top: 18px; display: flex; justify-content: flex-end; font-size: 20px; font-weight: 700; }
    @media print { body { padding: 0; background: #fff; } main { border: 0; border-radius: 0; } }
  </style>
</head>
<body>
  <main>
    <h1>Счет №{{Html(number)}}</h1>
    <div class="grid">
      <div class="stat"><span>Дело</span><strong>{{Html(clientCase.Title)}}</strong><div class="meta">{{Html(clientCase.CaseNumber)}}</div></div>
      <div class="stat"><span>Клиент</span><strong>{{Html(GetOwnerName(clientCase))}}</strong></div>
      <div class="stat"><span>Основание</span><strong>{{Html(workOrder.Title)}}</strong></div>
      <div class="stat"><span>Дата счета</span><strong>{{Html(FormatRuDate(invoiceDate))}}</strong></div>
      <div class="stat"><span>Срок оплаты</span><strong>{{Html(FormatRuDate(dueDate))}}</strong></div>
      <div class="stat"><span>Сумма</span><strong>{{Html(FormatMoney(payment.Amount))}}</strong></div>
    </div>
    <table>
      <thead>
        <tr>
          <th>№</th>
          <th>Услуга</th>
          <th class="num">Кол-во</th>
          <th>Ед.</th>
          <th class="num">Цена</th>
          <th class="num">Сумма</th>
        </tr>
      </thead>
      <tbody>
{{rows}}
      </tbody>
    </table>
    <div class="total">Итого: {{Html(FormatMoney(payment.Amount))}}</div>
  </main>
</body>
</html>
""";
    }

    private static string BuildWorkOrderActDocumentHtml(
        ClientCase clientCase,
        ClientCaseWorkOrder workOrder,
        Act act)
    {
        var rows = string.Join(Environment.NewLine, act.LineItems
            .OrderBy(item => item.SortOrder)
            .ThenBy(item => item.Id)
            .Select((item, index) => $"""
              <tr>
                <td>{index + 1}</td>
                <td>{Html(item.Name)}</td>
                <td class="num">{Html(item.Quantity.ToString("N2", CultureInfo.GetCultureInfo("ru-RU")))}</td>
                <td>{Html(item.Unit)}</td>
                <td class="num">{Html(FormatMoney(item.Price))}</td>
                <td class="num">{Html(FormatMoney(item.Quantity * item.Price))}</td>
              </tr>
            """));
        if (string.IsNullOrWhiteSpace(rows))
        {
            rows = """<tr><td colspan="6" class="empty">Позиции акта пока не добавлены.</td></tr>""";
        }

        return $$"""
<!doctype html>
<html lang="ru">
<head>
  <meta charset="utf-8" />
  <title>Акт №{{Html(act.Number)}}</title>
  <style>
    :root { color-scheme: light; font-family: Inter, Arial, sans-serif; color: #0f172a; }
    body { margin: 0; padding: 32px; background: #f8fafc; }
    main { max-width: 1000px; margin: 0 auto; background: #fff; border: 1px solid #e2e8f0; border-radius: 12px; padding: 28px; }
    h1 { margin: 0; font-size: 28px; line-height: 1.2; }
    .meta { margin-top: 8px; color: #64748b; font-size: 13px; }
    .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; margin-top: 20px; }
    .stat { border: 1px solid #e2e8f0; border-radius: 10px; padding: 12px; background: #f8fafc; }
    .stat span { display: block; color: #64748b; font-size: 12px; text-transform: uppercase; letter-spacing: .08em; }
    .stat strong { display: block; margin-top: 6px; font-size: 18px; }
    table { width: 100%; border-collapse: collapse; margin-top: 18px; font-size: 13px; }
    th, td { border-bottom: 1px solid #e2e8f0; padding: 10px 8px; text-align: left; vertical-align: top; }
    th { color: #475569; font-size: 11px; text-transform: uppercase; letter-spacing: .08em; background: #f8fafc; }
    .num { text-align: right; white-space: nowrap; }
    .empty { text-align: center; color: #64748b; padding: 24px; }
    .total { margin-top: 18px; display: flex; justify-content: flex-end; font-size: 20px; font-weight: 700; }
    @media print { body { padding: 0; background: #fff; } main { border: 0; border-radius: 0; } }
  </style>
</head>
<body>
  <main>
    <h1>Акт №{{Html(act.Number)}}</h1>
    <div class="grid">
      <div class="stat"><span>Дело</span><strong>{{Html(clientCase.Title)}}</strong><div class="meta">{{Html(clientCase.CaseNumber)}}</div></div>
      <div class="stat"><span>Клиент</span><strong>{{Html(GetOwnerName(clientCase))}}</strong></div>
      <div class="stat"><span>Основание</span><strong>{{Html(workOrder.Title)}}</strong></div>
      <div class="stat"><span>Дата акта</span><strong>{{Html(FormatRuDate(act.Date))}}</strong></div>
      <div class="stat"><span>Статус</span><strong>Черновик</strong></div>
      <div class="stat"><span>Сумма</span><strong>{{Html(FormatMoney(act.Amount))}}</strong></div>
    </div>
    <table>
      <thead>
        <tr>
          <th>№</th>
          <th>Услуга</th>
          <th class="num">Кол-во</th>
          <th>Ед.</th>
          <th class="num">Цена</th>
          <th class="num">Сумма</th>
        </tr>
      </thead>
      <tbody>
{{rows}}
      </tbody>
    </table>
    <div class="total">Итого: {{Html(FormatMoney(act.Amount))}}</div>
  </main>
</body>
</html>
""";
    }

    private static string BuildWorkOrderContractDescription(
        ClientCase clientCase,
        ClientCaseWorkOrder workOrder,
        IReadOnlyCollection<ClientCaseWorkOrderItem> items, string? workOrderReference, decimal? totalAmount = null)
    {
        var builder = new StringBuilder();
        if (workOrderReference is not null)
            builder.AppendLine(workOrderReference);
        if (!string.IsNullOrWhiteSpace(clientCase.CaseNumber))
        {
            builder.AppendLine($"Номер дела: {clientCase.CaseNumber}.");
            builder.AppendLine();
        }

        builder.AppendLine("Услуги:");
        foreach (var item in items.OrderBy(item => item.SortOrder).ThenBy(item => item.Id))
        {
            builder.AppendLine($"- {item.ServiceName}: {item.Quantity:N2} шт. x {FormatMoney(item.UnitPrice)} = {FormatMoney(item.Quantity * item.UnitPrice)}");
        }

        builder.AppendLine();
        builder.AppendLine($"Итого: {FormatMoney(totalAmount ?? workOrder.TotalAmount)}.");
        return builder.ToString().Trim();
    }

    private static string BuildWorkOrderContractDocumentHtml(
        ClientCase clientCase,
        ClientCaseWorkOrder workOrder,
        Contract contract,
        IReadOnlyCollection<ClientCaseWorkOrderItem> items)
    {
        var rows = string.Join(Environment.NewLine, items
            .OrderBy(item => item.SortOrder)
            .ThenBy(item => item.Id)
            .Select((item, index) => $"""
              <tr>
                <td>{index + 1}</td>
                <td>{Html(item.ServiceName)}</td>
                <td class="num">{Html(item.Quantity.ToString("N2", CultureInfo.GetCultureInfo("ru-RU")))}</td>
                <td>шт</td>
                <td class="num">{Html(FormatMoney(item.UnitPrice))}</td>
                <td class="num">{Html(FormatMoney(item.Quantity * item.UnitPrice))}</td>
              </tr>
            """));
        if (string.IsNullOrWhiteSpace(rows))
        {
            rows = """<tr><td colspan="6" class="empty">Услуги договора пока не добавлены.</td></tr>""";
        }

        var validUntil = contract.IsOpenEnded
            ? "Бессрочно"
            : FormatRuDate(contract.ValidUntil);

        return $$"""
<!doctype html>
<html lang="ru">
<head>
  <meta charset="utf-8" />
  <title>Договор №{{Html(contract.Number)}}</title>
  <style>
    :root { color-scheme: light; font-family: Inter, Arial, sans-serif; color: #0f172a; }
    body { margin: 0; padding: 32px; background: #f8fafc; }
    main { max-width: 1000px; margin: 0 auto; background: #fff; border: 1px solid #e2e8f0; border-radius: 12px; padding: 28px; }
    h1 { margin: 0; font-size: 28px; line-height: 1.2; }
    .meta { margin-top: 8px; color: #64748b; font-size: 13px; }
    .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; margin-top: 20px; }
    .stat { border: 1px solid #e2e8f0; border-radius: 10px; padding: 12px; background: #f8fafc; }
    .stat span { display: block; color: #64748b; font-size: 12px; text-transform: uppercase; letter-spacing: .08em; }
    .stat strong { display: block; margin-top: 6px; font-size: 18px; }
    table { width: 100%; border-collapse: collapse; margin-top: 18px; font-size: 13px; }
    th, td { border-bottom: 1px solid #e2e8f0; padding: 10px 8px; text-align: left; vertical-align: top; }
    th { color: #475569; font-size: 11px; text-transform: uppercase; letter-spacing: .08em; background: #f8fafc; }
    .num { text-align: right; white-space: nowrap; }
    .empty { text-align: center; color: #64748b; padding: 24px; }
    .total { margin-top: 18px; display: flex; justify-content: flex-end; font-size: 20px; font-weight: 700; }
    .description { margin-top: 18px; white-space: pre-wrap; color: #334155; font-size: 13px; line-height: 1.55; }
    @media print { body { padding: 0; background: #fff; } main { border: 0; border-radius: 0; } }
  </style>
</head>
<body>
  <main>
    <h1>Договор №{{Html(contract.Number)}}</h1>
    <div class="grid">
      <div class="stat"><span>Дело</span><strong>{{Html(clientCase.Title)}}</strong><div class="meta">{{Html(clientCase.CaseNumber)}}</div></div>
      <div class="stat"><span>Клиент</span><strong>{{Html(GetOwnerName(clientCase))}}</strong></div>
      <div class="stat"><span>Основание</span><strong>{{Html(workOrder.Title)}}</strong></div>
      <div class="stat"><span>Дата договора</span><strong>{{Html(FormatRuDate(contract.Date))}}</strong></div>
      <div class="stat"><span>Действует до</span><strong>{{Html(validUntil)}}</strong></div>
      <div class="stat"><span>Сумма</span><strong>{{Html(FormatMoney(contract.Amount ?? 0m))}}</strong></div>
    </div>
    <table>
      <thead>
        <tr>
          <th>№</th>
          <th>Услуга</th>
          <th class="num">Кол-во</th>
          <th>Ед.</th>
          <th class="num">Цена</th>
          <th class="num">Сумма</th>
        </tr>
      </thead>
      <tbody>
{{rows}}
      </tbody>
    </table>
    <div class="total">Итого: {{Html(FormatMoney(contract.Amount ?? 0m))}}</div>
    <div class="description">{{Html(contract.Description)}}</div>
  </main>
</body>
</html>
""";
    }

    private static ClientCaseProceduralDeadlineDto MapProceduralDeadline(ClientCaseProceduralDeadline item, CaseStatusClock clock)
        => new()
        {
            Id = item.Id,
            ClientCaseId = item.ClientCaseId,
            DeadlineType = item.DeadlineType,
            DeadlineTypeLabel = ResolveProceduralDeadlineTypeLabel(item.DeadlineType),
            Title = item.Title,
            Description = item.Description,
            DueAt = item.DueAt,
            AllDay = item.AllDay,
            Status = item.Status,
            StatusLabel = ResolveProceduralDeadlineStatusLabel(item.Status),
            WarningDaysBefore = item.WarningDaysBefore,
            TaskJournalItemId = item.TaskJournalItemId,
            ClientCaseDocumentId = item.ClientCaseDocumentId,
            SourceType = item.SourceType,
            SourceId = item.SourceId,
            SourceUrl = item.SourceUrl,
            SourceCheckedAt = item.SourceCheckedAt.HasValue
                ? CalendarTimeZoneHelper.NormalizeUtcInstant(item.SourceCheckedAt.Value)
                : null,
            SourceConfidence = item.SourceConfidence,
            Notes = item.Notes,
            CreatedAt = item.CreatedAt,
            CreatedByUserId = item.CreatedByUserId,
            CreatedByUserName = item.CreatedByUserName,
            UpdatedAt = item.UpdatedAt,
            UpdatedByUserId = item.UpdatedByUserId,
            UpdatedByUserName = item.UpdatedByUserName,
            ClosedAt = item.ClosedAt,
            ClosedByUserId = item.ClosedByUserId,
            ClosedByUserName = item.ClosedByUserName,
            CloseReason = item.CloseReason,
            IsOverdue = item.Status is not "closed" and not "cancelled" and not "archived" && IsCaseStatusOverdue(item.DueAt, item.AllDay, clock),
            IsWarning = item.Status is not "closed" and not "cancelled" and not "archived" && IsCaseStatusInWarningPeriod(item.DueAt, item.AllDay, Math.Max(0, item.WarningDaysBefore), clock),
        };

    private static ClientCaseCourtEventDto MapCourtEvent(ClientCaseCourtEvent item, CaseStatusClock clock)
        => new()
        {
            Id = item.Id,
            ClientCaseId = item.ClientCaseId,
            EventType = item.EventType,
            EventTypeLabel = ResolveCourtEventTypeLabel(item.EventType),
            Title = item.Title,
            Description = item.Description,
            ScheduledAt = item.ScheduledAt,
            AllDay = item.AllDay,
            PreviousScheduledAt = item.PreviousScheduledAt,
            PreviousAllDay = item.PreviousAllDay,
            CourtInstance = item.CourtInstance,
            CourtInstanceLabel = ResolveCourtInstanceLabel(item.CourtInstance),
            CourtId = item.CourtId,
            CourtName = item.CourtName,
            CourtCaseNumber = item.CourtCaseNumber,
            Courtroom = item.Courtroom,
            JudgeName = item.JudgeName,
            SecretaryName = item.SecretaryName,
            MovementStatus = item.MovementStatus,
            MovementStatusLabel = ResolveCourtMovementStatusLabel(item.MovementStatus),
            ResultSummary = item.ResultSummary,
            HearingOutcome = item.HearingOutcome,
            HearingOutcomeNote = item.HearingOutcomeNote,
            HearingOutcomeRecordedAt = item.HearingOutcomeRecordedAt,
            HearingOutcomeRecordedByUserId = item.HearingOutcomeRecordedByUserId,
            HearingOutcomeRecordedByUserName = item.HearingOutcomeRecordedByUserName,
            CanRecordHearingOutcome = CanRecordHearingOutcome(item, clock),
            SourceType = item.SourceType,
            SourceUrl = item.SourceUrl,
            SourceCheckedAt = item.SourceCheckedAt.HasValue
                ? CalendarTimeZoneHelper.NormalizeUtcInstant(item.SourceCheckedAt.Value)
                : null,
            SourceConfidence = item.SourceConfidence,
            ClientCaseDocumentId = item.ClientCaseDocumentId,
            ProceduralDeadlineId = item.ProceduralDeadlineId,
            CreatedAt = item.CreatedAt,
            CreatedByUserId = item.CreatedByUserId,
            CreatedByUserName = item.CreatedByUserName,
            UpdatedAt = item.UpdatedAt,
            UpdatedByUserId = item.UpdatedByUserId,
            UpdatedByUserName = item.UpdatedByUserName,
            IsOverdue = item.HearingOutcome is null
                && item.MovementStatus is not "held" and not "completed" and not "cancelled" and not "archived"
                && IsCaseStatusOverdue(item.ScheduledAt, item.AllDay, clock),
        };

    private static bool CanRecordHearingOutcome(ClientCaseCourtEvent item, CaseStatusClock clock)
        => string.Equals(item.EventType, CourtSyncNormalization.EventTypes.Hearing, StringComparison.OrdinalIgnoreCase)
            && !IsUnavailableHearingOutcomeStatus(item.MovementStatus)
            && (item.AllDay
                ? item.ScheduledAt.Date <= clock.TodayDate
                : CalendarTimeZoneHelper.NormalizeUtcInstant(item.ScheduledAt) <= clock.NowInstantUtc);

    private static bool IsUnavailableHearingOutcomeStatus(string? status)
        => string.Equals(status, "cancelled", StringComparison.OrdinalIgnoreCase)
            || string.Equals(status, "archived", StringComparison.OrdinalIgnoreCase);

    private static bool IsCaseStatusOverdue(DateTime value, bool allDay, CaseStatusClock clock)
        => allDay
            ? value.Date < clock.TodayDate
            : value < clock.NowInstantUtc;

    private static bool IsCaseStatusInWarningPeriod(DateTime value, bool allDay, int warningDays, CaseStatusClock clock)
    {
        var normalizedWarningDays = Math.Max(0, warningDays);
        return allDay
            ? value.Date >= clock.TodayDate && value.Date <= clock.TodayDate.AddDays(normalizedWarningDays)
            : value >= clock.NowInstantUtc && value <= clock.NowInstantUtc.AddDays(normalizedWarningDays);
    }

    private static ClientCaseCourtEventHistoryDto MapCourtEventHistory(ClientCaseCourtEventHistory item)
        => new()
        {
            Id = item.Id,
            ClientCaseCourtEventId = item.ClientCaseCourtEventId,
            ClientCaseId = item.ClientCaseId,
            Action = item.Action,
            Summary = item.Summary,
            OccurredAt = item.OccurredAt,
            ActorUserId = item.ActorUserId,
            ActorUserName = item.ActorUserName,
        };

    private void AddCourtEventHistory(
        ClientCaseCourtEvent courtEvent,
        string action,
        string summary,
        int? actorUserId,
        string actorName)
    {
        _db.ClientCaseCourtEventHistory.Add(new ClientCaseCourtEventHistory
        {
            ClientCaseCourtEventId = courtEvent.Id,
            ClientCaseId = courtEvent.ClientCaseId,
            Action = Truncate(action, 64),
            Summary = Truncate(summary, 1000),
            OccurredAt = DateTime.UtcNow,
            ActorUserId = actorUserId,
            ActorUserName = Truncate(actorName, 256),
        });
    }

    private static ClientCaseCourtDto MapCourt(ClientCaseCourt item)
        => new()
        {
            Id = item.Id,
            Name = item.Name,
            Instance = item.Instance,
            InstanceLabel = ResolveCourtInstanceLabel(item.Instance),
            Code = item.Code,
            Url = item.Url,
            Address = item.Address,
            Contacts = item.Contacts,
            IsActive = item.IsActive,
            SortOrder = item.SortOrder,
            CreatedAt = item.CreatedAt,
            CreatedByUserId = item.CreatedByUserId,
            CreatedByUserName = item.CreatedByUserName,
            UpdatedAt = item.UpdatedAt,
            UpdatedByUserId = item.UpdatedByUserId,
            UpdatedByUserName = item.UpdatedByUserName,
        };

    private static ClientCaseCourtInstanceDto MapCourtInstance(ClientCaseCourtInstance item)
        => new()
        {
            Id = item.Id,
            ClientCaseId = item.ClientCaseId,
            Instance = item.Instance,
            InstanceLabel = ResolveCourtInstanceLabel(item.Instance),
            CourtId = item.CourtId,
            CourtName = item.CourtName,
            CourtCaseNumber = item.CourtCaseNumber,
            JudicialUid = item.JudicialUid,
            CourtUrl = item.CourtUrl,
            JudgeName = item.JudgeName,
            Courtroom = item.Courtroom,
            SecretaryName = item.SecretaryName,
            Notes = item.Notes,
            CreatedAt = item.CreatedAt,
            CreatedByUserId = item.CreatedByUserId,
            CreatedByUserName = item.CreatedByUserName,
            UpdatedAt = item.UpdatedAt,
            UpdatedByUserId = item.UpdatedByUserId,
            UpdatedByUserName = item.UpdatedByUserName,
            Complaints = item.Complaints
                .Where(complaint => complaint.ClientCaseId == item.ClientCaseId
                    && complaint.CourtInstanceId == item.Id && !complaint.IsArchived)
                .OrderByDescending(complaint => complaint.FiledAt ?? complaint.CreatedAt)
                .ThenByDescending(complaint => complaint.Id)
                .Select(MapCourtComplaint)
                .ToList(),
        };

    private static ClientCaseCourtComplaintDto MapCourtComplaint(ClientCaseCourtComplaint item)
        => new()
        {
            Id = item.Id,
            ClientCaseId = item.ClientCaseId,
            CourtInstanceId = item.CourtInstanceId,
            ComplaintType = item.ComplaintType,
            ComplaintTypeLabel = ResolveCourtComplaintTypeLabel(item.ComplaintType),
            Title = item.Title,
            TargetInstance = item.TargetInstance,
            TargetInstanceLabel = ResolveCourtInstanceLabel(item.TargetInstance),
            FiledAt = item.FiledAt,
            FiledBy = item.FiledBy,
            Status = item.Status,
            StatusLabel = ResolveCourtComplaintStatusLabel(item.Status),
            ClientCaseDocumentId = item.ClientCaseDocumentId,
            Notes = item.Notes,
            IsArchived = item.IsArchived,
            CreatedAt = item.CreatedAt,
            CreatedByUserId = item.CreatedByUserId,
            CreatedByUserName = item.CreatedByUserName,
            UpdatedAt = item.UpdatedAt,
            UpdatedByUserId = item.UpdatedByUserId,
            UpdatedByUserName = item.UpdatedByUserName,
        };

    private static ClientCaseCourtInstance BuildDefaultCourtInstance(
        ClientCase clientCase, string instance, bool inheritCaseFields = true)
    {
        var normalizedInstance = NormalizeCourtInstance(instance);
        var isFirstInstance = inheritCaseFields && normalizedInstance == "first";
        return new ClientCaseCourtInstance
        {
            ClientCaseId = clientCase.Id,
            Instance = normalizedInstance,
            CourtName = isFirstInstance ? clientCase.CourtName : string.Empty,
            CourtCaseNumber = isFirstInstance ? clientCase.CourtCaseNumber : string.Empty,
            JudicialUid = isFirstInstance ? clientCase.JudicialUid : string.Empty,
            CourtUrl = isFirstInstance ? clientCase.CourtUrl : string.Empty,
            JudgeName = isFirstInstance ? clientCase.JudgeName : string.Empty,
            Courtroom = isFirstInstance ? clientCase.Courtroom : string.Empty,
            SecretaryName = isFirstInstance ? clientCase.CourtSecretaryContacts : string.Empty,
            Complaints = [],
        };
    }

    private async Task<ClientCaseCourtInstance> EnsureCourtInstanceAsync(
        ClientCase clientCase,
        string instance,
        int? actorUserId,
        string actorName,
        CancellationToken ct)
    {
        var normalizedInstance = NormalizeCourtInstance(instance);
        var courtInstance = await LoadCourtBindingInstanceAsync(clientCase.Id, normalizedInstance, ct);
        if (courtInstance is not null)
        {
            return courtInstance;
        }

        var inheritCaseFields = normalizedInstance != "first"
            || !await _db.ClientCaseCourtInstances.AsNoTracking()
                .AnyAsync(item => item.ClientCaseId == clientCase.Id && item.Instance != "first", ct);
        var defaults = BuildDefaultCourtInstance(clientCase, normalizedInstance, inheritCaseFields);
        var now = DateTime.UtcNow;
        courtInstance = new ClientCaseCourtInstance
        {
            ClientCaseId = clientCase.Id,
            Instance = normalizedInstance,
            CourtName = defaults.CourtName,
            CourtCaseNumber = defaults.CourtCaseNumber,
            JudicialUid = defaults.JudicialUid,
            CourtUrl = defaults.CourtUrl,
            JudgeName = defaults.JudgeName,
            Courtroom = defaults.Courtroom,
            SecretaryName = defaults.SecretaryName,
            CreatedAt = now,
            CreatedByUserId = actorUserId,
            CreatedByUserName = Truncate(actorName, 256),
            UpdatedAt = now,
            UpdatedByUserId = actorUserId,
            UpdatedByUserName = Truncate(actorName, 256),
        };
        _db.ClientCaseCourtInstances.Add(courtInstance);
        await _db.SaveChangesAsync(ct);
        return courtInstance;
    }

    private static ClientCaseCourtPartyDto MapCourtParty(ClientCaseCourtParty item)
        => new()
        {
            Id = item.Id,
            ClientCaseId = item.ClientCaseId,
            RelatedPartyId = item.RelatedPartyId,
            DisplayName = item.DisplayName,
            Side = item.Side,
            SideLabel = ResolveCourtPartySideLabel(item.Side),
            ProcessRole = item.ProcessRole,
            RepresentativeName = item.RepresentativeName,
            Notes = item.Notes,
            SourceType = item.SourceType,
            SourceUrl = item.SourceUrl,
            SourceCheckedAt = item.SourceCheckedAt.HasValue
                ? CalendarTimeZoneHelper.NormalizeUtcInstant(item.SourceCheckedAt.Value)
                : null,
            SourceConfidence = item.SourceConfidence,
            IsArchived = item.IsArchived,
            CreatedAt = item.CreatedAt,
            CreatedByUserId = item.CreatedByUserId,
            CreatedByUserName = item.CreatedByUserName,
            UpdatedAt = item.UpdatedAt,
            UpdatedByUserId = item.UpdatedByUserId,
            UpdatedByUserName = item.UpdatedByUserName,
        };

    private async Task<CourtPartyValidationResult> ValidateCourtPartyRequestAsync(
        int clientCaseId,
        UpsertClientCaseCourtPartyRequest? request,
        CancellationToken ct)
    {
        if (request is null)
        {
            return new("Укажите параметры стороны процесса.");
        }

        var displayName = NormalizeOptional(request.DisplayName);
        if (request.RelatedPartyId.HasValue)
        {
            var relatedParty = await _db.ClientCaseRelatedParties
                .AsNoTracking()
                .FirstOrDefaultAsync(item => item.Id == request.RelatedPartyId.Value && item.ClientCaseId == clientCaseId, ct);
            if (relatedParty is null)
            {
                return new("Связанный участник дела не найден.");
            }

            displayName ??= relatedParty.DisplayName;
        }

        if (displayName is null)
        {
            return new("Укажите наименование стороны процесса.");
        }

        return new(
            null,
            request.RelatedPartyId,
            Truncate(displayName, 300),
            NormalizeCourtPartySide(request.Side),
            Truncate(NormalizeOptional(request.ProcessRole) ?? "Участник процесса", 120),
            Truncate(NormalizeOptional(request.RepresentativeName) ?? string.Empty, 300),
            Truncate(NormalizeOptional(request.Notes) ?? string.Empty, 1000));
    }

    private static string NormalizeCourtPartySide(string? value)
    {
        var normalized = NormalizeOptional(value)?.ToLowerInvariant();
        return normalized switch
        {
            "claimant" or "plaintiff" => "claimant",
            "respondent" or "defendant" => "respondent",
            "thirdparty" or "third-party" or "third_party" => "thirdParty",
            "applicant" => "applicant",
            _ => "other",
        };
    }

    private static string ResolveCourtPartySideLabel(string value)
        => CourtSyncNormalization.GetPartySideLabel(value);

    private async Task<ClientCaseCourt?> ResolveCourtDirectoryItemForRequestAsync(int? courtId, CancellationToken ct)
    {
        if (!courtId.HasValue)
        {
            return null;
        }

        return await _db.ClientCaseCourts
            .AsNoTracking()
            .FirstOrDefaultAsync(item => item.Id == courtId.Value && item.IsActive, ct);
    }

    private static CourtDirectoryValidationResult ValidateCourtDirectoryRequest(UpsertClientCaseCourtRequest? request)
    {
        if (request is null)
        {
            return new("Укажите параметры суда.");
        }

        var name = NormalizeOptional(request.Name);
        if (name is null)
        {
            return new("Укажите наименование суда.");
        }

        return new(
            null,
            Truncate(name, 200),
            NormalizeCourtInstance(request.Instance),
            Truncate(NormalizeOptional(request.Code) ?? string.Empty, 100),
            Truncate(NormalizeOptional(request.Url) ?? string.Empty, 1000),
            Truncate(NormalizeOptional(request.Address) ?? string.Empty, 500),
            Truncate(NormalizeOptional(request.Contacts) ?? string.Empty, 500),
            request.IsActive ?? true,
            request.SortOrder ?? 0);
    }

    private static CourtInstanceValidationResult ValidateCourtInstanceRequest(
        UpsertClientCaseCourtInstanceRequest? request,
        ClientCase clientCase,
        string instance,
        ClientCaseCourt? court,
        ClientCaseCourtInstance? existing,
        bool inheritCaseFields)
    {
        if (request is null)
        {
            return new("Укажите параметры судебной инстанции.");
        }

        var defaults = existing ?? BuildDefaultCourtInstance(clientCase, instance, inheritCaseFields);
        return new(
            null,
            Truncate(NormalizeOptional(request.CourtName) ?? NormalizeOptional(court?.Name) ?? defaults.CourtName, 200),
            Truncate(NormalizeOptional(request.CourtCaseNumber) ?? defaults.CourtCaseNumber, 100),
            Truncate(NormalizeOptional(request.JudicialUid) ?? defaults.JudicialUid, 120),
            Truncate(NormalizeOptional(request.CourtUrl)
                ?? (existing is null ? NormalizeOptional(court?.Url) : null) ?? defaults.CourtUrl, 1000),
            Truncate(NormalizeOptional(request.JudgeName) ?? defaults.JudgeName, 200),
            Truncate(NormalizeOptional(request.Courtroom) ?? defaults.Courtroom, 120),
            Truncate(NormalizeOptional(request.SecretaryName) ?? defaults.SecretaryName, 200),
            Truncate(NormalizeOptional(request.Notes) ?? string.Empty, 1000));
    }

    private async Task<CourtComplaintValidationResult> ValidateCourtComplaintRequestAsync(
        int clientCaseId,
        string instance,
        UpsertClientCaseCourtComplaintRequest? request,
        CancellationToken ct,
        string? existingFiledBy = null)
    {
        if (request is null)
        {
            return new("Укажите параметры жалобы.");
        }

        if (!string.IsNullOrWhiteSpace(request.FiledBy)
            && request.FiledBy.Trim().ToLowerInvariant() is not ("ours" or "opponent" or "unknown"))
        {
            return new("Укажите сторону подачи жалобы: наша сторона, против нас или не указано.");
        }

        if (request.ClientCaseDocumentId is { } documentId)
        {
            var documentExists = await _db.ClientCaseDocuments
                .AsNoTracking()
                .AnyAsync(item => item.Id == documentId && item.ClientCaseId == clientCaseId, ct);
            if (!documentExists)
            {
                return new("Документ жалобы не найден в этом деле.");
            }
        }

        var complaintType = NormalizeCourtComplaintType(request.ComplaintType);
        var title = NormalizeOptional(request.Title) ?? ResolveCourtComplaintTypeLabel(complaintType);
        var targetInstance = NormalizeCourtInstance(request.TargetInstance ?? ResolveNextCourtInstance(instance));
        var status = NormalizeCourtComplaintStatus(request.Status);
        var filedBy = NormalizeComplaintFiledBy(request.FiledBy ?? existingFiledBy);
        if (complaintType == "appealComplaint"
            && targetInstance == "appeal"
            && filedBy != "unknown"
            && status is ("filed" or "accepted")
            && !request.FiledAt.HasValue)
        {
            return new("Для поданной апелляционной жалобы укажите дату подачи — от неё зависит срок задачи.");
        }
        return new(
            null,
            complaintType,
            Truncate(title, 200),
            targetInstance,
            request.FiledAt,
            status,
            request.ClientCaseDocumentId,
            Truncate(NormalizeOptional(request.Notes) ?? string.Empty, 1000),
            filedBy);
    }

    private static string NormalizeComplaintFiledBy(string? value)
        => value?.Trim().ToLowerInvariant() switch
        {
            "ours" => "ours",
            "opponent" => "opponent",
            _ => "unknown",
        };

    private async Task<CourtEventValidationResult> ValidateCourtEventRequestAsync(
        UpsertClientCaseCourtEventRequest? request, ClientCase clientCase, ClientCaseCourt? court,
        ClientCaseCourtEvent? existing, CancellationToken ct)
    {
        if (request is null)
        {
            return new("Укажите параметры судебного события.");
        }

        if (!request.ScheduledAt.HasValue)
        {
            return new("Укажите дату судебного события.");
        }

        var requested = NormalizeOptional(request.CourtInstance)?.ToLowerInvariant();
        if (requested is not null && requested != "supervision" && !CourtInstanceOrder.Contains(requested))
            return new("Неизвестная судебная инстанция.");
        var instance = NormalizeCourtInstance(requested ?? court?.Instance ?? existing?.CourtInstance);
        if (court is not null && NormalizeCourtInstance(court.Instance) != instance)
            return new("Выбранный суд не относится к указанной инстанции.");

        var sameEvent = existing is not null && NormalizeCourtInstance(existing.CourtInstance) == instance
            && (court is null || court.Id == existing.CourtId) ? existing : null;
        var sources = (await LoadCourtEventSourcesAsync([clientCase.Id], ct))[clientCase.Id];
        var fallback = ResolveCourtEventFields(clientCase, sources, instance, court?.Id ?? sameEvent?.CourtId);
        // Older directory-only requests can carry a shared case number without
        // any bound court. No court name or room is inferred from that number.
        var legacyNumber = requested is null && court is not null && !sources.Any()
            && string.IsNullOrWhiteSpace(clientCase.CourtName) && string.IsNullOrWhiteSpace(clientCase.CourtUrl)
            && string.IsNullOrWhiteSpace(clientCase.Courtroom) ? NormalizeOptional(clientCase.CourtCaseNumber) : null;
        var eventType = NormalizeCourtEventType(request.EventType);
        var title = NormalizeOptional(request.Title) ?? ResolveCourtEventTypeLabel(eventType);
        var allDay = request.AllDay ?? eventType is "decision" or "movement";
        return new(
            null,
            eventType,
            Truncate(title, 200),
            Truncate(NormalizeOptional(request.Description) ?? string.Empty, 1000),
            NormalizeDeadlineDateTime(request.ScheduledAt.Value, allDay),
            allDay,
            instance,
            Truncate(NormalizeOptional(request.CourtName) ?? NormalizeOptional(court?.Name)
                ?? NormalizeOptional(sameEvent?.CourtName) ?? fallback.Name ?? string.Empty, 200),
            Truncate(NormalizeOptional(request.CourtCaseNumber) ?? NormalizeOptional(sameEvent?.CourtCaseNumber)
                ?? fallback.Number ?? legacyNumber ?? string.Empty, 100),
            Truncate(NormalizeOptional(request.Courtroom) ?? NormalizeOptional(sameEvent?.Courtroom) ?? fallback.Room ?? string.Empty, 120),
            Truncate(NormalizeOptional(request.JudgeName) ?? string.Empty, 200),
            Truncate(NormalizeOptional(request.SecretaryName) ?? string.Empty, 200),
            NormalizeCourtMovementStatus(request.MovementStatus),
            Truncate(NormalizeOptional(request.ResultSummary) ?? string.Empty, 1000),
            Truncate(NormalizeOptional(request.SourceType) ?? "manual", 64));
    }

    private static string NormalizeCourtEventType(string? value)
        => CourtSyncNormalization.NormalizeEventType(value);

    private static string ResolveCourtEventTypeLabel(string value)
        => CourtSyncNormalization.GetEventTypeLabel(value);

    private static string NormalizeCourtInstance(string? value)
        => CourtSyncNormalization.NormalizeInstance(value);

    private static string ResolveCourtInstanceLabel(string value)
        => CourtSyncNormalization.GetInstanceLabel(value);

    private static string ResolveNextCourtInstance(string value)
        => NormalizeCourtInstance(value) switch
        {
            "first" => "appeal",
            "appeal" => "cassation",
            "cassation" => "supreme",
            _ => "supreme",
        };

    private static string NormalizeCourtComplaintType(string? value)
    {
        var normalized = NormalizeOptional(value)?.ToLowerInvariant();
        return normalized switch
        {
            "appealcomplaint" or "appeal-complaint" or "appeal_complaint" => "appealComplaint",
            "privatecomplaint" or "private-complaint" or "private_complaint" => "privateComplaint",
            "cassationcomplaint" or "cassation-complaint" or "cassation_complaint" => "cassationComplaint",
            "supervisorycomplaint" or "supervisory-complaint" or "supervisory_complaint" => "supervisoryComplaint",
            _ => "other",
        };
    }

    private static string ResolveCourtComplaintTypeLabel(string value)
        => value switch
        {
            "appealComplaint" => "Апелляционная жалоба",
            "privateComplaint" => "Частная жалоба",
            "cassationComplaint" => "Кассационная жалоба",
            "supervisoryComplaint" => "Жалоба в Верховный суд",
            _ => "Иная жалоба",
        };

    private static string NormalizeCourtComplaintStatus(string? value)
    {
        var normalized = NormalizeOptional(value)?.ToLowerInvariant();
        return normalized switch
        {
            "draft" or "filed" or "accepted" or "returned" or "satisfied" or "rejected" => normalized,
            _ => "draft",
        };
    }

    private static string ResolveCourtComplaintStatusLabel(string value)
        => value switch
        {
            "filed" => "Подана",
            "accepted" => "Принята",
            "returned" => "Возвращена",
            "satisfied" => "Удовлетворена",
            "rejected" => "Отклонена",
            _ => "Черновик",
        };

    private static string NormalizeCourtMovementStatus(string? value)
        => CourtSyncNormalization.NormalizeMovementStatus(value);

    private static string ResolveCourtMovementStatusLabel(string value)
        => CourtSyncNormalization.GetMovementStatusLabel(value);

    private async Task<string?> ValidateCourtEventLinksAsync(int clientCaseId, UpsertClientCaseCourtEventRequest? request, CancellationToken ct,
        int? courtEventId = null)
    {
        if (request?.ClientCaseDocumentId is { } documentId)
        {
            var documentExists = await _db.ClientCaseDocuments
                .AsNoTracking()
                .AnyAsync(item => item.Id == documentId && item.ClientCaseId == clientCaseId, ct);
            if (!documentExists)
            {
                return "Документ судебного события не найден в этом деле.";
            }
        }

        if (request?.ProceduralDeadlineId is { } deadlineId)
        {
            var deadline = await _db.ClientCaseProceduralDeadlines
                .AsNoTracking()
                .Where(item => item.Id == deadlineId && item.ClientCaseId == clientCaseId)
                .Select(item => new { item.SourceType, item.SourceId })
                .SingleOrDefaultAsync(ct);
            if (deadline is null)
            {
                return "Процессуальный срок судебного события не найден в этом деле.";
            }
            if (IsCourtEventSourceType(deadline.SourceType) && deadline.SourceId.HasValue && deadline.SourceId != courtEventId
                || await _db.ClientCaseCourtEvents.AsNoTracking().AnyAsync(item => item.ClientCaseId == clientCaseId
                    && item.ProceduralDeadlineId == deadlineId && item.Id != (courtEventId ?? 0), ct))
            {
                return "Процессуальный срок уже связан с другим судебным событием. Сначала снимите прежнюю связь.";
            }
        }

        return null;
    }

    private async Task<string?> ValidateProceduralDeadlineLinksAsync(int clientCaseId, UpsertClientCaseProceduralDeadlineRequest? request, CancellationToken ct,
        int? deadlineId = null)
    {
        if (request?.TaskJournalItemId is { } taskId)
        {
            var taskExists = await _db.TaskJournalItems
                .AsNoTracking()
                .AnyAsync(item => item.Id == taskId && item.ClientCaseId == clientCaseId, ct);
            if (!taskExists)
            {
                return "Задача процессуального срока не найдена в этом деле.";
            }
        }

        if (request?.ClientCaseDocumentId is { } documentId)
        {
            var documentExists = await _db.ClientCaseDocuments
                .AsNoTracking()
                .AnyAsync(item => item.Id == documentId && item.ClientCaseId == clientCaseId, ct);
            if (!documentExists)
            {
                return "Документ процессуального срока не найден в этом деле.";
            }
        }

        if (IsCourtEventSourceType(request?.SourceType) && request?.SourceId is { } courtEventId)
        {
            var courtEvent = await _db.ClientCaseCourtEvents
                .AsNoTracking()
                .Where(item => item.Id == courtEventId && item.ClientCaseId == clientCaseId)
                .Select(item => new { item.ProceduralDeadlineId })
                .SingleOrDefaultAsync(ct);
            if (courtEvent is null)
            {
                return "Судебное событие процессуального срока не найдено в этом деле.";
            }
            const string occupiedMessage = "Судебное событие уже связано с другим процессуальным сроком. Сначала снимите прежнюю связь.";
            if (courtEvent.ProceduralDeadlineId.HasValue && courtEvent.ProceduralDeadlineId != deadlineId)
            {
                return occupiedMessage;
            }
            var sourceTypes = _db.ClientCaseProceduralDeadlines.AsNoTracking()
                .Where(item => item.ClientCaseId == clientCaseId && item.SourceId == courtEventId && item.Id != (deadlineId ?? 0))
                .Select(item => item.SourceType);
            await foreach (var sourceType in sourceTypes.AsAsyncEnumerable().WithCancellation(ct))
                if (IsCourtEventSourceType(sourceType)) return occupiedMessage;
        }

        return null;
    }

    /// <summary>
    /// Поддерживает двустороннюю связь судебного события с процессуальным сроком:
    /// отвязывает прежний срок и помечает новый срок источником court-event.
    /// </summary>
    private async Task SyncCourtEventDeadlineSourceAsync(
        ClientCaseCourtEvent courtEvent,
        int? previousDeadlineId,
        int? actorUserId,
        string actorName,
        CancellationToken ct)
    {
        if (previousDeadlineId.HasValue && previousDeadlineId != courtEvent.ProceduralDeadlineId)
        {
            var previousDeadline = await _db.ClientCaseProceduralDeadlines
                .FirstOrDefaultAsync(item => item.Id == previousDeadlineId && item.ClientCaseId == courtEvent.ClientCaseId && item.SourceId == courtEvent.Id, ct);
            if (previousDeadline is not null && IsCourtEventSourceType(previousDeadline.SourceType))
            {
                previousDeadline.SourceType = "manual";
                previousDeadline.SourceId = null;
                previousDeadline.UpdatedAt = DateTime.UtcNow;
                previousDeadline.UpdatedByUserId = actorUserId;
                previousDeadline.UpdatedByUserName = Truncate(actorName, 256);
            }
        }

        if (!courtEvent.ProceduralDeadlineId.HasValue)
        {
            return;
        }

        var deadline = await _db.ClientCaseProceduralDeadlines
            .FirstOrDefaultAsync(item => item.Id == courtEvent.ProceduralDeadlineId && item.ClientCaseId == courtEvent.ClientCaseId, ct);
        if (deadline is null)
        {
            return;
        }

        deadline.SourceType = "court-event";
        deadline.SourceId = courtEvent.Id;
        deadline.ClientCaseDocumentId ??= courtEvent.ClientCaseDocumentId;
        deadline.UpdatedAt = DateTime.UtcNow;
        deadline.UpdatedByUserId = actorUserId;
        deadline.UpdatedByUserName = Truncate(actorName, 256);
    }

    /// <summary>
    /// Поддерживает обратную сторону связи срока с судебным событием. При смене
    /// источника старое событие освобождается, а новое получает идентификатор срока.
    /// </summary>
    private async Task SyncDeadlineCourtEventLinkAsync(
        ClientCaseProceduralDeadline deadline,
        string? previousSourceType,
        int? previousSourceId,
        int? actorUserId,
        string actorName,
        CancellationToken ct)
    {
        if (IsCourtEventSourceType(previousSourceType) && previousSourceId.HasValue
            && (!IsCourtEventSourceType(deadline.SourceType) || previousSourceId != deadline.SourceId))
        {
            var previousCourtEvent = await _db.ClientCaseCourtEvents
                .FirstOrDefaultAsync(item => item.Id == previousSourceId && item.ClientCaseId == deadline.ClientCaseId && item.ProceduralDeadlineId == deadline.Id, ct);
            if (previousCourtEvent is not null)
            {
                previousCourtEvent.ProceduralDeadlineId = null;
                previousCourtEvent.UpdatedAt = DateTime.UtcNow;
                previousCourtEvent.UpdatedByUserId = actorUserId;
                previousCourtEvent.UpdatedByUserName = Truncate(actorName, 256);
            }
        }

        if (!IsCourtEventSourceType(deadline.SourceType) || !deadline.SourceId.HasValue)
        {
            return;
        }

        var courtEvent = await _db.ClientCaseCourtEvents
            .FirstOrDefaultAsync(item => item.Id == deadline.SourceId && item.ClientCaseId == deadline.ClientCaseId, ct);
        if (courtEvent is null)
        {
            return;
        }

        courtEvent.ProceduralDeadlineId = deadline.Id;
        courtEvent.ClientCaseDocumentId ??= deadline.ClientCaseDocumentId;
        courtEvent.UpdatedAt = DateTime.UtcNow;
        courtEvent.UpdatedByUserId = actorUserId;
        courtEvent.UpdatedByUserName = Truncate(actorName, 256);
        await _db.SaveChangesAsync(ct);
    }

    private static bool IsCourtEventSourceType(string? value)
    {
        var normalized = NormalizeOptional(value);
        return string.Equals(normalized, "court-event", StringComparison.OrdinalIgnoreCase)
            || string.Equals(normalized, "courtEvent", StringComparison.OrdinalIgnoreCase)
            || string.Equals(normalized, "court_event", StringComparison.OrdinalIgnoreCase);
    }

    private static ProceduralDeadlineValidationResult ValidateProceduralDeadlineRequest(UpsertClientCaseProceduralDeadlineRequest? request)
    {
        if (request is null)
        {
            return new("Укажите параметры процессуального срока.");
        }

        var deadlineType = NormalizeProceduralDeadlineType(request.DeadlineType);
        if (deadlineType is null)
        {
            return new("Укажите тип процессуального срока.");
        }

        var title = NormalizeOptional(request.Title) ?? ResolveProceduralDeadlineTypeLabel(deadlineType);
        if (!request.DueAt.HasValue)
        {
            return new("Укажите дату процессуального срока.");
        }

        var allDay = request.AllDay ?? true;
        return new(
            null,
            deadlineType,
            Truncate(title, 200),
            Truncate(NormalizeOptional(request.Description) ?? string.Empty, 1000),
            NormalizeDeadlineDateTime(request.DueAt.Value, allDay),
            allDay,
            NormalizeProceduralDeadlineStatus(request.Status),
            Math.Clamp(request.WarningDaysBefore ?? 7, 0, 365),
            Truncate(NormalizeOptional(request.SourceType) ?? "manual", 64),
            Truncate(NormalizeOptional(request.Notes) ?? string.Empty, 1000));
    }

    private static DateTime NormalizeDeadlineDateTime(DateTime value, bool allDay)
    {
        var normalized = value.Kind == DateTimeKind.Unspecified
            ? DateTime.SpecifyKind(value, DateTimeKind.Utc)
            : value.ToUniversalTime();
        return allDay ? normalized.Date : normalized;
    }

    private static string? NormalizeProceduralDeadlineType(string? value)
    {
        var normalized = NormalizeOptional(value)?.ToLowerInvariant();
        if (normalized is null)
        {
            return null;
        }

        return normalized.All(ch => char.IsLetterOrDigit(ch) || ch is '-' or '_')
            ? Truncate(normalized, 64)
            : null;
    }

    private static string NormalizeProceduralDeadlineStatus(string? value)
    {
        var normalized = NormalizeOptional(value)?.ToLowerInvariant();
        return normalized is "active" or "moved" or "closed" or "cancelled" ? normalized : "active";
    }

    private static string ResolveProceduralDeadlineTypeLabel(string value)
        => value.ToLowerInvariant() switch
        {
            "appeal" => "Апелляция",
            "cassation" => "Кассация",
            "motion" => "Ходатайство",
            "objection" => "Возражения",
            "claim" => "Подача заявления",
            "hearing" => "Судебное заседание",
            "document" => "Документ",
            _ => value,
        };

    private static string ResolveProceduralDeadlineStatusLabel(string value)
        => value.ToLowerInvariant() switch
        {
            "active" => "Активен",
            "moved" => "Перенесен",
            "closed" => "Закрыт",
            "cancelled" => "Отменен",
            "archived" => "В архиве",
            _ => value,
        };

    private async Task LinkProceduralDeadlineTaskAsync(int deadlineId, CancellationToken ct)
    {
        var deadline = await _db.ClientCaseProceduralDeadlines
            .FirstOrDefaultAsync(item => item.Id == deadlineId, ct);
        if (deadline is null || deadline.TaskJournalItemId.HasValue)
        {
            return;
        }

        var tag = $"case-deadline:entity-{deadline.Id}";
        var task = await _db.TaskJournalItems
            .Where(item => item.ClientCaseId == deadline.ClientCaseId && item.TagsJson.Contains(tag))
            .OrderByDescending(item => item.UpdatedAt ?? item.CreatedAt)
            .FirstOrDefaultAsync(ct);
        if (task is null)
        {
            return;
        }

        deadline.TaskJournalItemId = task.Id;
        deadline.UpdatedAt = DateTime.UtcNow;
        await _db.SaveChangesAsync(ct);
    }

    private static string NormalizeWorkOrderStatus(string? value)
        => WorkOrderStatusRules.Normalize(value);

    private static string FormatWorkOrderStatus(string? value)
        => NormalizeWorkOrderStatus(value) switch
        {
            "approved" => "Согласован",
            "pending_approval" => "На согласовании",
            "revision_required" => "На доработке",
            "invoice_created" => "Счет создан",
            "cancelled" => "Отменен",
            _ => "Черновик",
        };

    private static bool IsWorkOrderLockedForEditing(ClientCaseWorkOrder workOrder)
        => IsWorkOrderApprovalManagedStatus(workOrder.Status);

    private static bool IsWorkOrderApprovalManagedStatus(string? status)
        => NormalizeWorkOrderStatus(status) is "pending_approval" or "approved" or "invoice_created";

    private static string BuildWorkOrderLockedMessage(string? status)
        => NormalizeWorkOrderStatus(status) switch
        {
            "pending_approval" => "Заказ-наряд на согласовании: редактирование доступно после возврата на доработку.",
            "approved" => "Согласованный заказ-наряд нельзя редактировать. Создайте счет или верните расчет на доработку.",
            "invoice_created" => "По заказ-наряду уже создан счет: редактирование заблокировано.",
            _ => "Заказ-наряд недоступен для редактирования в текущем статусе.",
        };

    private Task<string> BuildWorkOrderInvoiceNumberAsync(
        int clientCaseId,
        int workOrderId,
        DateTime invoiceDate,
        string? requestedNumber,
        CancellationToken ct)
        => new GeneratedFinancialClaims(_db).NextNumberAsync(GeneratedFinancialDocumentKind.Invoice,
            clientCaseId, workOrderId, invoiceDate, requestedNumber, ct);

    private Task<string> BuildWorkOrderActNumberAsync(
        int clientCaseId,
        int workOrderId,
        DateTime actDate,
        string? requestedNumber,
        CancellationToken ct)
        => new GeneratedFinancialClaims(_db).NextNumberAsync(GeneratedFinancialDocumentKind.Act,
            clientCaseId, workOrderId, actDate, requestedNumber, ct);

    private Task<string> BuildWorkOrderContractNumberAsync(
        int clientCaseId,
        int workOrderId,
        DateTime contractDate,
        string? requestedNumber,
        CancellationToken ct)
        => new GeneratedFinancialClaims(_db).NextNumberAsync(GeneratedFinancialDocumentKind.Contract,
            clientCaseId, workOrderId, contractDate, requestedNumber, ct);

    private static string NormalizeCurrency(string? value)
    {
        var normalized = NormalizeOptional(value)?.ToUpperInvariant();
        return normalized is { Length: 3 } ? normalized : "RUB";
    }

    private static decimal NormalizePositiveMoney(decimal? value, decimal fallback)
    {
        var current = value ?? fallback;
        return current <= 0 ? 1 : decimal.Round(current, 2, MidpointRounding.AwayFromZero);
    }

    private static decimal NormalizeNonNegativeMoney(decimal? value, decimal fallback)
    {
        var current = value ?? fallback;
        return current < 0 ? 0 : decimal.Round(current, 2, MidpointRounding.AwayFromZero);
    }

    private async Task<ClientCaseRelatedParty?> BuildAutoLegalEntityRelatedPartyAsync(
        int clientCaseId,
        int? ownerLegalEntityId,
        LegalEntity? legalEntity,
        DataVisibilityAccess visibility,
        int? actorUserId,
        string actorName,
        CancellationToken ct)
    {
        if (legalEntity is null
            || legalEntity.Id <= 0
            || (ownerLegalEntityId.HasValue && ownerLegalEntityId.Value == legalEntity.Id)
            || !CanSeeLegalEntity(legalEntity, visibility))
        {
            return null;
        }

        var alreadyLinked = await _db.ClientCaseRelatedParties.AnyAsync(item =>
            item.ClientCaseId == clientCaseId &&
            item.SourceType == RelatedPartySourceLegalEntity &&
            !item.IsArchived &&
            item.LegalEntityId == legalEntity.Id, ct);
        if (alreadyLinked)
        {
            return null;
        }

        return new ClientCaseRelatedParty
        {
            ClientCaseId = clientCaseId,
            SourceType = RelatedPartySourceLegalEntity,
            LegalEntityId = legalEntity.Id,
            DisplayName = !string.IsNullOrWhiteSpace(legalEntity.ShortName) ? legalEntity.ShortName : legalEntity.FullName ?? $"Юрлицо #{legalEntity.Id}",
            Role = "Организация участника",
            OrganizationName = legalEntity.FullName ?? string.Empty,
            Phone = legalEntity.Phone ?? string.Empty,
            Email = legalEntity.Email ?? string.Empty,
            Notes = !string.IsNullOrWhiteSpace(legalEntity.Director) ? $"Руководитель: {legalEntity.Director.Trim()}" : string.Empty,
            CreatedByUserId = actorUserId,
            CreatedByUserName = actorName,
        };
    }

    private static bool CanSeeLegalEntity(LegalEntity legalEntity, DataVisibilityAccess visibility)
        => visibility.SeesAll
            || (legalEntity.ResponsibleUserId.HasValue && visibility.VisibleUserIds.Contains(legalEntity.ResponsibleUserId.Value));

    private static void RestoreRelatedParty(ClientCaseRelatedParty party)
    {
        party.IsArchived = false;
        party.ArchivedAt = null;
        party.ArchivedByUserId = null;
        party.ArchivedByUserName = string.Empty;
        party.ArchiveReason = string.Empty;
    }

    private static ClientCaseRelatedPartyDto MapRelatedParty(ClientCaseRelatedParty party, bool canRevealSensitiveData = true)
        => new()
        {
            Id = party.Id,
            ClientCaseId = party.ClientCaseId,
            SourceType = party.SourceType,
            SourceId = ResolveRelatedPartySourceId(party),
            ClientId = party.ClientId,
            ExternalContactId = party.ExternalContactId,
            LegalEntityId = party.LegalEntityId,
            DisplayName = party.DisplayName,
            Role = party.Role,
            OrganizationName = party.OrganizationName,
            Phone = canRevealSensitiveData ? party.Phone : string.Empty,
            Email = canRevealSensitiveData ? party.Email : string.Empty,
            Notes = party.Notes,
            CreatedAt = party.CreatedAt,
            CreatedByUserId = party.CreatedByUserId,
            CreatedByUserName = party.CreatedByUserName,
            IsArchived = party.IsArchived,
            ArchivedAt = party.ArchivedAt,
            ArchivedByUserId = party.ArchivedByUserId,
            ArchivedByUserName = party.ArchivedByUserName,
            ArchiveReason = party.ArchiveReason,
        };

    private static int? ResolveRelatedPartySourceId(ClientCaseRelatedParty party)
        => party.SourceType switch
        {
            RelatedPartySourceClient => party.ClientId,
            RelatedPartySourceExternalContact => party.ExternalContactId,
            RelatedPartySourceLegalEntity => party.LegalEntityId,
            _ => party.ClientId ?? party.ExternalContactId ?? party.LegalEntityId,
        };

    private static string? NormalizeRelatedPartySourceType(string? value)
    {
        var normalized = value?.Trim();
        if (string.IsNullOrWhiteSpace(normalized))
        {
            return null;
        }

        return normalized.ToLowerInvariant() switch
        {
            "client" or "person" or "physical" => RelatedPartySourceClient,
            "external" or "externalcontact" or "contact" => RelatedPartySourceExternalContact,
            "legalentity" or "legal" or "organization" or "company" => RelatedPartySourceLegalEntity,
            _ => null,
        };
    }

    private static string NormalizeRequired(string? value, string fallback)
    {
        var normalized = value?.Trim();
        return string.IsNullOrWhiteSpace(normalized) ? fallback : normalized;
    }

    private static string? NormalizeDocumentKey(string? value)
    {
        var normalized = value?.Trim();
        if (string.IsNullOrWhiteSpace(normalized))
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

    private static string? NormalizeOptional(string? value)
    {
        var normalized = value?.Trim();
        return string.IsNullOrWhiteSpace(normalized) ? null : normalized;
    }

    private static string NormalizeCourtSyncText(string? value)
    {
        var normalized = NormalizeOptional(value);
        if (normalized is null)
        {
            return string.Empty;
        }

        var builder = new StringBuilder(normalized.Length);
        var previousWasWhitespace = false;
        foreach (var ch in normalized)
        {
            if (char.IsWhiteSpace(ch))
            {
                if (!previousWasWhitespace)
                {
                    builder.Append(' ');
                    previousWasWhitespace = true;
                }

                continue;
            }

            builder.Append(char.ToLowerInvariant(ch));
            previousWasWhitespace = false;
        }

        return builder.ToString().Trim();
    }

    private static bool SameNormalizedCourtSyncText(string? left, string? right)
    {
        var normalizedLeft = NormalizeCourtSyncText(left);
        var normalizedRight = NormalizeCourtSyncText(right);
        return normalizedLeft.Length > 0
            && normalizedRight.Length > 0
            && string.Equals(normalizedLeft, normalizedRight, StringComparison.OrdinalIgnoreCase);
    }

    private static string Truncate(string value, int maxLength)
        => value.Length <= maxLength ? value : value[..maxLength].TrimEnd();

    private static string NormalizeHistoryText(string value)
    {
        var builder = new StringBuilder(value.Length);
        var previousWasWhitespace = false;
        foreach (var ch in value)
        {
            if (char.IsWhiteSpace(ch))
            {
                if (!previousWasWhitespace)
                {
                    builder.Append(' ');
                    previousWasWhitespace = true;
                }

                continue;
            }

            builder.Append(ch);
            previousWasWhitespace = false;
        }

        return builder.ToString().Trim();
    }

    private void AppendCaseEvent(ClientCase clientCase, string eventText)
    {
        AppendCaseEvent(clientCase, eventText, ResolveCaseStatusClock().NowLocal);
    }

    private static void AppendCaseEvent(ClientCase clientCase, string eventText, DateTime localNow)
        => CaseDocumentPublicationRecords.AppendEvent(clientCase, eventText, localNow);

    private static IReadOnlyList<string> SplitCaseHistory(string? value)
        => string.IsNullOrWhiteSpace(value)
            ? []
            : value
                .Split(["\r\n", "\n"], StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
                .Where(static line => !string.IsNullOrWhiteSpace(line))
                .ToList();

    private static bool IsCourtSyncHistoryLine(string line)
        => line.Contains("проверка судебного источника", StringComparison.OrdinalIgnoreCase)
            || line.Contains("судебный источник", StringComparison.OrdinalIgnoreCase)
            || line.Contains("судебного источника", StringComparison.OrdinalIgnoreCase);

    private static ClientCaseTimelineEntryDto MapTimelineEntry(int clientCaseId, string line, int index, TimeZoneInfo timeZone)
    {
        var (occurredAt, text) = ReadCaseHistoryLine(line, timeZone);

        return new ClientCaseTimelineEntryDto
        {
            Id = index + 1,
            ClientCaseId = clientCaseId,
            OccurredAt = occurredAt,
            Text = text,
        };
    }

    private async Task PopulateConversationAttachmentsAsync(
        int caseId,
        IReadOnlyList<ClientCaseConversationEntryDto> entries,
        CancellationToken ct)
    {
        var documentIds = entries
            .SelectMany(static entry => entry.Attachments)
            .Select(static attachment => attachment.DocumentId)
            .Distinct()
            .ToList();
        if (documentIds.Count == 0)
        {
            return;
        }

        var documents = await _db.ClientCaseDocuments
            .AsNoTracking()
            .Where(item => item.ClientCaseId == caseId && documentIds.Contains(item.Id))
            .ToDictionaryAsync(item => item.Id, ct);
        foreach (var entry in entries)
        {
            if (entry.Attachments.Count == 0)
            {
                continue;
            }

            entry.Attachments = entry.Attachments
                .Select(attachment => documents.TryGetValue(attachment.DocumentId, out var document)
                    ? MapConversationAttachment(document)
                    : attachment)
                .ToList();
        }
    }

    private static ClientCaseConversationAttachmentDto MapConversationAttachment(ClientCaseDocument document)
        => new()
        {
            DocumentId = document.Id,
            FileName = document.OriginalFileName,
            ContentType = document.ContentType,
            SizeBytes = document.SizeBytes,
            UploadedByName = document.UploadedByName,
            UploadedAt = document.UploadedAt,
        };

    private static (string? Text, string? Error) NormalizeConversationMessage(string? text)
    {
        var message = NormalizeOptional(text);
        if (message is null)
        {
            return (null, "Введите текст сообщения по делу.");
        }

        message = NormalizeHistoryText(message);
        if (message.Length > 2000)
        {
            return (null, "Сообщение по делу не должно превышать 2000 символов.");
        }

        return (message, null);
    }

    private static IReadOnlyList<ClientCaseConversationEntryDto> MapCaseConversation(int clientCaseId, string? eventHistory, TimeZoneInfo timeZone)
        => SplitCaseHistory(eventHistory)
            .Select((line, index) => MapConversationEntry(clientCaseId, line, index, timeZone))
            .Where(static entry => entry is not null)
            .Select(static entry => entry!)
            .OrderByDescending(item => item.OccurredAt ?? DateTime.MinValue)
            .ThenByDescending(item => item.Id)
            .ToList();

    private static ClientCaseConversationEntryDto? MapConversationEntry(int clientCaseId, string line, int index, TimeZoneInfo timeZone)
    {
        var timelineEntry = MapTimelineEntry(clientCaseId, line, index, timeZone);
        var text = timelineEntry.Text.Trim();
        var kind = "message";
        if (text.StartsWith(CaseConversationPrefix, StringComparison.OrdinalIgnoreCase))
        {
            text = text[CaseConversationPrefix.Length..].Trim();
        }
        else if (text.StartsWith(CaseHistoryCommentPrefix, StringComparison.OrdinalIgnoreCase))
        {
            text = text[CaseHistoryCommentPrefix.Length..].Trim();
            kind = "comment";
        }
        else
        {
            return null;
        }

        var authorName = ExtractCaseHistoryMarker(text, CaseHistoryAuthorMarker);
        var authorIndex = text.LastIndexOf(CaseHistoryAuthorMarker, StringComparison.OrdinalIgnoreCase);
        if (authorIndex >= 0)
        {
            text = text[..authorIndex].Trim();
        }

        var attachments = ExtractConversationAttachments(ref text);
        text = text.TrimEnd('.', ' ');
        if (string.IsNullOrWhiteSpace(text))
        {
            return null;
        }

        return new ClientCaseConversationEntryDto
        {
            Id = index + 1,
            ClientCaseId = clientCaseId,
            OccurredAt = timelineEntry.OccurredAt,
            Text = text,
            AuthorName = authorName ?? string.Empty,
            Kind = kind,
            Attachments = attachments,
        };
    }

    private static List<ClientCaseConversationAttachmentDto> ExtractConversationAttachments(ref string text)
    {
        var markerIndex = text.LastIndexOf(CaseConversationAttachmentsMarker, StringComparison.OrdinalIgnoreCase);
        if (markerIndex < 0)
        {
            return [];
        }

        var attachmentSegment = text[(markerIndex + CaseConversationAttachmentsMarker.Length)..].Trim();
        text = text[..markerIndex].Trim();

        return attachmentSegment
            .TrimEnd('.', ' ')
            .Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
            .Select(static item => item.Trim().TrimStart('#', '№').TrimEnd('.', ' '))
            .Select(static item => int.TryParse(item, NumberStyles.Integer, CultureInfo.InvariantCulture, out var documentId)
                ? documentId
                : (int?)null)
            .Where(static documentId => documentId.HasValue)
            .Select(static documentId => new ClientCaseConversationAttachmentDto { DocumentId = documentId!.Value })
            .ToList();
    }

    private static ClientCaseCourtSyncLogDto MapCourtSyncLog(int clientCaseId, string line, int index, TimeZoneInfo timeZone)
    {
        var (occurredAt, message) = ReadCaseHistoryLine(line, timeZone);

        var actorName = ExtractCaseHistoryMarker(message, "Инициатор:");
        var status = message.Contains("не выполнена", StringComparison.OrdinalIgnoreCase)
            ? message.Contains("не указан номер дела", StringComparison.OrdinalIgnoreCase)
                ? "binding-required"
                : "external-sync-error"
            : message.Contains("обновлен", StringComparison.OrdinalIgnoreCase)
                || message.Contains("новых изменений не найдено", StringComparison.OrdinalIgnoreCase)
                    ? "external-sync-completed"
                    : message.Contains("зафиксирована", StringComparison.OrdinalIgnoreCase)
                        ? "manual-check-recorded"
                        : "history";

        return new ClientCaseCourtSyncLogDto
        {
            Id = index + 1,
            ClientCaseId = clientCaseId,
            Status = status,
            Message = message,
            OccurredAt = occurredAt,
            ActorName = actorName,
        };
    }

    private static bool IsSavedRelatedCourt(ClientCase clientCase, ClientCaseCourtInstance? row, string url)
        => row is not null && row.CourtUrl == url
            && SudrfCourtSyncService.CanSyncRelated(clientCase.CourtUrl, clientCase.JudicialUid,
                row.Instance, row.CourtUrl, row.JudicialUid, row.CourtCaseNumber);

    private static ClientCaseCourtSyncSearchResultDto MapCourtSyncSearchResult(
        ClientCase clientCase,
        ClientCaseCourtInstance? currentCourtInstance,
        CourtSyncCaseSearchResult item, string? relatedSourceUrl = null)
    {
        var differences = BuildCourtSyncPreviewDifferences(
            clientCase,
            currentCourtInstance,
            item.CourtName,
            item.CaseNumber,
            item.JudgeName,
            item.SourceUrl, inheritCaseFields: relatedSourceUrl is null);

        var alreadyLinked = item.ProviderKey == "sudrf" && IsSavedRelatedCourt(clientCase, currentCourtInstance, item.SourceUrl);
        return new()
        {
            ProviderKey = item.ProviderKey,
            RelatedSourceUrl = relatedSourceUrl,
            SourceType = item.SourceType,
            SourceUrl = item.SourceUrl,
            CourtName = item.CourtName,
            CourtCaseNumber = item.CaseNumber,
            JudicialUid = item.JudicialUid,
            Instance = NormalizeCourtInstance(item.Instance),
            InstanceLabel = ResolveCourtInstanceLabel(item.Instance),
            Title = item.Title,
            Summary = item.Summary,
            CanFetch = item.CanFetch,
            AlreadyLinked = alreadyLinked,
            PreviewMilestones = item.PreviewMilestones,
            RequiresInstanceConfirmation = item.RequiresInstanceConfirmation,
            Differences = differences,
            RequiresReview = differences.Any(static difference => difference.Kind == "replace"),
        };
    }

    private static IReadOnlyList<ClientCaseCourtSyncDifferenceDto> BuildCourtSyncPreviewDifferences(
        ClientCase clientCase,
        ClientCaseCourtInstance? currentCourtInstance,
        string? courtName,
        string? courtCaseNumber,
        string? judgeName,
        string? sourceUrl, bool inheritCaseFields = true)
    {
        var differences = new List<ClientCaseCourtSyncDifferenceDto>(4);
        AddCourtSyncPreviewDifference(
            differences,
            "courtName",
            "Суд",
            NormalizeOptional(currentCourtInstance?.CourtName) ?? (inheritCaseFields ? clientCase.CourtName : ""),
            courtName);
        AddCourtSyncPreviewDifference(
            differences,
            "courtCaseNumber",
            "Номер дела в суде",
            NormalizeOptional(currentCourtInstance?.CourtCaseNumber) ?? (inheritCaseFields ? clientCase.CourtCaseNumber : ""),
            courtCaseNumber);
        AddCourtSyncPreviewDifference(
            differences,
            "judgeName",
            "Судья",
            NormalizeOptional(currentCourtInstance?.JudgeName) ?? (inheritCaseFields ? clientCase.JudgeName : ""),
            judgeName);
        AddCourtSyncPreviewDifference(
            differences,
            "sourceUrl",
            "Ссылка на карточку",
            NormalizeOptional(currentCourtInstance?.CourtUrl) ?? (inheritCaseFields ? clientCase.CourtUrl : ""),
            sourceUrl);
        return differences;
    }

    private static void AddCourtSyncPreviewDifference(
        ICollection<ClientCaseCourtSyncDifferenceDto> differences,
        string field,
        string label,
        string? currentValue,
        string? sourceValue)
    {
        var normalizedSource = NormalizeOptional(sourceValue);
        if (normalizedSource is null)
        {
            return;
        }

        var normalizedCurrent = NormalizeOptional(currentValue);
        if (string.Equals(normalizedCurrent, normalizedSource, StringComparison.OrdinalIgnoreCase))
        {
            return;
        }

        differences.Add(new ClientCaseCourtSyncDifferenceDto
        {
            Field = field,
            Label = label,
            CurrentValue = normalizedCurrent ?? string.Empty,
            SourceValue = normalizedSource,
            Kind = normalizedCurrent is null ? "fill" : "replace",
        });
    }

    private CourtSyncJournalProviderInfo ResolveCourtSyncJournalProvider(string? sourceUrl)
    {
        if (string.IsNullOrWhiteSpace(sourceUrl))
        {
            return new CourtSyncJournalProviderInfo("unbound", "Без привязки");
        }

        var activeProvider = ResolveCourtSyncProvider(sourceUrl);
        if (activeProvider is not null)
        {
            return new CourtSyncJournalProviderInfo(activeProvider.Key, activeProvider.Label);
        }

        if (Uri.TryCreate(sourceUrl, UriKind.Absolute, out var uri))
        {
            var externalCourtSyncEnabled = _featureFlags?.CurrentValue.Legal.ExternalCourtSync ?? false;
            var descriptors = _courtSyncProviderRegistry?.GetProviders()
                ?? CourtSyncProviderRegistry.GetDefaultDescriptors(externalCourtSyncEnabled);
            var descriptor = descriptors.FirstOrDefault(item =>
                item.SupportedHosts.Any(host =>
                    uri.Host.Equals(host, StringComparison.OrdinalIgnoreCase)
                    || uri.Host.EndsWith($".{host}", StringComparison.OrdinalIgnoreCase)));
            if (descriptor is not null)
            {
                return new CourtSyncJournalProviderInfo(descriptor.Key, descriptor.Label);
            }
        }

        return new CourtSyncJournalProviderInfo("other", "Другой источник");
    }

    private static ClientCaseCourtSyncJournalEntryDto MapCourtSyncJournalEntry(
        CourtSyncJournalCaseRow row,
        string line,
        int index,
        TimeZoneInfo timeZone,
        CourtSyncJournalProviderInfo provider,
        DateTime utcNow)
    {
        var log = MapCourtSyncLog(row.ClientCaseId, line, index, timeZone);
        var ageDays = log.OccurredAt.HasValue
            ? Math.Max(0, (int)Math.Floor((utcNow - log.OccurredAt.Value).TotalDays))
            : (int?)null;
        return new ClientCaseCourtSyncJournalEntryDto
        {
            Id = $"{row.ClientCaseId}-{log.Id}",
            LogId = log.Id,
            ClientCaseId = row.ClientCaseId,
            ClientCaseTitle = row.Title,
            CaseNumber = row.CaseNumber,
            OwnerName = row.OwnerName,
            CourtName = row.CourtName,
            CourtCaseNumber = row.CourtCaseNumber,
            CourtUrl = row.CourtUrl,
            ProviderKey = provider.Key,
            ProviderLabel = provider.Label,
            Status = log.Status,
            HasError = string.Equals(log.Status, "external-sync-error", StringComparison.OrdinalIgnoreCase),
            Message = log.Message,
            OccurredAt = log.OccurredAt,
            AgeDays = ageDays,
            ActorName = log.ActorName,
        };
    }

    private static bool CourtSyncJournalEntryMatches(ClientCaseCourtSyncJournalEntryDto entry, string search)
    {
        var values = new[]
        {
            entry.ClientCaseTitle,
            entry.CaseNumber,
            entry.OwnerName,
            entry.CourtName,
            entry.CourtCaseNumber,
            entry.CourtUrl,
            entry.Status,
            entry.Message,
            entry.ActorName ?? string.Empty,
        };

        return values.Any(value => value.Contains(search, StringComparison.OrdinalIgnoreCase));
    }

    private static (DateTime? OccurredAt, string Text) ReadCaseHistoryLine(string line, TimeZoneInfo timeZone)
    {
        if (line.Length < 16 ||
            !DateTime.TryParseExact(
                line[..16],
                "dd.MM.yyyy HH:mm",
                CultureInfo.InvariantCulture,
                DateTimeStyles.None,
                out var localTimestamp))
        {
            return (null, line.Trim());
        }

        var text = line.Length > 18 && line[16] == ':' && line[17] == ' '
            ? line[18..].Trim()
            : line.Trim();
        return (CalendarTimeZoneHelper.FromUserLocalToUtc(localTimestamp, timeZone), text);
    }

    private static string? ExtractCaseHistoryMarker(string message, string marker)
    {
        var markerIndex = message.IndexOf(marker, StringComparison.OrdinalIgnoreCase);
        if (markerIndex < 0)
        {
            return null;
        }

        var start = markerIndex + marker.Length;
        var value = message[start..].Trim().TrimEnd('.');
        return string.IsNullOrWhiteSpace(value) ? null : value;
    }

    private static string SanitizeFileName(string? value)
    {
        var fileName = Path.GetFileName(value ?? string.Empty).Trim();
        if (string.IsNullOrWhiteSpace(fileName))
        {
            fileName = "file";
        }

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

    private static bool IsFinishedCaseStatus(ClientCaseStatus status)
        => status is ClientCaseStatus.Closed or ClientCaseStatus.Lost;

    private static string FormatCaseStatus(ClientCaseStatus status) => status switch
    {
        ClientCaseStatus.Open => "В работе",
        ClientCaseStatus.OnHold => "Приостановлено",
        ClientCaseStatus.Closed => "Закрыто",
        ClientCaseStatus.Lost => "Проиграно",
        _ => status.ToString(),
    };

    private static string FormatCaseResponsible(User? user)
        => FormatCaseResponsible(user?.FullName, user?.Email);

    private static string FormatCaseResponsible(string? fullName, string? email)
        => string.IsNullOrWhiteSpace(fullName)
            ? string.IsNullOrWhiteSpace(email) ? "Ответственный владельца" : email
            : fullName;

    private static string FormatCaseTextValue(string? value)
        => string.IsNullOrWhiteSpace(value) ? "не указано" : value.Trim();

    private static string FormatCasePriority(string? value) => value?.Trim().ToLowerInvariant() switch
    {
        "low" => "Низкий",
        "normal" => "Обычный",
        "high" => "Высокий",
        "urgent" => "Критический",
        _ => FormatCaseTextValue(value),
    };

    private static string BuildBulkUpdateAuditReason(
        BulkUpdateCasesRequest request,
        User? nextResponsible,
        string? nextStage,
        string? nextPriority,
        int changedCasesCount)
    {
        var targets = new List<string>();

        if (request.InactivityRemindersEnabled.HasValue)
        {
            targets.Add(request.InactivityRemindersEnabled.Value
                ? "автоконтроль: включен"
                : "автоконтроль: выключен");
        }

        if (request.Status is not null)
        {
            targets.Add($"статус: {FormatCaseStatus(request.Status.Value)}");
        }

        if (request.ResponsibleUserId.HasValue)
        {
            targets.Add($"ответственный: {FormatCaseResponsible(nextResponsible)}");
        }

        if (request.IsHiddenFromExecutor.HasValue)
        {
            targets.Add(request.IsHiddenFromExecutor.Value
                ? "доступ: скрыто от исполнителя"
                : "доступ: открыто исполнителю");
        }

        if (request.IsUnderControl.HasValue)
        {
            targets.Add(request.IsUnderControl.Value ? "контроль: включен" : "контроль: выключен");
        }

        if (nextStage is not null)
        {
            targets.Add($"стадия: {nextStage}");
        }

        if (nextPriority is not null)
        {
            targets.Add($"приоритет: {FormatCasePriority(nextPriority)}");
        }

        var summary = targets.Count == 0 ? "поля не указаны" : string.Join("; ", targets);
        return $"Массовое изменение дел ({changedCasesCount}): {summary}";
    }

    public sealed class BulkUpdateCasesRequest
    {
        public int[]? Ids { get; set; }
        public ClientCaseStatus? Status { get; set; }
        public int? ResponsibleUserId { get; set; }
        public string? Stage { get; set; }
        public string? Priority { get; set; }
        public bool? IsHiddenFromExecutor { get; set; }
        public bool? InactivityRemindersEnabled { get; set; }
        public string? InactivityRemindersDisabledReason { get; set; }
        public bool? IsUnderControl { get; set; }
    }

    public sealed class UpdateClientCaseControlRequest
    {
        public bool IsUnderControl { get; set; }
    }

    public sealed class RequestCaseAccessRequest
    {
        public string? Reason { get; set; }
    }

    public sealed class ResolveCaseAccessRequest
    {
        public bool Grant { get; set; }
        public string? Comment { get; set; }
    }

    public sealed class ClientCaseAccessRequestDto
    {
        public int ClientCaseId { get; set; }
        public DateTime RequestedAt { get; set; }
        public int RequestedByUserId { get; set; }
        public string RequestedByUserName { get; set; } = string.Empty;
        public string Reason { get; set; } = string.Empty;
        public bool IsHiddenFromExecutor { get; set; }
    }

    public sealed class ClientCaseAccessRequestListItemDto
    {
        public int ClientCaseId { get; set; }
        public string CaseNumber { get; set; } = string.Empty;
        public string Title { get; set; } = string.Empty;
        public string OwnerName { get; set; } = string.Empty;
        public int? ResponsibleUserId { get; set; }
        public string ResponsibleName { get; set; } = string.Empty;
        public DateTime RequestedAt { get; set; }
        public int? RequestedByUserId { get; set; }
        public string RequestedByUserName { get; set; } = string.Empty;
        public string Reason { get; set; } = string.Empty;
        public bool IsHiddenFromExecutor { get; set; }
    }

    private sealed class ClientCaseAccessRequestRow
    {
        public int ClientCaseId { get; set; }
        public string CaseNumber { get; set; } = string.Empty;
        public string Title { get; set; } = string.Empty;
        public string? ClientName { get; set; }
        public string? LegalEntityShortName { get; set; }
        public string? LegalEntityFullName { get; set; }
        public int? ResponsibleUserId { get; set; }
        public string? ResponsibleFullName { get; set; }
        public string? ResponsibleEmail { get; set; }
        public DateTime RequestedAt { get; set; }
        public int? AccessRequestedByUserId { get; set; }
        public string AccessRequestedByUserName { get; set; } = string.Empty;
        public string Reason { get; set; } = string.Empty;
        public bool IsHiddenFromExecutor { get; set; }
    }

    public sealed class ClientCaseAccessRequestResolutionDto
    {
        public int ClientCaseId { get; set; }
        public bool Granted { get; set; }
        public DateTime ResolvedAt { get; set; }
        public string ResolvedByUserName { get; set; } = string.Empty;
        public bool IsHiddenFromExecutor { get; set; }
    }

    public sealed class MarkClientCaseActivityRequest
    {
        public bool Confirmed { get; set; }
    }

    public sealed class AddClientCaseHistoryEntryRequest
    {
        public string? Text { get; set; }
    }

    public sealed class AddClientCaseConversationEntryRequest
    {
        public string? Text { get; set; }
    }

    public sealed class AddClientCaseConversationEntryFormRequest
    {
        public string? Text { get; set; }
        public List<IFormFile> Files { get; set; } = [];
    }

    public sealed class UpsertClientCaseRelatedPartyRequest
    {
        public string? SourceType { get; set; }
        public int SourceId { get; set; }
        public string? Role { get; set; }
        public string? Notes { get; set; }
    }

    public sealed class UpsertClientCaseWorkOrderRequest
    {
        public string? Title { get; set; }
        public string? Status { get; set; }
        public string? Currency { get; set; }
        public string? Notes { get; set; }
    }

    public sealed class UpsertClientCaseWorkOrderItemRequest
    {
        public string? ServiceName { get; set; }
        public string? Description { get; set; }
        public int? ExecutorUserId { get; set; }
        public string? ExecutorName { get; set; }
        public DateTime? DueDate { get; set; }
        public decimal? Quantity { get; set; }
        public decimal? UnitPrice { get; set; }
        public int? SortOrder { get; set; }
    }

    public sealed class CreateClientCaseWorkOrderInvoiceRequest
    {
        public string? Number { get; set; }
        public DateTime? Date { get; set; }
        public DateTime? DueDate { get; set; }
        public string? Description { get; set; }
    }

    public sealed class CreateClientCaseWorkOrderActRequest
    {
        public string? Number { get; set; }
        public DateTime? Date { get; set; }
        public string? Title { get; set; }
        public string? Comment { get; set; }
    }

    public sealed class CreateClientCaseWorkOrderContractRequest
    {
        public string? Number { get; set; }
        public DateTime? Date { get; set; }
        public DateTime? StartDate { get; set; }
        public DateTime? ValidUntil { get; set; }
        public bool? IsOpenEnded { get; set; }
        public string? Title { get; set; }
        public string? Description { get; set; }
    }

    public sealed class ClientCaseWorkOrderApprovalRequest
    {
        public string? Comment { get; set; }
    }

    public sealed class ClientCaseWorkOrderInvoiceDto
    {
        public int PaymentId { get; set; }
        public int? InvoiceEntityId { get; set; }
        public string Number { get; set; } = string.Empty;
        public DateTime Date { get; set; }
        public DateTime DueDate { get; set; }
        public decimal Amount { get; set; }
        public int? DocumentId { get; set; }
        public ClientCaseWorkOrderDto WorkOrder { get; set; } = new();
    }

    public sealed class ClientCaseWorkOrderActDto
    {
        public int ActId { get; set; }
        public string Number { get; set; } = string.Empty;
        public DateTime Date { get; set; }
        public decimal Amount { get; set; }
        public int? DocumentId { get; set; }
        public int LineItemCount { get; set; }
        public ClientCaseWorkOrderDto WorkOrder { get; set; } = new();
    }

    public sealed class ClientCaseWorkOrderContractDto
    {
        public int ContractId { get; set; }
        public string Number { get; set; } = string.Empty;
        public DateTime Date { get; set; }
        public DateTime StartDate { get; set; }
        public decimal? Amount { get; set; }
        public int? DocumentId { get; set; }
        public int? ClientId { get; set; }
        public int? LegalEntityId { get; set; }
        public ClientCaseWorkOrderDto WorkOrder { get; set; } = new();
    }

    public sealed class ClientCaseWorkOrderDto
    {
        public int? Id { get; set; }
        public int ClientCaseId { get; set; }
        public string Title { get; set; } = string.Empty;
        public string Status { get; set; } = string.Empty;
        public string StatusLabel { get; set; } = string.Empty;
        public string Currency { get; set; } = "RUB";
        public string Notes { get; set; } = string.Empty;
        public decimal TotalAmount { get; set; }
        public DateTime? CreatedAt { get; set; }
        public int? CreatedByUserId { get; set; }
        public string CreatedByUserName { get; set; } = string.Empty;
        public DateTime? UpdatedAt { get; set; }
        public int? UpdatedByUserId { get; set; }
        public string UpdatedByUserName { get; set; } = string.Empty;
        public DateTime? ApprovalRequestedAt { get; set; }
        public int? ApprovalRequestedByUserId { get; set; }
        public string ApprovalRequestedByUserName { get; set; } = string.Empty;
        public DateTime? ApprovalDecisionAt { get; set; }
        public int? ApprovalDecisionByUserId { get; set; }
        public string ApprovalDecisionByUserName { get; set; } = string.Empty;
        public string ApprovalComment { get; set; } = string.Empty;
        public IReadOnlyList<ClientCaseWorkOrderItemDto> Items { get; set; } = [];

        public static ClientCaseWorkOrderDto Empty(int clientCaseId) => new()
        {
            ClientCaseId = clientCaseId,
            Title = "Предварительный расчет",
            Status = "draft",
            StatusLabel = "Черновик",
            Currency = "RUB",
            Items = [],
        };
    }

    public sealed class ClientCaseWorkOrderItemDto
    {
        public int Id { get; set; }
        public int ClientCaseWorkOrderId { get; set; }
        public string ServiceName { get; set; } = string.Empty;
        public string Description { get; set; } = string.Empty;
        public int? ExecutorUserId { get; set; }
        public string ExecutorName { get; set; } = string.Empty;
        public DateTime? DueDate { get; set; }
        public decimal Quantity { get; set; }
        public decimal UnitPrice { get; set; }
        public decimal TotalAmount { get; set; }
        public int SortOrder { get; set; }
    }

    public sealed class ClientCaseProceduralDeadlineDto
    {
        public int Id { get; set; }
        public int ClientCaseId { get; set; }
        public string DeadlineType { get; set; } = string.Empty;
        public string DeadlineTypeLabel { get; set; } = string.Empty;
        public string Title { get; set; } = string.Empty;
        public string Description { get; set; } = string.Empty;
        public DateTime DueAt { get; set; }
        public bool AllDay { get; set; }
        public string Status { get; set; } = string.Empty;
        public string StatusLabel { get; set; } = string.Empty;
        public int WarningDaysBefore { get; set; }
        public int? TaskJournalItemId { get; set; }
        public int? ClientCaseDocumentId { get; set; }
        public string SourceType { get; set; } = string.Empty;
        public int? SourceId { get; set; }
        public string SourceUrl { get; set; } = string.Empty;
        public DateTime? SourceCheckedAt { get; set; }
        public string SourceConfidence { get; set; } = string.Empty;
        public string Notes { get; set; } = string.Empty;
        public DateTime CreatedAt { get; set; }
        public int? CreatedByUserId { get; set; }
        public string CreatedByUserName { get; set; } = string.Empty;
        public DateTime? UpdatedAt { get; set; }
        public int? UpdatedByUserId { get; set; }
        public string UpdatedByUserName { get; set; } = string.Empty;
        public DateTime? ClosedAt { get; set; }
        public int? ClosedByUserId { get; set; }
        public string ClosedByUserName { get; set; } = string.Empty;
        public string CloseReason { get; set; } = string.Empty;
        public bool IsOverdue { get; set; }
        public bool IsWarning { get; set; }
    }

    public sealed class UpsertClientCaseProceduralDeadlineRequest
    {
        public string? DeadlineType { get; set; }
        public string? Title { get; set; }
        public string? Description { get; set; }
        public DateTime? DueAt { get; set; }
        public bool? AllDay { get; set; }
        public string? Status { get; set; }
        public int? WarningDaysBefore { get; set; }
        public int? TaskJournalItemId { get; set; }
        public int? ClientCaseDocumentId { get; set; }
        public string? SourceType { get; set; }
        public int? SourceId { get; set; }
        public string? Notes { get; set; }
        public string? CloseReason { get; set; }
    }

    public sealed class CloseClientCaseProceduralDeadlineRequest
    {
        public string? Reason { get; set; }
    }

    public sealed class ClientCaseCourtDto
    {
        public int Id { get; set; }
        public string Name { get; set; } = string.Empty;
        public string Instance { get; set; } = string.Empty;
        public string InstanceLabel { get; set; } = string.Empty;
        public string Code { get; set; } = string.Empty;
        public string Url { get; set; } = string.Empty;
        public string Address { get; set; } = string.Empty;
        public string Contacts { get; set; } = string.Empty;
        public bool IsActive { get; set; }
        public int SortOrder { get; set; }
        public DateTime CreatedAt { get; set; }
        public int? CreatedByUserId { get; set; }
        public string CreatedByUserName { get; set; } = string.Empty;
        public DateTime? UpdatedAt { get; set; }
        public int? UpdatedByUserId { get; set; }
        public string UpdatedByUserName { get; set; } = string.Empty;
    }

    public sealed class UpsertClientCaseCourtRequest
    {
        public string? Name { get; set; }
        public string? Instance { get; set; }
        public string? Code { get; set; }
        public string? Url { get; set; }
        public string? Address { get; set; }
        public string? Contacts { get; set; }
        public bool? IsActive { get; set; }
        public int? SortOrder { get; set; }
    }

    public sealed class ClientCaseCourtInstanceDto
    {
        public int Id { get; set; }
        public int ClientCaseId { get; set; }
        public string Instance { get; set; } = string.Empty;
        public string InstanceLabel { get; set; } = string.Empty;
        public int? CourtId { get; set; }
        public string CourtName { get; set; } = string.Empty;
        public string CourtCaseNumber { get; set; } = string.Empty;
        public string JudicialUid { get; set; } = string.Empty;
        public string CourtUrl { get; set; } = string.Empty;
        public string JudgeName { get; set; } = string.Empty;
        public string Courtroom { get; set; } = string.Empty;
        public string SecretaryName { get; set; } = string.Empty;
        public string Notes { get; set; } = string.Empty;
        public DateTime CreatedAt { get; set; }
        public int? CreatedByUserId { get; set; }
        public string CreatedByUserName { get; set; } = string.Empty;
        public DateTime? UpdatedAt { get; set; }
        public int? UpdatedByUserId { get; set; }
        public string UpdatedByUserName { get; set; } = string.Empty;
        public IReadOnlyList<ClientCaseCourtComplaintDto> Complaints { get; set; } = [];
    }

    public sealed class UpsertClientCaseCourtInstanceRequest
    {
        public int? ExpectedInstanceId { get; set; }
        public string? ExpectedCourtUrl { get; set; }
        public int? CourtId { get; set; }
        public string? CourtName { get; set; }
        public string? CourtCaseNumber { get; set; }
        public string? JudicialUid { get; set; }
        public string? CourtUrl { get; set; }
        public string? JudgeName { get; set; }
        public string? Courtroom { get; set; }
        public string? SecretaryName { get; set; }
        public string? Notes { get; set; }
    }

    public sealed class ClientCaseCourtComplaintDto
    {
        public int Id { get; set; }
        public int ClientCaseId { get; set; }
        public int CourtInstanceId { get; set; }
        public string ComplaintType { get; set; } = string.Empty;
        public string ComplaintTypeLabel { get; set; } = string.Empty;
        public string Title { get; set; } = string.Empty;
        public string TargetInstance { get; set; } = string.Empty;
        public string TargetInstanceLabel { get; set; } = string.Empty;
        public DateTime? FiledAt { get; set; }
        public string FiledBy { get; set; } = "unknown";
        public string Status { get; set; } = string.Empty;
        public string StatusLabel { get; set; } = string.Empty;
        public int? ClientCaseDocumentId { get; set; }
        public string Notes { get; set; } = string.Empty;
        public bool IsArchived { get; set; }
        public DateTime CreatedAt { get; set; }
        public int? CreatedByUserId { get; set; }
        public string CreatedByUserName { get; set; } = string.Empty;
        public DateTime? UpdatedAt { get; set; }
        public int? UpdatedByUserId { get; set; }
        public string UpdatedByUserName { get; set; } = string.Empty;
    }

    public sealed class UpsertClientCaseCourtComplaintRequest
    {
        public string? ComplaintType { get; set; }
        public string? Title { get; set; }
        public string? TargetInstance { get; set; }
        public DateTime? FiledAt { get; set; }
        public string? FiledBy { get; set; }
        public string? Status { get; set; }
        public int? ClientCaseDocumentId { get; set; }
        public string? Notes { get; set; }
    }

    public sealed class ClientCaseCourtEventDto
    {
        public int Id { get; set; }
        public int ClientCaseId { get; set; }
        public string EventType { get; set; } = string.Empty;
        public string EventTypeLabel { get; set; } = string.Empty;
        public string Title { get; set; } = string.Empty;
        public string Description { get; set; } = string.Empty;
        public DateTime ScheduledAt { get; set; }
        public bool AllDay { get; set; }
        public DateTime? PreviousScheduledAt { get; set; }
        public bool? PreviousAllDay { get; set; }
        public string CourtInstance { get; set; } = string.Empty;
        public string CourtInstanceLabel { get; set; } = string.Empty;
        public int? CourtId { get; set; }
        public string CourtName { get; set; } = string.Empty;
        public string CourtCaseNumber { get; set; } = string.Empty;
        public string Courtroom { get; set; } = string.Empty;
        public string JudgeName { get; set; } = string.Empty;
        public string SecretaryName { get; set; } = string.Empty;
        public string MovementStatus { get; set; } = string.Empty;
        public string MovementStatusLabel { get; set; } = string.Empty;
        public string ResultSummary { get; set; } = string.Empty;
        public string? HearingOutcome { get; set; }
        public string? HearingOutcomeNote { get; set; }
        public DateTime? HearingOutcomeRecordedAt { get; set; }
        public int? HearingOutcomeRecordedByUserId { get; set; }
        public string? HearingOutcomeRecordedByUserName { get; set; }
        public bool CanRecordHearingOutcome { get; set; }
        public string SourceType { get; set; } = string.Empty;
        public string SourceUrl { get; set; } = string.Empty;
        public DateTime? SourceCheckedAt { get; set; }
        public string SourceConfidence { get; set; } = string.Empty;
        public int? ClientCaseDocumentId { get; set; }
        public int? ProceduralDeadlineId { get; set; }
        public DateTime CreatedAt { get; set; }
        public int? CreatedByUserId { get; set; }
        public string CreatedByUserName { get; set; } = string.Empty;
        public DateTime? UpdatedAt { get; set; }
        public int? UpdatedByUserId { get; set; }
        public string UpdatedByUserName { get; set; } = string.Empty;
        public bool IsOverdue { get; set; }
    }

    public sealed class UpsertClientCaseCourtEventRequest
    {
        public string? EventType { get; set; }
        public string? Title { get; set; }
        public string? Description { get; set; }
        public DateTime? ScheduledAt { get; set; }
        public bool? AllDay { get; set; }
        public string? CourtInstance { get; set; }
        public int? CourtId { get; set; }
        public string? CourtName { get; set; }
        public string? CourtCaseNumber { get; set; }
        public string? Courtroom { get; set; }
        public string? JudgeName { get; set; }
        public string? SecretaryName { get; set; }
        public string? MovementStatus { get; set; }
        public string? ResultSummary { get; set; }
        public string? SourceType { get; set; }
        public int? ClientCaseDocumentId { get; set; }
        public int? ProceduralDeadlineId { get; set; }
    }

    public sealed class ClientCaseCourtEventHistoryDto
    {
        public int Id { get; set; }
        public int ClientCaseCourtEventId { get; set; }
        public int ClientCaseId { get; set; }
        public string Action { get; set; } = string.Empty;
        public string Summary { get; set; } = string.Empty;
        public DateTime OccurredAt { get; set; }
        public int? ActorUserId { get; set; }
        public string ActorUserName { get; set; } = string.Empty;
    }

    public sealed class ClientCaseCourtPartyDto
    {
        public int Id { get; set; }
        public int ClientCaseId { get; set; }
        public int? RelatedPartyId { get; set; }
        public string DisplayName { get; set; } = string.Empty;
        public string Side { get; set; } = string.Empty;
        public string SideLabel { get; set; } = string.Empty;
        public string ProcessRole { get; set; } = string.Empty;
        public string RepresentativeName { get; set; } = string.Empty;
        public string Notes { get; set; } = string.Empty;
        public string SourceType { get; set; } = string.Empty;
        public string SourceUrl { get; set; } = string.Empty;
        public DateTime? SourceCheckedAt { get; set; }
        public string SourceConfidence { get; set; } = string.Empty;
        public bool IsArchived { get; set; }
        public DateTime CreatedAt { get; set; }
        public int? CreatedByUserId { get; set; }
        public string CreatedByUserName { get; set; } = string.Empty;
        public DateTime? UpdatedAt { get; set; }
        public int? UpdatedByUserId { get; set; }
        public string UpdatedByUserName { get; set; } = string.Empty;
    }

    public sealed class UpsertClientCaseCourtPartyRequest
    {
        public int? RelatedPartyId { get; set; }
        public string? DisplayName { get; set; }
        public string? Side { get; set; }
        public string? ProcessRole { get; set; }
        public string? RepresentativeName { get; set; }
        public string? Notes { get; set; }
    }

    public sealed class ProceduralDeadlineCalculationDto
    {
        public DateTime? DeadlineAt { get; set; }
        public string Rule { get; set; } = string.Empty;
        public int MonthsToAdd { get; set; }
        public int DaysToAdd { get; set; }
        public bool RollForwardToWorkingDay { get; set; }
        public DateTime? StartAt { get; set; }
        public DateTime? RawDeadlineAt { get; set; }
        public int SkippedNonWorkingDays { get; set; }
        public int RollForwardDays { get; set; }
        public string Explanation { get; set; } = string.Empty;
        public ProceduralDeadlineCalendarSettingsDto? CalendarOverrides { get; set; }
    }

    public sealed class ProceduralDeadlineCalendarSettingsDto
    {
        public List<ProceduralDeadlineCalendarDateDto> WorkingDates { get; set; } = [];
        public List<ProceduralDeadlineCalendarDateDto> NonWorkingDates { get; set; } = [];
        public DateTime? UpdatedAt { get; set; }
    }

    public sealed class ProceduralDeadlineCalendarDateDto
    {
        public string Date { get; set; } = string.Empty;
        public string? Note { get; set; }
    }

    public sealed class UpsertProceduralDeadlineCalendarSettingsRequest
    {
        public List<ProceduralDeadlineCalendarDateRequest> WorkingDates { get; set; } = [];
        public List<ProceduralDeadlineCalendarDateRequest> NonWorkingDates { get; set; } = [];
    }

    public sealed class ProceduralDeadlineCalendarDateRequest
    {
        public string Date { get; set; } = string.Empty;
        public string? Note { get; set; }
    }

    public sealed class CaseCalendarEventDto
    {
        public string Id { get; set; } = string.Empty;
        public string Kind { get; set; } = string.Empty;
        public string SourceType { get; set; } = string.Empty;
        public int? SourceId { get; set; }
        public string Title { get; set; } = string.Empty;
        public DateTime StartAt { get; set; }
        public DateTime EndAt { get; set; }
        public bool AllDay { get; set; }
        public int ClientCaseId { get; set; }
        public string CaseTitle { get; set; } = string.Empty;
        public string? ClientName { get; set; }
        public string? LegalEntityName { get; set; }
        public int? ResponsibleUserId { get; set; }
        public string ResponsibleName { get; set; } = string.Empty;
        public string Status { get; set; } = string.Empty;
        public string Priority { get; set; } = string.Empty;
        public string? DeadlineType { get; set; }
        public bool IsOverdue { get; set; }
        public bool IsWarning { get; set; }
        public string? CourtName { get; set; }
        public string? CourtCaseNumber { get; set; }
        public bool? DocumentsPrepared { get; set; }
        public bool? MaterialsReviewed { get; set; }
        public DateTime? SourceCheckedAt { get; set; }
        public DateTime? PreviousScheduledAt { get; set; }
        public bool? PreviousAllDay { get; set; }
    }

    public sealed class CaseCalendarSummaryDto
    {
        public DateTime From { get; set; }
        public DateTime To { get; set; }
        public int TotalEventCount { get; set; }
        public int OverdueCount { get; set; }
        public int WarningCount { get; set; }
        public int CourtEventCount { get; set; }
        public int ProceduralDeadlineCount { get; set; }
        public int CaseDeadlineCount { get; set; }
        public int TaskCount { get; set; }
        public CaseCalendarEventDto? NearestEvent { get; set; }
    }

    public sealed class ClientCaseActivityDto
    {
        public DateTime? LastViewedAt { get; set; }
        public int? LastViewedByUserId { get; set; }
        public string LastViewedByUserName { get; set; } = string.Empty;
        public DateTime? LastViewedByResponsibleAt { get; set; }
        public int? LastViewedByResponsibleUserId { get; set; }
        public string LastViewedByResponsibleUserName { get; set; } = string.Empty;
        public DateTime? ActivityConfirmedAt { get; set; }
        public int? ActivityConfirmedByUserId { get; set; }
        public string ActivityConfirmedByUserName { get; set; } = string.Empty;
        public bool InactivityRemindersEnabled { get; set; }
        public string InactivityRemindersDisabledReason { get; set; } = string.Empty;
        public DateTime? LastMeaningfulActivityAt { get; set; }
        public DateTime? NextInactivityControlAt { get; set; }
        public string InactivityControlExclusionReason { get; set; } = string.Empty;
        public string EventHistory { get; set; } = string.Empty;
    }

    public sealed class ClientCaseTimelineEntryDto
    {
        public int Id { get; set; }
        public int ClientCaseId { get; set; }
        public DateTime? OccurredAt { get; set; }
        public string Text { get; set; } = string.Empty;
    }

    public sealed class ClientCaseConversationEntryDto
    {
        public int Id { get; set; }
        public int ClientCaseId { get; set; }
        public DateTime? OccurredAt { get; set; }
        public string Text { get; set; } = string.Empty;
        public string AuthorName { get; set; } = string.Empty;
        public string Kind { get; set; } = string.Empty;
        public List<ClientCaseConversationAttachmentDto> Attachments { get; set; } = [];
    }

    public sealed class ClientCaseConversationAttachmentDto
    {
        public int DocumentId { get; set; }
        public string FileName { get; set; } = string.Empty;
        public string ContentType { get; set; } = "application/octet-stream";
        public long SizeBytes { get; set; }
        public string UploadedByName { get; set; } = string.Empty;
        public DateTime? UploadedAt { get; set; }
    }

    public sealed class ClientCaseSummaryDto
    {
        public int Id { get; set; }
        public bool? HasCompletePaymentVisibility { get; set; }
        public string Title { get; set; } = string.Empty;
        public string CaseNumber { get; set; } = string.Empty;
        public string Status { get; set; } = string.Empty;
        public string StatusLabel { get; set; } = string.Empty;
        public string Priority { get; set; } = string.Empty;
        public string PriorityLabel { get; set; } = string.Empty;
        public string Stage { get; set; } = string.Empty;
        public string OwnerName { get; set; } = string.Empty;
        public int? ResponsibleUserId { get; set; }
        public string ResponsibleName { get; set; } = string.Empty;
        public DateTime? StartDate { get; set; }
        public DateTime? DueDate { get; set; }
        public DateTime? NextHearingAt { get; set; }
        public int OpenTaskCount { get; set; }
        public int OverdueTaskCount { get; set; }
        public int CompletedTaskCount { get; set; }
        public int TaskProgressPercent { get; set; }
        public string TaskSummaryVisibility { get; set; } = "full";
        public decimal? FeeAmount { get; set; }
        public decimal PaidAmount { get; set; }
        public decimal DebtAmount { get; set; }
        public DateTime? LastTaskAt { get; set; }
        public DateTime? LastViewedAt { get; set; }
        public DateTime? LastViewedByResponsibleAt { get; set; }
        public int? LastViewedByResponsibleUserId { get; set; }
        public string LastViewedByResponsibleUserName { get; set; } = string.Empty;
    }

    public sealed class ClientCaseFinanceDetailDto
    {
        public bool CanExport { get; set; }
        public CaseFinanceFilters? Filters { get; set; }
        public IReadOnlyList<CaseFinanceOperationDto> Operations { get; set; } = [];
        public IReadOnlyList<CaseFinanceActDto> Acts { get; set; } = [];
        public IReadOnlyList<CaseFinancePowerDto> Powers { get; set; } = [];
        public int CaseId { get; set; }
        public string CaseTitle { get; set; } = string.Empty;
        public string OwnerName { get; set; } = string.Empty;
        public bool HasCompletePaymentVisibility { get; set; } = true;
        public bool CanExportPayments { get; set; }
        public ClientCaseFinanceTotalsDto Totals { get; set; } = new();
        public ClientCaseFinanceCalendarDto Calendar { get; set; } = new();
        public IReadOnlyList<ClientCaseFinanceInvoiceDto> Invoices { get; set; } = [];
        public IReadOnlyList<ClientCaseFinancePaymentDto> Payments { get; set; } = [];
        public IReadOnlyList<ClientCaseFinanceContractDto> Contracts { get; set; } = [];
    }

    public sealed class ClientCaseFinanceTotalsDto
    {
        public decimal IncomePlanned { get; set; }
        public decimal IncomeOverdue { get; set; }
        public decimal ExpensePlanned { get; set; }
        public decimal ExpenseOverdue { get; set; }
        public decimal FeeAmount { get; set; }
        public decimal IncomeTotal { get; set; }
        public decimal IncomePaid { get; set; }
        public decimal IncomeOutstanding { get; set; }
        public int IncomeCount { get; set; }
        public decimal ExpenseTotal { get; set; }
        public decimal ExpensePaid { get; set; }
        public decimal ExpenseOutstanding { get; set; }
        public int ExpenseCount { get; set; }
        public decimal PlannedMargin { get; set; }
        public decimal PaidMargin { get; set; }
        public decimal OutstandingBalance { get; set; }
    }

    public sealed class ClientCaseFinanceCalendarDto
    {
        public int PaymentCount { get; set; }
        public decimal PlanTotal { get; set; }
        public decimal PaidTotal { get; set; }
        public decimal OutstandingTotal { get; set; }
        public decimal OverdueTotal { get; set; }
        public int PaidCount { get; set; }
        public int PlannedCount { get; set; }
        public int OverdueCount { get; set; }
        public int CancelledCount { get; set; }
        public DateTime? NextPaymentDate { get; set; }
    }

    public sealed class ClientCaseFinanceInvoiceDto
    {
        internal int[] SourcePaymentIds { get; set; } = [];
        public bool CanOpen { get; set; }
        public string? CounterpartyName { get; set; }
        public int Id { get; set; }
        public string Number { get; set; } = string.Empty;
        public DateTime? Date { get; set; }
        public decimal Amount { get; set; }
        public decimal PaidAmount { get; set; }
        public decimal OutstandingAmount { get; set; }
        public string Status { get; set; } = string.Empty;
        public string WorkflowStatus { get; set; } = string.Empty;
        public int? ContractId { get; set; }
        public string? ContractNumber { get; set; }
    }

    public sealed class ClientCaseFinancePaymentDto
    {
        public string? CounterpartyName { get; set; }
        public int Id { get; set; }
        public string DocumentKind { get; set; } = string.Empty;
        public string Type { get; set; } = string.Empty;
        public decimal Amount { get; set; }
        public decimal PaidAmount { get; set; }
        public decimal OutstandingAmount { get; set; }
        public string Status { get; set; } = string.Empty;
        public DateTime Date { get; set; }
        public DateTime PlannedDate { get; set; }
        public DateTime? PaidDate { get; set; }
        public int? InvoiceId { get; set; }
        public string? InvoiceNumber { get; set; }
        public DateTime? InvoiceDate { get; set; }
        public int? ContractId { get; set; }
        public string? ContractNumber { get; set; }
        public string? PaymentSourceName { get; set; }
        public string? PaymentOrderNumber { get; set; }
        public DateTime? PaymentDocumentDate { get; set; }
        public string Description { get; set; } = string.Empty;
    }

    public sealed class ClientCaseFinanceContractDto
    {
        public int Id { get; set; }
        public string Number { get; set; } = string.Empty;
        public string? Title { get; set; }
        public DateTime Date { get; set; }
        public decimal? Amount { get; set; }
        public string Status { get; set; } = string.Empty;
    }

    public sealed class ClientCaseCourtSyncRunRequest
    {
        public string? Instance { get; set; }
        public bool ManualOnly { get; set; }
        public string? Comment { get; set; }
    }

    public sealed class ClientCaseCourtSyncRunDto
    {
        public string? HigherCourtInstance { get; set; }
        public int ClientCaseId { get; set; }
        public string Status { get; set; } = string.Empty;
        public bool HasCourtBinding { get; set; }
        public string Message { get; set; } = string.Empty;
        public DateTime CheckedAt { get; set; }
        public int? CheckedByUserId { get; set; }
        public string CheckedByUserName { get; set; } = string.Empty;
        public string CourtName { get; set; } = string.Empty;
        public string CourtCaseNumber { get; set; } = string.Empty;
        public string JudicialUid { get; set; } = string.Empty;
        public string CourtUrl { get; set; } = string.Empty;
        public bool SyncedFromExternalSource { get; set; }
        public IReadOnlyList<string> UpdatedFields { get; set; } = [];
        public int CreatedCourtEvents { get; set; }
        public int UpdatedCourtEvents { get; set; }
        public int CreatedCourtParties { get; set; }
        public int CreatedCourtActDocuments { get; set; }
        public int PendingCourtActDocuments { get; set; }
        public int CreatedProceduralDeadlines { get; set; }
        public IReadOnlyList<string> NewItems { get; set; } = [];
        public IReadOnlyList<string> ChangedItems { get; set; } = [];
        public IReadOnlyList<string> RemovedItems { get; set; } = [];
        public IReadOnlyList<string> ConflictItems { get; set; } = [];
        public DateTime? NextHearingAt { get; set; }
    }

    public sealed class ClientCaseCourtSyncSearchRequest
    {
        public string? SourceUrl { get; set; }
        public string? CourtCaseNumber { get; set; }
        public string? JudicialUid { get; set; }
        public string? CourtName { get; set; }
        public string? PartyName { get; set; }
        public string? Instance { get; set; }
    }

    public sealed class ClientCaseCourtSyncSearchResultDto
    {
        public bool AlreadyLinked { get; set; }
        public string? RelatedSourceUrl { get; set; }
        public string? HigherCourtMessage { get; set; }
        public string ProviderKey { get; set; } = string.Empty;
        public string SourceType { get; set; } = string.Empty;
        public string SourceUrl { get; set; } = string.Empty;
        public string CourtName { get; set; } = string.Empty;
        public string CourtCaseNumber { get; set; } = string.Empty;
        public string JudicialUid { get; set; } = string.Empty;
        public string Instance { get; set; } = string.Empty;
        public string InstanceLabel { get; set; } = string.Empty;
        public string Title { get; set; } = string.Empty;
        public string Summary { get; set; } = string.Empty;
        public bool CanFetch { get; set; }
        public IReadOnlyList<CourtSourceMilestone> PreviewMilestones { get; set; } = [];
        public bool RequiresInstanceConfirmation { get; set; }
        public bool RequiresReview { get; set; }
        public IReadOnlyList<ClientCaseCourtSyncDifferenceDto> Differences { get; set; } = [];
    }

    public sealed class ClientCaseCourtSyncDifferenceDto
    {
        public string Field { get; set; } = string.Empty;
        public string Label { get; set; } = string.Empty;
        public string CurrentValue { get; set; } = string.Empty;
        public string SourceValue { get; set; } = string.Empty;
        public string Kind { get; set; } = string.Empty;
    }

    public sealed class ClientCaseCourtSyncBindRequest
    {
        public string? RelatedSourceUrl { get; set; }
        public int? ExpectedRelatedInstanceId { get; set; }
        public RelatedCourtDraft? RelatedDraft { get; set; }
        public string? Instance { get; set; }
        public string? ProviderKey { get; set; }
        public string? SourceType { get; set; }
        public string? SourceUrl { get; set; }
        public string? CourtName { get; set; }
        public string? CourtCaseNumber { get; set; }
        public string? JudicialUid { get; set; }
        public string? JudgeName { get; set; }
        public bool ConfirmDifferences { get; set; }
        public string? ConfirmedInstance { get; set; }
    }

    public sealed class ClientCaseCourtSyncBindingDto
    {
        public int ClientCaseId { get; set; }
        public string Instance { get; set; } = string.Empty;
        public string ProviderKey { get; set; } = string.Empty;
        public string SourceType { get; set; } = string.Empty;
        public string CourtName { get; set; } = string.Empty;
        public string CourtCaseNumber { get; set; } = string.Empty;
        public string CourtUrl { get; set; } = string.Empty;
        public string JudicialUid { get; set; } = string.Empty;
        public string Message { get; set; } = string.Empty;
        public bool SyncedFromExternalSource { get; set; }
        public IReadOnlyList<string> UpdatedFields { get; set; } = [];
        public int CreatedCourtEvents { get; set; }
        public int UpdatedCourtEvents { get; set; }
        public int CreatedCourtParties { get; set; }
        public int CreatedCourtActDocuments { get; set; }
        public int PendingCourtActDocuments { get; set; }
        public int CreatedProceduralDeadlines { get; set; }
        public IReadOnlyList<string> NewItems { get; set; } = [];
        public IReadOnlyList<string> ChangedItems { get; set; } = [];
        public IReadOnlyList<string> RemovedItems { get; set; } = [];
        public IReadOnlyList<string> ConflictItems { get; set; } = [];
        public string SyncError { get; set; } = string.Empty;
        public ClientCaseCourtInstanceDto CourtInstance { get; set; } = new();
    }

    public sealed class ClientCaseCourtSyncLogDto
    {
        public int Id { get; set; }
        public int ClientCaseId { get; set; }
        public string Status { get; set; } = string.Empty;
        public string Message { get; set; } = string.Empty;
        public DateTime? OccurredAt { get; set; }
        public string? ActorName { get; set; }
    }

    public sealed class ClientCaseCourtSyncJournalEntryDto
    {
        public string Id { get; set; } = string.Empty;
        public int LogId { get; set; }
        public int ClientCaseId { get; set; }
        public string ClientCaseTitle { get; set; } = string.Empty;
        public string CaseNumber { get; set; } = string.Empty;
        public string OwnerName { get; set; } = string.Empty;
        public string CourtName { get; set; } = string.Empty;
        public string CourtCaseNumber { get; set; } = string.Empty;
        public string CourtUrl { get; set; } = string.Empty;
        public string ProviderKey { get; set; } = string.Empty;
        public string ProviderLabel { get; set; } = string.Empty;
        public string Status { get; set; } = string.Empty;
        public bool HasError { get; set; }
        public string Message { get; set; } = string.Empty;
        public DateTime? OccurredAt { get; set; }
        public int? AgeDays { get; set; }
        public string? ActorName { get; set; }
    }

    public sealed class ClientCaseCourtSyncSettingsDto
    {
        public bool IsEnabled { get; set; }
        public bool FeatureFlagEnabled { get; set; }
        public int IntervalMinutes { get; set; }
        public int BatchSize { get; set; }
        public int MinIntervalMinutes { get; set; }
        public int MaxIntervalMinutes { get; set; }
        public int MinBatchSize { get; set; }
        public int MaxBatchSize { get; set; }
    }

    public sealed class UpdateClientCaseCourtSyncSettingsRequest
    {
        public bool IsEnabled { get; set; }
        public int? IntervalMinutes { get; set; }
        public int? BatchSize { get; set; }
    }

    public sealed class ClientCaseCourtSyncProviderDto
    {
        public string Key { get; set; } = string.Empty;
        public string Label { get; set; } = string.Empty;
        public string SourceType { get; set; } = string.Empty;
        public int SchemaVersion { get; set; }
        public IReadOnlyList<string> Capabilities { get; set; } = [];
        public string Status { get; set; } = string.Empty;
        public bool IsAvailable { get; set; }
        public bool FeatureFlagEnabled { get; set; }
        public bool SupportsManualRun { get; set; }
        public bool SupportsBackgroundSync { get; set; }
        public IReadOnlyList<string> SupportedHosts { get; set; } = [];
        public string Message { get; set; } = string.Empty;
    }

    public sealed class UpdateCaseDocumentRequest
    {
        public string? DocumentType { get; set; }
        public string? Status { get; set; }
    }

    public sealed class GenerateCaseDocumentTemplateRequest
    {
        public string? TemplateKey { get; set; }
        public string? DocumentType { get; set; }
        public string? Status { get; set; }
    }

    public sealed class CaseDocumentTemplateDefinitionDto
    {
        public string Key { get; set; } = string.Empty;
        public string Label { get; set; } = string.Empty;
        public string DocumentType { get; set; } = string.Empty;
        public string Heading { get; set; } = string.Empty;
        public List<string> CaseTypes { get; set; } = new();
        public string? Description { get; set; }
        public string? Content { get; set; }
        public int Version { get; set; } = 1;
        public bool IsActive { get; set; } = true;
        public DateTime? UpdatedAt { get; set; }
    }

    public sealed class CaseDocumentTemplateTokenDto
    {
        public string Key { get; set; } = string.Empty;
        public string Category { get; set; } = string.Empty;
        public string Description { get; set; } = string.Empty;
        public string Placeholder { get; set; } = string.Empty;
    }

    public sealed class UpsertCaseDocumentTemplateRequest
    {
        public string? Key { get; set; }
        public string? Label { get; set; }
        public string? Name { get; set; }
        public string? DocumentType { get; set; }
        public string? Heading { get; set; }
        public List<string>? CaseTypes { get; set; }
        public string? Description { get; set; }
        public string? Content { get; set; }
        public string? Html { get; set; }
        public bool? IsActive { get; set; }
    }

    public sealed class RenderCaseDocumentTemplateRequest
    {
        public int ClientCaseId { get; set; }
        public string? DocumentType { get; set; }
    }

    public sealed class RenderedCaseDocumentTemplateDto
    {
        public string TemplateKey { get; set; } = string.Empty;
        public string TemplateLabel { get; set; } = string.Empty;
        public string DocumentType { get; set; } = string.Empty;
        public string FileName { get; set; } = string.Empty;
        public string Html { get; set; } = string.Empty;
    }



    private sealed class ProductionCalendarSettingsStorage
    {
        public List<ProductionCalendarDateStorage> WorkingDates { get; set; } = [];
        public List<ProductionCalendarDateStorage> NonWorkingDates { get; set; } = [];
        public DateTime? UpdatedAt { get; set; }
    }

    private sealed class ProductionCalendarDateStorage
    {
        public string Date { get; set; } = string.Empty;
        public string? Note { get; set; }
    }

    private readonly record struct CaseDocumentTemplate(
        string DocumentKey,
        string DocumentType,
        string Status,
        string FileName,
        string Html);

    private readonly record struct ProceduralDeadlineValidationResult(
        string? Error,
        string DeadlineType = "",
        string Title = "",
        string Description = "",
        DateTime DueAt = default,
        bool AllDay = true,
        string Status = "active",
        int WarningDaysBefore = 7,
        string SourceType = "manual",
        string Notes = "");

    private readonly record struct CourtEventValidationResult(
        string? Error,
        string EventType = "",
        string Title = "",
        string Description = "",
        DateTime ScheduledAt = default,
        bool AllDay = false,
        string CourtInstance = "",
        string CourtName = "",
        string CourtCaseNumber = "",
        string Courtroom = "",
        string JudgeName = "",
        string SecretaryName = "",
        string MovementStatus = "",
        string ResultSummary = "",
        string SourceType = "manual");

    private readonly record struct CourtInstanceValidationResult(
        string? Error,
        string CourtName = "",
        string CourtCaseNumber = "",
        string JudicialUid = "",
        string CourtUrl = "",
        string JudgeName = "",
        string Courtroom = "",
        string SecretaryName = "",
        string Notes = "");

    private readonly record struct CourtComplaintValidationResult(
        string? Error,
        string ComplaintType = "appealComplaint",
        string Title = "",
        string TargetInstance = "appeal",
        DateTime? FiledAt = null,
        string Status = "draft",
        int? ClientCaseDocumentId = null,
        string Notes = "",
        string FiledBy = "unknown");

    private readonly record struct CourtSyncApplyResult(
        IReadOnlyList<string> ChangedFields,
        int CreatedCourtEvents,
        int UpdatedCourtEvents,
        int CreatedCourtParties,
        int CreatedCourtActDocuments,
        int PendingCourtActDocuments,
        int CreatedProceduralDeadlines,
        IReadOnlyList<string> NewItems,
        IReadOnlyList<string> ChangedItems,
        IReadOnlyList<string> RemovedItems,
        IReadOnlyList<string> ConflictItems,
        bool RequiresDeadlineTaskSync)
    {
        public bool HasChanges =>
            NewItems.Count > 0
            || ChangedItems.Count > 0
            || RemovedItems.Count > 0
            || PendingCourtActDocuments > 0
            || ConflictItems.Count > 0;
    }

    private readonly record struct CourtSyncJournalCaseRow(
        int ClientCaseId,
        string Title,
        string CaseNumber,
        string OwnerName,
        string CourtName,
        string CourtCaseNumber,
        string CourtUrl,
        string EventHistory);

    private readonly record struct CourtSyncJournalProviderInfo(
        string Key,
        string Label);

    private readonly record struct SudrfCourtActDeadlineSpec(
        string DeadlineType,
        string Title,
        string Description,
        DateTime DueAt);

    private readonly record struct SudrfCourtPartyCandidate(
        string DisplayName,
        string Side,
        string ProcessRole,
        string RepresentativeName,
        string Notes);

    private readonly record struct CourtPartyValidationResult(
        string? Error,
        int? RelatedPartyId = null,
        string DisplayName = "",
        string Side = "other",
        string ProcessRole = "",
        string RepresentativeName = "",
        string Notes = "");

    private readonly record struct CourtDirectoryValidationResult(
        string? Error,
        string Name = "",
        string Instance = "first",
        string Code = "",
        string Url = "",
        string Address = "",
        string Contacts = "",
        bool IsActive = true,
        int SortOrder = 0);


    private readonly record struct CaseDocumentTemplateTokenDefinition(
        string Key,
        string Category,
        string Description);
}
