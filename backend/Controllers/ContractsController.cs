using System;
using System.Globalization;
using System.Linq;
using System.Linq.Expressions;
using System.Numerics;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Filters;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Companies;
using PayPlanner.Api.Services.Contracts;
using PayPlanner.Api.Services.Documents;
using PayPlanner.Api.Services.Invoices;
using PayPlanner.Api.Services.Notifications;
using PayPlanner.Api.Services.Storage;

namespace PayPlanner.Api.Controllers;

[ApiController]
[Route("api/[controller]")]
[Authorize]
[DocumentSellerExceptionFilter]
public class ContractsController : ControllerBase
{
    private const string ContractNumberStartSettingKey = "contracts.numbering.startNumber";
    private const string ContractNumberStrategySettingKey = "contracts.numbering.strategy";
    private const string ContractNumberTemplateSettingKey = "contracts.numbering.template";
    private const string ContractAutoGenerateNumberSettingKey = "contracts.rules.autoGenerateWhenEmpty";
    private const string ContractAllowManualNumberEditSettingKey = "contracts.rules.allowManualNumberEdit";
    private const string ContractDocumentTemplatesSettingKey = "contracts.documentTemplates";
    private const int ContractDocumentTemplateHistoryObjectId = 2;
    private const string LegacyMainCompanySettingKey = "legalEntities.mainCompanyId";
    private const string MainCompanyIdsSettingKey = "legalEntities.mainCompanyIds";
    private const string DefaultMainCompanyIdSettingKey = "legalEntities.defaultMainCompanyId";
    private const string DefaultContractNumberTemplate = "{N}-{DD}/{MM}-{YY}";
    private const string ContractNumberExhausted = "Следующий номер договора не помещается в допустимую длину.";
    private const string ContractTerminationClientEmailsEnabledKey = "notifications.email.contractTerminationClientEnabled";
    private const string UseContractTerminationAction = "Откройте карточку договора и выберите «Расторгнуть», чтобы сверить расчёты и сохранить условия.";

    private readonly PaymentContext _db;
    private readonly IDocumentSellerService _documentSeller;
    private readonly IFormRequirementsService _formRequirements;
    private readonly IInvoiceDocumentPdfService? _invoiceDocumentPdfService;
    private readonly IEmailService? _emailService;
    private readonly INotificationService? _notificationService;
    private readonly IYandexDiskService? _yandexDiskService;

    public ContractsController(
        PaymentContext db,
        IFormRequirementsService formRequirements,
        IInvoiceDocumentPdfService? invoiceDocumentPdfService = null,
        IEmailService? emailService = null,
        INotificationService? notificationService = null,
        IYandexDiskService? yandexDiskService = null,
        IDocumentSellerService? documentSellerService = null)
    {
        _db = db;
        _documentSeller = documentSellerService ?? new DocumentSellerService(db);
        _formRequirements = formRequirements;
        _invoiceDocumentPdfService = invoiceDocumentPdfService;
        _emailService = emailService;
        _notificationService = notificationService;
        _yandexDiskService = yandexDiskService;
    }

    private Task<DataVisibilityAccess?> ResolveContractsVisibilityAsync(CancellationToken ct)
        => _db.ResolveDataVisibilityAsync(User, RolePermissionCatalog.Contracts, ct);

    private ActionResult MissingContractsVisibilityResult()
        => User.GetUserId().HasValue ? Forbid() : Unauthorized();

    private async Task<bool> IsDatabaseAdminAsync(CancellationToken ct)
        => await _db.IsUserAdminOrLegacyFallbackAsync(User, ct);

    private Task<TimeZoneInfo> ResolveContractTimeZoneAsync(CancellationToken ct)
        => CalendarTimeZoneHelper.ResolveUserTimeZoneAsync(_db, User.GetUserId(), ct);

    private async Task<IReadOnlyCollection<int>> ResolveContractNotificationRecipientsAsync(int contractId, CancellationToken ct)
    {
        var clientCandidates = _db.ClientContracts
            .AsNoTracking()
            .Where(link => link.ContractId == contractId
                && link.Client.ResponsibleUserId.HasValue)
            .Select(link => new { UserId = link.Client.ResponsibleUserId!.Value });
        var legalEntityCandidates = _db.LegalEntityContracts
            .AsNoTracking()
            .Where(link => link.ContractId == contractId
                && link.LegalEntity.ResponsibleUserId.HasValue)
            .Select(link => new { UserId = link.LegalEntity.ResponsibleUserId!.Value });
        var invoiceResponsibleCandidates = _db.ContractInvoices
            .AsNoTracking()
            .Where(link => link.ContractId == contractId)
            .SelectMany(link => link.Invoice.Responsibles.Select(responsible => new { responsible.UserId }));
        var invoiceClientCandidates = _db.ContractInvoices
            .AsNoTracking()
            .Where(link => link.ContractId == contractId
                && link.Invoice.Client != null
                && link.Invoice.Client.ResponsibleUserId.HasValue)
            .Select(link => new { UserId = link.Invoice.Client!.ResponsibleUserId!.Value });
        var invoiceLegalEntityCandidates = _db.ContractInvoices
            .AsNoTracking()
            .Where(link => link.ContractId == contractId
                && link.Invoice.LegalEntity != null
                && link.Invoice.LegalEntity.ResponsibleUserId.HasValue)
            .Select(link => new { UserId = link.Invoice.LegalEntity!.ResponsibleUserId!.Value });
        var linkedPaymentResponsibleCandidates = _db.ContractPayments
            .AsNoTracking()
            .Where(link => link.ContractId == contractId)
            .SelectMany(link => link.Payment.Responsibles.Select(responsible => new { responsible.UserId }));
        var linkedPaymentClientCandidates = _db.ContractPayments
            .AsNoTracking()
            .Where(link => link.ContractId == contractId
                && link.Payment.Client != null
                && link.Payment.Client.ResponsibleUserId.HasValue)
            .Select(link => new { UserId = link.Payment.Client!.ResponsibleUserId!.Value });
        var linkedPaymentLegalEntityCandidates = _db.ContractPayments
            .AsNoTracking()
            .Where(link => link.ContractId == contractId
                && link.Payment.LegalEntity != null
                && link.Payment.LegalEntity.ResponsibleUserId.HasValue)
            .Select(link => new { UserId = link.Payment.LegalEntity!.ResponsibleUserId!.Value });
        var actResponsibleCandidates = _db.ContractActs
            .AsNoTracking()
            .Where(link => link.ContractId == contractId
                && link.Act.ResponsibleId.HasValue)
            .Select(link => new { UserId = link.Act.ResponsibleId!.Value });
        var actClientCandidates = _db.ContractActs
            .AsNoTracking()
            .Where(link => link.ContractId == contractId
                && link.Act.Client != null
                && link.Act.Client.ResponsibleUserId.HasValue)
            .Select(link => new { UserId = link.Act.Client!.ResponsibleUserId!.Value });
        var actLegalEntityCandidates = _db.ContractActs
            .AsNoTracking()
            .Where(link => link.ContractId == contractId
                && link.Act.LegalEntity != null
                && link.Act.LegalEntity.ResponsibleUserId.HasValue)
            .Select(link => new { UserId = link.Act.LegalEntity!.ResponsibleUserId!.Value });
        var directPaymentResponsibleCandidates = _db.Payments
            .AsNoTracking()
            .Where(payment => payment.ContractId == contractId)
            .SelectMany(payment => payment.Responsibles.Select(responsible => new { responsible.UserId }));
        var directPaymentClientCandidates = _db.Payments
            .AsNoTracking()
            .Where(payment => payment.ContractId == contractId
                && payment.Client != null
                && payment.Client.ResponsibleUserId.HasValue)
            .Select(payment => new { UserId = payment.Client!.ResponsibleUserId!.Value });
        var directPaymentLegalEntityCandidates = _db.Payments
            .AsNoTracking()
            .Where(payment => payment.ContractId == contractId
                && payment.LegalEntity != null
                && payment.LegalEntity.ResponsibleUserId.HasValue)
            .Select(payment => new { UserId = payment.LegalEntity!.ResponsibleUserId!.Value });

        var candidateUserIds = clientCandidates
            .Concat(legalEntityCandidates)
            .Concat(invoiceResponsibleCandidates)
            .Concat(invoiceClientCandidates)
            .Concat(invoiceLegalEntityCandidates)
            .Concat(linkedPaymentResponsibleCandidates)
            .Concat(linkedPaymentClientCandidates)
            .Concat(linkedPaymentLegalEntityCandidates)
            .Concat(actResponsibleCandidates)
            .Concat(actClientCandidates)
            .Concat(actLegalEntityCandidates)
            .Concat(directPaymentResponsibleCandidates)
            .Concat(directPaymentClientCandidates)
            .Concat(directPaymentLegalEntityCandidates)
            .Where(candidate => candidate.UserId > 0)
            .Select(candidate => candidate.UserId)
            .Distinct();

        var allowedUserIds = await _db.Users
            .AsNoTracking()
            .Where(user => candidateUserIds.Contains(user.Id)
                && user.IsActive
                && user.IsApproved
                && user.Role != null
                && (user.Role.Name == "admin"
                    || user.Role.Permissions.Any(permission =>
                        permission.Section == RolePermissionCatalog.Contracts
                        && permission.CanView)))
            .Select(user => user.Id)
            .ToArrayAsync(ct);

        // NotificationService centrally revalidates object visibility before persisting notifications.
        return allowedUserIds;
    }

    private async Task NotifyContractCreatedAsync(Contract contract, CancellationToken ct)
    {
        if (_notificationService is null)
        {
            return;
        }

        var recipients = await ResolveContractNotificationRecipientsAsync(contract.Id, ct);
        if (recipients.Count == 0)
        {
            return;
        }

        await _notificationService.NotifyContractCreatedAsync(
            contract,
            User.GetDisplayName(),
            User.GetUserId() ?? 0,
            recipients,
            ct);
    }

    private async Task NotifyContractChangedAsync(Contract contract, IReadOnlyList<string> changeLabels, CancellationToken ct)
    {
        if (_notificationService is null || changeLabels.Count == 0)
        {
            return;
        }

        var recipients = await ResolveContractNotificationRecipientsAsync(contract.Id, ct);
        if (recipients.Count == 0)
        {
            return;
        }

        await _notificationService.NotifyContractChangedAsync(
            contract,
            changeLabels,
            User.GetDisplayName(),
            User.GetUserId() ?? 0,
            recipients,
            ct);
    }

    private static IReadOnlyList<string> BuildContractChangeLabels(
        string? originalStatus,
        string? currentStatus,
        DateTime? originalValidUntil,
        DateTime? currentValidUntil,
        decimal? originalAmount,
        decimal? currentAmount)
    {
        var labels = new List<string>();
        var normalizedOriginalStatus = ContractStatus.Normalize(originalStatus) ?? originalStatus;
        var normalizedCurrentStatus = ContractStatus.Normalize(currentStatus) ?? currentStatus;
        if (!string.Equals(normalizedOriginalStatus, normalizedCurrentStatus, StringComparison.Ordinal))
        {
            labels.Add($"Статус договора: {FormatContractStatus(normalizedOriginalStatus)} -> {FormatContractStatus(normalizedCurrentStatus)}");
        }

        if (originalValidUntil?.Date != currentValidUntil?.Date)
        {
            labels.Add($"Срок действия: {FormatContractDate(originalValidUntil)} -> {FormatContractDate(currentValidUntil)}");
        }

        if (originalAmount != currentAmount)
        {
            labels.Add($"Сумма: {FormatContractAmount(originalAmount)} -> {FormatContractAmount(currentAmount)}");
        }

        return labels;
    }

    private static string FormatContractDate(DateTime? date)
        => date.HasValue ? date.Value.ToString("dd.MM.yyyy", CultureInfo.GetCultureInfo("ru-RU")) : "не указана";

    private static string FormatContractAmount(decimal? amount)
        => amount.HasValue ? amount.Value.ToString("N2", CultureInfo.GetCultureInfo("ru-RU")) : "не указана";

    private static string FormatContractStatus(string? status)
        => (ContractStatus.Normalize(status) ?? status)?.Trim() switch
        {
            ContractStatus.Draft => "Черновик",
            ContractStatus.NotSigned => "Не подписан",
            ContractStatus.RequiresClientSignature => "Требует подписи клиента",
            ContractStatus.OnApproval => "На согласовании",
            ContractStatus.Approved => "Согласован",
            ContractStatus.ApprovalRejected => "Согласование отклонено",
            ContractStatus.NeedsCorrection => "Требует корректировки",
            ContractStatus.OnSigning => "Отправлен на подпись",
            ContractStatus.Concluded => "Заключен",
            ContractStatus.Terminated => "Расторгнут",
            ContractStatus.Cancelled => "Аннулирован",
            _ => "не указан"
        };

    private async Task<Contract?> LoadEditableContractAsync(int id, CancellationToken ct)
    {
        var visibility = await ResolveContractsVisibilityAsync(ct);
        if (visibility is null)
        {
            return null;
        }

        return await _db.Contracts
            .ApplyContractVisibility(visibility)
            .FirstOrDefaultAsync(c => c.Id == id, ct);
    }

    private async Task<Contract?> LoadEditableContractDetailAsync(int id, CancellationToken ct)
    {
        var visibility = await ResolveContractsVisibilityAsync(ct);
        if (visibility is null)
        {
            return null;
        }

        return await BuildContractDetailQuery(visibility)
            .FirstOrDefaultAsync(c => c.Id == id, ct);
    }

    [HttpGet]
    public async Task<IActionResult> Get([FromQuery] DateTime? from, [FromQuery] DateTime? to, [FromQuery] int? clientId,
        [FromQuery] string? search, [FromQuery] string? sortBy, [FromQuery] string? sortDir, [FromQuery] int page = 1,
        [FromQuery] int pageSize = 20, CancellationToken ct = default, [FromQuery] string? status = null,
        [FromQuery] int? invoiceId = null, [FromQuery] int? actId = null, [FromQuery] int? paymentId = null,
        [FromQuery] int? legalEntityId = null, [FromQuery] string? dateBasis = null, [FromQuery] string? counterpartyRole = null)
    {
        page = page <= 0 ? 1 : page;
        pageSize = pageSize <= 0 ? 20 : Math.Min(pageSize, 200);
        var visibility = await ResolveContractsVisibilityAsync(ct);
        if (visibility is null)
        {
            return MissingContractsVisibilityResult();
        }

        var normalizedStatus = NormalizeContractStatusOrNull(status);
        if (!string.IsNullOrWhiteSpace(status) && normalizedStatus is null)
        {
            return ValidationError(nameof(status), "Unknown contract status.");
        }

        if (dateBasis is not (null or "signed" or "terminated"))
            return ValidationError(nameof(dateBasis), "Неизвестный вид даты договора.");
        if (dateBasis is not null && to?.Date == DateTime.MaxValue.Date)
            return ValidationError(nameof(to), "Укажите допустимую дату окончания.");
        var source = BuildContractsListCountQuery(visibility);
        if (counterpartyRole is not (null or "Client" or "Supplier" or "Unspecified"))
            return ValidationError(nameof(counterpartyRole), "Выберите роль контрагента.");
        if (counterpartyRole is not null)
        {
            var role = counterpartyRole == "Unspecified" ? null : counterpartyRole;
            source = source.Where(item => item.CounterpartyRole == role);
        }
        if (dateBasis is not null)
        {
            var timeZone = dateBasis == "signed" ? await ResolveContractTimeZoneAsync(ct) : TimeZoneInfo.Utc;
            source = ApplyActivityPeriod(source, dateBasis, from, to, timeZone);
            from = to = null;
        }
        var query = ApplySort(ApplyFilters(source, from, to, clientId, legalEntityId, invoiceId, actId, paymentId, normalizedStatus, search), sortBy, sortDir, dateBasis);
        var total = await query.CountAsync(ct);
        var items = await query
            .AsSplitQuery()
            .Skip((page - 1) * pageSize)
            .Take(pageSize)
            .Select(MapToDtoExpression)
            .ToListAsync(ct);
        await ApplyFinancialSummariesAsync(items, ct);
        return Ok(new { items, total, page, pageSize });
    }

    [HttpGet("summary")]
    public async Task<ActionResult<ContractStatusSummaryDto>> GetStatusSummary(
        [FromQuery] DateTime? from, [FromQuery] DateTime? to, CancellationToken ct)
    {
        var visibility = await ResolveContractsVisibilityAsync(ct);
        if (visibility is null) return MissingContractsVisibilityResult();

        if (from.HasValue && to?.Date == DateTime.MaxValue.Date)
            return ValidationError(nameof(to), "Укажите допустимую дату окончания.");
        var source = BuildContractsListCountQuery(visibility);
        var query = ApplyFilters(source, from, to,
            clientId: null, legalEntityId: null, invoiceId: null, actId: null, paymentId: null, status: null, search: null);
        var groups = await query.GroupBy(contract => new { contract.Status, contract.BillingMode })
            .Select(group => new
            {
                group.Key.Status,
                group.Key.BillingMode,
                Count = group.Count(),
                AmountCount = group.Count(contract => contract.Amount.HasValue),
                Amount = group.Sum(contract => contract.Amount),
            }).ToListAsync(ct);
        var byStatus = groups.GroupBy(group => ContractStatus.Normalize(group.Status))
            .Select(group =>
            {
                var fixedGroups = group.Where(item => ContractBillingMode.Normalize(item.BillingMode) == ContractBillingMode.Fixed).ToArray();
                var fixedCount = fixedGroups.Sum(item => item.AmountCount);
                return new ContractStatusCountDto(group.Key, group.Sum(item => item.Count),
                    fixedCount > 0 ? fixedGroups.Sum(item => item.Amount) : null, fixedCount);
            }).ToArray();
        if (!from.HasValue || !to.HasValue)
            return Ok(new ContractStatusSummaryDto(groups.Sum(group => group.Count), byStatus));

        var timeZone = await ResolveContractTimeZoneAsync(ct);
        var signed = await CountActivityAsync(ApplyActivityPeriod(source, "signed", from, to, timeZone), ct);
        var terminated = await CountActivityAsync(ApplyActivityPeriod(source, "terminated", from, to, timeZone), ct);
        var byRole = new string?[] { "Client", "Supplier", null }.Select(role => new ContractCounterpartyActivityDto(
            role, SumActivity(signed.Where(item => item.Role == role)), SumActivity(terminated.Where(item => item.Role == role)))).ToArray();
        return Ok(new ContractStatusSummaryDto(groups.Sum(group => group.Count), byStatus, SumActivity(signed), SumActivity(terminated), byRole));
    }

    private static IQueryable<Contract> ApplyActivityPeriod(IQueryable<Contract> source, string dateBasis, DateTime? from, DateTime? to, TimeZoneInfo timeZone)
    {
        if (dateBasis == "terminated")
        {
            source = source.Where(item => item.TerminationDate != null);
            if (from is { } start) source = source.Where(item => item.TerminationDate >= start.Date);
            if (to is { } end) source = source.Where(item => item.TerminationDate <= end.Date);
            return source;
        }

        source = source.Where(item => item.ConcludedAt != null);
        if (from is { } signedFrom)
        {
            var start = CalendarTimeZoneHelper.FromUserLocalToUtc(signedFrom.Date, timeZone);
            source = source.Where(item => item.ConcludedAt >= start);
        }
        if (to is { } signedTo)
        {
            var end = CalendarTimeZoneHelper.FromUserLocalToUtc(signedTo.Date.AddDays(1), timeZone);
            source = source.Where(item => item.ConcludedAt < end);
        }
        return source;
    }

    private sealed record ContractActivityGroup(string? Role, string BillingMode, int Count, int AmountCount, decimal? Amount);

    private static Task<List<ContractActivityGroup>> CountActivityAsync(IQueryable<Contract> source, CancellationToken ct)
        => source.GroupBy(item => new { item.CounterpartyRole, item.BillingMode })
            .Select(group => new ContractActivityGroup(group.Key.CounterpartyRole, group.Key.BillingMode, group.Count(),
                group.Count(item => item.Amount.HasValue), group.Sum(item => item.Amount))).ToListAsync(ct);

    private static ContractStatusCountDto SumActivity(IEnumerable<ContractActivityGroup> groups)
    {
        var fixedGroups = groups.Where(item => ContractBillingMode.Normalize(item.BillingMode) == ContractBillingMode.Fixed).ToArray();
        var fixedCount = fixedGroups.Sum(item => item.AmountCount);
        return new(null, groups.Sum(item => item.Count), fixedCount > 0 ? fixedGroups.Sum(item => item.Amount) : null, fixedCount);
    }

    [HttpGet("{id:int}")]
    public async Task<ActionResult<ContractDto>> GetById(int id, CancellationToken ct)
    {
        var visibility = await ResolveContractsVisibilityAsync(ct);
        if (visibility is null)
        {
            return MissingContractsVisibilityResult();
        }

        var dto = await BuildContractsListCountQuery(visibility)
            .Where(contract => contract.Id == id)
            .AsSplitQuery()
            .Select(MapToDtoExpression)
            .FirstOrDefaultAsync(ct);
        if (dto is not null)
        {
            var sellerInfo = await _db.Contracts.AsNoTracking().ApplyContractVisibility(visibility).Where(contract => contract.Id == id)
                .Select(contract => new { contract.SellerSnapshotPolicy, contract.SellerSnapshotJson }).SingleOrDefaultAsync(ct);
            if (sellerInfo is not null)
            {
                dto.SellerSnapshotPolicy = sellerInfo.SellerSnapshotPolicy;
                dto.SellerSnapshotInfo = SellerLegalEntityComposer.ReadMetadata(sellerInfo.SellerSnapshotJson);
            }
            await ApplyFinancialSummariesAsync([dto], ct);
        }
        return dto is null ? NotFound() : Ok(dto);
    }

