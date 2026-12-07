using System.Text.Json;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using PayPlanner.Api.Data;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;

namespace PayPlanner.Api.Controllers;

[ApiController]
[Authorize]
[Route("api/yandex-disk/cases")]
public sealed class CaseYandexFolderController(IYandexDiskService service, PaymentContext db) : ControllerBase
{
    [HttpGet("{caseId:int}/folder")]
    public async Task<ActionResult<CaseYandexDiskBindingDto>> GetCaseFolderBinding(int caseId, CancellationToken ct)
    {
        Response.Headers.CacheControl = "no-store";
        var denied = await RequireCaseFolderAccessAsync(caseId, editing: false, ct);
        if (denied is not null) return denied;

        var version = await db.CaseYandexFolderBindings.AsNoTracking()
            .Where(item => item.ClientCaseId == caseId).Select(item => (Guid?)item.Version).SingleOrDefaultAsync(ct);
        return version is { } current ? Ok(new CaseYandexDiskBindingDto(current)) : NotFound();
    }

    [HttpGet("{caseId:int}/folder/binding-options")]
    public async Task<ActionResult<CaseYandexDiskBindingOptionsDto>> GetCaseFolderBindingOptions(int caseId, CancellationToken ct)
    {
        Response.Headers.CacheControl = "no-store";
        var denied = await RequireCaseFolderAccessAsync(caseId, editing: true, ct);
        if (denied is not null) return denied;

        var version = await db.CaseYandexFolderBindings.AsNoTracking()
            .Where(item => item.ClientCaseId == caseId).Select(item => (Guid?)item.Version).SingleOrDefaultAsync(ct);
        var connections = await service.ListCaseFolderConnectionsAsync(ct);
        denied = await RequireCaseFolderAccessAsync(caseId, editing: true, ct);
        if (denied is not null) return denied;
        return Ok(new CaseYandexDiskBindingOptionsDto(version, connections));
    }

    [HttpPut("{caseId:int}/folder")]
    public async Task<ActionResult<CaseYandexDiskBindingDto>> BindCaseFolder(
        int caseId, [FromBody] BindCaseYandexDiskFolderRequest request, CancellationToken ct)
    {
        Response.Headers.CacheControl = "no-store";
        var denied = await RequireCaseFolderAccessAsync(caseId, editing: true, ct);
        if (denied is not null) return denied;
        if (string.IsNullOrEmpty(request.ConnectionId) || request.FolderPath is null || request.ExpectedVersion == Guid.Empty)
            return BadRequest(new { message = "Укажите папку и корректную версию привязки." });

        var binding = await db.CaseYandexFolderBindings.SingleOrDefaultAsync(item => item.ClientCaseId == caseId, ct);
        if (binding?.Version != request.ExpectedVersion) return CaseFolderBindingChanged();

        var verification = await ReadCaseFolderFromDiskAsync(
            () => service.VerifyCaseFolderAsync(request.ConnectionId, request.FolderPath, ct), ct);
        denied = await RequireCaseFolderAccessAsync(caseId, editing: true, ct);
        if (denied is not null) return denied;
        if (verification.Result is { } failure) return failure;

        var location = verification.Value!;
        if (binding is null)
        {
            binding = new CaseYandexFolderBinding { ClientCaseId = caseId };
            db.CaseYandexFolderBindings.Add(binding);
        }

        binding.ConnectionId = location.ConnectionId;
        binding.AccountUid = location.AccountUid;
        binding.FolderPath = location.FolderPath;
        binding.Version = Guid.NewGuid();

        try
        {
            await db.SaveChangesAsync(ct);
        }
        catch (DbUpdateException ex) when (ex is DbUpdateConcurrencyException
            || ex.InnerException is SqliteException { SqliteExtendedErrorCode: 1555 }
                or PostgresException { SqlState: PostgresErrorCodes.UniqueViolation, ConstraintName: "PK_CaseYandexFolderBindings" })
        {
            return CaseFolderBindingChanged();
        }

        return Ok(new CaseYandexDiskBindingDto(binding.Version));
    }

    [HttpGet("{caseId:int}/folder/resources")]
    public async Task<ActionResult<CaseYandexDiskListingDto>> ListCaseFolder(
        int caseId, [FromQuery] string? path, [FromQuery] int limit = 100, [FromQuery] int offset = 0,
        CancellationToken ct = default)
    {
        Response.Headers.CacheControl = "no-store";
        var denied = await RequireCaseFolderAccessAsync(caseId, editing: false, ct);
        if (denied is not null) return denied;

        // MVC string binding can turn a literal whitespace folder name into null.
        if (Request.Query.TryGetValue(nameof(path), out var queryPaths))
        {
            if (queryPaths.Count != 1) return BadRequest(new { message = "Укажите один путь папки." });
            path = queryPaths[0];
        }

        var binding = await db.CaseYandexFolderBindings.AsNoTracking()
            .SingleOrDefaultAsync(item => item.ClientCaseId == caseId, ct);
        if (binding is null) return NotFound(new { message = "К делу ещё не привязана папка Яндекс.Диска." });

        var location = new YandexDiskCaseFolderLocation(binding.ConnectionId, binding.AccountUid, binding.FolderPath);
        var page = await ReadCaseFolderFromDiskAsync(() => service.ListCaseFolderAsync(location, path, limit, offset, ct), ct);
        denied = await RequireCaseFolderAccessAsync(caseId, editing: false, ct);
        if (denied is not null) return denied;
        if (!await db.CaseYandexFolderBindings.AsNoTracking()
                .AnyAsync(item => item.ClientCaseId == caseId && item.Version == binding.Version, ct))
            return CaseFolderBindingChanged();
        if (page.Result is { } failure) return failure;

        return Ok(new CaseYandexDiskListingDto(binding.Version, page.Value!, DateTimeOffset.UtcNow));
    }

