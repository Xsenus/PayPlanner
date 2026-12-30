using System.Text;
using System.ComponentModel.DataAnnotations;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.RateLimiting;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Filters;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Tasks;

namespace PayPlanner.Api.Controllers;

[ApiController]
[Route("api/yandex-calendar")]
public sealed class YandexCalendarController : ControllerBase
{
    public sealed record YandexCalendarChangeDecision(
        [Required] bool? Accept, [Required] DateTime? CrmVersion);

    private readonly IYandexCalendarSyncService _yandexCalendarSyncService;

    public YandexCalendarController(IYandexCalendarSyncService yandexCalendarSyncService)
    {
        _yandexCalendarSyncService = yandexCalendarSyncService;
    }

    [Authorize]
    [RequireSectionPermission(RolePermissionCatalog.Calendar)]
    [HttpGet("status")]
    public async Task<ActionResult<YandexCalendarStatusDto>> GetStatus(CancellationToken ct)
    {
        var userId = User.GetUserId();
        if (userId is null)
        {
            return Unauthorized();
        }

        return Ok(await _yandexCalendarSyncService.GetStatusAsync(userId.Value, Request, ct));
    }

    [Authorize]
    [RequireSectionPermission(RolePermissionCatalog.Calendar, RequireSectionPermissionOperations.Edit)]
    [HttpPost("auth/start")]
    public async Task<ActionResult<YandexCalendarStartAuthResponseDto>> StartAuth(
        [FromBody] StartYandexCalendarAuthRequest request,
        CancellationToken ct)
    {
        var userId = User.GetUserId();
        if (userId is null)
        {
            return Unauthorized();
        }

        try
        {
            return Ok(await _yandexCalendarSyncService.StartAuthAsync(userId.Value, request, Request, ct));
        }
        catch (InvalidOperationException ex)
        {
            return Problem(title: "YandexCalendarAuthStartFailed", detail: ex.Message, statusCode: 400);
        }
    }

    [Authorize]
    [RequireSectionPermission(RolePermissionCatalog.Calendar)]
    [HttpGet("auth/status/{state}")]
    public async Task<ActionResult<YandexCalendarAuthStatusDto>> GetAuthStatus(string state, CancellationToken ct)
    {
        var userId = User.GetUserId();
        if (userId is null)
        {
            return Unauthorized();
        }

        try
        {
            return Ok(await _yandexCalendarSyncService.GetAuthStatusAsync(userId.Value, state, ct));
        }
        catch (KeyNotFoundException ex)
        {
            return Problem(title: "YandexCalendarAuthStateNotFound", detail: ex.Message, statusCode: 404);
        }
    }

    [AllowAnonymous]
    [HttpGet("auth/callback")]
    [EnableRateLimiting(AnonymousIntegrationRateLimitPolicies.OAuthCallback)]
    public async Task<IActionResult> Callback(
        [FromQuery, StringLength(128)] string? state,
        [FromQuery, StringLength(4096)] string? code,
        [FromQuery, StringLength(256)] string? error,
        [FromQuery(Name = "error_description"), StringLength(1000)] string? errorDescription,
        CancellationToken ct)
    {
        var html = await _yandexCalendarSyncService.HandleCallbackAsync(state, code, error, errorDescription, Request, ct);
        return Content(html, "text/html", Encoding.UTF8);
    }

    [Authorize]
    [RequireSectionPermission(RolePermissionCatalog.Calendar, RequireSectionPermissionOperations.Edit)]
    [HttpPut("settings")]
    public async Task<ActionResult<YandexCalendarStatusDto>> UpdateSettings(
        [FromBody] UpdateYandexCalendarSettingsRequest request,
        CancellationToken ct)
    {
        var userId = User.GetUserId();
        if (userId is null)
        {
            return Unauthorized();
        }

        try
        {
            return Ok(await _yandexCalendarSyncService.UpdateSettingsAsync(userId.Value, request, Request, ct));
        }
        catch (KeyNotFoundException ex)
        {
            return Problem(title: "YandexCalendarConnectionNotFound", detail: ex.Message, statusCode: 404);
        }
        catch (UnauthorizedAccessException ex)
        {
            return Problem(title: "YandexCalendarUserManagedDisabled", detail: ex.Message, statusCode: 403);
        }
    }