    [HttpGet("{id:int}/attachments")]
    public async Task<ActionResult<PagedResponse<ContractAttachmentDto>>> GetAttachments(
        int id, [FromQuery] int page = 1, CancellationToken ct = default, [FromQuery] string? search = null)
    {
        var visibility = await ResolveContractsVisibilityAsync(ct);
        if (visibility is null) return MissingContractsVisibilityResult();
        var contract = BuildContractsListCountQuery(visibility).Where(item => item.Id == id);
        if (!await contract.AnyAsync(ct)) return NotFound();

        const int pageSize = 25;
        var query = _db.ContractAttachments.AsNoTracking().Where(item => item.ContractId == id && contract.Any());
        var term = search?.Trim();
        if (term is { Length: > 255 }) return BadRequest(new { message = "Введите не более 255 символов для поиска файла." });
        if (!string.IsNullOrEmpty(term) && _db.Database.IsNpgsql())
        {
            var pattern = "%" + term.Replace("\\", "\\\\").Replace("%", "\\%").Replace("_", "\\_") + "%";
            query = query.Where(item => EF.Functions.ILike(item.FileName, pattern, "\\"));
        }
        var metadata = query.OrderByDescending(item => item.Id)
            .Select(item => new ContractAttachmentDto(item.Id, item.FileName, item.SizeBytes, item.UploadedBy, item.UploadedAt));
        List<ContractAttachmentDto> items;
        int total;
        if (!string.IsNullOrEmpty(term) && !_db.Database.IsNpgsql())
        {
            // SQLite's built-in case folding is ASCII-only. Stream names and metadata without file bytes.
            var requestedPage = Math.Max(1, page);
            var lastPage = new List<ContractAttachmentDto>(pageSize);
            items = new List<ContractAttachmentDto>(pageSize);
            total = 0;
            await foreach (var item in metadata.AsAsyncEnumerable().WithCancellation(ct))
            {
                if (!item.FileName.Contains(term, StringComparison.OrdinalIgnoreCase)) continue;
                if (total % pageSize == 0) lastPage.Clear();
                lastPage.Add(item);
                if (total / pageSize == requestedPage - 1) items.Add(item);
                total++;
            }
            page = Math.Clamp(requestedPage, 1, Math.Max(1, (total - 1) / pageSize + 1));
            if (page != requestedPage) items = lastPage;
        }
        else
        {
            total = await query.CountAsync(ct);
            page = Math.Clamp(page, 1, Math.Max(1, (total - 1) / pageSize + 1));
            items = await metadata.Skip((page - 1) * pageSize).Take(pageSize).ToListAsync(ct);
        }
        return Ok(new PagedResponse<ContractAttachmentDto>
        {
            Items = items.Select(item => item with { UploadedAt = DateTime.SpecifyKind(item.UploadedAt, DateTimeKind.Utc) }).ToArray(),
            Total = total,
            Page = page,
            PageSize = pageSize,
        });
    }

    [HttpGet("{id:int}/attachments/{attachmentId:int}")]
    public async Task<IActionResult> DownloadAttachment(int id, int attachmentId, CancellationToken ct)
    {
        var visibility = await ResolveContractsVisibilityAsync(ct);
        if (visibility is null) return MissingContractsVisibilityResult();
        if (await RequireSectionPermissionAsync(RolePermissionCatalog.Contracts, permission => permission.CanExport, ct) is { } forbidden)
        {
            return forbidden;
        }

        var contract = BuildContractsListCountQuery(visibility).Where(item => item.Id == id);
        var attachment = await _db.ContractAttachments.AsNoTracking()
            .Where(item => item.ContractId == id && item.Id == attachmentId && contract.Any())
            .Select(item => new { item.Bytes, item.FileName }).SingleOrDefaultAsync(ct);
        if (attachment is null) return NotFound();
        Response.Headers.CacheControl = "no-store";
        Response.Headers["X-Content-Type-Options"] = "nosniff";
        return File(attachment.Bytes, "application/octet-stream", attachment.FileName);
    }

    [HttpPost("{id:int}/attachments")]
    [RequestSizeLimit(ContractAttachment.MaximumBytes + 64 * 1024)]
    [RequestFormLimits(MultipartBodyLengthLimit = ContractAttachment.MaximumBytes)]
    public async Task<ActionResult<ContractAttachmentDto>> UploadAttachment(
        int id, [FromForm] IFormFile? file, [FromForm] Guid uploadKey, CancellationToken ct)
    {
        var userId = User.GetUserId();
        if (!userId.HasValue) return Unauthorized();
        var visibility = await ResolveContractsVisibilityAsync(ct);
        if (visibility is null) return MissingContractsVisibilityResult();
        if (await RequireSectionPermissionAsync(RolePermissionCatalog.Contracts, permission => permission.CanEdit, ct) is { } forbidden)
        {
            return forbidden;
        }
        if (!await BuildContractsListCountQuery(visibility).AnyAsync(item => item.Id == id, ct)) return NotFound();
        if (uploadKey == Guid.Empty) return BadRequest(new { message = "Некорректный идентификатор загрузки." });
        var uploadError = UploadValidationHelper.ValidateRequiredFile(file, "Выберите файл.", ContractAttachment.MaximumBytes, "Файл не должен превышать 25 МБ.");
        if (uploadError is not null) return BadRequest(new { message = uploadError.Message });
        var upload = file!;
        var fileName = Path.GetFileName(upload.FileName.Replace('\\', '/')).Trim();
        if (fileName.Length is 0 or > 255 || fileName is "." or ".." || fileName.Any(char.IsControl))
        {
            return BadRequest(new { message = "Некорректное имя файла." });
        }

        using var buffer = new MemoryStream((int)upload.Length);
        string checksum;
        try
        {
            checksum = await UploadValidationHelper.CopyValidatedAndHashAsync(upload, buffer, ContractAttachment.MaximumBytes, ct);
        }
        catch (InvalidDataException error)
        {
            return BadRequest(new { message = error.Message });
        }

        visibility = await ResolveContractsVisibilityAsync(ct);
        if (visibility is null) return MissingContractsVisibilityResult();
        if (await RequireSectionPermissionAsync(RolePermissionCatalog.Contracts, permission => permission.CanEdit, ct) is { } changedPermission)
        {
            return changedPermission;
        }
        if (!await BuildContractsListCountQuery(visibility).AnyAsync(item => item.Id == id, ct)) return NotFound();

        return await SaveAttachmentAsync(id, userId.Value, uploadKey, fileName, buffer.GetBuffer(), checksum, ct);
    }

    [HttpPost("{id:int}/addendums")]
    public async Task<ActionResult<ContractAttachmentDto>> CreateAddendum(
        int id, [FromBody] CreateContractAddendumRequest request, CancellationToken ct)
    {
        if (!ModelState.IsValid) return ValidationProblem(ModelState);
        if (User.GetUserId() is not int userId) return Unauthorized();
        if (await RequireSectionPermissionAsync(RolePermissionCatalog.Contracts, CanCreateAddendum, ct) is { } forbidden)
            return forbidden;
        var number = Normalize(request.Number);
        var terms = Normalize(request.Terms);
        if (number is null || number.Any(char.IsControl) || terms is null || request.Date == default || request.RequestId == Guid.Empty)
            return BadRequest(new { message = "Укажите номер, дату и условия дополнительного соглашения." });

        var visibility = await ResolveContractsVisibilityAsync(ct);
        if (visibility is null) return MissingContractsVisibilityResult();
        var contract = await BuildContractsListCountQuery(visibility)
            .Include(item => item.ClientContracts).ThenInclude(link => link.Client)
            .Include(item => item.LegalEntityContracts).ThenInclude(link => link.LegalEntity)
            .AsSplitQuery().FirstOrDefaultAsync(item => item.Id == id, ct);
        if (contract is null) return NotFound();
        if (string.Equals(contract.Status, ContractStatus.Cancelled, StringComparison.OrdinalIgnoreCase)
            || string.Equals(contract.Status, ContractStatus.Terminated, StringComparison.OrdinalIgnoreCase))
            return BadRequest(new { message = "Для аннулированного или расторгнутого договора нельзя подготовить дополнительное соглашение." });

        var company = await ResolveContractSellerAsync(contract, await LoadMainCompanyAsync(ct), freeze: false, ct);
        var html = ContractDocumentTemplateEngine.RenderAddendumDraftHtml(contract, company, number, request.Date, terms);
        var bytes = Encoding.UTF8.GetBytes(html);
        var fileNumber = string.Concat(number.Select(character =>
            char.IsLetterOrDigit(character) || character is '-' or '_' ? character : '-'));
        var fileDate = request.Date.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
        var fileName = $"Дополнительное соглашение {fileNumber} от {fileDate} (проект).doc";
        if (await RequireSectionPermissionAsync(RolePermissionCatalog.Contracts, CanCreateAddendum, ct) is { } changedPermission)
            return changedPermission;
        visibility = await ResolveContractsVisibilityAsync(ct);
        if (visibility is null) return MissingContractsVisibilityResult();
        var latest = await BuildContractsListCountQuery(visibility).Where(item => item.Id == id)
            .Select(item => new { item.Status, item.UpdatedAt }).SingleOrDefaultAsync(ct);
        if (latest is null) return NotFound();
        if (latest.Status != contract.Status || latest.UpdatedAt != contract.UpdatedAt)
            return Conflict(new { message = "Договор изменился. Обновите карточку и подготовьте проект заново." });
        var checksum = Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant();
        return await SaveAttachmentAsync(id, userId, request.RequestId, fileName, bytes, checksum, ct);
    }

    private static bool CanCreateAddendum(RolePermission permission) => permission.CanEdit && permission.CanExport;

    private async Task<ActionResult<ContractAttachmentDto>> SaveAttachmentAsync(
        int id, int userId, Guid uploadKey, string fileName, byte[] bytes, string checksum, CancellationToken ct)
    {
        var existingQuery = _db.ContractAttachments.AsNoTracking().Where(item => item.ContractId == id && item.UploadKey == uploadKey)
            .Select(item => new { item.Id, item.FileName, item.SizeBytes, item.UploadedBy, item.UploadedAt, item.UploadedByUserId, item.Sha256 });
        var existing = await existingQuery.SingleOrDefaultAsync(ct);
        if (existing is null)
        {
            var author = await _db.Users.AsNoTracking().Where(item => item.Id == userId && item.IsActive && item.IsApproved)
                .Select(item => item.FullName).SingleOrDefaultAsync(ct);
            if (author is null) return Forbid();
            var attachment = new ContractAttachment
            {
                ContractId = id,
                UploadKey = uploadKey,
                FileName = fileName,
                Sha256 = checksum,
                UploadedBy = author,
                UploadedByUserId = userId,
                UploadedAt = DateTime.UtcNow,
                SizeBytes = bytes.Length,
                Bytes = bytes,
            };
            _db.ContractAttachments.Add(attachment);
            try
            {
                await _db.SaveChangesAsync(ct);
                return StatusCode(StatusCodes.Status201Created,
                    new ContractAttachmentDto(attachment.Id, attachment.FileName, attachment.SizeBytes, attachment.UploadedBy, attachment.UploadedAt));
            }
            catch (DbUpdateException)
            {
                _db.Entry(attachment).State = EntityState.Detached;
                existing = await existingQuery.SingleOrDefaultAsync(ct);
                if (existing is null) throw;
            }
        }

        if (existing.UploadedByUserId != userId || existing.Sha256 != checksum || existing.FileName != fileName)
        {
            return Conflict(new { message = "Этот идентификатор уже использован для другой загрузки." });
        }
        return Ok(new ContractAttachmentDto(existing.Id, existing.FileName, existing.SizeBytes, existing.UploadedBy,
            DateTime.SpecifyKind(existing.UploadedAt, DateTimeKind.Utc)));
    }

    [HttpGet("{id:int}/document-cases")]
    public async Task<ActionResult<PagedResponse<ContractDocumentCaseDto>>> GetDocumentCases(
        int id, [FromQuery] int page = 1, CancellationToken ct = default)
    {
        var contractVisibility = await ResolveContractsVisibilityAsync(ct);
        if (contractVisibility is null) return MissingContractsVisibilityResult();
        var caseVisibility = await _db.ResolveDataVisibilityAsync(User, RolePermissionCatalog.Cases, ct);
        if (caseVisibility is null) return Forbid();

        var visibleContract = BuildContractsListCountQuery(contractVisibility).Where(contract => contract.Id == id);
        if (!await visibleContract.AnyAsync(ct)) return NotFound();

        const int pageSize = 25;
        var query = _db.ClientCases.AsNoTracking().ApplyClientCaseVisibility(caseVisibility)
            .Where(item => visibleContract.Any() && _db.ClientCaseContracts.Any(link => link.ContractId == id && link.ClientCaseId == item.Id));
        var total = await query.CountAsync(ct);
        page = Math.Clamp(page, 1, Math.Max(1, (total - 1) / pageSize + 1));
        var items = await query.OrderBy(item => item.Title).ThenBy(item => item.Id)
            .Skip((page - 1) * pageSize).Take(pageSize)
            .Select(item => new ContractDocumentCaseDto(item.Id, item.Title, item.CaseNumber))
            .ToListAsync(ct);
        return Ok(new PagedResponse<ContractDocumentCaseDto> { Items = items, Total = total, Page = page, PageSize = pageSize });
    }

    [HttpGet("{id:int}/comments")]
    public async Task<ActionResult<PagedResponse<ContractCommentDto>>> GetComments(
        int id, [FromQuery] int page = 1, CancellationToken ct = default)
    {
        var visibility = await ResolveContractsVisibilityAsync(ct);
        if (visibility is null) return MissingContractsVisibilityResult();

        var visibleContract = BuildContractsListCountQuery(visibility).Where(contract => contract.Id == id);
        if (!await visibleContract.AnyAsync(ct)) return NotFound();

        const int pageSize = 25;
        var query = _db.ContractComments.AsNoTracking()
            .Where(comment => comment.ContractId == id && visibleContract.Any());
        var total = await query.CountAsync(ct);
        page = Math.Clamp(page, 1, Math.Max(1, (total - 1) / pageSize + 1));
        var comments = await query.OrderByDescending(comment => comment.CreatedAt).ThenByDescending(comment => comment.Id)
            .Skip((page - 1) * pageSize).Take(pageSize)
            .Select(comment => new ContractCommentDto(comment.Id, comment.ContractId, comment.AuthorName, comment.Text, comment.CreatedAt))
            .ToListAsync(ct);
        return Ok(new PagedResponse<ContractCommentDto>
        {
            Items = comments.Select(comment => comment with { CreatedAt = DateTime.SpecifyKind(comment.CreatedAt, DateTimeKind.Utc) }).ToArray(),
            Total = total,
            Page = page,
            PageSize = pageSize,
        });
    }

    [HttpPost("{id:int}/comments")]
    public async Task<ActionResult<ContractCommentDto>> CreateComment(
        int id, [FromBody] CreateContractCommentRequest request, CancellationToken ct)
    {
        var userId = User.GetUserId();
        if (!userId.HasValue) return Unauthorized();
        var visibility = await ResolveContractsVisibilityAsync(ct);
        if (visibility is null) return MissingContractsVisibilityResult();
        if (await RequireSectionPermissionAsync(RolePermissionCatalog.Contracts, permission => permission.CanEdit, ct) is { } forbidden)
        {
            return forbidden;
        }

        if (!await BuildContractsListCountQuery(visibility).AnyAsync(contract => contract.Id == id, ct)) return NotFound();
        var text = Normalize(request.Text);
        if (text is null) return ValidationError(nameof(request.Text), "Введите текст комментария.");
        if (text.Length > ContractComment.MaximumTextLength)
        {
            return ValidationError(nameof(request.Text), $"Комментарий не должен превышать {ContractComment.MaximumTextLength} символов.");
        }

        var authorName = await _db.Users.AsNoTracking()
            .Where(user => user.Id == userId.Value && user.IsActive && user.IsApproved)
            .Select(user => user.FullName).SingleOrDefaultAsync(ct);
        if (authorName is null) return Forbid();
        var comment = new ContractComment
        {
            ContractId = id,
            AuthorUserId = userId.Value,
            AuthorName = authorName,
            Text = text,
            CreatedAt = DateTime.UtcNow,
        };
        _db.ContractComments.Add(comment);
        await _db.SaveChangesAsync(ct);
        return StatusCode(StatusCodes.Status201Created,
            new ContractCommentDto(comment.Id, comment.ContractId, comment.AuthorName, comment.Text, comment.CreatedAt));
    }

    [HttpGet("{id:int}/image-print-defaults")]
    public async Task<ActionResult<DocumentImagePrintOptions>> GetImagePrintDefaults(int id, CancellationToken ct)
    {
        if (await RequireSectionPermissionAsync(RolePermissionCatalog.Contracts, permission => permission.CanExport, ct) is { } forbidden) return forbidden;
        var visibility = await ResolveContractsVisibilityAsync(ct);
        if (visibility is null) return MissingContractsVisibilityResult();
        var document = await _db.Contracts.AsNoTracking().ApplyContractVisibility(visibility).Where(contract => contract.Id == id)
            .Select(contract => new Contract
            {
                Id = contract.Id,
                SellerCompanyId = contract.SellerCompanyId,
                SellerBranchId = contract.SellerBranchId,
                SellerSnapshotJson = contract.SellerSnapshotJson
            }).SingleOrDefaultAsync(ct);
        if (document is null) return NotFound();
        var options = await _documentSeller.ReadImagePrintDefaultsAsync(document, ct) ?? new(false, false, false);
        if (!await CanUseContractSellerAsync(id, edit: false, ct)) return Forbid();
        return Ok(options);
    }

    [HttpGet("{id:int}/document")]
    public Task<IActionResult> GetDocument(
        int id,
        [FromQuery] string? format = "word",
        [FromQuery] string? templateKey = null,
        CancellationToken ct = default,
        [FromQuery] bool? includeLogo = null,
        [FromQuery] bool? includeSeal = null,
        [FromQuery] bool? includeSignature = null)
        => BuildDocumentAsync(id, format, templateKey, ct, includeLogo, includeSeal, includeSignature, false);

