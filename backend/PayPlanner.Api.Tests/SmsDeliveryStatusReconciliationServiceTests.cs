using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services.Notifications;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed class SmsDeliveryStatusReconciliationServiceTests(PostgreSqlModelTemplate postgresTemplate)
    : IClassFixture<PostgreSqlModelTemplate>
{
    [Theory]
    [InlineData(false, SmsProviderMessageStatuses.Delivered, NotificationDeliveryStatus.Sent)]
    [InlineData(false, SmsProviderMessageStatuses.Failed, NotificationDeliveryStatus.Failed)]
    [InlineData(false, SmsProviderMessageStatuses.Expired, NotificationDeliveryStatus.Failed)]
    [InlineData(false, SmsProviderMessageStatuses.Rejected, NotificationDeliveryStatus.Failed)]
    [InlineData(true, SmsProviderMessageStatuses.Delivered, NotificationDeliveryStatus.Sent)]
    [InlineData(true, SmsProviderMessageStatuses.Failed, NotificationDeliveryStatus.Failed)]
    [InlineData(true, SmsProviderMessageStatuses.Expired, NotificationDeliveryStatus.Failed)]
    [InlineData(true, SmsProviderMessageStatuses.Rejected, NotificationDeliveryStatus.Failed)]
    public async Task RunOnceAsync_UpdatesProviderAndGenericStatus(
        bool postgres,
        string providerStatus,
        string expectedDeliveryStatus)
    {
        await using var database = await TestDatabase.CreateAsync(template: postgres ? postgresTemplate : null);
        var provider = new FixedStatusProvider(providerStatus);
        using var services = BuildServices(database.Context, provider);
        var delivery = await database.AddDeliveryAsync();
        var service = new SmsDeliveryStatusReconciliationService(
            services.GetRequiredService<IServiceScopeFactory>(),
            NullLogger<SmsDeliveryStatusReconciliationService>.Instance);

        var result = await service.RunOnceAsync();

        database.Context.ChangeTracker.Clear();
        var updated = await database.Context.NotificationDeliveries.SingleAsync(item => item.Id == delivery.Id);
        Assert.Equal(providerStatus, updated.ProviderStatus);
        Assert.Equal(expectedDeliveryStatus, updated.Status);
        Assert.NotNull(updated.ProviderStatusCheckedAt);
        Assert.Equal(1, result.CheckedCount);
        Assert.Equal(1, result.UpdatedCount);
        Assert.Equal(1, result.TerminalCount);
        var request = Assert.Single(provider.StatusRequests);
        Assert.Equal("provider-message-1", request.ProviderMessageId);
        Assert.Equal("+79990000001", request.RecipientAddress);
        if (expectedDeliveryStatus == NotificationDeliveryStatus.Failed)
        {
            Assert.Equal("SMS-провайдер сообщил, что сообщение не доставлено.", updated.Error);
        }
    }

    [Fact]
    public async Task RunOnceAsync_DoesNotPollTerminalDeliveryAgain()
    {
        await using var database = await TestDatabase.CreateAsync();
        var provider = new FixedStatusProvider(SmsProviderMessageStatuses.Delivered);
        using var services = BuildServices(database.Context, provider);
        await database.AddDeliveryAsync(SmsProviderMessageStatuses.Delivered);
        var service = new SmsDeliveryStatusReconciliationService(
            services.GetRequiredService<IServiceScopeFactory>(),
            NullLogger<SmsDeliveryStatusReconciliationService>.Instance);

        var result = await service.RunOnceAsync();

        Assert.Equal(0, result.CheckedCount);
        Assert.Empty(provider.StatusRequests);
    }

    [Fact]
    public async Task RunOnceAsync_DoesNotCallProviderWhenChannelIsDisabled()
    {
        await using var database = await TestDatabase.CreateAsync(channelEnabled: false);
        var provider = new FixedStatusProvider(SmsProviderMessageStatuses.Delivered);
        using var services = BuildServices(database.Context, provider);
        await database.AddDeliveryAsync();
        var service = new SmsDeliveryStatusReconciliationService(
            services.GetRequiredService<IServiceScopeFactory>(),
            NullLogger<SmsDeliveryStatusReconciliationService>.Instance);

        var result = await service.RunOnceAsync();

        Assert.Equal(0, result.CheckedCount);
        Assert.Empty(provider.StatusRequests);
    }

    [Theory]
    [InlineData(false, SmsProviderMessageStatuses.Delivered, SmsProviderMessageStatuses.Failed)]
    [InlineData(true, SmsProviderMessageStatuses.Delivered, SmsProviderMessageStatuses.Failed)]
    [InlineData(false, SmsProviderMessageStatuses.Delivered, SmsProviderMessageStatuses.Delivered)]
    [InlineData(true, SmsProviderMessageStatuses.Delivered, SmsProviderMessageStatuses.Delivered)]
    [InlineData(false, SmsProviderMessageStatuses.Accepted, SmsProviderMessageStatuses.Failed)]
    [InlineData(true, SmsProviderMessageStatuses.Accepted, SmsProviderMessageStatuses.Failed)]
    public async Task RunOnceAsync_RejectsLateOrDuplicateResultsAcrossWorkers(
        bool postgres,
        string firstStatus,
        string lateStatus)
    {
        await using var database = await TestDatabase.CreateAsync(template: postgres ? postgresTemplate : null);
        var delivery = await database.AddDeliveryAsync();
        var checkedAt = DateTime.UnixEpoch.AddSeconds(DateTimeOffset.UtcNow.ToUnixTimeSeconds());
        var firstTerminal = firstStatus == SmsProviderMessageStatuses.Delivered;
        // After a terminal result, even a more recent response must leave it alone.
        var lateCheckedAt = checkedAt.AddMinutes(firstTerminal ? 1 : -1);
        var started = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var release = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var firstProvider = new FixedStatusProvider(firstStatus, checkedAt);
        var lateProvider = new FixedStatusProvider(lateStatus, lateCheckedAt, started, release.Task);
        await using var firstContext = database.OpenContext();
        await using var lateContext = database.OpenContext();
        using var firstServices = BuildServices(firstContext, firstProvider);
        using var lateServices = BuildServices(lateContext, lateProvider);
        var firstWorker = new SmsDeliveryStatusReconciliationService(firstServices.GetRequiredService<IServiceScopeFactory>(),
            NullLogger<SmsDeliveryStatusReconciliationService>.Instance);
        var lateWorker = new SmsDeliveryStatusReconciliationService(lateServices.GetRequiredService<IServiceScopeFactory>(),
            NullLogger<SmsDeliveryStatusReconciliationService>.Instance);
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(25));
        var pendingLate = lateWorker.RunOnceAsync(deadline.Token);
        SmsDeliveryStatusReconciliationResult first;
        SmsDeliveryStatusReconciliationResult late;
        try
        {
            await started.Task.WaitAsync(deadline.Token);
            first = await firstWorker.RunOnceAsync(deadline.Token);
        }
        finally
        {
            release.TrySetResult();
            late = await pendingLate;
        }

        var terminalCount = firstTerminal ? 1 : 0;
        Assert.Equal(new SmsDeliveryStatusReconciliationResult(1, terminalCount, terminalCount), first);
        Assert.Equal(new SmsDeliveryStatusReconciliationResult(1, 0, 0), late);
        var saved = await database.Context.NotificationDeliveries.AsNoTracking().SingleAsync(deadline.Token);
        Assert.Equal(delivery.Id, saved.Id);
        Assert.Equal(firstStatus, saved.ProviderStatus);
        Assert.Equal(NotificationDeliveryStatus.Sent, saved.Status);
        Assert.Equal(checkedAt, saved.ProviderStatusCheckedAt);
        Assert.Null(saved.Error);
        Assert.Single(firstProvider.StatusRequests);
        Assert.Single(lateProvider.StatusRequests);
    }

    [Theory]
    [InlineData(false, "another-message", SmsProviderMessageStatuses.Delivered)]
    [InlineData(true, "another-message", SmsProviderMessageStatuses.Delivered)]
    [InlineData(false, null, "unrecognized-status")]
    [InlineData(true, null, "unrecognized-status")]
    public async Task RunOnceAsync_IgnoresUnexpectedProviderResult(
        bool postgres,
        string? responseMessageId,
        string providerStatus)
    {
        await using var database = await TestDatabase.CreateAsync(template: postgres ? postgresTemplate : null);
        var delivery = await database.AddDeliveryAsync();
        var now = DateTime.UtcNow;
        var provider = new FixedStatusProvider(providerStatus, now.AddDays(1), responseMessageId: responseMessageId);
        using var services = BuildServices(database.Context, provider);
        var worker = new SmsDeliveryStatusReconciliationService(
            services.GetRequiredService<IServiceScopeFactory>(),
            NullLogger<SmsDeliveryStatusReconciliationService>.Instance);

        var result = await worker.RunOnceAsync();

        var saved = await database.Context.NotificationDeliveries.AsNoTracking().SingleAsync(item => item.Id == delivery.Id);
        Assert.Equal(new SmsDeliveryStatusReconciliationResult(1, 0, 0), result);
        Assert.Equal(SmsProviderMessageStatuses.Accepted, saved.ProviderStatus);
        Assert.Equal(NotificationDeliveryStatus.Sent, saved.Status);
        Assert.Null(saved.Error);
        Assert.NotNull(saved.ProviderStatusCheckedAt);
        Assert.InRange(saved.ProviderStatusCheckedAt.Value, now.AddSeconds(-1), DateTime.UtcNow.AddSeconds(1));
        Assert.Equal("provider-message-1", Assert.Single(provider.StatusRequests).ProviderMessageId);
    }

    private static ServiceProvider BuildServices(PaymentContext context, ISmsProvider provider)
    {
        var collection = new ServiceCollection();
        collection.AddSingleton(context);
        collection.AddSingleton(provider);
        return collection.BuildServiceProvider();
    }

    private sealed class FixedStatusProvider(
        string status,
        DateTime? checkedAt = null,
        TaskCompletionSource? started = null,
        Task? release = null,
        string? responseMessageId = null) : ISmsProvider
    {
        public string Key => "test-provider";
        public List<SmsProviderMessageStatusRequest> StatusRequests { get; } = [];

        public Task<SmsProviderSendResult> SendAsync(
            SmsProviderSendRequest request,
            CancellationToken cancellationToken = default)
            => throw new NotSupportedException();

        public Task<SmsProviderMessageStatusResult> GetMessageStatusAsync(
            string providerMessageId,
            CancellationToken cancellationToken = default)
            => throw new InvalidOperationException("The request overload must be used.");

        public async Task<SmsProviderMessageStatusResult> GetMessageStatusAsync(
            SmsProviderMessageStatusRequest request,
            CancellationToken cancellationToken = default)
        {
            StatusRequests.Add(request);
            started?.TrySetResult();
            if (release is not null) await release.WaitAsync(cancellationToken);
            return new SmsProviderMessageStatusResult(responseMessageId ?? request.ProviderMessageId, status, checkedAt ?? DateTime.UtcNow, status);
        }

        public Task<SmsProviderBalanceResult> GetBalanceAsync(CancellationToken cancellationToken = default)
            => throw new NotSupportedException();

        public Task<SmsProviderHealthResult> CheckHealthAsync(CancellationToken cancellationToken = default)
            => throw new NotSupportedException();
    }

    private sealed class TestDatabase(SqliteConnection? keeper, PostgreSqlModelTemplate.DatabaseLease? lease) : IAsyncDisposable
    {
        public PaymentContext Context { get; } = CreateContext(keeper, lease);

        public static async Task<TestDatabase> CreateAsync(bool channelEnabled = true, PostgreSqlModelTemplate? template = null)
        {
            var lease = template is null ? null : await template.CreateDatabaseAsync();
            var keeper = lease is null
                ? new SqliteConnection($"Data Source=pp_sms_status_{Guid.NewGuid():N};Mode=Memory;Cache=Shared;Pooling=False")
                : null;
            var database = new TestDatabase(keeper, lease);
            try
            {
                if (keeper is not null)
                {
                    await keeper.OpenAsync();
                    await database.Context.Database.EnsureCreatedAsync();
                }
                database.Context.SystemSettings.Add(new SystemSetting
                {
                    Key = SystemSmsNotificationService.EnabledSettingKey,
                    Value = channelEnabled ? "true" : "false",
                    CreatedAt = DateTime.UtcNow,
                    UpdatedAt = DateTime.UtcNow,
                });
                await database.Context.SaveChangesAsync();
                return database;
            }
            catch
            {
                await database.DisposeAsync();
                throw;
            }
        }

        public PaymentContext OpenContext() => CreateContext(keeper, lease);

        private static PaymentContext CreateContext(SqliteConnection? keeper, PostgreSqlModelTemplate.DatabaseLease? lease)
            => lease is null
                ? new PaymentContext(new DbContextOptionsBuilder<PaymentContext>().UseSqlite(keeper!.ConnectionString).Options)
                : new PostgreSqlPaymentContext(new DbContextOptionsBuilder<PostgreSqlPaymentContext>().UseNpgsql(lease.ConnectionString).Options);

        public async Task<NotificationDelivery> AddDeliveryAsync(string? providerStatus = null)
        {
            var delivery = new NotificationDelivery
            {
                EventKey = $"sms-status-{Guid.NewGuid():N}",
                Channel = NotificationChannels.Sms,
                SenderName = "PayPlanner",
                RecipientAddress = "+79990000001",
                Subject = "",
                BodyPreview = "Тест",
                Status = NotificationDeliveryStatus.Sent,
                ProviderKey = "test-provider",
                ProviderMessageId = "provider-message-1",
                ProviderStatus = providerStatus ?? SmsProviderMessageStatuses.Accepted,
                ProviderStatusCheckedAt = providerStatus is null ? DateTime.UtcNow.AddHours(-1) : DateTime.UtcNow,
                CreatedAt = DateTime.UtcNow.AddMinutes(-30),
                SentAt = DateTime.UtcNow.AddMinutes(-30),
            };
            Context.NotificationDeliveries.Add(delivery);
            await Context.SaveChangesAsync();
            Context.ChangeTracker.Clear();
            return delivery;
        }

        public async ValueTask DisposeAsync()
        {
            await Context.DisposeAsync();
            if (keeper is not null) await keeper.DisposeAsync();
            if (lease is not null) await lease.DisposeAsync();
        }
    }
}
