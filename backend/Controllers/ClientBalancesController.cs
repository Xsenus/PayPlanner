using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;

namespace PayPlanner.Api.Controllers;

[ApiController]
[Authorize]
[Route("api/clients/{clientId:int}/balance")]
public class ClientBalancesController : ControllerBase
{
    private readonly PaymentContext _db;

    public ClientBalancesController(PaymentContext db)
    {
        _db = db;
    }

    private Task<DataVisibilityAccess?> ResolveClientVisibilityAsync(CancellationToken ct)
        => _db.ResolveDataVisibilityAsync(User, RolePermissionCatalog.Clients, ct);

    private async Task<bool> CanViewFullBalanceAsync(CancellationToken ct)
    {
        var visibility = await _db.ResolveDataVisibilityAsync(User, RolePermissionCatalog.Payments, ct);
        return visibility?.SeesAll == true;
    }

    private Task<bool> CanEditPaymentsAsync(CancellationToken ct)
        => _db.HasUserSectionPermissionAsync(
            User,
            RolePermissionCatalog.Payments,
            permission => permission.CanEdit,
            ct);

    private async Task<IActionResult?> RequireVisibleClientAsync(int clientId, CancellationToken ct)
    {
        var visibility = await ResolveClientVisibilityAsync(ct);
        if (visibility is null)
        {
            return Unauthorized();
        }

        var isVisible = await _db.Clients
            .AsNoTracking()
            .ApplyClientVisibility(visibility)
            .AnyAsync(client => client.Id == clientId, ct);

        return isVisible ? null : NotFound();
    }

    [HttpGet]
    public async Task<IActionResult> GetSummary(int clientId, CancellationToken ct, [FromQuery] int? paymentId = null)
    {
        if (await RequireVisibleClientAsync(clientId, ct) is { } forbidden)
        {
            return forbidden;
        }

        if (!await CanViewFullBalanceAsync(ct))
        {
            return Forbid();
        }

        var visibility = await _db.ResolveDataVisibilityAsync(User, RolePermissionCatalog.Payments, ct);
        if (paymentId.HasValue && (paymentId <= 0 || visibility is null || !await _db.Payments.AsNoTracking()
                .ApplyPaymentVisibility(visibility).ApplyUnambiguousInvoiceLinks().AnyAsync(payment => payment.Id == paymentId
                    && payment.ClientId == clientId && payment.LegalEntityId == null, ct)))
            return NotFound();

        var query = await ClientBalanceService.ReadableBalanceRowsAsync(_db, User, clientId, null, paymentId, ct);
        var balance = paymentId is int targetId
            ? await ClientBalanceService.GetAvailableForPaymentAsync(_db, User, clientId, null, targetId, ct)
            : await query.SumAsync(item => item.Direction == ClientBalanceDirection.Credit ? item.Amount : -item.Amount, ct);
        return Ok(new ClientBalanceSummaryDto
        {
            ClientId = clientId,
            Balance = Math.Round(balance, 2, MidpointRounding.AwayFromZero),
        });
    }

    [HttpGet("transactions")]
    public async Task<IActionResult> GetTransactions(int clientId, CancellationToken ct)
    {
        if (await RequireVisibleClientAsync(clientId, ct) is { } forbidden)
        {
            return forbidden;
        }

        if (!await CanViewFullBalanceAsync(ct))
        {
            return Forbid();
        }

        var query = await ClientBalanceService.ReadableBalanceRowsAsync(_db, User, clientId, null, null, ct);
        var items = await query
            .OrderByDescending(item => item.CreatedAt)
            .ThenByDescending(item => item.Id)
            .Select(item => new ClientBalanceTransactionDto
            {
                Id = item.Id,
                ClientId = item.ClientId,
                LegalEntityId = item.LegalEntityId,
                SellerCompanyId = item.SellerCompanyId,
                InvoiceId = item.InvoiceId,
                PaymentId = item.PaymentId,
                Amount = item.Amount,
                Type = item.Type,
                Direction = item.Direction,
                Description = item.Description,
                ExternalKey = item.ExternalKey,
                CreatedAt = item.CreatedAt,
                CreatedByUserName = item.CreatedByUserName,
            })
            .ToListAsync(ct);

        return Ok(items);
    }

    [HttpGet("applications/{requestId:guid}")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<IActionResult> GetApplication(int clientId, Guid requestId, [FromQuery] int paymentId, CancellationToken ct)
        => await PayPlanner.Api.Services.Payments.BalanceApplicationService.InspectAsync(_db, clientId, null, requestId, paymentId, HttpContext,
            async token =>
            {
                if (await RequireVisibleClientAsync(clientId, token) is { } denied) return denied;
                if (!await CanEditPaymentsAsync(token) || !await CanViewFullBalanceAsync(token)) return Forbid();
                return null;
            }, ct);

    [HttpPost("applications/{requestId:guid}/cancel")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<IActionResult> CancelApplication(int clientId, Guid requestId, [FromBody] CancelBalanceApplicationRequest request, CancellationToken ct)
        => await PayPlanner.Api.Services.Payments.BalanceApplicationService.CancelAsync(_db, clientId, null, requestId, request.PaymentId, HttpContext,
            async token =>
            {
                if (await RequireVisibleClientAsync(clientId, token) is { } denied) return denied;
                if (!await CanEditPaymentsAsync(token) || !await CanViewFullBalanceAsync(token)) return Forbid();
                return null;
            }, ct);

    [HttpPost("applications/{requestId:guid}/apply")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<IActionResult> ApplyManaged(int clientId, Guid requestId, [FromBody] ApplyClientBalanceRequest request, CancellationToken ct)
    {
        if (request.RequestId.HasValue && request.RequestId.Value != requestId)
            return BadRequest(new { message = "Идентификатор зачёта не совпадает с выбранной попыткой." });
        request.RequestId = requestId;
        return await ApplyCredit(clientId, request, ct);
    }

    [HttpPost("apply")]
    public Task<IActionResult> ApplyCredit(
        int clientId,
        [FromBody] ApplyClientBalanceRequest request,
        CancellationToken ct)
    {
        async Task<IActionResult?> AuthorizeAsync(CancellationToken token)
        {
            if (await RequireVisibleClientAsync(clientId, token) is { } denied) return denied;
            return !await CanEditPaymentsAsync(token) || !await CanViewFullBalanceAsync(token) ? Forbid() : null;
        }
        return request.RequestId.HasValue
            ? PayPlanner.Api.Services.Payments.BalanceApplicationService.ApplyAsync(_db, clientId, null, request, HttpContext, AuthorizeAsync, ct)
            : PayPlanner.Api.Services.Payments.BalanceApplicationService.ApplyLegacyAsync(_db, clientId, null, request, HttpContext, AuthorizeAsync, ct);
    }
}
