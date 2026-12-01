using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services.Invoices;

namespace PayPlanner.Api.Services.Clients;

public static class TerminationRefundControl
{
    public const string RepeatReminder = "termination-refund-3d";
    public const string EscalationReminder = "termination-refund-escalated";
    internal const int RepeatAfterDays = 3;
    private const int EscalateAfterDays = 7;
    private const int BatchSize = 25;

    internal static IQueryable<ContractTerminationRefund> Waiting(PaymentContext db)
        => db.ContractTerminationRefunds.Where(refund => refund.DebitOperationId == null
            && refund.RefundTask.Status != "cancelled" && refund.RefundTask.AssigneeUserId.HasValue
            && db.ContractTerminationProcesses.Any(process => process.Id == refund.ProcessId
                && db.Contracts.Any(contract => contract.Id == process.ContractId && contract.Status != ContractStatus.Cancelled)));

    internal static bool IsManagedReminder(string key) => key is RepeatReminder or EscalationReminder;

    internal static string? ReadReminderKey(string eventKey)
    {
        if (!eventKey.Contains(":reminder:termination-refund-", StringComparison.Ordinal)) return null;
        var parts = eventKey.Split(':');
        return parts is ["task", _, "reminder", var key, _] && IsManagedReminder(key) ? key : null;
    }

    public static async Task<bool> CanNotifyAsync(PaymentContext db, int taskId, int userId, string reminder,
        string eventKey, DateTime now, CancellationToken ct)
    {
        var waiting = Waiting(db).AsNoTracking();
        if (reminder == RepeatReminder)
        {
            var dueBefore = now.AddDays(-RepeatAfterDays);
            var source = await waiting.Where(refund => refund.RefundTaskId == taskId && refund.RefundTask.AssigneeUserId == userId
                    && refund.RefundTask.Status != "done" && refund.RefundTask.DueAt <= dueBefore)
                .Select(refund => new { refund.CompanyId, refund.RefundTask.DueAt }).SingleOrDefaultAsync(ct);
            return source is not null && MatchesEvent(taskId, reminder, eventKey, source.DueAt)
                && await TerminationRefundPolicy.Accountants(db, source.CompanyId).AnyAsync(user => user.Id == userId, ct);
        }
        if (reminder != EscalationReminder) return false;
        var overdueBefore = now.AddDays(-EscalateAfterDays);
        var escalation = await waiting.Where(refund => refund.EscalationTaskId == taskId && refund.RefundTask.DueAt <= overdueBefore
                && refund.EscalationTask!.AssigneeUserId == userId && refund.EscalationTask.Status != "done"
                && refund.EscalationTask.Status != "cancelled" && refund.EscalationTask.DueAt <= now)
            .Select(refund => new { refund.ReconciliationVersionId, refund.RefundTask.AssigneeUserId, refund.EscalationTask!.DueAt })
            .SingleOrDefaultAsync(ct);
        return escalation is not null && MatchesEvent(taskId, reminder, eventKey, escalation.DueAt)
            && await TerminationReconciliationSignatureTasks.CanReceiveSettlementEscalationAsync(
                db, escalation.ReconciliationVersionId, escalation.AssigneeUserId!.Value, userId, ct);
    }

    private static bool MatchesEvent(int taskId, string reminder, string eventKey, DateTime dueAt)
        => eventKey == FormattableString.Invariant($"task:{taskId}:reminder:{reminder}:{dueAt:yyyyMMddHHmmss}");

