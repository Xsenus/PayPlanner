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

namespace PayPlanner.Api.Controllers;

public partial class ClientsController
{
    private static readonly TimeSpan ReconciliationEmailTimeout = TimeSpan.FromSeconds(30);
    private static readonly TimeSpan ReconciliationEmailReceiptTimeout = TimeSpan.FromSeconds(10);

    private async Task<string?> GetReconciliationRecipientAsync(int id, CancellationToken ct)
    {
        var address = await _db.Clients.AsNoTracking().Where(client => client.Id == id).Select(client => client.Email).SingleOrDefaultAsync(ct);
        return MailAddress.TryCreate(address?.Trim(), out var email) && email.Address.Length <= 320 ? email.Address : null;
    }

    private async Task<ActionResult<ClientReconciliationEmailPreviewDto>> ReadReconciliationEmailPreviewAsync(
        int id, Guid versionId, int companyId, int contractId, CancellationToken ct)
    {
        var (scope, error) = await FindReconciliationVersionScopeAsync(id, companyId, contractId, write: true, ct, send: true);
        if (error is not null) return error;
        var version = await QueryReconciliationVersions(id, companyId, contractId, scope!).Where(item => item.Id == versionId)
            .Select(item => new
            {
                item.PeriodFrom,
                item.PeriodTo,
                Signed = item.Signature != null && item.Signature.SignedDocumentId.HasValue,
                PreviousAttemptId = item.EmailDelivery != null ? (Guid?)item.EmailDelivery.AttemptId : null,
            }).SingleOrDefaultAsync(ct);
        if (version is null) return NotFound();
        if (version.Signed) return Conflict(new { message = "Подписанный экземпляр уже приложен к этой версии." });
        var recipient = await GetReconciliationRecipientAsync(id, ct);
        if (recipient is null) return BadRequest(new { message = "Добавьте корректный email в карточке клиента и откройте отправку снова." });
        return Ok(new ClientReconciliationEmailPreviewDto(recipient, version.PeriodFrom, version.PeriodTo, version.PreviousAttemptId));
    }

