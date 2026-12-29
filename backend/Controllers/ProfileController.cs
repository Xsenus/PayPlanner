using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using PayPlanner.Api.Data;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Storage;

namespace PayPlanner.Api.Controllers;

[ApiController]
[Route("api/profile")]
[Authorize]
public class ProfileController : ControllerBase
{
    private readonly AuthService _authService;
    private readonly ExternalAuthService _externalAuthService;
    private readonly PaymentContext _db;
    private readonly IWebHostEnvironment _environment;
    private readonly IConfiguration _configuration;
    private readonly IManagedProfilePhotoUploadService? _managedPhotos;
    private readonly ILogger<ProfileController> _logger;

    public ProfileController(
        AuthService authService,
        ExternalAuthService externalAuthService,
        PaymentContext db,
        IWebHostEnvironment environment,
        IConfiguration configuration,
        IManagedProfilePhotoUploadService? managedPhotos = null,
        ILogger<ProfileController>? logger = null)
    {
        _authService = authService;
        _externalAuthService = externalAuthService;
        _db = db;
        _environment = environment;
        _configuration = configuration;
        _managedPhotos = managedPhotos;
        _logger = logger ?? NullLogger<ProfileController>.Instance;
    }

    [HttpGet]
    public async Task<IActionResult> GetProfile(CancellationToken cancellationToken)
    {
        var userId = User.GetUserId();
        if (!userId.HasValue)
        {
            return Unauthorized();
        }

        var user = await _authService.GetUserByIdAsync(userId.Value);
        return user is null ? NotFound() : Ok(user);
    }

    [HttpGet("contractor-balance")]
    public async Task<ActionResult<ContractorBalanceDto>> GetContractorBalance(
        CancellationToken cancellationToken, [FromQuery] DateOnly? from = null, [FromQuery] DateOnly? to = null)
    {
        var userId = User.GetUserId();
        if (!userId.HasValue)
        {
            return Unauthorized();
        }

        if (from > to)
        {
            return BadRequest(new { message = "Дата начала периода не может быть позже даты окончания." });
        }

        return Ok(await ContractorBalanceQuery.ReadAsync(_db, userId.Value, from, to, cancellationToken));
    }

    [HttpPut]
    public async Task<IActionResult> UpdateProfile([FromBody] UpdateProfileRequest request, CancellationToken cancellationToken)
    {
        var userId = User.GetUserId();
        if (!userId.HasValue)
        {
            return Unauthorized();
        }

        try
        {
            var user = await _authService.UpdateProfileAsync(userId.Value, request, cancellationToken);
            return user is null ? NotFound() : Ok(user);
        }
        catch (ArgumentException ex)
        {
            return Problem(title: "ProfileValidationFailed", detail: ex.Message, statusCode: 400);
        }
        catch (InvalidOperationException ex)
        {
            return Problem(title: ex.Message, detail: ex.Message, statusCode: 409);
        }
    }

    [HttpPost("password")]
    public async Task<IActionResult> ChangePassword([FromBody] ChangePasswordRequest request, CancellationToken cancellationToken)
    {
        var userId = User.GetUserId();
        if (!userId.HasValue)
        {
            return Unauthorized();
        }

        try
        {
            var user = await _authService.ChangePasswordAsync(
                userId.Value,
                request.CurrentPassword,
                request.NewPassword,
                cancellationToken);

            return user is null ? NotFound() : Ok(user);
        }
        catch (ArgumentException ex)
        {
            return Problem(title: "PasswordValidationFailed", detail: ex.Message, statusCode: 400);
        }
        catch (InvalidOperationException ex) when (ex.Message == "CurrentPasswordRequired")
        {
            return Problem(title: ex.Message, detail: "Введите текущий пароль, чтобы подтвердить смену пароля.", statusCode: 400);
        }
        catch (InvalidOperationException ex) when (ex.Message == "InvalidCurrentPassword")
        {
            return Problem(title: ex.Message, detail: "Текущий пароль указан неверно.", statusCode: 400);
        }
        catch (InvalidOperationException ex)
        {
            return Problem(title: "PasswordChangeFailed", detail: ex.Message, statusCode: 409);
        }
    }

    [HttpPost("photo")]
    [Consumes("multipart/form-data")]
    [RequestSizeLimit(4 * 1024 * 1024)]
    public async Task<IActionResult> UploadProfilePhoto(IFormFile? file, CancellationToken cancellationToken)
    {
        var userId = User.GetUserId();
        if (!userId.HasValue)
        {
            return Unauthorized();
        }

        if (file is null || file.Length == 0)
        {
            return Problem(title: "ProfilePhotoMissing", detail: "Выберите файл изображения.", statusCode: 400);
        }

        var extension = Path.GetExtension(file.FileName)?.ToLowerInvariant();
        var allowedExtensions = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { ".jpg", ".jpeg", ".png", ".webp" };
        if (string.IsNullOrWhiteSpace(extension) || !allowedExtensions.Contains(extension))
        {
            return Problem(title: "ProfilePhotoFormatUnsupported", detail: "Поддерживаются только JPG, PNG и WEBP.", statusCode: 400);
        }

        var contentType = file.ContentType?.Trim().ToLowerInvariant();
        var allowedContentTypes = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            "image/jpeg",
            "image/png",
            "image/webp"
        };
        if (!string.IsNullOrWhiteSpace(contentType) && !allowedContentTypes.Contains(contentType))
        {
            return Problem(title: "ProfilePhotoFormatUnsupported", detail: "Поддерживаются только JPG, PNG и WEBP.", statusCode: 400);
        }

        var currentUser = await _authService.GetUserByIdAsync(userId.Value);
        if (currentUser is null)
        {
            return NotFound();
        }

