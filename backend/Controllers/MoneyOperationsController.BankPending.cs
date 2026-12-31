using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services.Banking;

namespace PayPlanner.Api.Controllers;

public partial class MoneyOperationsController
{
    [HttpGet("bank-statement/imports/pending")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<ActionResult<BankStatementPendingDto>> GetPendingBankStatementImports(CancellationToken ct = default)
    {
        var access = await BankStatementImportAccess.ResolveAsync(_db, User, ct);
        if (access is null || !access.Permission.CanView) return Forbid();

        var ids = await BankStatementPendingQueue.PendingIdsAsync(_db, access, ct);
        return Ok(new BankStatementPendingDto(ids));
    }

    [HttpPost("bank-statement/imports/{batchId:int}/claim")]
    public async Task<ActionResult<BankStatementClaimDto>> ClaimBankStatementImport(int batchId, CancellationToken ct = default)
    {
        await using var transaction = await _db.Database.BeginTransactionAsync(ct);
        var access = await BankStatementImportAccess.ResolveAsync(_db, User, ct);
        if (access is null || !access.Permission.CanView) return Forbid();
        if (!await BankStatementPendingQueue.Eligible(_db, access).AnyAsync(batch => batch.Id == batchId, ct))
            return NotFound();

        var claim = await BankStatementPendingQueue.TryClaimAsync(_db, access.Visibility.UserId, batchId, ct);
        if (claim is null) return Conflict();
        await transaction.CommitAsync(ct);
        return Ok(claim);
    }

    [HttpPost("bank-statement/imports/{batchId:int}/seen")]
    public async Task<ActionResult<BankStatementSeenDto>> MarkBankStatementImportSeen(
        int batchId, [FromBody] BankStatementSeenRequest request, CancellationToken ct = default)
    {
        await using var transaction = await _db.Database.BeginTransactionAsync(ct);
        var access = await BankStatementImportAccess.ResolveAsync(_db, User, ct);
        if (access is null || !access.Permission.CanView) return Forbid();
        if (!await BankStatementPendingQueue.Eligible(_db, access).AnyAsync(batch => batch.Id == batchId, ct))
            return NotFound();

        var token = request?.ClaimId;
        if (token?.Length != 32 || !Guid.TryParseExact(token, "N", out var claimId)) return BadRequest();
        if (!await BankStatementPendingQueue.MarkSeenAsync(_db, access.Visibility.UserId, batchId, claimId, ct))
            return Conflict();
        await transaction.CommitAsync(ct);
        return Ok(new BankStatementSeenDto(true));
    }
}
