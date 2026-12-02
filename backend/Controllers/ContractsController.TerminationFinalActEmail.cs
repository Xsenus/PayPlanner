using System.Globalization;
using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Invoices;
using Delivery = PayPlanner.Api.Models.ContractTerminationReconciliationEmail;

namespace PayPlanner.Api.Controllers;

public partial class ContractsController
{
    private const string FinalActChanged = "Данные итогового акта или адрес клиента изменились. Откройте отправку заново.";
    private sealed record FinalActSource(Guid ProcessId, ReconciliationPreviewSource Reconciliation, int? FollowUpTaskId);
    private sealed record FinalActConfirmation(Guid ProcessId, string Recipient, string ContentSha256, Guid? PreviousAttemptId);
    private sealed record FinalActPreparation(FinalActSource Source, ContractTerminationFinalActDelivery? Existing);

    private ITimeLimitedDataProtector FinalActEmailProtector(int contractId)
        => TerminationActorProtector().CreateProtector("termination-final-act-email.v1",
            contractId.ToString(CultureInfo.InvariantCulture)).ToTimeLimitedDataProtector();

    [HttpGet("{id:int}/termination-final-act/email-preview")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<ActionResult<ContractTerminationFinalActEmailDto>> GetTerminationFinalActEmailPreview(int id, CancellationToken ct)
    {
        if (await CheckFinalActEmailAccessAsync(id, ct) is { } denied) return denied;
        return await FinancialSourceLease.RunAsync<ContractTerminationFinalActEmailDto>(_db, async lease =>
        {
            var result = await ReadFinalActSourceAsync(lease, id, ct);
            if (result.Result is { } blocked) return blocked;
            var source = result.Value!;
            if (await _db.ContractTerminationFinalActSignatures.AnyAsync(item => item.ProcessId == source.ProcessId, ct))
                return Conflict(new { message = "Подписанный итоговый акт уже приложен." });
            var previous = await _db.ContractTerminationFinalActDeliveries.AsNoTracking()
                .Where(item => item.ProcessId == source.ProcessId)
                .Select(item => new
                {
                    item.AttemptId,
                    item.ContentSha256,
                    Delivery = new ClientReconciliationEmailDeliveryDto(item.State, item.Recipient, item.RequestedAtUtc, item.CheckedAtUtc),
                }).SingleOrDefaultAsync(ct);
            var fingerprint = HashReconciliationPreview(source.Reconciliation);
            var preview = source.Reconciliation.Preview;
            if (previous is not null && previous.Delivery.State != Delivery.Unavailable)
            {
                if (previous.ContentSha256 != fingerprint) return Conflict(new { message = "После отправки изменились данные акта. Проверьте историю договора." });
                await lease.CommitAsync(ct);
                return Ok(new ContractTerminationFinalActEmailDto(null, preview.From, preview.Through, null,
                    NormalizeTerminationReconciliationEmail(previous.Delivery)));
            }
            if (preview.Balance != 0m) return Conflict(new { message = "По договору осталось ненулевое сальдо. Проверьте итоговую сверку перед отправкой." });
            var recipient = await ResolveReconciliationPartyEmailAsync(source.Reconciliation.ClientId, source.Reconciliation.LegalEntityId, ct);
            if (recipient is null) return BadRequest(new { message = "Добавьте корректный email в карточке контрагента." });
            var confirmation = FinalActEmailProtector(id).Protect(
                JsonSerializer.Serialize(new FinalActConfirmation(source.ProcessId, recipient, fingerprint, previous?.AttemptId)),
                TimeSpan.FromMinutes(15));
            await lease.CommitAsync(ct);
            var delivery = previous is null || previous.ContentSha256 != fingerprint
                ? null : NormalizeTerminationReconciliationEmail(previous.Delivery);
            return Ok(new ContractTerminationFinalActEmailDto(recipient, preview.From, preview.Through, confirmation, delivery));
        }, ct);
    }

    [HttpPost("{id:int}/termination-final-act/email")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<ActionResult<ClientReconciliationEmailDeliveryDto>> SendTerminationFinalActEmail(int id,
        [FromBody] SendContractTerminationFinalAct request, [FromServices] IInvoiceDocumentPdfService pdf,
        [FromServices] IEmailService email, CancellationToken ct)
    {
        if (!ModelState.IsValid) return ValidationProblem(ModelState);
        if (User.GetUserId() is not int actorId || actorId <= 0) return Unauthorized();
        if (await CheckFinalActEmailAccessAsync(id, ct) is { } denied) return denied;
        if (request.AttemptId == Guid.Empty || request.Confirmation is not { Length: > 0 and <= 4096 })
            return BadRequest(new { message = "Откройте отправку и подтвердите email клиента." });
        FinalActConfirmation confirmation;
        try
        {
            confirmation = JsonSerializer.Deserialize<FinalActConfirmation>(FinalActEmailProtector(id).Unprotect(request.Confirmation))!;
        }
        catch (Exception exception) when (exception is CryptographicException or JsonException)
        {
            return Conflict(new { message = FinalActChanged });
        }
        var candidate = await FinancialSourceLease.RunAsync<FinalActPreparation>(_db, async lease =>
        {
            var prepared = await PrepareFinalActEmailAsync(lease, id, confirmation, request.AttemptId, ct);
            if (prepared.Result is null) await lease.CommitAsync(ct);
            return prepared;
        }, ct);
        if (candidate.Result is { } error) return error;
        if (IsFinalActReplay(candidate.Value!.Existing, request.AttemptId)) return Ok(MapFinalActEmail(candidate.Value.Existing!));

        var bytes = await BuildTerminationFinalReconciliationPdfAsync(candidate.Value.Source.Reconciliation, pdf, ct);
        if (bytes is null) return StatusCode(503, new { message = ReconciliationPdfUnavailable });

        ContractTerminationFinalActDelivery? reservation = null;
        var response = await FinancialSourceLease.RunAsync<ClientReconciliationEmailDeliveryDto>(_db, async lease =>
        {
            var prepared = await PrepareFinalActEmailAsync(lease, id, confirmation, request.AttemptId, ct);
            if (prepared.Result is { } invalid) return invalid;
            var existing = prepared.Value!.Existing;
            if (IsFinalActReplay(existing, request.AttemptId))
            {
                await lease.CommitAsync(ct);
                return Ok(MapFinalActEmail(existing!));
            }
            var attempt = existing ?? new ContractTerminationFinalActDelivery { ProcessId = confirmation.ProcessId };
            if (existing is null) _db.Add(attempt);
            else _db.Attach(attempt);
            var now = DateTime.UtcNow;
            attempt.AttemptId = request.AttemptId;
            attempt.Recipient = confirmation.Recipient;
            attempt.ContentSha256 = confirmation.ContentSha256;
            attempt.Pdf = bytes;
            attempt.State = Delivery.Sending;
            attempt.RequestedByUserId = actorId;
            attempt.RequestedAtUtc = now.AddTicks(-(now.Ticks % TimeSpan.TicksPerMicrosecond));
            attempt.CheckedAtUtc = null;
            await _db.SaveChangesAsync(ct);
            await lease.CommitAsync(ct);
            reservation = attempt;
            return Ok(MapFinalActEmail(attempt));
        }, ct);
        if (reservation is null) return response;

        using var sending = new CancellationTokenSource(ReconciliationSendTimeout);
        // A transport exception can follow acceptance. Retry only when we know nothing was handed off.
        var state = Delivery.Uncertain;
        try
        {
            state = await email.SendOperationalAttachmentAsync(reservation.Recipient, "Итоговый акт сверки по договору",
                "Здравствуйте!\n\nВо вложении итоговый акт сверки по расторгнутому договору. Расчёты завершены. "
                    + "Пожалуйста, подпишите акт и пришлите его ответным письмом.",
                "Итоговый-акт-сверки.pdf", reservation.Pdf, "application/pdf", sending.Token)
                ? Delivery.Sent : Delivery.Unavailable;
        }
        catch (Exception)
        {
            // The durable attempt remains visible even if the request has been cancelled.
        }
        return await RecordFinalActEmailAsync(id, reservation, state);
    }

    private async Task<ActionResult?> CheckFinalActEmailAccessAsync(int id, CancellationToken ct)
        => await CheckTerminationReconciliationEmailAccessAsync(id, ct)
            ?? await RequireSectionPermissionAsync(RolePermissionCatalog.Accounts, permission => permission.CanExport, ct);

    private async Task<ActionResult<FinalActSource>> ReadFinalActSourceAsync(FinancialSourceLease lease, int id, CancellationToken ct)
    {
        await lease.AcquireContractTerminationAsync(id, ct);
        var contract = await LoadEditableContractDetailAsync(id, ct);
        if (contract is null) return NotFound();
        var money = await ResolveTerminationReconciliationAccessAsync(ct);
        if (money is null) return Forbid();
        if (!IsTerminationClosed(contract) || contract.TerminationDate is not DateTime date)
            return Conflict(new { message = "Итоговый акт доступен после завершения расторжения." });
        var refund = await ScopedTerminationRefunds(id).AsNoTracking().SingleOrDefaultAsync(ct);
        var credit = await ScopedTerminationBalanceCredits(id).AsNoTracking().Include(item => item.BalanceTransaction).SingleOrDefaultAsync(ct);
        if (refund is null && credit is null) return NotFound();
        var processId = refund?.ProcessId ?? credit!.ProcessId;
        if (!await _db.ContractTerminationProcesses.AsNoTracking()
                .AnyAsync(item => item.Id == processId && item.ContractId == id && item.CompletedAtUtc.HasValue, ct))
            return Conflict(new { message = "Итоговый акт доступен после завершения расторжения." });

        ActionResult<ReconciliationPreviewSource> calculation;
        if (refund is not null)
            calculation = await ReadTerminationRefundFinalAsync(contract, refund, credit, money, ct);
        else if (credit?.BalanceTransaction is { } posted)
            calculation = await ReadTerminationBalanceFinalAsync(contract, credit, posted, date, ct);
        else return Conflict(new { message = "Сначала проведите распоряжение переплатой." });
        return calculation.Result is { } blocked ? blocked
            : new FinalActSource(processId, calculation.Value!, credit?.FollowUpTaskId ?? refund?.FollowUpTaskId);
    }

    private async Task<ActionResult<FinalActPreparation>> PrepareFinalActEmailAsync(FinancialSourceLease lease, int id,
        FinalActConfirmation confirmation, Guid attemptId, CancellationToken ct)
    {
        if (await CheckFinalActEmailAccessAsync(id, ct) is { } denied) return denied;
        var result = await ReadFinalActSourceAsync(lease, id, ct);
        if (result.Result is { } blocked) return blocked;
        var source = result.Value!;
        if (source.ProcessId != confirmation.ProcessId || source.Reconciliation.Preview.Balance != 0m
            || HashReconciliationPreview(source.Reconciliation) != confirmation.ContentSha256)
            return Conflict(new { message = FinalActChanged });
        var existing = await _db.ContractTerminationFinalActDeliveries.AsNoTracking().SingleOrDefaultAsync(item => item.ProcessId == source.ProcessId, ct);
        if (IsFinalActReplay(existing, attemptId))
            return existing!.ContentSha256 == confirmation.ContentSha256
                ? new FinalActPreparation(source, existing) : Conflict(new { message = FinalActChanged });
        if (await _db.ContractTerminationFinalActSignatures.AnyAsync(item => item.ProcessId == source.ProcessId, ct))
            return Conflict(new { message = "Подписанный итоговый акт уже приложен." });
        if (existing?.AttemptId != confirmation.PreviousAttemptId
            || await ResolveReconciliationPartyEmailAsync(source.Reconciliation.ClientId, source.Reconciliation.LegalEntityId, ct) != confirmation.Recipient)
            return Conflict(new { message = FinalActChanged });
        return new FinalActPreparation(source, existing);
    }

    private static bool IsFinalActReplay(ContractTerminationFinalActDelivery? attempt, Guid id)
        => attempt is not null && (attempt.State != Delivery.Unavailable || attempt.AttemptId == id);

    private static ClientReconciliationEmailDeliveryDto MapFinalActEmail(ContractTerminationFinalActDelivery value)
        => NormalizeTerminationReconciliationEmail(new(value.State, value.Recipient, value.RequestedAtUtc, value.CheckedAtUtc));

    private async Task<ActionResult<ClientReconciliationEmailDeliveryDto>> RecordFinalActEmailAsync(int contractId,
        ContractTerminationFinalActDelivery attempt, string state)
    {
        using var receipt = new CancellationTokenSource(ReconciliationReceiptTimeout);
        try
        {
            var now = DateTime.UtcNow;
            var checkedAt = now.AddTicks(-(now.Ticks % TimeSpan.TicksPerMicrosecond));
            await using var transaction = await _db.Database.BeginTransactionAsync(receipt.Token);
            var changed = await _db.ContractTerminationFinalActDeliveries.Where(item => item.ProcessId == attempt.ProcessId
                    && item.AttemptId == attempt.AttemptId && item.State == Delivery.Sending)
                .ExecuteUpdateAsync(setters => setters.SetProperty(item => item.State, state)
                    .SetProperty(item => item.CheckedAtUtc, checkedAt), receipt.Token);
            if (changed == 0) return Ok(MapFinalActEmail(attempt));
            _db.ObjectAuditEvents.Add(new ObjectAuditEvent
            {
                ObjectType = "contract",
                ObjectId = contractId,
                Action = "TERM_FINAL_ACT_EMAIL_OUTCOME",
                Description = state switch
                {
                    Delivery.Sent => "Итоговый акт сверки передан почтовому серверу.",
                    Delivery.Uncertain => "Результат отправки итогового акта сверки не подтверждён.",
                    _ => "Итоговый акт сверки не был передан почтовому серверу.",
                },
                ActorUserId = attempt.RequestedByUserId,
                ActorUserName = User.GetDisplayName(),
                CreatedAt = checkedAt,
                MetadataJson = JsonSerializer.Serialize(new { attempt.ProcessId, attempt.AttemptId, attempt.Recipient, State = state }),
            });
            await _db.SaveChangesAsync(receipt.Token);
            await transaction.CommitAsync(receipt.Token);
            return Ok(NormalizeTerminationReconciliationEmail(new(state, attempt.Recipient, attempt.RequestedAtUtc, checkedAt)));
        }
        catch (OperationCanceledException) when (receipt.IsCancellationRequested)
        {
            return Ok(MapFinalActEmail(attempt));
        }
    }
}
