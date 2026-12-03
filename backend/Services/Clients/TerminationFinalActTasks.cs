using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services.Invoices;

namespace PayPlanner.Api.Services.Clients;

public static partial class TerminationFinalActTasks
{
    public const string SignatureReminderPrefix = "termination-final-act-signature-";
    internal static IReadOnlyList<int> SignatureReminderDays { get; } = [3, 5, 7];
    private const int SignatureWorkingDays = 5;
    private const int BatchSize = 25;
    private const string AwaitingSignature = "Итоговый акт передан почтовому серверу. Получите подпись клиента и приложите подписанный экземпляр в карточке договора.";
    private const string ReadyToSend = "Расчёты по договору завершены. Передайте итоговый акт клиенту из карточки договора.";

    private sealed class FollowUp
    {
        public Guid ProcessId { get; init; }
        public int TaskId { get; init; }
        public int CompanyId { get; init; }
        public Guid ReconciliationVersionId { get; init; }
        public bool Ready { get; init; }
    }

    internal sealed class SignatureReminder
    {
        public int TaskId { get; init; }
        public DateTime SentAt { get; init; }
    }

    private sealed class PendingTask
    {
        public Guid ProcessId { get; init; }
        public int TaskId { get; init; }
        public int ContractId { get; init; }
        public int AssigneeId { get; init; }
        public DateTime? SentAt { get; init; }
        public DateTime ClosedAt { get; init; }
    }

    private static IQueryable<FollowUp> Linked(PaymentContext db)
    {
        var closed = db.ContractTerminationProcesses.Where(process => process.CompletedAtUtc.HasValue
            && db.Contracts.Any(contract => contract.Id == process.ContractId && contract.TerminationDate.HasValue
                && (contract.Status == ContractStatus.Terminated || contract.Status == ContractStatus.Cancelled)));
        var credits = db.ContractTerminationBalanceCredits.Where(credit => credit.FollowUpTaskId.HasValue)
            .Select(credit => new
            {
                credit.ProcessId,
                TaskId = credit.FollowUpTaskId!.Value,
                credit.CompanyId,
                credit.ReconciliationVersionId,
                Ready = credit.BalanceTransactionId.HasValue && closed.Any(process => process.Id == credit.ProcessId)
                    && !db.ContractTerminationRefunds.Any(refund => refund.ProcessId == credit.ProcessId && refund.DebitOperationId == null),
            });
        var refunds = db.ContractTerminationRefunds.Where(refund => refund.FollowUpTaskId.HasValue
                && !db.ContractTerminationBalanceCredits.Any(credit => credit.ProcessId == refund.ProcessId))
            .Select(refund => new
            {
                refund.ProcessId,
                TaskId = refund.FollowUpTaskId!.Value,
                refund.CompanyId,
                refund.ReconciliationVersionId,
                Ready = refund.DebitOperationId.HasValue && closed.Any(process => process.Id == refund.ProcessId),
            });
        return credits.Concat(refunds).Select(item => new FollowUp
        {
            ProcessId = item.ProcessId,
            TaskId = item.TaskId,
            CompanyId = item.CompanyId,
            ReconciliationVersionId = item.ReconciliationVersionId,
            Ready = item.Ready,
        });
    }

    private static IQueryable<FollowUp> HoldSendReminders(PaymentContext db)
        => Linked(db).Where(item => !item.Ready
            || !db.ContractTerminationProcesses.Any(process => process.Id == item.ProcessId && process.FinalActSendDueAtUtc.HasValue)
            || db.ContractTerminationFinalActSignatures.Any(signed => signed.ProcessId == item.ProcessId)
            || db.ContractTerminationFinalActDeliveries.Any(delivery => delivery.ProcessId == item.ProcessId
                && delivery.State == ContractTerminationReconciliationEmail.Sent));

    internal static Task<HashSet<int>> ReadHeldTaskIdsAsync(PaymentContext db, int[] ids, CancellationToken ct)
        => HoldSendReminders(db).Where(item => ids.Contains(item.TaskId)).Select(item => item.TaskId).ToHashSetAsync(ct);

    internal static Task<bool> IsSendReminderHeldAsync(PaymentContext db, int taskId, CancellationToken ct)
        => HoldSendReminders(db).AnyAsync(item => item.TaskId == taskId, ct);

    private static IQueryable<ContractTerminationFinalActDelivery> Awaiting(PaymentContext db)
        => db.ContractTerminationFinalActDeliveries.Where(delivery => delivery.State == ContractTerminationReconciliationEmail.Sent
            && delivery.CheckedAtUtc.HasValue
            && !db.ContractTerminationFinalActSignatures.Any(signed => signed.ProcessId == delivery.ProcessId));

