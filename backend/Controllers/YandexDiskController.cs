using System.Data;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text;
using System.ComponentModel.DataAnnotations;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Storage;

namespace PayPlanner.Api.Controllers;

[ApiController]
[Authorize]
[Route("api/yandex-disk")]
public sealed class YandexDiskController : ControllerBase
{
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);

    private readonly IYandexDiskService _service;
    private readonly PaymentContext _db;
    private readonly ICaseDocumentStorage _caseDocumentStorage;
    private readonly IProductStorageReader? _productStorageReader;
    private readonly string _taskFilesRoot;

    public YandexDiskController(
        IYandexDiskService service,
        PaymentContext db,
        IWebHostEnvironment? environment = null,
        ICaseDocumentStorage? caseDocumentStorage = null,
        IConfiguration? configuration = null,
        IProductStorageReader? productStorageReader = null)
    {
        _service = service;
        _db = db;
        _productStorageReader = productStorageReader;
        _caseDocumentStorage = caseDocumentStorage ?? new LocalCaseDocumentStorage(environment, configuration);
        _taskFilesRoot = Path.Combine(
            ApplicationFileStoragePaths.ResolveRoot(environment, configuration, AppContext.BaseDirectory),
            "task-files");
    }

    [HttpGet("connections")]
    public async Task<ActionResult<YandexDiskConnectionsOverviewDto>> GetConnections(CancellationToken ct)
    {
        var forbidden = await RequirePermissionAsync(permission => permission.CanView, ct);
        if (forbidden is not null) return forbidden;

        var result = await _service.GetConnectionsOverviewAsync(ct);
        result.OAuthCallbackUrl = _service.GetOAuthCallbackUrl(Request);
        return Ok(result);
    }

    [HttpPut("connections")]
    public async Task<ActionResult<YandexDiskConnectionDto>> UpsertConnection(
        [FromBody] UpsertYandexDiskConnectionRequest request,
        CancellationToken ct)
    {
        var forbidden = await RequirePermissionAsync(permission => permission.CanEdit, ct);
        if (forbidden is not null) return forbidden;

        var isNew = string.IsNullOrWhiteSpace(request.Id);
        var result = await ExecuteAsync(() => _service.UpsertConnectionAsync(request, ct));
        if (result.Result is null && result.Value is { } value)
        {
            await AddAuditAsync(
                isNew ? "ConnectionCreated" : "ConnectionUpdated",
                isNew ? "Создано подключение Я.Диска." : "Обновлено подключение Я.Диска.",
                new { value.Id, value.Name, value.RootPath, value.IsEnabled, value.IsConfigured, request.ClearToken },
                ct);
        }

        return result;
    }

    [HttpPost("auth/start")]
    public async Task<ActionResult<YandexDiskStartAuthResponseDto>> StartOAuth(
        [FromBody] StartYandexDiskAuthRequest request,
        CancellationToken ct)
    {
        var isNew = string.IsNullOrWhiteSpace(request.ConnectionId);
        var forbidden = await RequirePermissionAsync(permission => permission.CanEdit && (!isNew || permission.CanCreate), ct);
        if (forbidden is not null) return forbidden;

        var userId = User.GetUserId();
        if (userId is null) return Unauthorized();

        try
        {
            var result = await _service.StartOAuthAsync(userId.Value, request, Request, ct);
            await AddAuditAsync(
                "OAuthConnectionStarted",
                "Начато подключение общего Яндекс.Диска через Яндекс ID.",
                new { request.ConnectionId, request.Name, request.RootPath, request.IsEnabled },
                ct);
            return Ok(result);
        }
        catch (YandexDiskOperationException ex)
        {
            return MapError(ex);
        }
    }

    [HttpGet("auth/status/{state}")]
    public async Task<ActionResult<YandexDiskAuthStatusDto>> GetOAuthStatus(string state, CancellationToken ct)
    {
        var forbidden = await RequirePermissionAsync(permission => permission.CanView, ct);
        if (forbidden is not null) return forbidden;

        var userId = User.GetUserId();
        if (userId is null) return Unauthorized();

        try
        {
            return Ok(await _service.GetOAuthStatusAsync(userId.Value, state, ct));
        }
        catch (YandexDiskOperationException ex)
        {
            return MapError(ex);
        }
    }

    [AllowAnonymous]
    [HttpGet("auth/callback")]
    [EnableRateLimiting(AnonymousIntegrationRateLimitPolicies.OAuthCallback)]
    public async Task<IActionResult> OAuthCallback(
        [FromQuery, StringLength(128)] string? state,
        [FromQuery, StringLength(4096)] string? code,
        [FromQuery, StringLength(256)] string? error,
        [FromQuery(Name = "error_description"), StringLength(1000)] string? errorDescription,
        CancellationToken ct)
    {
        var html = await _service.HandleOAuthCallbackAsync(state, code, error, errorDescription, Request, ct);
        return Content(html, "text/html", Encoding.UTF8);
    }

    [HttpDelete("connections/{id}")]
    public async Task<IActionResult> DeleteConnection(string id, CancellationToken ct)
    {
        var forbidden = await RequirePermissionAsync(permission => permission.CanDelete, ct);
        if (forbidden is not null) return forbidden;

        try
        {
            await _service.DeleteConnectionAsync(id, ct);
            await AddAuditAsync(
                "ConnectionDeleted",
                "Удалено подключение Я.Диска.",
                new { Id = id },
                ct);
            return NoContent();
        }
        catch (YandexDiskOperationException ex)
        {
            return MapError(ex);
        }
    }

    [HttpPost("connections/{id}/connection-test")]
    public async Task<ActionResult<YandexDiskConnectionTestDto>> TestConnection(
        string id,
        [FromBody] TestYandexDiskConnectionRequest? request,
        CancellationToken ct)
    {
        var forbidden = await RequirePermissionAsync(permission =>
            permission.CanEdit && permission.CanCreate && permission.CanDelete && permission.CanExport, ct);
        if (forbidden is not null) return forbidden;

        var result = await ExecuteAsync(() => _service.TestConnectionAsync(id, request ?? new TestYandexDiskConnectionRequest(), ct));
        if (result.Result is null && result.Value is { } value)
        {
            await AddAuditAsync(
                "ConnectionTested",
                "Проверено подключение к Я.Диску через тестовую папку.",
                new { Id = id, value.RootPath, value.TestFolderPath, value.Success },
                ct);
        }

        return result;
    }

    [HttpGet("settings")]
    public async Task<ActionResult<YandexDiskSettingsDto>> GetSettings(CancellationToken ct)
    {
        var forbidden = await RequirePermissionAsync(permission => permission.CanView, ct);
        if (forbidden is not null) return forbidden;

        return Ok(await _service.GetSettingsAsync(ct));
    }

    [HttpPut("settings")]
    public async Task<ActionResult<YandexDiskSettingsDto>> UpdateSettings(
        [FromBody] UpdateYandexDiskSettingsRequest request,
        CancellationToken ct)
    {
        var forbidden = await RequirePermissionAsync(permission => permission.CanEdit, ct);
        if (forbidden is not null) return forbidden;

        var result = await _service.UpdateSettingsAsync(request, ct);
        await AddAuditAsync(
            "SettingsUpdated",
            "Обновлены настройки подключения Яндекс.Диска.",
            new { result.RootPath, result.IsConfigured, request.ClearToken },
            ct);
        return result;
    }

    [HttpPost("connection-test")]
    public async Task<ActionResult<YandexDiskConnectionTestDto>> TestConnection(
        [FromBody] TestYandexDiskConnectionRequest? request,
        CancellationToken ct)
    {
        var forbidden = await RequirePermissionAsync(permission =>
            permission.CanEdit && permission.CanCreate && permission.CanDelete && permission.CanExport, ct);
        if (forbidden is not null) return forbidden;

        var result = await ExecuteAsync(() => _service.TestConnectionAsync(request ?? new TestYandexDiskConnectionRequest(), ct));
        if (result.Result is null && result.Value is { } value)
        {
            await AddAuditAsync(
                "ConnectionTested",
                "Проверено подключение к Яндекс.Диску через тестовую папку.",
                new { value.RootPath, value.TestFolderPath, value.Success },
                ct);
        }

        return result;
    }

    [HttpGet("crm-sync/settings")]
    public async Task<ActionResult<YandexDiskCrmSyncSettingsDto>> GetCrmSyncSettings(CancellationToken ct)
    {
        var forbidden = await RequirePermissionAsync(permission => permission.CanView, ct);
        if (forbidden is not null) return forbidden;

        return Ok(await _service.GetCrmSyncSettingsAsync(ct));
    }

    [HttpGet("crm-sync/preview")]
    public async Task<ActionResult<YandexDiskCrmSyncPreviewDto>> PreviewCrmSync(CancellationToken ct)
    {
        var forbidden = await RequirePermissionAsync(permission => permission.CanView, ct);
        if (forbidden is not null) return forbidden;

        return Ok(await _service.PreviewCrmSyncAsync(ct));
    }

    [HttpGet("crm-sync/status")]
    public async Task<ActionResult<YandexDiskCrmSyncStatusReportDto>> GetCrmSyncStatus(CancellationToken ct)
    {
        var forbidden = await RequirePermissionAsync(permission => permission.CanView, ct);
        if (forbidden is not null) return forbidden;

        var counts = await _db.YandexDiskCrmSyncStates
            .AsNoTracking()
            .GroupBy(item => item.Status)
            .Select(group => new { Status = group.Key, Count = group.Count() })
            .ToDictionaryAsync(item => item.Status, item => item.Count, ct);

        var lastSuccessAt = await _db.YandexDiskCrmSyncStates
            .AsNoTracking()
            .Where(item => item.Status == YandexDiskCrmSyncStatus.Success)
            .MaxAsync(item => (DateTime?)item.LastSyncedAt, ct);

        var recent = await _db.YandexDiskCrmSyncStates
            .AsNoTracking()
            .OrderByDescending(item => item.UpdatedAt)
            .ThenByDescending(item => item.Id)
            .Take(20)
            .Select(item => new YandexDiskCrmSyncStatusItemDto
            {
                DocumentKind = item.DocumentKind,
                ObjectType = item.ObjectType,
                ObjectId = item.ObjectId,
                ParentObjectId = item.ParentObjectId,
                FileName = item.FileName,
                YandexDiskPath = item.YandexDiskPath,
                Status = item.Status,
                StatusText = item.Status == YandexDiskCrmSyncStatus.Success
                    ? "Успешно"
                    : item.Status == YandexDiskCrmSyncStatus.Failed
                        ? "Ошибка"
                        : "Ожидает",
                LastError = item.LastError,
                AttemptCount = item.AttemptCount,
                LastSyncedAt = item.LastSyncedAt,
                UpdatedAt = item.UpdatedAt,
            })
            .ToListAsync(ct);

        return Ok(new YandexDiskCrmSyncStatusReportDto
        {
            PendingCount = counts.GetValueOrDefault(YandexDiskCrmSyncStatus.Pending),
            FailedCount = counts.GetValueOrDefault(YandexDiskCrmSyncStatus.Failed),
            SuccessCount = counts.GetValueOrDefault(YandexDiskCrmSyncStatus.Success),
            LastSuccessfulSyncAt = lastSuccessAt,
            RecentItems = recent,
        });
    }

    [HttpPut("crm-sync/settings")]
    public async Task<ActionResult<YandexDiskCrmSyncSettingsDto>> UpdateCrmSyncSettings(
        [FromBody] UpdateYandexDiskCrmSyncSettingsRequest request,
        CancellationToken ct)
    {
        var forbidden = await RequirePermissionAsync(permission => permission.CanEdit, ct);
        if (forbidden is not null) return forbidden;

        var result = await _service.UpdateCrmSyncSettingsAsync(request, ct);
        await AddAuditAsync(
            "CrmSyncSettingsUpdated",
            "Обновлены правила синхронизации CRM-документов с Яндекс.Диском.",
            new
            {
                result.Enabled,
                result.SyncInvoices,
                result.SyncActs,
                result.SyncContracts,
                result.SyncCaseDocuments,
                result.SyncTaskFiles,
                result.OverwriteExisting,
                result.ConflictResolutionMode,
                result.FolderTemplate,
                result.FileNameTemplate,
            },
            ct);
        return result;
    }

    [HttpGet("resources")]
    public async Task<ActionResult<YandexDiskListResponseDto>> List(
        [FromQuery] string? path,
        [FromQuery] int limit = 100,
        [FromQuery] int offset = 0,
        CancellationToken ct = default)
    {
        var forbidden = await RequirePermissionAsync(permission => permission.CanView, ct);
        if (forbidden is not null) return forbidden;

        return await ExecuteAsync(() => _service.ListAsync(path, limit, offset, ct));
    }

    [HttpGet("connections/{id}/resources")]
    public async Task<ActionResult<YandexDiskListResponseDto>> List(
        string id,
        [FromQuery] string? path,
        [FromQuery] int limit = 100,
        [FromQuery] int offset = 0,
        CancellationToken ct = default)
    {
        var forbidden = await RequirePermissionAsync(permission => permission.CanView, ct);
        if (forbidden is not null) return forbidden;

        return await ExecuteAsync(() => _service.ListAsync(id, path, limit, offset, ct));
    }

    [HttpPost("folders")]
    public async Task<ActionResult<YandexDiskOperationResultDto>> CreateFolder(
        [FromBody] CreateYandexDiskFolderRequest request,
        CancellationToken ct)
    {
        var forbidden = await RequirePermissionAsync(permission => permission.CanCreate, ct);
        if (forbidden is not null) return forbidden;

        return await ExecuteAndAuditAsync(
            () => _service.CreateFolderAsync(request.Path, ct),
            "FolderCreated",
            "Создана папка на Яндекс.Диске.",
            new { request.Path },
            null,
            ct);
    }

    [HttpPost("connections/{id}/folders")]
    public async Task<ActionResult<YandexDiskOperationResultDto>> CreateFolder(
        string id,
        [FromBody] CreateYandexDiskFolderRequest request,
        CancellationToken ct)
    {
        var forbidden = await RequirePermissionAsync(permission => permission.CanCreate, ct);
        if (forbidden is not null) return forbidden;

        return await ExecuteAndAuditAsync(
            () => _service.CreateFolderAsync(id, request.Path, ct),
            "FolderCreated",
            "Создана папка на Я.Диске.",
            new { Id = id, request.Path },
            null,
            ct);
    }

    [HttpPost("copy")]
    public async Task<ActionResult<YandexDiskOperationResultDto>> Copy(
        [FromBody] YandexDiskResourceOperationRequest request,
        CancellationToken ct)
    {
        var forbidden = await RequirePermissionAsync(permission => permission.CanCreate, ct);
        if (forbidden is not null) return forbidden;

        return await ExecuteAndAuditAsync(
            () => _service.CopyAsync(request.FromPath, request.ToPath, request.Overwrite, ct),
            "Copied",
            "Ресурс скопирован на Яндекс.Диске.",
            new { request.FromPath, request.ToPath, request.Overwrite },
            null,
            ct);
    }

    [HttpPost("connections/{id}/copy")]
    public async Task<ActionResult<YandexDiskOperationResultDto>> Copy(
        string id,
        [FromBody] YandexDiskResourceOperationRequest request,
        CancellationToken ct)
    {
        var forbidden = await RequirePermissionAsync(permission => permission.CanCreate, ct);
        if (forbidden is not null) return forbidden;

        return await ExecuteAndAuditAsync(
            () => _service.CopyAsync(id, request.FromPath, request.ToPath, request.Overwrite, ct),
            "Copied",
            "Ресурс скопирован на Я.Диске.",
            new { Id = id, request.FromPath, request.ToPath, request.Overwrite },
            null,
            ct);
    }

    [HttpPost("move")]
    public async Task<ActionResult<YandexDiskOperationResultDto>> Move(
        [FromBody] YandexDiskResourceOperationRequest request,
        CancellationToken ct)
    {
        var forbidden = await RequirePermissionAsync(permission => permission.CanEdit, ct);
        if (forbidden is not null) return forbidden;

        return await ExecuteAndAuditAsync(
            () => _service.MoveAsync(request.FromPath, request.ToPath, request.Overwrite, ct),
            "Moved",
            "Ресурс перемещен или переименован на Яндекс.Диске.",
            new { request.FromPath, request.ToPath, request.Overwrite },
            null,
            ct);
    }

    [HttpPost("connections/{id}/move")]
    public async Task<ActionResult<YandexDiskOperationResultDto>> Move(
        string id,
        [FromBody] YandexDiskResourceOperationRequest request,
        CancellationToken ct)
    {
        var forbidden = await RequirePermissionAsync(permission => permission.CanEdit, ct);
        if (forbidden is not null) return forbidden;

        return await ExecuteAndAuditAsync(
            () => _service.MoveAsync(id, request.FromPath, request.ToPath, request.Overwrite, ct),
            "Moved",
            "Ресурс перемещен или переименован на Я.Диске.",
            new { Id = id, request.FromPath, request.ToPath, request.Overwrite },
            null,
            ct);
    }

    [HttpDelete("resources")]
    public async Task<ActionResult<YandexDiskOperationResultDto>> Delete(
        [FromQuery] string? path,
        [FromQuery] bool permanently = false,
        CancellationToken ct = default)
    {
        var forbidden = await RequirePermissionAsync(permission => permission.CanDelete, ct);
        if (forbidden is not null) return forbidden;

        return await ExecuteAndAuditAsync(
            () => _service.DeleteAsync(path, permanently, ct),
            "Deleted",
            permanently
                ? "Ресурс окончательно удален с Яндекс.Диска."
                : "Ресурс удален с Яндекс.Диска.",
            new { Path = path, Permanently = permanently },
            null,
            ct);
    }

    [HttpDelete("connections/{id}/resources")]
    public async Task<ActionResult<YandexDiskOperationResultDto>> Delete(
        string id,
        [FromQuery] string? path,
        [FromQuery] bool permanently = false,
        CancellationToken ct = default)
    {
        var forbidden = await RequirePermissionAsync(permission => permission.CanDelete, ct);
        if (forbidden is not null) return forbidden;

        return await ExecuteAndAuditAsync(
            () => _service.DeleteAsync(id, path, permanently, ct),
            "Deleted",
            permanently
                ? "Ресурс окончательно удален с Я.Диска."
                : "Ресурс удален с Я.Диска.",
            new { Id = id, Path = path, Permanently = permanently },
            null,
            ct);
    }

    [HttpPost("upload")]
    [RequestSizeLimit(50L * 1024 * 1024 * 1024)]
    public async Task<ActionResult<YandexDiskOperationResultDto>> Upload(
        [FromForm] IFormFile? file,
        [FromForm] string? path,
        [FromForm] bool overwrite = true,
        CancellationToken ct = default)
    {
        var forbidden = await RequirePermissionAsync(permission => permission.CanCreate, ct);
        if (forbidden is not null) return forbidden;

        var uploadError = UploadValidationHelper.ValidateRequiredFile(file, "Выберите файл для загрузки.");
        if (uploadError is not null)
        {
            return BadRequest(uploadError.Message);
        }
        var uploadFile = file!;

        await using var stream = uploadFile.OpenReadStream();
        return await ExecuteAndAuditAsync(
            () => _service.UploadAsync(path, stream, uploadFile.ContentType, overwrite, ct),
            "Uploaded",
            "Файл загружен на Яндекс.Диск.",
            new { Path = path, uploadFile.FileName, uploadFile.Length, uploadFile.ContentType, Overwrite = overwrite },
            null,
            ct);
    }

    [HttpPost("connections/{id}/upload")]
    [RequestSizeLimit(50L * 1024 * 1024 * 1024)]
    public async Task<ActionResult<YandexDiskOperationResultDto>> Upload(
        string id,
        [FromForm] IFormFile? file,
        [FromForm] string? path,
        [FromForm] bool overwrite = true,
        CancellationToken ct = default)
    {
        var forbidden = await RequirePermissionAsync(permission => permission.CanCreate, ct);
        if (forbidden is not null) return forbidden;

        var uploadError = UploadValidationHelper.ValidateRequiredFile(file, "Выберите файл для загрузки.");
        if (uploadError is not null)
        {
            return BadRequest(uploadError.Message);
        }
        var uploadFile = file!;

        await using var stream = uploadFile.OpenReadStream();
        return await ExecuteAndAuditAsync(
            () => _service.UploadAsync(id, path, stream, uploadFile.ContentType, overwrite, ct),
            "Uploaded",
            "Файл загружен на Я.Диск.",
            new { Id = id, Path = path, uploadFile.FileName, uploadFile.Length, uploadFile.ContentType, Overwrite = overwrite },
            null,
            ct);
    }

    [HttpGet("download")]
    public async Task<IActionResult> Download([FromQuery] string? path, CancellationToken ct)
    {
        var forbidden = await RequirePermissionAsync(permission => permission.CanExport, ct);
        if (forbidden is not null) return forbidden;

        try
        {
            var file = await _service.OpenReadAsync(path, ct);
            await AddAuditAsync(
                "Downloaded",
                "Файл скачан с Яндекс.Диска.",
                new { Path = path, file.FileName, Size = file.SizeBytes },
                ct);
            return File(file.Content, file.ContentType, file.FileName);
        }
        catch (YandexDiskOperationException ex)
        {
            return MapError(ex);
        }
    }

    [HttpGet("connections/{id}/download")]
    public async Task<IActionResult> Download(string id, [FromQuery] string? path, CancellationToken ct)
    {
        var forbidden = await RequirePermissionAsync(permission => permission.CanExport, ct);
        if (forbidden is not null) return forbidden;

        try
        {
            var file = await _service.OpenReadAsync(id, path, ct);
            await AddAuditAsync(
                "Downloaded",
                "Файл скачан с Я.Диска.",
                new { Id = id, Path = path, file.FileName, Size = file.SizeBytes },
                ct);
            return File(file.Content, file.ContentType, file.FileName);
        }
        catch (YandexDiskOperationException ex)
        {
            return MapError(ex);
        }
    }

    [HttpGet("text")]
    public async Task<ActionResult<YandexDiskTextFileDto>> GetText([FromQuery] string? path, CancellationToken ct)
    {
        var forbidden = await RequirePermissionAsync(permission => permission.CanEdit, ct);
        if (forbidden is not null) return forbidden;

        return await ExecuteAsync(() => _service.GetTextFileAsync(path, ct));
    }

    [HttpGet("connections/{id}/text")]
    public async Task<ActionResult<YandexDiskTextFileDto>> GetText(string id, [FromQuery] string? path, CancellationToken ct)
    {
        var forbidden = await RequirePermissionAsync(permission => permission.CanEdit, ct);
        if (forbidden is not null) return forbidden;

        return await ExecuteAsync(() => _service.GetTextFileAsync(id, path, ct));
    }

    [HttpPut("text")]
    public async Task<ActionResult<YandexDiskOperationResultDto>> SaveText(
        [FromBody] UpdateYandexDiskTextFileRequest request,
        CancellationToken ct)
    {
        var forbidden = await RequirePermissionAsync(permission => permission.CanEdit, ct);
        if (forbidden is not null) return forbidden;

        return await ExecuteAndAuditAsync(
            () => _service.SaveTextFileAsync(request, ct),
            "TextUpdated",
            "Текстовый файл обновлен на Яндекс.Диске.",
            new { request.Path, ContentLength = request.Content?.Length ?? 0, request.Overwrite },
            null,
            ct);
    }

    [HttpPut("connections/{id}/text")]
    public async Task<ActionResult<YandexDiskOperationResultDto>> SaveText(
        string id,
        [FromBody] UpdateYandexDiskTextFileRequest request,
        CancellationToken ct)
    {
        var forbidden = await RequirePermissionAsync(permission => permission.CanEdit, ct);
        if (forbidden is not null) return forbidden;

        return await ExecuteAndAuditAsync(
            () => _service.SaveTextFileAsync(id, request, ct),
            "TextUpdated",
            "Текстовый файл обновлен на Я.Диске.",
            new { Id = id, request.Path, ContentLength = request.Content?.Length ?? 0, request.Overwrite },
            null,
            ct);
    }

    [HttpPost("crm/case-documents/{documentId:int}/upload")]
    public async Task<ActionResult<YandexDiskOperationResultDto>> UploadCaseDocument(
        int documentId,
        [FromQuery] bool? overwrite,
        CancellationToken ct)
    {
        var yandexForbidden = await RequirePermissionAsync(permission => permission.CanCreate, ct);
        if (yandexForbidden is not null) return yandexForbidden;

        var caseForbidden = await RequireSectionPermissionAsync(RolePermissionCatalog.Cases, permission => permission.CanExport, ct);
        if (caseForbidden is not null) return caseForbidden;

        var visibility = await _db.ResolveDataVisibilityAsync(User, RolePermissionCatalog.Cases, ct);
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
            .AsNoTracking()
            .Include(item => item.Client)
            .Include(item => item.LegalEntity)
            .ApplyClientCaseVisibility(visibility)
            .FirstOrDefaultAsync(item => item.Id == document.ClientCaseId, ct);
        if (clientCase is null)
        {
            return NotFound();
        }

        var read = await ReadCaseDocumentForDiskAsync(document, ct);
        await using var verifiedFile = read.File;
        if (read.Status == ProductStorageReadStatus.Deleted) return NotFound();
        if (read.Status != ProductStorageReadStatus.Legacy
            && (read.Status != ProductStorageReadStatus.Available || verifiedFile?.SizeBytes != document.SizeBytes))
            return UnavailableCaseDocumentCopy();
        await using var localFile = OpenLegacyCaseDocumentForDisk(document, read.Status);
        var stream = read.Status == ProductStorageReadStatus.Legacy ? localFile : verifiedFile?.Content;
        if (stream is null) return NotFound();
        if (await RequirePermissionAsync(permission => permission.CanCreate, ct) is { } diskDenied)
            return diskDenied;
        if (await RequireSectionPermissionAsync(RolePermissionCatalog.Cases, permission => permission.CanExport, ct) is { } exportDenied)
            return exportDenied;
        var currentCase = await FindVisibleDiskCaseAsync(document.ClientCaseId, ct);
        if (currentCase is null || currentCase.ClientId != clientCase.ClientId || currentCase.LegalEntityId != clientCase.LegalEntityId
            || !await IsCurrentCaseDocumentAsync(document, ct))
            return NotFound();
        return await ExecuteAndAuditAsync(
            () => _service.UploadCrmDocumentAsync(new YandexDiskCrmDocumentUpload(
                stream,
                document.ContentType,
                document.OriginalFileName,
                "caseDocument",
                document.DocumentType,
                document.DocumentKey,
                document.UploadedAt,
                Path.GetFileNameWithoutExtension(document.OriginalFileName),
                clientCase.Client?.Name,
                clientCase.LegalEntity?.ShortName ?? clientCase.LegalEntity?.FullName,
                clientCase.CaseNumber,
                clientCase.Title,
                overwrite),
                ct),
            "CrmCaseDocumentUploaded",
            "Документ дела отправлен на Яндекс.Диск.",
            new
            {
                DocumentId = document.Id,
                document.ClientCaseId,
                document.OriginalFileName,
                document.DocumentType,
                Overwrite = overwrite,
            },
            result => YandexDiskCrmSyncStateRecorder.RecordSuccessAsync(
                _db,
                "caseDocument",
                "caseDocument",
                document.Id,
                document.OriginalFileName,
                result.Path,
                document.ClientCaseId,
                ct),
            ct,
            async ex =>
            {
                await YandexDiskCrmSyncStateRecorder.RecordFailureAsync(
                    _db,
                    "caseDocument",
                    "caseDocument",
                    document.Id,
                    document.OriginalFileName,
                    document.ClientCaseId,
                    ex,
                    ct);
                await _db.SaveChangesAsync(ct);
            });
    }

    [HttpPost("crm/tasks/{taskId:int}/files/{fileId:int}/upload")]
    public async Task<ActionResult<YandexDiskOperationResultDto>> UploadTaskFile(
        int taskId,
        int fileId,
        [FromQuery] bool? overwrite,
        CancellationToken ct)
    {
        var yandexForbidden = await RequirePermissionAsync(permission => permission.CanCreate, ct);
        if (yandexForbidden is not null) return yandexForbidden;

        var taskForbidden = await RequireSectionPermissionAsync(RolePermissionCatalog.Tasks, permission => permission.CanExport, ct);
        if (taskForbidden is not null) return taskForbidden;

        var visibility = await _db.ResolveDataVisibilityAsync(User, RolePermissionCatalog.Tasks, ct);
        if (visibility is null)
        {
            return Unauthorized();
        }

        var task = await _db.TaskJournalItems
            .AsNoTracking()
            .Include(item => item.Client)
            .Include(item => item.LegalEntity)
            .Include(item => item.ClientCase)
            .Include(item => item.Participants)
            .ApplyTaskVisibility(visibility, _db)
            .FirstOrDefaultAsync(item => item.Id == taskId, ct);
        if (task is null)
        {
            return NotFound();
        }

        var taskFile = await _db.TaskJournalFiles
            .AsNoTracking()
            .FirstOrDefaultAsync(item => item.Id == fileId && item.TaskJournalItemId == taskId, ct);
        if (taskFile is null)
        {
            return NotFound();
        }

        var fullPath = ResolveTaskFilePath(taskFile.StoragePath);
        if (!System.IO.File.Exists(fullPath))
        {
            return NotFound(new { message = "Файл не найден в хранилище." });
        }

        await using var stream = System.IO.File.OpenRead(fullPath);
        return await ExecuteAndAuditAsync(
            () => _service.UploadCrmDocumentAsync(new YandexDiskCrmDocumentUpload(
                stream,
                taskFile.ContentType,
                taskFile.OriginalFileName,
                "taskFile",
                "Файл задачи",
                taskFile.DocumentKey,
                taskFile.UploadedAt,
                Path.GetFileNameWithoutExtension(taskFile.OriginalFileName),
                task.Client?.Name,
                task.LegalEntity?.ShortName ?? task.LegalEntity?.FullName,
                task.ClientCase?.CaseNumber,
                task.ClientCase?.Title ?? task.Title,
                overwrite),
                ct),
            "CrmTaskFileUploaded",
            "Файл задачи отправлен на Яндекс.Диск.",
            new
            {
                TaskId = task.Id,
                FileId = taskFile.Id,
                taskFile.OriginalFileName,
                task.Title,
                Overwrite = overwrite,
            },
            result => YandexDiskCrmSyncStateRecorder.RecordSuccessAsync(
                _db,
                "taskFile",
                "taskFile",
                taskFile.Id,
                taskFile.OriginalFileName,
                result.Path,
                task.Id,
                ct),
            ct,
            async ex =>
            {
                await YandexDiskCrmSyncStateRecorder.RecordFailureAsync(
                    _db,
                    "taskFile",
                    "taskFile",
                    taskFile.Id,
                    taskFile.OriginalFileName,
                    task.Id,
                    ex,
                    ct);
                await _db.SaveChangesAsync(ct);
            });
    }

    private async Task<ActionResult?> RequirePermissionAsync(Func<RolePermission, bool> isAllowed, CancellationToken ct)
    {
        if (await _db.IsUserAdminOrLegacyFallbackAsync(User, ct))
        {
            return null;
        }

        var userId = User.GetUserId();
        if (!userId.HasValue)
        {
            return Forbid();
        }

        var permission = await _db.GetUserSectionPermissionAsync(userId.Value, RolePermissionCatalog.YandexDisk, ct);
        return permission is not null && permission.CanView && isAllowed(permission)
            ? null
            : Forbid();
    }

    private async Task<ActionResult?> RequireSectionPermissionAsync(
        string section,
        Func<RolePermission, bool> isAllowed,
        CancellationToken ct)
    {
        if (await _db.IsUserAdminOrLegacyFallbackAsync(User, ct))
        {
            return null;
        }

        var userId = User.GetUserId();
        if (!userId.HasValue)
        {
            return Forbid();
        }

        var permission = await _db.GetUserSectionPermissionAsync(userId.Value, section, ct);
        return permission is not null && permission.CanView && isAllowed(permission)
            ? null
            : Forbid();
    }

    private async Task<ActionResult<T>> ExecuteAndAuditAsync<T>(
        Func<Task<T>> action,
        string auditAction,
        string description,
        object metadata,
        Func<T, Task>? afterSuccess,
        CancellationToken ct,
        Func<YandexDiskOperationException, Task>? afterFailure = null)
    {
        try
        {
            var result = await action();
            if (afterSuccess is not null)
            {
                await afterSuccess(result);
            }

            await AddAuditAsync(auditAction, description, metadata, ct);
            return result;
        }
        catch (YandexDiskOperationException ex)
        {
            if (afterFailure is not null)
            {
                await afterFailure(ex);
            }

            return MapError(ex);
        }
    }

    private static async Task<ActionResult<T>> ExecuteAsync<T>(Func<Task<T>> action)
    {
        try
        {
            return await action();
        }
        catch (YandexDiskOperationException ex)
        {
            return MapError(ex);
        }
    }

    private async Task AddAuditAsync(string action, string description, object metadata, CancellationToken ct)
    {
        _db.ObjectAuditEvents.Add(new ObjectAuditEvent
        {
            ObjectType = "yandex-disk",
            ObjectId = 0,
            Action = action,
            Description = description,
            ActorUserId = User.GetUserId(),
            ActorUserName = User.GetDisplayName(),
            MetadataJson = JsonSerializer.Serialize(metadata, JsonOptions),
            CreatedAt = DateTime.UtcNow,
        });
        await _db.SaveChangesAsync(ct);
    }

    private string ResolveTaskFilePath(string storagePath)
    {
        var root = Path.GetFullPath(_taskFilesRoot);
        var fullPath = Path.GetFullPath(Path.Combine(root, storagePath));
        var relative = Path.GetRelativePath(root, fullPath);
        if (Path.IsPathRooted(relative) || relative is "." or ".."
            || relative.StartsWith(".." + Path.DirectorySeparatorChar, StringComparison.Ordinal))
        {
            throw new InvalidOperationException("Некорректный путь файла задачи.");
        }

        return fullPath;
    }

    private static ActionResult MapError(YandexDiskOperationException ex)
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

    private const string CaseFolderPrefix = "integrations.yandexDisk.caseFolder.";

    [HttpGet("crm/cases/{caseId:int}/folder")]
    public async Task<ActionResult<CaseDiskFolderState>> GetCaseFolder(int caseId, CancellationToken ct)
    {
        var clientCase = await FindVisibleDiskCaseAsync(caseId, ct);
        if (clientCase is null) return NotFound();

        var stored = await ReadCaseFolderValueAsync(caseId, ct);
        var folder = ReadBindingForCase(stored, clientCase);
        var admin = await _db.IsApprovedUserAdminAsync(User, ct);
        Response.Headers.CacheControl = "no-store";
        return new CaseDiskFolderState(folder is not null, admin ? folder?.ConnectionId : null, admin ? folder?.RelativePath : null,
            admin || folder is not null ? CaseFolderVersion(stored) : null);
    }

    [HttpGet("crm/cases/{caseId:int}/folder/choices")]
    public async Task<ActionResult<CaseDiskFolderChoices>> ListCaseFolderChoices(int caseId, [FromQuery] string? connectionId,
        [FromQuery] string? path, [FromQuery] int offset, CancellationToken ct)
    {
        if (!await _db.IsApprovedUserAdminAsync(User, ct)) return Forbid();
        if (await FindVisibleDiskCaseAsync(caseId, ct) is null) return NotFound();
        if (string.IsNullOrWhiteSpace(connectionId) || connectionId.Length > 100
            || !TryCaseFolderPath(path, out var relative) || offset < 0)
            return BadRequest("Укажите подключение и корректный путь внутри него.");

        Response.Headers.CacheControl = "no-store";
        try
        {
            var listing = await _service.ListExistingFoldersPageAsync(connectionId, relative, offset, ct);
            var pathPrefix = listing.Current.FullPath.TrimEnd('/') + "/";
            if (listing.Current.Type != "dir" || listing.Current.Path != (relative.Length == 0 ? "/" : "/" + relative)
                || string.IsNullOrEmpty(listing.Current.FullPath))
                return NotFound("Папка недоступна.");

            var folders = listing.Items.Where(item => item.Type == "dir" && item.Name.Length > 0 && !item.Name.Contains('/')
                && item.FullPath == pathPrefix + item.Name
                && TryCaseFolderPath(relative.Length == 0 ? item.Name : relative + "/" + item.Name, out _))
                .Select(item => item.Name).ToList();
            var next = (long)listing.Offset + listing.Limit;
            return new CaseDiskFolderChoices(folders, listing.Limit > 0 && next > offset && next < listing.Total ? (int)next : null);
        }
        catch (YandexDiskOperationException ex)
        {
            return MapBoundFolderError(ex);
        }
    }

    [HttpPut("crm/cases/{caseId:int}/folder")]
    public async Task<ActionResult<CaseDiskFolderState>> SetCaseFolder(int caseId, [FromBody] SetCaseDiskFolderRequest request, CancellationToken ct)
    {
        if (!await _db.IsApprovedUserAdminAsync(User, ct)) return Forbid();
        var clientCase = await FindVisibleDiskCaseAsync(caseId, ct);
        if (clientCase is null) return NotFound();
        var connectionId = request.ConnectionId?.Trim();
        if (string.IsNullOrWhiteSpace(connectionId) || connectionId.Length > 100
            || !TryCaseFolderPath(request.Path?.Trim().Trim('/'), out var path) || path.Length == 0)
            return BadRequest("Укажите подключение и путь к существующей папке дела.");
        if (request.Version != CaseFolderVersion(await ReadCaseFolderValueAsync(caseId, ct)))
            return CaseFolderChanged();

        YandexDiskFolderIdentity identity;
        try
        {
            identity = await _service.GetExistingFolderIdentityAsync(connectionId, path, ct);
        }
        catch (YandexDiskOperationException ex)
        {
            return MapBoundFolderError(ex);
        }

        try
        {
            return await SaveCaseFolderAsync(clientCase, connectionId, path, identity, request.Version, ct);
        }
        catch (Exception ex) when (IsCaseFolderWriteConflict(ex))
        {
            return CaseFolderChanged();
        }
    }

    private async Task<ActionResult<CaseDiskFolderState>> SaveCaseFolderAsync(ClientCase clientCase, string connectionId, string path,
        YandexDiskFolderIdentity identity, string? version, CancellationToken ct)
    {
        var caseId = clientCase.Id;
        await using var transaction = await _db.Database.BeginTransactionAsync(IsolationLevel.Serializable, ct);
        if (!await _db.IsApprovedUserAdminAsync(User, ct)) return Forbid();
        var currentCase = await FindVisibleDiskCaseAsync(caseId, ct);
        if (currentCase is null || currentCase.ClientId != clientCase.ClientId || currentCase.LegalEntityId != clientCase.LegalEntityId)
            return Conflict("Дело изменилось. Откройте его снова и проверьте папку.");
        var key = CaseFolderKey(caseId);
        var row = await _db.SystemSettings.SingleOrDefaultAsync(item => item.Key == key, ct);
        if (version != CaseFolderVersion(row?.Value)) return CaseFolderChanged();
        var otherValues = await _db.SystemSettings.AsNoTracking()
            .Where(item => item.Key.StartsWith(CaseFolderPrefix) && item.Key != key).Select(item => item.Value).ToListAsync(ct);
        if (otherValues.Select(ReadBinding).Any(binding => binding is not null
            && (binding.Folder.ResourceId == identity.ResourceId
                || PathsOverlap(binding.Folder.FullPath, identity.FullPath))))
            return Conflict("Эта папка или вложенная в неё папка уже связана с другим делом.");

        if (row is null)
        {
            row = new SystemSetting { Key = key };
            _db.SystemSettings.Add(row);
        }
        row.Value = JsonSerializer.Serialize(new CaseFolderBinding(connectionId, path, identity, clientCase.ClientId, clientCase.LegalEntityId,
            Guid.NewGuid()), JsonOptions);
        row.UpdatedAt = DateTime.UtcNow;
        await AddAuditAsync("CrmCaseFolderBound", "Папка Яндекс.Диска привязана к делу.", new { CaseId = caseId, ConnectionId = connectionId }, ct);
        await transaction.CommitAsync(ct);
        return new CaseDiskFolderState(true, connectionId, path, CaseFolderVersion(row.Value));
    }

    [HttpDelete("crm/cases/{caseId:int}/folder")]
    public async Task<ActionResult<CaseDiskFolderState>> UnbindCaseFolder(int caseId, [FromHeader(Name = "If-Match")] string? version, CancellationToken ct)
    {
        if (!await _db.IsApprovedUserAdminAsync(User, ct)) return Forbid();
        try
        {
            return await RemoveCaseFolderAsync(caseId, version, ct);
        }
        catch (Exception ex) when (IsCaseFolderWriteConflict(ex))
        {
            return CaseFolderChanged();
        }
    }

    private async Task<ActionResult<CaseDiskFolderState>> RemoveCaseFolderAsync(int caseId, string? version, CancellationToken ct)
    {
        await using var transaction = await _db.Database.BeginTransactionAsync(IsolationLevel.Serializable, ct);
        if (!await _db.IsApprovedUserAdminAsync(User, ct)) return Forbid();
        if (await FindVisibleDiskCaseAsync(caseId, ct) is null) return NotFound();
        var key = CaseFolderKey(caseId);
        var row = await _db.SystemSettings.SingleOrDefaultAsync(item => item.Key == key, ct);
        if (version != CaseFolderVersion(row?.Value)) return CaseFolderChanged();
        if (row is not null && !IsUnboundCaseFolderValue(row.Value))
        {
            // Keep a version after removal so a request from before a bind/unbind cycle is still stale.
            row.Value = $"unbound:{Guid.NewGuid():N}";
            row.UpdatedAt = DateTime.UtcNow;
            await AddAuditAsync("CrmCaseFolderUnbound", "Привязка папки Яндекс.Диска к делу снята.", new { CaseId = caseId }, ct);
        }
        await transaction.CommitAsync(ct);
        return new CaseDiskFolderState(false, null, null, CaseFolderVersion(row?.Value));
    }

    private static ObjectResult CaseFolderChanged()
        => new("Настройки папки уже изменились. Обновите привязку и проверьте текущую папку.") { StatusCode = 412 };

    private static string CaseFolderVersion(string? value)
        => value is null ? "\"none\"" : $"\"{Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(value)))}\"";

    private static bool IsCaseFolderWriteConflict(Exception exception)
    {
        for (Exception? current = exception; current is not null; current = current.InnerException)
        {
            if (current is DbUpdateConcurrencyException
                || current is Microsoft.Data.Sqlite.SqliteException { SqliteErrorCode: 5 or 6 }
                || current is Microsoft.Data.Sqlite.SqliteException { SqliteExtendedErrorCode: 2067 } sqlite
                    && sqlite.Message.Contains("SystemSettings.Key", StringComparison.Ordinal)
                || current is Npgsql.PostgresException { SqlState: Npgsql.PostgresErrorCodes.UniqueViolation, ConstraintName: "IX_SystemSettings_Key" }
                || current is Npgsql.PostgresException { SqlState: Npgsql.PostgresErrorCodes.SerializationFailure
                    or Npgsql.PostgresErrorCodes.DeadlockDetected or Npgsql.PostgresErrorCodes.LockNotAvailable }) return true;
        }
        return false;
    }

    [HttpGet("crm/cases/{caseId:int}/folder/files")]
    public async Task<ActionResult<CaseDiskFolderPage>> ListCaseFolder(int caseId, [FromQuery] string? path, [FromQuery] int offset,
        [FromHeader(Name = "If-Match")] string? version, CancellationToken ct, [FromQuery] string? folderVersion = null)
    {
        var clientCase = await FindVisibleDiskCaseAsync(caseId, ct);
        if (clientCase is null) return NotFound();
        if (!TryCaseFolderPath(path, out var relative)) return BadRequest("Некорректный путь внутри папки дела.");
        var stored = await ReadCaseFolderValueAsync(caseId, ct);
        if (version != CaseFolderVersion(stored) || ReadBindingForCase(stored, clientCase) is not { } binding) return CaseFolderChanged();
        Response.Headers.CacheControl = "no-store";

        try
        {
            var (listing, currentFolderVersion) = await _service.ListBoundFolderAsync(binding.ConnectionId, binding.Folder, relative, Math.Max(0, offset), ct, folderVersion);
            if (await CheckCaseFolderReadAsync(caseId, stored, ct) is { } changed) return changed;
            var prefix = listing.Current.FullPath.TrimEnd('/') + "/";
            var items = listing.Items.Where(item => item.Type is "file" or "dir"
                && TryCaseFolderPath(item.Name, out _) && item.Name.Length > 0 && !item.Name.Contains('/')
                && item.FullPath == prefix + item.Name)
                .Select(item => new CaseDiskFolderItem(item.Name, item.Type == "dir", item.Size, item.Modified))
                .ToList();
            var next = (long)listing.Offset + listing.Limit;
            return new CaseDiskFolderPage(items, listing.Limit > 0 && next > offset && next < listing.Total ? (int)next : null, listing.Limit, currentFolderVersion);
        }
        catch (YandexDiskOperationException ex)
        {
            return MapBoundFolderError(ex);
        }
    }

    [HttpGet("crm/cases/{caseId:int}/folder/download")]
    public Task<IActionResult> DownloadCaseFolderFile(int caseId, [FromQuery] string? path,
        [FromHeader(Name = "If-Match")] string? version, CancellationToken ct, [FromQuery] string? folderVersion = null)
        => DownloadCaseFolderFileAsync(caseId, path, version, folderVersion, null, ct);

    [HttpGet("crm/cases/{caseId:int}/folder/documents/{documentId:int}/download")]
    public Task<IActionResult> DownloadVerifiedCaseFolderFile(int caseId, int documentId, [FromQuery] string? path,
        [FromHeader(Name = "If-Match")] string? version, CancellationToken ct, [FromQuery] string? folderVersion = null)
        => DownloadCaseFolderFileAsync(caseId, path, version, folderVersion, documentId, ct);

    private async Task<IActionResult> DownloadCaseFolderFileAsync(int caseId, string? path, string? version,
        string? folderVersion, int? documentId, CancellationToken ct)
    {
        Response.Headers.CacheControl = "no-store";
        var clientCase = await FindVisibleDiskCaseAsync(caseId, ct);
        if (clientCase is null) return NotFound();
        if (!TryCaseFolderPath(path, out var relative) || relative.Length == 0) return BadRequest("Выберите файл в папке дела.");
        var stored = await ReadCaseFolderValueAsync(caseId, ct);
        if (version != CaseFolderVersion(stored) || ReadBindingForCase(stored, clientCase) is not { } binding) return CaseFolderChanged();
        ClientCaseDocument? document = null;
        if (documentId is int expectedDocumentId)
        {
            var fileNameStart = relative.LastIndexOf('/') + 1;
            if (fileNameStart > 0 && string.IsNullOrWhiteSpace(folderVersion))
                return BadRequest("Выберите подпапку заново перед скачиванием копии.");
            document = await _db.ClientCaseDocuments.AsNoTracking()
                .SingleOrDefaultAsync(item => item.ClientCaseId == caseId && item.Id == expectedDocumentId, ct);
            if (document is null || !TryCaseFolderPath(document.OriginalFileName, out var originalName)
                || originalName != relative[fileNameStart..]) return NotFound();
        }

        try
        {
            var download = document is null
                ? await _service.OpenBoundFileAsync(binding.ConnectionId, binding.Folder, relative, ct, folderVersion)
                : await OpenVerifiedCaseDiskCopyAsync(document, binding, relative, folderVersion, ct);
            var file = download.File;
            var handedOff = false;
            try
            {
                if (await CheckCaseFolderReadAsync(caseId, stored, ct) is { } changed) return changed;
                await AddAuditAsync("CrmCaseFolderFileDownloaded", "Запрошено скачивание файла из папки дела.", new { CaseId = caseId, file.FileName }, ct);
                // Audit persistence and the provider request can wait while the binding or permissions change.
                await download.ConfirmFolderAsync(ct);
                if (document is not null && !await IsCurrentCaseDocumentAsync(document, ct)) return NotFound();
                if (await CheckCaseFolderReadAsync(caseId, stored, ct) is { } changedBeforeHandoff) return changedBeforeHandoff;
                handedOff = true;
                return File(file.Content, "application/octet-stream", file.FileName);
            }
            finally
            {
                if (!handedOff) await download.DisposeAsync();
            }
        }
        catch (YandexDiskOperationException ex)
        {
            return MapBoundFolderError(ex);
        }
    }

    private async Task<YandexDiskBoundFileDownload> OpenVerifiedCaseDiskCopyAsync(ClientCaseDocument document, CaseFolderBinding binding,
        string relative, string? folderVersion, CancellationToken ct)
    {
        var read = await ReadCaseDocumentForDiskAsync(document, ct);
        await using var verifiedFile = read.File;
        if (read.Status == ProductStorageReadStatus.Deleted)
            throw new YandexDiskOperationException(404, "Исходный документ больше недоступен.");
        if (read.Status != ProductStorageReadStatus.Legacy
            && (read.Status != ProductStorageReadStatus.Available || verifiedFile?.SizeBytes != document.SizeBytes))
            throw new YandexDiskOperationException(503, "Проверенная копия исходного документа временно недоступна.");
        await using var localFile = OpenLegacyCaseDocumentForDisk(document, read.Status);
        var original = read.Status == ProductStorageReadStatus.Legacy ? localFile : verifiedFile?.Content;
        if (original is null) throw new YandexDiskOperationException(404, "Исходный документ больше недоступен.");

        return await _service.OpenMatchingBoundFileAsync(binding.ConnectionId, binding.Folder, relative, original, ct, folderVersion);
    }

    [HttpPost("crm/cases/{caseId:int}/folder/documents/{documentId:int}")]
    public Task<ActionResult<YandexDiskOperationResultDto>> UploadBoundCaseDocument(int caseId, int documentId,
        [FromHeader(Name = "If-Match")] string? version, CancellationToken ct)
        => UseBoundCaseDocumentAsync(caseId, documentId, version, null, ct);

    [HttpGet("crm/cases/{caseId:int}/folder/documents/{documentId:int}/verification")]
    public Task<ActionResult<YandexDiskOperationResultDto>> VerifyBoundCaseDocument(int caseId, int documentId,
        [FromHeader(Name = "If-Match")] string? version, [FromQuery] string? path, CancellationToken ct, [FromQuery] string? folderVersion = null)
    {
        Response.Headers.CacheControl = "no-store";
        return UseBoundCaseDocumentAsync(caseId, documentId, version, path, ct, verifyOnly: true, folderVersion: folderVersion);
    }

    [HttpPost("crm/cases/{caseId:int}/folder/tasks/{taskId:int}/files/{fileId:int}")]
    public Task<ActionResult<YandexDiskOperationResultDto>> UploadBoundTaskFile(int caseId, int taskId, int fileId,
        [FromHeader(Name = "If-Match")] string? version, CancellationToken ct, [FromQuery] string? path = null,
        [FromQuery] string? folderVersion = null)
        => UseBoundTaskFileAsync(caseId, taskId, fileId, version, path, ct, folderVersion: folderVersion);

    [HttpGet("crm/cases/{caseId:int}/folder/tasks/{taskId:int}/files/{fileId:int}/verification")]
    public Task<ActionResult<YandexDiskOperationResultDto>> VerifyBoundTaskFile(int caseId, int taskId, int fileId,
        [FromHeader(Name = "If-Match")] string? version, [FromQuery] string? path, CancellationToken ct, [FromQuery] string? folderVersion = null)
    {
        Response.Headers.CacheControl = "no-store";
        return UseBoundTaskFileAsync(caseId, taskId, fileId, version, path, ct, verifyOnly: true, folderVersion: folderVersion);
    }

    private async Task<ActionResult<YandexDiskOperationResultDto>> UseBoundTaskFileAsync(int caseId, int taskId, int fileId,
        string? version, string? path, CancellationToken ct, bool verifyOnly = false, string? folderVersion = null)
    {
        if (!TryCaseFolderPath(path, out var relative)) return BadRequest("Некорректный путь внутри папки дела.");
        var files = await QueryVisibleCaseTaskFilesAsync(caseId, taskId, ct);
        var attachment = await files.SingleOrDefaultAsync(item => item.Id == fileId, ct);
        if (attachment is null) return NotFound();
        if (attachment.ClientCaseDocumentId is { } documentId)
        {
            return await UseBoundCaseDocumentAsync(caseId, documentId, version, relative, ct, async token =>
            {
                var current = await QueryVisibleCaseTaskFilesAsync(caseId, taskId, token);
                return await current.AnyAsync(item => item.Id == fileId && item.ClientCaseDocumentId == documentId, token);
            }, verifyOnly, folderVersion);
        }

        var clientCase = await FindVisibleDiskCaseAsync(caseId, ct, forEdit: true);
        if (clientCase is null) return NotFound();
        var stored = await ReadCaseFolderValueAsync(caseId, ct);
        if (version != CaseFolderVersion(stored) || ReadBindingForCase(stored, clientCase) is not { } binding)
            return CaseFolderChanged();
        if (!TryCaseFolderPath(attachment.OriginalFileName, out var fileName) || fileName.Length == 0 || fileName.Contains('/'))
            return BadRequest("У вложения некорректное имя файла.");

        var read = _productStorageReader is null
            ? new ProductStorageReadResult(ProductStorageReadStatus.Legacy)
            : await _productStorageReader.OpenReadAsync(LegacyStorageSources.TaskFiles, fileId, attachment.OriginalFileName, attachment.ContentType, ct);
        await using var verifiedFile = read.File;
        if (read.Status == ProductStorageReadStatus.Deleted) return NotFound();
        if (read.Status != ProductStorageReadStatus.Legacy
            && (read.Status != ProductStorageReadStatus.Available || verifiedFile?.SizeBytes != attachment.SizeBytes))
            return StatusCode(StatusCodes.Status503ServiceUnavailable, "Проверенная копия вложения временно недоступна.");
        await using var localFile = read.Status == ProductStorageReadStatus.Legacy ? OpenLegacyTaskFileForDisk(attachment) : null;
        var stream = read.Status == ProductStorageReadStatus.Legacy ? localFile : verifiedFile?.Content;
        if (stream is null) return NotFound();
        async Task<bool> SourceIsCurrent(CancellationToken token)
        {
            var currentFiles = await QueryVisibleCaseTaskFilesAsync(caseId, taskId, token);
            return await currentFiles.AnyAsync(item => item.Id == fileId && item.ClientCaseDocumentId == null
                && item.StoragePath == attachment.StoragePath && item.OriginalFileName == attachment.OriginalFileName
                && item.ContentType == attachment.ContentType && item.SizeBytes == attachment.SizeBytes
                && item.DocumentKey == attachment.DocumentKey && item.Version == attachment.Version
                && item.UploadedAt == attachment.UploadedAt, token);
        }

        var destination = relative.Length == 0 ? fileName : $"{relative}/{fileName}";
        if (verifyOnly)
            return await VerifyBoundCopyAsync(caseId, stored, binding, destination, stream, SourceIsCurrent, ct, folderVersion);
        return await WriteToBoundCaseFolderAsync(caseId, stored, binding, destination, stream, attachment.ContentType,
            "CrmTaskFileUploadedToCaseFolder", "Яндекс.Диск подтвердил наличие копии вложения задачи.",
            new { CaseId = caseId, TaskId = taskId, FileId = fileId }, SourceIsCurrent, ct, folderVersion);
    }

    private async Task<IQueryable<TaskJournalFile>> QueryVisibleCaseTaskFilesAsync(int caseId, int taskId, CancellationToken ct)
    {
        var access = await _db.ResolveSectionAccessAsync(User, RolePermissionCatalog.Tasks, ct, requireApprovedUser: true);
        if (access?.Permission?.CanView != true || !access.Permission.CanExport)
            return _db.TaskJournalFiles.AsNoTracking().Where(_ => false);
        return _db.TaskJournalItems.AsNoTracking().ApplyTaskVisibility(access.Visibility, _db)
            .Where(task => task.Id == taskId && task.ClientCaseId == caseId)
            .SelectMany(task => task.Files);
    }

    private FileStream? OpenLegacyTaskFileForDisk(TaskJournalFile attachment)
        => OpenLegacyLocalFileForDisk(() => ResolveTaskFilePath(attachment.StoragePath), attachment.SizeBytes);

    private static FileStream? OpenLegacyLocalFileForDisk(Func<string> resolvePath, long sizeBytes)
    {
        FileStream? stream = null;
        try
        {
            stream = System.IO.File.OpenRead(resolvePath());
            if (stream.Length != sizeBytes) return null;
            var verified = stream;
            stream = null;
            return verified;
        }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException
            or InvalidOperationException or ArgumentException or NotSupportedException)
        {
            return null;
        }
        finally { stream?.Dispose(); }
    }

    [HttpPost("crm/cases/{caseId:int}/folder/documents/{documentId:int}/subfolder")]
    public async Task<ActionResult<YandexDiskOperationResultDto>> UploadBoundCaseDocumentToSubfolder(int caseId, int documentId,
        [FromHeader(Name = "If-Match")] string? version, [FromQuery] string? path, CancellationToken ct, [FromQuery] string? folderVersion = null)
    {
        if (string.IsNullOrEmpty(path)) return BadRequest("Выберите подпапку дела.");
        return await UseBoundCaseDocumentAsync(caseId, documentId, version, path, ct, folderVersion: folderVersion);
    }

    private async Task<ActionResult<YandexDiskOperationResultDto>> UseBoundCaseDocumentAsync(int caseId, int documentId,
        string? version, string? path, CancellationToken ct, Func<CancellationToken, Task<bool>>? sourceIsCurrent = null,
        bool verifyOnly = false, string? folderVersion = null)
    {
        var clientCase = await FindVisibleDiskCaseAsync(caseId, ct, forEdit: true);
        if (clientCase is null) return NotFound();
        if (!TryCaseFolderPath(path, out var relative)) return BadRequest("Некорректный путь внутри папки дела.");
        var stored = await ReadCaseFolderValueAsync(caseId, ct);
        if (version != CaseFolderVersion(stored) || ReadBindingForCase(stored, clientCase) is not { } binding)
            return CaseFolderChanged();
        var document = await _db.ClientCaseDocuments.AsNoTracking()
            .SingleOrDefaultAsync(item => item.ClientCaseId == caseId && item.Id == documentId, ct);
        if (document is null) return NotFound();
        if (!TryCaseFolderPath(document.OriginalFileName, out var fileName) || fileName.Length == 0 || fileName.Contains('/'))
            return BadRequest("У документа некорректное имя файла.");

        var read = await ReadCaseDocumentForDiskAsync(document, ct);
        await using var verifiedFile = read.File;
        if (read.Status == ProductStorageReadStatus.Deleted) return NotFound();
        if (read.Status != ProductStorageReadStatus.Legacy
            && (read.Status != ProductStorageReadStatus.Available || verifiedFile?.SizeBytes != document.SizeBytes))
            return UnavailableCaseDocumentCopy();
        await using var localFile = OpenLegacyCaseDocumentForDisk(document, read.Status);
        var stream = read.Status == ProductStorageReadStatus.Legacy ? localFile : verifiedFile?.Content;
        if (stream is null) return NotFound();
        async Task<bool> SourceIsCurrent(CancellationToken token)
            => await IsCurrentCaseDocumentAsync(document, token)
                && (sourceIsCurrent is null || await sourceIsCurrent(token));

        var destination = relative.Length == 0 ? fileName : $"{relative}/{fileName}";
        if (verifyOnly)
            return await VerifyBoundCopyAsync(caseId, stored, binding, destination, stream, SourceIsCurrent, ct, folderVersion);
        return await WriteToBoundCaseFolderAsync(caseId, stored, binding, destination, stream, document.ContentType,
            "CrmDocumentUploadedToCaseFolder", "Яндекс.Диск подтвердил наличие копии документа.",
            new { CaseId = caseId, DocumentId = documentId }, SourceIsCurrent, ct, folderVersion);
    }

    private async Task<ActionResult<YandexDiskOperationResultDto>> VerifyBoundCopyAsync(int caseId, string? stored,
        CaseFolderBinding binding, string destination, Stream stream, Func<CancellationToken, Task<bool>> sourceIsCurrent,
        CancellationToken ct, string? folderVersion)
    {
        if (await CheckCaseFolderReadAsync(caseId, stored, ct, forEdit: true) is { } unavailable) return unavailable;
        if (!await sourceIsCurrent(ct)) return NotFound();
        try
        {
            var verification = await _service.VerifyBoundFileAsync(binding.ConnectionId, binding.Folder, destination, stream, ct, folderVersion);
            if (await CheckCaseFolderReadAsync(caseId, stored, ct, forEdit: true) is { } changed) return changed;
            if (!await sourceIsCurrent(ct)) return NotFound();
            return new YandexDiskOperationResultDto
            {
                Success = verification == BoundDiskFileVerification.Match,
                Path = verification == BoundDiskFileVerification.Match ? destination : string.Empty,
                VerificationStatus = verification == BoundDiskFileVerification.Different ? "different" : null,
            };
        }
        catch (YandexDiskOperationException ex)
        {
            return MapBoundFolderError(ex);
        }
    }

    private async Task<ActionResult<YandexDiskOperationResultDto>> WriteToBoundCaseFolderAsync(
        int caseId, string? stored, CaseFolderBinding binding, string destination, Stream stream, string contentType,
        string auditAction, string auditDescription, object auditMetadata, Func<CancellationToken, Task<bool>> sourceIsCurrent,
        CancellationToken ct, string? folderVersion)
    {
        // Access and destination may change while the document is prepared, including during a replica read.
        if (await CheckCaseFolderReadAsync(caseId, stored, ct, forEdit: true) is { } unavailable) return unavailable;
        if (!await sourceIsCurrent(ct)) return NotFound();

        async Task<ObjectResult> RecordUnconfirmedWriteAsync()
        {
            await AddAuditAsync("CrmCaseFolderCopyUnconfirmed",
                "CRM не подтвердила копию в папке дела на Яндекс.Диске. Файл мог сохраниться.", auditMetadata, ct);
            return UnconfirmedBoundFolderWrite();
        }

        try
        {
            var result = await _service.UploadToExistingFolderAsync(binding.ConnectionId, binding.Folder,
                destination, stream, contentType, ct, folderVersion);
            if (!result.Success) return new YandexDiskOperationResultDto { Success = false, Path = string.Empty };

            if (await CheckCaseFolderReadAsync(caseId, stored, ct, forEdit: true) is not null || !await sourceIsCurrent(ct))
                return await RecordUnconfirmedWriteAsync();

            await AddAuditAsync(auditAction, auditDescription, auditMetadata, ct);
            // The journal write can wait behind another transaction. Check again before returning the path.
            if (await CheckCaseFolderReadAsync(caseId, stored, ct, forEdit: true) is not null || !await sourceIsCurrent(ct))
                return await RecordUnconfirmedWriteAsync();
            return new YandexDiskOperationResultDto { Success = true, Path = destination };
        }
        catch (YandexDiskOperationException ex) when (ex.OutcomeUnknown)
        {
            return await RecordUnconfirmedWriteAsync();
        }
        catch (YandexDiskOperationException ex)
        {
            return MapBoundFolderError(ex);
        }
    }

    private Task<ProductStorageReadResult> ReadCaseDocumentForDiskAsync(ClientCaseDocument document, CancellationToken ct)
        => _productStorageReader is null
            ? Task.FromResult(new ProductStorageReadResult(ProductStorageReadStatus.Legacy))
            : _productStorageReader.OpenReadAsync(LegacyStorageSources.CaseDocuments,
                document.Id, document.OriginalFileName, document.ContentType, ct);

    private Stream? OpenLegacyCaseDocumentForDisk(ClientCaseDocument document, ProductStorageReadStatus status)
        => status == ProductStorageReadStatus.Legacy
            ? OpenLegacyLocalFileForDisk(() => _caseDocumentStorage.ResolvePath(document.StoragePath), document.SizeBytes)
            : null;

    private Task<bool> IsCurrentCaseDocumentAsync(ClientCaseDocument document, CancellationToken ct)
        => _db.ClientCaseDocuments.AsNoTracking().AnyAsync(item => item.Id == document.Id
            && item.ClientCaseId == document.ClientCaseId && item.OriginalFileName == document.OriginalFileName
            && item.ContentType == document.ContentType && item.StoragePath == document.StoragePath && item.SizeBytes == document.SizeBytes
            && item.DocumentKey == document.DocumentKey && item.Version == document.Version
            && item.DocumentType == document.DocumentType && item.UploadedAt == document.UploadedAt, ct);

    private ObjectResult UnavailableCaseDocumentCopy()
        => StatusCode(StatusCodes.Status503ServiceUnavailable, "Проверенная копия документа временно недоступна. Повторите отправку позже.");

    private static ActionResult MapBoundFolderError(YandexDiskOperationException ex)
        => ex.OutcomeUnknown
            ? UnconfirmedBoundFolderWrite()
            : ex.StatusCode switch
            {
                404 => new NotFoundObjectResult("Папка или файл недоступны. Проверьте привязку дела."),
                409 when ex.FolderSelectionChanged => new ConflictObjectResult(new
                {
                    code = "case-disk-folder-selection-changed",
                    message = "Подпапка дела изменилась. Выберите папку заново.",
                }),
                409 when ex.FileContentChanged => new ConflictObjectResult(new
                {
                    code = "case-disk-copy-content-changed",
                    message = "Файл на Диске отличается от исходного документа в CRM.",
                }),
                409 => new ConflictObjectResult("Папка изменилась или файл с таким именем уже существует."),
                412 => new ObjectResult("Не удалось подтвердить прежнюю папку на Яндекс.Диске. Если папку перенесли или заменили, администратору нужно привязать её заново.") { StatusCode = 412 },
                >= 500 => new ObjectResult("Яндекс.Диск временно недоступен.") { StatusCode = 502 },
                _ => new BadRequestObjectResult("Яндекс.Диск не подтвердил доступ к папке или файлу."),
            };

    private static ObjectResult UnconfirmedBoundFolderWrite()
        => new("Не удалось подтвердить запись на Яндекс.Диск. Проверьте содержимое папки перед повтором.") { StatusCode = 502 };

    private async Task<ClientCase?> FindVisibleDiskCaseAsync(int caseId, CancellationToken ct, bool forEdit = false)
    {
        var access = await _db.ResolveSectionAccessAsync(User, RolePermissionCatalog.Cases, ct, requireApprovedUser: true);
        if (access?.Permission?.CanView != true || (forEdit && !access.Permission.CanEdit)) return null;
        return await _db.ClientCases.AsNoTracking().ApplyClientCaseVisibility(access.Visibility)
            .Where(item => item.Id == caseId)
            .Select(item => new ClientCase { Id = item.Id, ClientId = item.ClientId, LegalEntityId = item.LegalEntityId })
            .SingleOrDefaultAsync(ct);
    }

    private async Task<ActionResult?> CheckCaseFolderReadAsync(int caseId, string? stored, CancellationToken ct, bool forEdit = false)
    {
        var currentCase = await FindVisibleDiskCaseAsync(caseId, ct, forEdit);
        if (currentCase is null) return NotFound();
        var currentValue = await ReadCaseFolderValueAsync(caseId, ct);
        return !string.Equals(stored, currentValue, StringComparison.Ordinal) || ReadBindingForCase(currentValue, currentCase) is null
            ? CaseFolderChanged() : null;
    }

    private Task<string?> ReadCaseFolderValueAsync(int caseId, CancellationToken ct)
    {
        var key = CaseFolderKey(caseId);
        return _db.SystemSettings.AsNoTracking().Where(item => item.Key == key).Select(item => item.Value).SingleOrDefaultAsync(ct);
    }

    private static CaseFolderBinding? ReadBindingForCase(string? value, ClientCase clientCase)
    {
        var binding = value is null ? null : ReadBinding(value);
        return binding?.ClientId == clientCase.ClientId && binding?.LegalEntityId == clientCase.LegalEntityId ? binding : null;
    }

    private static CaseFolderBinding? ReadBinding(string value)
    {
        if (IsUnboundCaseFolderValue(value)) return null;
        try
        {
            var binding = JsonSerializer.Deserialize<CaseFolderBinding>(value, JsonOptions);
            return binding is { Folder.ResourceId.Length: > 0, Folder.FullPath.Length: > 0, ConnectionId.Length: > 0 }
                ? binding : null;
        }
        catch (JsonException) { return null; }
    }

    private static bool IsUnboundCaseFolderValue(string value) => value.StartsWith("unbound:", StringComparison.Ordinal);

    private static string CaseFolderKey(int caseId) => FormattableString.Invariant($"{CaseFolderPrefix}{caseId}");

    private static bool PathsOverlap(string first, string second)
        => first.Equals(second, StringComparison.OrdinalIgnoreCase)
            || first.StartsWith(second + "/", StringComparison.OrdinalIgnoreCase)
            || second.StartsWith(first + "/", StringComparison.OrdinalIgnoreCase);

    private static bool TryCaseFolderPath(string? path, out string relative)
    {
        relative = path ?? "";
        return relative.Length <= 1000 && !relative.Any(char.IsControl)
            && !relative.Contains('\\') && !relative.Contains(':')
            && (relative.Length == 0 || relative.Split('/').All(part => part.Length > 0 && part == part.Trim() && part is not ("." or "..")));
    }

    private sealed record CaseFolderBinding(string ConnectionId, string RelativePath, YandexDiskFolderIdentity Folder, int? ClientId, int? LegalEntityId,
        Guid? ChangeId = null);
}

public sealed record SetCaseDiskFolderRequest(string? ConnectionId, string? Path, string? Version);
public sealed record CaseDiskFolderState(bool Linked, string? ConnectionId, string? Path, string? Version);
public sealed record CaseDiskFolderChoices(IReadOnlyList<string> Folders, int? NextOffset);
public sealed record CaseDiskFolderItem(string Name, bool IsDirectory, long? Size, DateTime? Modified);
public sealed record CaseDiskFolderPage(IReadOnlyList<CaseDiskFolderItem> Items, int? NextOffset, int PageSize, string? FolderVersion);
