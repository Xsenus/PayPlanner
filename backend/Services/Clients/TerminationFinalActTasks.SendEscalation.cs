using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services.Invoices;

namespace PayPlanner.Api.Services.Clients;

public static partial class TerminationFinalActTasks
{
    public const string SendRepeatReminder = "termination-final-act-send-3d";
    public const string SendEscalationReminder = "termination-final-act-send-escalated";
    private const int SendRepeatAfterDays = 3;
    private const int SendEscalateAfterDays = 7;

    private sealed class PendingSend
    {
        public Guid ProcessId { get; init; }
        public Guid VersionId { get; init; }
        public int CompanyId { get; init; }
        public int ContractId { get; init; }
        public int SendTaskId { get; init; }
        public int AssigneeId { get; init; }
        public DateTime Deadline { get; init; }
        public bool TaskOpen { get; init; }
    }

    private static IQueryable<PendingSend> OpenSend(PaymentContext db)
        => from item in Linked(db)
           where item.Ready && !db.ContractTerminationFinalActSignatures.Any(signed => signed.ProcessId == item.ProcessId)
               && !db.ContractTerminationFinalActDeliveries.Any(delivery => delivery.ProcessId == item.ProcessId
                   && delivery.State == ContractTerminationReconciliationEmail.Sent)
           join process in db.ContractTerminationProcesses.Where(item => item.FinalActSendDueAtUtc.HasValue) on item.ProcessId equals process.Id
           join task in db.TaskJournalItems.Where(item => item.Status != "cancelled" && item.AssigneeUserId.HasValue) on item.TaskId equals task.Id
           select new PendingSend
           {
               ProcessId = item.ProcessId,
               VersionId = item.ReconciliationVersionId,
               CompanyId = item.CompanyId,
               ContractId = process.ContractId,
               SendTaskId = item.TaskId,
               AssigneeId = task.AssigneeUserId!.Value,
               Deadline = task.DueAt,
               TaskOpen = task.Status != "done",
           };

    internal static bool IsSendControlReminder(string key) => key is SendRepeatReminder or SendEscalationReminder;

    internal static string? ReadSendControlReminder(string eventKey)
    {
        if (!eventKey.Contains(":reminder:termination-final-act-send-", StringComparison.Ordinal)) return null;
        var parts = eventKey.Split(':');
        return parts is ["task", _, "reminder", var reminder, _] && IsSendControlReminder(reminder) ? reminder : null;
    }

    internal static Task<HashSet<int>> ReadOverdueSendTaskIdsAsync(PaymentContext db, int[] ids, DateTime now, CancellationToken ct)
    {
        var dueBefore = now.AddDays(-SendRepeatAfterDays);
        return OpenSend(db).Where(item => item.TaskOpen && ids.Contains(item.SendTaskId) && item.Deadline <= dueBefore)
            .Select(item => item.SendTaskId).ToHashSetAsync(ct);
    }

    public static async Task<bool> CanNotifySendControlAsync(PaymentContext db, int taskId, int userId, string reminder,
        string eventKey, DateTime now, CancellationToken ct)
    {
        if (reminder == SendRepeatReminder)
        {
            var dueBefore = now.AddDays(-SendRepeatAfterDays);
            var send = await OpenSend(db).SingleOrDefaultAsync(item => item.SendTaskId == taskId && item.TaskOpen
                && item.AssigneeId == userId && item.Deadline <= dueBefore, ct);
            return send is not null && MatchesSendControlEvent(taskId, reminder, send.Deadline, eventKey)
                && await TerminationRefundPolicy.Accountants(db, send.CompanyId).AnyAsync(user => user.Id == userId, ct);
        }
        if (reminder != SendEscalationReminder) return false;
        var overdueBefore = now.AddDays(-SendEscalateAfterDays);
        var control = await (from item in OpenSend(db)
                             where item.Deadline <= overdueBefore
                             join escalation in db.ContractTerminationFinalActSendEscalations on item.ProcessId equals escalation.ProcessId
                             where escalation.ReviewTaskId == taskId && escalation.SendTaskId == item.SendTaskId
                                 && escalation.ReviewTask.AssigneeUserId == userId
                                 && escalation.ReviewTask.Status != "done" && escalation.ReviewTask.Status != "cancelled"
                                 && escalation.ReviewTask.DueAt <= now
                             select new { item.VersionId, item.AssigneeId, escalation.ReviewTask.DueAt }).SingleOrDefaultAsync(ct);
        return control is not null && MatchesSendControlEvent(taskId, reminder, control.DueAt, eventKey)
            && await TerminationReconciliationSignatureTasks.CanReceiveSettlementEscalationAsync(
                db, control.VersionId, control.AssigneeId, userId, ct);
    }

    private static bool MatchesSendControlEvent(int taskId, string reminder, DateTime due, string eventKey)
        => eventKey == FormattableString.Invariant($"task:{taskId}:reminder:{reminder}:{due:yyyyMMddHHmmss}");