    internal static IQueryable<SignatureReminder> ScheduledReminders(PaymentContext db)
        => from item in Linked(db)
           where item.Ready
           join delivery in Awaiting(db).Where(row => row.SignatureDueAtUtc.HasValue) on item.ProcessId equals delivery.ProcessId
           select new SignatureReminder { TaskId = item.TaskId, SentAt = delivery.CheckedAtUtc!.Value };

    internal static int? ReadSignatureReminderDays(string key)
        => key switch
        {
            SignatureReminderPrefix + "3d" => 3,
            SignatureReminderPrefix + "5d" => 5,
            SignatureReminderPrefix + "7d" => 7,
            _ => null,
        };

    internal static string? ReadReminderKey(int taskId, string eventKey)
    {
        var prefix = FormattableString.Invariant($"task:{taskId}:reminder:");
        if (!eventKey.StartsWith(prefix, StringComparison.Ordinal)) return null;
        var reminder = eventKey[prefix.Length..];
        var separator = reminder.IndexOf(':');
        return separator < 0 ? reminder : reminder[..separator];
    }

    public static async Task<bool> CanNotifySignatureAsync(PaymentContext db, int taskId, int assigneeId,
        int days, DateTime now, CancellationToken ct)
    {
        if (!SignatureReminderDays.Contains(days)) return false;
        var sentBefore = now.AddDays(-days);
        var companyId = await (from item in Linked(db)
                               where item.TaskId == taskId && item.Ready
                               join delivery in Awaiting(db).Where(row => row.SignatureDueAtUtc.HasValue && row.CheckedAtUtc <= sentBefore)
                                   on item.ProcessId equals delivery.ProcessId
                               join task in db.TaskJournalItems on item.TaskId equals task.Id
                               where task.AssigneeUserId == assigneeId && task.Status != "done" && task.Status != "cancelled"
                               select (int?)item.CompanyId).SingleOrDefaultAsync(ct);
        return companyId is int company && await TerminationRefundPolicy.Accountants(db, company).AnyAsync(user => user.Id == assigneeId, ct);
    }

    public static async Task<(bool Changed, int LastTaskId)> SyncAsync(PaymentContext db, DateTime now, int lastTaskId, CancellationToken ct)
    {
        var pending = Pending(db);
        var batch = await pending.Where(item => item.TaskId > lastTaskId).OrderBy(item => item.TaskId)
            .Take(BatchSize).ToArrayAsync(ct);
        var changed = false;
        foreach (var item in batch)
        {
            var result = await FinancialSourceLease.RunAsync<bool>(db, async lease =>
            {
                await lease.AcquireTerminationDeliveryAsync(item.ContractId, null, ct);
                await lease.AcquireTerminationWorkTasksAsync([item.TaskId], ct);
                var state = await pending.SingleOrDefaultAsync(source => source.ProcessId == item.ProcessId
                    && source.TaskId == item.TaskId, ct);
                if (state is null)
                {
                    await lease.CommitAsync(ct);
                    return new OkObjectResult(false);
                }
                var signing = state.SentAt.HasValue;
                var start = state.SentAt ?? await ReadSettlementTimeAsync(db, state.ProcessId, state.ClosedAt, ct);
                var due = await WorkingDayDeadline.CalculateAsync(db, start, state.AssigneeId,
                    signing ? SignatureWorkingDays : 1, ct);
                if (!await ApplyTaskPhaseAsync(db, state, due, now, ct)) return new ConflictResult();
                db.ObjectAuditEvents.Add(new ObjectAuditEvent
                {
                    ObjectType = "contract",
                    ObjectId = item.ContractId,
                    Action = signing ? "TERM_FINAL_ACT_SIGNATURE_WAITING" : "TERM_FINAL_ACT_SEND_ACTIVATED",
                    Description = signing ? "После отправки итогового акта начат контроль получения подписанного экземпляра."
                        : "После завершения расчётов установлен срок отправки итогового акта.",
                    ActorUserName = "Система",
                    CreatedAt = now,
                    MetadataJson = JsonSerializer.Serialize(new { item.ProcessId, item.TaskId, DueAtUtc = due }),
                });
                await db.SaveChangesAsync(ct);
                await lease.CommitAsync(ct);
                return new OkObjectResult(true);
            }, ct);
            changed |= result.Result is OkObjectResult { Value: true };
        }
        return (changed, batch.Length == BatchSize ? batch[^1].TaskId : 0);
    }

