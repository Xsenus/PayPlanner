using System.Linq.Expressions;
using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Clients;
using PayPlanner.Api.Services.Invoices;

namespace PayPlanner.Api.Controllers;

public partial class ClientsController
{
    private static readonly Expression<Func<ClientReconciliationVersion, ClientReconciliationVersionDto>> ReconciliationVersionProjection =
        version => new(version.Id, version.ContractId, version.ReceiptId, version.RefundId,
            version.PeriodFrom, version.PeriodTo, version.PreparedAtUtc,
            version.EmailDelivery == null ? null : new ClientReconciliationEmailDeliveryDto(
                version.EmailDelivery.State, version.EmailDelivery.Recipient,
                version.EmailDelivery.RequestedAtUtc, version.EmailDelivery.CheckedAtUtc),
            version.Signature == null ? null : new ClientReconciliationSignatureDto(
                version.Signature.TaskId, version.Signature.Task != null ? version.Signature.Task.DueAt : null,
                version.Signature.SignedDocumentId, version.Signature.SignedDocumentVersion,
                version.Signature.SignedDocument != null ? version.Signature.SignedDocument.ClientCaseId : null,
                version.Signature.RecordedAtUtc, version.Signature.EscalatedAtUtc));

    private async Task<(ReconciliationScope? Scope, ActionResult? Error)> FindReconciliationVersionScopeAsync(
        int id, int companyId, int contractId, bool write, CancellationToken ct, bool send = false)
    {
        if (contractId <= 0) return (null, BadRequest());
        var (scope, error) = await FindReconciliationScopeAsync(id, companyId, ct);
        if (error is not null) return (null, error);
        var acts = await _db.ResolveSectionAccessAsync(User, RolePermissionCatalog.Acts, ct, requireApprovedUser: true);
        var contracts = await _db.ResolveSectionAccessAsync(User, RolePermissionCatalog.Contracts, ct, requireApprovedUser: true);
        // The archived PDF contains the complete financial statement, not a per-user filtered view.
        if (acts?.Permission?.CanView != true || !acts.Visibility.SeesAll || contracts?.Permission?.CanView != true
            || !scope!.Accounts.Visibility.SeesAll || !scope.Money.Visibility.SeesAll
            || write && (acts.Permission.CanEdit != true || scope.Client.Permission?.CanEdit != true)
            || send && acts.Permission.CanExport != true)
            return (null, Forbid());
        if (!await _db.Contracts.AsNoTracking().ApplyContractVisibility(contracts.Visibility)
            .AnyAsync(contract => contract.Id == contractId, ct)) return (null, NotFound());
        return (scope, null);
    }

    private IQueryable<ClientReconciliationVersion> QueryReconciliationVersions(
        int id, int companyId, int contractId, ReconciliationScope scope)
    {
        var receipts = QueryReconciliationReceipts(id, companyId, scope).Where(item => item.ContractId == contractId);
        return _db.ClientReconciliationVersions.AsNoTracking()
            .Where(version => version.ClientId == id && version.CompanyId == companyId && version.ContractId == contractId
                && receipts.Any(item => item.Id == version.ReceiptId && item.RefundId == version.RefundId));
    }

    private async Task<ActionResult<IReadOnlyList<ClientReconciliationVersionDto>>> ReadReconciliationVersionsAsync(
        int id, int companyId, int contractId, CancellationToken ct)
    {
        var (scope, error) = await FindReconciliationVersionScopeAsync(id, companyId, contractId, write: false, ct);
        if (error is not null) return error;
        var versions = await QueryReconciliationVersions(id, companyId, contractId, scope!)
            .OrderByDescending(version => version.PreparedAtUtc).ThenBy(version => version.Id)
            .Select(ReconciliationVersionProjection).Take(100).ToListAsync(ct);
        return Ok(versions.Select(version => version with
        {
            EmailDelivery = version.EmailDelivery is { } delivery ? NormalizeReconciliationEmailState(delivery) : null,
            Signature = version.Signature is { } signature ? NormalizeReconciliationSignature(signature) : null,
        }).ToArray());
    }

