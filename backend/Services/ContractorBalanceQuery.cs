using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Responses;

namespace PayPlanner.Api.Services;

internal static class ContractorBalanceQuery
{
    private const int Limit = 200;

    internal static async Task<ContractorBalanceDto> ReadAsync(
        PaymentContext db, int assigneeId, DateOnly? from, DateOnly? to, CancellationToken cancellationToken)
    {
        var query = db.TaskJournalItems.AsNoTracking()
            .Where(task => task.ContractorPaymentEnabled && task.AssigneeUserId == assigneeId
                && task.ContractorPaymentAmount.HasValue);

        // Both dates are calendar dates. A payment on result can have a date only on the expense.
        if (from.HasValue)
        {
            var start = from.Value.ToDateTime(TimeOnly.MinValue);
            query = query.Where(task => (task.ContractorPaymentDueDate ?? (DateTime?)task.ContractorPayment!.Date) >= start);
        }

        if (to.HasValue)
        {
            var end = to.Value.ToDateTime(TimeOnly.MaxValue);
            query = query.Where(task => (task.ContractorPaymentDueDate ?? (DateTime?)task.ContractorPayment!.Date) <= end);
        }

        var tasks = await query
            .Include(task => task.ContractorPayment)
                .ThenInclude(payment => payment!.PaymentSource)
            .Include(task => task.Client)
            .Include(task => task.LegalEntity)
            .Include(task => task.ClientCase)
            .OrderByDescending(task => task.ContractorPaymentDueDate ?? task.UpdatedAt ?? task.CreatedAt)
            .ThenByDescending(task => task.Id)
            .Take(Limit + 1)
            .ToListAsync(cancellationToken);

        // A legacy FK may be shared by two tasks or refer to a deleted payment.
        // Do not attribute it twice or expose another recipient's payment details.
        var rows = tasks.Take(Limit).ToArray();
        var ids = rows.Where(task => task.ContractorPaymentId.HasValue)
            .Select(task => task.ContractorPaymentId!.Value).Distinct().ToArray();
        var shared = ids.Length == 0 ? new HashSet<int>() : await db.TaskJournalItems.AsNoTracking()
            .Where(task => task.ContractorPaymentId.HasValue && ids.Contains(task.ContractorPaymentId.Value)
                && task.ContractorPaymentEnabled && task.AssigneeUserId.HasValue)
            .GroupBy(task => task.ContractorPaymentId!.Value)
            .Where(group => group.Count() > 1)
            .Select(group => group.Key)
            .ToHashSetAsync(cancellationToken);
        var items = rows
            .Where(task => task.ContractorPaymentId is not int id || (
                !shared.Contains(id) && task.ContractorPayment is
                {
                    Type: PaymentType.Expense,
                    DocumentKind: DocumentKind.Payment, InvoiceId: null
                } payment
                && (payment.SystemNotes?.Contains(TaskContractorPaymentLinks.Prefix, StringComparison.Ordinal) != true
                    || TaskContractorPaymentLinks.HasExactMarker(payment.SystemNotes, task.Id))))
            .Select(MapContractorBalanceItem)
            .Where(item => item is not null)
            .Cast<ContractorBalanceItemDto>()
            .ToList();

        return new ContractorBalanceDto
        {
            Truncated = tasks.Count > Limit,
            RequiresReview = items.Count < rows.Length,
            OwedToMe = items.Sum(item => item.OutstandingAmount),
            OwedByMe = 0m,
            PaidToMe = items.Sum(item => item.PaidAmount),
            PaidByMe = 0m,
            Queue = items
                .Where(item => item.OutstandingAmount > 0m && item.PaymentStatus != PaymentStatus.Cancelled.ToString())
                .OrderBy(item => item.PaymentDueDate ?? string.Empty)
                .ToList(),
            Paid = items
                .Where(item => item.PaidAmount > 0m || item.PaymentStatus == PaymentStatus.Completed.ToString())
                .OrderByDescending(item => item.PaidDate ?? item.PaymentDueDate ?? string.Empty)
                .ToList(),
        };
    }

    private static ContractorBalanceItemDto? MapContractorBalanceItem(TaskJournalItem task)
    {
        if (!task.AssigneeUserId.HasValue || !task.ContractorPaymentAmount.HasValue)
        {
            return null;
        }

        var payment = task.ContractorPayment;
        var amount = Math.Round(task.ContractorPaymentAmount.Value, 2);
        var paidAmount = payment is null
            ? 0m
            : payment.Status == PaymentStatus.Completed && payment.PaidAmount <= 0m
                ? amount
                : Math.Min(Math.Round(payment.PaidAmount, 2), amount);
        var status = payment?.Status.ToString() ?? (task.ContractorPaymentOnResult && task.Status != "done" ? "WaitingForResult" : PaymentStatus.Pending.ToString());
        var outstandingAmount = status == PaymentStatus.Cancelled.ToString()
            ? 0m
            : Math.Max(amount - paidAmount, 0m);

        return new ContractorBalanceItemDto
        {
            TaskId = task.Id,
            TaskTitle = task.Title,
            PaymentId = payment?.Id,
            Direction = "toMe",
            AssigneeName = task.AssigneeName,
            AuthorName = task.AuthorName,
            ClientId = task.ClientId,
            ClientName = !string.IsNullOrWhiteSpace(task.Client?.Name) ? task.Client.Name : task.LegalEntity is null ? task.ObjectName : null,
            LegalEntityId = task.LegalEntityId,
            LegalEntityName = !string.IsNullOrWhiteSpace(task.LegalEntity?.ShortName) ? task.LegalEntity.ShortName : task.LegalEntity?.FullName,
            ClientCaseId = task.ClientCaseId,
            ClientCaseTitle = task.ClientCase?.Title,
            Amount = amount,
            PaidAmount = paidAmount,
            OutstandingAmount = outstandingAmount,
            PaymentStatus = status,
            TaskStatus = task.Status,
            PaymentDueDate = task.ContractorPaymentDueDate?.ToString("O"),
            PaymentDate = payment?.Date.ToString("O"),
            PaidDate = payment?.PaidDate?.ToString("O"),
            PaymentSourceName = payment?.PaymentSource?.Name,
            PaymentAccount = payment?.Account,
            PaymentAccountDate = payment?.AccountDate?.ToString("O"),
            PaymentOrderNumber = payment?.PaymentOrderNumber,
            PaymentDocumentDate = payment?.PaymentDocumentDate?.ToString("O"),
        };
    }
}