    private static IQueryable<PendingTask> Pending(PaymentContext db)
        => from item in Linked(db)
           where item.Ready && !db.ContractTerminationFinalActSignatures.Any(signed => signed.ProcessId == item.ProcessId)
           join process in db.ContractTerminationProcesses on item.ProcessId equals process.Id
           join task in db.TaskJournalItems on item.TaskId equals task.Id
           join sent in db.ContractTerminationFinalActDeliveries.Where(delivery => delivery.State == ContractTerminationReconciliationEmail.Sent)
               on item.ProcessId equals sent.ProcessId into deliveries
           from sent in deliveries.DefaultIfEmpty()
           where task.AssigneeUserId.HasValue && task.Status != "cancelled"
               && (sent != null ? sent.CheckedAtUtc.HasValue && sent.SignatureDueAtUtc == null
                   : process.FinalActSendDueAtUtc == null && task.Status != "done")
           select new PendingTask
           {
               ProcessId = item.ProcessId,
               TaskId = item.TaskId,
               ContractId = process.ContractId,
               AssigneeId = task.AssigneeUserId!.Value,
               SentAt = sent.CheckedAtUtc,
               ClosedAt = process.CompletedAtUtc!.Value,
           };

    private static async Task<DateTime> ReadSettlementTimeAsync(PaymentContext db, Guid processId, DateTime closed, CancellationToken ct)
    {
        var confirmed = await db.ContractTerminationRefunds.Where(refund => refund.ProcessId == processId)
            .Select(refund => refund.ConfirmedAtUtc).SingleOrDefaultAsync(ct);
        var posted = await db.ContractTerminationBalanceCredits.Where(credit => credit.ProcessId == processId && credit.BalanceTransactionId.HasValue)
            .Select(credit => (DateTime?)credit.BalanceTransaction!.CreatedAt).SingleOrDefaultAsync(ct);
        return new[] { closed, confirmed ?? closed, posted ?? closed }.Max();
    }

    private static async Task<bool> ApplyTaskPhaseAsync(PaymentContext db, PendingTask state, DateTime due, DateTime now, CancellationToken ct)
    {
        var tasks = db.TaskJournalItems.Where(task => task.Id == state.TaskId && task.AssigneeUserId == state.AssigneeId && task.Status != "cancelled");
        var token = Guid.NewGuid().ToString("N");
        if (state.SentAt.HasValue)
        {
            var updated = await tasks.ExecuteUpdateAsync(set => set.SetProperty(task => task.Title, "Получить подписанный итоговый акт сверки")
                .SetProperty(task => task.Description, AwaitingSignature).SetProperty(task => task.Result, (string?)null)
                .SetProperty(task => task.Status, "waiting").SetProperty(task => task.DueAt, due)
                .SetProperty(task => task.RemindersJson, "[]").SetProperty(task => task.StatusTransitionToken, token)
                .SetProperty(task => task.OverdueEscalationCycleToken, task => task.DueAt != due ? token : task.OverdueEscalationCycleToken)
                .SetProperty(task => task.UpdatedAt, now), ct);
            if (updated != 1 || await Awaiting(db).Where(delivery => delivery.ProcessId == state.ProcessId && delivery.SignatureDueAtUtc == null)
                    .ExecuteUpdateAsync(set => set.SetProperty(delivery => delivery.SignatureDueAtUtc, due), ct) != 1)
                return false;
            await CompleteSendEscalationAsync(db, state.ProcessId, "Отправка итогового акта подтверждена почтовым сервером.", now, ct);
            return true;
        }
        var activated = await tasks.Where(task => task.Status != "done").ExecuteUpdateAsync(set => set
            .SetProperty(task => task.Description, task => task.Status == "waiting" ? ReadyToSend : task.Description)
            .SetProperty(task => task.RemindersJson, task => task.Status == "waiting" ? """["atDue"]""" : task.RemindersJson)
            .SetProperty(task => task.Status, task => task.Status == "waiting" ? "new" : task.Status)
            .SetProperty(task => task.DueAt, due).SetProperty(task => task.StatusTransitionToken, token)
            .SetProperty(task => task.OverdueEscalationCycleToken, task => task.DueAt != due ? token : task.OverdueEscalationCycleToken)
            .SetProperty(task => task.UpdatedAt, now), ct);
        return activated == 1 && await db.ContractTerminationProcesses.Where(process => process.Id == state.ProcessId
                && process.CompletedAtUtc.HasValue && process.FinalActSendDueAtUtc == null)
            .ExecuteUpdateAsync(set => set.SetProperty(process => process.FinalActSendDueAtUtc, due), ct) == 1;
    }
}
