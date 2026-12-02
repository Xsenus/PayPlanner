using System.Globalization;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;

namespace PayPlanner.Api.Services.Clients;

internal static class TerminationRefundOrders
{
    public static async Task<ContractTerminationRefundOrder> CreateAsync(PaymentContext db, ContractTerminationRefund refund,
        int contractId, DateTime now, CancellationToken ct)
    {
        var source = refund.RefundTask;
        var due = await WorkingDayDeadline.CalculateAsync(db, refund.RequestedAtUtc, source.AssigneeUserId!.Value, days: 1, ct);
        var amount = (refund.AmountMinor / 100m).ToString("N2", CultureInfo.GetCultureInfo("ru-RU"));
        return new ContractTerminationRefundOrder
        {
            ProcessId = refund.ProcessId,
            Task = new TaskJournalItem
            {
                Title = $"Подготовить платёжное поручение на возврат. {source.ObjectName}",
                ObjectName = source.ObjectName,
                Description = $"""
                    Используйте подтверждённые реквизиты из документа № {refund.DetailsDocumentId} по делу № {source.ClientCaseId}.
                    Сумма возврата: {amount} ₽.
                    Назначение платежа: {refund.Purpose}
                    После подготовки внесите номер и дату поручения в раздел возврата в карточке договора /contracts/{contractId}.
                    """,
                ClientId = source.ClientId,
                LegalEntityId = source.LegalEntityId,
                ClientCaseId = source.ClientCaseId,
                ClientBillingClassification = TaskClientBillingClassification.Internal,
                BillingDecisionAt = now,
                AuthorUserId = source.AuthorUserId,
                AuthorName = source.AuthorName,
                AssigneeUserId = source.AssigneeUserId,
                AssigneeName = source.AssigneeName,
                DueAt = due <= source.DueAt ? due : source.DueAt,
                Type = "control",
                ChannelsJson = """["inApp","max"]""",
                RemindersJson = """["atDue"]""",
                CreatedAt = now,
                UpdatedAt = now,
            },
        };
    }

    public static void FinishPreparation(TaskJournalItem task, string result, DateTime now)
    {
        task.Status = "done";
        task.Result = result;
        task.StatusTransitionToken = Guid.NewGuid().ToString("N");
        task.UpdatedAt = now;
    }
}