    [HttpPost("{id:int}/print")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public Task<IActionResult> PreparePrintDocument(
        int id,
        [FromQuery] string? templateKey = null,
        CancellationToken ct = default,
        [FromQuery] bool? includeLogo = null,
        [FromQuery] bool? includeSeal = null,
        [FromQuery] bool? includeSignature = null)
        => BuildDocumentAsync(id, "html", templateKey, ct, includeLogo, includeSeal, includeSignature, true);

    private async Task<IActionResult> BuildDocumentAsync(int id, string? format, string? templateKey,
        CancellationToken ct, bool? includeLogo, bool? includeSeal, bool? includeSignature, bool issueForPrint)
    {
        if (await RequireSectionPermissionAsync(RolePermissionCatalog.Contracts, permission => permission.CanExport, ct) is { } forbidden)
        {
            return forbidden;
        }

        var contract = await LoadContractForDocumentAsync(id, ct);
        if (contract is null) return NotFound();

        var mainCompany = await ResolveContractSellerAsync(contract, await LoadMainCompanyAsync(ct), issueForPrint || NormalizeDocumentFormat(format) != "html", ct);
        var template = await GetContractDocumentTemplateAsync(templateKey, ct);
        var defaults = includeLogo.HasValue && includeSeal.HasValue && includeSignature.HasValue
            ? null : await _documentSeller.ReadImagePrintDefaultsAsync(contract, ct);
        var imageOptions = DocumentImagePrintOptions.WithDefaults(defaults, false, false, null, includeLogo, includeSeal, includeSignature);
        var documentHtml = imageOptions is null
            ? ContractDocumentTemplateEngine.RenderHtml(template.Html, contract, mainCompany)
            : ContractDocumentTemplateEngine.RenderHtml(template.Html, contract, mainCompany, imageOptions);
        var normalizedFormat = NormalizeDocumentFormat(format);

        if (normalizedFormat == "html")
        {
            return Content(documentHtml, "text/html; charset=utf-8");
        }

        var ext = normalizedFormat == "pdf" ? "pdf" : "doc";
        var fileName = $"contract-{SanitizeFilePart(contract.Number)}.{ext}";

        if (normalizedFormat == "pdf")
        {
            try
            {
                var pdfBytes = await RenderContractPdfAsync(documentHtml, ct);
                return File(pdfBytes, "application/pdf", fileName);
            }
            catch (InvalidOperationException ex)
            {
                return BadRequest(ex.Message);
            }
        }

        return File(Encoding.UTF8.GetBytes(documentHtml), "application/msword", fileName);
    }

    [HttpGet("{id:int}/termination-agreement")]
    public async Task<IActionResult> GetTerminationAgreement(int id, [FromQuery] string? format = "word", CancellationToken ct = default)
    {
        if (await RequireSectionPermissionAsync(RolePermissionCatalog.Contracts, permission => permission.CanExport, ct) is { } forbidden)
        {
            return forbidden;
        }

        var contract = await LoadContractForDocumentAsync(id, ct);
        if (contract is null) return NotFound();
        if (!string.Equals(contract.Status, ContractStatus.Terminated, StringComparison.OrdinalIgnoreCase)
            || contract.TerminationDate is null
            || string.IsNullOrWhiteSpace(contract.TerminationTerms))
        {
            return BadRequest("Соглашение о расторжении доступно после расторжения договора с заполненными условиями.");
        }

        var mainCompany = await ResolveContractSellerAsync(contract, await LoadMainCompanyAsync(ct), NormalizeDocumentFormat(format) != "html", ct);
        var documentHtml = ContractDocumentTemplateEngine.RenderTerminationAgreementHtml(contract, mainCompany);
        var normalizedFormat = NormalizeDocumentFormat(format);

        if (normalizedFormat == "html")
        {
            return Content(documentHtml, "text/html; charset=utf-8");
        }

        var ext = normalizedFormat == "pdf" ? "pdf" : "doc";
        var fileName = $"contract-termination-{SanitizeFilePart(contract.Number)}.{ext}";

        if (normalizedFormat == "pdf")
        {
            try
            {
                var pdfBytes = await RenderContractPdfAsync(documentHtml, ct);
                return File(pdfBytes, "application/pdf", fileName);
            }
            catch (InvalidOperationException ex)
            {
                return BadRequest(ex.Message);
            }
        }

        return File(Encoding.UTF8.GetBytes(documentHtml), "application/msword", fileName);
    }

    [HttpPost("{id:int}/yandex-disk")]
    public async Task<ActionResult<YandexDiskOperationResultDto>> UploadDocumentToYandexDisk(
        int id,
        [FromQuery] string? format = "pdf",
        [FromQuery] string? templateKey = null,
        [FromQuery] bool? overwrite = null,
        CancellationToken ct = default)
    {
        if (_yandexDiskService is null)
        {
            return Problem(statusCode: StatusCodes.Status503ServiceUnavailable, detail: "Сервис Яндекс.Диска не зарегистрирован на сервере.");
        }

        if (await RequireSectionPermissionAsync(RolePermissionCatalog.YandexDisk, permission => permission.CanCreate, ct) is { } yandexForbidden)
        {
            return yandexForbidden;
        }

        if (await RequireSectionPermissionAsync(RolePermissionCatalog.Contracts, permission => permission.CanExport, ct) is { } contractForbidden)
        {
            return contractForbidden;
        }

        var contract = await LoadContractForDocumentAsync(id, ct);
        if (contract is null) return NotFound();

        var mainCompany = await ResolveContractSellerAsync(contract, await LoadMainCompanyAsync(ct), true, ct);
        var template = await GetContractDocumentTemplateAsync(templateKey, ct);
        var imageOptions = await _documentSeller.ReadImagePrintDefaultsAsync(contract, ct);
        var documentHtml = imageOptions is null
            ? ContractDocumentTemplateEngine.RenderHtml(template.Html, contract, mainCompany)
            : ContractDocumentTemplateEngine.RenderHtml(template.Html, contract, mainCompany, imageOptions);
        var normalizedFormat = NormalizeDocumentFormat(format);
        if (normalizedFormat == "html")
        {
            normalizedFormat = "word";
        }

        byte[] bytes;
        string fileName;
        string contentType;
        if (normalizedFormat == "pdf")
        {
            try
            {
                bytes = await RenderContractPdfAsync(documentHtml, ct);
            }
            catch (InvalidOperationException ex)
            {
                return Problem(statusCode: StatusCodes.Status503ServiceUnavailable, detail: ex.Message);
            }

            fileName = $"contract-{SanitizeFilePart(contract.Number)}.pdf";
            contentType = "application/pdf";
        }
        else
        {
            bytes = Encoding.UTF8.GetBytes(documentHtml);
            fileName = $"contract-{SanitizeFilePart(contract.Number)}.doc";
            contentType = "application/msword";
        }

        await using var stream = new MemoryStream(bytes);
        try
        {
            if (!await CanUseContractSellerAsync(id, edit: false, ct)) return Forbid();
            if (await RequireSectionPermissionAsync(RolePermissionCatalog.YandexDisk, permission => permission.CanCreate, ct) is { } changedDiskPermission) return changedDiskPermission;
            ct.ThrowIfCancellationRequested();
            var result = await _yandexDiskService.UploadCrmDocumentAsync(new YandexDiskCrmDocumentUpload(
                stream,
                contentType,
                fileName,
                "contract",
                "Договор",
                contract.Number,
                contract.Date,
                contract.Title ?? $"Договор {contract.Number}",
                contract.ClientContracts.FirstOrDefault()?.Client?.Name ?? contract.Clients.FirstOrDefault()?.Name,
                contract.LegalEntityContracts.FirstOrDefault()?.LegalEntity?.ShortName ?? contract.LegalEntities.FirstOrDefault()?.ShortName,
                null,
                contract.Title,
                overwrite),
                ct);

            await YandexDiskCrmSyncStateRecorder.RecordSuccessAsync(
                _db,
                "contract",
                "contract",
                contract.Id,
                fileName,
                result.Path,
                null,
                ct);

            _db.ObjectAuditEvents.Add(new ObjectAuditEvent
            {
                ObjectType = "contract",
                ObjectId = contract.Id,
                Action = "YandexDiskUploaded",
                Description = $"Договор «{contract.Number}» отправлен на Яндекс.Диск.",
                ActorUserId = User.GetUserId(),
                ActorUserName = User.GetDisplayName(),
                MetadataJson = JsonSerializer.Serialize(new { contract.Id, contract.Number, FileName = fileName, result.Path }),
                CreatedAt = DateTime.UtcNow,
            });
            await _db.SaveChangesAsync(ct);
            return result;
        }
        catch (YandexDiskOperationException ex)
        {
            await YandexDiskCrmSyncStateRecorder.RecordFailureAsync(
                _db,
                "contract",
                "contract",
                contract.Id,
                fileName,
                null,
                ex,
                ct);
            await _db.SaveChangesAsync(ct);
            return MapYandexDiskError(ex);
        }
    }

    [HttpPost("{id:int}/send-email")]
    public async Task<IActionResult> SendEmail(int id, [FromBody] SendInvoiceEmailRequest request, CancellationToken ct)
    {
        if (!ModelState.IsValid) return ValidationProblem(ModelState);
        if (await RequireSectionPermissionAsync(RolePermissionCatalog.Contracts, permission => permission.CanExport, ct) is { } forbidden)
        {
            return forbidden;
        }

        if (_emailService is null)
        {
            return BadRequest("Email service is not configured.");
        }

        var contract = await LoadContractForDocumentAsync(id, ct);
        if (contract is null) return NotFound();

        var email = string.IsNullOrWhiteSpace(request.Email)
            ? ResolveContractRecipientEmail(contract)
            : request.Email.Trim();
        if (string.IsNullOrWhiteSpace(email))
        {
            return BadRequest("Recipient email is required.");
        }

        var mainCompany = await ResolveContractSellerAsync(contract, await LoadMainCompanyAsync(ct), true, ct);
        var template = await GetContractDocumentTemplateAsync(preferredTemplateKey: null, ct);
        var imageOptions = await _documentSeller.ReadImagePrintDefaultsAsync(contract, ct);
        var documentHtml = imageOptions is null
            ? ContractDocumentTemplateEngine.RenderHtml(template.Html, contract, mainCompany)
            : ContractDocumentTemplateEngine.RenderHtml(template.Html, contract, mainCompany, imageOptions);
        var normalizedFormat = NormalizeDocumentFormat(request.Format);
        if (normalizedFormat == "html")
        {
            normalizedFormat = "word";
        }

        byte[] bytes;
        string fileName;
        string contentType;

        if (normalizedFormat == "pdf")
        {
            try
            {
                bytes = await RenderContractPdfAsync(documentHtml, ct);
            }
            catch (InvalidOperationException ex)
            {
                return BadRequest(ex.Message);
            }

            fileName = $"contract-{SanitizeFilePart(contract.Number)}.pdf";
            contentType = "application/pdf";
        }
        else
        {
            bytes = Encoding.UTF8.GetBytes(documentHtml);
            fileName = $"contract-{SanitizeFilePart(contract.Number)}.doc";
            contentType = "application/msword";
        }

        if (!await CanUseContractSellerAsync(id, edit: false, ct)) return Forbid();
        ct.ThrowIfCancellationRequested();
        await _emailService.SendEmailWithAttachmentAsync(
            email,
            string.IsNullOrWhiteSpace(request.Subject) ? $"Договор № {contract.Number}" : request.Subject.Trim(),
            string.IsNullOrWhiteSpace(request.Message) ? "Во вложении договор." : request.Message.Trim(),
            fileName,
            bytes,
            contentType);

        return Ok(new { sent = true, recipient = email, fileName, format = normalizedFormat });
    }

    [HttpGet("document-template-settings")]
    public async Task<ActionResult<InvoiceDocumentTemplateSettingsDto>> GetDocumentTemplateSettings(CancellationToken ct)
        => Ok(await GetContractDocumentTemplateSettingsAsync(ct));

    [HttpPut("document-template-settings")]
    public async Task<ActionResult<InvoiceDocumentTemplateSettingsDto>> UpsertDocumentTemplateSettings(
        [FromBody] InvoiceDocumentTemplateSettingsRequest request,
        CancellationToken ct)
    {
        if (!await IsDatabaseAdminAsync(ct))
        {
            return Forbid();
        }

        if (!ModelState.IsValid)
        {
            return ValidationProblem(ModelState);
        }

        var storage = ContractDocumentTemplateEngine.NormalizeRequest(request);
        var validationError = ValidateContractDocumentTemplateSettings(storage);
        if (validationError is not null)
        {
            return BadRequest(validationError);
        }

        var now = DateTime.UtcNow;
        await DocumentTemplateHistoryService.SaveVersionedSettingAsync(
            _db,
            ContractDocumentTemplatesSettingKey,
            ContractDocumentTemplateHistoryObjectId,
            "contract",
            DocumentTemplateHistoryService.SerializeSettings(ContractDocumentTemplateEngine.CreateDefaultSettings()),
            ContractDocumentTemplateEngine.Serialize(storage),
            User.GetUserId(),
            User.GetDisplayName(),
            now,
            null,
            ct);
        await _db.SaveChangesAsync(ct);

        return Ok(ContractDocumentTemplateEngine.CreateResponse(storage));
    }

    [HttpGet("document-template-settings/history")]
    public async Task<ActionResult<IReadOnlyList<DocumentTemplateVersionDto>>> GetDocumentTemplateHistory(CancellationToken ct)
    {
        if (!await IsDatabaseAdminAsync(ct))
        {
            return Forbid();
        }

        return Ok(await DocumentTemplateHistoryService.GetVersionsAsync(_db, ContractDocumentTemplateHistoryObjectId, ct));
    }

    [HttpGet("document-template-settings/history/{versionId:int}")]
    public async Task<ActionResult<InvoiceDocumentTemplateSettingsDto>> GetDocumentTemplateVersion(
        int versionId,
        CancellationToken ct)
    {
        if (!await IsDatabaseAdminAsync(ct))
        {
            return Forbid();
        }

        var settingsJson = await DocumentTemplateHistoryService.GetVersionSettingsAsync(
            _db,
            ContractDocumentTemplateHistoryObjectId,
            versionId,
            ct);
        var request = settingsJson is null ? null : DocumentTemplateHistoryService.DeserializeSettings(settingsJson);
        if (request is null)
        {
            return NotFound();
        }

        return Ok(ContractDocumentTemplateEngine.CreateResponse(ContractDocumentTemplateEngine.NormalizeRequest(request)));
    }

    [HttpPost("document-template-settings/history/{versionId:int}/restore")]
    public async Task<ActionResult<InvoiceDocumentTemplateSettingsDto>> RestoreDocumentTemplateVersion(
        int versionId,
        CancellationToken ct)
    {
        if (!await IsDatabaseAdminAsync(ct))
        {
            return Forbid();
        }

        var settingsJson = await DocumentTemplateHistoryService.GetVersionSettingsAsync(
            _db,
            ContractDocumentTemplateHistoryObjectId,
            versionId,
            ct);
        if (settingsJson is null)
        {
            return NotFound();
        }

        var request = DocumentTemplateHistoryService.DeserializeSettings(settingsJson);
        if (request is null)
        {
            return BadRequest("Сохраненная версия шаблонов повреждена.");
        }

        var storage = ContractDocumentTemplateEngine.NormalizeRequest(request);
        var validationError = ValidateContractDocumentTemplateSettings(storage);
        if (validationError is not null)
        {
            return BadRequest(validationError);
        }

        await DocumentTemplateHistoryService.SaveVersionedSettingAsync(
            _db,
            ContractDocumentTemplatesSettingKey,
            ContractDocumentTemplateHistoryObjectId,
            "contract",
            DocumentTemplateHistoryService.SerializeSettings(ContractDocumentTemplateEngine.CreateDefaultSettings()),
            ContractDocumentTemplateEngine.Serialize(storage),
            User.GetUserId(),
            User.GetDisplayName(),
            DateTime.UtcNow,
            versionId,
            ct);
        await _db.SaveChangesAsync(ct);

        return Ok(ContractDocumentTemplateEngine.CreateResponse(storage));
    }

    [HttpPost("{id:int}/send-to-signing")]
    public async Task<ActionResult<ContractDto>> SendToSigning(int id, CancellationToken ct)
    {
        var contract = await LoadEditableContractAsync(id, ct);
        if (contract is null) return NotFound();
        if (await RequireSectionPermissionAsync(RolePermissionCatalog.Contracts, permission => permission.CanEdit, ct) is { } forbidden)
        {
            return forbidden;
        }

        var originalStatus = contract.Status;
        var originalValidUntil = contract.ValidUntil;
        var originalAmount = contract.Amount;
        contract.Status = ContractStatus.OnSigning;
        contract.SentForSigningAt ??= DateTime.UtcNow;
        contract.UpdatedAt = DateTime.UtcNow;
        await _db.SaveChangesAsync(ct);

        var updatedContract = await BuildContractDetailQuery().FirstAsync(c => c.Id == contract.Id, ct);
        await NotifyContractChangedAsync(
            updatedContract,
            BuildContractChangeLabels(originalStatus, updatedContract.Status, originalValidUntil, updatedContract.ValidUntil, originalAmount, updatedContract.Amount),
            ct);
        var dto = MapToDto(updatedContract);
        return Ok(dto);
    }

    [HttpGet("{id:int}/termination-check")]
    public async Task<ActionResult<ContractTerminationCheckDto>> GetTerminationCheck(int id, CancellationToken ct)
    {
        var contract = await LoadContractForDocumentAsync(id, ct, readOnly: true);
        if (contract is null) return NotFound();

        var check = BuildTerminationCheck(contract);
        await RestrictTerminationFinancialDetailsAsync(contract, check, ct, includeReferencedInvoices: true);
        await CheckPriorTerminationCompensationAsync(contract, check, ct);
        check.FinancialReviewVersion = BuildTerminationFinancialReviewVersion(contract, check);
        if (CanCalculateTerminationSettlement(check))
            check.SettlementVersion = BuildTerminationSettlementVersion(contract, check);
        if (HttpContext is not null) Response.Headers.CacheControl = "no-store";
        return Ok(check);
    }

    private async Task AddTerminationPaymentInvoiceLinksAsync(ContractTerminationCheckDto check, DataVisibilityAccess invoiceVisibility,
        DataVisibilityAccess paymentVisibility, CancellationToken ct)
    {
        var paymentIds = check.StandalonePayments.Where(payment => payment.RequiresInvoiceLinkReview)
            .Select(payment => payment.Id).ToArray();
        if (paymentIds.Length == 0) return;
        var invoices = _db.Payments.AsNoTracking().ApplyPaymentVisibility(invoiceVisibility)
            .ApplyUnambiguousInvoiceLinks().ApplyInvoiceRepresentativeFilter(_db.Payments)
            .Where(invoice => invoice.DocumentKind == DocumentKind.Invoice && invoice.InvoiceId.HasValue);
        var links = await (from payment in _db.Payments.AsNoTracking().ApplyPaymentVisibility(paymentVisibility)
                           where paymentIds.Contains(payment.Id) && payment.InvoiceId.HasValue
                           join invoice in invoices on payment.InvoiceId equals invoice.InvoiceId
                           select new { PaymentId = payment.Id, InvoiceId = invoice.Id, invoice.Type })
            .ToDictionaryAsync(row => row.PaymentId, row => new ContractTerminationPaymentInvoiceDto(row.InvoiceId, row.Type.ToString()), ct);
        if (links.Count > 0)
            check.StandalonePayments = check.StandalonePayments.Select(payment => links.TryGetValue(payment.Id, out var invoice)
                ? payment with { ReferencedInvoice = invoice } : payment).ToList();
    }

    private async Task RestrictTerminationFinancialDetailsAsync(Contract contract, ContractTerminationCheckDto check,
        CancellationToken ct, bool includeReferencedInvoices = false)
    {
        var invoiceVisibility = await _db.ResolveDataVisibilityAsync(User, RolePermissionCatalog.Accounts, ct);
        if (invoiceVisibility is null)
        {
            check.Invoices = [];
        }
        else if (!invoiceVisibility.SeesAll && check.Invoices.Count > 0)
        {
            var payments = GetContractInvoicePayments(contract, includeDirectLegacyInvoices: true);
            var ids = payments.SelectMany(payment => payment.Invoice?.Payments.Select(related => related.Id) ?? [])
                .Concat(payments.Select(payment => payment.Id)).Distinct().ToArray();
            var visibleIds = await _db.Payments.AsNoTracking().ApplyPaymentVisibility(invoiceVisibility)
                .Where(payment => ids.Contains(payment.Id)).Select(payment => payment.Id).ToListAsync(ct);
            var visibleSet = visibleIds.ToHashSet();
            var readable = payments.Where(payment => visibleSet.Contains(payment.Id)
                    && (payment.Invoice?.Payments.All(related => visibleSet.Contains(related.Id)) ?? true))
                .Select(payment => payment.Id).ToHashSet();
            check.Invoices = check.Invoices.Where(invoice => readable.Contains(invoice.Id)).ToList();
        }

        if (check.Invoices.Count < check.InvoiceCount)
        {
            // Keep the contract-level requirement for financial terms without exposing unreadable balances.
            var visibleUnpaid = check.Invoices.Where(invoice => invoice.Outstanding > 0m).ToList();
            check.UnpaidInvoiceCount = visibleUnpaid.Count;
            check.UnpaidInvoiceAmount = visibleUnpaid.Sum(invoice => invoice.Outstanding);
        }

        var standalonePaymentCount = check.StandalonePayments.Count;
        if (standalonePaymentCount == 0) return;
        var paymentVisibility = await _db.ResolveDataVisibilityAsync(User, RolePermissionCatalog.Payments, ct);
        if (paymentVisibility is null)
        {
            check.StandalonePayments = [];
        }
        else if (!paymentVisibility.SeesAll)
        {
            var ids = check.StandalonePayments.Select(payment => payment.Id).ToArray();
            var visibleIds = await _db.Payments.AsNoTracking().ApplyPaymentVisibility(paymentVisibility)
                .Where(payment => ids.Contains(payment.Id)).Select(payment => payment.Id).ToListAsync(ct);
            var visibleSet = visibleIds.ToHashSet();
            check.StandalonePayments = check.StandalonePayments.Where(payment => visibleSet.Contains(payment.Id)).ToList();
        }
        check.HasRestrictedStandalonePayments = check.StandalonePayments.Count < standalonePaymentCount;
        if (includeReferencedInvoices && invoiceVisibility is not null && paymentVisibility is not null)
            await AddTerminationPaymentInvoiceLinksAsync(check, invoiceVisibility, paymentVisibility, ct);
    }

    private async Task CheckPriorTerminationCompensationAsync(Contract contract, ContractTerminationCheckDto check, CancellationToken ct)
    {
        // Expose only the need for reconciliation, and only to readers who can see the entire invoice set.
        if (check.Invoices.Count == 0 || check.Invoices.Count != check.InvoiceCount) return;
        var invoices = GetContractInvoicePayments(contract, includeDirectLegacyInvoices: true);
        var paymentIds = invoices.Select(invoice => invoice.Id).ToArray();
        var invoiceIds = invoices.Where(invoice => invoice.InvoiceId.HasValue)
            .Select(invoice => invoice.InvoiceId!.Value).Distinct().ToArray();
        check.RequiresSettlementReconciliation = await _db.ClientBalanceTransactions.AsNoTracking().AnyAsync(
            entry => entry.Type == ClientBalanceTransactionType.AdvanceFromCancelledInvoice
                && (entry.PaymentId.HasValue && paymentIds.Contains(entry.PaymentId.Value)
                    || entry.InvoiceId.HasValue && invoiceIds.Contains(entry.InvoiceId.Value)), ct)
            || await _db.MoneyOperations.AsNoTracking().AnyAsync(operation => operation.LinkedInvoiceId.HasValue
                && invoiceIds.Contains(operation.LinkedInvoiceId.Value)
                && operation.Direction == MoneyOperationDirection.Expense
                && operation.MatchComment == ClientBalanceService.CancelledInvoiceRefundComment, ct);
    }

    private static bool CanCalculateTerminationSettlement(ContractTerminationCheckDto check)
        => check.Invoices.Count > 0 && check.Invoices.Count == check.InvoiceCount && !check.HasStandalonePayments && !check.HasStandaloneOutstanding
            && !check.RequiresSettlementReconciliation
            && check.Invoices.All(invoice => invoice.Direction == nameof(PaymentType.Income) && invoice.OwnershipConfirmed);

    private static string BuildTerminationFinancialReviewVersion(Contract contract, ContractTerminationCheckDto check)
        // Hash the same projected rows and flags the employee could review in the dialog.
        => Convert.ToHexString(SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(new
        {
            contract.Id,
            contract.Status,
            contract.UpdatedAt,
            check.InvoiceCount,
            check.HasUnpaidInvoices,
            check.Invoices,
            check.HasStandalonePayments,
            check.HasStandaloneOutstanding,
            check.HasRestrictedStandalonePayments,
            check.StandalonePayments,
            check.RequiresSettlementReconciliation,
        })));

