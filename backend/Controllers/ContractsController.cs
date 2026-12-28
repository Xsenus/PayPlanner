using System;
using System.Globalization;
using System.Linq;
using System.Linq.Expressions;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.DataProtection;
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
public partial class ContractsController : ControllerBase
{
    private const string ContractNumberStartSettingKey = "contracts.numbering.startNumber";
    private const string ContractNumberStrategySettingKey = "contracts.numbering.strategy";
    private const string ContractNumberTemplateSettingKey = "contracts.numbering.template";
    private const string ContractAutoGenerateNumberSettingKey = "contracts.rules.autoGenerateWhenEmpty";
    private const string ContractAllowManualNumberEditSettingKey = "contracts.rules.allowManualNumberEdit";
    private const string RequireSignedServiceActsOnTerminationKey = "contracts.rules.requireSignedServiceActsOnTermination";
    private const string ContractDocumentTemplatesSettingKey = ContractDocumentTemplateEngine.SettingsKey;
    private const int ContractDocumentTemplateHistoryObjectId = 2;
    private const string LegacyMainCompanySettingKey = "legalEntities.mainCompanyId";
    private const string MainCompanyIdsSettingKey = "legalEntities.mainCompanyIds";
    private const string DefaultMainCompanyIdSettingKey = "legalEntities.defaultMainCompanyId";
    private const string DefaultContractNumberTemplate = "{N}-{DD}/{MM}-{YY}";
    private const string ContractTerminationClientEmailsEnabledKey = "notifications.email.contractTerminationClientEnabled";

    private static readonly IDataProtectionProvider FallbackDataProtection = new EphemeralDataProtectionProvider();
    private const string UseTerminationAction = "Откройте карточку договора и выберите «Расторгнуть», чтобы указать дату и условия.";
    private const string TerminationDraftChanged = "Черновик расторжения изменился. Откройте сохранённый черновик и проверьте условия.";
    private readonly IDataProtector _terminationVersions;
    private readonly PaymentContext _db;
    private readonly IDocumentSellerService _documentSeller;
    private readonly IFormRequirementsService _formRequirements;
    private readonly IInvoiceDocumentPdfService? _invoiceDocumentPdfService;
    private readonly IEmailService? _emailService;
    private readonly INotificationService? _notificationService;
    private readonly IYandexDiskService? _yandexDiskService;
    private readonly ICaseDocumentStorage? _caseDocumentStorage;
    private readonly IProductStorageReader? _productStorageReader;

    public ContractsController(
        PaymentContext db,
        IFormRequirementsService formRequirements,
        IInvoiceDocumentPdfService? invoiceDocumentPdfService = null,
        IEmailService? emailService = null,
        INotificationService? notificationService = null,
        IYandexDiskService? yandexDiskService = null,
        IDocumentSellerService? documentSellerService = null,
        IDataProtectionProvider? dataProtectionProvider = null,
        ICaseDocumentStorage? caseDocumentStorage = null,
        IProductStorageReader? productStorageReader = null)
    {
        _db = db;
        _terminationVersions = (dataProtectionProvider ?? FallbackDataProtection).CreateProtector("contract-termination-review.v2");
        _documentSeller = documentSellerService ?? new DocumentSellerService(db);
        _formRequirements = formRequirements;
        _invoiceDocumentPdfService = invoiceDocumentPdfService;
        _emailService = emailService;
        _notificationService = notificationService;
        _yandexDiskService = yandexDiskService;
        _caseDocumentStorage = caseDocumentStorage;
        _productStorageReader = productStorageReader;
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
        [FromQuery] int? legalEntityId = null)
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

