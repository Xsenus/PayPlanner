using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services.Notifications;

namespace PayPlanner.Api.Services;

public interface IExternalWorkOrderApprovalNotifier
{
    Task NotifyDecisionAsync(
        ExternalWorkOrderApprovalRequest request,
        ClientCaseWorkOrder workOrder,
        CancellationToken ct = default);

    Task NotifyExpiredAsync(
        ExternalWorkOrderApprovalRequest request,
        ClientCaseWorkOrder workOrder,
        CancellationToken ct = default);
}

public sealed class ExternalWorkOrderApprovalNotifier(
    PaymentContext db,
    INotificationService notifications) : IExternalWorkOrderApprovalNotifier
{
    public Task NotifyDecisionAsync(
        ExternalWorkOrderApprovalRequest request,
        ClientCaseWorkOrder workOrder,
        CancellationToken ct = default)
    {
        var (title, body, tone) = request.Decision switch
        {
            "approved" => (
                "Клиент согласовал заказ-наряд",
                $"По делу «{workOrder.ClientCase.Title}» согласована версия {request.Version} заказ-наряда «{workOrder.Title}».",
                "emerald"),
            "rejected" => (
                "Клиент отклонил заказ-наряд",
                $"По делу «{workOrder.ClientCase.Title}» клиент отклонил версию {request.Version} заказ-наряда «{workOrder.Title}».",
                "orange"),
            _ => (
                "Заказ-наряд возвращён с замечаниями",
                $"По делу «{workOrder.ClientCase.Title}» клиент вернул версию {request.Version} заказ-наряда «{workOrder.Title}» с замечаниями.",
                "orange"),
        };
        return NotifyRecipientsAsync(
            request,
            workOrder,
            UserNotificationTypes.ExternalWorkOrderDecision,
            $"external-work-order:{request.Id}:decision:{request.Decision}",
            title,
            body,
            tone,
            ct);
    }

    public Task NotifyExpiredAsync(
        ExternalWorkOrderApprovalRequest request,
        ClientCaseWorkOrder workOrder,
        CancellationToken ct = default)
        => NotifyRecipientsAsync(
            request,
            workOrder,
            UserNotificationTypes.ExternalWorkOrderExpired,
            $"external-work-order:{request.Id}:expired",
            "Истёк срок согласования заказ-наряда",
            $"По делу «{workOrder.ClientCase.Title}» клиент не принял решение по версии {request.Version} заказ-наряда «{workOrder.Title}».",
            "amber",
            ct);

    private async Task NotifyRecipientsAsync(
        ExternalWorkOrderApprovalRequest request,
        ClientCaseWorkOrder workOrder,
        string type,
        string eventKey,
        string title,
        string body,
        string tone,
        CancellationToken ct)
    {
        var candidateIds = new[]
            {
                request.CreatedByUserId,
                workOrder.ApprovalRequestedByUserId,
                workOrder.ClientCase.ResponsibleUserId,
            }
            .Where(static id => id.HasValue && id.Value > 0)
            .Select(static id => id!.Value)
            .Distinct()
            .ToArray();
        if (candidateIds.Length == 0)
        {
            return;
        }

        var activeRecipientIds = await db.Users
            .AsNoTracking()
            .Where(user => candidateIds.Contains(user.Id) && user.IsActive)
            .Select(user => user.Id)
            .ToArrayAsync(ct);

        foreach (var recipientId in activeRecipientIds)
        {
            await notifications.NotifyAsync(
                new NotificationEventEnvelope(
                    recipientId,
                    type,
                    eventKey,
                    title,
                    body,
                    "case",
                    workOrder.ClientCaseId,
                    null,
                    tone,
                    new
                    {
                        caseId = workOrder.ClientCaseId,
                        workOrderId = workOrder.Id,
                        requestId = request.Id,
                        request.Version,
                        request.Status,
                    }),
                ct);
        }
    }
}

public sealed class ExternalWorkOrderApprovalExpirationService(
    IServiceScopeFactory scopeFactory,
    IOptionsMonitor<AppFeatureFlagsOptions> featureFlags,
    ILogger<ExternalWorkOrderApprovalExpirationService> logger) : BackgroundService
{
    private static readonly TimeSpan Interval = TimeSpan.FromMinutes(15);
    private const int BatchSize = 100;

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        while (!stoppingToken.IsCancellationRequested)
        {
            try
            {
                await RunOnceAsync(stoppingToken);
            }
            catch (Exception ex) when (!stoppingToken.IsCancellationRequested)
            {
                logger.LogError(ex, "External work order expiration processing failed.");
            }

            try
            {
                await Task.Delay(Interval, stoppingToken);
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
            }
        }
    }

    public async Task<int> RunOnceAsync(CancellationToken ct = default)
    {
        if (!featureFlags.CurrentValue.Legal.ExternalWorkOrderApproval)
        {
            return 0;
        }

        using var scope = scopeFactory.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<PaymentContext>();
        var notifier = scope.ServiceProvider.GetRequiredService<IExternalWorkOrderApprovalNotifier>();
        var now = DateTime.UtcNow;
        var requests = await db.ExternalWorkOrderApprovalRequests
            .AsNoTracking()
            .Where(item => item.ExpiresAt <= now
                && ((item.Status == "pending" || item.Status == "opened")
                    || (item.Status == "expired" && item.ExpirationNotificationProcessedAt == null)))
            .OrderBy(item => item.ExpiresAt)
            .ThenBy(item => item.Id)
            .Take(BatchSize)
            .Select(item => new { item.Id, item.ClientCaseWorkOrderId })
            .ToListAsync(ct);

        var processed = 0;
        foreach (var candidate in requests)
        {
            ExternalWorkOrderApprovalRequest? request;
            try
            {
                await using var transaction = await ExternalWorkOrderApprovalTransaction.BeginForOrderAsync(
                    db, candidate.ClientCaseWorkOrderId, ct);
                request = await db.ExternalWorkOrderApprovalRequests
                    .Include(item => item.WorkOrder)
                        .ThenInclude(item => item.ClientCase)
                    .SingleOrDefaultAsync(item => item.Id == candidate.Id && item.ExpiresAt <= now
                        && ((item.Status == "pending" || item.Status == "opened")
                            || (item.Status == "expired" && item.ExpirationNotificationProcessedAt == null)), ct);
                if (request is null) continue;
                if (request.Status is "pending" or "opened")
                {
                    request.Status = "expired";
                    await db.SaveChangesAsync(ct);
                }
                await transaction.CommitAsync(ct);
            }
            catch (ExternalWorkOrderApprovalException ex) when (ex.Code == "approval_busy")
            {
                continue;
            }

            try
            {
                await notifier.NotifyExpiredAsync(request, request.WorkOrder, ct);
                var processedAt = DateTime.UtcNow;
                processed += await db.ExternalWorkOrderApprovalRequests
                    .Where(item => item.Id == request.Id && item.ExpirationNotificationProcessedAt == null)
                    .ExecuteUpdateAsync(set => set.SetProperty(item => item.ExpirationNotificationProcessedAt, processedAt), ct);
            }
            catch (Exception ex) when (!ct.IsCancellationRequested)
            {
                logger.LogWarning(ex, "External work order expiration notification failed for request {RequestId}.", request.Id);
            }
        }

        return processed;
    }
}
