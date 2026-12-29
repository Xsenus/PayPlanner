using System.Data;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services.Notifications;

namespace PayPlanner.Api.Services;

public sealed record MessengerDocumentProviderRequest(
    int DeliveryId,
    string RecipientAddress,
    string Text,
    string Link,
    string IdempotencyKey,
    int? ClientPortalAccountId = null);

public sealed record MessengerDocumentProviderResult(
    bool Accepted,
    string Status,
    string? ProviderMessageId = null,
    string? Error = null,
    bool IsTransient = false);

public interface IMessengerDocumentProvider
{
    string Channel { get; }
    Task<MessengerDocumentProviderResult> SendAsync(
        MessengerDocumentProviderRequest request,
        CancellationToken ct);
}

public sealed class TelegramMessengerDocumentProvider : IMessengerDocumentProvider
{
    private readonly ITelegramNotificationService _telegram;
    private readonly IConfiguration _configuration;

    public TelegramMessengerDocumentProvider(
        ITelegramNotificationService telegram,
        IConfiguration configuration)
    {
        _telegram = telegram;
        _configuration = configuration;
    }

    public string Channel => MessengerDocumentChannels.Telegram;

    public async Task<MessengerDocumentProviderResult> SendAsync(
        MessengerDocumentProviderRequest request,
        CancellationToken ct)
    {
        if (!_configuration.GetValue("MessengerDocumentDelivery:Providers:Telegram:Enabled", false))
        {
            return new(false, MessengerDocumentDeliveryStatuses.Failed, Error: "Telegram document delivery is disabled.");
        }
        if (!long.TryParse(request.RecipientAddress, out var chatId) || chatId == 0)
        {
            return new(false, MessengerDocumentDeliveryStatuses.Failed, Error: "Telegram recipient id is invalid.");
        }

        var text = string.IsNullOrWhiteSpace(request.Text)
            ? $"Документ из CRM:\n{request.Link}"
            : $"{request.Text.Trim()}\n\n{request.Link}";
        var result = await _telegram.SendMessageAsync(chatId, text, ct);
        return result.Success
            ? new(true, MessengerDocumentDeliveryStatuses.Sent, $"telegram:{request.DeliveryId}")
            : new(false, MessengerDocumentDeliveryStatuses.Failed, Error: result.Error, IsTransient: result.Status == NotificationDeliveryStatus.Failed);
    }
}

public sealed class MaxMessengerDocumentProvider(
    IMaxOutboxService maxOutbox,
    IConfiguration configuration) : IMessengerDocumentProvider
{
    public string Channel => MessengerDocumentChannels.Max;

    public async Task<MessengerDocumentProviderResult> SendAsync(
        MessengerDocumentProviderRequest request,
        CancellationToken ct)
    {
        if (!configuration.GetValue("MessengerDocumentDelivery:Providers:Max:Enabled", false))
            return new(false, MessengerDocumentDeliveryStatuses.Failed, Error: "MAX document delivery is disabled.");
        if (!request.ClientPortalAccountId.HasValue)
            return new(false, MessengerDocumentDeliveryStatuses.Failed, Error: "MAX recipient is not linked to a portal account.");

        try
        {
            var queued = await maxOutbox.QueueAsync(new MaxQueueRequest(
                null,
                MaxMessengerScenarios.Documents,
                $"document-delivery:{request.IdempotencyKey}",
                "В CRM подготовлен документ. Откройте защищённую ссылку, чтобы скачать его.",
                "Открыть документ",
                request.Link,
                RecipientPortalAccountId: request.ClientPortalAccountId), ct);
            return new(true, MessengerDocumentDeliveryStatuses.Queued, $"max-outbox:{queued.PublicId:D}");
        }
        catch (InvalidOperationException ex)
        {
            return new(false, MessengerDocumentDeliveryStatuses.Failed, Error: ex.Message);
        }
    }
}

