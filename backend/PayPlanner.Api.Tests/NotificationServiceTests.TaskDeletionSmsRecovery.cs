using System.Text.Json;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services.Notifications;
using Xunit;

namespace PayPlanner.Api.Tests;

public partial class NotificationServiceTests
{
    [Theory]
    [InlineData("quarantine")]
    [InlineData("recover-key")]
    [InlineData("park-key")]
    public async Task DurableTaskDeletionSms_SeparatesQuarantineFromUnavailableProtection(string scenario)
    {
        await using var connection = new SqliteConnection("Data Source=:memory:");
        await connection.OpenAsync();
        PaymentContext Open() => new(new DbContextOptionsBuilder<PaymentContext>().UseSqlite(connection).Options);
        await using (var setup = Open()) await setup.Database.EnsureCreatedAsync();
        await AssertTaskDeletionSmsRecoveryClassificationAsync(Open, scenario);
    }

    internal static async Task AssertTaskDeletionSmsRecoveryClassificationAsync(Func<PaymentContext> open, string scenario)
    {
        var now = DateTimeOffset.FromUnixTimeSeconds(DateTimeOffset.UtcNow.ToUnixTimeSeconds());
        var clock = new TaskDeletionSmsRecoveryClock(now);
        var activeKeys = new EphemeralDataProtectionProvider();
        var unavailableKeys = new EphemeralDataProtectionProvider();
        var protector = activeKeys.CreateProtector("PayPlanner.Notifications.TaskDeletionSms.v1");
        var sms = new RecordingSmsNotificationService();
        var configuration = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
        {
            [TaskDeletionSmsConfigurationKey] = "true",
        }).Build();

        Guid healthyId;
        string originalCiphertext;
        await using (var setup = open())
        {
            var user = await CreateUserAsync(setup, "delete-recovery-classification@example.test", phoneNumber: "+79993330044");
            setup.UserSettings.Add(new UserSetting
            {
                UserId = user.Id,
                Key = UserNotificationPreferenceSettings.SettingKey,
                Value = UserNotificationPreferenceSettings.Serialize(UserNotificationPreferenceSettings.Empty),
            });

            var healthy = Intent(user.Id, 101, now.AddMinutes(-10));
            healthyId = healthy.Id;
            originalCiphertext = Protected(healthy, user.Id);
            healthy.ProtectedMessage = originalCiphertext;
            setup.TaskDeletionSmsIntents.Add(healthy);
            if (scenario == "quarantine")
            {
                for (var index = 0; index < 50; index++)
                {
                    var poison = Intent(user.Id, 102 + index, now.AddMinutes(-1));
                    poison.LeaseToken = Guid.NewGuid().ToString("N");
                    poison.LeaseUntil = now.AddMinutes(-1).UtcDateTime;
                    poison.ProtectedMessage = (index % 3) switch
                    {
                        0 => protector.Protect("{"),
                        1 => Protected(poison, user.Id + 1),
                        _ => Protected(poison, user.Id),
                    };
                    if (index % 3 == 2) poison.SenderIdsJson = index % 2 == 0 ? "{" : "[null,17]";
                    setup.TaskDeletionSmsIntents.Add(poison);
                }
            }
            await setup.SaveChangesAsync();
        }

        if (scenario == "quarantine")
        {
            // An entire page of expired claims must not displace earlier due untouched work.
            await ProcessAsync(activeKeys);
            Assert.Single(sms.Messages);
            clock.Now = now.AddMinutes(3);
            await ProcessAsync(activeKeys);
            Assert.Single(sms.Messages);
            await using var verified = open();
            var quarantined = await verified.TaskDeletionSmsIntents.AsNoTracking().Where(item => item.Id != healthyId).ToArrayAsync();
            Assert.Equal(50, quarantined.Length);
            Assert.Equal(34, quarantined.Count(item => item.FailureCode == "invalid-payload"));
            Assert.Equal(16, quarantined.Count(item => item.FailureCode == "invalid-sender-selection"));
            Assert.All(quarantined, item =>
            {
                Assert.NotNull(item.CompletedAt);
                Assert.Null(item.ProtectedMessage);
                Assert.Null(item.SenderIdsJson);
                Assert.Null(item.LeaseToken);
            });
            Assert.Single(await verified.NotificationDeliveries.ToArrayAsync());
            return;
        }

        await ProcessAsync(unavailableKeys);
        var waiting = await ReadAsync();
        Assert.Equal("protection-unavailable", waiting.FailureCode);
        Assert.Equal(1, waiting.FailedAttempts);
        Assert.Equal(now.AddMinutes(1).UtcDateTime, waiting.NextAttemptAt);
        Assert.Equal(originalCiphertext, waiting.ProtectedMessage);
        Assert.Null(waiting.CompletedAt);
        Assert.Null(waiting.BlockedAt);
        Assert.Null(waiting.LeaseUntil);
        await ProcessAsync(activeKeys);
        Assert.Empty(sms.Messages);

        if (scenario == "recover-key")
        {
            clock.Now = now.AddMinutes(2);
            await ProcessAsync(activeKeys);
            var recovered = await ReadAsync();
            Assert.NotNull(recovered.CompletedAt);
            Assert.Null(recovered.ProtectedMessage);
            Assert.Null(recovered.FailureCode);
            Assert.Single(sms.Messages);
        }
        else
        {
            for (var attempt = 2; attempt <= 5; attempt++)
            {
                clock.Now = clock.Now.AddHours(4);
                await ProcessAsync(unavailableKeys);
                Assert.Equal(attempt, (await ReadAsync()).FailedAttempts);
            }
            clock.Now = clock.Now.AddDays(1);
            await ProcessAsync(activeKeys);
            var parked = await ReadAsync();
            Assert.Equal("protection-unavailable", parked.FailureCode);
            Assert.NotNull(parked.BlockedAt);
            Assert.Null(parked.CompletedAt);
            Assert.Equal(originalCiphertext, parked.ProtectedMessage);
            Assert.Empty(sms.Messages);
        }

        async Task ProcessAsync(IDataProtectionProvider keys)
        {
            await using var db = open();
            var notifications = new NotificationService(db, configuration, new RecordingEmailService(), new RecordingTelegramService(),
                NullLogger<NotificationService>.Instance, smsService: sms, timeProvider: clock, dataProtection: keys);
            await ProcessTaskDeletionSmsBatchAsync(notifications);
        }

        async Task<TaskDeletionSmsIntent> ReadAsync()
        {
            await using var db = open();
            return await db.TaskDeletionSmsIntents.AsNoTracking().SingleAsync(item => item.Id == healthyId);
        }

        static TaskDeletionSmsIntent Intent(int userId, int taskId, DateTimeOffset due) => new()
        {
            Id = Guid.NewGuid(),
            RecipientUserId = userId,
            TaskId = taskId,
            EventKey = $"task:{taskId}:cancelled:удалена",
            CreatedAt = due.UtcDateTime,
            NextAttemptAt = due.UtcDateTime,
        };

        string Protected(TaskDeletionSmsIntent intent, int userId) => protector.Protect(JsonSerializer.Serialize(new
        {
            intentId = intent.Id,
            userId,
            salesRequestId = (int?)null,
            eventKey = intent.EventKey,
            subject = "Удаление",
            body = "Синтетическое уведомление.",
            isSensitive = false,
        }));
    }

    private sealed class TaskDeletionSmsRecoveryClock(DateTimeOffset now) : TimeProvider
    {
        public DateTimeOffset Now { get; set; } = now;
        public override DateTimeOffset GetUtcNow() => Now;
    }
}
