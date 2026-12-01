using System.Globalization;
using System.Net.Mail;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Invoices;

namespace PayPlanner.Api.Controllers;

public partial class ContractsController
{
    private static readonly TimeSpan ReconciliationSendTimeout = TimeSpan.FromSeconds(30);
    private static readonly TimeSpan ReconciliationReceiptTimeout = TimeSpan.FromSeconds(10);
    private const string ReconciliationEmailChanged = "Данные письма изменились. Откройте отправку заново и проверьте получателя.";
    private const string ReconciliationArchiveOutdated = "Данные акта изменились. Пересчитайте и сохраните актуальную версию перед отправкой.";

    private sealed record TerminationEmailVersion(Guid DraftVersion, DateTime? TerminationDate,
        DateTime? CompletedAtUtc, int? ClientId, int? LegalEntityId, DateOnly From, DateOnly Through, string Fingerprint, string Step);

    [HttpGet("{id:int}/termination-reconciliation/versions/{versionId:guid}/email-preview")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<ActionResult<ClientReconciliationEmailPreviewDto>> GetTerminationReconciliationEmailPreview(
        int id, Guid versionId, [FromQuery] Guid draftId, CancellationToken ct)
    {
        if (!ModelState.IsValid) return ValidationProblem(ModelState);
        if (await CheckTerminationReconciliationEmailAccessAsync(id, ct) is { } denied) return denied;
        return await FinancialSourceLease.RunAsync<ClientReconciliationEmailPreviewDto>(_db, async lease =>
        {
            await lease.AcquireContractTerminationAsync(id, ct);
            var result = await FindTerminationEmailVersionAsync(id, draftId, versionId, ct);
            if (result.Result is { } error) return error;
            var version = result.Value!;
            if (await HasTerminationReconciliationSignatureAsync(versionId, ct))
                return Conflict(new { message = "Подписанный экземпляр этой версии уже приложен." });
            var previous = await _db.ContractTerminationReconciliationEmails.AsNoTracking().SingleOrDefaultAsync(item => item.VersionId == versionId, ct);
            if (previous is not null && previous.State != ContractTerminationReconciliationEmail.Unavailable)
                return Conflict(new { message = "Для этой версии уже есть попытка отправки. Проверьте её статус." });
            if (await CheckCurrentTerminationEmailVersionAsync(id, version, version.DraftVersion, ct) is { } outdated) return outdated;
            var recipient = await ResolveReconciliationPartyEmailAsync(version.ClientId, version.LegalEntityId, ct);
            if (recipient is null) return BadRequest(new { message = "Добавьте корректный email в карточке контрагента." });
            await lease.CommitAsync(ct);
            return Ok(new ClientReconciliationEmailPreviewDto(recipient, version.From, version.Through, previous?.AttemptId));
        }, ct);
    }

    [HttpPost("{id:int}/termination-reconciliation/versions/{versionId:guid}/email")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<ActionResult<ClientReconciliationEmailDeliveryDto>> SendTerminationReconciliationEmail(
        int id, Guid versionId, [FromBody] SendContractTerminationReconciliationEmail request,
        [FromServices] IEmailService email, CancellationToken ct)
    {
        if (!ModelState.IsValid) return ValidationProblem(ModelState);
        if (request.AttemptId == Guid.Empty || request.DraftId == Guid.Empty || request.DraftVersion == Guid.Empty
            || string.IsNullOrWhiteSpace(request.Recipient) || request.Recipient.Length > 320)
            return BadRequest(new { message = "Откройте отправку и подтвердите email контрагента." });
        if (User.GetUserId() is not int actorId || actorId <= 0) return Unauthorized();
        if (await CheckTerminationReconciliationEmailAccessAsync(id, ct) is { } denied) return denied;

        ContractTerminationReconciliationEmail? reserved = null;
        var reservation = await FinancialSourceLease.RunAsync<ClientReconciliationEmailDeliveryDto>(_db, async lease =>
        {
            await lease.AcquireContractTerminationAsync(id, ct);
            var result = await FindTerminationEmailVersionAsync(id, request.DraftId, versionId, ct);
            if (result.Result is { } error) return error;
            var current = await _db.ContractTerminationReconciliationEmails.SingleOrDefaultAsync(item => item.VersionId == versionId, ct);
            if (current is not null && (current.AttemptId == request.AttemptId || current.State != ContractTerminationReconciliationEmail.Unavailable))
            {
                await lease.CommitAsync(ct);
                return Ok(MapTerminationReconciliationEmail(current));
            }
            if (await HasTerminationReconciliationSignatureAsync(versionId, ct))
                return Conflict(new { message = "Подписанный экземпляр этой версии уже приложен." });
            if (current?.AttemptId != request.PreviousAttemptId) return Conflict(new { message = ReconciliationEmailChanged });

            var version = result.Value!;
            if (await CheckCurrentTerminationEmailVersionAsync(id, version, request.DraftVersion, ct) is { } outdated) return outdated;
            if (await ResolveReconciliationPartyEmailAsync(version.ClientId, version.LegalEntityId, ct) != request.Recipient)
                return Conflict(new { message = ReconciliationEmailChanged });

            var attempt = current ?? new ContractTerminationReconciliationEmail { VersionId = versionId };
            if (current is null) _db.ContractTerminationReconciliationEmails.Add(attempt);
            var now = DateTime.UtcNow;
            attempt.State = ContractTerminationReconciliationEmail.Sending;
            attempt.AttemptId = request.AttemptId;
            attempt.Recipient = request.Recipient;
            attempt.RequestedByUserId = actorId;
            attempt.RequestedAtUtc = now.AddTicks(-(now.Ticks % TimeSpan.TicksPerMicrosecond));
            attempt.CheckedAtUtc = null;
            await _db.SaveChangesAsync(ct);
            await lease.CommitAsync(ct);
            reserved = attempt;
            return Ok(MapTerminationReconciliationEmail(attempt));
        }, ct);
        if (reserved is null) return reservation;

        // The durable attempt owns the SMTP call even if the requester has gone offline.
        using var sending = new CancellationTokenSource(ReconciliationSendTimeout);
        var state = ContractTerminationReconciliationEmail.Unavailable;
        try
        {
            var attachment = await ReadTerminationReconciliationAttachmentAsync(id, versionId, request, sending.Token);
            if (attachment.Value is { } content)
            {
                var from = content.Version.From.ToString("dd.MM.yyyy", CultureInfo.InvariantCulture);
                var through = content.Version.Through.ToString("dd.MM.yyyy", CultureInfo.InvariantCulture);
                state = ContractTerminationReconciliationEmail.Uncertain;
                state = await email.SendOperationalAttachmentAsync(reserved.Recipient, "Акт сверки при расторжении договора",
                    $"Здравствуйте!\n\nВо вложении акт сверки за период с {from} по {through}. Если вы согласны с расчётом, подпишите акт и пришлите его ответным письмом. Если есть разногласия, укажите в ответе операции и суммы, которые нужно проверить.",
                    TerminationReconciliationFileName(versionId), content.Bytes, "application/pdf", sending.Token)
                    ? ContractTerminationReconciliationEmail.Sent : ContractTerminationReconciliationEmail.Unavailable;
            }
        }
        catch (Exception)
        {
            // Once SMTP has been called, an exception cannot tell us whether the mail was accepted.
        }

        return await RecordTerminationReconciliationEmailAsync(id, reserved, state);
    }

    private async Task<ActionResult?> CheckTerminationReconciliationEmailAccessAsync(int id, CancellationToken ct)
        => await RequireSectionPermissionAsync(RolePermissionCatalog.Acts, permission => permission.CanExport, ct)
            ?? await CheckTerminationWriteAccessAsync(id, ct);

    private async Task<ActionResult<TerminationEmailVersion>> FindTerminationEmailVersionAsync(
        int id, Guid draftId, Guid versionId, CancellationToken ct)
    {
        if (await RequireSectionPermissionAsync(RolePermissionCatalog.Acts, permission => permission.CanExport, ct) is { } denied)
            return denied;
        var (scope, error) = await ScopeTerminationReconciliationVersionsAsync(id, draftId, ct);
        if (error is not null) return error;
        var version = await scope!.Where(item => item.Id == versionId)
            .Select(item => new TerminationEmailVersion(item.Process.Version, item.Process.TerminationDate, item.Process.CompletedAtUtc,
                item.ClientId, item.LegalEntityId, item.PeriodFrom, item.PeriodTo, item.ContentSha256, item.Process.Step)).SingleOrDefaultAsync(ct);
        if (version is null) return NotFound();
        return version;
    }

    private async Task<ActionResult?> CheckCurrentTerminationEmailVersionAsync(
        int id, TerminationEmailVersion version, Guid draftVersion, CancellationToken ct)
    {
        if (version.Step == ContractTerminationProcess.WorkDisputeStep) return Conflict(new { message = ActiveWorkDispute });
        if (version.CompletedAtUtc.HasValue || version.DraftVersion != draftVersion
            || version.TerminationDate is not DateTime date || DateOnly.FromDateTime(date) != version.Through)
            return Conflict(new { message = ReconciliationArchiveOutdated });
        var contract = await LoadEditableContractDetailAsync(id, ct);
        if (contract is null) return NotFound();
        if (IsTerminationClosed(contract)) return Conflict(new { message = "Договор уже закрыт." });
        var calculation = await CalculateTerminationReconciliationAsync(contract, version.Through, ct);
        if (calculation.Result is { } error) return error;
        if (HashReconciliationPreview(calculation.Value!) != version.Fingerprint)
            return Conflict(new { message = ReconciliationArchiveOutdated });
        return null;
    }

    private async Task<string?> ResolveReconciliationPartyEmailAsync(int? person, int? organization, CancellationToken ct)
    {
        var address = person is int clientId
            ? await _db.Clients.AsNoTracking().Where(item => item.Id == clientId).Select(item => item.Email).SingleOrDefaultAsync(ct)
            : await _db.LegalEntities.AsNoTracking().Where(item => item.Id == organization).Select(item => item.Email).SingleOrDefaultAsync(ct);
        return MailAddress.TryCreate(address?.Trim(), out var parsed) && parsed.Address.Length <= 320 ? parsed.Address : null;
    }

    private sealed record TerminationReconciliationAttachment(TerminationEmailVersion Version, byte[] Bytes);

    private Task<ActionResult<TerminationReconciliationAttachment>> ReadTerminationReconciliationAttachmentAsync(
        int id, Guid versionId, SendContractTerminationReconciliationEmail request, CancellationToken ct)
        => FinancialSourceLease.RunAsync<TerminationReconciliationAttachment>(_db, async lease =>
        {
            await lease.AcquireContractTerminationAsync(id, ct);
            var result = await FindTerminationEmailVersionAsync(id, request.DraftId, versionId, ct);
            if (result.Result is { } error) return error;
            var version = result.Value!;
            if (await CheckCurrentTerminationEmailVersionAsync(id, version, request.DraftVersion, ct) is { } outdated) return outdated;
            if (await ResolveReconciliationPartyEmailAsync(version.ClientId, version.LegalEntityId, ct) != request.Recipient)
                return Conflict(new { message = ReconciliationEmailChanged });
            var bytes = await _db.ContractTerminationReconciliationEmails.AsNoTracking()
                .Where(item => item.VersionId == versionId && item.AttemptId == request.AttemptId
                    && item.State == ContractTerminationReconciliationEmail.Sending && item.Version.Signature == null)
                .Select(item => item.Version.Pdf).SingleOrDefaultAsync(ct);
            if (bytes is null) return NotFound();
            await lease.CommitAsync(ct);
            return new TerminationReconciliationAttachment(version, bytes);
        }, ct);

    private async Task<ActionResult<ClientReconciliationEmailDeliveryDto>> RecordTerminationReconciliationEmailAsync(
        int contractId, ContractTerminationReconciliationEmail attempt, string state)
    {
        using var receipt = new CancellationTokenSource(ReconciliationReceiptTimeout);
        try
        {
            var now = DateTime.UtcNow;
            var checkedAt = now.AddTicks(-(now.Ticks % TimeSpan.TicksPerMicrosecond));
            await using var tx = await _db.Database.BeginTransactionAsync(receipt.Token);
            var changed = await _db.ContractTerminationReconciliationEmails
                .Where(item => item.VersionId == attempt.VersionId && item.AttemptId == attempt.AttemptId
                    && item.State == ContractTerminationReconciliationEmail.Sending)
                .ExecuteUpdateAsync(setters => setters.SetProperty(item => item.State, state)
                    .SetProperty(item => item.CheckedAtUtc, checkedAt), receipt.Token);
            if (changed == 1)
            {
                _db.ObjectAuditEvents.Add(new ObjectAuditEvent
                {
                    ObjectType = "contract",
                    ObjectId = contractId,
                    Action = "TERMINATION_ACT_EMAIL_OUTCOME",
                    Description = state switch
                    {
                        ContractTerminationReconciliationEmail.Sent => "Акт сверки передан почтовому серверу.",
                        ContractTerminationReconciliationEmail.Uncertain => "Результат отправки акта сверки не подтверждён.",
                        _ => "Акт сверки не был передан почтовому серверу.",
                    },
                    ActorUserId = attempt.RequestedByUserId,
                    ActorUserName = User.GetDisplayName(),
                    CreatedAt = checkedAt,
                    MetadataJson = JsonSerializer.Serialize(new { attempt.VersionId, attempt.AttemptId, attempt.Recipient, State = state }),
                });
                await _db.SaveChangesAsync(receipt.Token);
            }
            await tx.CommitAsync(receipt.Token);
            var current = await _db.ContractTerminationReconciliationEmails.AsNoTracking()
                .SingleAsync(item => item.VersionId == attempt.VersionId, receipt.Token);
            return Ok(MapTerminationReconciliationEmail(current));
        }
        catch (OperationCanceledException) when (receipt.IsCancellationRequested)
        {
            return Ok(MapTerminationReconciliationEmail(attempt));
        }
    }

    private static ClientReconciliationEmailDeliveryDto MapTerminationReconciliationEmail(ContractTerminationReconciliationEmail value)
        => NormalizeTerminationReconciliationEmail(new(value.State, value.Recipient, value.RequestedAtUtc, value.CheckedAtUtc));

    private static ClientReconciliationEmailDeliveryDto NormalizeTerminationReconciliationEmail(ClientReconciliationEmailDeliveryDto value)
        => value with
        {
            State = value.State == ContractTerminationReconciliationEmail.Sending
                && DateTime.UtcNow > value.RequestedAtUtc.Add(ReconciliationSendTimeout + ReconciliationReceiptTimeout)
                    ? ContractTerminationReconciliationEmail.Uncertain : value.State,
            RequestedAtUtc = DateTime.SpecifyKind(value.RequestedAtUtc, DateTimeKind.Utc),
            CheckedAtUtc = value.CheckedAtUtc is DateTime checkedAt ? DateTime.SpecifyKind(checkedAt, DateTimeKind.Utc) : null,
        };

    private static string TerminationReconciliationFileName(Guid versionId) => $"Акт-сверки-при-расторжении-{versionId:N}.pdf";
}
