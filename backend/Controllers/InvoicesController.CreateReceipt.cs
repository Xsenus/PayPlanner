using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Payments;

namespace PayPlanner.Api.Controllers;

public partial class InvoicesController
{
    private async Task<ActionResult<InvoiceDto>> CreateWithReceiptAsync(UpsertInvoiceRequest request,
        Guid requestId, CancellationToken ct)
    {
        if (!ModelState.IsValid) return ValidationProblem(ModelState);
        if (User.GetUserId() is not int actor || actor <= 0) return Unauthorized();
        if (requestId == Guid.Empty)
            return BadRequest(new { message = "Укажите непустой идентификатор попытки создания счёта." });

        var hash = Convert.ToHexString(SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(request)));
        BalanceApplicationLease? lease = null;
        try
        {
            lease = await BalanceApplicationLease.BeginAsync(_db, actor, ct);
            if (!await _db.HasApprovedUserSectionPermissionAsync(User, RolePermissionCatalog.Accounts,
                permission => permission.CanCreate, ct)) return Forbid();

            // Resolve the original operation before checking mutable prerequisites such as
            // available numbers, unbilled tasks or acts that are now linked to this invoice.
            var prior = await _db.InvoiceCreateReceipts.AsNoTracking().SingleOrDefaultAsync(item => item.RequestId == requestId, ct);
            if (prior is not null)
            {
                if (prior.ActorUserId != actor) return NotFound();
                var visibility = await _db.ResolveDataVisibilityAsync(User, RolePermissionCatalog.Accounts, ct);
                if (visibility is null) return Forbid();
                var payment = await BuildVisibleInvoicePaymentsQuery(trackChanges: false, visibility)
                    .SingleOrDefaultAsync(item => item.Id == prior.PaymentId && item.InvoiceId == prior.InvoiceId, ct);
                if (payment is null) return NotFound();
                if (prior.CommandSha256 != hash)
                    return Conflict(new { message = "С этой попыткой уже сохранён другой состав счёта. Проверьте журнал счетов." });

                var dto = await LoadInvoiceDtoAsync(payment.Id, ct);
                ApplyPersistedPaymentState(dto, payment);
                return Created($"/api/invoices/{dto.Id}", dto);
            }

            return await CreateInvoiceAsync(request, null, lease, ct, new InvoiceCreateReceipt
            {
                RequestId = requestId,
                ActorUserId = actor,
                CommandSha256 = hash,
                CreatedAtUtc = DateTime.UtcNow,
            });
        }
        // SQLite serializes writers at BEGIN. On PostgreSQL two snapshots may both see
        // an unused key. The losing insert rolls back its entire invoice and all links.
        catch (Exception error) when ((lease?.CommitStarted != true && (BalanceApplicationLease.IsConflict(error)
            || error is DbUpdateException
            {
                InnerException: PostgresException
                { SqlState: PostgresErrorCodes.UniqueViolation, ConstraintName: "PK_InvoiceCreateReceipts" }
            }))
            || BalanceApplicationLease.IsDefiniteDatabaseAbort(error))
        {
            return StatusCode(StatusCodes.Status423Locked, new { message = "Сохранение занято. Повторите ту же попытку создания счёта." });
        }
        finally
        {
            if (lease is not null) await lease.DisposeAsync();
        }
    }
}