    private static string BuildTerminationSettlementVersion(Contract contract, ContractTerminationCheckDto check)
        => Convert.ToHexString(SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(new
        {
            contract.Id,
            contract.Status,
            contract.UpdatedAt,
            check.Invoices,
        })));

    [HttpPost("{id:int}/mark-concluded")]
    public async Task<ActionResult<ContractDto>> MarkConcluded(int id, CancellationToken ct)
    {
        var contract = await LoadEditableContractAsync(id, ct);
        if (contract is null) return NotFound();
        if (await RequireSectionPermissionAsync(RolePermissionCatalog.Contracts, permission => permission.CanEdit, ct) is { } forbidden)
        {
            return forbidden;
        }

        var originalStatus = contract.Status;
        var originalValidUntil = contract.ValidUntil;
        var originalAmount = contract.Amount;
        var now = DateTime.UtcNow;
        contract.Status = ContractStatus.Concluded;
        contract.SentForSigningAt ??= now;
        contract.ConcludedAt ??= now;
        contract.UpdatedAt = now;
        await _db.SaveChangesAsync(ct);

        var updatedContract = await BuildContractDetailQuery().FirstAsync(c => c.Id == contract.Id, ct);
        await NotifyContractChangedAsync(
            updatedContract,
            BuildContractChangeLabels(originalStatus, updatedContract.Status, originalValidUntil, updatedContract.ValidUntil, originalAmount, updatedContract.Amount),
            ct);
        var dto = MapToDto(updatedContract);
        return Ok(dto);
    }

    [HttpPost("{id:int}/mark-not-signed")]
    public async Task<ActionResult<ContractDto>> MarkNotSigned(int id, CancellationToken ct)
    {
        var contract = await LoadEditableContractAsync(id, ct);
        if (contract is null) return NotFound();
        if (await RequireSectionPermissionAsync(RolePermissionCatalog.Contracts, permission => permission.CanEdit, ct) is { } forbidden)
        {
            return forbidden;
        }

        var originalStatus = contract.Status;
        var originalValidUntil = contract.ValidUntil;
        var originalAmount = contract.Amount;
        contract.Status = ContractStatus.NotSigned;
        contract.SentForSigningAt = null;
        contract.ConcludedAt = null;
        contract.UpdatedAt = DateTime.UtcNow;
        await _db.SaveChangesAsync(ct);

        var updatedContract = await BuildContractDetailQuery().FirstAsync(c => c.Id == contract.Id, ct);
        await NotifyContractChangedAsync(
            updatedContract,
            BuildContractChangeLabels(originalStatus, updatedContract.Status, originalValidUntil, updatedContract.ValidUntil, originalAmount, updatedContract.Amount),
            ct);
        var dto = MapToDto(updatedContract);
        return Ok(dto);
    }

    [HttpPost("{id:int}/status")]
    public async Task<ActionResult<ContractDto>> UpdateStatus(int id, [FromBody] UpdateNamedStatusRequest request, CancellationToken ct)
    {
        if (!ModelState.IsValid) return ValidationProblem(ModelState);

        var status = NormalizeContractStatusOrNull(request.Status);
        if (status is null)
        {
            return ValidationError(nameof(request.Status), "Unknown contract status.");
        }

        if (status != ContractStatus.Terminated)
            return await UpdateStatusCoreAsync(id, status, request.Reason, null, ct);

        var visibility = await ResolveContractsVisibilityAsync(ct);
        if (visibility is null) return MissingContractsVisibilityResult();
        if (await RequireSectionPermissionAsync(RolePermissionCatalog.Contracts, permission => permission.CanEdit, ct) is { } forbidden)
            return forbidden;
        if (!await _db.Contracts.AsNoTracking().ApplyContractVisibility(visibility).AnyAsync(contract => contract.Id == id, ct))
            return NotFound();

        return await FinancialSourceLease.RunAsync<ContractDto>(_db, async lease =>
        {
            await lease.AcquireContractAsync(id, null, ct);
            return await UpdateStatusCoreAsync(id, status, request.Reason, lease, ct);
        }, ct);
    }

    private async Task<ActionResult<ContractDto>> UpdateStatusCoreAsync(int id, string status, string? requestedReason,
        FinancialSourceLease? lease, CancellationToken ct)
    {
        var contract = await LoadEditableContractDetailAsync(id, ct);
        if (contract is null) return NotFound();
        if (await RequireSectionPermissionAsync(RolePermissionCatalog.Contracts, permission => permission.CanEdit, ct) is { } forbidden)
        {
            return forbidden;
        }

        var originalStatus = contract.Status;
        var originalValidUntil = contract.ValidUntil;
        var originalAmount = contract.Amount;
        var statusChanged = !string.Equals(contract.Status, status, StringComparison.OrdinalIgnoreCase);
        if (status == ContractStatus.Terminated)
        {
            if (!statusChanged) return Ok(MapToDto(contract));
            if (string.Equals(contract.Status, ContractStatus.Cancelled, StringComparison.OrdinalIgnoreCase))
                return BadRequest("Аннулированный договор нельзя расторгнуть.");

            var check = BuildTerminationCheck(contract);
            if (check.InvoiceCount > 0 || check.HasStandaloneOutstanding || check.HasStandalonePayments)
                return BadRequest(UseContractTerminationAction);
        }

        var reason = Normalize(requestedReason);
        if (statusChanged)
        {
            var reasonError = await ValidateFinancialActionReasonAsync(reason, "изменения статуса договора", ct);
            if (reasonError is not null)
            {
                return reasonError;
            }

            ApplyAuditReason(reason);
        }

        var now = DateTime.UtcNow;
        contract.Status = status;
        contract.UpdatedAt = now;

        switch (status)
        {
            case ContractStatus.Draft:
            case ContractStatus.NotSigned:
            case ContractStatus.RequiresClientSignature:
            case ContractStatus.OnApproval:
            case ContractStatus.Approved:
            case ContractStatus.ApprovalRejected:
            case ContractStatus.NeedsCorrection:
                contract.SentForSigningAt = null;
                contract.ConcludedAt = null;
                contract.TerminationDate = null;
                contract.TerminationReason = null;
                contract.TerminationTerms = null;
                contract.TerminationFinancialTerms = null;
                contract.CancelledAt = null;
                contract.CancelledReason = null;
                break;
            case ContractStatus.OnSigning:
                contract.SentForSigningAt ??= now;
                contract.ConcludedAt = null;
                contract.TerminationDate = null;
                contract.TerminationReason = null;
                contract.TerminationTerms = null;
                contract.TerminationFinancialTerms = null;
                contract.CancelledAt = null;
                contract.CancelledReason = null;
                break;
            case ContractStatus.Concluded:
                contract.SentForSigningAt ??= now;
                contract.ConcludedAt ??= now;
                contract.TerminationDate = null;
                contract.TerminationReason = null;
                contract.TerminationTerms = null;
                contract.TerminationFinancialTerms = null;
                contract.CancelledAt = null;
                contract.CancelledReason = null;
                break;
            case ContractStatus.Terminated:
                contract.TerminationDate ??= ContractDomainService.NormalizeLocalDate(now);
                contract.TerminationTerms ??= "Быстрая смена статуса";
                contract.CancelledAt = null;
                contract.CancelledReason = null;
                break;
            case ContractStatus.Cancelled:
                contract.CancelledAt ??= ContractDomainService.NormalizeLocalDate(now);
                contract.CancelledReason ??= reason ?? "Быстрая смена статуса";
                contract.TerminationDate = null;
                contract.TerminationReason = null;
                contract.TerminationTerms = null;
                contract.TerminationFinancialTerms = null;
                break;
        }

        await _db.SaveChangesAsync(ct);
        if (lease is not null) await lease.CommitAsync(ct);

        var updatedContract = await BuildContractDetailQuery().FirstAsync(c => c.Id == contract.Id, ct);
        if (statusChanged)
        {
            await NotifyContractChangedAsync(
                updatedContract,
                BuildContractChangeLabels(originalStatus, updatedContract.Status, originalValidUntil, updatedContract.ValidUntil, originalAmount, updatedContract.Amount),
                ct);
        }

        var dto = MapToDto(updatedContract);
        return Ok(dto);
    }

    [HttpPost("{id:int}/terminate")]
    public async Task<ActionResult<ContractDto>> Terminate(int id, [FromBody] TerminateContractRequest request, CancellationToken ct)
    {
        if (!ModelState.IsValid) return ValidationProblem(ModelState);
        if (request.TerminationDate == default) return ValidationError(nameof(request.TerminationDate), "Дата расторжения обязательна.");
        if (request.OverpaymentToOffset.HasValue && !request.AgreedAmount.HasValue)
            return ValidationError(nameof(request.OverpaymentToOffset), "Для зачёта укажите согласованную итоговую сумму.");

        var terms = Normalize(request.Terms);
        if (terms is null) return ValidationError(nameof(request.Terms), "Условия расторжения обязательны.");
        var terminationReason = Normalize(request.Reason);
        var reasonError = await ValidateFinancialActionReasonAsync(terminationReason, "расторжения договора", ct);
        if (reasonError is not null)
        {
            return reasonError;
        }

        var visibility = await ResolveContractsVisibilityAsync(ct);
        if (visibility is null) return MissingContractsVisibilityResult();
        if (await RequireSectionPermissionAsync(RolePermissionCatalog.Contracts, permission => permission.CanEdit, ct) is { } forbidden)
            return forbidden;
        if (!await _db.Contracts.AsNoTracking().ApplyContractVisibility(visibility).AnyAsync(contract => contract.Id == id, ct))
            return NotFound();
        return await FinancialSourceLease.RunAsync<ContractDto>(_db, async lease =>
        {
            await lease.AcquireContractAsync(id, null, ct);
            return await TerminateCoreAsync(id, request, terms, terminationReason, lease, ct);
        }, ct);
    }

    private async Task<ActionResult<ContractDto>> TerminateCoreAsync(int id, TerminateContractRequest request,
        string terms, string? terminationReason, FinancialSourceLease lease, CancellationToken ct)
    {
        var contract = await LoadEditableContractDetailAsync(id, ct);
        if (contract is null) return NotFound();
        if (await RequireSectionPermissionAsync(RolePermissionCatalog.Contracts, permission => permission.CanEdit, ct) is { } forbidden)
        {
            return forbidden;
        }
        if (string.Equals(contract.Status, ContractStatus.Cancelled, StringComparison.OrdinalIgnoreCase))
        {
            return BadRequest("Аннулированный договор нельзя расторгнуть.");
        }
        if (string.Equals(contract.Status, ContractStatus.Terminated, StringComparison.OrdinalIgnoreCase))
            return Conflict("Договор уже расторгнут. Откройте сохранённые условия в карточке договора.");

        var terminationCheck = BuildTerminationCheck(contract);
        var financialTerms = Normalize(request.FinancialTerms);
        if (request.AgreedAmount.HasValue || financialTerms is null || request.FinancialReviewVersion is not null)
        {
            await RestrictTerminationFinancialDetailsAsync(contract, terminationCheck, ct,
                includeReferencedInvoices: request.FinancialReviewVersion is not null);
            await CheckPriorTerminationCompensationAsync(contract, terminationCheck, ct);
        }
        if (request.FinancialReviewVersion is not null
            && !string.Equals(request.FinancialReviewVersion, BuildTerminationFinancialReviewVersion(contract, terminationCheck), StringComparison.Ordinal))
            return Conflict("Счета или платежи изменились. Проверьте текущие расчёты и подтвердите расторжение повторно.");

        if (terminationCheck.RequiresSettlementReconciliation)
        {
            const string reconcileMessage = "По счетам уже оформлялся возврат или перенос оплаты в аванс. Сверьте проведённые операции и укажите финансовые условия вручную.";
            if (request.AgreedAmount.HasValue) return Conflict(reconcileMessage);
            if (financialTerms is null) return BadRequest(reconcileMessage);
        }
        if (request.AgreedAmount is decimal agreedAmount)
        {
            if (agreedAmount < 0m || agreedAmount > 9_999_999_999_999m || decimal.Round(agreedAmount, 2) != agreedAmount)
                return BadRequest("Укажите неотрицательную итоговую сумму с точностью до копеек.");
            if (!CanCalculateTerminationSettlement(terminationCheck)
                || !string.Equals(request.SettlementVersion, BuildTerminationSettlementVersion(contract, terminationCheck), StringComparison.Ordinal))
                return Conflict("Данные для расчёта изменились. Проверьте счета и подтвердите расторжение повторно.");

            var paid = terminationCheck.Invoices.Sum(invoice => invoice.Paid);
            var currentDebt = terminationCheck.Invoices.Sum(invoice => invoice.Outstanding);
            var cancelledDebt = terminationCheck.Invoices.Sum(invoice => invoice.CancelledOutstanding);
            var delta = agreedAmount - paid;
            var offset = request.OverpaymentToOffset ?? 0m;
            if (request.OverpaymentToOffset.HasValue && (delta >= 0m || offset < 0m || offset > -delta || decimal.Round(offset, 2) != offset))
                return ValidationError(nameof(request.OverpaymentToOffset), "Сумма зачёта должна быть в пределах переплаты с точностью до копеек.");
            var remainingDebt = Math.Max(0m, delta);
            var debtToCancel = Math.Max(0m, currentDebt - remainingDebt);
            var additionalDebt = Math.Max(0m, remainingDebt - currentDebt);
            var culture = CultureInfo.GetCultureInfo("ru-RU");
            string Money(decimal amount) => $"{amount.ToString("N2", culture)} ₽";
            var outcome = offset > 0m
                ? offset == -delta ? $"К зачёту: {Money(offset)}." : $"К возврату: {Money(-delta - offset)}. К зачёту: {Money(offset)}."
                : delta > 0m ? $"К доплате: {Money(delta)}."
                : delta < 0m ? $"К возврату: {Money(-delta)}."
                : "Доплата и возврат не требуются.";
            var settlement = $"Согласованная сумма: {Money(agreedAmount)}. Учтено оплат: {Money(paid)}. {outcome}";
            if (cancelledDebt > 0m)
                settlement += $" По счетам уже отменено неоплаченных остатков: {Money(cancelledDebt)}.";
            if (debtToCancel > 0m)
                settlement += $" По соглашению подлежит отмене часть текущего долга: {Money(debtToCancel)}.";
            if (additionalDebt > 0m)
                settlement += $" Сумма к доплате сверх текущего долга по счетам: {Money(additionalDebt)}.";
            financialTerms = financialTerms is null ? settlement : $"{settlement}\n{financialTerms}";
            if (financialTerms.Length > 2000)
                return BadRequest("Сократите финансовые условия, чтобы сохранить их вместе с расчётом.");
        }
        if (terminationCheck.HasUnpaidInvoices && financialTerms is null)
        {
            if (terminationCheck.Invoices.Count < terminationCheck.InvoiceCount)
                return BadRequest("Сверка счетов неполная. Уточните остаток у сотрудника с доступом и заполните финансовые условия расторжения.");

            return BadRequest($"По договору есть неоплаченные счета: {terminationCheck.UnpaidInvoiceCount} шт. на сумму {terminationCheck.UnpaidInvoiceAmount:N2}. Заполните финансовые условия расторжения.");
        }
        if (terminationCheck.HasStandaloneOutstanding && financialTerms is null)
            return BadRequest("По договору есть неоплаченные платежи вне счетов. Заполните финансовые условия расторжения.");

        var originalStatus = contract.Status;
        var originalValidUntil = contract.ValidUntil;
        var originalAmount = contract.Amount;
        contract.Status = ContractStatus.Terminated;
        contract.TerminationDate = ContractDomainService.NormalizeLocalDate(request.TerminationDate);
        contract.TerminationReason = terminationReason;
        contract.TerminationTerms = terms;
        contract.TerminationFinancialTerms = financialTerms;
        contract.UpdatedAt = DateTime.UtcNow;
        ApplyAuditReason(terminationReason);

        await _db.SaveChangesAsync(ct);
        await lease.CommitAsync(ct);
        await SendContractTerminationNotificationAsync(contract, ct);

        var updatedContract = await BuildContractDetailQuery().FirstAsync(c => c.Id == contract.Id, ct);
        await NotifyContractChangedAsync(
            updatedContract,
            BuildContractChangeLabels(originalStatus, updatedContract.Status, originalValidUntil, updatedContract.ValidUntil, originalAmount, updatedContract.Amount),
            ct);
        var dto = MapToDto(updatedContract);
        return Ok(dto);
    }

    [HttpPost("{id:int}/cancel")]
    public async Task<ActionResult<ContractDto>> Cancel(int id, [FromBody] CancelContractRequest request, CancellationToken ct)
    {
        if (!ModelState.IsValid) return ValidationProblem(ModelState);
        var reason = Normalize(request.Reason);
        if (reason is null) return ValidationError(nameof(request.Reason), "Причина аннулирования обязательна.");
        ApplyAuditReason(reason);

        var initialVisibility = await ResolveContractsVisibilityAsync(ct);
        if (initialVisibility is null) return MissingContractsVisibilityResult();
        if (await RequireSectionPermissionAsync(RolePermissionCatalog.Contracts, permission => permission.CanEdit, ct) is { } initialForbidden)
            return initialForbidden;
        if (!await _db.Contracts.AsNoTracking().ApplyContractVisibility(initialVisibility).AnyAsync(contract => contract.Id == id, ct))
            return NotFound();

        return await FinancialSourceLease.RunAsync<ContractDto>(_db, async lease =>
        {
            await lease.AcquireContractAsync(id, null, ct);

            var contract = await LoadEditableContractDetailAsync(id, ct);
            if (contract is null) return NotFound();
            if (await RequireSectionPermissionAsync(RolePermissionCatalog.Contracts, permission => permission.CanEdit, ct) is { } forbidden)
            {
                return forbidden;
            }
            if (!string.Equals(contract.Status, ContractStatus.Draft, StringComparison.OrdinalIgnoreCase)
                && !string.Equals(contract.Status, ContractStatus.NotSigned, StringComparison.OrdinalIgnoreCase)
                && !string.Equals(contract.Status, ContractStatus.RequiresClientSignature, StringComparison.OrdinalIgnoreCase)
                && !string.Equals(contract.Status, ContractStatus.OnApproval, StringComparison.OrdinalIgnoreCase)
                && !string.Equals(contract.Status, ContractStatus.Approved, StringComparison.OrdinalIgnoreCase)
                && !string.Equals(contract.Status, ContractStatus.ApprovalRejected, StringComparison.OrdinalIgnoreCase)
                && !string.Equals(contract.Status, ContractStatus.NeedsCorrection, StringComparison.OrdinalIgnoreCase)
                && !string.Equals(contract.Status, ContractStatus.OnSigning, StringComparison.OrdinalIgnoreCase))
            {
                return BadRequest("Аннулирование доступно только для черновиков и договоров на подписании.");
            }

            var originalStatus = contract.Status;
            var originalValidUntil = contract.ValidUntil;
            var originalAmount = contract.Amount;
            var now = DateTime.UtcNow;
            var contractTimeZone = await ResolveContractTimeZoneAsync(ct);
            contract.Status = ContractStatus.Cancelled;
            contract.CancelledAt ??= ContractDomainService.NormalizeLocalDate(now);
            contract.CancelledReason = reason;
            contract.UpdatedAt = now;
            ApplyContractCancellationSideEffects(contract, reason, now, contractTimeZone);

            await _db.SaveChangesAsync(ct);
            await lease.CommitAsync(ct);

            var updatedContract = await BuildContractDetailQuery().FirstAsync(c => c.Id == contract.Id, ct);
            await NotifyContractChangedAsync(
                updatedContract,
                BuildContractChangeLabels(originalStatus, updatedContract.Status, originalValidUntil, updatedContract.ValidUntil, originalAmount, updatedContract.Amount),
                ct);
            var dto = MapToDto(updatedContract);
            return Ok(dto);
        }, ct);
    }

    [HttpGet("numbering-settings")]
    public async Task<ActionResult<ContractNumberingSettingsDto>> GetNumberingSettings(CancellationToken ct)
        => Ok(await GetContractNumberingSettingsAsync(ct));

    [HttpPut("numbering-settings")]
    public async Task<ActionResult<ContractNumberingSettingsDto>> UpsertNumberingSettings([FromBody] ContractNumberingSettingsRequest request, CancellationToken ct)
    {
        if (!await IsDatabaseAdminAsync(ct)) return Forbid();
        if (request.StartNumber < 1) return BadRequest("Стартовый номер договора должен быть больше 0.");
        var template = NormalizeContractTemplate(request.Template);
        if (!TryExtractSequenceToken(template, out _)) return BadRequest("Шаблон номера договора должен содержать один маркер номера: {N}, {NN}, {NNN} или {NNNN}.");
        var allocationStrategy = ParseContractAllocationStrategy(request.AllocationStrategy);
        var now = DateTime.UtcNow;
        await UpsertSystemSettingAsync(ContractNumberStartSettingKey, request.StartNumber.ToString(CultureInfo.InvariantCulture), now, ct);
        await UpsertSystemSettingAsync(ContractNumberStrategySettingKey, allocationStrategy, now, ct);
        await UpsertSystemSettingAsync(ContractNumberTemplateSettingKey, template, now, ct);
        await _db.SaveChangesAsync(ct);
        return Ok(await GetContractNumberingSettingsAsync(ct));
    }

    [HttpGet("rules-settings")]
    public async Task<ActionResult<ContractRulesSettingsDto>> GetRulesSettings(CancellationToken ct)
        => Ok(await GetContractRulesSettingsAsync(ct));

    [HttpPut("rules-settings")]
    public async Task<ActionResult<ContractRulesSettingsDto>> UpsertRulesSettings([FromBody] ContractRulesSettingsRequest request, CancellationToken ct)
    {
        if (!await IsDatabaseAdminAsync(ct)) return Forbid();
        if (!request.AutoGenerateWhenEmpty && !request.AllowManualNumberEdit) return BadRequest("Нужно оставить хотя бы один способ заполнения номера договора: автогенерацию или ручной ввод.");
        var now = DateTime.UtcNow;
        await UpsertSystemSettingAsync(ContractAutoGenerateNumberSettingKey, request.AutoGenerateWhenEmpty.ToString().ToLowerInvariant(), now, ct);
        await UpsertSystemSettingAsync(ContractAllowManualNumberEditSettingKey, request.AllowManualNumberEdit.ToString().ToLowerInvariant(), now, ct);
        await _db.SaveChangesAsync(ct);
        return Ok(await GetContractRulesSettingsAsync(ct));
    }

    [HttpGet("next-number")]
    public async Task<ActionResult<NextContractNumberDto>> GetNextNumber([FromQuery] DateTime date, [FromQuery] int? excludeId, CancellationToken ct)
    {
        if (date == default) return ValidationError("date", "Дата договора обязательна.");
        var numbering = await GetContractNumberingSettingsAsync(ct);
        var rules = await GetContractRulesSettingsAsync(ct);
        var number = await GenerateNextContractNumberAsync(ContractDomainService.NormalizeLocalDate(date), excludeId, ct, numbering);
        return Ok(new NextContractNumberDto
        {
            Number = number ?? string.Empty,
            AutomaticNumberUnavailable = rules.AutoGenerateWhenEmpty && number is null,
            StartNumber = numbering.StartNumber,
            AllocationStrategy = numbering.AllocationStrategy,
            Template = numbering.Template,
            AutoGenerateWhenEmpty = rules.AutoGenerateWhenEmpty,
            AllowManualNumberEdit = rules.AllowManualNumberEdit,
        });
    }
    [HttpPost]
    public async Task<ActionResult<ContractDto>> Create([FromBody] UpsertContractRequest request, CancellationToken ct)
    {
        if (await RequireSectionPermissionAsync(RolePermissionCatalog.Contracts, permission => permission.CanCreate, ct) is { } forbidden)
        {
            return forbidden;
        }

        if (!ModelState.IsValid) return ValidationProblem(ModelState);
        var requestId = request.CreateRequestId;
        int? actorId = null;
        string? payloadIdentity = null;
        if (requestId is { } creationId)
        {
            if (creationId == Guid.Empty) return BadRequest("Некорректный идентификатор создания договора.");
            actorId = User.GetUserId();
            if (actorId is not > 0) return Unauthorized();
            payloadIdentity = Convert.ToHexString(SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(request)));
            if (await ReplayContractCreateAsync(actorId.Value, creationId, payloadIdentity, ct) is { } replay)
                return replay;
        }

        return await FinancialSourceLease.RunAsync<ContractDto>(_db, async lease =>
        {
            await lease.AcquireContractAsync(null, request, ct);
            if (await RequireSectionPermissionAsync(RolePermissionCatalog.Contracts, permission => permission.CanCreate, ct) is { } changedPermission)
                return changedPermission;

            await new GeneratedFinancialClaims(_db).LockNumberScopeAsync(GeneratedFinancialDocumentKind.Contract, ct);
            if (requestId is { } lockedRequestId && actorId is { } lockedActorId && payloadIdentity is not null
                && await ReplayContractCreateAsync(lockedActorId, lockedRequestId, payloadIdentity, ct) is { } committed)
                return committed;

            var rules = await GetContractRulesSettingsAsync(ct);
            var missingCreate = await _formRequirements.GetMissingFieldsAsync("contracts", request, ct);
            if (rules.AutoGenerateWhenEmpty)
                missingCreate.RemoveAll(field => string.Equals(field, nameof(request.Number), StringComparison.OrdinalIgnoreCase));
            if (missingCreate.Count > 0)
                return BadRequest(new { message = "Не заполнены обязательные поля", missingFields = missingCreate });
            var normalized = await ValidateAndNormalizePayload(request, null, ct, rules);
            if (normalized.Error is not null) return normalized.Error;
            if (request.CounterpartyRole is not (null or "Client" or "Supplier"))
                return ValidationError(nameof(request.CounterpartyRole), "Выберите роль контрагента.");
            var status = NormalizeContractStatusOrNull(request.Status) ?? ContractStatus.Draft;
            if (!string.IsNullOrWhiteSpace(request.Status) && !ContractStatus.IsValid(request.Status))
            {
                return ValidationError(nameof(request.Status), "Unknown contract status.");
            }

            var contract = new Contract
            {
                SellerCompanyId = request.SellerCompanyId,
                SellerBranchId = request.SellerBranchId,
                Number = normalized.Number!,
                Title = Normalize(request.Title),
                Description = Normalize(request.Description),
                BillingMode = normalized.BillingMode!,
                CounterpartyRole = request.CounterpartyRole,
                Status = status,
                IsOpenEnded = normalized.IsOpenEnded,
                Amount = normalized.Amount,
                Date = ContractDomainService.NormalizeLocalDate(request.Date),
                StartDate = ContractDomainService.NormalizeLocalDate(request.StartDate),
                ValidUntil = normalized.ValidUntil,
                TerminationDate = ContractDomainService.NormalizeLocalDate(request.TerminationDate),
                TerminationReason = Normalize(request.TerminationReason),
                TerminationTerms = Normalize(request.TerminationTerms),
                TerminationFinancialTerms = Normalize(request.TerminationFinancialTerms),
                CancelledAt = ContractDomainService.NormalizeLocalDate(request.CancelledAt),
                CancelledReason = Normalize(request.CancelledReason),
                CreatedAt = DateTime.UtcNow,
            };

            await _documentSeller.InitializeForCreationAsync(contract, await LoadMainCompanyAsync(ct), ct);
            ApplyLinks(contract, normalized.Clients, normalized.LegalEntities, normalized.ActIds, normalized.InvoiceIds, normalized.PaymentIds);
            _db.Contracts.Add(contract);
            await _db.SaveChangesAsync(ct);
            await AssignCanonicalContractLinks(contract, normalized.InvoiceIds, normalized.PaymentIds, ct);
            if (requestId is { } savedRequestId && actorId is { } savedActorId && payloadIdentity is not null)
            {
                _db.ContractCreateReceipts.Add(new ContractCreateReceipt
                {
                    ActorUserId = savedActorId,
                    RequestId = savedRequestId,
                    ContractId = contract.Id,
                    PayloadIdentity = payloadIdentity,
                });
            }
            await _db.SaveChangesAsync(ct);
            await lease.CommitAsync(ct);
            _db.ChangeTracker.Clear();
            var createdContract = await BuildContractDetailQuery().FirstAsync(c => c.Id == contract.Id, ct);
            await NotifyContractCreatedAsync(createdContract, ct);
            var dto = MapToDto(createdContract);
            return Created($"/api/contracts/{dto.Id}", dto);
        }, ct);
    }

    [HttpGet("creation-result/{requestId:guid}")]
    public async Task<ActionResult<ContractDto>> GetCreationResult(Guid requestId, CancellationToken ct)
    {
        Response.Headers.CacheControl = "no-store";
        var actorId = User.GetUserId();
        if (actorId is not > 0) return Unauthorized();
        if (await ResolveContractsVisibilityAsync(ct) is null) return MissingContractsVisibilityResult();

        var receipt = await FindContractCreateReceiptAsync(actorId.Value, requestId, ct);
        if (receipt is null) return NoContent();
        return await GetById(receipt.ContractId, ct);
    }

    private Task<ContractCreateReceipt?> FindContractCreateReceiptAsync(int actorId, Guid requestId, CancellationToken ct)
        => _db.ContractCreateReceipts.AsNoTracking().SingleOrDefaultAsync(
            receipt => receipt.ActorUserId == actorId && receipt.RequestId == requestId, ct);

    private async Task<ActionResult<ContractDto>?> ReplayContractCreateAsync(int actorId, Guid requestId, string payloadIdentity, CancellationToken ct)
    {
        var receipt = await FindContractCreateReceiptAsync(actorId, requestId, ct);
        if (receipt is null) return null;
        if (!string.Equals(receipt.PayloadIdentity, payloadIdentity, StringComparison.Ordinal))
            return Conflict("Этот запрос уже создал договор. Откройте сохранённый договор или повторите сохранение с исходными данными.");
        return await GetById(receipt.ContractId, ct);
    }

    [HttpPut("{id:int}")]
    public async Task<ActionResult<ContractDto>> Update(int id, [FromBody] UpsertContractRequest request, CancellationToken ct)
    {
        if (request.CreateRequestId.HasValue)
            return BadRequest("Идентификатор создания нельзя использовать при изменении договора.");
        var missingUpdate = await _formRequirements.GetMissingFieldsAsync("contracts", request, ct);
        if (missingUpdate.Count > 0) return BadRequest(new { message = "Не заполнены обязательные поля", missingFields = missingUpdate });
        if (!ModelState.IsValid) return ValidationProblem(ModelState);
        if (string.IsNullOrWhiteSpace(request.Number))
            return ValidationError(nameof(request.Number), "Номер договора обязателен.");

        var visibility = await ResolveContractsVisibilityAsync(ct);
        if (visibility is null)
        {
            return MissingContractsVisibilityResult();
        }
        if (await RequireSectionPermissionAsync(RolePermissionCatalog.Contracts, permission => permission.CanEdit, ct) is { } forbidden)
        {
            return forbidden;
        }

        if (!await _db.Contracts.AsNoTracking().ApplyContractVisibility(visibility).AnyAsync(contract => contract.Id == id, ct))
            return NotFound();

        return await FinancialSourceLease.RunAsync<ContractDto>(_db, async lease =>
        {
            await lease.AcquireContractAsync(id, request, ct);
            visibility = await ResolveContractsVisibilityAsync(ct);
            if (visibility is null) return MissingContractsVisibilityResult();
            if (await RequireSectionPermissionAsync(RolePermissionCatalog.Contracts, permission => permission.CanEdit, ct) is { } changedPermission)
                return changedPermission;

            var contract = await _db.Contracts
                .ApplyContractVisibility(visibility)
                .Include(c => c.ClientContracts).Include(c => c.LegalEntityContracts)
                .Include(c => c.ContractActs).Include(c => c.ContractInvoices).Include(c => c.ContractPayments)
                .FirstOrDefaultAsync(c => c.Id == id, ct);
            if (contract is null) return NotFound();

            await new GeneratedFinancialClaims(_db).LockNumberScopeAsync(GeneratedFinancialDocumentKind.Contract, ct);
            var originalStatus = contract.Status;
            var originalValidUntil = contract.ValidUntil;
            var originalAmount = contract.Amount;
            var normalized = await ValidateAndNormalizePayload(request, id, ct);
            if (normalized.Error is not null) return normalized.Error;
            if (request.CounterpartyRole is not (null or "Client" or "Supplier"))
                return ValidationError(nameof(request.CounterpartyRole), "Выберите роль контрагента.");
            var status = NormalizeContractStatusOrNull(request.Status) ?? contract.Status;
            if (!string.IsNullOrWhiteSpace(request.Status) && !ContractStatus.IsValid(request.Status))
            {
                return ValidationError(nameof(request.Status), "Unknown contract status.");
            }

            if (status == ContractStatus.Terminated && !string.Equals(originalStatus, ContractStatus.Terminated, StringComparison.OrdinalIgnoreCase))
                return BadRequest(UseContractTerminationAction);

            contract.Number = normalized.Number!;
            contract.Title = Normalize(request.Title);
            contract.Description = Normalize(request.Description);
            contract.BillingMode = normalized.BillingMode!;
            if (request.CounterpartyRoleSpecified) contract.CounterpartyRole = request.CounterpartyRole;
            contract.Status = status;
            contract.IsOpenEnded = normalized.IsOpenEnded;
            contract.Amount = normalized.Amount;
            contract.Date = ContractDomainService.NormalizeLocalDate(request.Date);
            contract.StartDate = ContractDomainService.NormalizeLocalDate(request.StartDate);
            contract.ValidUntil = normalized.ValidUntil;
            contract.TerminationDate = ContractDomainService.NormalizeLocalDate(request.TerminationDate);
            contract.TerminationReason = Normalize(request.TerminationReason);
            contract.TerminationTerms = Normalize(request.TerminationTerms);
            contract.TerminationFinancialTerms = Normalize(request.TerminationFinancialTerms);
            contract.CancelledAt = ContractDomainService.NormalizeLocalDate(request.CancelledAt);
            contract.CancelledReason = Normalize(request.CancelledReason);
            contract.UpdatedAt = DateTime.UtcNow;

            SyncClientLinks(contract, normalized.Clients);
            SyncLegalEntityLinks(contract, normalized.LegalEntities);
            SyncLinks(contract.ContractActs, normalized.ActIds, id, actId => new ContractAct { ContractId = id, ActId = actId }, (l, v) => l.ActId == v);
            SyncLinks(contract.ContractInvoices, normalized.InvoiceIds, id, invoiceId => new ContractInvoice { ContractId = id, InvoiceId = invoiceId }, (l, v) => l.InvoiceId == v);
            SyncLinks(contract.ContractPayments, normalized.PaymentIds, id, paymentId => new ContractPayment { ContractId = id, PaymentId = paymentId }, (l, v) => l.PaymentId == v);
            await AssignCanonicalContractLinks(contract, normalized.InvoiceIds, normalized.PaymentIds, ct);
            await _db.SaveChangesAsync(ct);
            await lease.CommitAsync(ct);
            _db.ChangeTracker.Clear();
            var updatedContract = await BuildContractDetailQuery().FirstAsync(c => c.Id == contract.Id, ct);
            await NotifyContractChangedAsync(
                updatedContract,
                BuildContractChangeLabels(originalStatus, updatedContract.Status, originalValidUntil, updatedContract.ValidUntil, originalAmount, updatedContract.Amount),
                ct);
            var dto = MapToDto(updatedContract);
            return Ok(dto);
        }, ct);
    }

    [HttpDelete("{id:int}")]
    public async Task<IActionResult> Delete(int id, CancellationToken ct)
    {
        var contract = await LoadEditableContractAsync(id, ct);
        if (contract is null) return NotFound();
        if (await RequireSectionPermissionAsync(RolePermissionCatalog.Contracts, permission => permission.CanDelete, ct) is { } forbidden)
        {
            return forbidden;
        }
        _db.Contracts.Remove(contract);
        await _db.SaveChangesAsync(ct);
        return NoContent();
    }

    private IQueryable<Contract> BuildContractsQuery() => _db.Contracts.AsNoTracking()
        .Include(c => c.ClientContracts).ThenInclude(cc => cc.Client)
        .Include(c => c.LegalEntityContracts).ThenInclude(link => link.LegalEntity)
        .Include(c => c.ContractActs).Include(c => c.ContractInvoices).Include(c => c.ContractPayments);

    private IQueryable<Contract> BuildContractsListCountQuery(DataVisibilityAccess? visibility = null)
    {
        var query = _db.Contracts.AsNoTracking();
        return visibility is null ? query : query.ApplyContractVisibility(visibility);
    }

    private static readonly Expression<Func<Contract, ContractDto>> MapToDtoExpression = contract => new ContractDto
    {
        Id = contract.Id,
        SellerCompanyId = contract.SellerCompanyId,
        SellerBranchId = contract.SellerBranchId,
        SellerFrozen = contract.SellerSnapshotJson != null,
        Number = contract.Number,
        Title = contract.Title,
        Description = contract.Description,
        BillingMode = contract.BillingMode,
        CounterpartyRole = contract.CounterpartyRole,
        Status = contract.Status,
        SentForSigningAt = ContractDomainService.NormalizeUtcInstant(contract.SentForSigningAt),
        ConcludedAt = ContractDomainService.NormalizeUtcInstant(contract.ConcludedAt),
        IsOpenEnded = contract.IsOpenEnded,
        Amount = contract.Amount,
        Date = ContractDomainService.NormalizeLocalDate(contract.Date),
        StartDate = ContractDomainService.NormalizeLocalDate(contract.StartDate),
        ValidUntil = ContractDomainService.NormalizeLocalDate(contract.ValidUntil),
        TerminationDate = ContractDomainService.NormalizeLocalDate(contract.TerminationDate),
        TerminationReason = contract.TerminationReason,
        TerminationTerms = contract.TerminationTerms,
        TerminationFinancialTerms = contract.TerminationFinancialTerms,
        CancelledAt = ContractDomainService.NormalizeLocalDate(contract.CancelledAt),
        CancelledReason = contract.CancelledReason,
        CreatedAt = ContractDomainService.NormalizeUtcInstant(contract.CreatedAt),
        UpdatedAt = ContractDomainService.NormalizeUtcInstant(contract.UpdatedAt),
        AuditCreatedByUserId = EF.Property<int?>(contract, "CreatedByUserId"),
        AuditCreatedByUserName = EF.Property<string?>(contract, "CreatedByUserName"),
        AuditUpdatedAt = ContractDomainService.NormalizeUtcInstant(EF.Property<DateTime?>(contract, "UpdatedAt")),
        AuditUpdatedByUserId = EF.Property<int?>(contract, "UpdatedByUserId"),
        AuditUpdatedByUserName = EF.Property<string?>(contract, "UpdatedByUserName"),
        AuditIsDeleted = EF.Property<bool>(contract, "IsDeleted"),
        AuditDeletedAt = ContractDomainService.NormalizeUtcInstant(EF.Property<DateTime?>(contract, "DeletedAt")),
        AuditDeletedByUserId = EF.Property<int?>(contract, "DeletedByUserId"),
        AuditDeletedByUserName = EF.Property<string?>(contract, "DeletedByUserName"),
        InvoiceAmountTotal = contract.ContractInvoices.Sum(x => (decimal?)x.Invoice.Amount) ?? 0m,
        ActAmountTotal = contract.ContractActs.Sum(x => (decimal?)x.Act.Amount) ?? 0m,
        PaymentAmountTotal = contract.ContractPayments.Sum(x => (decimal?)x.Payment.Amount) ?? 0m,
        Clients = contract.ClientContracts.Where(link => link.Client != null).Select(link => new ContractClientDto
        {
            Id = link.ClientId,
            Name = link.Client!.Name,
            Company = link.Client!.Company,
            Comment = link.Comment,
        }).OrderBy(c => c.Name).ToList(),
        LegalEntities = contract.LegalEntityContracts.Where(link => link.LegalEntity != null).Select(link => new ContractLegalEntityDto
        {
            Id = link.LegalEntityId,
            ShortName = link.LegalEntity!.ShortName,
            FullName = link.LegalEntity!.FullName,
            Inn = link.LegalEntity!.Inn,
            Kpp = link.LegalEntity!.Kpp,
            Comment = link.Comment,
        }).OrderBy(entity => entity.ShortName).ToList(),
        ActIds = new List<int>(),
        InvoiceIds = new List<int>(),
        PaymentIds = new List<int>(),
    };

    private async Task ApplyFinancialSummariesAsync(IReadOnlyCollection<ContractDto> contracts, CancellationToken ct)
    {
        if (contracts.Count == 0)
        {
            return;
        }

        var contractIds = contracts.Select(contract => contract.Id).Distinct().ToArray();
        var invoiceRows = await _db.ContractInvoices
            .AsNoTracking()
            .Where(link => contractIds.Contains(link.ContractId))
            .Select(link => new
            {
                link.ContractId,
                DocumentId = link.InvoiceId,
                link.Invoice.Amount,
                link.Invoice.Type,
                link.Invoice.Status,
                link.Invoice.InvoiceWorkflowStatus,
            })
            .Concat(_db.Payments
                .AsNoTracking()
                .Where(payment =>
                    payment.ContractId.HasValue
                    && contractIds.Contains(payment.ContractId.Value)
                    && payment.DocumentKind == DocumentKind.Invoice
                    && payment.InvoiceId.HasValue)
                .Select(payment => new
                {
                    ContractId = payment.ContractId!.Value,
                    DocumentId = payment.Id,
                    payment.Amount,
                    payment.Type,
                    payment.Status,
                    payment.InvoiceWorkflowStatus,
                }))
            .ToArrayAsync(ct);

        var actRows = await _db.ContractActs
            .AsNoTracking()
            .Where(link => contractIds.Contains(link.ContractId))
            .Select(link => new
            {
                link.ContractId,
                DocumentId = link.ActId,
                link.Act.Amount,
                IsDirect = true,
            })
            .Concat(
                from link in _db.ContractInvoices.AsNoTracking()
                join act in _db.Acts.AsNoTracking()
                    on (int?)link.InvoiceId equals act.InvoiceId
                where contractIds.Contains(link.ContractId)
                select new
                {
                    link.ContractId,
                    DocumentId = act.Id,
                    act.Amount,
                    IsDirect = false,
                })
            .Concat(
                from invoiceDocument in _db.Payments.AsNoTracking()
                join act in _db.Acts.AsNoTracking()
                    on (int?)invoiceDocument.Id equals act.InvoiceId
                where invoiceDocument.ContractId.HasValue
                    && contractIds.Contains(invoiceDocument.ContractId.Value)
                    && invoiceDocument.DocumentKind == DocumentKind.Invoice
                    && invoiceDocument.InvoiceId.HasValue
                select new
                {
                    ContractId = invoiceDocument.ContractId!.Value,
                    DocumentId = act.Id,
                    act.Amount,
                    IsDirect = false,
                })
            .ToArrayAsync(ct);

        var paymentRows = await _db.ContractPayments
            .AsNoTracking()
            .Where(link =>
                contractIds.Contains(link.ContractId)
                && link.Payment.DocumentKind != DocumentKind.Invoice)
            .Select(link => new
            {
                link.ContractId,
                DocumentId = link.PaymentId,
                link.Payment.Amount,
            })
            .Concat(_db.Payments
                .AsNoTracking()
                .Where(payment =>
                    payment.ContractId.HasValue
                    && contractIds.Contains(payment.ContractId.Value)
                    && payment.DocumentKind != DocumentKind.Invoice)
                .Select(payment => new
                {
                    ContractId = payment.ContractId!.Value,
                    DocumentId = payment.Id,
                    payment.Amount,
                }))
            .Concat(
                from link in _db.ContractInvoices.AsNoTracking()
                join invoiceDocument in _db.Payments.AsNoTracking()
                    on link.InvoiceId equals invoiceDocument.Id
                join payment in _db.Payments.AsNoTracking()
                    on invoiceDocument.InvoiceId equals payment.InvoiceId
                where contractIds.Contains(link.ContractId)
                    && invoiceDocument.InvoiceId.HasValue
                    && payment.DocumentKind != DocumentKind.Invoice
                select new
                {
                    link.ContractId,
                    DocumentId = payment.Id,
                    payment.Amount,
                })
            .Concat(
                from invoiceDocument in _db.Payments.AsNoTracking()
                join payment in _db.Payments.AsNoTracking()
                    on invoiceDocument.InvoiceId equals payment.InvoiceId
                where invoiceDocument.ContractId.HasValue
                    && contractIds.Contains(invoiceDocument.ContractId.Value)
                    && invoiceDocument.DocumentKind == DocumentKind.Invoice
                    && invoiceDocument.InvoiceId.HasValue
                    && payment.DocumentKind != DocumentKind.Invoice
                select new
                {
                    ContractId = invoiceDocument.ContractId!.Value,
                    DocumentId = payment.Id,
                    payment.Amount,
                })
            .ToArrayAsync(ct);

        var invoicesByContract = invoiceRows
            .GroupBy(row => row.ContractId)
            .ToDictionary(
                group => group.Key,
                group => group.GroupBy(row => row.DocumentId).Select(rows => rows.First()).ToArray());
        var actsByContract = actRows
            .GroupBy(row => row.ContractId)
            .ToDictionary(
                group => group.Key,
                group => group.GroupBy(row => row.DocumentId).Select(rows => rows.First()).ToArray());
        var paymentsByContract = paymentRows
            .GroupBy(row => row.ContractId)
            .ToDictionary(
                group => group.Key,
                group => group.GroupBy(row => row.DocumentId).Select(rows => rows.First()).ToArray());

        foreach (var contract in contracts)
        {
            var invoices = invoicesByContract.GetValueOrDefault(contract.Id) ?? [];
            var acts = actsByContract.GetValueOrDefault(contract.Id) ?? [];
            var payments = paymentsByContract.GetValueOrDefault(contract.Id) ?? [];
            contract.InvoiceIds = invoices.Select(row => row.DocumentId).ToList();
            contract.InvoiceAmountTotal = invoices.Sum(row => row.Amount);
            contract.ActiveIncomeInvoiceAmountTotal = invoices
                .Where(row => IsActiveIncomeInvoice(row.Type, row.Status, row.InvoiceWorkflowStatus))
                .Sum(row => row.Amount);
            contract.ActIds = acts.Where(row => row.IsDirect).Select(row => row.DocumentId).ToList();
            contract.ActAmountTotal = acts.Sum(row => row.Amount);
            contract.PaymentIds = payments.Select(row => row.DocumentId).ToList();
            contract.PaymentAmountTotal = payments.Sum(row => row.Amount);
        }
    }

    private IQueryable<Contract> BuildContractDetailQuery(DataVisibilityAccess? visibility = null)
    {
        var query = _db.Contracts
            .AsSplitQuery()
            .Include(c => c.ClientContracts).ThenInclude(link => link.Client)
            .Include(c => c.LegalEntityContracts).ThenInclude(link => link.LegalEntity)
            .Include(c => c.ContractActs).ThenInclude(link => link.Act)
            .Include(c => c.ContractInvoices).ThenInclude(link => link.Invoice).ThenInclude(invoice => invoice!.Acts)
            .Include(c => c.ContractInvoices).ThenInclude(link => link.Invoice).ThenInclude(invoice => invoice!.InvoiceClientCases)
            .Include(c => c.ContractInvoices).ThenInclude(link => link.Invoice).ThenInclude(payment => payment.Invoice).ThenInclude(invoice => invoice!.Payments)
            .Include(c => c.ContractPayments).ThenInclude(link => link.Payment)
            .Include(c => c.Payments).ThenInclude(payment => payment.InvoiceClientCases)
            .Include(c => c.Payments).ThenInclude(payment => payment.Acts)
            .Include(c => c.Payments).ThenInclude(payment => payment.Invoice).ThenInclude(invoice => invoice!.Payments);

        return visibility is null ? query : query.ApplyContractVisibility(visibility);
    }

    private async Task<Contract?> LoadContractForDocumentAsync(int id, CancellationToken ct, bool readOnly = false)
    {
        var visibility = await ResolveContractsVisibilityAsync(ct);
        if (visibility is null)
        {
            return null;
        }

        var query = BuildContractDetailQuery(visibility);
        if (readOnly) query = query.AsNoTrackingWithIdentityResolution();
        return await query.FirstOrDefaultAsync(contract => contract.Id == id, ct);
    }

    private Task<byte[]> RenderContractPdfAsync(string documentHtml, CancellationToken ct)
    {
        if (_invoiceDocumentPdfService is null)
        {
            throw new InvalidOperationException(
                "PDF-генератор не зарегистрирован на сервере. Проверьте настройки приложения.");
        }

        return _invoiceDocumentPdfService.RenderAsync(documentHtml, ct);
    }

    /// <summary>
    /// Сторона договора — собственная компания. При выдаче файла (не просмотре) её реквизиты фиксируются
    /// в договоре, чтобы последующие правки профиля уже выданный документ не меняли.
    /// </summary>
    private async Task<LegalEntity?> ResolveContractSellerAsync(Contract contract, LegalEntity? defaultCompany, bool freeze, CancellationToken ct)
    {
        return await _documentSeller.ResolveAsync(contract, defaultCompany, freeze, ct,
            token => CanUseContractSellerAsync(contract.Id, edit: false, token));
    }

    /// <summary>
    /// Выбор собственной компании и подразделения для договора. После первой выдачи документа реквизиты зафиксированы.
    /// </summary>
    [HttpPut("{id:int}/seller")]
    public async Task<ActionResult<DocumentSellerResponse>> SetSeller(int id, [FromBody] DocumentSellerRequest request, CancellationToken ct)
    {
        var contract = await LoadEditableContractAsync(id, ct);
        if (contract is null) return NotFound();
        if (await RequireSectionPermissionAsync(RolePermissionCatalog.Contracts, permission => permission.CanEdit, ct) is { } forbidden)
        {
            return forbidden;
        }

        try
        {
            await _documentSeller.UpdateSelectionAsync(contract, request.CompanyId, request.BranchId, ct,
                token => CanUseContractSellerAsync(id, edit: true, token));
        }
        catch (SellerSelectionException error) { return BadRequest(new { message = error.Message }); }
        catch (SellerSnapshotConflictException error) { return Conflict(new { message = error.Message }); }
        return Ok(new DocumentSellerResponse(contract.SellerCompanyId, contract.SellerBranchId, false));
    }

    private async Task<bool> CanUseContractSellerAsync(int id, bool edit, CancellationToken ct)
    {
        if (await RequireSectionPermissionAsync(RolePermissionCatalog.Contracts, permission => edit ? permission.CanEdit : permission.CanExport, ct) is not null) return false;
        var visibility = await ResolveContractsVisibilityAsync(ct);
        return visibility is not null && await _db.Contracts.AsNoTracking().ApplyContractVisibility(visibility).AnyAsync(contract => contract.Id == id, ct);
    }

    private async Task<LegalEntity?> LoadMainCompanyAsync(CancellationToken ct)
    {
        var settings = await _db.SystemSettings
            .AsNoTracking()
            .Where(setting =>
                setting.Key == LegacyMainCompanySettingKey
                || setting.Key == MainCompanyIdsSettingKey
                || setting.Key == DefaultMainCompanyIdSettingKey)
            .ToDictionaryAsync(setting => setting.Key, setting => setting.Value, ct);

        int? companyId = null;
        if (settings.TryGetValue(DefaultMainCompanyIdSettingKey, out var rawDefaultId)
            && int.TryParse(rawDefaultId, out var parsedDefaultId)
            && parsedDefaultId > 0)
        {
            companyId = parsedDefaultId;
        }
        else if (settings.TryGetValue(LegacyMainCompanySettingKey, out var rawLegacyId)
            && int.TryParse(rawLegacyId, out var parsedLegacyId)
            && parsedLegacyId > 0)
        {
            companyId = parsedLegacyId;
        }
        else if (settings.TryGetValue(MainCompanyIdsSettingKey, out var rawIds)
            && !string.IsNullOrWhiteSpace(rawIds))
        {
            try
            {
                var parsedIds = JsonSerializer.Deserialize<List<int>>(rawIds);
                companyId = parsedIds?.FirstOrDefault(value => value > 0);
            }
            catch (JsonException)
            {
                companyId = null;
            }
        }

        if (!companyId.HasValue || companyId.Value <= 0)
        {
            return null;
        }

        return await _db.LegalEntities
            .AsNoTracking()
            .Include(entity => entity.Addresses)
            .FirstOrDefaultAsync(entity => entity.Id == companyId.Value, ct);
    }

    private async Task<InvoiceDocumentTemplateSettingsDto> GetContractDocumentTemplateSettingsAsync(CancellationToken ct)
    {
        var rawJson = await _db.SystemSettings
            .AsNoTracking()
            .Where(setting => setting.Key == ContractDocumentTemplatesSettingKey)
            .Select(setting => setting.Value)
            .FirstOrDefaultAsync(ct);

        var storage = ContractDocumentTemplateEngine.Deserialize(rawJson);
        return storage is null
            ? ContractDocumentTemplateEngine.CreateDefaultSettings()
            : ContractDocumentTemplateEngine.CreateResponse(storage);
    }

    private async Task<InvoiceDocumentTemplateDto> GetContractDocumentTemplateAsync(string? preferredTemplateKey, CancellationToken ct)
    {
        var settings = await GetContractDocumentTemplateSettingsAsync(ct);
        return SelectContractDocumentTemplate(settings, preferredTemplateKey);
    }

    private static InvoiceDocumentTemplateDto SelectContractDocumentTemplate(
        InvoiceDocumentTemplateSettingsDto settings,
        string? preferredTemplateKey)
    {
        if (!string.IsNullOrWhiteSpace(preferredTemplateKey))
        {
            var preferred = settings.Templates.FirstOrDefault(template =>
                string.Equals(template.Key, preferredTemplateKey.Trim(), StringComparison.OrdinalIgnoreCase));
            if (preferred is not null)
            {
                return preferred;
            }
        }

        return settings.Templates.FirstOrDefault(template =>
                   string.Equals(template.Key, settings.ActiveTemplateKey, StringComparison.OrdinalIgnoreCase))
               ?? settings.Templates[0];
    }

    private static string? ValidateContractDocumentTemplateSettings(ContractDocumentTemplateEngine.ContractDocumentTemplateSettingsStorage storage)
    {
        if (storage.Templates.Count == 0)
        {
            return "Добавьте хотя бы один шаблон договора.";
        }

        var keys = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var template in storage.Templates)
        {
            if (string.IsNullOrWhiteSpace(template.Key))
            {
                return "У каждого шаблона должен быть внутренний ключ.";
            }

            if (!keys.Add(template.Key))
            {
                return $"Шаблон с ключом '{template.Key}' уже существует.";
            }

            if (string.IsNullOrWhiteSpace(template.Name))
            {
                return $"Заполните название шаблона '{template.Key}'.";
            }

            if (string.IsNullOrWhiteSpace(template.Html))
            {
                return $"Шаблон '{template.Name}' не может быть пустым.";
            }
        }

        if (string.IsNullOrWhiteSpace(storage.ActiveTemplateKey))
        {
            return "Выберите активный шаблон договора.";
        }

        if (!storage.Templates.Any(template => string.Equals(template.Key, storage.ActiveTemplateKey, StringComparison.OrdinalIgnoreCase)))
        {
            return "Активный шаблон должен присутствовать в списке шаблонов.";
        }

        return null;
    }

    private static string? ResolveContractRecipientEmail(Contract contract)
        => contract.ClientContracts
               .Select(link => link.Client?.Email)
               .FirstOrDefault(email => !string.IsNullOrWhiteSpace(email))?.Trim()
           ?? contract.LegalEntityContracts
               .Select(link => link.LegalEntity?.Email)
               .FirstOrDefault(email => !string.IsNullOrWhiteSpace(email))?.Trim();

    private static ContractTerminationCheckDto BuildTerminationCheck(Contract contract)
    {
        var now = DateTime.UtcNow;
        var invoicePayments = GetContractInvoicePayments(contract, includeDirectLegacyInvoices: true);
        var invoices = invoicePayments
            .OrderBy(payment => payment.Date).ThenBy(payment => payment.Id)
            .Select(payment =>
            {
                var (paid, outstanding, confirmed) = GetTerminationInvoiceAmounts(payment, contract.Id, now);
                var (cancellable, closable) = confirmed && outstanding > 0m ? GetCancellableInstallmentAmounts(payment) : (0m, 0m);
                var direct = confirmed && payment.Invoice?.Payments.All(item => item.Id == payment.Id || InvoiceManagedPaymentRules.IsDirectInvoiceRemainder(item)) == true
                    && InvoiceManagedPaymentRules.CanCloseDirectInvoiceRemainder(payment) ? outstanding : 0m;
                IReadOnlyList<ContractTerminationInstallmentDto> installments = confirmed ? GetTerminationInstallments(payment) : [];
                var cancelled = confirmed && payment.Status != PaymentStatus.Cancelled
                    && payment.InvoiceWorkflowStatus != InvoiceWorkflowStatus.Cancelled
                    ? installments.Sum(item => item.CancelledAmount) + (payment.Invoice?.Payments
                        .Where(InvoiceManagedPaymentRules.IsDirectInvoiceRemainder).Sum(item => item.Amount) ?? 0m)
                    : 0m;
                return new ContractTerminationInvoiceDto(payment.Id, payment.Invoice?.Number ?? payment.Account,
                    payment.Type.ToString(), payment.Amount, paid, outstanding, confirmed, cancellable,
                    installments,
                    (cancellable > 0m || closable > 0m || direct > 0m) && payment.Invoice is not null
                        ? InvoiceManagedPaymentRules.GetInstallmentCancellationVersion(payment, payment.Invoice.Payments
                            .Where(item => item.Id != payment.Id && (InvoiceManagedPaymentRules.IsGeneratedInstallmentPayment(item)
                                || InvoiceManagedPaymentRules.IsDirectInvoiceRemainder(item))))
                        : null, closable, direct, cancelled);
            })
            .ToList();
        var unpaidInvoices = invoices.Where(invoice => invoice.Outstanding > 0m).ToList();
        var invoiceIds = invoicePayments.Where(payment => payment.InvoiceId.HasValue)
            .Select(payment => payment.InvoiceId!.Value).ToHashSet();
        var standaloneSources = contract.Payments.Concat(contract.ContractPayments.Select(link => link.Payment))
            .Where(payment => payment is not null && payment.DocumentKind != DocumentKind.Invoice
                && (!payment.InvoiceId.HasValue || !invoiceIds.Contains(payment.InvoiceId.Value)))
            .DistinctBy(payment => payment.Id).ToList();
        var standalone = standaloneSources.Where(payment => payment.DocumentKind == DocumentKind.Payment)
            .OrderBy(InvoicePaymentStateService.EffectivePlannedDate).ThenBy(payment => payment.Id)
            .Select(payment =>
            {
                var paid = InvoicePaymentStateService.ResolvePaidAmount(payment);
                var lastPaidDate = payment.LastPaymentDate is { } latest && latest != default ? latest : payment.PaidDate;
                return new ContractTerminationPaymentDto(payment.Id, Normalize(payment.Description) ?? Normalize(payment.Account), payment.Type.ToString(),
                    DateOnly.FromDateTime(InvoicePaymentStateService.EffectivePlannedDate(payment)),
                    paid, InvoicePaymentStateService.ResolveOutstandingAmount(payment),
                    payment.InvoiceId.HasValue || !string.IsNullOrWhiteSpace(payment.Account)
                        || !string.IsNullOrWhiteSpace(payment.LegacyAccountNumber) || InvoiceManagedPaymentRules.IsInvoiceManagedPayment(payment))
                {
                    LastPaidDate = paid > 0m && lastPaidDate is { } date && date != default ? DateOnly.FromDateTime(date) : null,
                };
            })
            .Where(payment => payment.Paid > 0m || payment.Outstanding > 0m)
            .ToList();

        return new ContractTerminationCheckDto
        {
            ContractId = contract.Id,
            ContractStatus = contract.Status,
            HasUnpaidInvoices = unpaidInvoices.Count > 0,
            UnpaidInvoiceCount = unpaidInvoices.Count,
            UnpaidInvoiceAmount = unpaidInvoices.Sum(invoice => invoice.Outstanding),
            Invoices = invoices,
            InvoiceCount = invoices.Count,
            HasStandalonePayments = standaloneSources.Any(payment => InvoicePaymentStateService.ResolvePaidAmount(payment) > 0m),
            HasStandaloneOutstanding = standalone.Any(payment => payment.Outstanding > 0m),
            StandalonePayments = standalone,
        };
    }

    private static (decimal Unpaid, decimal Closable) GetCancellableInstallmentAmounts(Payment invoice)
    {
        if (invoice.DocumentKind != DocumentKind.Invoice || invoice.Invoice is null) return (0m, 0m);
        var payments = invoice.Invoice.Payments
            .Where(payment => payment.Id != invoice.Id && payment.Status != PaymentStatus.Cancelled)
            .ToList();
        if (payments.Any(payment => payment.DocumentKind != DocumentKind.Payment
                || !InvoiceManagedPaymentRules.IsGeneratedInstallmentPayment(payment))
            || !payments.Any(InvoiceManagedPaymentRules.HasReceivedMoney)) return (0m, 0m);
        var unpaid = payments.Where(payment => !InvoiceManagedPaymentRules.HasReceivedMoney(payment))
            .Sum(InvoicePaymentStateService.ResolveOutstandingAmount);
        var partial = payments.Where(payment => InvoiceManagedPaymentRules.HasReceivedMoney(payment)
            && InvoicePaymentStateService.ResolveOutstandingAmount(payment) > 0m).ToList();
        return (unpaid, partial.Count > 0 && partial.All(InvoiceManagedPaymentRules.CanClosePartiallyPaidInstallment)
            ? unpaid + partial.Sum(InvoicePaymentStateService.ResolveOutstandingAmount) : 0m);
    }

    private static IReadOnlyList<ContractTerminationInstallmentDto> GetTerminationInstallments(Payment invoice)
    {
        if (invoice.Invoice is null) return [];
        return invoice.Invoice.Payments
            .Where(payment => payment.Id != invoice.Id && InvoiceManagedPaymentRules.IsGeneratedInstallmentPayment(payment))
            .OrderBy(InvoicePaymentStateService.EffectivePlannedDate).ThenBy(payment => payment.Id)
            .Select(payment =>
            {
                var paid = InvoicePaymentStateService.ResolvePaidAmount(payment);
                var cancelled = InvoiceManagedPaymentRules.GetCancelledInstallmentAmount(payment);
                return new ContractTerminationInstallmentDto(payment.Id,
                    DateOnly.FromDateTime(InvoicePaymentStateService.EffectivePlannedDate(payment)), payment.Amount,
                    paid, InvoicePaymentStateService.ResolveOutstandingAmount(payment), cancelled,
                    InvoiceManagedPaymentRules.HasReceivedMoney(payment));
            }).ToList();
    }

    private static (decimal Paid, decimal Outstanding, bool OwnershipConfirmed) GetTerminationInvoiceAmounts(Payment invoice, int contractId, DateTime now)
    {
        var payments = invoice.Invoice?.Payments;
        var ambiguous = payments?.Any(payment => !InvoiceManagedPaymentRules.BelongsToContractInvoice(payment, invoice, contractId)) == true;
        var cancelled = invoice.Status == PaymentStatus.Cancelled || invoice.InvoiceWorkflowStatus == InvoiceWorkflowStatus.Cancelled;
        if (payments is null || payments.Count == 0 || ambiguous || cancelled)
            return (InvoicePaymentStateService.ResolvePaidAmount(invoice),
                cancelled ? 0m : InvoicePaymentStateService.ResolveOutstandingAmount(invoice), !ambiguous);

        var sources = InvoicePaymentStateService.SelectStatusSourcePayments(payments.ToList(), invoice.Id, invoice.Amount);
        // A cancelled installment may retain a recorded partial payment.
        var paid = sources.Sum(InvoicePaymentStateService.ResolvePaidAmount);
        var cancelledPaid = payments.Where(payment => payment.Id != invoice.Id && payment.Status == PaymentStatus.Cancelled)
            .Except(sources).Sum(InvoicePaymentStateService.ResolvePaidAmount);
        paid = sources.Any(payment => payment.Id == invoice.Id) ? Math.Max(paid, cancelledPaid) : paid + cancelledPaid;
        var outstanding = sources.Sum(InvoicePaymentStateService.ResolveOutstandingAmount);
        var status = InvoicePaymentStateService.DeriveInvoiceStatus(sources, invoice.Amount, invoice.Status, invoice.Date, now);
        var effectiveOutstanding = InvoicePaymentStateService.ResolveEffectiveOutstandingAmount(invoice.Amount, paid, status,
            outstanding, payments.Any(payment => payment.Status == PaymentStatus.Cancelled));
        return (paid, Math.Max(0m, effectiveOutstanding
            - payments.Where(InvoiceManagedPaymentRules.IsDirectInvoiceRemainder).Sum(payment => payment.Amount)), true);
    }

    private static bool IsActiveIncomeInvoice(PaymentType type, PaymentStatus status, string? workflowStatus)
        => type == PaymentType.Income
            && status != PaymentStatus.Cancelled
            && InvoiceWorkflowStatus.Normalize(workflowStatus) != InvoiceWorkflowStatus.Cancelled;

    private static List<Payment> GetContractInvoicePayments(Contract contract, bool includeDirectLegacyInvoices = false)
    {
        var legacyInvoices = contract.ContractInvoices
            .Where(link => link.Invoice != null)
            .Select(link => link.Invoice!);
        var canonicalInvoices = contract.Payments
            .Where(payment => payment.DocumentKind == DocumentKind.Invoice
                && (payment.InvoiceId.HasValue || includeDirectLegacyInvoices));

        return legacyInvoices
            .Concat(canonicalInvoices)
            .GroupBy(payment => payment.Id)
            .Select(group => group.First())
            .ToList();
    }

    private async Task SendContractTerminationNotificationAsync(Contract contract, CancellationToken ct)
    {
        if (_emailService is null)
        {
            return;
        }

        if (!await IsContractTerminationClientEmailEnabledAsync(ct))
        {
            return;
        }

        var email = ResolveContractRecipientEmail(contract);
        if (string.IsNullOrWhiteSpace(email))
        {
            return;
        }

        var terminationDate = contract.TerminationDate?.ToString("dd.MM.yyyy", CultureInfo.GetCultureInfo("ru-RU")) ?? "не указана";
        var lines = new List<string>
        {
            $"Договор № {contract.Number} расторгнут.",
            $"Дата расторжения: {terminationDate}.",
        };

        if (!string.IsNullOrWhiteSpace(contract.TerminationReason))
        {
            lines.Add($"Причина: {contract.TerminationReason.Trim()}.");
        }

        if (!string.IsNullOrWhiteSpace(contract.TerminationTerms))
        {
            lines.Add($"Условия расторжения: {contract.TerminationTerms.Trim()}");
        }

        if (!string.IsNullOrWhiteSpace(contract.TerminationFinancialTerms))
        {
            lines.Add($"Финансовые условия: {contract.TerminationFinancialTerms.Trim()}");
        }

        var fallbackSubject = $"Договор № {contract.Number} расторгнут";
        var fallbackBody = string.Join(Environment.NewLine + Environment.NewLine, lines);
        var message = _notificationService is null
            ? new NotificationMessage(fallbackSubject, fallbackBody, Purpose: NotificationPurposes.ContractClient)
            : await _notificationService.RenderTemplateAsync(
                NotificationTemplateKeys.ContractTerminationClient,
                fallbackSubject,
                fallbackBody,
                BuildContractTerminationTemplateValues(contract, terminationDate),
                purpose: NotificationPurposes.ContractClient,
                cancellationToken: ct);

        await _emailService.SendEmailAsync(
            email,
            message.Subject,
            message.Body,
            cancellationToken: ct);
    }

    private static Dictionary<string, string?> BuildContractTerminationTemplateValues(Contract contract, string terminationDate)
    {
        var reason = contract.TerminationReason?.Trim() ?? string.Empty;
        var terms = contract.TerminationTerms?.Trim() ?? string.Empty;
        var financialTerms = contract.TerminationFinancialTerms?.Trim() ?? string.Empty;
        return new Dictionary<string, string?>(StringComparer.OrdinalIgnoreCase)
        {
            ["contract.number"] = contract.Number,
            ["contract.terminationDate"] = terminationDate,
            ["contract.reason"] = reason,
            ["contract.terminationTerms"] = terms,
            ["contract.financialTerms"] = financialTerms,
            ["contract.reasonBlock"] = string.IsNullOrWhiteSpace(reason) ? string.Empty : $"Причина: {reason}.{Environment.NewLine}",
            ["contract.termsBlock"] = string.IsNullOrWhiteSpace(terms) ? string.Empty : $"Условия расторжения: {terms}{Environment.NewLine}",
            ["contract.financialTermsBlock"] = string.IsNullOrWhiteSpace(financialTerms) ? string.Empty : $"Финансовые условия: {financialTerms}",
        };
    }

    private async Task<bool> IsContractTerminationClientEmailEnabledAsync(CancellationToken ct)
    {
        var value = await _db.SystemSettings
            .AsNoTracking()
            .Where(setting => setting.Key == ContractTerminationClientEmailsEnabledKey)
            .Select(setting => setting.Value)
            .FirstOrDefaultAsync(ct);

        return bool.TryParse(value, out var enabled) && enabled;
    }

    private void ApplyContractCancellationSideEffects(Contract contract, string reason, DateTime now, TimeZoneInfo contractTimeZone)
    {
        var actorId = User?.GetUserId();
        var actorName = User?.Identity?.Name;

        foreach (var invoice in GetContractInvoicePayments(contract)
                     .Where(payment => payment.Status is not PaymentStatus.Completed and not PaymentStatus.Cancelled
                                       && payment.PaidAmount <= 0m))
        {
            invoice.Status = PaymentStatus.Cancelled;
            invoice.InvoiceWorkflowStatus = InvoiceWorkflowStatus.Cancelled;
            invoice.IsPaid = false;
            invoice.PaidAmount = 0m;
            invoice.LastPaymentDate = null;
            invoice.InvoiceCancelledAt ??= now;
            invoice.InvoiceCancelledByUserId ??= actorId;
            invoice.InvoiceCancelledReason = reason;
            ClearInvoiceCaseLinks(invoice);
            PaymentDomainService.AppendSystemNote(
                invoice,
                $"Счёт аннулирован вместе с договором № {contract.Number}. Причина: {reason}",
                now,
                actorName,
                contractTimeZone);
        }

        var draftActs = GetContractDraftActs(contract);
        if (draftActs.Count > 0)
        {
            _db.Acts.RemoveRange(draftActs);
        }
    }

    private static void ClearInvoiceCaseLinks(Payment invoice)
    {
        invoice.ClientCaseId = null;
        invoice.ClientCase = null;
        invoice.ClientCaseReference = null;
        invoice.InvoiceClientCases.Clear();
    }

    private static List<Act> GetContractDraftActs(Contract contract)
    {
        var directActs = contract.ContractActs
            .Where(link => link.Act != null)
            .Select(link => link.Act!);
        var invoiceActs = GetContractInvoicePayments(contract)
            .SelectMany(invoice => invoice.Acts);
        var canonicalPaymentActs = contract.Payments
            .SelectMany(payment => payment.Acts);

        return directActs
            .Concat(invoiceActs)
            .Concat(canonicalPaymentActs)
            .Where(act => string.Equals(act.WorkflowStatus, ActWorkflowStatus.Draft, StringComparison.OrdinalIgnoreCase))
            .GroupBy(act => act.Id)
            .Select(group => group.First())
            .ToList();
    }

    private ContractDto MapToDto(Contract contract)
    {
        var entry = _db.Entry(contract);
        var legacyInvoiceIds = contract.ContractInvoices.Select(link => link.InvoiceId).ToHashSet();
        var canonicalInvoicePayments = contract.Payments
            .Where(payment => payment.DocumentKind == DocumentKind.Invoice && payment.InvoiceId.HasValue)
            .ToList();
        var invoiceIds = legacyInvoiceIds
            .Concat(canonicalInvoicePayments.Select(payment => payment.Id))
            .Distinct()
            .ToList();

        var legacyInvoiceAmount = contract.ContractInvoices.Sum(link => link.Invoice?.Amount ?? 0m);
        var canonicalInvoiceAmount = canonicalInvoicePayments
            .Where(payment => !legacyInvoiceIds.Contains(payment.Id))
            .Sum(payment => payment.Amount);
        var legacyActIds = contract.ContractActs.Select(link => link.ActId).ToHashSet();
        var legacyActAmount = contract.ContractActs.Sum(link => link.Act?.Amount ?? 0m);
        var invoiceLinkedActs = contract.ContractInvoices
            .Where(link => link.Invoice != null)
            .SelectMany(link => link.Invoice!.Acts)
            .Concat(
                contract.Payments
                    .Where(payment => payment.DocumentKind == DocumentKind.Invoice && payment.InvoiceId.HasValue)
                    .SelectMany(payment => payment.Acts))
            .Where(act => !legacyActIds.Contains(act.Id))
            .GroupBy(act => act.Id)
            .Select(group => group.First())
            .ToList();
        var contractInvoicePayments = GetContractInvoicePayments(contract);
        var contractInvoiceEntityIds = contractInvoicePayments
            .Select(payment => payment.InvoiceId ?? payment.Invoice?.Id)
            .Where(id => id.HasValue && id.Value > 0)
            .Select(id => id!.Value)
            .ToHashSet();
        var invoiceLinkedPayments = contractInvoicePayments
            .Where(payment => payment.Invoice != null)
            .SelectMany(payment => payment.Invoice!.Payments)
            .Where(payment =>
                payment.DocumentKind != DocumentKind.Invoice
                && payment.InvoiceId.HasValue
                && contractInvoiceEntityIds.Contains(payment.InvoiceId.Value))
            .GroupBy(payment => payment.Id)
            .Select(group => group.First())
            .ToList();
        var legacyPaymentLinks = contract.ContractPayments
            .Where(link => link.Payment != null && link.Payment.DocumentKind != DocumentKind.Invoice)
            .ToList();
        var legacyPaymentIds = legacyPaymentLinks.Select(link => link.PaymentId).ToHashSet();
        var canonicalPayments = contract.Payments
            .Where(payment => payment.DocumentKind != DocumentKind.Invoice)
            .ToList();
        var directPaymentIds = legacyPaymentIds
            .Concat(canonicalPayments.Select(payment => payment.Id))
            .ToHashSet();
        var invoiceLinkedPaymentIds = invoiceLinkedPayments
            .Where(payment => !directPaymentIds.Contains(payment.Id))
            .Select(payment => payment.Id)
            .ToList();
        var paymentIds = legacyPaymentIds
            .Concat(canonicalPayments.Select(payment => payment.Id))
            .Concat(invoiceLinkedPaymentIds)
            .Distinct()
            .ToList();
        var legacyPaymentAmount = legacyPaymentLinks.Sum(link => link.Payment?.Amount ?? 0m);
        var canonicalPaymentAmount = canonicalPayments
            .Where(payment => !legacyPaymentIds.Contains(payment.Id))
            .Sum(payment => payment.Amount);
        var invoiceLinkedPaymentAmount = invoiceLinkedPayments
            .Where(payment => !directPaymentIds.Contains(payment.Id))
            .Sum(payment => payment.Amount);

        return new ContractDto
        {
            Id = contract.Id,
            SellerCompanyId = contract.SellerCompanyId,
            SellerBranchId = contract.SellerBranchId,
            SellerFrozen = contract.SellerSnapshotJson != null,
            SellerSnapshotPolicy = contract.SellerSnapshotPolicy,
            SellerSnapshotInfo = SellerLegalEntityComposer.ReadMetadata(contract.SellerSnapshotJson),
            Number = contract.Number,
            Title = contract.Title,
            Description = contract.Description,
            BillingMode = contract.BillingMode,
            CounterpartyRole = contract.CounterpartyRole,
            Status = contract.Status,
            SentForSigningAt = ContractDomainService.NormalizeUtcInstant(contract.SentForSigningAt),
            ConcludedAt = ContractDomainService.NormalizeUtcInstant(contract.ConcludedAt),
            IsOpenEnded = contract.IsOpenEnded,
            Amount = contract.Amount,
            Date = ContractDomainService.NormalizeLocalDate(contract.Date),
            StartDate = ContractDomainService.NormalizeLocalDate(contract.StartDate),
            ValidUntil = ContractDomainService.NormalizeLocalDate(contract.ValidUntil),
            TerminationDate = ContractDomainService.NormalizeLocalDate(contract.TerminationDate),
            TerminationReason = contract.TerminationReason,
            TerminationTerms = contract.TerminationTerms,
            TerminationFinancialTerms = contract.TerminationFinancialTerms,
            CancelledAt = ContractDomainService.NormalizeLocalDate(contract.CancelledAt),
            CancelledReason = contract.CancelledReason,
            CreatedAt = ContractDomainService.NormalizeUtcInstant(contract.CreatedAt),
            UpdatedAt = ContractDomainService.NormalizeUtcInstant(contract.UpdatedAt),
            AuditCreatedByUserId = entry.Property<int?>("CreatedByUserId").CurrentValue,
            AuditCreatedByUserName = entry.Property<string?>("CreatedByUserName").CurrentValue,
            AuditUpdatedAt = ContractDomainService.NormalizeUtcInstant(entry.Property<DateTime?>("UpdatedAt").CurrentValue),
            AuditUpdatedByUserId = entry.Property<int?>("UpdatedByUserId").CurrentValue,
            AuditUpdatedByUserName = entry.Property<string?>("UpdatedByUserName").CurrentValue,
            AuditIsDeleted = entry.Property<bool>("IsDeleted").CurrentValue,
            AuditDeletedAt = ContractDomainService.NormalizeUtcInstant(entry.Property<DateTime?>("DeletedAt").CurrentValue),
            AuditDeletedByUserId = entry.Property<int?>("DeletedByUserId").CurrentValue,
            AuditDeletedByUserName = entry.Property<string?>("DeletedByUserName").CurrentValue,
            InvoiceAmountTotal = legacyInvoiceAmount + canonicalInvoiceAmount,
            ActiveIncomeInvoiceAmountTotal = contractInvoicePayments
                .Where(payment => IsActiveIncomeInvoice(payment.Type, payment.Status, payment.InvoiceWorkflowStatus))
                .Sum(payment => payment.Amount),
            ActAmountTotal = legacyActAmount + invoiceLinkedActs.Sum(act => act.Amount),
            PaymentAmountTotal = legacyPaymentAmount + canonicalPaymentAmount + invoiceLinkedPaymentAmount,
            Clients = contract.ClientContracts
                .Where(link => link.Client != null)
                .Select(link => new ContractClientDto
                {
                    Id = link.ClientId,
                    Name = link.Client!.Name,
                    Company = link.Client!.Company,
                    Comment = link.Comment,
                })
                .OrderBy(item => item.Name)
                .ToList(),
            LegalEntities = contract.LegalEntityContracts
                .Where(link => link.LegalEntity != null)
                .Select(link => new ContractLegalEntityDto
                {
                    Id = link.LegalEntityId,
                    ShortName = link.LegalEntity!.ShortName,
                    FullName = link.LegalEntity!.FullName,
                    Inn = link.LegalEntity!.Inn,
                    Kpp = link.LegalEntity!.Kpp,
                    Comment = link.Comment,
                })
                .OrderBy(item => item.ShortName)
                .ToList(),
            ActIds = contract.ContractActs.Select(link => link.ActId).ToList(),
            InvoiceIds = invoiceIds,
            PaymentIds = paymentIds,
        };
    }

    private async Task<(ActionResult? Error, string? Number, string? BillingMode, bool IsOpenEnded, decimal? Amount, DateTime? ValidUntil, List<(int ClientId, string? Comment)> Clients, List<(int LegalEntityId, string? Comment)> LegalEntities, List<int> ActIds, List<int> InvoiceIds, List<int> PaymentIds)>
        ValidateAndNormalizePayload(UpsertContractRequest request, int? contractId, CancellationToken ct,
            ContractRulesSettingsDto? rules = null)
    {
        if (request.Date == default)
        {
            return (ValidationError(nameof(request.Date), "Дата договора обязательна."), null, null, false, null, null, [], [], [], [], []);
        }
        if (!ContractBillingMode.IsValid(request.BillingMode))
        {
            return (ValidationError(nameof(request.BillingMode), "Некорректный режим договора."), null, null, false, null, null, [], [], [], [], []);
        }
        var billingMode = ContractBillingMode.Normalize(request.BillingMode);
        var isOpenEnded = request.IsOpenEnded;
        var normalizedAmount = billingMode == ContractBillingMode.Fixed ? request.Amount : null;
        var normalizedValidUntil = isOpenEnded ? null : ContractDomainService.NormalizeLocalDate(request.ValidUntil);
        if (billingMode == ContractBillingMode.Fixed && normalizedAmount is null)
        {
            return (ValidationError(nameof(request.Amount), "Для договора с фиксированной суммой нужно указать сумму."), null, null, false, null, null, [], [], [], [], []);
        }
        rules ??= await GetContractRulesSettingsAsync(ct);
        var number = Normalize(request.Number);
        if (!rules.AllowManualNumberEdit)
        {
            if (contractId.HasValue && contractId.Value > 0)
            {
                number = await _db.Contracts.AsNoTracking()
                    .Where(x => x.Id == contractId.Value)
                    .Select(x => x.Number)
                    .FirstOrDefaultAsync(ct);
            }
        }
        if (string.IsNullOrEmpty(number) && rules.AutoGenerateWhenEmpty)
        {
            number = await GenerateNextContractNumberAsync(ContractDomainService.NormalizeLocalDate(request.Date), contractId, ct);
            if (number is null)
            {
                var action = rules.AllowManualNumberEdit ? "Укажите свободный номер вручную." : "Проверьте настройки нумерации договоров.";
                return (Conflict(new { message = $"{ContractNumberExhausted} {action}" }), null, null, false, null, null, [], [], [], [], []);
            }
        }
        if (string.IsNullOrEmpty(number))
        {
            return (ValidationError(nameof(request.Number), "Номер договора обязателен."), null, null, false, null, null, [], [], [], [], []);
        }
        var duplicateNumberError = await EnsureContractNumberIsUniqueAsync(number, contractId, ct);
        if (duplicateNumberError is not null)
        {
            return (duplicateNumberError, null, null, false, null, null, [], [], [], [], []);
        }
        var clients = request.Clients?.Where(x => x.ClientId > 0).GroupBy(x => x.ClientId)
            .Select(g => (ClientId: g.Key, Comment: Normalize(g.Last().Comment))).ToList() ?? [];
        var legalEntities = request.LegalEntities?.Where(x => x.LegalEntityId > 0).GroupBy(x => x.LegalEntityId)
            .Select(g => (LegalEntityId: g.Key, Comment: Normalize(g.Last().Comment))).ToList() ?? [];
        if (clients.Count == 0 && legalEntities.Count == 0)
        {
            return (BadRequest("Необходимо выбрать хотя бы одного контрагента."), null, null, false, null, null, [], [], [], [], []);
        }
        var clientIds = clients.Select(x => x.ClientId).ToList();
        var existingClients = await _db.Clients.AsNoTracking().Where(c => clientIds.Contains(c.Id)).Select(c => c.Id).ToListAsync(ct);
        if (existingClients.Count != clientIds.Count)
        {
            return (BadRequest($"Не найдены клиенты: {string.Join(", ", clientIds.Except(existingClients))}"), null, null, false, null, null, [], [], [], [], []);
        }
        var legalEntityIds = legalEntities.Select(x => x.LegalEntityId).ToList();
        var existingLegalEntities = await _db.LegalEntities.AsNoTracking().Where(entity => legalEntityIds.Contains(entity.Id)).Select(entity => entity.Id).ToListAsync(ct);
        if (existingLegalEntities.Count != legalEntityIds.Count)
        {
            return (BadRequest($"Не найдены юридические лица: {string.Join(", ", legalEntityIds.Except(existingLegalEntities))}"), null, null, false, null, null, [], [], [], [], []);
        }
        var actIds = NormalizeIds(request.ActIds);
        if (actIds.Count > 0)
        {
            var existing = await _db.Acts.AsNoTracking().Where(x => actIds.Contains(x.Id)).Select(x => x.Id).ToListAsync(ct);
            if (existing.Count != actIds.Count)
            {
                return (BadRequest($"Не найдены акты: {string.Join(", ", actIds.Except(existing))}"), null, null, false, null, null, [], [], [], [], []);
            }
        }
        var invoiceIds = NormalizeIds(request.InvoiceIds);
        if (invoiceIds.Count > 0)
        {
            var existing = await _db.Payments.AsNoTracking()
                .Where(x => invoiceIds.Contains(x.Id) && x.Account != null && x.Account != string.Empty && x.DocumentKind == DocumentKind.Invoice)
                .Select(x => x.Id)
                .ToListAsync(ct);
            if (existing.Count != invoiceIds.Count)
            {
                return (BadRequest($"Не найдены счета: {string.Join(", ", invoiceIds.Except(existing))}"), null, null, false, null, null, [], [], [], [], []);
            }
        }
        var paymentIds = NormalizeIds(request.PaymentIds);
        if (paymentIds.Count > 0)
        {
            var existing = await _db.Payments.AsNoTracking().Where(x => paymentIds.Contains(x.Id)).Select(x => x.Id).ToListAsync(ct);
            if (existing.Count != paymentIds.Count)
            {
                return (BadRequest($"Не найдены платежи: {string.Join(", ", paymentIds.Except(existing))}"), null, null, false, null, null, [], [], [], [], []);
            }
        }
        if (billingMode == ContractBillingMode.Fixed && normalizedAmount.HasValue)
        {
            var invoiceAmountTotal = invoiceIds.Count == 0
                ? 0m
                : await _db.Payments.AsNoTracking()
                    .Where(x => invoiceIds.Contains(x.Id))
                    .SumAsync(x => (decimal?)x.Amount, ct) ?? 0m;
            if (invoiceAmountTotal > normalizedAmount.Value)
            {
                return (ValidationError(nameof(request.Amount), "Сумма привязанных счетов превышает сумму договора."), null, null, false, null, null, [], [], [], [], []);
            }
        }
        return (null, number, billingMode, isOpenEnded, normalizedAmount, normalizedValidUntil, clients, legalEntities, actIds, invoiceIds, paymentIds);
    }
    private async Task<ActionResult?> EnsureContractNumberIsUniqueAsync(string number, int? excludeId, CancellationToken ct)
    {
        return await ContractNumberExistsAsync(number, excludeId, ct)
            ? ValidationError(nameof(UpsertContractRequest.Number), "Договор с таким номером уже существует.")
            : null;
    }

    private IQueryable<Contract> ContractsForNumbering(int? excludeId)
        => _db.Contracts.AsNoTracking().Where(contract => !excludeId.HasValue || contract.Id != excludeId.Value);

    private async Task<bool> ContractNumberExistsAsync(string number, int? excludeId, CancellationToken ct)
        => await ContractsForNumbering(excludeId).AnyAsync(contract => contract.Number == number, ct)
            || await new GeneratedFinancialClaims(_db).PendingContractNumbers().AnyAsync(reserved => reserved == number, ct);

    private async Task<string?> GenerateNextContractNumberAsync(DateTime date, int? excludeId, CancellationToken ct, ContractNumberingSettingsDto? settings = null)
    {
        settings ??= await GetContractNumberingSettingsAsync(ct);
        if (date.Year >= 2027) return await GenerateAnnualContractNumberAsync(date, excludeId, settings, ct);

        var existingNumbers = await ContractsForNumbering(excludeId)
            .Select(c => c.Number)
            .Concat(new GeneratedFinancialClaims(_db).PendingContractNumbers())
            .ToListAsync(ct);

        var existingSequences = existingNumbers
            .Select(number => ContractSequence(number, date, settings.Template));

        var nextSequence = ResolveNextSequence(existingSequences, settings.StartNumber, settings.AllocationStrategy);
        return FormatGeneratedContractNumber(nextSequence, date, settings.Template);
    }

    private async Task<string?> GenerateAnnualContractNumberAsync(
        DateTime date, int? excludeId, ContractNumberingSettingsDto settings, CancellationToken ct)
    {
        var yearStart = new DateTime(date.Year, 1, 1);
        var contracts = ContractsForNumbering(excludeId).Where(contract => contract.Date >= yearStart);
        if (date.Year < DateTime.MaxValue.Year)
        {
            var nextYear = yearStart.AddYears(1);
            contracts = contracts.Where(contract => contract.Date < nextYear);
        }
        var issued = await contracts.Select(contract => new { contract.Number, contract.Date }).ToListAsync(ct);
        var claims = new GeneratedFinancialClaims(_db);
        var yearPrefix = date.ToString("yyyy-", CultureInfo.InvariantCulture);
        var reserved = await claims.PendingContractNumberClaims()
            .Where(claim => claim.DateKey.StartsWith(yearPrefix))
            .Select(claim => new { claim.Number, claim.DateKey })
            .ToListAsync(ct);
        var sequences = issued.Select(contract => ContractSequence(contract.Number, contract.Date, settings.Template))
            .Concat(reserved.Select(claim => DateTime.TryParseExact(claim.DateKey, "yyyy-MM-dd", CultureInfo.InvariantCulture,
                DateTimeStyles.None, out var claimDate) ? ContractSequence(claim.Number, claimDate, settings.Template) : 0))
            .ToHashSet();

        var nextSequence = ResolveNextSequence(sequences, settings.StartNumber, settings.AllocationStrategy);
        var number = FormatGeneratedContractNumber(nextSequence, date, settings.Template);
        if (number is null || !await ContractNumberExistsAsync(number, excludeId, ct)) return number;

        // A custom template may print the same number for different years.
        var (prefix, suffix) = ContractNumberAffixes(date, settings.Template);
        var occupiedNumbers = (await ContractsForNumbering(excludeId).Select(contract => contract.Number)
                .Concat(claims.PendingContractNumbers())
                .Where(existing => existing.StartsWith(prefix) && existing.EndsWith(suffix))
                .ToListAsync(ct))
            .ToHashSet(StringComparer.Ordinal);
        do
        {
            nextSequence++;
            number = FormatGeneratedContractNumber(nextSequence, date, settings.Template);
        } while (number is not null && (sequences.Contains(nextSequence) || occupiedNumbers.Contains(number)));

        return number;
    }

    private static BigInteger ResolveNextSequence(IEnumerable<BigInteger> existingSequences, int startNumber, string allocationStrategy)
    {
        var normalizedStart = new BigInteger(Math.Max(1, startNumber));
        var sorted = existingSequences.Where(sequence => sequence >= normalizedStart).Distinct().OrderBy(sequence => sequence).ToList();
        if (ParseContractAllocationStrategy(allocationStrategy) == "first-free")
        {
            var candidate = normalizedStart;
            foreach (var sequence in sorted)
            {
                if (sequence < candidate) continue;
                if (sequence == candidate)
                {
                    candidate++;
                    continue;
                }

                break;
            }

            return candidate;
        }

        return sorted.Count == 0 ? normalizedStart : sorted[^1] + 1;
    }

    private static string? FormatGeneratedContractNumber(BigInteger sequence, DateTime date, string template)
    {
        var normalizedTemplate = NormalizeContractTemplate(template);
        if (!TryExtractSequenceToken(normalizedTemplate, out var sequenceToken))
        {
            normalizedTemplate = DefaultContractNumberTemplate;
            TryExtractSequenceToken(normalizedTemplate, out sequenceToken);
        }

        var sequenceWidth = Math.Max(1, sequenceToken.Length - 2);
        var sequenceText = sequenceWidth == 1
            ? sequence.ToString(CultureInfo.InvariantCulture)
            : sequence.ToString(CultureInfo.InvariantCulture).PadLeft(sequenceWidth, '0');

        var number = RenderContractTemplate(normalizedTemplate, date, sequenceText);
        return number.Length <= Contract.NumberMaxLength ? number : null;
    }

    private static (string Prefix, string Suffix) ContractNumberAffixes(DateTime date, string template)
    {
        TryExtractSequenceToken(template, out var sequenceToken);
        var tokenIndex = template.IndexOf(sequenceToken, StringComparison.Ordinal);
        return (RenderContractTemplate(template[..tokenIndex], date, string.Empty),
            RenderContractTemplate(template[(tokenIndex + sequenceToken.Length)..], date, string.Empty));
    }

    private static BigInteger ContractSequence(string? number, DateTime date, string template)
    {
        if (string.IsNullOrWhiteSpace(number) || number.Length > Contract.NumberMaxLength) return BigInteger.Zero;

        var (prefix, suffix) = ContractNumberAffixes(date, template);
        if (!number.StartsWith(prefix, StringComparison.Ordinal) || !number.EndsWith(suffix, StringComparison.Ordinal)) return 0;

        var middleLength = number.Length - prefix.Length - suffix.Length;
        if (middleLength <= 0) return 0;

        var middle = number.AsSpan(prefix.Length, middleLength);
        return BigInteger.TryParse(middle, NumberStyles.None, CultureInfo.InvariantCulture, out var sequence)
            ? sequence : BigInteger.Zero;
    }

    private async Task<ContractNumberingSettingsDto> GetContractNumberingSettingsAsync(CancellationToken ct)
    {
        var settings = await _db.SystemSettings.AsNoTracking()
            .Where(x => x.Key == ContractNumberStartSettingKey || x.Key == ContractNumberStrategySettingKey || x.Key == ContractNumberTemplateSettingKey)
            .ToListAsync(ct);

        var template = NormalizeContractTemplate(settings.FirstOrDefault(x => x.Key == ContractNumberTemplateSettingKey)?.Value);
        if (!TryExtractSequenceToken(template, out _)) template = DefaultContractNumberTemplate;

        return new ContractNumberingSettingsDto
        {
            StartNumber = ParsePositiveSetting(settings.FirstOrDefault(x => x.Key == ContractNumberStartSettingKey)?.Value, 1),
            AllocationStrategy = ParseContractAllocationStrategy(settings.FirstOrDefault(x => x.Key == ContractNumberStrategySettingKey)?.Value),
            Template = template,
        };
    }

    private async Task<ContractRulesSettingsDto> GetContractRulesSettingsAsync(CancellationToken ct)
    {
        var settings = await _db.SystemSettings.AsNoTracking()
            .Where(x => x.Key == ContractAutoGenerateNumberSettingKey || x.Key == ContractAllowManualNumberEditSettingKey)
            .ToListAsync(ct);

        return new ContractRulesSettingsDto
        {
            AutoGenerateWhenEmpty = ParseBoolSetting(settings.FirstOrDefault(x => x.Key == ContractAutoGenerateNumberSettingKey)?.Value, true),
            AllowManualNumberEdit = ParseBoolSetting(settings.FirstOrDefault(x => x.Key == ContractAllowManualNumberEditSettingKey)?.Value, true),
        };
    }

    private async Task UpsertSystemSettingAsync(string key, string value, DateTime nowUtc, CancellationToken ct)
    {
        var setting = await _db.SystemSettings.FirstOrDefaultAsync(x => x.Key == key, ct);
        if (setting is null)
        {
            _db.SystemSettings.Add(new SystemSetting { Key = key, Value = value, CreatedAt = nowUtc, UpdatedAt = nowUtc });
            return;
        }

        setting.Value = value;
        setting.UpdatedAt = nowUtc;
    }

    private static string NormalizeContractTemplate(string? value)
    {
        var template = string.IsNullOrWhiteSpace(value) ? DefaultContractNumberTemplate : value.Trim();
        return template
            .Replace("{yyyy}", "{YYYY}", StringComparison.OrdinalIgnoreCase)
            .Replace("{yy}", "{YY}", StringComparison.OrdinalIgnoreCase)
            .Replace("{dd}", "{DD}", StringComparison.OrdinalIgnoreCase)
            .Replace("{mm}", "{MM}", StringComparison.OrdinalIgnoreCase)
            .Replace("{nnnn}", "{NNNN}", StringComparison.OrdinalIgnoreCase)
            .Replace("{nnn}", "{NNN}", StringComparison.OrdinalIgnoreCase)
            .Replace("{nn}", "{NN}", StringComparison.OrdinalIgnoreCase)
            .Replace("{n}", "{N}", StringComparison.OrdinalIgnoreCase);
    }

    private static bool TryExtractSequenceToken(string template, out string sequenceToken)
    {
        sequenceToken = string.Empty;
        foreach (var candidate in new[] { "{NNNN}", "{NNN}", "{NN}", "{N}" })
        {
            var firstIndex = template.IndexOf(candidate, StringComparison.Ordinal);
            if (firstIndex < 0) continue;
            if (template.IndexOf(candidate, firstIndex + candidate.Length, StringComparison.Ordinal) >= 0) return false;
            var withoutCurrent = template[..firstIndex] + "{#}" + template[(firstIndex + candidate.Length)..];
            if (withoutCurrent.Contains("{NNNN}", StringComparison.Ordinal) || withoutCurrent.Contains("{NNN}", StringComparison.Ordinal) || withoutCurrent.Contains("{NN}", StringComparison.Ordinal) || withoutCurrent.Contains("{N}", StringComparison.Ordinal)) return false;
            sequenceToken = candidate;
            return true;
        }

        return false;
    }

    private static string RenderContractTemplate(string template, DateTime date, string sequenceText)
    {
        var rendered = template
            .Replace("{YYYY}", date.ToString("yyyy", CultureInfo.InvariantCulture), StringComparison.Ordinal)
            .Replace("{YY}", date.ToString("yy", CultureInfo.InvariantCulture), StringComparison.Ordinal)
            .Replace("{DD}", date.ToString("dd", CultureInfo.InvariantCulture), StringComparison.Ordinal)
            .Replace("{MM}", date.ToString("MM", CultureInfo.InvariantCulture), StringComparison.Ordinal);

        if (TryExtractSequenceToken(rendered, out var sequenceToken))
        {
            rendered = rendered.Replace(sequenceToken, sequenceText, StringComparison.Ordinal);
        }

        return rendered;
    }

    private static string ParseContractAllocationStrategy(string? value)
        => string.Equals(value, "first-free", StringComparison.OrdinalIgnoreCase) ? "first-free" : "max-plus-one";

    private static int ParsePositiveSetting(string? value, int fallback)
        => int.TryParse(value, NumberStyles.Integer, CultureInfo.InvariantCulture, out var parsed) && parsed > 0 ? parsed : fallback;

    private static bool ParseBoolSetting(string? value, bool fallback)
        => bool.TryParse(value, out var parsed) ? parsed : fallback;

    private static void ApplyLinks(
        Contract contract,
        List<(int ClientId, string? Comment)> clients,
        List<(int LegalEntityId, string? Comment)> legalEntities,
        List<int> actIds,
        List<int> invoiceIds,
        List<int> paymentIds)
    {
        foreach (var client in clients) contract.ClientContracts.Add(new ClientContract { ClientId = client.ClientId, Comment = client.Comment });
        foreach (var entity in legalEntities) contract.LegalEntityContracts.Add(new LegalEntityContract { LegalEntityId = entity.LegalEntityId, Comment = entity.Comment });
        foreach (var actId in actIds) contract.ContractActs.Add(new ContractAct { ActId = actId });
        foreach (var invoiceId in invoiceIds) contract.ContractInvoices.Add(new ContractInvoice { InvoiceId = invoiceId });
        foreach (var paymentId in paymentIds) contract.ContractPayments.Add(new ContractPayment { PaymentId = paymentId });
    }

    private static void SyncClientLinks(Contract contract, List<(int ClientId, string? Comment)> clients)
    {
        var requested = clients.ToDictionary(x => x.ClientId, x => x.Comment);
        foreach (var link in contract.ClientContracts.Where(x => !requested.ContainsKey(x.ClientId)).ToList()) contract.ClientContracts.Remove(link);
        foreach (var (clientId, comment) in requested)
        {
            var existing = contract.ClientContracts.FirstOrDefault(x => x.ClientId == clientId);
            if (existing is null) contract.ClientContracts.Add(new ClientContract { ContractId = contract.Id, ClientId = clientId, Comment = comment });
            else existing.Comment = comment;
        }
    }

    private static void SyncLegalEntityLinks(Contract contract, List<(int LegalEntityId, string? Comment)> legalEntities)
    {
        var requested = legalEntities.ToDictionary(x => x.LegalEntityId, x => x.Comment);
        foreach (var link in contract.LegalEntityContracts.Where(x => !requested.ContainsKey(x.LegalEntityId)).ToList()) contract.LegalEntityContracts.Remove(link);
        foreach (var (legalEntityId, comment) in requested)
        {
            var existing = contract.LegalEntityContracts.FirstOrDefault(x => x.LegalEntityId == legalEntityId);
            if (existing is null) contract.LegalEntityContracts.Add(new LegalEntityContract { ContractId = contract.Id, LegalEntityId = legalEntityId, Comment = comment });
            else existing.Comment = comment;
        }
    }

    private static void SyncLinks<TLink>(ICollection<TLink> existing, List<int> targetIds, int contractId, Func<int, TLink> create, Func<TLink, int, bool> match)
    {
        foreach (var link in existing.Where(link => !targetIds.Any(id => match(link, id))).ToList()) existing.Remove(link);
        foreach (var id in targetIds)
            if (!existing.Any(link => match(link, id))) existing.Add(create(id));
    }

    private async Task AssignCanonicalContractLinks(Contract contract, List<int> invoiceIds, List<int> paymentIds, CancellationToken ct)
    {
        var invoiceTargets = invoiceIds.Distinct().ToHashSet();
        var invoiceCandidates = await _db.Payments
            .Where(x => x.DocumentKind == DocumentKind.Invoice && (x.ContractId == contract.Id || invoiceTargets.Contains(x.Id)))
            .ToListAsync(ct);

        foreach (var payment in invoiceCandidates)
        {
            payment.ContractId = invoiceTargets.Contains(payment.Id) ? contract.Id : null;
        }

        var paymentTargets = paymentIds.Distinct().ToHashSet();
        var paymentCandidates = await _db.Payments
            .Where(x => x.DocumentKind != DocumentKind.Invoice && (x.ContractId == contract.Id || paymentTargets.Contains(x.Id)))
            .ToListAsync(ct);

        foreach (var payment in paymentCandidates)
        {
            payment.ContractId = paymentTargets.Contains(payment.Id) ? contract.Id : null;
        }
    }

    private static IQueryable<Contract> ApplyFilters(
        IQueryable<Contract> query,
        DateTime? from,
        DateTime? to,
        int? clientId,
        int? legalEntityId,
        int? invoiceId,
        int? actId,
        int? paymentId,
        string? status,
        string? search)
    {
        if (from.HasValue) query = query.Where(c => c.Date >= from.Value.Date);
        if (to.HasValue) query = query.Where(c => c.Date <= to.Value.Date);
        if (clientId.HasValue) query = query.Where(c => c.ClientContracts.Any(link => link.ClientId == clientId.Value));
        if (legalEntityId.HasValue) query = query.Where(c => c.LegalEntityContracts.Any(link => link.LegalEntityId == legalEntityId.Value));
        if (invoiceId.HasValue)
        {
            query = query.Where(c =>
                c.ContractInvoices.Any(link => link.InvoiceId == invoiceId.Value)
                || c.Payments.Any(payment => payment.Id == invoiceId.Value && payment.DocumentKind == DocumentKind.Invoice));
        }
        if (actId.HasValue)
        {
            query = query.Where(c =>
                c.ContractActs.Any(link => link.ActId == actId.Value)
                || c.ContractInvoices.Any(link => link.Invoice != null && link.Invoice.Acts.Any(act => act.Id == actId.Value))
                || c.Payments.Any(payment => payment.DocumentKind == DocumentKind.Invoice && payment.Acts.Any(act => act.Id == actId.Value)));
        }
        if (paymentId.HasValue)
        {
            query = query.Where(c =>
                c.ContractPayments.Any(link => link.PaymentId == paymentId.Value)
                || c.Payments.Any(payment => payment.Id == paymentId.Value && payment.DocumentKind != DocumentKind.Invoice));
        }
        if (!string.IsNullOrWhiteSpace(status))
        {
            var normalizedStatus = status.ToUpperInvariant();
            query = query.Where(c => c.Status.Trim().ToUpper() == normalizedStatus);
        }
        if (!string.IsNullOrWhiteSpace(search))
        {
            var rawTerm = search.Trim();
            var term = rawTerm.ToLower(CultureInfo.InvariantCulture);
            var upperTerm = rawTerm.ToUpper(CultureInfo.InvariantCulture);
            var titleTerm = CultureInfo.GetCultureInfo("ru-RU").TextInfo.ToTitleCase(term);
            query = query.Where(c =>
                c.Number.ToLower().Contains(term) ||
                c.Number.Contains(rawTerm) ||
                c.Number.Contains(upperTerm) ||
                c.Number.Contains(titleTerm) ||
                (c.Title != null &&
                    (c.Title.ToLower().Contains(term) ||
                     c.Title.Contains(rawTerm) ||
                     c.Title.Contains(upperTerm) ||
                     c.Title.Contains(titleTerm))) ||
                (c.Description != null &&
                    (c.Description.ToLower().Contains(term) ||
                     c.Description.Contains(rawTerm) ||
                     c.Description.Contains(upperTerm) ||
                     c.Description.Contains(titleTerm))) ||
                c.ClientContracts.Any(link =>
                    link.Client != null &&
                    (link.Client.Name.ToLower().Contains(term) ||
                     link.Client.Name.Contains(rawTerm) ||
                     link.Client.Name.Contains(upperTerm) ||
                     link.Client.Name.Contains(titleTerm) ||
                     (link.Client.Company != null &&
                        (link.Client.Company.ToLower().Contains(term) ||
                         link.Client.Company.Contains(rawTerm) ||
                         link.Client.Company.Contains(upperTerm) ||
                         link.Client.Company.Contains(titleTerm))))) ||
                c.LegalEntityContracts.Any(link =>
                    link.LegalEntity != null &&
                    (link.LegalEntity.ShortName.ToLower().Contains(term) ||
                     link.LegalEntity.ShortName.Contains(rawTerm) ||
                     link.LegalEntity.ShortName.Contains(upperTerm) ||
                     link.LegalEntity.ShortName.Contains(titleTerm) ||
                     (link.LegalEntity.FullName != null &&
                        (link.LegalEntity.FullName.ToLower().Contains(term) ||
                         link.LegalEntity.FullName.Contains(rawTerm) ||
                         link.LegalEntity.FullName.Contains(upperTerm) ||
                         link.LegalEntity.FullName.Contains(titleTerm))) ||
                     (link.LegalEntity.Inn != null && link.LegalEntity.Inn.Contains(rawTerm)) ||
                     (link.LegalEntity.Kpp != null && link.LegalEntity.Kpp.Contains(rawTerm)))));
        }
        return query;
    }

    private static IQueryable<Contract> ApplySort(IQueryable<Contract> query, string? sortBy, string? sortDir, string? dateBasis)
    {
        var descending = string.Equals(sortDir, "desc", StringComparison.OrdinalIgnoreCase);
        return sortBy?.ToLowerInvariant() switch
        {
            "activitydate" when dateBasis == "signed" => descending
                ? query.OrderByDescending(c => c.ConcludedAt).ThenByDescending(c => c.Id)
                : query.OrderBy(c => c.ConcludedAt).ThenBy(c => c.Id),
            "activitydate" when dateBasis == "terminated" => descending
                ? query.OrderByDescending(c => c.TerminationDate).ThenByDescending(c => c.Id)
                : query.OrderBy(c => c.TerminationDate).ThenBy(c => c.Id),
            "number" => descending ? query.OrderByDescending(c => c.Number) : query.OrderBy(c => c.Number),
            "amount" => descending ? query.OrderByDescending(c => c.Amount) : query.OrderBy(c => c.Amount),
            "createdat" => descending ? query.OrderByDescending(c => c.CreatedAt) : query.OrderBy(c => c.CreatedAt),
            "date" => descending ? query.OrderByDescending(c => c.Date) : query.OrderBy(c => c.Date),
            _ => query.OrderByDescending(c => c.Date).ThenByDescending(c => c.Id),
        };
    }

    private ActionResult ValidationError(string field, string message)
    {
        ModelState.AddModelError(field, message);
        return ValidationProblem(ModelState);
    }

    private static string? NormalizeContractStatusOrNull(string? value)
        => ContractStatus.Normalize(value);

    private static string NormalizeDocumentFormat(string? format)
    {
        if (string.Equals(format, "html", StringComparison.OrdinalIgnoreCase))
        {
            return "html";
        }

        if (string.Equals(format, "pdf", StringComparison.OrdinalIgnoreCase))
        {
            return "pdf";
        }

        return "word";
    }

    private static string SanitizeFilePart(string? value)
    {
        if (string.IsNullOrWhiteSpace(value))
        {
            return "contract";
        }

        foreach (var invalid in Path.GetInvalidFileNameChars())
        {
            value = value.Replace(invalid, '-');
        }

        return value.Trim();
    }

    private static List<int> NormalizeIds(IEnumerable<int>? ids) => ids?.Where(x => x > 0).Distinct().ToList() ?? [];
    private static string? Normalize(string? value) => string.IsNullOrWhiteSpace(value) ? null : value.Trim();

    private async Task<ActionResult?> RequireSectionPermissionAsync(
        string section,
        Func<RolePermission, bool> isAllowed,
        CancellationToken ct)
    {
        var principal = User;
        if (principal?.Identity?.IsAuthenticated != true)
        {
            return null;
        }

        if (await IsDatabaseAdminAsync(ct))
        {
            return null;
        }

        var userId = principal.GetUserId();
        if (!userId.HasValue)
        {
            return Forbid();
        }

        var permission = await _db.GetUserSectionPermissionAsync(userId.Value, section, ct);
        return permission is not null && permission.CanView && isAllowed(permission)
            ? null
            : Forbid();
    }

    private static ActionResult MapYandexDiskError(YandexDiskOperationException ex)
    {
        if (ex.StatusCode >= 400 && ex.StatusCode < 500)
        {
            return new BadRequestObjectResult(ex.Message);
        }

        return new ObjectResult(ex.Message)
        {
            StatusCode = StatusCodes.Status502BadGateway,
        };
    }

    private async Task<ActionResult?> ValidateFinancialActionReasonAsync(string? reason, string actionName, CancellationToken ct)
    {
        if (!await User.RequiresFinancialActionReasonAsync(_db, ct))
        {
            return null;
        }

        return string.IsNullOrWhiteSpace(reason)
            ? BadRequest($"Укажите причину {actionName}. Она будет сохранена в журнале.")
            : null;
    }

    private void ApplyAuditReason(string? reason)
    {
        if (!string.IsNullOrWhiteSpace(reason))
        {
            _db.SetAuditReason(reason);
        }
    }
}