    private async Task<IActionResult> DownloadReconciliationVersionAsync(
        int id, Guid versionId, int companyId, int contractId, CancellationToken ct)
    {
        var (scope, error) = await FindReconciliationVersionScopeAsync(id, companyId, contractId, write: false, ct);
        if (error is not null) return error;
        var bytes = await QueryReconciliationVersions(id, companyId, contractId, scope!).Where(version => version.Id == versionId)
            .Select(version => version.Pdf).SingleOrDefaultAsync(ct);
        if (bytes is null) return NotFound();
        return File(bytes, "application/pdf", ReconciliationVersionFileName(versionId));
    }

    private static string ReconciliationVersionFileName(Guid versionId) => $"Акт-сверки-{versionId:N}.pdf";

    private async Task<ActionResult<ClientReconciliationVersionDto>> SaveReconciliationVersionAsync(
        int id, SaveClientReconciliationVersion request, IInvoiceDocumentPdfService pdf, CancellationToken ct)
    {
        if (!ReviewedReconciliationAct.IsValid(request))
            return BadRequest(new { message = "Для итогового акта выберите период и проверьте, что конечное сальдо равно нулю." });
        if (User.GetUserId() is not > 0) return Unauthorized();
        var (scope, error) = await FindReconciliationVersionScopeAsync(id, request.CompanyId, request.ContractId, write: true, ct);
        if (error is not null) return error;
        var (html, reason) = await DraftReviewedReconciliationAsync(id, request, scope!, ct);
        if (html is null) return Conflict(new { message = reason });

        // Deduplicate the exact, reviewed form even if the first HTTP response is lost.
        var digest = Convert.ToHexString(SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(new { request, html })));
        var existing = _db.ClientReconciliationVersions.AsNoTracking()
            .Where(item => item.ClientId == id && item.CompanyId == request.CompanyId && item.ContractId == request.ContractId
                && item.ReceiptId == request.ReceiptId && item.RefundId == request.RefundId && item.ContentSha256 == digest)
            .Select(ReconciliationVersionProjection);
        if (await existing.SingleOrDefaultAsync(ct) is { } replay) return Ok(replay);

        byte[] bytes;
        try
        {
            bytes = await pdf.RenderAsync(html, ct);
        }
        catch (InvalidOperationException) when (!ct.IsCancellationRequested)
        {
            return StatusCode(503, new { message = "Не удалось сформировать PDF. Повторите сохранение акта позже." });
        }
        if (bytes.Length > ReviewedReconciliationAct.MaxPdfBytes || !bytes.AsSpan().StartsWith("%PDF-"u8))
            return StatusCode(503, new { message = "PDF акта не сформирован. Повторите сохранение позже." });