public sealed class DisabledMessengerDocumentProvider : IMessengerDocumentProvider
{
    public DisabledMessengerDocumentProvider(string channel) => Channel = channel;
    public string Channel { get; }
    public Task<MessengerDocumentProviderResult> SendAsync(MessengerDocumentProviderRequest request, CancellationToken ct)
        => Task.FromResult(new MessengerDocumentProviderResult(
            false,
            MessengerDocumentDeliveryStatuses.Failed,
            Error: $"Provider for {Channel} is not configured."));
}

public interface IMessengerDocumentOutboxProcessor
{
    Task<int> ProcessBatchAsync(CancellationToken ct);
}

public sealed class MessengerDocumentOutboxProcessor : IMessengerDocumentOutboxProcessor
{
    private const int MaxAttempts = 5;
    private readonly PaymentContext _db;
    private readonly IConfiguration _configuration;
    private readonly IReadOnlyDictionary<string, IMessengerDocumentProvider> _providers;
    private readonly IDataProtector _protector;
    private readonly ILogger<MessengerDocumentOutboxProcessor> _logger;

    public MessengerDocumentOutboxProcessor(
        PaymentContext db,
        IConfiguration configuration,
        IEnumerable<IMessengerDocumentProvider> providers,
        IDataProtectionProvider dataProtectionProvider,
        ILogger<MessengerDocumentOutboxProcessor> logger)
    {
        _db = db;
        _configuration = configuration;
        _providers = providers.ToDictionary(item => item.Channel, StringComparer.Ordinal);
        _protector = dataProtectionProvider.CreateProtector("PayPlanner.MessengerDocumentDelivery.Address.v1");
        _logger = logger;
    }

    public async Task<int> ProcessBatchAsync(CancellationToken ct)
    {
        if (!_configuration.GetValue("MessengerDocumentDelivery:Enabled", false))
        {
            return 0;
        }
        var publicBaseUrl = _configuration["MessengerDocumentDelivery:PublicBaseUrl"]?.Trim().TrimEnd('/');
        if (string.IsNullOrWhiteSpace(publicBaseUrl)
            || !Uri.TryCreate(publicBaseUrl, UriKind.Absolute, out var parsedBase)
            || parsedBase.Scheme != Uri.UriSchemeHttps)
        {
            _logger.LogWarning("Messenger document outbox is enabled but HTTPS PublicBaseUrl is not configured.");
            return 0;
        }

        var now = DateTime.UtcNow;
        var batchSize = Math.Clamp(_configuration.GetValue("MessengerDocumentDelivery:BatchSize", 20), 1, 100);
        var staleProcessingAt = now.AddMinutes(-10);
        List<MessengerDocumentDelivery> items;
        try
        {
            await using var leaseTransaction = await _db.Database.BeginTransactionAsync(IsolationLevel.Serializable, ct);
            items = await _db.MessengerDocumentDeliveries
                .Include(item => item.RecipientBinding)
                .Where(item =>
                    item.AttemptCount < MaxAttempts
                    && item.DownloadCount == 0
                    && item.LinkExpiresAt > now
                    && ((item.Status == MessengerDocumentDeliveryStatuses.Queued && item.NextAttemptAt <= now)
                        || (item.Status == MessengerDocumentDeliveryStatuses.Failed && item.NextAttemptAt <= now)
                        || (item.Status == MessengerDocumentDeliveryStatuses.Processing && item.UpdatedAt < staleProcessingAt)))
                .OrderBy(item => item.NextAttemptAt)
                .ThenBy(item => item.Id)
                .Take(batchSize)
                .ToListAsync(ct);

            foreach (var item in items)
            {
                item.Status = MessengerDocumentDeliveryStatuses.Processing;
                item.UpdatedAt = now;
            }
            await _db.SaveChangesAsync(ct);
            await leaseTransaction.CommitAsync(ct);
        }
        catch (Exception exception) when (FinancialConcurrencyGuard.IsSerializationFailure(exception))
        {
            _db.ChangeTracker.Clear();
            return 0;
        }

        // Контакт может измениться, пока обрабатывается предыдущая строка той же партии.
        var claims = items.Select(item => new DeliveryClaim(item, item.UpdatedAt, item.CreatedByUserId,
            item.RecipientBindingId, item.RecipientBinding.ClientPortalAccountId, item.RecipientBinding.ProviderRecipientId,
            item.RecipientBinding.AddressHash, item.RecipientBinding.ProtectedAddress)).ToArray();
        foreach (var claim in claims)
        {
            await ProcessItemAsync(claim, publicBaseUrl, ct);
        }
        return items.Count;
    }