    [HttpGet("{caseId:int}/folder/download")]
    public async Task<IActionResult> DownloadCaseFolderFile(
        int caseId, [FromQuery] Guid expectedVersion, [FromQuery] string? path, CancellationToken ct)
    {
        Response.Headers.CacheControl = "no-store";
        var denied = await RequireCaseFolderAccessAsync(caseId, editing: false, ct);
        if (denied is not null) return denied;

        if (Request.Query.TryGetValue(nameof(path), out var queryPaths))
        {
            if (queryPaths.Count != 1) return BadRequest(new { message = "Укажите один путь файла." });
            path = queryPaths[0];
        }
        if (string.IsNullOrEmpty(path) || expectedVersion == Guid.Empty
            || (Request.Query.TryGetValue(nameof(expectedVersion), out var versions) && versions.Count != 1))
            return BadRequest(new { message = "Укажите файл и версию привязки папки." });

        var binding = await db.CaseYandexFolderBindings.AsNoTracking()
            .SingleOrDefaultAsync(item => item.ClientCaseId == caseId, ct);
        if (binding is null) return NotFound();
        if (binding.Version != expectedVersion) return CaseFolderBindingChanged();

        var location = new YandexDiskCaseFolderLocation(binding.ConnectionId, binding.AccountUid, binding.FolderPath);
        var opened = await ReadCaseFolderFromDiskAsync(() => service.OpenCaseFolderFileAsync(location, path, ct), ct);
        var download = opened.Value;
        try
        {
            denied = await RequireCaseFolderAccessAsync(caseId, editing: false, ct);
            if (denied is not null) return denied;
            if (!await db.CaseYandexFolderBindings.AsNoTracking()
                    .AnyAsync(item => item.ClientCaseId == caseId && item.Version == expectedVersion, ct))
                return CaseFolderBindingChanged();
            if (opened.Result is { } failure) return failure;

            Response.Headers["X-Content-Type-Options"] = "nosniff";
            Response.ContentLength = download!.SizeBytes;
            var file = File(download.Content, "application/octet-stream", download.FileName);
            Response.RegisterForDisposeAsync(download);
            download = null;
            return file;
        }
        finally
        {
            if (download is not null) await download.DisposeAsync();
        }
    }

    private async Task<ActionResult?> RequireCaseFolderAccessAsync(int caseId, bool editing, CancellationToken ct)
    {
        if (User.GetUserId() is null) return Unauthorized();

        var access = await db.ResolveSectionAccessAsync(User, RolePermissionCatalog.Cases, ct, requireApprovedUser: true);
        if (access?.Permission?.CanView != true || (editing && access.Permission.CanEdit != true)) return Forbid();
        if (editing)
        {
            var disk = await db.ResolveSectionAccessAsync(User, RolePermissionCatalog.YandexDisk, ct, requireApprovedUser: true);
            if (disk?.Permission is not { CanView: true, CanEdit: true }) return Forbid();
        }

        return await db.ClientCases.AsNoTracking().ApplyClientCaseVisibility(access.Visibility)
            .AnyAsync(item => item.Id == caseId, ct) ? null : NotFound();
    }

    private static ConflictObjectResult CaseFolderBindingChanged()
        => new(new { message = "Привязка папки дела или подключение изменились. Откройте папку повторно." });

    private async Task<ActionResult<T>> ReadCaseFolderFromDiskAsync<T>(Func<Task<T>> read, CancellationToken ct)
    {
        try
        {
            return await read();
        }
        catch (YandexDiskOperationException ex)
        {
            return ex.StatusCode switch
            {
                400 => BadRequest(new { message = "Проверьте путь папки, подключение и параметры страницы." }),
                403 when ex.ArchiveReadOnly => StatusCode(403, new { message = ex.Message }),
                404 => NotFound(new { message = "Папка или подключение к Яндекс.Диску недоступны." }),
                409 => CaseFolderBindingChanged(),
                _ => StatusCode(502, new { message = "Не удалось проверить папку или подключение к Яндекс.Диску." }),
            };
        }
        catch (Exception ex) when (ex is HttpRequestException or IOException or JsonException
            || ex is OperationCanceledException && !ct.IsCancellationRequested)
        {
            return StatusCode(502, new { message = "Не удалось проверить папку или подключение к Яндекс.Диску." });
        }
    }
}
