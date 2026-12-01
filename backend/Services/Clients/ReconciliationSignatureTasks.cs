using System.Globalization;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services.Invoices;

namespace PayPlanner.Api.Services.Clients;

internal static class ReconciliationSignatureTasks
{
    public const string SignedResult = "Подписанный экземпляр итогового акта сверки приложен.";
    internal const string ReminderPrefix = "reconciliation-signature-";
    private const int BatchSize = 25;

    public static async Task<bool> SyncAsync(PaymentContext db, CancellationToken ct)
    {
        var pending = await db.ClientReconciliationEmailDeliveries.AsNoTracking()
            .Where(delivery => delivery.State == ClientReconciliationEmailDelivery.Sent && delivery.CheckedAtUtc.HasValue
                && delivery.Version.Signature == null
                && db.Contracts.Any(contract => contract.Id == delivery.Version.ContractId))
            .OrderBy(delivery => delivery.CheckedAtUtc).ThenBy(delivery => delivery.VersionId)
            .Take(BatchSize).Select(delivery => new { delivery.VersionId, delivery.Version.ContractId }).ToListAsync(ct);
        var created = false;
        foreach (var candidate in pending)
        {
            var result = await FinancialSourceLease.RunAsync<bool>(db, async lease =>
            {
                await lease.AcquireTerminationDeliveryAsync(candidate.ContractId, null, ct);
                var delivery = await db.ClientReconciliationEmailDeliveries.AsNoTracking()
                    .Where(item => item.VersionId == candidate.VersionId && item.State == ClientReconciliationEmailDelivery.Sent
                        && item.Version.Signature == null
                        && db.Contracts.Any(contract => contract.Id == candidate.ContractId))
                    .Select(item => new
                    {
                        item.CheckedAtUtc,
                        item.RequestedByUserId,
                        item.Version.CompanyId,
                        item.Version.ReceiptId,
                        item.Version.PeriodFrom,
                        item.Version.PeriodTo,
                    }).SingleOrDefaultAsync(ct);
                if (delivery?.CheckedAtUtc is not DateTime sentAt) return new OkObjectResult(false);
                var preparer = await db.BankLateInvoiceReceipts.AsNoTracking().Where(item => item.MoneyOperationId == delivery.ReceiptId)
                    .Select(item => item.RefundTask != null ? item.RefundTask.AssigneeUserId : null).SingleOrDefaultAsync(ct);
                var owner = await db.Users.AsNoTracking().Where(user => (user.Id == delivery.RequestedByUserId || user.Id == preparer)
                        && user.IsActive && user.IsApproved && user.Role != null
                        && (user.Role.Name.ToLower() == "admin" || user.IsEmployee
                            && user.CompanyAccesses.Any(access => access.LegalEntityId == delivery.CompanyId)
                            && user.Role.Permissions.Any(permission => permission.Section == RolePermissionCatalog.Tasks
                                && permission.CanView && permission.CanEdit)
                            && user.Role.Permissions.Any(permission => permission.Section == RolePermissionCatalog.Acts
                                && permission.CanView && permission.CanEdit)
                            && user.Role.Permissions.Any(permission => permission.Section == RolePermissionCatalog.Clients
                                && permission.CanView && permission.CanEdit)
                            && user.Role.Permissions.Any(permission => permission.Section == RolePermissionCatalog.Cases
                                && permission.CanView && permission.CanEdit)
                            && user.Role.Permissions.Any(permission => permission.Section == RolePermissionCatalog.Contracts && permission.CanView)
                            && user.Role.Permissions.Any(permission => permission.Section == RolePermissionCatalog.Accounts && permission.CanView)
                            && user.Role.Permissions.Any(permission => permission.Section == RolePermissionCatalog.Payments && permission.CanView)))
                    .OrderByDescending(user => user.Id == delivery.RequestedByUserId)
                    .Select(user => new { user.Id, user.FullName }).FirstOrDefaultAsync(ct);
                var signature = new ClientReconciliationSignature { VersionId = candidate.VersionId };
                if (owner is not null)
                {
                    var now = DateTime.UtcNow;
                    var dueAt = await WorkingDayDeadline.CalculateAsync(db, DateTime.SpecifyKind(sentAt, DateTimeKind.Utc), owner.Id, days: 5, ct);
                    var from = delivery.PeriodFrom.ToString("dd.MM.yyyy", CultureInfo.InvariantCulture);
                    var to = delivery.PeriodTo.ToString("dd.MM.yyyy", CultureInfo.InvariantCulture);
                    signature.Task = new TaskJournalItem
                    {
                        Title = "Получить подписанный акт сверки",
                        ObjectName = $"Итоговый акт по возврату № {delivery.ReceiptId}",
                        Description = $"Получите подписанный акт сверки за период с {from} по {to}. Приложите экземпляр к отправленной версии в карточке клиента.",
                        AssigneeUserId = owner.Id,
                        AssigneeName = owner.FullName,
                        AuthorUserId = owner.Id,
                        AuthorName = owner.FullName,
                        DueAt = dueAt,
                        Type = "control",
                        ClientBillingClassification = TaskClientBillingClassification.Internal,
                        BillingDecisionAt = now,
                        ChannelsJson = """["inApp"]""",
                        CreatedAt = now,
                        UpdatedAt = now,
                    };
                }
                db.ClientReconciliationSignatures.Add(signature);
                await db.SaveChangesAsync(ct);
                if (signature.TaskId is int taskId)
                {
                    db.ObjectAuditEvents.Add(new ObjectAuditEvent
                    {
                        ObjectType = "moneyOperation",
                        ObjectId = delivery.ReceiptId,
                        Action = "RECONCILIATION_SIGN_TASK",
                        Description = "Создана задача на получение подписанного акта сверки.",
                        CreatedAt = DateTime.UtcNow,
                        MetadataJson = JsonSerializer.Serialize(new { candidate.VersionId, TaskId = taskId }),
                    });
                    await db.SaveChangesAsync(ct);
                }
                await lease.CommitAsync(ct);
                return new OkObjectResult(signature.TaskId.HasValue);
            }, ct);
            if (result.Result is OkObjectResult { Value: true }) created = true;
        }
        return created;
    }

    public static async Task CloseTaskAsync(PaymentContext db, int? taskId, DateTime now, CancellationToken ct)
    {
        if (taskId is null) return;
        var token = Guid.NewGuid().ToString("N");
        await db.TaskJournalItems.Where(task => task.Id == taskId && task.Status != "done" && task.Status != "cancelled")
            .ExecuteUpdateAsync(setters => setters.SetProperty(task => task.Status, "done")
                .SetProperty(task => task.Result, SignedResult)
                .SetProperty(task => task.StatusTransitionToken, token)
                .SetProperty(task => task.UpdatedAt, now), ct);
    }
}
