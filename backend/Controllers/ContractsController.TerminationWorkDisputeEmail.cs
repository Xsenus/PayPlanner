using System.Globalization;
using System.Text;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services.Invoices;

namespace PayPlanner.Api.Controllers;

public partial class ContractsController
{
    [HttpPost("{id:int}/termination-work/dispute/send-details")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<ActionResult<ContractTerminationWorkDisputeMutationDto>> SendTerminationWorkDisputeDetails(int id,
        [FromBody] SendContractTerminationWorkDetailsRequest request, CancellationToken ct)
    {
        if (!ModelState.IsValid) return ValidationProblem(ModelState);
        if (User.GetUserId() is not > 0) return Unauthorized();
        if (_emailService is null) return StatusCode(503, new { message = "Сервис отправки почты недоступен." });
        if (await CheckTerminationWriteAccessAsync(id, ct) is { } denied) return denied;
        var expected = ReadTerminationWorkToken(request.Version);
        if (expected is null) return Conflict(new { message = "Откройте новый предпросмотр письма." });

        ContractTerminationWorkDetailsDto? toSend = null;
        var reserved = await FinancialSourceLease.RunAsync<ContractTerminationWorkDisputeMutationDto>(_db, async lease =>
        {
            await lease.AcquireContractTerminationAsync(id, ct);
            await lease.AcquireTerminationEvidenceAsync([request.CaseId], [], ct);
            var contract = await LoadEditableContractDetailAsync(id, ct);
            if (contract is null) return NotFound();
            if (await RequireSectionPermissionAsync(RolePermissionCatalog.Contracts, permission => permission.CanEdit, ct) is { } noEdit)
                return noEdit;
            var draft = await ActiveTerminationDrafts(id).SingleOrDefaultAsync(ct);
            if (IsTerminationClosed(contract) || draft is null || draft.Id != request.DraftId)
                return Conflict(new { message = TerminationDraftChanged });
            var saved = ReadTerminationPackageJson<SavedTerminationWork>(draft.WorkReviewJson);
            if (saved?.Dispute is not { Action: "details", ResolvedAtUtc: null } dispute
                || dispute.Id != request.DisputeId || dispute.CaseId != request.CaseId)
                return NotFound();
            if (ReadWorkDisputeDeliveryState(dispute) is ContractTerminationConfirmationRequest.Sent
                or ContractTerminationConfirmationRequest.Sending or ContractTerminationConfirmationRequest.Uncertain)
            {
                await lease.CommitAsync(ct);
                return Ok(new ContractTerminationWorkDisputeMutationDto(draft.Version, ToWorkDisputeDto(dispute)));
            }
            if (draft.Version != request.DraftVersion) return Conflict(new { message = TerminationDraftChanged });
            var read = await ReadTerminationWorkSourceAsync(contract, draft, ct);
            if (read.Result is { } error) return error;
            await lease.AcquireTerminationWorkTasksAsync(read.Value!.Tasks.Select(task => task.Id), ct);
            read = await ReadTerminationWorkSourceAsync(contract, draft, ct);
            if (read.Result is { } changed) return changed;
            var source = read.Value!;
            if (source.Fingerprint != saved.SourceFingerprint) return Conflict(new { message = TerminationWorkChanged });
            var letter = await BuildWorkDisputeLetterAsync(contract, draft, saved, source, ct);
            if (letter is null || ReadTerminationWorkToken(letter.Version) != expected)
                return Conflict(new { message = "Расчёт или получатель письма изменились. Откройте новый предпросмотр." });
            var now = TerminationObjectionTimestamp();
            var sending = dispute with
            {
                DeliveryState = ContractTerminationConfirmationRequest.Sending,
                EmailAttemptAtUtc = now,
            };
            WriteWorkDispute(draft, saved, sending, now, changeVersion: false);
            AddWorkDisputeAudit(draft, sending, "TERMINATION_WORK_DETAILS_RESERVED", "Подтверждена отправка детализации работ.", now);
            await _db.SaveChangesAsync(ct);
            await lease.CommitAsync(ct);
            toSend = letter;
            return Ok(new ContractTerminationWorkDisputeMutationDto(draft.Version, ToWorkDisputeDto(sending)));
        }, ct);
        if (toSend is null) return reserved;

        using var sendTimeout = new CancellationTokenSource(ConfirmationDeliveryTimeout);
        var state = ContractTerminationConfirmationRequest.Unavailable;
        try
        {
            var current = await ActiveTerminationDrafts(id).AsNoTracking().SingleOrDefaultAsync(sendTimeout.Token);
            var currentWork = ReadTerminationPackageJson<SavedTerminationWork>(current?.WorkReviewJson);
            var recipient = await ResolveConfirmationRecipientAsync(id, request.CaseId, sendTimeout.Token);
            if (current?.Version == request.DraftVersion && recipient?.Email == toSend.Recipient
                && (current.ConfirmationCaseId == request.CaseId || await _db.ClientCaseContracts.AsNoTracking()
                    .AnyAsync(link => link.ContractId == id && link.ClientCaseId == request.CaseId, sendTimeout.Token))
                && currentWork?.Dispute is { ResolvedAtUtc: null, DeliveryState: ContractTerminationConfirmationRequest.Sending } dispute
                && dispute.Id == request.DisputeId && await CheckTerminationWriteAccessAsync(id, sendTimeout.Token) is null)
                state = await _emailService.SendOperationalEmailAsync(toSend.Recipient, toSend.Subject, toSend.Body, sendTimeout.Token)
                    ? ContractTerminationConfirmationRequest.Sent : ContractTerminationConfirmationRequest.Unavailable;
        }
        catch
        {
            state = ContractTerminationConfirmationRequest.Uncertain;
        }

        using var receiptTimeout = new CancellationTokenSource(TimeSpan.FromSeconds(10));
        try
        {
            var receipt = await FinancialSourceLease.RunAsync<ContractTerminationWorkDisputeMutationDto>(_db, async lease =>
            {
                await lease.AcquireTerminationDeliveryAsync(id, request.CaseId, receiptTimeout.Token);
                var draft = await ActiveTerminationDrafts(id).SingleOrDefaultAsync(receiptTimeout.Token);
                var saved = ReadTerminationPackageJson<SavedTerminationWork>(draft?.WorkReviewJson);
                if (draft is null || saved?.Dispute is not { DeliveryState: ContractTerminationConfirmationRequest.Sending } dispute
                    || dispute.Id != request.DisputeId)
                    return Conflict(new { message = TerminationDraftChanged });
                var now = TerminationObjectionTimestamp();
                var outcome = dispute with { DeliveryState = state };
                WriteWorkDispute(draft, saved, outcome, now, changeVersion: false);
                AddWorkDisputeAudit(draft, outcome, "TERMINATION_WORK_DETAILS_DELIVERY", "Зафиксирован результат отправки детализации.", now);
                await _db.SaveChangesAsync(receiptTimeout.Token);
                await lease.CommitAsync(receiptTimeout.Token);
                return Ok(new ContractTerminationWorkDisputeMutationDto(draft.Version, ToWorkDisputeDto(outcome)));
            }, receiptTimeout.Token);
            return receipt.Result is OkObjectResult ? receipt : reserved;
        }
        catch (OperationCanceledException) when (receiptTimeout.IsCancellationRequested) { return reserved; }
    }

    private async Task<ContractTerminationWorkDetailsDto?> BuildWorkDisputeLetterAsync(Contract contract, ContractTerminationProcess draft,
        SavedTerminationWork saved, TerminationWorkSource source, CancellationToken ct)
    {
        if (saved.Dispute is not { Action: "details", ResolvedAtUtc: null } dispute || _emailService is null
            || dispute.DeliveryState is not (null or ContractTerminationConfirmationRequest.Unavailable))
            return null;
        var financial = source.Financial;
        if (await ReadWorkDisputeCaseAsync(contract, draft, dispute.CaseId, financial.ClientId, financial.LegalEntityId, ct) is null)
            return null;
        var recipient = await ResolveConfirmationRecipientAsync(contract.Id, dispute.CaseId, ct);
        if (recipient is null) return null;
        var culture = CultureInfo.GetCultureInfo("ru-RU");
        var subject = $"Детализация оказанных услуг по договору № {contract.Number}";
        var body = new StringBuilder("Здравствуйте!\n\n")
            .Append("Направляем расчёт работ на ").Append(source.Date.ToString("dd.MM.yyyy", culture)).AppendLine(".").AppendLine();
        foreach (var line in saved.Result.Lines)
            body.Append("• ").Append(line.Description).Append(" — ").Append(line.Amount.ToString("N2", culture)).AppendLine(" ₽");
        body.Append("\nСтоимость работ: ").Append(saved.Result.WorkTotal.ToString("N2", culture)).AppendLine(" ₽.")
            .Append("Оплачено с учётом возвратов и зачётов: ").Append(saved.Result.PaidTotal.ToString("N2", culture)).AppendLine(" ₽.")
            .AppendLine("\nПросим письменно подтвердить расчёт или указать позиции, с которыми вы не согласны.");
        var text = body.ToString();
        var version = HashTerminationWork(new
        {
            Action = "work-dispute-email",
            draft.Id,
            draft.Version,
            DisputeId = dispute.Id,
            recipient.Email,
            subject,
            text,
            source.Fingerprint
        });
        return new(recipient.Email, subject, text, TerminationWorkProtector().Protect(version));
    }
}