        var (currentScope, accessChanged) = await FindReconciliationVersionScopeAsync(id, request.CompanyId, request.ContractId, write: true, ct);
        if (accessChanged is not null) return accessChanged;
        var (currentHtml, _) = await DraftReviewedReconciliationAsync(id, request, currentScope!, ct);
        if (currentHtml != html)
            return Conflict(new { message = "Исходные данные изменились. Обновите акт сверки перед сохранением." });
        var version = new ClientReconciliationVersion
        {
            Id = Guid.NewGuid(),
            ClientId = id,
            CompanyId = request.CompanyId,
            ContractId = request.ContractId,
            ReceiptId = request.ReceiptId,
            RefundId = request.RefundId,
            PeriodFrom = request.PeriodFrom,
            PeriodTo = request.PeriodTo,
            ContentSha256 = digest,
            Pdf = bytes,
            PreparedByUserId = currentScope!.Client.Visibility.UserId,
            PreparedAtUtc = DateTime.UtcNow,
        };
        var audit = new ObjectAuditEvent
        {
            ObjectType = "moneyOperation",
            ObjectId = request.ReceiptId,
            Action = "RECONCILIATION_VERSION_SAVED",
            Description = "Сохранена проверенная версия итогового акта сверки после возврата.",
            ActorUserId = version.PreparedByUserId,
            ActorUserName = User.GetDisplayName(),
            CreatedAt = version.PreparedAtUtc,
            MetadataJson = JsonSerializer.Serialize(new { version.Id, version.ContractId, version.RefundId, version.PeriodFrom, version.PeriodTo }),
        };
        _db.AddRange(version, audit);
        try
        {
            await _db.SaveChangesAsync(ct);
        }
        catch (DbUpdateException) when (!ct.IsCancellationRequested)
        {
            _db.Entry(version).State = EntityState.Detached;
            _db.Entry(audit).State = EntityState.Detached;
            if (await existing.SingleOrDefaultAsync(ct) is { } winner) return Ok(winner);
            throw;
        }
        return Ok(new ClientReconciliationVersionDto(version.Id, version.ContractId, version.ReceiptId, version.RefundId,
            version.PeriodFrom, version.PeriodTo, version.PreparedAtUtc));
    }

    private async Task<(string? Html, string? Reason)> DraftReviewedReconciliationAsync(
        int id, SaveClientReconciliationVersion request, ReconciliationScope scope, CancellationToken ct)
    {
        var through = DateTime.SpecifyKind(request.PeriodTo.ToDateTime(TimeOnly.MaxValue), DateTimeKind.Utc);
        var receipts = await QueryReconciliationReceipts(id, request.CompanyId, scope, includePending: true)
            .Where(item => item.ContractId == request.ContractId && item.ReceiptDate <= through)
            .OrderBy(item => item.Id).Take(ReviewedReconciliationAct.MaxRows + 1).ToListAsync(ct);
        var selected = receipts.SingleOrDefault(item => item.Id == request.ReceiptId && item.RefundId == request.RefundId);
        if (selected?.RefundDate is not DateTime refund || DateOnly.FromDateTime(refund) > request.PeriodTo
            || DateOnly.FromDateTime(selected.ReceiptDate) < request.PeriodFrom || receipts.Count > ReviewedReconciliationAct.MaxRows)
            return (null, "Выберите период, в котором видны исходное поступление и подтверждённый возврат.");
        if (receipts.Any(item => item.BalanceTransactionId is null
            && (item.RefundDate is null || DateOnly.FromDateTime(item.RefundDate.Value) > request.PeriodTo)))
            return (null, "За выбранный период есть поступление, по которому возврат ещё не подтверждён.");

        var actual = request.Rows.Where(row => row.SourceKind is "bankReceipt" or "bankRefund")
            .ToDictionary(row => (row.SourceKind, row.SourceId));
        var expectedCount = 0;
        foreach (var item in receipts)
        {
            if (!MatchesBankRow("bankReceipt", item.Id, item.ReceiptDate, 0, item.Amount)
                || item.RefundId is int debitId && item.RefundDate is DateTime debitDate
                    && !MatchesBankRow("bankRefund", debitId, debitDate, item.Amount, 0))
                return (null, "Строки поступления и возврата в акте должны совпадать с выпиской. Обновите данные.");
        }
        if (actual.Count != expectedCount)
            return (null, "В акте есть банковские строки, которые не подтверждены для выбранного договора.");

        var issuer = await _db.LegalEntities.AsNoTracking().Where(item => item.Id == request.CompanyId)
            .Select(item => item.FullName ?? item.ShortName).SingleOrDefaultAsync(ct);
        var client = await _db.Clients.AsNoTracking().Where(item => item.Id == id).Select(item => item.Name).SingleOrDefaultAsync(ct);
        var contract = await _db.Contracts.AsNoTracking().Where(item => item.Id == request.ContractId)
            .Select(item => new { item.Number, Start = item.StartDate ?? item.Date }).SingleOrDefaultAsync(ct);
        if (string.IsNullOrWhiteSpace(issuer) || string.IsNullOrWhiteSpace(client) || string.IsNullOrWhiteSpace(contract?.Number))
            return (null, "Проверьте наименования сторон и номер договора.");
        if (request.PeriodFrom > DateOnly.FromDateTime(contract.Start))
            return (null, "Начните сверку с даты начала договора или более ранней даты.");
        return (ReviewedReconciliationAct.Render(request, issuer, client, contract.Number), null);

        bool MatchesBankRow(string source, int sourceId, DateTime date, decimal debit, decimal credit)
        {
            var bankDate = DateOnly.FromDateTime(date);
            if (bankDate < request.PeriodFrom || bankDate > request.PeriodTo) return true;
            expectedCount++;
            return actual.TryGetValue((source, sourceId), out var row)
                && row.Date == bankDate && row.Debit == debit && row.Credit == credit;
        }
    }
}