        var query = ApplySort(ApplyFilters(BuildContractsListCountQuery(visibility), from, to, clientId, legalEntityId, invoiceId, actId, paymentId, normalizedStatus, search), sortBy, sortDir);
        var total = await query.CountAsync(ct);
        var items = await ApplySort(ApplyFilters(BuildContractsListCountQuery(visibility), from, to, clientId, legalEntityId, invoiceId, actId, paymentId, normalizedStatus, search), sortBy, sortDir)
            .AsSplitQuery()
            .Skip((page - 1) * pageSize)
            .Take(pageSize)
            .Select(MapToDtoExpression)
            .ToListAsync(ct);
        await ApplyFinancialSummariesAsync(items, ct);
        return Ok(new { items, total, page, pageSize });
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
                .Select(contract => new
                {
                    contract.SellerSnapshotPolicy,
                    contract.SellerSnapshotJson,
                    HasTerminationRefund = contract.Status == ContractStatus.Terminated
                        && _db.ContractTerminationRefunds.Any(refund => _db.ContractTerminationProcesses
                            .Any(process => process.Id == refund.ProcessId && process.ContractId == contract.Id)),
                    HasTerminationBalanceCredit = contract.Status == ContractStatus.Terminated
                        && _db.ContractTerminationBalanceCredits.Any(credit => credit.BalanceTransactionId.HasValue
                            && _db.ContractTerminationProcesses.Any(process => process.Id == credit.ProcessId && process.ContractId == contract.Id)),
                    WaitingForTerminationConfirmation = contract.Status != ContractStatus.Cancelled
                        && contract.Status != ContractStatus.Terminated
                        && _db.ContractTerminationConfirmationRequests.Any(request => request.Process.ContractId == contract.Id
                            && request.DeliveryState != ContractTerminationConfirmationRequest.Unavailable
                            && request.Process.CompletedAtUtc == null && request.Process.ConfirmationDocumentId == null),
                }).SingleOrDefaultAsync(ct);
            if (sellerInfo is not null)
            {
                dto.SellerSnapshotPolicy = sellerInfo.SellerSnapshotPolicy;
                dto.WaitingForTerminationConfirmation = sellerInfo.WaitingForTerminationConfirmation;
                dto.HasTerminationRefund = sellerInfo.HasTerminationRefund;
                dto.HasTerminationBalanceCredit = sellerInfo.HasTerminationBalanceCredit;
                dto.SellerSnapshotInfo = SellerLegalEntityComposer.ReadMetadata(sellerInfo.SellerSnapshotJson);
            }
            await ApplyFinancialSummariesAsync([dto], ct);
        }
        return dto is null ? NotFound() : Ok(dto);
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
        if (!request.IncludeWorkOrderReference.HasValue)
            storage.IncludeWorkOrderReference = (await GetContractDocumentTemplateSettingsAsync(ct)).IncludeWorkOrderReference;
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
        var dto = await MapToDtoAsync(updatedContract, ct);
        return Ok(dto);
    }

    [HttpGet("{id:int}/termination-cases")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<ActionResult<ContractTerminationCasesDto>> GetTerminationCases(
        int id, [FromQuery] string? search, [FromQuery] int page = 1, CancellationToken ct = default,
        [FromQuery] bool linkedForWorkDispute = false, [FromQuery] int? workDisputeCaseId = null)
    {
        if (await CheckTerminationWriteAccessAsync(id, ct) is { } denied) return denied;
        var access = await _db.ResolveSectionAccessAsync(User, RolePermissionCatalog.Cases, ct);
        if (access?.Permission?.CanView != true) return Forbid();

        const int pageSize = 30;
        var cases = EligibleTerminationCases(id, access.Visibility);
        if (linkedForWorkDispute || workDisputeCaseId.HasValue)
        {
            var confirmationCaseId = await ActiveTerminationDrafts(id).AsNoTracking()
                .Select(item => item.ConfirmationCaseId).SingleOrDefaultAsync(ct);
            cases = cases.Where(item => (item.Id == confirmationCaseId || item.ClientCaseContracts.Any(link => link.ContractId == id))
                && (!workDisputeCaseId.HasValue || item.Id == workDisputeCaseId.Value));
        }
        var query = Normalize(search);
        if (query?.Length > 200) return BadRequest("Уточните поиск по делу.");
        if (query is not null)
            cases = cases.Where(item => item.Title.Contains(query) || (item.CaseNumber != null && item.CaseNumber.Contains(query)));
        var canUpload = access.Permission.CanEdit;
        var rows = await cases.OrderByDescending(item => item.ClientCaseContracts.Any(link => link.ContractId == id))
            .ThenByDescending(item => item.Id)
            .Skip((Math.Clamp(page, 1, 100_000) - 1) * pageSize).Take(pageSize + 1)
            .Select(item => new ContractTerminationCaseDto(item.Id, item.Title, item.CaseNumber, canUpload))
            .ToListAsync(ct);
        return Ok(new ContractTerminationCasesDto(rows.Take(pageSize).ToArray(), rows.Count > pageSize));
    }

    [HttpGet("{id:int}/termination-check")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<ActionResult<ContractTerminationCheckDto>> GetTerminationCheck(int id, CancellationToken ct)
    {
        var visibility = await ResolveContractsVisibilityAsync(ct);
        if (visibility is null) return MissingContractsVisibilityResult();
        if (await RequireSectionPermissionAsync(RolePermissionCatalog.Contracts, permission => permission.CanEdit, ct) is { } forbidden)
            return forbidden;

        var contract = await BuildContractDetailQuery(visibility).AsNoTrackingWithIdentityResolution()
            .FirstOrDefaultAsync(item => item.Id == id, ct);
        if (contract is null) return NotFound();

        var reversals = await ReadTerminationReversalsAsync(contract, ct);
        var debts = GetTerminationDebts(contract, reversals);
        var accountsVisibility = await RequireSectionPermissionAsync(RolePermissionCatalog.Accounts, permission => permission.CanView, ct) is null
            ? await _db.ResolveDataVisibilityAsync(User, RolePermissionCatalog.Accounts, ct)
            : null;
        var showAmounts = await CanReadTerminationPaymentsAsync(accountsVisibility, debts.Select(debt => debt.PaymentId).ToArray(), ct);
        var invoices = await BuildTerminationInvoiceReviewAsync(contract, accountsVisibility, reversals, ct);
        var suspensions = invoices?.Count > 0 ? await ReadActiveInstallmentSuspensionsAsync(contract, ct) : null;
        var canEditInstallmentDecisions = (invoices?.Any(CanPlanTerminationInstallments) == true || suspensions?.Count > 0)
            && (await _db.ResolveSectionAccessAsync(User, RolePermissionCatalog.Accounts, ct, requireApprovedUser: true))?.Permission
                is { CanView: true, CanEdit: true };
        if (invoices is not null && suspensions?.Count > 0)
        {
            var invoiceIds = GetContractInvoicePayments(contract).Where(item => item.InvoiceId.HasValue)
                .ToDictionary(item => item.Id, item => item.InvoiceId!.Value);
            invoices = invoices.Select(invoice => invoiceIds.TryGetValue(invoice.PaymentId, out var invoiceId)
                && suspensions.TryGetValue(invoiceId, out var suspension)
                    ? invoice with { InstallmentSuspension = MapInstallmentSuspension(suspension, canEditInstallmentDecisions && suspension.ContractId == id) }
                    : invoice).ToArray();
        }
        var source = BuildTerminationSnapshot(contract, debts, reversals);
        var draft = IsTerminationClosed(contract) ? null
            : await ActiveTerminationDrafts(id).AsNoTracking().SingleOrDefaultAsync(ct);
        return Ok(new ContractTerminationCheckDto
        {
            HasUnpaidInvoices = debts.Length != 0,
            UnpaidInvoiceCount = showAmounts ? debts.Length : null,
            UnpaidInvoiceAmount = showAmounts ? debts.Sum(item => item.Amount) : null,
            Invoices = invoices,
            CanEditInstallmentDecisions = canEditInstallmentDecisions,
            Version = TerminationActorProtector().Protect(source.Fingerprint),
            Draft = draft is null ? null : await ReadTerminationDraftAsync(draft, source.Fingerprint, ct, invoices is not null),
        });
    }

    [HttpGet("{id:int}/termination-confirmation/preview")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<ActionResult<ContractTerminationConfirmationPreviewDto>> GetTerminationConfirmationPreview(
        int id, [FromQuery] int caseId, [FromQuery] DateTime date, CancellationToken ct)
    {
        if (await CheckTerminationWriteAccessAsync(id, ct) is { } denied) return denied;
        if (date == default) return ValidationError(nameof(date), "Укажите дату расторжения.");
        var contract = await LoadEditableContractAsync(id, ct);
        if (contract is null) return NotFound();
        if (IsTerminationClosed(contract)) return Conflict(new { message = "Договор уже закрыт." });
        var recipient = await ResolveConfirmationRecipientAsync(id, caseId, ct);
        if (recipient is null) return BadRequest("Выберите доступное для редактирования дело с email контрагента.");
        var letter = BuildConfirmationLetter(recipient, contract.Number, ContractDomainService.NormalizeLocalDate(date));
        return Ok(new ContractTerminationConfirmationPreviewDto(caseId, letter.Recipient, letter.Subject, letter.Body,
            ConfirmationPreviewProtector().Protect(ConfirmationLetterFingerprint(id, letter))));
    }

    [HttpPost("{id:int}/termination-confirmation/request")]
    public async Task<ActionResult<ContractTerminationConfirmationRequestDto>> RequestTerminationConfirmation(
        int id, [FromBody] RequestContractTerminationConfirmation request, CancellationToken ct)
    {
        if (!ModelState.IsValid) return ValidationProblem(ModelState);
        if (User.GetUserId() is not { } actorId) return Unauthorized();
        if (await CheckTerminationWriteAccessAsync(id, ct) is { } denied) return denied;
        if (_emailService is null) return StatusCode(503, new { message = "Отправка почты недоступна." });
        if (request.TerminationDate == default) return ValidationError(nameof(request.TerminationDate), "Укажите дату расторжения.");
        var terms = Normalize(request.Terms);
        if (terms is null) return ValidationError(nameof(request.Terms), "Укажите условия расторжения.");
        var date = ContractDomainService.NormalizeLocalDate(request.TerminationDate);
        var reviewed = ReadTerminationFingerprint(request.ReviewedVersion);
        ConfirmationLetter? letterToSend = null;
        var reserved = await FinancialSourceLease.RunAsync<ContractTerminationConfirmationRequestDto>(_db, async lease =>
        {
            await lease.AcquireTerminationDeliveryAsync(id, request.CaseId, ct);
            var contract = await LoadEditableContractDetailAsync(id, ct);
            if (contract is null) return NotFound();
            if (await RequireSectionPermissionAsync(RolePermissionCatalog.Contracts, permission => permission.CanEdit, ct) is { } forbidden)
                return forbidden;
            if (IsTerminationClosed(contract)) return Conflict(new { message = "Договор уже закрыт." });
            var recipient = await ResolveConfirmationRecipientAsync(id, request.CaseId, ct);
            if (recipient is null) return BadRequest("Выберите доступное для редактирования дело с email контрагента.");
            var draft = await ActiveTerminationDrafts(id).SingleOrDefaultAsync(ct);
            if (draft?.ConfirmationDocumentId.HasValue == true)
                return Conflict(new { message = "Подтверждение уже приложено. Можно продолжить расторжение." });
            if (draft is not null)
            {
                var current = await _db.ContractTerminationConfirmationRequests.AsNoTracking()
                    .SingleOrDefaultAsync(item => item.ProcessId == draft.Id
                        && item.DeliveryState != ContractTerminationConfirmationRequest.Unavailable, ct);
                if (current is not null) return Ok(MapConfirmationRequest(current, false));
            }
            if (!MatchesTerminationDraft(draft, request.DraftId, request.DraftVersion))
                return Conflict(new { message = TerminationDraftChanged });

            var letter = BuildConfirmationLetter(recipient, contract.Number, date);
            if (!MatchesConfirmationPreview(id, letter, request.PreviewVersion))
                return Conflict(new { message = "Данные письма изменились. Откройте новый предпросмотр." });
            var now = DateTime.UtcNow;
            draft ??= StartTerminationProcess(id, now);
            var reversals = await ReadTerminationReversalsAsync(contract, ct);
            WriteTerminationProcess(draft, date, terms, request.Reason, request.FinancialTerms,
                BuildTerminationSnapshot(contract, GetTerminationDebts(contract, reversals), reversals), reviewed, now);
            var dueAt = await WorkingDayDeadline.CalculateAsync(_db, now, actorId, days: 3, ct);
            var delivery = new ContractTerminationConfirmationRequest
            {
                Id = Guid.NewGuid(),
                Process = draft,
                CaseId = request.CaseId,
                RequestedByUserId = actorId,
                RequestedAtUtc = now,
                ReplyDueAtUtc = dueAt,
                TerminationDate = date,
                Task = MakeTerminationConfirmationTask(contract, recipient, actorId, now, dueAt),
            };
            _db.ContractTerminationConfirmationRequests.Add(delivery);
            await _db.SaveChangesAsync(ct);
            await lease.CommitAsync(ct);
            letterToSend = letter;
            return Ok(MapConfirmationRequest(delivery, false));
        }, ct);

        if (letterToSend is null || reserved.Result is not OkObjectResult { Value: ContractTerminationConfirmationRequestDto pending })
            return reserved;

        // The intent and control task are already durable. Do not repeat an attempt
        // with an unknown SMTP outcome, including after a lost browser response.
        using var sendTimeout = new CancellationTokenSource(ConfirmationDeliveryTimeout);
        var state = ContractTerminationConfirmationRequest.Unavailable;
        try
        {
            var recipient = await ResolveConfirmationRecipientAsync(id, request.CaseId, sendTimeout.Token);
            if (recipient?.Email == letterToSend.Recipient
                && await CheckTerminationWriteAccessAsync(id, sendTimeout.Token) is null
                && await _db.ContractTerminationConfirmationRequests.AsNoTracking().AnyAsync(item =>
                    item.Id == pending.Id && item.DeliveryState == ContractTerminationConfirmationRequest.Sending
                    && item.Process.CompletedAtUtc == null && item.Process.ConfirmationDocumentId == null
                    && _db.Contracts.Any(contract => contract.Id == item.Process.ContractId
                        && contract.Status != ContractStatus.Cancelled && contract.Status != ContractStatus.Terminated), sendTimeout.Token))
            {
                state = await _emailService.SendOperationalEmailAsync(letterToSend.Recipient, letterToSend.Subject,
                    letterToSend.Body, sendTimeout.Token)
                    ? ContractTerminationConfirmationRequest.Sent : ContractTerminationConfirmationRequest.Unavailable;
            }
        }
        catch
        {
            state = ContractTerminationConfirmationRequest.Uncertain;
        }

        using var receiptTimeout = new CancellationTokenSource(TimeSpan.FromSeconds(10));
        try
        {
            return await RecordConfirmationOutcomeAsync(id, request.CaseId, pending, state, receiptTimeout.Token);
        }
        catch (OperationCanceledException) when (receiptTimeout.IsCancellationRequested) { return Ok(pending); }
    }

    private async Task<ActionResult<ContractTerminationConfirmationRequestDto>> RecordConfirmationOutcomeAsync(
        int contractId, int caseId, ContractTerminationConfirmationRequestDto pending, string state, CancellationToken ct)
    {
        var result = await FinancialSourceLease.RunAsync<ContractTerminationConfirmationRequestDto>(_db, async lease =>
        {
            await lease.AcquireTerminationDeliveryAsync(contractId, caseId, ct);
            var delivery = await _db.ContractTerminationConfirmationRequests
                .Include(item => item.Process).Include(item => item.Task)
                .SingleOrDefaultAsync(item => item.Id == pending.Id && item.Process.ContractId == contractId, ct);
            if (delivery is null) return NotFound();
            if (delivery.DeliveryState == ContractTerminationConfirmationRequest.Sending)
            {
                var now = DateTime.UtcNow;
                delivery.DeliveryState = state;
                delivery.DeliveryCheckedAtUtc = now;
                if (state == ContractTerminationConfirmationRequest.Unavailable && delivery.Task is { } task
                    && task.Status is not ("done" or "cancelled"))
                {
                    task.Status = "cancelled";
                    task.Result = "Почтовая отправка недоступна. Запрос можно отправить после проверки настроек.";
                    task.UpdatedAt = now;
                    task.StatusTransitionToken = Guid.NewGuid().ToString("N");
                }
                await _db.SaveChangesAsync(ct);
            }
            await lease.CommitAsync(ct);
            return Ok(MapConfirmationRequest(delivery, delivery.Process.ConfirmationDocumentId.HasValue));
        }, ct);
        return result.Result is ConflictObjectResult ? Ok(pending) : result;
    }

    [HttpPut("{id:int}/termination-draft")]
    public async Task<ActionResult<ContractTerminationDraftDto>> SaveTerminationDraft(
        int id, [FromBody] SaveContractTerminationDraftRequest request, CancellationToken ct)
    {
        if (!ModelState.IsValid) return ValidationProblem(ModelState);
        if (await CheckTerminationWriteAccessAsync(id, ct) is { } denied) return denied;
        if (request.TerminationDate == default(DateTime))
            return ValidationError(nameof(request.TerminationDate), "Укажите корректную дату расторжения.");
        if (request.ConfirmationDocumentId is <= 0 || (request.ClearConfirmation && request.ConfirmationDocumentId.HasValue))
            return ValidationError(nameof(request.ConfirmationDocumentId), "Укажите один документ для подтверждения.");
        var evidence = await ReadAvailableTerminationEvidenceAsync(id, request.ConfirmationDocumentId, ct);
        if (request.ConfirmationDocumentId.HasValue && evidence is null)
            return BadRequest(InvalidTerminationConfirmation);

        var reviewed = ReadTerminationFingerprint(request.ReviewedVersion);
        // An expired preview cannot be treated as reviewed, but users can still save their draft.
        return await FinancialSourceLease.RunAsync<ContractTerminationDraftDto>(_db, async lease =>
        {
            await lease.AcquireContractTerminationAsync(id, ct);
            var contract = await LoadEditableContractDetailAsync(id, ct);
            if (contract is null) return NotFound();
            if (await RequireSectionPermissionAsync(RolePermissionCatalog.Contracts, permission => permission.CanEdit, ct) is { } forbidden)
                return forbidden;
            if (IsTerminationClosed(contract))
                return Conflict(new { message = "Статус договора изменился. Обновите карточку." });

            var draft = await ActiveTerminationDrafts(id).SingleOrDefaultAsync(ct);
            if (!MatchesTerminationDraft(draft, request.DraftId, request.DraftVersion))
                return Conflict(new { message = TerminationDraftChanged });

            if (await ConflictsWithPostedReversalBasisAsync(draft, ContractDomainService.NormalizeLocalDate(request.TerminationDate),
                request.ClearConfirmation ? null : evidence?.Id ?? draft?.ConfirmationDocumentId,
                request.ClearConfirmation ? null : evidence?.Version ?? draft?.ConfirmationDocumentVersion, ct))
                return Conflict(new { message = PostedReversalBasisChanged });
            var reversals = await ReadTerminationReversalsAsync(contract, ct);
            var source = BuildTerminationSnapshot(contract, GetTerminationDebts(contract, reversals), reversals);
            if (request.InstallmentDecisions is { } decisions
                && await ValidateTerminationInstallmentDecisionsAsync(contract, decisions, reviewed, source.Fingerprint, reversals, ct) is { } decisionError)
                return decisionError;

            if (evidence is not null && !await PinTerminationEvidenceAsync(lease, id, evidence, ct))
                return Conflict(new { message = InvalidTerminationConfirmation });
            var now = DateTime.UtcNow;
            draft ??= StartTerminationProcess(id, now);
            WriteTerminationProcess(draft, request.TerminationDate, request.Terms, request.Reason, request.FinancialTerms,
                source, reviewed, now);
            if (request.InstallmentDecisions is { } installmentDecisions)
            {
                draft.InstallmentDecisionPlanJson = installmentDecisions.Length == 0 ? null : JsonSerializer.Serialize(
                    new TerminationInstallmentPlan(source.Fingerprint, installmentDecisions.OrderBy(item => item.PaymentId).ToArray()));
                if (installmentDecisions.Any(item => item.Action != ContractTerminationInstallmentDecision.KeepActive)
                    && ReadTerminationPackageJson<SavedTerminationWork>(draft.WorkReviewJson) is { DebtDisposition: not null } work)
                    draft.WorkReviewJson = JsonSerializer.Serialize(work with { DebtDisposition = null });
            }
            if (request.ClearConfirmation || evidence is not null)
            {
                WriteTerminationEvidence(draft, evidence);
                await SyncTerminationConfirmationTaskAsync(draft, now, ct);
            }
            var dto = await ReadTerminationDraftAsync(draft, source.Fingerprint, ct, request.InstallmentDecisions is not null);
            await _db.SaveChangesAsync(ct);
            await lease.CommitAsync(ct);
            return Ok(dto);
        }, ct);
    }

    [HttpPut("{id:int}/termination-installments/{paymentId:int}/suspension")]
    public Task<ActionResult<ContractTerminationScheduleStateDto>> ChangeTerminationInstallmentSuspension(
        int id, int paymentId, [FromBody] ChangeTerminationInstallmentSuspensionRequest request, CancellationToken ct)
        => ChangeInstallmentSuspensionAsync(id, paymentId, request, ct);

    [HttpPost("{id:int}/termination-invoices/{paymentId:int}/settlement-preview")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public Task<ActionResult<ContractTerminationSettlementPreviewDto>> GetTerminationSettlementPreview(
        int id, int paymentId, [FromBody] PreviewTerminationSettlementRequest request, CancellationToken ct)
        => PreviewTerminationSettlementAsync(id, paymentId, request.ReviewedVersion, ct);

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
        var dto = await MapToDtoAsync(updatedContract, ct);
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
        var dto = await MapToDtoAsync(updatedContract, ct);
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

        if (status != ContractStatus.Cancelled) return await UpdateStatusCoreAsync(id, request, status, null, ct);
        if (await CheckTerminationWriteAccessAsync(id, ct) is { } denied) return denied;
        return await FinancialSourceLease.RunAsync<ContractDto>(_db, async lease =>
        {
            await lease.AcquireContractTerminationAsync(id, ct);
            return await UpdateStatusCoreAsync(id, request, status, lease, ct);
        }, ct);
    }

    private async Task<ActionResult<ContractDto>> UpdateStatusCoreAsync(int id, UpdateNamedStatusRequest request, string status,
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
        if (status == ContractStatus.Terminated)
        {
            return originalStatus == ContractStatus.Terminated ? Ok(await MapToDtoAsync(contract, ct)) : BadRequest(UseTerminationAction);
        }
        if (status == ContractStatus.Cancelled && await ContractScheduleReplacements(id).AnyAsync(ct))
            return Conflict(new { message = LockedTerminationSchedule });
        if (status == ContractStatus.Cancelled && await InvoiceInstallmentSuspensions.HasActiveForContractAsync(_db, id, ct))
            return Conflict(new { message = InvoiceInstallmentSuspensions.ResumeBeforeClosing });

        var reason = Normalize(request.Reason);
        var statusChanged = !string.Equals(contract.Status, status, StringComparison.OrdinalIgnoreCase);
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

        var dto = await MapToDtoAsync(updatedContract, ct);
        return Ok(dto);
    }

    [HttpPost("{id:int}/terminate")]
    public async Task<ActionResult<ContractDto>> Terminate(int id, [FromBody] TerminateContractRequest request, CancellationToken ct)
    {
        if (!ModelState.IsValid) return ValidationProblem(ModelState);
        if (request.TerminationDate == default) return ValidationError(nameof(request.TerminationDate), "Дата расторжения обязательна.");

        var terms = Normalize(request.Terms);
        if (terms is null) return ValidationError(nameof(request.Terms), "Условия расторжения обязательны.");
        var terminationReason = Normalize(request.Reason);
        var reasonError = await ValidateFinancialActionReasonAsync(terminationReason, "расторжения договора", ct);
        if (reasonError is not null)
        {
            return reasonError;
        }

        if (await CheckTerminationWriteAccessAsync(id, ct) is { } denied) return denied;
        if (string.IsNullOrWhiteSpace(request.ExpectedVersion))
            return BadRequest("Сначала проверьте счета договора и подтвердите условия расторжения.");
        var expectedFingerprint = ReadTerminationFingerprint(request.ExpectedVersion);
        if (expectedFingerprint is null)
            return Conflict(new { message = "Повторно проверьте счета договора перед расторжением." });
        var evidence = await ReadAvailableTerminationEvidenceAsync(id, request.ConfirmationDocumentId, ct);
        var closingEvidence = evidence is null ? null
            : await ReadAvailableTerminationClosingProofAsync(id, request.DraftId, request.ReconciliationVersionId, request.SignatureExceptionId, ct);
        var balancePreparation = closingEvidence is null ? null
            : await ReadTerminationBalancePreparationAsync(id, request.DraftId, ct);
        var balanceConsent = balancePreparation?.Consent;
        var closingEvidenceError = request.SignatureExceptionId.HasValue ? SignatureExceptionFileRequired : SignedTerminationActUnavailable;

        return await FinancialSourceLease.RunAsync<ContractDto>(_db, async lease =>
        {
            await lease.AcquireContractTerminationAsync(id, balancePreparation?.TargetContractId, ct);
            var contract = await LoadEditableContractDetailAsync(id, ct);
            if (contract is null) return NotFound();
            if (await RequireSectionPermissionAsync(RolePermissionCatalog.Contracts, permission => permission.CanEdit, ct) is { } forbidden)
                return forbidden;
            if (IsTerminationClosed(contract))
                return Conflict(new { message = "Статус договора изменился. Обновите карточку." });

            var draft = await ActiveTerminationDrafts(id).SingleOrDefaultAsync(ct);
            if (!MatchesTerminationDraft(draft, request.DraftId, request.DraftVersion))
                return Conflict(new { message = TerminationDraftChanged });
            var reversals = await ReadTerminationReversalsAsync(contract, ct);
            var debts = GetTerminationDebts(contract, reversals);
            var source = BuildTerminationSnapshot(contract, debts, reversals);
            if (!string.Equals(expectedFingerprint, source.Fingerprint, StringComparison.Ordinal))
                return Conflict(new { message = "Сведения о договоре или неоплаченных счетах изменились. Проверьте условия и подтвердите расторжение ещё раз." });

            var financialTerms = Normalize(request.FinancialTerms);
            if (debts.Length != 0 && financialTerms is null)
                return BadRequest("По договору есть неоплаченные счета. Заполните финансовые условия расторжения.");

            if (request.ConfirmationDocumentId is null)
                return BadRequest("Приложите письменное подтверждение клиента: письмо или подписанное соглашение.");
            if (evidence is null)
                return BadRequest(InvalidTerminationConfirmation);
            if (await ConflictsWithPostedReversalBasisAsync(draft, ContractDomainService.NormalizeLocalDate(request.TerminationDate),
                evidence.Id, evidence.Version, ct))
                return Conflict(new { message = PostedReversalBasisChanged });
            if (await InvoiceInstallmentSuspensions.HasActiveForContractAsync(_db, id, ct))
                return Conflict(new { message = InvoiceInstallmentSuspensions.ResumeBeforeClosing });
            var work = ReadTerminationPackageJson<SavedTerminationWork>(draft?.WorkReviewJson);
            if (work?.Result is not { Difference: > 0m, ConfirmedAtUtc: not null } && HasOutstandingTerminationInstallments(contract, reversals))
                return BadRequest("Сначала завершите сверку по оставшимся взносам в разделе «Счета». До этого расторжение можно сохранить как черновик.");
            var normalizedDate = ContractDomainService.NormalizeLocalDate(request.TerminationDate);
            var terminationDay = DateOnly.FromDateTime(normalizedDate);
            if (draft is null || request.ReconciliationVersionId is null)
                return Conflict(new { message = SignedTerminationActRequired });
            if (closingEvidence is null) return Conflict(new { message = closingEvidenceError });
            await lease.AcquireTerminationEvidenceAsync([evidence.CaseId, closingEvidence.CaseId, balanceConsent?.CaseId ?? 0],
                [evidence.Id, closingEvidence.Id, balanceConsent?.Id ?? 0], ct);
            if (await ReadTerminationEvidenceAsync(id, evidence.Id, ct) != evidence)
                return Conflict(new { message = InvalidTerminationConfirmation });

            if (await RequireTerminationServiceActAsync(contract, draft, lease, ct) is { } serviceActError)
                return serviceActError;
            // The work review already locked its acts. Also lock them for closures without a work review.
            var actLease = draft.WorkReviewJson is null ? lease : null;
            var currentAct = request.SignatureExceptionId is Guid approvalId
                ? await ResolveTerminationSignatureExceptionActAsync(contract, draft, terminationDay, approvalId, ct, actLease)
                : await ResolveCurrentSignedTerminationActAsync(contract, draft, terminationDay, ct, actLease: actLease);
            if (currentAct.Result is { } actError) return actError;
            var approvedAct = currentAct.Value!;
            if (approvedAct.VersionId != request.ReconciliationVersionId) return Conflict(new { message = SignedTerminationActChanged });
            var signatureAccess = await ReadTerminationSignatureCaseAccessAsync(write: false, ct);
            if (signatureAccess is null || await ReadRecordedTerminationClosingEvidenceAsync(id, approvedAct.VersionId,
                    approvedAct.Target, signatureAccess, approvedAct.SignatureExceptionId, ct) != closingEvidence)
                return Conflict(new { message = closingEvidenceError });
            if (await CheckServiceActSignaturesForClosureAsync(approvedAct, ct) is { } signatureError) return signatureError;
            if (await CheckTerminationDebtDispositionAsync(contract, draft, work, approvedAct, closingEvidence, reversals, ct) is { } debtError)
                return debtError;
            if (await CheckTerminationOverpaymentAsync(contract, draft, work, approvedAct, closingEvidence, balancePreparation, post: true, ct) is { } refundError)
                return refundError;

            var originalStatus = contract.Status;
            var originalValidUntil = contract.ValidUntil;
            var originalAmount = contract.Amount;
            contract.Status = ContractStatus.Terminated;
            contract.TerminationDate = normalizedDate;
            contract.TerminationReason = terminationReason;
            contract.TerminationTerms = terms;
            contract.TerminationFinancialTerms = financialTerms;
            var now = DateTime.UtcNow;
            contract.UpdatedAt = now;
            WriteTerminationProcess(draft, normalizedDate, terms, terminationReason, financialTerms, source, expectedFingerprint, now);
            WriteTerminationEvidence(draft, evidence);
            draft.CompletedAtUtc = now;
            RecordTerminationClosingAct(id, draft.Id, terminationDay, approvedAct, closingEvidence, now);
            if (approvedAct.SignatureExceptionId.HasValue)
                await CompleteTerminationSignatureExceptionAsync(approvedAct.VersionId, closingEvidence.CaseId, now, ct);
            await SyncTerminationConfirmationTaskAsync(draft, now, ct);
            ApplyAuditReason(terminationReason);

            await _db.SaveChangesAsync(ct);
            await lease.CommitAsync(ct);
            await SendContractTerminationNotificationAsync(contract, ct);

            var updatedContract = await BuildContractDetailQuery().FirstAsync(c => c.Id == contract.Id, ct);
            await NotifyContractChangedAsync(
                updatedContract,
                BuildContractChangeLabels(originalStatus, updatedContract.Status, originalValidUntil, updatedContract.ValidUntil, originalAmount, updatedContract.Amount),
                ct);
            var dto = await MapToDtoAsync(updatedContract, ct);
            if (work?.Result is { Difference: < 0m, ConfirmedAtUtc: not null })
            {
                dto.HasTerminationBalanceCredit = balanceConsent is not null;
                dto.HasTerminationRefund = !dto.HasTerminationBalanceCredit || balancePreparation?.HasRefund == true;
            }
            return Ok(dto);
        }, ct);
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
            if (await InvoiceInstallmentSuspensions.HasActiveForContractAsync(_db, id, ct))
                return Conflict(new { message = InvoiceInstallmentSuspensions.ResumeBeforeClosing });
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
            if (await HasCorrectionHistoryAsync(id, ct)) return Conflict(new { message = CorrectionHistoryConflict });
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
            var dto = await MapToDtoAsync(updatedContract, ct);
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
        if (request.RequireSignedServiceActsOnTermination is bool requireSignedActs)
            await UpsertSystemSettingAsync(RequireSignedServiceActsOnTerminationKey, requireSignedActs.ToString().ToLowerInvariant(), now, ct);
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
            Number = number,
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

        var missingCreate = await _formRequirements.GetMissingFieldsAsync("contracts", request, ct);
        if (missingCreate.Count > 0) return BadRequest(new { message = "Не заполнены обязательные поля", missingFields = missingCreate });
        if (!ModelState.IsValid) return ValidationProblem(ModelState);
        return await FinancialSourceLease.RunAsync<ContractDto>(_db, async lease =>
        {
            await lease.AcquireContractAsync(null, request, ct);
            if (await RequireSectionPermissionAsync(RolePermissionCatalog.Contracts, permission => permission.CanCreate, ct) is { } changedPermission)
                return changedPermission;

            var normalized = await ValidateAndNormalizePayload(request, null, ct);
            if (normalized.Error is not null) return normalized.Error;
            var changes = await PlanPaymentLinksAsync(null, normalized.PaymentIds, ct);
            if (changes is null) return Conflict(new { message = PostedContractConflict });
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
            await AssignCanonicalInvoicesAsync(contract, normalized.InvoiceIds, ct);
            changes.Apply(contract.Id);
            await _db.SaveChangesAsync(ct);
            await lease.CommitAsync(ct);
            _db.ChangeTracker.Clear();
            var createdContract = await BuildContractDetailQuery().FirstAsync(c => c.Id == contract.Id, ct);
            await NotifyContractCreatedAsync(createdContract, ct);
            var dto = await MapToDtoAsync(createdContract, ct);
            return Created($"/api/contracts/{dto.Id}", dto);
        }, ct);
    }

    [HttpPut("{id:int}/client-card")]
    public Task<ActionResult<ContractDto>> UpdateFromClientCard(int id, [FromBody] ClientCardContractRequest request, CancellationToken ct)
        => Update(id, request, ct);

    [HttpPut("{id:int}")]
    public async Task<ActionResult<ContractDto>> Update(int id, [FromBody] UpsertContractRequest request, CancellationToken ct)
    {
        var compact = request as ClientCardContractRequest;
        if (compact is not null)
        {
            // The compact form does not edit document links. Lock and read them from this contract,
            // not from a previously loaded client list or arbitrary IDs in the submitted payload.
            request.ActIds = [];
            request.InvoiceIds = [];
            request.PaymentIds = [];
        }
        if (compact is null)
        {
            var missingUpdate = await _formRequirements.GetMissingFieldsAsync("contracts", request, ct);
            if (missingUpdate.Count > 0) return BadRequest(new { message = "Не заполнены обязательные поля", missingFields = missingUpdate });
        }
        if (!ModelState.IsValid) return ValidationProblem(ModelState);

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

            if (compact is not null)
            {
                var baseline = compact.ClientCardBaseline;
                if (baseline?.Version is null || !ContractStatus.IsValid(baseline.Status))
                    return BadRequest(new { message = "Не удалось подтвердить исходную версию договора. Откройте его заново." });
                var version = ContractDomainService.NormalizeUtcInstant(contract.UpdatedAt ?? contract.CreatedAt);
                if (baseline.Version.Value.UtcDateTime != version || !string.Equals(baseline.Status, contract.Status, StringComparison.Ordinal))
                    return Conflict(new { message = "Договор изменился. Ваши правки не записаны. Скопируйте нужные изменения и откройте договор заново." });

                // Use the same canonical + legacy projection as the registry for validation only.
                // A compact edit never reconciles or materializes financial associations.
                var relations = new ContractDto { Id = contract.Id };
                await ApplyFinancialSummariesAsync([relations], ct);
                request.ActIds = relations.ActIds.ToList();
                request.InvoiceIds = relations.InvoiceIds.ToList();
                request.PaymentIds = relations.PaymentIds.ToList();
                request.StartDate = contract.StartDate;
                var keepStatus = (NormalizeContractStatusOrNull(request.Status) ?? contract.Status) == contract.Status;
                request.TerminationDate = keepStatus ? contract.TerminationDate : null;
                request.TerminationTerms = keepStatus ? contract.TerminationTerms : null;
                request.TerminationReason = keepStatus ? contract.TerminationReason : null;
                request.TerminationFinancialTerms = keepStatus ? contract.TerminationFinancialTerms : null;
                request.CancelledAt = keepStatus ? contract.CancelledAt : null;
                request.CancelledReason = keepStatus ? contract.CancelledReason : null;
                var missingUpdate = await _formRequirements.GetMissingFieldsAsync("contracts", request, ct);
                if (missingUpdate.Count > 0) return BadRequest(new { message = "Не заполнены обязательные поля", missingFields = missingUpdate });
            }

            var originalStatus = contract.Status;
            var originalValidUntil = contract.ValidUntil;
            var originalAmount = contract.Amount;
            var normalized = await ValidateAndNormalizePayload(request, id, ct);
            if (normalized.Error is not null) return normalized.Error;
            var status = NormalizeContractStatusOrNull(request.Status) ?? contract.Status;
            if (status == ContractStatus.Terminated && contract.Status != ContractStatus.Terminated)
                return BadRequest(UseTerminationAction);
            if (!string.IsNullOrWhiteSpace(request.Status) && !ContractStatus.IsValid(request.Status))
            {
                return ValidationError(nameof(request.Status), "Unknown contract status.");
            }
            if (await InvoiceInstallmentSuspensions.Active(_db).AnyAsync(item => item.ContractId == id
                && (status == ContractStatus.Cancelled || !normalized.InvoiceIds.Contains(item.RepresentativePaymentId)), ct))
                return Conflict(new { message = "Возобновите график рассрочки перед аннулированием договора или исключением счёта." });
            var schedule = await ContractScheduleReplacements(id).Select(item => new
            {
                item.RepresentativePaymentId,
                item.ReplacementPayment.ClientId,
                item.ReplacementPayment.LegalEntityId,
            }).SingleOrDefaultAsync(ct);
            if (schedule is not null && (status == ContractStatus.Cancelled || !normalized.InvoiceIds.Contains(schedule.RepresentativePaymentId)
                    || !normalized.Clients.Select(link => (int?)link.ClientId).SequenceEqual(schedule.ClientId is int ownerId ? [ownerId] : [])
                    || !normalized.LegalEntities.Select(link => (int?)link.LegalEntityId).SequenceEqual(schedule.LegalEntityId is int entityId ? [entityId] : [])))
                return Conflict(new { message = LockedTerminationSchedule });
            var remainderBasis = await ContractRemainderInvoices(id).Select(item => new
            {
                item.BasisActId,
                item.PaymentId,
                item.Payment.ClientId,
                item.Payment.LegalEntityId,
            }).ToArrayAsync(ct);
            if (remainderBasis.Any(item => status == ContractStatus.Cancelled || !normalized.ActIds.Contains(item.BasisActId)
                    || !normalized.InvoiceIds.Contains(item.PaymentId)
                    || !normalized.Clients.Select(link => (int?)link.ClientId).SequenceEqual(item.ClientId is int clientId ? [clientId] : [])
                    || !normalized.LegalEntities.Select(link => (int?)link.LegalEntityId).SequenceEqual(item.LegalEntityId is int legalId ? [legalId] : [])))
                return Conflict(new { message = ReviewRemainderInvoice });

            var changes = compact is null ? await PlanPaymentLinksAsync(contract, normalized.PaymentIds, ct) : null;
            if (compact is null && changes is null) return Conflict(new { message = PostedContractConflict });

            contract.Number = normalized.Number!;
            contract.Title = Normalize(request.Title);
            contract.Description = Normalize(request.Description);
            contract.BillingMode = normalized.BillingMode!;
            contract.Status = status;
            contract.IsOpenEnded = normalized.IsOpenEnded;
            contract.Amount = normalized.Amount;
            contract.Date = ContractDomainService.NormalizeLocalDate(request.Date);
            contract.ValidUntil = normalized.ValidUntil;
            contract.StartDate = ContractDomainService.NormalizeLocalDate(request.StartDate);
            contract.TerminationDate = ContractDomainService.NormalizeLocalDate(request.TerminationDate);
            contract.TerminationReason = Normalize(request.TerminationReason);
            contract.TerminationTerms = Normalize(request.TerminationTerms);
            contract.TerminationFinancialTerms = Normalize(request.TerminationFinancialTerms);
            contract.CancelledAt = ContractDomainService.NormalizeLocalDate(request.CancelledAt);
            contract.CancelledReason = Normalize(request.CancelledReason);
            contract.UpdatedAt = DateTime.UtcNow;

            SyncClientLinks(contract, normalized.Clients);
            SyncLegalEntityLinks(contract, normalized.LegalEntities);
            if (changes is not null)
            {
                SyncLinks(contract.ContractActs, normalized.ActIds, id, actId => new ContractAct { ContractId = id, ActId = actId }, (l, v) => l.ActId == v);
                SyncLinks(contract.ContractInvoices, normalized.InvoiceIds, id, invoiceId => new ContractInvoice { ContractId = id, InvoiceId = invoiceId }, (l, v) => l.InvoiceId == v);
                SyncLinks(contract.ContractPayments, changes.ManualIds, id, paymentId => new ContractPayment { ContractId = id, PaymentId = paymentId }, (l, v) => l.PaymentId == v);
                await AssignCanonicalInvoicesAsync(contract, normalized.InvoiceIds, ct);
                changes.Apply(contract.Id);
            }
            await _db.SaveChangesAsync(ct);
            await lease.CommitAsync(ct);
            _db.ChangeTracker.Clear();
            var updatedContract = await BuildContractDetailQuery().FirstAsync(c => c.Id == contract.Id, ct);
            await NotifyContractChangedAsync(
                updatedContract,
                BuildContractChangeLabels(originalStatus, updatedContract.Status, originalValidUntil, updatedContract.ValidUntil, originalAmount, updatedContract.Amount),
                ct);
            var dto = await MapToDtoAsync(updatedContract, ct);
            return Ok(dto);
        }, ct);
    }

    [HttpDelete("{id:int}")]
    public async Task<IActionResult> Delete(int id, CancellationToken ct)
    {
        var visibility = await ResolveContractsVisibilityAsync(ct);
        if (visibility is null) return MissingContractsVisibilityResult();
        if (await RequireSectionPermissionAsync(RolePermissionCatalog.Contracts, permission => permission.CanDelete, ct) is { } denied)
            return denied;
        if (!await _db.Contracts.AsNoTracking().ApplyContractVisibility(visibility).AnyAsync(contract => contract.Id == id, ct))
            return NotFound();
        var result = await FinancialSourceLease.RunAsync<ContractDto>(_db, async lease =>
        {
            await lease.AcquireContractTerminationAsync(id, ct);
            var contract = await LoadEditableContractAsync(id, ct);
            if (contract is null) return NotFound();
            if (await RequireSectionPermissionAsync(RolePermissionCatalog.Contracts, permission => permission.CanDelete, ct) is { } forbidden)
                return forbidden;
            if (await InvoiceInstallmentSuspensions.HasActiveForContractAsync(_db, id, ct))
                return Conflict(new { message = InvoiceInstallmentSuspensions.ResumeBeforeClosing });
            if (await ScopedTerminationRefunds(id).AnyAsync(ct))
                return Conflict(new { message = "По договору оформлен возврат. Его история должна сохраниться." });
            if (await ScopedTerminationBalanceCredits(id).AnyAsync(ct))
                return Conflict(new { message = "По договору выбрано зачисление переплаты. Его история должна сохраниться." });
            if (await ContractScheduleReplacements(id).AnyAsync(ct))
                return Conflict(new { message = LockedTerminationSchedule });
            if (await ContractRemainderInvoices(id).AnyAsync(ct))
                return Conflict(new { message = ReviewRemainderInvoice });
            if (await HasCorrectionHistoryAsync(id, ct)) return Conflict(new { message = CorrectionHistoryConflict });
            _db.Contracts.Remove(contract);
            await _db.SaveChangesAsync(ct);
            await lease.CommitAsync(ct);
            return NoContent();
        }, ct);
        return result.Result!;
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
        // Calculated once with both direct links and invoice links in ApplyFinancialSummariesAsync.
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

    private const string CorrectionHistoryConflict = "Связь с актом защищена историей корректировок. Проверьте документы перед изменением договора.";

    private IQueryable<Act> ActsWithCorrectionHistory()
        => _db.Acts.AsNoTracking().Where(a => a.OriginalActId.HasValue || a.CorrectionActs.Any());

    private Task<bool> HasCorrectionHistoryAsync(int id, CancellationToken ct)
        => ActsWithCorrectionHistory().AnyAsync(a => a.ContractActs.Any(link => link.ContractId == id)
            || (a.Invoice != null && a.Invoice.ContractId == id)
            || _db.ContractInvoices.Any(link => link.ContractId == id && link.InvoiceId == a.InvoiceId), ct);

    // Keep every link in the editor. Resolve the whole page in one query, including
    // originals whose approved replacement now belongs to another contract.
    private async Task<HashSet<int>> InactiveVersionsAsync(IEnumerable<(int Id, int? OriginalId)> rows, CancellationToken ct)
    {
        var versions = rows.Distinct().ToArray();
        if (versions.Length == 0) return [];
        var originals = versions.Select(row => row.OriginalId ?? row.Id).Distinct().ToArray();
        var active = await _db.Acts.AsNoTracking().Where(root => originals.Contains(root.Id)
                && (root.Status != ActStatus.Terminated || !root.CorrectionActs.Any()))
            .EffectiveActIds(_db).ToListAsync(ct);
        var inactive = versions.Select(row => row.Id).ToHashSet();
        inactive.ExceptWith(active);
        return inactive;
    }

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
                }))
            .ToArrayAsync(ct);

        var actRows = await _db.ContractActs
            .AsNoTracking()
            .Where(link => contractIds.Contains(link.ContractId))
            .Select(link => new
            {
                link.ContractId,
                DocumentId = link.ActId,
                link.Act.OriginalActId,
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
                    act.OriginalActId,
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
                    act.OriginalActId,
                    act.Amount,
                    IsDirect = false,
                })
            .ToArrayAsync(ct);

        var inactiveVersions = await InactiveVersionsAsync(actRows.Select(row => (row.DocumentId, row.OriginalActId)), ct);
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
            contract.ActIds = acts.Where(row => row.IsDirect).Select(row => row.DocumentId).ToList();
            contract.ActAmountTotal = acts.Where(row => !inactiveVersions.Contains(row.DocumentId)).Sum(row => row.Amount);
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

    private async Task<Contract?> LoadContractForDocumentAsync(int id, CancellationToken ct)
    {
        var visibility = await ResolveContractsVisibilityAsync(ct);
        if (visibility is null)
        {
            return null;
        }

        return await BuildContractDetailQuery(visibility)
            .FirstOrDefaultAsync(contract => contract.Id == id, ct);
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

        if (await ContractScheduleReplacements(id).AnyAsync(ct)) return Conflict(new { message = LockedTerminationSchedule });
        if (await ContractRemainderInvoices(id).AnyAsync(ct)) return Conflict(new { message = ReviewRemainderInvoice });
        try
        {
            await _documentSeller.UpdateSelectionAsync(contract, request.CompanyId, request.BranchId, ct,
                async token => await CanUseContractSellerAsync(id, edit: true, token)
                    && !await ContractRemainderInvoices(id).AnyAsync(token) && !await ContractScheduleReplacements(id).AnyAsync(token));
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

    private sealed record TerminationDebt(int PaymentId, int? InvoiceId, decimal Amount);

    private static TerminationDebt[] GetTerminationDebts(Contract contract,
        IReadOnlyDictionary<int, PostedInvoiceAccrualReversal> reversals)
        => GetContractInvoicePayments(contract)
            .Select(payment =>
            {
                var (paid, outstanding, _) = ResolveTerminationInvoiceAmounts(payment);
                if (MatchTerminationReversal(payment, reversals) is { } reversal)
                    outstanding = PostedInvoiceAccrualReversal.ResolveOutstanding(reversal.Describe(payment.Amount, paid, outstanding), paid);
                return new TerminationDebt(payment.Id, payment.InvoiceId, outstanding);
            })
            .Where(debt => debt.Amount > 0m)
            .OrderBy(debt => debt.PaymentId)
            .ToArray();

    private async Task<bool> CanReadTerminationPaymentsAsync(DataVisibilityAccess? access, int[] paymentIds, CancellationToken ct)
    {
        if (access is null) return false;
        if (access.SeesAll || paymentIds.Length == 0) return true;

        var visibleCount = await _db.Payments.AsNoTracking().ApplyPaymentVisibility(access)
            .CountAsync(payment => paymentIds.Contains(payment.Id), ct);
        return visibleCount == paymentIds.Length;
    }

    private sealed record TerminationSource(string Json, string Fingerprint);

    private static TerminationSource BuildTerminationSnapshot(Contract contract, TerminationDebt[] debts,
        IReadOnlyDictionary<int, PostedInvoiceAccrualReversal> reversals)
    {
        var snapshot = JsonSerializer.SerializeToUtf8Bytes(new
        {
            contract.Id,
            contract.Status,
            Changed = contract.UpdatedAt?.Ticks,
            Invoices = BuildTerminationInvoiceSnapshot(contract),
            Reversals = reversals.OrderBy(item => item.Key).Select(item => item.Value.Id),
            Debts = debts.Select(debt => new
            {
                debt.PaymentId,
                debt.InvoiceId,
                Amount = debt.Amount.ToString("G29", CultureInfo.InvariantCulture),
            }),
        });
        return new TerminationSource(Encoding.UTF8.GetString(snapshot), Convert.ToHexString(SHA256.HashData(snapshot)));
    }

    private async Task<ActionResult?> CheckTerminationWriteAccessAsync(int id, CancellationToken ct)
    {
        var visibility = await ResolveContractsVisibilityAsync(ct);
        if (visibility is null) return MissingContractsVisibilityResult();
        if (await RequireSectionPermissionAsync(RolePermissionCatalog.Contracts, permission => permission.CanEdit, ct) is { } forbidden)
            return forbidden;
        return await _db.Contracts.AsNoTracking().ApplyContractVisibility(visibility).AnyAsync(item => item.Id == id, ct)
            ? null : NotFound();
    }

    private IDataProtector TerminationActorProtector()
        => _terminationVersions.CreateProtector((User?.GetUserId() ?? 0).ToString(CultureInfo.InvariantCulture));

    private string? ReadTerminationFingerprint(string? version)
    {
        if (string.IsNullOrWhiteSpace(version) || version.Length > 1024) return null;
        try { return TerminationActorProtector().Unprotect(version); }
        catch (CryptographicException) { return null; }
    }

    private static bool IsTerminationClosed(Contract contract)
        => string.Equals(contract.Status, ContractStatus.Cancelled, StringComparison.OrdinalIgnoreCase)
            || string.Equals(contract.Status, ContractStatus.Terminated, StringComparison.OrdinalIgnoreCase);

    private IQueryable<ContractTerminationProcess> ActiveTerminationDrafts(int id)
        => _db.ContractTerminationProcesses.Where(process => process.ContractId == id && process.CompletedAtUtc == null);

    private static bool MatchesTerminationDraft(ContractTerminationProcess? draft, Guid? id, Guid? version)
        => draft is null ? id is null && version is null : draft.Id == id && draft.Version == version;

    private ContractTerminationProcess StartTerminationProcess(int contractId, DateTime now)
    {
        var process = new ContractTerminationProcess
        {
            Id = Guid.NewGuid(),
            ContractId = contractId,
            InitiatedByUserId = User?.GetUserId(),
            CreatedAtUtc = now,
        };
        _db.ContractTerminationProcesses.Add(process);
        return process;
    }

    private void WriteTerminationProcess(ContractTerminationProcess process, DateTime? date, string? terms, string? reason,
        string? financialTerms, TerminationSource source, string? reviewed, DateTime now)
    {
        process.Version = Guid.NewGuid();
        process.TerminationDate = ContractDomainService.NormalizeLocalDate(date);
        process.Terms = Normalize(terms);
        process.Reason = Normalize(reason);
        process.FinancialTerms = Normalize(financialTerms);
        process.SourceSnapshotJson = source.Json;
        process.ReviewedSourceFingerprint = reviewed;
        process.UpdatedByUserId = User?.GetUserId();
        process.UpdatedAtUtc = now;
    }

    private async Task<ContractTerminationDraftDto> ReadTerminationDraftAsync(
        ContractTerminationProcess process, string sourceFingerprint, CancellationToken ct, bool canReadDecisions = false)
    {
        var confirmation = await ReadTerminationEvidenceAsync(process.ContractId, process.ConfirmationDocumentId, ct);
        var plan = canReadDecisions ? ReadTerminationInstallmentPlan(process.InstallmentDecisionPlanJson) : null;
        var planIsCurrent = string.Equals(plan?.Source, sourceFingerprint, StringComparison.Ordinal);
        return new()
        {
            Id = process.Id,
            Version = process.Version,
            Step = process.Step,
            TerminationDate = ContractDomainService.NormalizeLocalDate(process.TerminationDate),
            Terms = process.Terms,
            Reason = process.Reason,
            FinancialTerms = process.FinancialTerms,
            UpdatedAtUtc = ContractDomainService.NormalizeUtcInstant(process.UpdatedAtUtc),
            NeedsReview = !string.Equals(process.ReviewedSourceFingerprint, sourceFingerprint, StringComparison.Ordinal),
            HasConfirmation = process.ConfirmationDocumentId.HasValue,
            Confirmation = confirmation?.ToDto(),
            ConfirmationRequest = await ReadConfirmationRequestAsync(process, ct),
            InstallmentDecisions = planIsCurrent ? plan?.Decisions : null,
            InstallmentDecisionsNeedReview = canReadDecisions && process.InstallmentDecisionPlanJson is not null && !planIsCurrent,
        };
    }

    private static List<Payment> GetContractInvoicePayments(Contract contract)
    {
        var legacyInvoices = contract.ContractInvoices
            .Where(link => link.Invoice != null)
            .Select(link => link.Invoice!);
        var canonicalInvoices = contract.Payments
            .Where(payment => payment.DocumentKind == DocumentKind.Invoice && payment.InvoiceId.HasValue);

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

    private async Task<ContractDto> MapToDtoAsync(Contract contract, CancellationToken ct)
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
        var linkedActs = contract.ContractActs.Select(link => link.Act).OfType<Act>().Concat(invoiceLinkedActs).ToList();
        var inactiveVersions = await InactiveVersionsAsync(linkedActs.Select(act => (act.Id, act.OriginalActId)), ct);
        var contractInvoicePayments = contract.ContractInvoices
            .Where(link => link.Invoice != null)
            .Select(link => link.Invoice)
            .Concat(canonicalInvoicePayments)
            .GroupBy(payment => payment.Id)
            .Select(group => group.First())
            .ToList();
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
            ActAmountTotal = linkedActs.Where(act => !inactiveVersions.Contains(act.Id)).Sum(act => act.Amount),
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
        ValidateAndNormalizePayload(UpsertContractRequest request, int? contractId, CancellationToken ct)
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
        var rules = await GetContractRulesSettingsAsync(ct);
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
            if (string.IsNullOrEmpty(number) && rules.AutoGenerateWhenEmpty)
            {
                number = await GenerateNextContractNumberAsync(ContractDomainService.NormalizeLocalDate(request.Date), contractId, ct);
            }
        }
        if (string.IsNullOrEmpty(number) && rules.AutoGenerateWhenEmpty)
        {
            number = await GenerateNextContractNumberAsync(ContractDomainService.NormalizeLocalDate(request.Date), contractId, ct);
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
            var linkedInvoices = _db.Payments.Where(payment => invoiceIds.Contains(payment.Id));
            if (await InvoiceInstallmentSuspensions.Active(_db).AnyAsync(item => item.ContractId != contractId
                && linkedInvoices.Any(payment => payment.InvoiceId == item.InvoiceId), ct))
                return (Conflict(new { message = "Приостановленный счёт можно перенести только после возобновления графика." }),
                    null, null, false, null, null, [], [], [], [], []);
        }
        var paymentIds = NormalizeIds(request.PaymentIds);
        if (paymentIds.Count > 0)
        {
            var existing = await _db.Payments.AsNoTracking().Where(x => x.DocumentKind != DocumentKind.Invoice && paymentIds.Contains(x.Id)).Select(x => x.Id).ToListAsync(ct);
            if (existing.Count != paymentIds.Count)
            {
                return (BadRequest($"Не найдены платежи: {string.Join(", ", paymentIds.Except(existing))}"), null, null, false, null, null, [], [], [], [], []);
            }
        }
        if ((actIds.Count > 0 || invoiceIds.Count > 0 || paymentIds.Count > 0)
            && await _db.TerminationRemainderInvoices.IgnoreQueryFilters().AsNoTracking()
                .AnyAsync(item => (actIds.Contains(item.BasisActId) || invoiceIds.Contains(item.PaymentId) || paymentIds.Contains(item.PaymentId))
                    && _db.ContractTerminationProcesses.Any(process => process.Id == item.ProcessId && process.ContractId != contractId), ct))
            return (Conflict(new { message = ReviewRemainderInvoice }), null, null, false, null, null, [], [], [], [], []);
        if ((invoiceIds.Count > 0 || paymentIds.Count > 0) && await _db.TerminationScheduleReplacements.IgnoreQueryFilters().AsNoTracking()
            .AnyAsync(item => (invoiceIds.Contains(item.RepresentativePaymentId) || paymentIds.Contains(item.ReplacementPaymentId)
                    || item.RetiredInstallments.Any(old => paymentIds.Contains(old.PaymentId)))
                && _db.ContractTerminationProcesses.Any(process => process.Id == item.ProcessId && process.ContractId != contractId), ct))
            return (Conflict(new { message = LockedTerminationSchedule }), null, null, false, null, null, [], [], [], [], []);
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
        if ((contractId.HasValue || actIds.Count > 0 || invoiceIds.Count > 0)
            && await ActsWithCorrectionHistory().AnyAsync(a =>
                a.ContractActs.Any(link => link.ContractId == contractId) != actIds.Contains(a.Id)
                || (a.InvoiceId.HasValue && (a.Invoice == null || !contractId.HasValue || a.Invoice.ContractId != contractId)
                    && _db.ContractInvoices.Any(link => link.ContractId == contractId && link.InvoiceId == a.InvoiceId)
                        != invoiceIds.Contains(a.InvoiceId.Value)), ct))
            return (Conflict(new { message = CorrectionHistoryConflict }), null, null, false, null, null, [], [], [], [], []);
        return (null, number, billingMode, isOpenEnded, normalizedAmount, normalizedValidUntil, clients, legalEntities, actIds, invoiceIds, paymentIds);
    }
    private async Task<ActionResult?> EnsureContractNumberIsUniqueAsync(string number, int? excludeId, CancellationToken ct)
    {
        var exists = await _db.Contracts.AsNoTracking()
            .AnyAsync(c => c.Number == number && (!excludeId.HasValue || c.Id != excludeId.Value), ct);

        return exists
            ? ValidationError(nameof(UpsertContractRequest.Number), "Договор с таким номером уже существует.")
            : null;
    }

    private async Task<string> GenerateNextContractNumberAsync(DateTime date, int? excludeId, CancellationToken ct, ContractNumberingSettingsDto? settings = null)
    {
        settings ??= await GetContractNumberingSettingsAsync(ct);
        var existingNumbers = await _db.Contracts.AsNoTracking()
            .Where(c => !excludeId.HasValue || c.Id != excludeId.Value)
            .Select(c => c.Number)
            .ToListAsync(ct);

        var existingSequences = existingNumbers
            .Select(number => TryParseGeneratedContractNumber(number, date, settings.Template, out var sequence) ? sequence : 0)
            .Where(sequence => sequence > 0)
            .Distinct()
            .OrderBy(sequence => sequence)
            .ToList();

        var nextSequence = ResolveNextSequence(existingSequences, settings.StartNumber, settings.AllocationStrategy);
        return FormatGeneratedContractNumber(nextSequence, date, settings.Template);
    }

    private static int ResolveNextSequence(IEnumerable<int> existingSequences, int startNumber, string allocationStrategy)
    {
        var normalizedStart = Math.Max(1, startNumber);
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

    private static string FormatGeneratedContractNumber(int sequence, DateTime date, string template)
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

        return RenderContractTemplate(normalizedTemplate, date, sequenceText);
    }

    private static bool TryParseGeneratedContractNumber(string? number, DateTime date, string template, out int sequence)
    {
        sequence = 0;
        if (string.IsNullOrWhiteSpace(number)) return false;

        var normalizedTemplate = NormalizeContractTemplate(template);
        if (!TryExtractSequenceToken(normalizedTemplate, out var sequenceToken)) return false;

        var tokenIndex = normalizedTemplate.IndexOf(sequenceToken, StringComparison.Ordinal);
        var prefix = RenderContractTemplate(normalizedTemplate[..tokenIndex], date, string.Empty);
        var suffix = RenderContractTemplate(normalizedTemplate[(tokenIndex + sequenceToken.Length)..], date, string.Empty);
        if (!number.StartsWith(prefix, StringComparison.Ordinal) || !number.EndsWith(suffix, StringComparison.Ordinal)) return false;

        var middleLength = number.Length - prefix.Length - suffix.Length;
        if (middleLength <= 0) return false;

        var middle = number.Substring(prefix.Length, middleLength);
        return int.TryParse(middle, NumberStyles.None, CultureInfo.InvariantCulture, out sequence) && sequence > 0;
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
            .Where(x => x.Key == ContractAutoGenerateNumberSettingKey || x.Key == ContractAllowManualNumberEditSettingKey
                || x.Key == RequireSignedServiceActsOnTerminationKey)
            .ToListAsync(ct);

        return new ContractRulesSettingsDto
        {
            AutoGenerateWhenEmpty = ParseBoolSetting(settings.FirstOrDefault(x => x.Key == ContractAutoGenerateNumberSettingKey)?.Value, true),
            AllowManualNumberEdit = ParseBoolSetting(settings.FirstOrDefault(x => x.Key == ContractAllowManualNumberEditSettingKey)?.Value, true),
            RequireSignedServiceActsOnTermination = ParseBoolSetting(
                settings.FirstOrDefault(x => x.Key == RequireSignedServiceActsOnTerminationKey)?.Value, true),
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
        var normalizedTemplate = NormalizeContractTemplate(template)
            .Replace("{YYYY}", date.ToString("yyyy", CultureInfo.InvariantCulture), StringComparison.Ordinal)
            .Replace("{YY}", date.ToString("yy", CultureInfo.InvariantCulture), StringComparison.Ordinal)
            .Replace("{DD}", date.ToString("dd", CultureInfo.InvariantCulture), StringComparison.Ordinal)
            .Replace("{MM}", date.ToString("MM", CultureInfo.InvariantCulture), StringComparison.Ordinal);

        if (TryExtractSequenceToken(normalizedTemplate, out var sequenceToken))
        {
            normalizedTemplate = normalizedTemplate.Replace(sequenceToken, sequenceText, StringComparison.Ordinal);
        }

        return normalizedTemplate;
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

    private async Task AssignCanonicalInvoicesAsync(Contract contract, List<int> invoiceIds, CancellationToken ct)
    {
        var invoiceTargets = invoiceIds.Distinct().ToHashSet();
        var invoiceCandidates = await _db.Payments
            .Where(x => x.DocumentKind == DocumentKind.Invoice && (x.ContractId == contract.Id || invoiceTargets.Contains(x.Id)))
            .ToListAsync(ct);

        foreach (var payment in invoiceCandidates)
        {
            payment.ContractId = invoiceTargets.Contains(payment.Id) ? contract.Id : null;
        }
    }

    private const string PostedContractConflict = "Договор проведённого платежа можно изменить только через согласованную корректировку. Обновите карточку договора и проверьте связи.";

    private sealed record PaymentLinkChanges(List<int> ManualIds, List<Payment> Added, List<Payment> Removed)
    {
        public void Apply(int contractId)
        {
            foreach (var payment in Added) payment.ContractId = contractId;
            foreach (var payment in Removed) payment.ContractId = null;
        }
    }

    // GET returns a union of manual links, canonical links and payments visible through
    // invoices. Only an explicit change in membership can change the stored links.
    private async Task<PaymentLinkChanges?> PlanPaymentLinksAsync(Contract? current, List<int> requested, CancellationToken ct)
    {
        var manual = current?.ContractPayments.Select(link => link.PaymentId).ToHashSet() ?? [];
        var targets = requested.ToHashSet();
        if (current is null && targets.Count == 0) return new([], [], []);

        var contractId = current?.Id ?? 0;
        var rows = await _db.Payments
            .Where(p => p.DocumentKind != DocumentKind.Invoice &&
                (p.ContractId == contractId || targets.Contains(p.Id) || manual.Contains(p.Id)))
            .ToListAsync(ct);
        var inherited = new HashSet<int>();
        var reserved = new HashSet<int>();
        if (current is not null)
        {
            var possible = rows.Where(p => p.ContractId != contractId && !manual.Contains(p.Id) && p.InvoiceId.HasValue)
                .Select(p => p.InvoiceId!.Value).Distinct().ToArray();
            if (possible.Length > 0)
            {
                var linked = current.ContractInvoices.Select(link => link.InvoiceId).ToArray();
                inherited = await _db.Payments.AsNoTracking()
                    .Where(p => p.DocumentKind == DocumentKind.Invoice && p.InvoiceId.HasValue && possible.Contains(p.InvoiceId.Value)
                        && (p.ContractId == contractId || linked.Contains(p.Id)))
                    .Select(p => p.InvoiceId!.Value).ToHashSetAsync(ct);
            }

            var schedule = ContractScheduleReplacements(contractId);
            reserved.UnionWith(await schedule.Select(item => item.ReplacementPaymentId).ToArrayAsync(ct));
            reserved.UnionWith(await schedule.SelectMany(item => item.RetiredInstallments).Select(item => item.PaymentId).ToArrayAsync(ct));
        }

        var added = new List<Payment>();
        var removed = new List<Payment>();
        foreach (var payment in rows)
        {
            if (reserved.Contains(payment.Id)) continue;
            var direct = manual.Contains(payment.Id) || payment.ContractId == contractId;
            if (direct == targets.Contains(payment.Id)) continue;
            if (!direct && payment.InvoiceId is int invoiceId && inherited.Contains(invoiceId)) continue;
            if (payment.DocumentKind == DocumentKind.Payment && InvoiceManagedPaymentRules.HasProtectedActivity(payment))
                return null;

            if (direct)
            {
                manual.Remove(payment.Id);
                if (payment.ContractId == contractId) removed.Add(payment);
            }
            else
            {
                manual.Add(payment.Id);
                added.Add(payment);
            }
        }

        return new([.. manual], added, removed);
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
        if (!string.IsNullOrWhiteSpace(status)) query = query.Where(c => c.Status == status);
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

    private static IQueryable<Contract> ApplySort(IQueryable<Contract> query, string? sortBy, string? sortDir)
    {
        var descending = string.Equals(sortDir, "desc", StringComparison.OrdinalIgnoreCase);
        return sortBy?.ToLowerInvariant() switch
        {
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