    private sealed record DeliveryClaim(MessengerDocumentDelivery Item, DateTime? UpdatedAt, int CreatorId,
        int BindingId, int? PortalAccountId, string? ProviderRecipientId, string AddressHash, string ProtectedAddress);

    private async Task ProcessItemAsync(DeliveryClaim claim, string baseUrl, CancellationToken ct)
    {
        var item = claim.Item;
        var now = DateTime.UtcNow;
        // Не используем состояние пользователя и привязки из ChangeTracker. Проверяем и повторы.
        var current = await _db.MessengerDocumentDeliveries.AsNoTracking()
            .Where(row => row.Id == item.Id && row.Status == MessengerDocumentDeliveryStatuses.Processing
                && row.UpdatedAt == claim.UpdatedAt)
            .Select(row => new
            {
                SenderRole = row.CreatedByUserId == claim.CreatorId && row.CreatedByUser.IsActive
                    && row.CreatedByUser.IsApproved && row.CreatedByUser.Role != null ? row.CreatedByUser.Role.Name : null,
                RecipientAvailable = row.RecipientBindingId == claim.BindingId
                    && row.ClientId.HasValue && row.ClientId == item.ClientId && row.Client != null && row.Client.IsActive
                    && row.RecipientBinding.ClientId == row.ClientId
                    && row.Channel == item.Channel && row.RecipientBinding.Channel == row.Channel
                    && row.Provider == item.Provider && row.RecipientBinding.Provider == row.Provider
                    && row.RecipientBinding.IsActive && row.RecipientBinding.VerifiedAt.HasValue
                    && row.RecipientBinding.VerificationStatus == "verified"
                    && row.RecipientBinding.ClientPortalAccountId == claim.PortalAccountId
                    && (row.RecipientBinding.ClientPortalAccountId == null
                        || (row.RecipientBinding.ClientPortalAccount != null && row.RecipientBinding.ClientPortalAccount.IsActive
                            && row.RecipientBinding.ClientPortalAccount.ClientId == row.ClientId)),
                row.RecipientBinding.ProviderRecipientId,
                row.RecipientBinding.AddressHash,
                row.RecipientBinding.ProtectedAddress,
                Usable = row.DownloadCount == 0 && row.LinkExpiresAt > now,
            })
            .SingleOrDefaultAsync(ct);
        if (current is null)
        {
            // Этот цикл уже завершён или заменён. Не перезаписываем его результат.
            _db.Entry(item).State = EntityState.Detached;
            return;
        }

        item.AttemptCount++;
        try
        {
            if (!_providers.TryGetValue(item.Channel, out var provider))
            {
                throw new PermanentDeliveryException("Канал доставки не зарегистрирован.");
            }
            if (!string.Equals(current.SenderRole, "admin", StringComparison.OrdinalIgnoreCase))
                throw new PermanentDeliveryException("Создатель отправки больше не может отправлять документы.");
            if (!current.RecipientAvailable || current.ProviderRecipientId != claim.ProviderRecipientId
                || current.AddressHash != claim.AddressHash)
                throw new PermanentDeliveryException("Контакт получателя изменился, отключён или не подтверждён.");
            if (!current.Usable)
                throw new PermanentDeliveryException("Ссылка уже использована или срок её действия истёк.");
            if (string.IsNullOrWhiteSpace(item.ProtectedLinkToken))
            {
                throw new PermanentDeliveryException("Защищённый токен ссылки отсутствует.");
            }

            var address = _protector.Unprotect(current.ProtectedAddress);
            // Повторное подтверждение того же адреса меняет его защищённое представление.
            if (current.ProtectedAddress != claim.ProtectedAddress && address != _protector.Unprotect(claim.ProtectedAddress))
                throw new PermanentDeliveryException("Изменился адрес получателя. Подготовьте отправку повторно.");
            var token = _protector.Unprotect(item.ProtectedLinkToken);
            // Токен помещается после # и поэтому не отправляется nginx, приложению
            // или внешнему сайту. Публичная frontend-страница передаст его API в POST.
            var link = $"{baseUrl}/public/document/{item.PublicId:D}#token={Uri.EscapeDataString(token)}";
            var result = await provider.SendAsync(new(
                item.Id,
                address,
                item.MessagePreview ?? string.Empty,
                link,
                item.IdempotencyKey,
                claim.PortalAccountId), ct);
            if (!result.Accepted)
            {
                if (!result.IsTransient)
                {
                    throw new PermanentDeliveryException(result.Error ?? "Провайдер отклонил отправку.");
                }
                throw new TransientDeliveryException(result.Error ?? "Временная ошибка провайдера.");
            }

            item.Status = MessengerDocumentDeliveryStatuses.Sent;
            item.ProviderMessageId = result.ProviderMessageId;
            item.SentAt = now;
            item.NextAttemptAt = null;
            item.LastError = null;
            item.ProtectedLinkToken = null;
        }
        catch (PermanentDeliveryException ex)
        {
            MarkFailed(item, ex.Message, now, retry: false);
        }
        catch (OperationCanceledException ex) when (!ct.IsCancellationRequested)
        {
            MarkFailed(item, string.IsNullOrWhiteSpace(ex.Message) ? "Provider request timed out." : ex.Message, now, retry: item.AttemptCount < MaxAttempts);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            MarkFailed(item, ex.Message, now, retry: item.AttemptCount < MaxAttempts);
        }
        item.UpdatedAt = now;
        await _db.SaveChangesAsync(ct);
    }