    private async Task<ActionResult<ClientReconciliationEmailDeliveryDto>> SendReconciliationEmailAsync(
        int id, Guid versionId, SendClientReconciliationEmail request, IEmailService email, CancellationToken ct)
    {
        if (request.AttemptId == Guid.Empty || string.IsNullOrWhiteSpace(request.Recipient) || request.Recipient.Length > 320)
            return BadRequest(new { message = "Откройте отправку и подтвердите email клиента." });
        var (scope, error) = await FindReconciliationVersionScopeAsync(id, request.CompanyId, request.ContractId, write: true, ct, send: true);
        if (error is not null) return error;
        var version = await QueryReconciliationVersions(id, request.CompanyId, request.ContractId, scope!).Where(item => item.Id == versionId)
            .Select(item => new
            {
                item.ReceiptId,
                item.PeriodFrom,
                item.PeriodTo,
                Signed = item.Signature != null && item.Signature.SignedDocumentId.HasValue
            }).SingleOrDefaultAsync(ct);
        if (version is null) return NotFound();
        var deliveries = _db.ClientReconciliationEmailDeliveries.Where(item => item.VersionId == versionId);
        var current = await deliveries.AsNoTracking().SingleOrDefaultAsync(ct);
        if (current is not null && (current.AttemptId == request.AttemptId || current.State != ClientReconciliationEmailDelivery.Unavailable))
            return Ok(ToReconciliationEmailDto(current));
        if (version.Signed) return Conflict(new { message = "Подписанный экземпляр уже приложен к этой версии." });
        if (current?.AttemptId != request.PreviousAttemptId)
            return Conflict(new { message = "Статус отправки изменился. Откройте отправку снова." });
        var recipient = await GetReconciliationRecipientAsync(id, ct);
        if (recipient != request.Recipient)
            return Conflict(new { message = "Email клиента изменился. Откройте отправку снова и проверьте адрес." });

        var actorId = scope!.Client.Visibility.UserId;
        var now = DateTime.UtcNow;
        var reserved = new ClientReconciliationEmailDelivery
        {
            VersionId = versionId,
            AttemptId = request.AttemptId,
            Recipient = recipient,
            RequestedByUserId = actorId,
            RequestedAtUtc = now,
        };
        if (current is null)
        {
            _db.ClientReconciliationEmailDeliveries.Add(reserved);
            try
            {
                await _db.SaveChangesAsync(ct);
            }
            catch (DbUpdateException) when (!ct.IsCancellationRequested)
            {
                _db.Entry(reserved).State = EntityState.Detached;
                if (await deliveries.AsNoTracking().SingleOrDefaultAsync(ct) is { } winner) return Ok(ToReconciliationEmailDto(winner));
                throw;
            }
            _db.Entry(reserved).State = EntityState.Detached;
        }
        else if (await deliveries.Where(item => item.AttemptId == current.AttemptId && item.State == ClientReconciliationEmailDelivery.Unavailable)
            .ExecuteUpdateAsync(setters => setters
                .SetProperty(item => item.AttemptId, reserved.AttemptId)
                .SetProperty(item => item.Recipient, recipient)
                .SetProperty(item => item.State, ClientReconciliationEmailDelivery.Sending)
                .SetProperty(item => item.RequestedByUserId, actorId)
                .SetProperty(item => item.RequestedAtUtc, now)
                .SetProperty(item => item.CheckedAtUtc, (DateTime?)null), ct) != 1)
        {
            return Ok(ToReconciliationEmailDto(await deliveries.AsNoTracking().SingleAsync(ct)));
        }

        // Continue after a lost browser response. The stored attempt owns the single SMTP call.
        using var sending = new CancellationTokenSource(ReconciliationEmailTimeout);
        var state = ClientReconciliationEmailDelivery.Unavailable;
        try
        {
            var (currentScope, accessChanged) = await FindReconciliationVersionScopeAsync(id, request.CompanyId,
                request.ContractId, write: true, sending.Token, send: true);
            if (accessChanged is null)
            {
                var bytes = await QueryReconciliationVersions(id, request.CompanyId, request.ContractId, currentScope!)
                    .Where(item => item.Id == versionId && (item.Signature == null || item.Signature.SignedDocumentId == null))
                    .Select(item => item.Pdf).SingleOrDefaultAsync(sending.Token);
                if (bytes is { Length: > 0 } && await GetReconciliationRecipientAsync(id, sending.Token) == recipient)
                {
                    var from = version.PeriodFrom.ToString("dd.MM.yyyy", CultureInfo.InvariantCulture);
                    var to = version.PeriodTo.ToString("dd.MM.yyyy", CultureInfo.InvariantCulture);
                    state = ClientReconciliationEmailDelivery.Uncertain;
                    state = await email.SendOperationalAttachmentAsync(recipient, "Итоговый акт сверки",
                        $"Здравствуйте!\n\nВо вложении итоговый акт сверки за период с {from} по {to}. Просим подписать его и направить ответным письмом.",
                        ReconciliationVersionFileName(versionId), bytes, "application/pdf", sending.Token)
                        ? ClientReconciliationEmailDelivery.Sent : ClientReconciliationEmailDelivery.Unavailable;
                }
            }
        }
        catch (Exception)
        {
            // Once the provider is called, an exception leaves the result unknown.
        }

        using var record = new CancellationTokenSource(ReconciliationEmailReceiptTimeout);
        try
        {
            await using var transaction = await _db.Database.BeginTransactionAsync(record.Token);
            var checkedAt = DateTime.UtcNow;
            var changed = await deliveries.Where(item => item.AttemptId == reserved.AttemptId && item.State == ClientReconciliationEmailDelivery.Sending)
                .ExecuteUpdateAsync(setters => setters.SetProperty(item => item.State, state)
                    .SetProperty(item => item.CheckedAtUtc, checkedAt), record.Token);
            if (changed == 1)
            {
                _db.ObjectAuditEvents.Add(new ObjectAuditEvent
                {
                    ObjectType = "moneyOperation",
                    ObjectId = version.ReceiptId,
                    Action = "RECONCILIATION_EMAIL_OUTCOME",
                    Description = state switch
                    {
                        ClientReconciliationEmailDelivery.Sent => "Итоговый акт передан почтовому серверу.",
                        ClientReconciliationEmailDelivery.Uncertain => "Результат отправки итогового акта не подтверждён.",
                        _ => "Итоговый акт не был передан почтовому серверу.",
                    },
                    ActorUserId = actorId,
                    ActorUserName = User.GetDisplayName(),
                    CreatedAt = checkedAt,
                    MetadataJson = JsonSerializer.Serialize(new { versionId, reserved.AttemptId, State = state }),
                });
                await _db.SaveChangesAsync(record.Token);
            }
            await transaction.CommitAsync(record.Token);
            return Ok(ToReconciliationEmailDto(await deliveries.AsNoTracking().SingleAsync(record.Token)));
        }
        catch (OperationCanceledException) when (record.IsCancellationRequested)
        {
            return Ok(ToReconciliationEmailDto(reserved));
        }
    }

    private static ClientReconciliationEmailDeliveryDto ToReconciliationEmailDto(ClientReconciliationEmailDelivery delivery)
        => NormalizeReconciliationEmailState(new(delivery.State, delivery.Recipient, delivery.RequestedAtUtc, delivery.CheckedAtUtc));

    private static ClientReconciliationEmailDeliveryDto NormalizeReconciliationEmailState(ClientReconciliationEmailDeliveryDto delivery)
        => delivery with
        {
            State = delivery.State == ClientReconciliationEmailDelivery.Sending
                && DateTime.UtcNow > delivery.RequestedAtUtc.Add(ReconciliationEmailTimeout + ReconciliationEmailReceiptTimeout)
                    ? ClientReconciliationEmailDelivery.Uncertain : delivery.State,
            RequestedAtUtc = DateTime.SpecifyKind(delivery.RequestedAtUtc, DateTimeKind.Utc),
            CheckedAtUtc = delivery.CheckedAtUtc is DateTime checkedAt ? DateTime.SpecifyKind(checkedAt, DateTimeKind.Utc) : null,
        };
}