    public static async Task<(bool Changed, int LastTaskId)> SyncSendEscalationsAsync(PaymentContext db, DateTime now, int lastTaskId, CancellationToken ct)
    {
        var overdueBefore = now.AddDays(-SendEscalateAfterDays);
        var open = OpenSend(db);
        var newControls = open.Where(item => item.Deadline <= overdueBefore
                && !db.ContractTerminationFinalActSendEscalations.Any(control => control.ProcessId == item.ProcessId))
            .Select(item => new { item.ProcessId, item.SendTaskId, item.ContractId });
        var endedControls = from control in db.ContractTerminationFinalActSendEscalations
                            where control.ReviewTask.Status != "done" && control.ReviewTask.Status != "cancelled"
                                && !open.Any(item => item.ProcessId == control.ProcessId && item.SendTaskId == control.SendTaskId)
                            join process in db.ContractTerminationProcesses on control.ProcessId equals process.Id
                            select new { control.ProcessId, control.SendTaskId, process.ContractId };
        var batch = await newControls.Concat(endedControls).Where(item => item.SendTaskId > lastTaskId).OrderBy(item => item.SendTaskId)
            .Take(BatchSize).ToArrayAsync(ct);
        var changed = false;
        foreach (var item in batch)
        {
            var result = await FinancialSourceLease.RunAsync<bool>(db, async lease =>
            {
                await lease.AcquireTerminationDeliveryAsync(item.ContractId, null, ct);
                await lease.AcquireTerminationWorkTasksAsync([item.SendTaskId], ct);
                var send = await open.SingleOrDefaultAsync(candidate => candidate.ProcessId == item.ProcessId
                    && candidate.SendTaskId == item.SendTaskId, ct);
                var updated = send is null
                    ? await EndSendEscalationAsync(db, item.ProcessId, now, ct)
                    : send.Deadline <= overdueBefore && await CreateSendEscalationAsync(db, send, now, ct);
                await lease.CommitAsync(ct);
                return new OkObjectResult(updated);
            }, ct);
            changed |= result.Result is OkObjectResult { Value: true };
        }
        return (changed, batch.Length == BatchSize ? batch[^1].SendTaskId : 0);
    }

    private static async Task<bool> CreateSendEscalationAsync(PaymentContext db, PendingSend send, DateTime now, CancellationToken ct)
    {
        if (await db.ContractTerminationFinalActSendEscalations.AnyAsync(item => item.ProcessId == send.ProcessId, ct)) return false;
        var task = await TerminationReconciliationSignatureTasks.CreateFinalActSendEscalationAsync(db, send.VersionId, send.AssigneeId, now, ct);
        if (task is null) return false;
        var escalation = new ContractTerminationFinalActSendEscalation { ProcessId = send.ProcessId, SendTaskId = send.SendTaskId, ReviewTask = task };
        db.ContractTerminationFinalActSendEscalations.Add(escalation);
        await db.SaveChangesAsync(ct);
        db.ObjectAuditEvents.Add(new ObjectAuditEvent
        {
            ObjectType = "contract",
            ObjectId = send.ContractId,
            Action = "TERM_FINAL_ACT_SEND_ESCALATED",
            Description = "Просрочка отправки итогового акта передана на контроль. Есть риск претензий клиента.",
            ActorUserName = "Система",
            CreatedAt = now,
            MetadataJson = JsonSerializer.Serialize(new { send.ProcessId, send.SendTaskId, escalation.ReviewTaskId, task.AssigneeUserId }),
        });
        await db.SaveChangesAsync(ct);
        return true;
    }

    private static async Task<bool> EndSendEscalationAsync(PaymentContext db, Guid processId, DateTime now, CancellationToken ct)
    {
        if (await db.ContractTerminationFinalActSignatures.AnyAsync(signed => signed.ProcessId == processId, ct))
            return await CompleteSendEscalationAsync(db, processId, "Приложен подписанный итоговый акт сверки.", now, ct) > 0;
        if (await db.ContractTerminationFinalActDeliveries.AnyAsync(delivery => delivery.ProcessId == processId
                && delivery.State == ContractTerminationReconciliationEmail.Sent, ct))
            return await CompleteSendEscalationAsync(db, processId, "Отправка итогового акта подтверждена почтовым сервером.", now, ct) > 0;
        return await SetSendEscalationOutcomeAsync(db, processId, "cancelled", "Задача отправки итогового акта снята с контроля.", now, ct) > 0;
    }

    internal static Task<int> CompleteSendEscalationAsync(PaymentContext db, Guid processId, string result, DateTime now, CancellationToken ct)
        => SetSendEscalationOutcomeAsync(db, processId, "done", result, now, ct);

    private static Task<int> SetSendEscalationOutcomeAsync(PaymentContext db, Guid processId, string status, string result, DateTime now, CancellationToken ct)
    {
        var token = Guid.NewGuid().ToString("N");
        return db.TaskJournalItems.Where(task => task.Status != "done" && task.Status != "cancelled"
                && db.ContractTerminationFinalActSendEscalations.Any(control => control.ProcessId == processId && control.ReviewTaskId == task.Id))
            .ExecuteUpdateAsync(set => set.SetProperty(task => task.Status, status)
                .SetProperty(task => task.Result, result).SetProperty(task => task.StatusTransitionToken, token)
                .SetProperty(task => task.UpdatedAt, now), ct);
    }
}