        if (_managedPhotos?.Enabled == true)
        {
            var uploadKey = Request.Headers["X-Upload-Key"];
            var uploadId = Guid.NewGuid();
            if (uploadKey.Count > 0 && (uploadKey.Count != 1 || !Guid.TryParse(uploadKey[0], out uploadId) || uploadId == Guid.Empty))
            {
                return Problem(title: "ProfilePhotoUploadKeyInvalid", detail: "Идентификатор загрузки неверен.", statusCode: 400);
            }

            var result = await _managedPhotos.UploadAsync(userId.Value, uploadId, file, GetRequestBaseUrl(), cancellationToken);
            return result.Status switch
            {
                "uploaded" => Ok(await _authService.GetUserByIdAsync(userId.Value)),
                "notFound" => NotFound(),
                "invalid" => Problem(title: "ProfilePhotoInvalid", detail: "Проверьте формат и размер изображения (до 4 МБ).", statusCode: 400),
                "conflict" => Problem(title: "ProfilePhotoConflict", detail: "Фото уже изменилось или идентификатор использован для другого файла. Обновите профиль перед новой загрузкой.", statusCode: 409),
                _ => Problem(title: "ProfilePhotoNotReady", detail: "Нужные копии фото ещё не готовы. Прежнее фото сохранено; повторите загрузку позже.", statusCode: 503),
            };
        }

        // Never replace a managed pointer through the legacy writer when its
        // feature flag is disabled. That would leave the URL and binding at odds.
        if (await _db.StorageProductBindings.AsNoTracking().AnyAsync(
            binding => binding.Source == LegacyStorageSources.ProfilePhotos && binding.SourceId == userId.Value, cancellationToken))
        {
            return Problem(title: "ProfilePhotoWriteDisabled", detail: "Замена фото временно отключена. Прежнее фото сохранено.", statusCode: 503);
        }

        var photoStorageRoot = UserPhotoStoragePaths.ResolveRoot(_environment, _configuration);
        var userPhotoDirectory = Path.Combine(photoStorageRoot, userId.Value.ToString());
        Directory.CreateDirectory(userPhotoDirectory);

        var fileName = $"{DateTime.UtcNow:yyyyMMddHHmmss}-{Guid.NewGuid():N}{extension}";
        var physicalPath = Path.Combine(userPhotoDirectory, fileName);

        await ExclusiveUploadFileWriter.WriteNewAsync(physicalPath,
            (stream, token) => file.CopyToAsync(stream, token), cancellationToken);

        var relativePath = $"/user-photos/{userId.Value}/{fileName}";
        var publicUrl = $"{GetRequestBaseUrl()}{relativePath}";

        // A thrown SaveChanges can occur after the database committed. Keep the
        // newly written bytes when the outcome is ambiguous rather than break
        // a possible live PhotoUrl reference.
        var updatedUser = await _authService.UpdateProfilePhotoAsync(userId.Value, publicUrl, cancellationToken);
        if (updatedUser is null)
        {
            System.IO.File.Delete(physicalPath);
            return NotFound();
        }
        try
        {
            DeletePreviousUploadedPhoto(currentUser.PhotoUrl, publicUrl, photoStorageRoot);
            var legacyPhotoRoot = UserPhotoStoragePaths.ResolveLegacyRoot(_environment);
            if (!string.Equals(photoStorageRoot, legacyPhotoRoot, StringComparison.OrdinalIgnoreCase))
            {
                DeletePreviousUploadedPhoto(currentUser.PhotoUrl, publicUrl, legacyPhotoRoot);
            }
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "Could not remove previous profile photo for user {UserId} after the new photo was saved.", userId.Value);
        }
        return Ok(updatedUser);
    }

    [HttpDelete("external/{provider}")]
    public async Task<IActionResult> DetachExternalIdentity([FromRoute] string provider, CancellationToken cancellationToken)
    {
        var userId = User.GetUserId();
        if (!userId.HasValue)
        {
            return Unauthorized();
        }

        try
        {
            var detached = await _externalAuthService.DetachExternalIdentityAsync(userId.Value, provider, cancellationToken);
            if (!detached)
            {
                return NotFound();
            }

            var user = await _authService.GetUserByIdAsync(userId.Value);
            return Ok(new
            {
                detached = true,
                user
            });
        }
        catch (InvalidOperationException ex)
        {
            return Problem(title: "ExternalIdentityDetachFailed", detail: ex.Message, statusCode: 400);
        }
    }

    private string GetRequestBaseUrl()
    {
        var forwardedProto = Request.Headers["X-Forwarded-Proto"].FirstOrDefault();
        var forwardedHost = Request.Headers["X-Forwarded-Host"].FirstOrDefault();
        var scheme = string.IsNullOrWhiteSpace(forwardedProto) ? Request.Scheme : forwardedProto;
        var host = string.IsNullOrWhiteSpace(forwardedHost) ? Request.Host.Value : forwardedHost;
        return $"{scheme}://{host}";
    }

    private static void DeletePreviousUploadedPhoto(string? previousPhotoUrl, string currentPhotoUrl, string photoStorageRoot)
    {
        if (string.IsNullOrWhiteSpace(previousPhotoUrl)
            || string.Equals(previousPhotoUrl, currentPhotoUrl, StringComparison.OrdinalIgnoreCase))
        {
            return;
        }

        var physicalPath = UserPhotoStoragePaths.ResolvePhotoPath(photoStorageRoot, previousPhotoUrl);
        if (string.IsNullOrWhiteSpace(physicalPath))
        {
            return;
        }

        if (System.IO.File.Exists(physicalPath))
        {
            System.IO.File.Delete(physicalPath);
        }
    }

}
