using System.Data.Common;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services.Notifications;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed partial class MaxOutboxQuotaPostgreSqlTests(PostgreSqlMigratedTemplate databases)
    : IClassFixture<PostgreSqlMigratedTemplate>
{
    private const string UnknownDeliveryError = "delivery-outcome-unknown";

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task LongKeyPersonalOptOutSurvivesContextReloadOnPostgreSql(bool legacy)
    {
        await using var lease = await databases.CreateDatabaseAsync("pp_max_long_key_");
        var options = new DbContextOptionsBuilder<PostgreSqlPaymentContext>().UseNpgsql(lease.ConnectionString).Options;
        var clock = new MutableTimeProvider(new DateTimeOffset(2026, 10, 22, 12, 0, 0, TimeSpan.Zero));
        var settings = new FixedMaxSettings();
        var protection = new EphemeralDataProtectionProvider();
        int messageId;
        await using (var db = new PostgreSqlPaymentContext(options, useObjectAuditModel: false))
        {
            var user = new User
            {
                Email = "max-long-key@example.test",
                FullName = "Тест длинного ключа",
                PasswordHash = "hash",
                Role = new Role { Name = "max-long-key-test", Description = "Тест" },
                IsActive = true,
                IsApproved = true,
            };
            db.MaxRecipientLinks.Add(new MaxRecipientLink
            {
                User = user,
                MaxUserId = 7001,
                Status = MaxRecipientLinkStatuses.Verified,
                VerifiedAt = clock.Now.UtcDateTime,
                LinkTokenHash = Guid.NewGuid().ToString("N"),
            });
            await db.SaveChangesAsync();
            var eventKey = new string('я', 240);
            var message = await new MaxOutboxService(db, settings, protection, clock).QueueAsync(new MaxQueueRequest(
                user.Id, MaxMessengerScenarios.Notifications, eventKey, string.Empty,
                "Открыть CRM", "https://crm.example.test/", UserNotificationTypes.TaskCompleted), CancellationToken.None);
            messageId = message.Id;
            Assert.StartsWith("sha256:", message.EventKey);
            if (legacy)
                message.ProtectedText = protection.CreateProtector("PayPlanner.Notifications.Max.Outbox.v1")
                    .Protect(MaxMessageTemplateCatalog.RenderNotification(UserNotificationTypes.TaskCompleted));
            db.UserNotifications.Add(new UserNotification
            {
                RecipientUserId = user.Id,
                EventKey = eventKey,
                Type = UserNotificationTypes.TaskCompleted,
                Title = "Задача выполнена",
                ObjectType = "system",
            });
            db.UserSettings.Add(new UserSetting
            {
                UserId = user.Id,
                Key = UserNotificationPreferenceSettings.SettingKey,
                Value = UserNotificationPreferenceSettings.Serialize(new UserNotificationPreferenceSnapshot(
                    [UserNotificationTypes.TaskCompleted], new Dictionary<string, IReadOnlyList<string>>())),
            });
            await db.SaveChangesAsync();
        }
        await using var workerDb = new PostgreSqlPaymentContext(options, useObjectAuditModel: false);
        var api = new BlockingMaxApi();
        api.Release.TrySetResult();

        Assert.Equal(1, await new MaxOutboxProcessor(workerDb, settings, api, protection, clock,
            NullLogger<MaxOutboxProcessor>.Instance).ProcessBatchAsync(CancellationToken.None));

        var stored = await workerDb.MaxOutboxMessages.AsNoTracking().SingleAsync(item => item.Id == messageId);
        Assert.Equal(MaxOutboxStatuses.Cancelled, stored.Status);
        Assert.Equal("recipient-preference-disabled", stored.LastErrorCode);
        Assert.Equal(0, stored.AttemptCount);
        Assert.Equal(0, api.Calls);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task InFlightDeliveryReservesDailySlotForOtherWorkerAndDeferredMessageSurvives(bool crossesMidnight)
    {
        await using var lease = await databases.CreateDatabaseAsync("pp_max_quota_");
        var options = new DbContextOptionsBuilder<PostgreSqlPaymentContext>().UseNpgsql(lease.ConnectionString).Options;
        await using var firstDb = new PostgreSqlPaymentContext(options, useObjectAuditModel: false);
        await using var secondDb = new PostgreSqlPaymentContext(options, useObjectAuditModel: false);
        var clock = new MutableTimeProvider(crossesMidnight
            ? new DateTimeOffset(2026, 10, 22, 16, 59, 59, TimeSpan.Zero)
            : new DateTimeOffset(2026, 10, 22, 12, 0, 0, TimeSpan.Zero));
        var settings = new FixedMaxSettings();
        var protection = new EphemeralDataProtectionProvider();
        var user = new User
        {
            Email = "max-quota@example.test",
            FullName = "Тест MAX",
            PasswordHash = "hash",
            Role = new Role { Name = "max-quota-test", Description = "Тест лимита" },
            IsActive = true,
            IsApproved = true,
        };
        var link = new MaxRecipientLink
        {
            User = user,
            MaxUserId = 7001,
            Status = MaxRecipientLinkStatuses.Verified,
            VerifiedAt = clock.GetUtcNow().UtcDateTime,
            LinkTokenHash = Guid.NewGuid().ToString("N"),
        };
        firstDb.MaxRecipientLinks.Add(link);
        await firstDb.SaveChangesAsync();
        var request = new MaxQueueRequest(user.Id, MaxMessengerScenarios.Notifications, "pg:quota:1", string.Empty,
            "Открыть CRM", "https://crm.example.test/", UserNotificationTypes.PaymentChanged);
        await new MaxOutboxService(firstDb, settings, protection, clock).QueueAsync(request, CancellationToken.None);
        var api = new BlockingMaxApi();
        var firstWorker = new MaxOutboxProcessor(firstDb, settings, api, protection, clock, NullLogger<MaxOutboxProcessor>.Instance);
        var secondWorker = new MaxOutboxProcessor(secondDb, settings, api, protection, clock, NullLogger<MaxOutboxProcessor>.Instance);
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(30));
        var firstRun = firstWorker.ProcessBatchAsync(timeout.Token);
        MaxOutboxMessage deferred;
        try
        {
            await api.Started.Task.WaitAsync(timeout.Token);
            if (crossesMidnight)
                clock.Now = clock.Now.AddSeconds(2);
            var expected = new DateTime(2026, 10, crossesMidnight ? 23 : 22, 17, 0, 0, DateTimeKind.Utc);
            deferred = await new MaxOutboxService(secondDb, settings, protection, clock).QueueAsync(
                request with { EventKey = "pg:quota:2" }, timeout.Token);
            Assert.Equal(expected, deferred.NextAttemptAt);
            // Старый worker, изменение тихих часов или ручной retry могут оставить
            // просроченную запись: даже тогда активная отправка уже занимает лимит.
            deferred.NextAttemptAt = clock.GetUtcNow().UtcDateTime;
            await secondDb.SaveChangesAsync(timeout.Token);

            Assert.Equal(1, await secondWorker.ProcessBatchAsync(timeout.Token));
            Assert.Equal(1, api.Calls);
            Assert.Equal(MaxOutboxStatuses.Queued, deferred.Status);
            Assert.Equal(0, deferred.AttemptCount);
            Assert.Equal(expected, deferred.NextAttemptAt);
        }
        finally
        {
            api.Release.TrySetResult();
            await firstRun;
        }

        clock.Now = new DateTimeOffset(deferred.NextAttemptAt);
        Assert.Equal(1, await secondWorker.ProcessBatchAsync(timeout.Token));
        Assert.Equal(2, api.Calls);
        Assert.Equal(2, await secondDb.MaxOutboxMessages.CountAsync(item => item.Status == MaxOutboxStatuses.Sent));
    }

    [Theory]
    [InlineData(UserNotificationTypes.TaskReminder, "task-reminder-duplicate")]
    [InlineData(UserNotificationTypes.TaskCompleted, "task-completion-duplicate")]
    [InlineData(UserNotificationTypes.TaskCancelled, "task-cancellation-duplicate")]
    public async Task ConcurrentWorkersStartingDifferentRowsForTheSameTaskEventCallMaxOnce(string notificationType, string cancellationCode)
    {
        await using var lease = await databases.CreateDatabaseAsync("pp_max_task_duplicate_");
        var race = new ReminderStartRace();
        var options = new DbContextOptionsBuilder<PostgreSqlPaymentContext>().UseNpgsql(lease.ConnectionString)
            .AddInterceptors(race).Options;
        await using var firstDb = new PostgreSqlPaymentContext(options, useObjectAuditModel: false);
        await using var secondDb = new PostgreSqlPaymentContext(options, useObjectAuditModel: false);
        var clock = new MutableTimeProvider(new DateTimeOffset(2026, 11, 13, 6, 0, 0, TimeSpan.Zero));
        var settings = new FixedMaxSettings(dailyLimit: 2);
        var protection = new EphemeralDataProtectionProvider();
        var configuration = new ConfigurationBuilder().AddInMemoryCollection(
            new Dictionary<string, string?> { ["App:FrontendUrl"] = "https://crm.example.test/" }).Build();
        var user = new User
        {
            Email = "max-reminder-duplicate@example.test",
            FullName = "Тест повторного напоминания MAX",
            PasswordHash = "hash",
            Role = new Role { Name = "max-reminder-duplicate-test", Description = "Тест" },
            IsActive = true,
            IsApproved = true,
        };
        var link = new MaxRecipientLink
        {
            User = user,
            MaxUserId = 7001,
            Status = MaxRecipientLinkStatuses.Verified,
            VerifiedAt = clock.Now.UtcDateTime,
            LinkTokenHash = Guid.NewGuid().ToString("N"),
        };
        firstDb.MaxRecipientLinks.Add(link);
        await firstDb.SaveChangesAsync();
        firstDb.RolePermissions.Add(new RolePermission
        {
            RoleId = user.RoleId,
            Section = RolePermissionCatalog.Tasks,
            CanView = true,
            ViewScope = DataVisibilityScope.Own,
        });
        var task = new TaskJournalItem
        {
            Title = "Задача с повторным напоминанием",
            ObjectName = "Тест MAX",
            AssigneeUserId = user.Id,
            DueAt = clock.Now.UtcDateTime,
            ChannelsJson = """["inApp"]""",
            RemindersJson = """["atDue"]""",
        };
        if (notificationType == UserNotificationTypes.TaskCompleted)
        {
            task.Status = "done";
            task.AuthorUserId = user.Id;
        }
        if (notificationType == UserNotificationTypes.TaskCancelled) task.Status = "cancelled";
        firstDb.TaskJournalItems.Add(task);
        await firstDb.SaveChangesAsync();
        var eventKey = notificationType switch
        {
            UserNotificationTypes.TaskCompleted => $"task:{task.Id}:completed",
            UserNotificationTypes.TaskCancelled => $"task:{task.Id}:cancelled:отменена:{task.StatusTransitionToken}",
            _ => FormattableString.Invariant($"task:{task.Id}:reminder:atDue:{task.DueAt:yyyyMMddHHmmss}"),
        };
        var first = await new MaxOutboxService(firstDb, settings, protection, clock, configuration).QueueAsync(
            new MaxQueueRequest(user.Id, MaxMessengerScenarios.Notifications, eventKey, string.Empty,
                "Открыть задачу", $"https://crm.example.test/tasks/{task.Id}", notificationType, TaskId: task.Id),
            CancellationToken.None);
        var duplicate = new MaxOutboxMessage
        {
            EventKey = first.EventKey,
            Scenario = first.Scenario,
            TaskId = task.Id,
            RecipientUserId = user.Id,
            RecipientLinkId = link.Id,
            ProtectedText = first.ProtectedText,
            ProtectedActionUrl = first.ProtectedActionUrl,
            IdempotencyKey = Guid.NewGuid().ToString("N"),
            CreatedAt = clock.Now.UtcDateTime,
            UpdatedAt = clock.Now.UtcDateTime,
            NextAttemptAt = clock.Now.UtcDateTime.AddMinutes(1),
        };
        firstDb.MaxOutboxMessages.Add(duplicate);
        await firstDb.SaveChangesAsync();
        firstDb.ChangeTracker.Clear();
        var api = new BlockingMaxApi();
        api.Release.TrySetResult();
        var firstWorker = new MaxOutboxProcessor(firstDb, settings, api, protection, clock,
            NullLogger<MaxOutboxProcessor>.Instance, configuration);
        var secondWorker = new MaxOutboxProcessor(secondDb, settings, api, protection, clock,
            NullLogger<MaxOutboxProcessor>.Instance, configuration);

        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(30));
        var firstRun = firstWorker.ProcessBatchAsync(timeout.Token);
        try
        {
            await race.FirstStartWrite.Task.WaitAsync(timeout.Token);
            await secondDb.MaxOutboxMessages.Where(item => item.Id == duplicate.Id)
                .ExecuteUpdateAsync(update => update.SetProperty(item => item.NextAttemptAt, clock.Now.UtcDateTime), timeout.Token);
            Assert.Equal(1, await secondWorker.ProcessBatchAsync(timeout.Token));
        }
        finally
        {
            race.BothStartWrites.TrySetResult();
            await firstRun;
        }

        Assert.Equal(1, await firstRun);
        Assert.Equal(2, race.StartWrites);
        Assert.Equal(1, api.Calls);
        // PostgreSQL can abort one start transaction. The next pass recovers its unstarted claim.
        clock.Now = clock.Now.AddMinutes(6);
        secondDb.ChangeTracker.Clear();
        await secondWorker.ProcessBatchAsync(timeout.Token);
        var rows = await secondDb.MaxOutboxMessages.AsNoTracking().ToListAsync(timeout.Token);
        Assert.Equal(2, rows.Count);
        Assert.NotNull(Assert.Single(rows, row => row.Status == MaxOutboxStatuses.Sent).SentAt);
        var cancelled = Assert.Single(rows, row => row.Status == MaxOutboxStatuses.Cancelled);
        Assert.Equal(cancellationCode, cancelled.LastErrorCode);
        Assert.Null(cancelled.SentAt);
        Assert.Equal(1, api.Calls);
    }

    private sealed class ReminderStartRace : DbCommandInterceptor
    {
        private int _startWrites;
        public int StartWrites => Volatile.Read(ref _startWrites);
        public TaskCompletionSource FirstStartWrite { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public TaskCompletionSource BothStartWrites { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public override async ValueTask<InterceptionResult<int>> NonQueryExecutingAsync(DbCommand command,
            CommandEventData eventData, InterceptionResult<int> result, CancellationToken cancellationToken = default)
        {
            if (command.CommandText.StartsWith("UPDATE \"MaxOutboxMessages\"", StringComparison.Ordinal)
                && (command.CommandText.Contains($"'{UnknownDeliveryError}'", StringComparison.Ordinal)
                    || command.Parameters.Cast<DbParameter>().Any(parameter => Equals(parameter.Value, UnknownDeliveryError))))
            {
                if (Interlocked.Increment(ref _startWrites) == 1)
                {
                    FirstStartWrite.TrySetResult();
                    await BothStartWrites.Task.WaitAsync(cancellationToken);
                }
                else
                {
                    BothStartWrites.TrySetResult();
                }
            }
            return result;
        }
    }

    private sealed class MutableTimeProvider(DateTimeOffset now) : TimeProvider
    {
        public DateTimeOffset Now { get; set; } = now;
        public override DateTimeOffset GetUtcNow() => Now;
    }

    private sealed class FixedMaxSettings(int dailyLimit = 1) : IMaxNotificationService
    {
        public Task<MaxRuntimeSettings> GetRuntimeSettingsAsync(CancellationToken cancellationToken = default)
            => Task.FromResult(new MaxRuntimeSettings(true, false, "test-token", "test-secret", true, false, false, false,
                false, new TimeOnly(20, 0), new TimeOnly(9, 0), "Asia/Novosibirsk", dailyLimit, 30));
        public Task<MaxNotificationDiagnosticsDto> GetSettingsAsync(CancellationToken cancellationToken = default)
            => throw new NotSupportedException();
        public Task<MaxNotificationDiagnosticsDto> UpdateSettingsAsync(UpdateMaxNotificationSettingsRequest request, CancellationToken cancellationToken = default)
            => throw new NotSupportedException();
    }

    private sealed class BlockingMaxApi : IMaxApiClient
    {
        private int _calls;
        public int Calls => Volatile.Read(ref _calls);
        public TaskCompletionSource Started { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public TaskCompletionSource Release { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public async Task<MaxApiResult> SendTextAsync(long userId, string text, string botToken, string? actionText = null,
            Uri? actionUrl = null, CancellationToken cancellationToken = default)
        {
            var call = Interlocked.Increment(ref _calls);
            Started.TrySetResult();
            await Release.Task.WaitAsync(cancellationToken);
            return new MaxApiResult(true, $"test-message-{call}");
        }
        public Task<MaxApiResult> CheckHealthAsync(string botToken, CancellationToken cancellationToken = default) => throw new NotSupportedException();
        public Task<MaxUploadSlotResult> CreateUploadSlotAsync(string mediaType, string botToken, CancellationToken cancellationToken = default) => throw new NotSupportedException();
    }
}