    [Authorize]
    [RequireSectionPermission(RolePermissionCatalog.Calendar, RequireSectionPermissionOperations.Edit)]
    [HttpPost("sync-now")]
    public async Task<ActionResult<YandexCalendarSyncNowResultDto>> SyncNow(CancellationToken ct)
    {
        var userId = User.GetUserId();
        if (userId is null)
        {
            return Unauthorized();
        }

        try
        {
            return Ok(await _yandexCalendarSyncService.SyncNowAsync(userId.Value, Request, ct));
        }
        catch (CalendarManualSyncCooldownException ex)
        {
            Response.Headers.RetryAfter = Math.Max(1, (int)Math.Ceiling((ex.AvailableAt - DateTime.UtcNow).TotalSeconds)).ToString();
            return Problem(title: "YandexCalendarManualSyncCooldown", detail: ex.Message, statusCode: 429);
        }
        catch (InvalidOperationException)
        {
            return Problem(title: "YandexCalendarSyncFailed", detail: CalendarPersonalDiagnostics.ConnectionFailure, statusCode: 400);
        }
        catch (UnauthorizedAccessException ex)
        {
            return Problem(title: "YandexCalendarUserManagedDisabled", detail: ex.Message, statusCode: 403);
        }
    }

    [Authorize]
    [RequireSectionPermission(RolePermissionCatalog.Calendar, RequireSectionPermissionOperations.Edit)]
    [HttpPost("changes/{id:int}/decision")]
    public async Task<ActionResult<YandexCalendarStatusDto>> ResolveChange(
        int id, [FromBody] YandexCalendarChangeDecision request, CancellationToken ct)
    {
        var userId = User.GetUserId();
        if (userId is null) return Unauthorized();

        try
        {
            if (!await _yandexCalendarSyncService.ResolvePendingChangeAsync(
                    userId.Value, id, request.Accept!.Value, request.CrmVersion!.Value, ct))
            {
                return Problem(title: "YandexCalendarChangeOutdated",
                    detail: "Событие или задача изменились. Обновите список и проверьте изменения снова.", statusCode: 409);
            }
            return Ok(await _yandexCalendarSyncService.GetStatusAsync(userId.Value, Request, ct));
        }
        catch (KeyNotFoundException)
        {
            return NotFound();
        }
        catch (CalendarDeadlineRequestException ex)
        {
            return Problem(title: "TaskDeadlineRequestUnavailable", detail: ex.Message, statusCode: 409);
        }
        catch (YandexCalendarReviewUnavailableException ex)
        {
            return Problem(title: "YandexCalendarReviewUnavailable", detail: ex.Message, statusCode: 503,
                extensions: new Dictionary<string, object?> { ["code"] = "YandexCalendarReviewUnavailable" });
        }
    }

    [Authorize]
    [RequireSectionPermission(RolePermissionCatalog.Calendar, RequireSectionPermissionOperations.Edit)]
    [HttpDelete("connection")]
    public async Task<ActionResult<YandexCalendarStatusDto>> Disconnect(CancellationToken ct)
    {
        var userId = User.GetUserId();
        if (userId is null)
        {
            return Unauthorized();
        }

        try
        {
            return Ok(await _yandexCalendarSyncService.DisconnectAsync(userId.Value, Request, ct));
        }
        catch (InvalidOperationException)
        {
            return Problem(title: "YandexCalendarDisconnectFailed", detail: CalendarPersonalDiagnostics.DisconnectFailure, statusCode: 409);
        }
        catch (UnauthorizedAccessException ex)
        {
            return Problem(title: "YandexCalendarUserManagedDisabled", detail: ex.Message, statusCode: 403);
        }
    }
}