    public static async Task<(bool Changed, int LastTaskId)> SyncAsync(PaymentContext db, DateTime now, int lastTaskId, CancellationToken ct)
    {
        var dueBefore = now.AddDays(-EscalateAfterDays);
        var waiting = Waiting(db);
        var candidates = db.ContractTerminationRefunds.AsNoTracking()
            .Where(refund => refund.RefundTaskId > lastTaskId)
            .Where(refund => (refund.EscalationTaskId == null
                ? refund.RefundTask.DueAt <= dueBefore && waiting.Any(active => active.ProcessId == refund.ProcessId)
                : refund.EscalationTask!.Status != "done" && refund.EscalationTask.Status != "cancelled"
                    && !waiting.Any(active => active.ProcessId == refund.ProcessId))
                || refund.PaymentOrder == null && waiting.Any(active => active.ProcessId == refund.ProcessId)
                || refund.PaymentOrder != null && refund.PaymentOrder.Task.Status != "done"
                    && refund.PaymentOrder.Task.Status != "cancelled" && !waiting.Any(active => active.ProcessId == refund.ProcessId));
        var batch = await (from refund in candidates
                           join process in db.ContractTerminationProcesses.AsNoTracking() on refund.ProcessId equals process.Id
                           orderby refund.RefundTaskId
                           select new { refund.ProcessId, refund.RefundTaskId, process.ContractId })
            .Take(BatchSize).ToArrayAsync(ct);
        var changed = false;
        foreach (var item in batch)
        {
            var result = await FinancialSourceLease.RunAsync<bool>(db, async lease =>
            {
                await lease.AcquireTerminationDeliveryAsync(item.ContractId, null, ct);
                await lease.AcquireTerminationWorkTasksAsync([item.RefundTaskId], ct);
                await lease.AcquireTerminationRefundAsync(item.ProcessId, ct);
                var refund = await db.ContractTerminationRefunds.AsNoTracking().Include(row => row.RefundTask)
                    .Include(row => row.PaymentOrder)
                    .SingleOrDefaultAsync(row => row.ProcessId == item.ProcessId, ct);
                var updated = false;
                if (refund is not null)
                {
                    if (!await waiting.AnyAsync(row => row.ProcessId == item.ProcessId, ct))
                    {
                        var confirmed = refund.DebitOperationId.HasValue;
                        updated = await CloseTasksAsync(db.TaskJournalItems.Where(task => task.Id == refund.EscalationTaskId
                                || refund.PaymentOrder != null && task.Id == refund.PaymentOrder.TaskId),
                            confirmed ? "done" : "cancelled", confirmed ? "Списание подтверждено банковской выпиской."
                                : "Задача возврата снята с контроля.", now, ct) > 0;
                    }
                    else if (refund.RefundTask.AssigneeUserId is int ownerId)
                    {
                        if (refund.PaymentOrder is null
                            && await TerminationRefundPolicy.Accountants(db, refund.CompanyId).AnyAsync(user => user.Id == ownerId, ct))
                        {
                            db.ContractTerminationRefundOrders.Add(
                                await TerminationRefundOrders.CreateAsync(db, refund, item.ContractId, now, ct));
                            await db.SaveChangesAsync(ct);
                            updated = true;
                        }
                        var control = refund.EscalationTaskId == null && refund.RefundTask.DueAt <= dueBefore
                            ? await TerminationReconciliationSignatureTasks.CreateRefundEscalationTaskAsync(
                                db, refund.ReconciliationVersionId, ownerId, now, ct)
                            : null;
                        if (control is not null)
                        {
                            db.TaskJournalItems.Add(control);
                            await db.SaveChangesAsync(ct);
                            updated = await waiting.Where(row => row.ProcessId == item.ProcessId && row.EscalationTaskId == null)
                                .ExecuteUpdateAsync(set => set.SetProperty(row => row.EscalationTaskId, control.Id), ct) == 1;
                            if (!updated) return new ConflictResult();
                            db.ObjectAuditEvents.Add(new ObjectAuditEvent
                            {
                                ObjectType = "contract",
                                ObjectId = item.ContractId,
                                Action = "TERM_REFUND_ESCALATED",
                                Description = "Просроченный возврат передан на контроль. Есть риск претензий клиента.",
                                ActorUserName = "Система",
                                CreatedAt = now,
                                MetadataJson = JsonSerializer.Serialize(new
                                {
                                    item.ProcessId,
                                    item.RefundTaskId,
                                    EscalationTaskId = control.Id,
                                    control.AssigneeUserId,
                                }),
                            });
                            await db.SaveChangesAsync(ct);
                        }
                    }
                }
                await lease.CommitAsync(ct);
                return new OkObjectResult(updated);
            }, ct);
            changed |= result.Result is OkObjectResult { Value: true };
        }
        return (changed, batch.Length == BatchSize ? batch[^1].RefundTaskId : 0);
    }

    internal static Task<int> CompleteAsync(PaymentContext db, Guid[] processes, DateTime now, CancellationToken ct)
        => CloseTasksAsync(db.TaskJournalItems.Where(task => db.ContractTerminationRefunds.Any(refund =>
                processes.Contains(refund.ProcessId) && (refund.EscalationTaskId == task.Id || refund.PaymentOrder!.TaskId == task.Id))),
            "done", "Списание подтверждено банковской выпиской.", now, ct);

    private static Task<int> CloseTasksAsync(IQueryable<TaskJournalItem> tasks, string status, string result,
        DateTime now, CancellationToken ct)
    {
        var token = Guid.NewGuid().ToString("N");
        return tasks.Where(task => task.Status != "done" && task.Status != "cancelled")
            .ExecuteUpdateAsync(set => set.SetProperty(task => task.Status, status)
                .SetProperty(task => task.Result, result).SetProperty(task => task.StatusTransitionToken, token)
                .SetProperty(task => task.UpdatedAt, now), ct);
    }
}
