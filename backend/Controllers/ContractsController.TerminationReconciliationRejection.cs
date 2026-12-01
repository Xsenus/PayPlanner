using System.Text.Json;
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
    [HttpGet("{id:int}/termination-reconciliation/versions/{versionId:guid}/objection/rejection")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<ActionResult<ContractTerminationReconciliationRejectionDto>> GetTerminationReconciliationObjectionRejection(
        int id, Guid versionId, [FromQuery] Guid draftId, CancellationToken ct)
    {
        if (!ModelState.IsValid) return ValidationProblem(ModelState);
        var (scope, error) = await ScopeTerminationReconciliationVersionsAsync(id, draftId, ct);
        if (error is not null) return error;
        var rejection = await scope!.Where(item => item.Id == versionId)
            .Select(item => item.Objection!.Rejection).SingleOrDefaultAsync(ct);
        return rejection is null ? NotFound() : Ok(MapTerminationRejection(rejection));
    }

    [HttpPost("{id:int}/termination-reconciliation/versions/{versionId:guid}/objection/rejection")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<ActionResult<ContractTerminationReconciliationRejectionDto>> RejectTerminationReconciliationObjection(
        int id, Guid versionId, [FromBody] RejectContractTerminationReconciliationObjectionRequest request, CancellationToken ct)
    {
        if (!ModelState.IsValid) return ValidationProblem(ModelState);
        var reason = request.Reason?.ReplaceLineEndings("\n").Trim();
        if (reason is not { Length: > 0 and <= 2000 })
            return BadRequest(new { message = "Укажите письменное обоснование отказа, до 2000 символов." });
        if (User.GetUserId() is not int actorId || actorId <= 0) return Unauthorized();
        if (await CheckTerminationWriteAccessAsync(id, ct) is { } denied) return denied;

        return await FinancialSourceLease.RunAsync<ContractTerminationReconciliationRejectionDto>(_db, async lease =>
        {
            await lease.AcquireTerminationDeliveryAsync(id, null, ct);
            if (await ReadTerminationSignatureCaseAccessAsync(write: true, ct) is null) return Forbid();
            var (target, error) = await ReadTerminationObjectionTargetAsync(id, request.DraftId, request.DraftVersion, versionId, ct);
            if (target is null) return error ?? NotFound();
            var objection = await _db.ContractTerminationReconciliationObjections.Include(item => item.Rejection)
                .SingleOrDefaultAsync(item => item.VersionId == versionId, ct);
            if (objection is null) return NotFound();
            if (objection.ResolvedAtUtc.HasValue)
                return Conflict(new { message = "Разногласия по этой версии уже урегулированы." });
            if (objection.Rejection is { } existing)
            {
                if (existing.Reason != reason)
                    return Conflict(new { message = "По этой версии уже сохранено письменное обоснование отказа." });
                await lease.CommitAsync(ct);
                return Ok(MapTerminationRejection(existing));
            }

            var details = await _db.ContractTerminationReconciliationVersions.AsNoTracking().Where(version => version.Id == versionId)
                .Join(_db.Contracts.AsNoTracking(), version => version.Process.ContractId, contract => contract.Id,
                    (version, contract) => new { contract.Number, contract.Date, version.PeriodFrom, version.PeriodTo }).SingleAsync(ct);
            var number = details.Number.ReplaceLineEndings(" ").Trim();
            var agreementDate = FormattableString.Invariant($"{details.Date:dd.MM.yyyy}");
            var agreement = number.Length == 0 ? $"договору от {agreementDate}" : $"договору №{number} от {agreementDate}";
            var decision = new ContractTerminationReconciliationRejection
            {
                VersionId = versionId,
                Reason = reason,
                Subject = "Ответ на разногласия по акту сверки",
                Body = FormattableString.Invariant($"""
                    Добрый день!

                    Рассмотрели ваши замечания к акту сверки по {agreement} за период с {details.PeriodFrom:dd.MM.yyyy} по {details.PeriodTo:dd.MM.yyyy}. По результатам проверки оставляем расчёт по этому акту без изменений.

                    {reason}

                    Если у вас есть документы, которые могут повлиять на расчёт, пришлите их, пожалуйста, для повторной сверки.
                    """),
                RecordedAtUtc = TerminationObjectionTimestamp(),
                RecordedByUserId = actorId,
            };
            _db.ContractTerminationReconciliationRejections.Add(decision);
            _db.ObjectAuditEvents.Add(new ObjectAuditEvent
            {
                ObjectType = "contract",
                ObjectId = id,
                Action = "TERMINATION_ACT_DISPUTE_REJECTED",
                Description = "Сохранено письменное обоснование отказа по разногласиям к акту сверки.",
                ActorUserId = actorId,
                ActorUserName = User.GetDisplayName(),
                CreatedAt = decision.RecordedAtUtc,
                MetadataJson = JsonSerializer.Serialize(new { request.DraftId, VersionId = versionId }),
            });
            await _db.SaveChangesAsync(ct);
            await lease.CommitAsync(ct);
            return Ok(MapTerminationRejection(decision));
        }, ct);
    }

    private static ContractTerminationReconciliationRejectionDto MapTerminationRejection(ContractTerminationReconciliationRejection rejection)
        => new(rejection.Subject, rejection.Body, DateTime.SpecifyKind(rejection.RecordedAtUtc, DateTimeKind.Utc));
}
