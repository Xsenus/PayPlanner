using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Banking;
using PayPlanner.Api.Services.Clients;
using PayPlanner.Api.Services.Invoices;

namespace PayPlanner.Api.Controllers;

public partial class ContractsController
{
    [HttpPost("{id:int}/termination-refund/payment-order")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<ActionResult<ContractTerminationRefundOrderDto>> RecordTerminationRefundPaymentOrder(int id,
        [FromBody] RecordTerminationRefundOrder request, CancellationToken ct)
    {
        if (!ModelState.IsValid) return ValidationProblem(ModelState);
        if (User.GetUserId() is not int actor || actor <= 0) return Unauthorized();
        if (await CheckTerminationWriteAccessAsync(id, ct) is { } denied) return denied;
        var number = Normalize(request.Number);
        if (number is null || number.Length > 32 || number.Any(char.IsControl) || request.OrderDate == default)
            return BadRequest(new { message = "Укажите номер и дату платёжного поручения." });

        return await FinancialSourceLease.RunAsync<ContractTerminationRefundOrderDto>(_db, async lease =>
        {
            await lease.AcquireTerminationDeliveryAsync(id, null, ct);
            var candidate = await ScopedTerminationRefunds(id).AsNoTracking()
                .Where(refund => refund.PaymentOrder!.TaskId == request.TaskId)
                .Select(refund => new { refund.ProcessId, refund.RefundTaskId, refund.DetailsDocumentId, refund.ClosingDocumentId })
                .SingleOrDefaultAsync(ct);
            if (candidate is null) return NotFound();
            var details = await ReadTerminationEvidenceAsync(id, candidate.DetailsDocumentId, ct);
            if (details is null) return Forbid();
            var proof = await ReadTerminationEvidenceAsync(id, candidate.ClosingDocumentId, ct);
            if (proof is null) return Forbid();
            await lease.AcquireTerminationEvidenceAsync([details.CaseId, proof.CaseId], [details.Id, proof.Id], ct);
            // The statement import updates the refund task before the refund row, then closes preparation.
            await lease.AcquireTerminationWorkTasksAsync([candidate.RefundTaskId], ct);
            await lease.AcquireTerminationRefundAsync(candidate.ProcessId, ct);
            await lease.AcquireTerminationWorkTasksAsync([request.TaskId], ct);

            if (await CheckTerminationWriteAccessAsync(id, ct) is { } blocked) return blocked;
            var refund = await ScopedTerminationRefunds(id).Include(item => item.RefundTask)
                .Include(item => item.PaymentOrder).ThenInclude(order => order!.Task)
                .SingleAsync(item => item.ProcessId == candidate.ProcessId, ct);
            var money = await ResolveTerminationReconciliationAccessAsync(ct);
            if (money is null || !await CanRecordTerminationRefundOrderAsync(refund, money, ct)) return Forbid();
            if (details.Version != refund.DetailsDocumentVersion || await ReadTerminationEvidenceAsync(id, details.Id, ct) != details)
                return Conflict(new { message = RefundDetailsRequired });
            if (proof.Version != refund.ClosingDocumentVersion || await ReadTerminationEvidenceAsync(id, proof.Id, ct) != proof)
                return Conflict(new { message = RefundProofChanged });
            var order = refund.PaymentOrder!;
            if (order.RecordedAtUtc.HasValue)
            {
                if (order.Number != number || order.OrderDate != request.OrderDate)
                    return Conflict(new { message = "Платёжное поручение уже зарегистрировано с другим номером или датой." });
                await lease.CommitAsync(ct);
                return Ok(DescribeRefundPaymentOrder(refund, canRecord: false));
            }
            if (!await TerminationRefundControl.Waiting(_db).AnyAsync(item => item.ProcessId == refund.ProcessId, ct))
                return Conflict(new { message = "Возврат уже подтверждён выпиской или снят с контроля." });
            var now = TerminationObjectionTimestamp();
            var zone = await CalendarTimeZoneHelper.ResolveUserTimeZoneAsync(_db, actor, ct);
            if (request.OrderDate > DateOnly.FromDateTime(CalendarTimeZoneHelper.ToUserLocal(now, zone)))
                return BadRequest(new { message = "Дата готового платёжного поручения не может быть будущей." });

            order.Number = number;
            order.OrderDate = request.OrderDate;
            order.RecordedAtUtc = now;
            order.RecordedByUserId = actor;
            TerminationRefundOrders.FinishPreparation(order.Task, $"Зарегистрировано платёжное поручение № {number} от {request.OrderDate:dd.MM.yyyy}.", now);
            if (order.EscalationTaskId is int managerTaskId)
                await TerminationRefundControl.CompleteOrderEscalationAsync(_db, managerTaskId, now, ct);
            _db.ObjectAuditEvents.Add(new ObjectAuditEvent
            {
                ObjectType = "contract",
                ObjectId = id,
                Action = "TERM_REFUND_ORDER_RECORDED",
                Description = "Зарегистрировано платёжное поручение на возврат.",
                ActorUserId = actor,
                ActorUserName = User.GetDisplayName(),
                CreatedAt = now,
                MetadataJson = JsonSerializer.Serialize(new { order.ProcessId, order.TaskId, order.Number, order.OrderDate }),
            });
            await _db.SaveChangesAsync(ct);
            await lease.CommitAsync(ct);
            return Ok(DescribeRefundPaymentOrder(refund, canRecord: false));
        }, ct);
    }

    private async Task<bool> CanRecordTerminationRefundOrderAsync(ContractTerminationRefund refund,
        BankStatementImportAccessContext money, CancellationToken ct)
        => User.GetUserId() is int actor && refund.RefundTask.AssigneeUserId is int assignee
            && (actor == assignee || money.Visibility.IsAdmin) && money.AllowedCompanyIds.Contains(refund.CompanyId)
            && await TerminationRefundPolicy.Accountants(_db, refund.CompanyId).AnyAsync(user => user.Id == actor, ct);

    private static ContractTerminationRefundOrderDto? DescribeRefundPaymentOrder(ContractTerminationRefund refund, bool canRecord)
        => refund.PaymentOrder is { } order
            ? new(order.TaskId, order.Task.DueAt, order.Number, order.OrderDate, canRecord)
            : null;
}