    private static void MarkFailed(MessengerDocumentDelivery item, string error, DateTime now, bool retry)
    {
        item.Status = MessengerDocumentDeliveryStatuses.Failed;
        item.FailedAt = now;
        item.LastError = error.Length <= 2000 ? error : error[..2000];
        item.NextAttemptAt = retry ? now.Add(RetryDelay(item.AttemptCount)) : null;
    }

    private static TimeSpan RetryDelay(int attempt)
        => attempt switch
        {
            <= 1 => TimeSpan.FromMinutes(1),
            2 => TimeSpan.FromMinutes(5),
            3 => TimeSpan.FromMinutes(15),
            4 => TimeSpan.FromHours(1),
            _ => TimeSpan.FromHours(4),
        };

    private sealed class PermanentDeliveryException(string message) : Exception(message);
    private sealed class TransientDeliveryException(string message) : Exception(message);
}

public sealed class MessengerDocumentOutboxWorker : BackgroundService
{
    private readonly IServiceScopeFactory _scopeFactory;
    private readonly ILogger<MessengerDocumentOutboxWorker> _logger;

    public MessengerDocumentOutboxWorker(
        IServiceScopeFactory scopeFactory,
        ILogger<MessengerDocumentOutboxWorker> logger)
    {
        _scopeFactory = scopeFactory;
        _logger = logger;
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(30));
        while (!stoppingToken.IsCancellationRequested)
        {
            try
            {
                await using var scope = _scopeFactory.CreateAsyncScope();
                var processor = scope.ServiceProvider.GetRequiredService<IMessengerDocumentOutboxProcessor>();
                await processor.ProcessBatchAsync(stoppingToken);
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                break;
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "Messenger document outbox iteration failed; it will be retried.");
            }
            await timer.WaitForNextTickAsync(stoppingToken);
        }
    }
}
