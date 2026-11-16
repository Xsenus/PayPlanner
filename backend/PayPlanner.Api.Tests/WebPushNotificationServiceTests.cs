using System.Data.Common;
using System.Text.Json;
using System.Net;
using System.Text;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Notifications;
using Xunit;

namespace PayPlanner.Api.Tests;

public class WebPushNotificationServiceTests
{
    [Fact]
    public async Task SendUserNotificationAsync_LoadsCompletedEndpointsOnceForAllSubscriptions()
    {
        var interceptor = new RecordingCommandInterceptor();
        await using var db = await CreateContextAsync(interceptor);
        var user = await CreateUserWithSubscriptionAsync(db, "multi-device-push@example.com");
        for (var index = 1; index < 12; index++)
        {
            db.UserPushSubscriptions.Add(new UserPushSubscription
            {
                UserId = user.Id,
                Endpoint = $"https://push.example/multi-device-{index}",
                P256dh = "p256dh",
                Auth = "auth",
                Browser = "Chrome",
                Platform = "Windows",
                DeviceName = $"Устройство {index}",
                UserAgent = "Test",
                IsActive = true,
                CreatedAt = DateTime.UtcNow,
                UpdatedAt = DateTime.UtcNow,
                LastSeenAt = DateTime.UtcNow,
            });
        }

        await db.SaveChangesAsync();
        var endpoints = await db.UserPushSubscriptions
            .Where(subscription => subscription.UserId == user.Id)
            .OrderBy(subscription => subscription.Id)
            .Select(subscription => subscription.Endpoint)
            .ToArrayAsync();
        var notification = CreateNotification(user.Id, new UserNotification
        {
            Type = UserNotificationTypes.TaskAssigned,
            EventKey = "task:multi-device:assigned",
            Title = "Новая задача",
            BodyPreview = "Проверьте задачу.",
            Tone = "blue",
            ObjectType = "task",
            ObjectId = 101,
        });
        db.UserNotifications.Add(notification);
        db.NotificationDeliveries.AddRange(
            new NotificationDelivery
            {
                EventKey = notification.EventKey,
                Channel = NotificationChannels.WebPush,
                SenderName = "Web Push",
                RecipientUserId = user.Id,
                RecipientAddress = endpoints[0],
                Subject = notification.Title,
                BodyPreview = notification.BodyPreview,
                Status = NotificationDeliveryStatus.Sent,
                CreatedAt = DateTime.UtcNow.AddMinutes(-5),
                SentAt = DateTime.UtcNow.AddMinutes(-5),
            },
            new NotificationDelivery
            {
                EventKey = notification.EventKey,
                Channel = NotificationChannels.WebPush,
                SenderName = "Web Push",
                RecipientUserId = user.Id,
                RecipientAddress = endpoints[1],
                Subject = notification.Title,
                BodyPreview = notification.BodyPreview,
                Status = NotificationDeliveryStatus.Failed,
                Error = "Temporary failure",
                CreatedAt = DateTime.UtcNow.AddMinutes(-5),
            });
        await db.SaveChangesAsync();
        interceptor.ReaderCommands.Clear();
        var service = CreateService(db);

        await service.SendUserNotificationAsync(notification);

        var selectCommands = interceptor.ReaderCommands
            .Where(command => command.StartsWith("SELECT", StringComparison.Ordinal))
            .ToArray();
        Assert.Equal(2, selectCommands.Length);
        Assert.Single(selectCommands, command =>
            command.Contains("NotificationDeliveries", StringComparison.Ordinal)
            && command.Contains("RecipientAddress", StringComparison.Ordinal));
        var deliveries = await db.NotificationDeliveries
            .Where(delivery => delivery.EventKey == notification.EventKey)
            .ToListAsync();
        Assert.Equal(13, deliveries.Count);
        Assert.Single(deliveries, delivery => delivery.RecipientAddress == endpoints[0]);
        Assert.Equal(2, deliveries.Count(delivery => delivery.RecipientAddress == endpoints[1]));
    }

    [Fact]
    public async Task SendUserNotificationAsync_SanitizesFinancialPayloadInDeliveryLogWhenServerIsNotReady()
    {
        await using var db = await CreateContextAsync();
        var user = await CreateUserWithSubscriptionAsync(db, "finance-push@example.com");
        var notification = CreateNotification(user.Id, new UserNotification
        {
            Type = UserNotificationTypes.PaymentAdvanceReviewRequired,
            EventKey = "payment:42:advance-review",
            Title = "Проверьте платеж 125 000 ₽",
            BodyPreview = "Платеж от Иванов Иван на сумму 125 000 ₽ требует решения по авансу.",
            Tone = "rose",
            ObjectType = "payment",
            ObjectId = 42,
        });
        db.UserNotifications.Add(notification);
        await db.SaveChangesAsync();

        var service = CreateService(db);

        await service.SendUserNotificationAsync(notification);

        var delivery = await db.NotificationDeliveries.SingleAsync();
        Assert.Equal(NotificationChannels.WebPush, delivery.Channel);
        Assert.Equal("Финансовое уведомление PayPlanner", delivery.Subject);
        Assert.Equal("Откройте CRM, чтобы посмотреть детали финансового события после проверки прав доступа.", delivery.BodyPreview);
        Assert.DoesNotContain("125 000", delivery.Subject + delivery.BodyPreview, StringComparison.Ordinal);
        Assert.DoesNotContain("Иванов", delivery.Subject + delivery.BodyPreview, StringComparison.Ordinal);
        Assert.Equal(NotificationDeliveryStatus.Skipped, delivery.Status);
    }

    [Theory]
    [InlineData(UserNotificationTypes.PaymentAssigned, "payment")]
    [InlineData(UserNotificationTypes.InvoiceChanged, "invoice")]
    [InlineData(UserNotificationTypes.ActChanged, "act")]
    [InlineData(UserNotificationTypes.ContractChanged, "contract")]
    public async Task SendUserNotificationAsync_SanitizesFinancialObjectTypesInDeliveryLogWhenServerIsNotReady(
        string notificationType,
        string objectType)
    {
        await using var db = await CreateContextAsync();
        var user = await CreateUserWithSubscriptionAsync(db, $"finance-{objectType}-push@example.com");
        var notification = CreateNotification(user.Id, new UserNotification
        {
            Type = notificationType,
            EventKey = $"{objectType}:42:sensitive",
            Title = "Изменение по Иванову на 125 000 ₽",
            BodyPreview = "Иванов Иван: сумма 125 000 ₽, счет №77, договор D-77.",
            Tone = "amber",
            ObjectType = objectType,
            ObjectId = 42,
        });
        db.UserNotifications.Add(notification);
        await db.SaveChangesAsync();

        var service = CreateService(db);

        await service.SendUserNotificationAsync(notification);

        var delivery = await db.NotificationDeliveries.SingleAsync();
        Assert.Equal("Финансовое уведомление PayPlanner", delivery.Subject);
        Assert.Equal("Откройте CRM, чтобы посмотреть детали финансового события после проверки прав доступа.", delivery.BodyPreview);
        Assert.DoesNotContain("125 000", delivery.Subject + delivery.BodyPreview, StringComparison.Ordinal);
        Assert.DoesNotContain("Иванов", delivery.Subject + delivery.BodyPreview, StringComparison.Ordinal);
        Assert.DoesNotContain("№77", delivery.Subject + delivery.BodyPreview, StringComparison.Ordinal);
        Assert.Equal(NotificationDeliveryStatus.Skipped, delivery.Status);
    }

    [Fact]
    public async Task SendUserNotificationAsync_KeepsTaskPayloadPreviewInDeliveryLogWhenServerIsNotReady()
    {
        await using var db = await CreateContextAsync();
        var user = await CreateUserWithSubscriptionAsync(db, "task-push@example.com");
        var notification = CreateNotification(user.Id, new UserNotification
        {
            Type = UserNotificationTypes.TaskAssigned,
            EventKey = "task:77:assigned",
            Title = "Новая задача: подготовить документы",
            BodyPreview = "Подготовьте документы по делу клиента.",
            Tone = "blue",
            ObjectType = "task",
            ObjectId = 77,
        });
        db.UserNotifications.Add(notification);
        await db.SaveChangesAsync();

        var service = CreateService(db);

        await service.SendUserNotificationAsync(notification);

        var delivery = await db.NotificationDeliveries.SingleAsync();
        Assert.Equal("Новая задача: подготовить документы", delivery.Subject);
        Assert.Equal("Подготовьте документы по делу клиента.", delivery.BodyPreview);
        Assert.Equal(NotificationDeliveryStatus.Skipped, delivery.Status);
    }

    [Fact]
    public async Task SendUserNotificationAsync_PersistsPendingOutboxBeforeCallingPushProvider()
    {
        await using var db = await CreateContextAsync();
        var user = await CreateUserWithSubscriptionAsync(db, "outbox-push@example.com");
        var notification = CreateNotification(user.Id, new UserNotification
        {
            Type = UserNotificationTypes.TaskAssigned,
            EventKey = "task:88:assigned",
            Title = "Новая задача",
            BodyPreview = "Проверьте задачу.",
            Tone = "blue",
            ObjectType = "task",
            ObjectId = 88,
        });
        db.UserNotifications.Add(notification);
        await db.SaveChangesAsync();

        var service = new FailingWebPushNotificationService(db, notification.EventKey);

        await service.SendUserNotificationAsync(notification);

        Assert.True(service.PendingDeliveryWasPersistedBeforeSend);
        using var payload = JsonDocument.Parse(service.CapturedPayload);
        Assert.Equal(NotificationPriorities.High, payload.RootElement.GetProperty("priority").GetString());
        var delivery = await db.NotificationDeliveries.SingleAsync();
        Assert.Equal(NotificationDeliveryStatus.Failed, delivery.Status);
        Assert.Contains("Simulated push provider failure", delivery.Error, StringComparison.Ordinal);
    }

    [Fact]
    public async Task SendUserNotificationAsync_TruncatesLargePayloadBeforeCallingPushProvider()
    {
        await using var db = await CreateContextAsync();
        var user = await CreateUserWithSubscriptionAsync(db, "large-payload-push@example.com");
        var notification = CreateNotification(user.Id, new UserNotification
        {
            Type = UserNotificationTypes.TaskChanged,
            EventKey = "task:91:large-payload",
            Title = new string('Т', 600),
            BodyPreview = new string('Д', 6000),
            Tone = "amber",
            ObjectType = "task",
            ObjectId = 91,
        });
        db.UserNotifications.Add(notification);
        await db.SaveChangesAsync();

        var service = new FailingWebPushNotificationService(db, notification.EventKey);

        await service.SendUserNotificationAsync(notification);

        Assert.True(Encoding.UTF8.GetByteCount(service.CapturedPayload) <= 3000);
        using var payload = JsonDocument.Parse(service.CapturedPayload);
        Assert.EndsWith("...", payload.RootElement.GetProperty("body").GetString(), StringComparison.Ordinal);
    }

    [Theory]
    [InlineData(UserNotificationTypes.TaskAssigned, "task", 88, null, "{}", "/tasks/88")]
    [InlineData(UserNotificationTypes.PaymentAssigned, "payment", 42, null, "{}", "/payments/42")]
    [InlineData(UserNotificationTypes.InvoiceChanged, "invoice", 43, null, "{}", "/invoices/43")]
    [InlineData(UserNotificationTypes.ActChanged, "act", 44, null, "{}", "/acts/44")]
    [InlineData(UserNotificationTypes.ContractChanged, "contract", 45, null, "{}", "/contracts/45")]
    [InlineData(UserNotificationTypes.CaseInactivityReminder, "case", 46, null, "{}", "/cases/46")]
    [InlineData(UserNotificationTypes.CaseDocument, "case", 47, null, "{\"clientCaseDocumentId\":901}", "/cases/47?ppCaseTab=documents")]
    [InlineData(UserNotificationTypes.CourtHearing, "case", 48, null, "{\"courtEventId\":902}", "/cases/48?ppCaseTab=court")]
    public async Task SendUserNotificationAsync_PayloadContainsDirectCrmUrl(
        string notificationType,
        string objectType,
        int objectId,
        int? taskJournalItemId,
        string metadataJson,
        string expectedUrl)
    {
        await using var db = await CreateContextAsync();
        var user = await CreateUserWithSubscriptionAsync(db, $"push-url-{objectId}@example.com");
        var notification = CreateNotification(user.Id, new UserNotification
        {
            Type = notificationType,
            EventKey = $"{objectType}:{objectId}:url",
            Title = "Новое уведомление",
            BodyPreview = "Откройте связанный объект.",
            Tone = "blue",
            ObjectType = objectType,
            ObjectId = objectId,
            TaskJournalItemId = taskJournalItemId,
            MetadataJson = metadataJson,
        });
        db.UserNotifications.Add(notification);
        await db.SaveChangesAsync();

        var service = new FailingWebPushNotificationService(db, notification.EventKey);

        await service.SendUserNotificationAsync(notification);

        using var payload = JsonDocument.Parse(service.CapturedPayload);
        Assert.Equal(expectedUrl, payload.RootElement.GetProperty("url").GetString());
    }

    [Fact]
    public async Task SendUserNotificationAsync_DeactivatesDeadSubscriptionWhenPushProviderReturnsGone()
    {
        await using var db = await CreateContextAsync();
        var user = await CreateUserWithSubscriptionAsync(db, "dead-subscription-push@example.com");
        var subscription = await db.UserPushSubscriptions.SingleAsync(item => item.UserId == user.Id);
        var notification = CreateNotification(user.Id, new UserNotification
        {
            Type = UserNotificationTypes.TaskAssigned,
            EventKey = "task:89:assigned",
            Title = "Новая задача",
            BodyPreview = "Проверьте задачу.",
            Tone = "blue",
            ObjectType = "task",
            ObjectId = 89,
        });
        db.UserNotifications.Add(notification);
        await db.SaveChangesAsync();

        var service = new DeadSubscriptionWebPushNotificationService(db, HttpStatusCode.Gone);

        await service.SendUserNotificationAsync(notification);

        var delivery = await db.NotificationDeliveries.SingleAsync();
        Assert.Equal(NotificationDeliveryStatus.Failed, delivery.Status);
        Assert.Contains("Push subscription is gone", delivery.Error, StringComparison.Ordinal);
        await db.Entry(subscription).ReloadAsync();
        Assert.False(subscription.IsActive);
        Assert.NotNull(subscription.RevokedAt);
        Assert.NotNull(subscription.LastErrorAt);
        Assert.Contains("Push subscription is gone", subscription.LastError, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("done", true, "current", false, false)]
    [InlineData("cancelled", true, "current", false, false)]
    [InlineData("new", false, "current", false, false)]
    [InlineData("new", true, "current", true, false)]
    [InlineData("done", true, "current", false, true)]
    [InlineData("new", false, "current", false, true)]
    [InlineData("new", true, "current", true, true)]
    [InlineData("new", true, "legacy", false, false)]
    [InlineData("new", true, "legacy", false, true)]
    [InlineData("new", true, "changed-deadline", false, false)]
    [InlineData("new", true, "expired-window", false, true)]
    [InlineData("new", true, "disabled-channel", false, false)]
    [InlineData("new", true, "removed-reminder", false, true)]
    [InlineData("new", true, "wrong-task", false, true)]
    [InlineData("new", true, "current-local-day", true, true)]
    [InlineData("new", true, "daily-no-metadata", false, false)]
    [InlineData("new", true, "daily-no-source-deadline", false, true)]
    [InlineData("new", true, "ordinary-no-source-deadline", true, true)]
    [InlineData("new", true, "daily-deadline-moved", false, false)]
    [InlineData("new", true, "daily-deadline-moved", false, true)]
    [InlineData("new", true, "previous-local-day", false, true)]
    [InlineData("new", true, "task-access-revoked", false, false)]
    [InlineData("new", true, "task-access-revoked", false, true)]
    [InlineData("new", true, "user-deactivated", false, false)]
    [InlineData("new", true, "approval-revoked", false, true)]
    [InlineData("new", true, "personal-push-disabled", false, false)]
    [InlineData("new", true, "personal-push-disabled", false, true)]
    [InlineData("new", true, "role-reminders-disabled", false, true)]
    [InlineData("new", true, "task-access-allowed", true, true)]
    [InlineData("new", true, "closed-during-time-zone", false, false)]
    [InlineData("new", true, "closed-during-time-zone", false, true)]
    [InlineData("new", true, "unassigned-during-time-zone", false, false)]
    [InlineData("new", true, "unassigned-during-time-zone", false, true)]
    [InlineData("new", true, "midnight-during-time-zone", false, false)]
    [InlineData("new", true, "midnight-during-time-zone", false, true)]
    public async Task TaskReminder_WebPushChecksCurrentTask(string status, bool assigned, string schedule, bool shouldSend, bool retry)
    {
        var timeZoneChange = schedule.EndsWith("-during-time-zone", StringComparison.Ordinal)
            ? new DailyReminderTimeZoneInterceptor(schedule) : null;
        await using var db = await CreateContextAsync(timeZoneChange);
        var user = await CreateUserWithSubscriptionAsync(db, "reminder-push@example.com");
        var subscription = await db.UserPushSubscriptions.SingleAsync();
        var dueAt = new DateTime(2026, 6, 4, 10, 0, 0, DateTimeKind.Utc);
        var dailyOverdue = timeZoneChange is not null
            || schedule is "current-local-day" or "previous-local-day" or "daily-deadline-moved"
                or "daily-no-metadata" or "daily-no-source-deadline";
        if (dailyOverdue)
        {
            db.UserSettings.Add(new UserSetting
            {
                UserId = user.Id,
                Key = CalendarTimeZoneHelper.UserTimeZoneSettingKey,
                Value = "Asia/Novosibirsk",
            });
        }
        var task = new TaskJournalItem
        {
            Title = "Тестовое напоминание",
            ObjectName = "Тестовый объект",
            Status = "new",
            AssigneeUserId = user.Id,
            DueAt = dueAt,
            RemindersJson = dailyOverdue ? """["dailyOverdue"]""" : """["before15m"]""",
            ChannelsJson = """["inApp"]""",
        };
        db.TaskJournalItems.Add(task);
        await db.SaveChangesAsync();
        var notification = CreateNotification(user.Id, new UserNotification
        {
            Type = UserNotificationTypes.TaskReminder,
            EventKey = schedule switch
            {
                "legacy" => $"task:{task.Id}:reminder",
                "wrong-task" => $"task:{task.Id + 1}:reminder:before15m:20260604100000",
                "previous-local-day" => $"task:{task.Id}:reminder:dailyOverdue:20260604",
                _ when dailyOverdue => $"task:{task.Id}:reminder:dailyOverdue:20260605",
                _ => $"task:{task.Id}:reminder:before15m:20260604100000",
            },
            Title = "Напоминание",
            ObjectType = "task",
            ObjectId = task.Id,
            TaskJournalItemId = task.Id,
            MetadataJson = schedule switch
            {
                "daily-no-metadata" => string.Empty,
                "daily-no-source-deadline" or "ordinary-no-source-deadline" => "{}",
                _ => JsonSerializer.Serialize(new { dueAt }),
            },
        });
        db.UserNotifications.Add(notification);
        await db.SaveChangesAsync();
        var original = new NotificationDelivery
        {
            EventKey = notification.EventKey,
            Channel = NotificationChannels.WebPush,
            RecipientUserId = user.Id,
            RecipientAddress = subscription.Endpoint,
            Status = NotificationDeliveryStatus.Failed,
        };
        if (retry)
        {
            db.NotificationDeliveries.Add(original);
            await db.SaveChangesAsync();
        }

        task.Status = status;
        task.AssigneeUserId = assigned ? user.Id : null;
        if (schedule is "changed-deadline" or "daily-deadline-moved") task.DueAt = dueAt.AddMinutes(1);
        if (schedule == "disabled-channel") task.ChannelsJson = """["email"]""";
        if (schedule == "removed-reminder") task.RemindersJson = "[]";
        if (schedule == "user-deactivated") user.IsActive = false;
        if (schedule == "approval-revoked") user.IsApproved = false;
        if (schedule is "task-access-revoked" or "task-access-allowed")
        {
            db.RolePermissions.Add(new RolePermission
            {
                RoleId = user.RoleId,
                Section = RolePermissionCatalog.Tasks,
                CanView = schedule == "task-access-allowed",
            });
        }
        if (schedule == "personal-push-disabled")
        {
            db.UserSettings.Add(new UserSetting
            {
                UserId = user.Id,
                Key = UserNotificationPreferenceSettings.SettingKey,
                Value = UserNotificationPreferenceSettings.Serialize(new UserNotificationPreferenceSnapshot(
                    [], new Dictionary<string, IReadOnlyList<string>>
                    {
                        [UserNotificationTypes.TaskReminder] = [NotificationChannels.WebPush],
                    })),
            });
        }
        if (schedule == "role-reminders-disabled")
        {
            db.SystemSettings.Add(new SystemSetting
            {
                Key = RoleNotificationPreferenceSettings.SettingKey,
                Value = RoleNotificationPreferenceSettings.Serialize(new Dictionary<int, UserNotificationPreferenceSnapshot>
                {
                    [user.RoleId] = new([UserNotificationTypes.TaskReminder], new Dictionary<string, IReadOnlyList<string>>()),
                }),
            });
        }
        await db.SaveChangesAsync();
        var now = schedule switch
        {
            "midnight-during-time-zone" => new DateTime(2026, 6, 5, 16, 59, 59, DateTimeKind.Utc),
            _ when dailyOverdue => dueAt.AddHours(8),
            "expired-window" => dueAt,
            _ => dueAt.AddMinutes(-5),
        };
        var clock = new FixedTimeProvider(now);
        if (timeZoneChange is not null)
        {
            timeZoneChange.TaskId = task.Id;
            timeZoneChange.AdvanceClock = () => clock.UtcNow = new DateTimeOffset(now.AddSeconds(1));
        }
        var service = new SuccessfulWebPushNotificationService(db, notification.EventKey, clock);

        if (retry)
        {
            await service.RetryDeliveryAsync(original.Id);
            if (shouldSend)
            {
                Assert.Null(await service.RetryDeliveryAsync(original.Id));
                await service.SendUserNotificationAsync(notification);
            }
        }
        else
        {
            await service.SendUserNotificationAsync(notification);
        }

        Assert.Equal(shouldSend ? NotificationDeliveryStatus.Sent : NotificationDeliveryStatus.Skipped,
            (await db.NotificationDeliveries.SingleAsync(delivery => delivery.Id != original.Id)).Status);
        Assert.Equal(shouldSend ? 1 : 0, service.TransportCalls);
        if (timeZoneChange is not null) Assert.True(timeZoneChange.Triggered);
    }

    [Fact]
    public async Task TaskReminder_WebPushConcurrentRetryAndInitialSendUseTheSameReservation()
    {
        await using var db = await CreateContextAsync();
        var user = await CreateUserWithSubscriptionAsync(db, "reminder-reservation@example.test");
        var subscription = await db.UserPushSubscriptions.SingleAsync();
        var dueAt = new DateTime(2026, 6, 4, 10, 0, 0, DateTimeKind.Utc);
        var task = new TaskJournalItem
        {
            ObjectName = "Дело",
            Title = "Напоминание",
            AssigneeUserId = user.Id,
            DueAt = dueAt,
            ChannelsJson = """["inApp"]""",
            RemindersJson = """["before15m"]""",
        };
        db.TaskJournalItems.Add(task);
        await db.SaveChangesAsync();
        var notification = CreateNotification(user.Id, new UserNotification
        {
            EventKey = $"task:{task.Id}:reminder:before15m:20260604100000",
            Type = UserNotificationTypes.TaskReminder,
            Title = task.Title,
            ObjectType = "task",
            ObjectId = task.Id,
            TaskJournalItemId = task.Id,
            MetadataJson = JsonSerializer.Serialize(new { dueAt }),
        });
        var failed = new NotificationDelivery
        {
            EventKey = notification.EventKey,
            Channel = NotificationChannels.WebPush,
            RecipientUserId = user.Id,
            RecipientAddress = subscription.Endpoint,
            Status = NotificationDeliveryStatus.Failed,
        };
        db.UserNotifications.Add(notification);
        db.NotificationDeliveries.Add(failed);
        await db.SaveChangesAsync();

        var options = new DbContextOptionsBuilder<PaymentContext>().UseSqlite(db.Database.GetDbConnection()).Options;
        await using var retryDb = new PaymentContext(options);
        var started = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var release = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var clock = new FixedTimeProvider(dueAt.AddMinutes(-5));
        var first = new SuccessfulWebPushNotificationService(retryDb, notification.EventKey, clock, async ct =>
        {
            started.TrySetResult();
            await release.Task.WaitAsync(ct);
        });
        var competitor = new SuccessfulWebPushNotificationService(db, notification.EventKey, clock);
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(10));
        var retry = first.RetryDeliveryAsync(failed.Id, timeout.Token);
        try
        {
            await started.Task.WaitAsync(timeout.Token);
            Assert.Null(await competitor.RetryDeliveryAsync(failed.Id, timeout.Token));
            await competitor.SendUserNotificationAsync(notification, timeout.Token);
            Assert.Equal(0, competitor.TransportCalls);
        }
        finally
        {
            release.TrySetResult();
            await retry;
        }

        Assert.Equal(1, first.TransportCalls);
        Assert.Equal(1, await db.NotificationDeliveries.CountAsync(item => item.Status == NotificationDeliveryStatus.Sent));
        Assert.Equal(2, await db.NotificationDeliveries.CountAsync());
    }

    [Fact]
    public async Task SendUserNotificationAsync_DeactivatesSubscriptionWhenVapidCredentialsDoNotMatch()
    {
        await using var db = await CreateContextAsync();
        var user = await CreateUserWithSubscriptionAsync(db, "vapid-mismatch-push@example.com");
        var subscription = await db.UserPushSubscriptions.SingleAsync(item => item.UserId == user.Id);
        var notification = CreateNotification(user.Id, new UserNotification
        {
            Type = UserNotificationTypes.TaskAssigned,
            EventKey = "task:90:assigned",
            Title = "Просроченная задача",
            BodyPreview = "Проверьте задачу.",
            Tone = "red",
            ObjectType = "task",
            ObjectId = 90,
        });
        db.UserNotifications.Add(notification);
        await db.SaveChangesAsync();

        var service = new DeadSubscriptionWebPushNotificationService(
            db,
            HttpStatusCode.Forbidden,
            "Received unexpected response code: 403. Details: the VAPID credentials in the authorization header do not correspond to the credentials used to create the subscriptions.");

        await service.SendUserNotificationAsync(notification);

        var delivery = await db.NotificationDeliveries.SingleAsync();
        Assert.Equal(NotificationDeliveryStatus.Failed, delivery.Status);
        Assert.Contains("VAPID credentials", delivery.Error, StringComparison.Ordinal);
        await db.Entry(subscription).ReloadAsync();
        Assert.False(subscription.IsActive);
        Assert.NotNull(subscription.RevokedAt);
        Assert.NotNull(subscription.LastErrorAt);
        Assert.Contains("VAPID credentials", subscription.LastError, StringComparison.Ordinal);
    }

    [Fact]
    public async Task RetryDeliveryAsync_CreatesPendingOutboxBeforeCallingPushProvider()
    {
        await using var db = await CreateContextAsync();
        var user = await CreateUserWithSubscriptionAsync(db, "retry-push@example.com");
        var subscription = await db.UserPushSubscriptions.SingleAsync(item => item.UserId == user.Id);
        var notification = CreateNotification(user.Id, new UserNotification
        {
            Type = UserNotificationTypes.TaskChanged,
            EventKey = "task:99:changed",
            Title = "Задача изменена",
            BodyPreview = "Проверьте изменения в задаче.",
            Tone = "amber",
            ObjectType = "task",
            ObjectId = 99,
        });
        db.UserNotifications.Add(notification);
        await db.SaveChangesAsync();

        db.NotificationDeliveries.Add(new NotificationDelivery
        {
            EventKey = notification.EventKey,
            Channel = NotificationChannels.WebPush,
            SenderName = "Web Push",
            RecipientUserId = user.Id,
            RecipientAddress = subscription.Endpoint,
            Subject = notification.Title,
            BodyPreview = notification.BodyPreview,
            Status = NotificationDeliveryStatus.Failed,
            Error = "Temporary push provider failure",
            CreatedAt = DateTime.UtcNow.AddMinutes(-30),
        });
        await db.SaveChangesAsync();
        var original = await db.NotificationDeliveries.SingleAsync();
        var service = new SuccessfulWebPushNotificationService(db, original.EventKey);

        var retry = await service.RetryDeliveryAsync(original.Id);

        Assert.NotNull(retry);
        Assert.True(service.PendingRetryWasPersistedBeforeSend);
        Assert.NotEqual(original.Id, retry.Id);
        Assert.Equal(NotificationDeliveryStatus.Sent, retry.Status);
        Assert.StartsWith($"{original.EventKey}:retry:", retry.EventKey, StringComparison.Ordinal);
        await db.Entry(original).ReloadAsync();
        Assert.Equal(NotificationDeliveryStatus.Failed, original.Status);
        await db.Entry(subscription).ReloadAsync();
        Assert.Null(subscription.LastError);
        Assert.Null(subscription.LastErrorAt);
    }

    [Fact]
    public async Task RetryDeliveryAsync_SkipsInactiveSubscription()
    {
        await using var db = await CreateContextAsync();
        var user = await CreateUserWithSubscriptionAsync(db, "inactive-retry-push@example.com");
        var subscription = await db.UserPushSubscriptions.SingleAsync(item => item.UserId == user.Id);
        subscription.IsActive = false;
        subscription.RevokedAt = DateTime.UtcNow;
        var notification = CreateNotification(user.Id, new UserNotification
        {
            Type = UserNotificationTypes.TaskChanged,
            EventKey = "task:100:changed",
            Title = "Задача изменена",
            BodyPreview = "Проверьте изменения в задаче.",
            Tone = "amber",
            ObjectType = "task",
            ObjectId = 100,
        });
        db.UserNotifications.Add(notification);
        db.NotificationDeliveries.Add(new NotificationDelivery
        {
            EventKey = notification.EventKey,
            Channel = NotificationChannels.WebPush,
            SenderName = "Web Push",
            RecipientUserId = user.Id,
            RecipientAddress = subscription.Endpoint,
            Subject = notification.Title,
            BodyPreview = notification.BodyPreview,
            Status = NotificationDeliveryStatus.Failed,
            Error = "Subscription gone",
            CreatedAt = DateTime.UtcNow.AddMinutes(-30),
        });
        await db.SaveChangesAsync();
        var original = await db.NotificationDeliveries.SingleAsync();
        var service = new SuccessfulWebPushNotificationService(db, original.EventKey);

        var ex = await Assert.ThrowsAsync<InvalidOperationException>(() => service.RetryDeliveryAsync(original.Id));

        Assert.Equal("WebPushSubscriptionInactive", ex.Message);
        Assert.Equal(1, await db.NotificationDeliveries.CountAsync());
    }

    private static WebPushNotificationService CreateService(PaymentContext db)
    {
        var configuration = new ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?>
            {
                ["WebPush:Enabled"] = "true",
                ["WebPush:PublicKey"] = "",
                ["WebPush:PrivateKey"] = "",
                ["WebPush:Subject"] = "",
            })
            .Build();

        return new WebPushNotificationService(
            db,
            configuration,
            NullLogger<WebPushNotificationService>.Instance);
    }

    private static async Task<User> CreateUserWithSubscriptionAsync(PaymentContext db, string email)
    {
        var role = new Role
        {
            Name = $"role-{Guid.NewGuid():N}",
            Description = "Test role",
            CreatedAt = DateTime.UtcNow,
        };
        var user = new User
        {
            Email = email,
            FullName = "Test User",
            PasswordHash = "hash",
            Role = role,
            IsActive = true,
            IsApproved = true,
            CreatedAt = DateTime.UtcNow,
            UpdatedAt = DateTime.UtcNow,
        };
        db.Users.Add(user);
        await db.SaveChangesAsync();

        db.UserPushSubscriptions.Add(new UserPushSubscription
        {
            UserId = user.Id,
            Endpoint = $"https://push.example/{Guid.NewGuid():N}",
            P256dh = "p256dh",
            Auth = "auth",
            Browser = "Chrome",
            Platform = "Windows",
            DeviceName = "Chrome Windows",
            UserAgent = "Test",
            IsActive = true,
            CreatedAt = DateTime.UtcNow,
            UpdatedAt = DateTime.UtcNow,
            LastSeenAt = DateTime.UtcNow,
        });
        await db.SaveChangesAsync();
        return user;
    }

    private static UserNotification CreateNotification(int userId, UserNotification notification)
    {
        notification.RecipientUserId = userId;
        notification.CreatedAt = DateTime.UtcNow;
        return notification;
    }

    private static async Task<PaymentContext> CreateContextAsync(DbCommandInterceptor? interceptor = null)
    {
        var connection = new SqliteConnection("Data Source=:memory:");
        await connection.OpenAsync();

        var optionsBuilder = new DbContextOptionsBuilder<PaymentContext>()
            .UseSqlite(connection);
        if (interceptor is not null)
        {
            optionsBuilder.AddInterceptors(interceptor);
        }

        var db = new PaymentContext(optionsBuilder.Options);
        await db.Database.EnsureCreatedAsync();
        return db;
    }

    private sealed class RecordingCommandInterceptor : DbCommandInterceptor
    {
        public List<string> ReaderCommands { get; } = [];

        public override ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(
            DbCommand command,
            CommandEventData eventData,
            InterceptionResult<DbDataReader> result,
            CancellationToken cancellationToken = default)
        {
            ReaderCommands.Add(command.CommandText);
            return ValueTask.FromResult(result);
        }
    }

    private sealed class DailyReminderTimeZoneInterceptor(string scenario) : DbCommandInterceptor
    {
        public int TaskId { get; set; }
        public Action? AdvanceClock { get; set; }
        public bool Triggered { get; private set; }

        public override async ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(
            DbCommand command, CommandEventData eventData, InterceptionResult<DbDataReader> result,
            CancellationToken cancellationToken = default)
        {
            const string timeZoneKey = CalendarTimeZoneHelper.UserTimeZoneSettingKey;
            if (TaskId <= 0 || Triggered || !command.CommandText.Contains("FROM \"UserSettings\"", StringComparison.Ordinal)
                || (!command.CommandText.Contains($"'{timeZoneKey}'", StringComparison.Ordinal)
                    && !command.Parameters.Cast<DbParameter>().Any(parameter => Equals(parameter.Value, timeZoneKey))))
                return result;

            Triggered = true;
            if (scenario == "midnight-during-time-zone")
            {
                AdvanceClock!.Invoke();
                return result;
            }

            using var update = command.Connection!.CreateCommand();
            update.Transaction = command.Transaction;
            update.CommandText = scenario == "closed-during-time-zone"
                ? """UPDATE "TaskJournalItems" SET "Status" = 'done' WHERE "Id" = @id"""
                : """UPDATE "TaskJournalItems" SET "AssigneeUserId" = NULL WHERE "Id" = @id""";
            var id = update.CreateParameter();
            id.ParameterName = "@id";
            id.Value = TaskId;
            update.Parameters.Add(id);
            Assert.Equal(1, await update.ExecuteNonQueryAsync(cancellationToken));
            return result;
        }
    }

    private sealed class FailingWebPushNotificationService : WebPushNotificationService
    {
        private readonly PaymentContext _db;
        private readonly string _eventKey;

        public FailingWebPushNotificationService(PaymentContext db, string eventKey)
            : base(
                db,
                new ConfigurationBuilder()
                    .AddInMemoryCollection(new Dictionary<string, string?>
                    {
                        ["WebPush:Enabled"] = "true",
                        ["WebPush:PublicKey"] = "public-key",
                        ["WebPush:PrivateKey"] = "private-key",
                        ["WebPush:Subject"] = "mailto:test@example.com",
                    })
                    .Build(),
                NullLogger<WebPushNotificationService>.Instance)
        {
            _db = db;
            _eventKey = eventKey;
        }

        public bool PendingDeliveryWasPersistedBeforeSend { get; private set; }
        public string CapturedPayload { get; private set; } = "{}";

        protected override async Task SendSubscriptionAsync(
            UserPushSubscription subscription,
            string payload,
            string subject,
            string publicKey,
            string privateKey,
            CancellationToken cancellationToken)
        {
            CapturedPayload = payload;
            PendingDeliveryWasPersistedBeforeSend = await _db.NotificationDeliveries
                .AsNoTracking()
                .AnyAsync(item =>
                    item.EventKey == _eventKey
                    && item.Channel == NotificationChannels.WebPush
                    && item.Status == NotificationDeliveryStatus.Pending,
                    cancellationToken);

            throw new InvalidOperationException("Simulated push provider failure");
        }
    }

    private sealed class FixedTimeProvider(DateTimeOffset utcNow) : TimeProvider
    {
        public DateTimeOffset UtcNow { get; set; } = utcNow;
        public override DateTimeOffset GetUtcNow() => UtcNow;
    }

    private sealed class SuccessfulWebPushNotificationService : WebPushNotificationService
    {
        private readonly PaymentContext _db;
        private readonly string _eventKeyPrefix;
        private readonly Func<CancellationToken, Task>? _waitForTransport;

        public SuccessfulWebPushNotificationService(PaymentContext db, string eventKeyPrefix, TimeProvider? timeProvider = null,
            Func<CancellationToken, Task>? waitForTransport = null)
            : base(
                db,
                new ConfigurationBuilder()
                    .AddInMemoryCollection(new Dictionary<string, string?>
                    {
                        ["WebPush:Enabled"] = "true",
                        ["WebPush:PublicKey"] = "public-key",
                        ["WebPush:PrivateKey"] = "private-key",
                        ["WebPush:Subject"] = "mailto:test@example.com",
                    })
                    .Build(),
                NullLogger<WebPushNotificationService>.Instance,
                timeProvider)
        {
            _db = db;
            _eventKeyPrefix = eventKeyPrefix;
            _waitForTransport = waitForTransport;
        }

        public bool PendingRetryWasPersistedBeforeSend { get; private set; }
        public int TransportCalls { get; private set; }

        protected override async Task SendSubscriptionAsync(
            UserPushSubscription subscription,
            string payload,
            string subject,
            string publicKey,
            string privateKey,
            CancellationToken cancellationToken)
        {
            TransportCalls++;
            PendingRetryWasPersistedBeforeSend = await _db.NotificationDeliveries
                .AsNoTracking()
                .AnyAsync(item =>
                    item.EventKey.StartsWith($"{_eventKeyPrefix}:retry:")
                    && item.Channel == NotificationChannels.WebPush
                    && item.Status == NotificationDeliveryStatus.Pending,
                    cancellationToken);
            if (_waitForTransport is not null) await _waitForTransport(cancellationToken);
        }
    }

    private sealed class DeadSubscriptionWebPushNotificationService : WebPushNotificationService
    {
        private readonly HttpStatusCode _statusCode;
        private readonly string _errorMessage;

        public DeadSubscriptionWebPushNotificationService(
            PaymentContext db,
            HttpStatusCode statusCode,
            string errorMessage = "Push subscription is gone")
            : base(
                db,
                new ConfigurationBuilder()
                    .AddInMemoryCollection(new Dictionary<string, string?>
                    {
                        ["WebPush:Enabled"] = "true",
                        ["WebPush:PublicKey"] = "public-key",
                        ["WebPush:PrivateKey"] = "private-key",
                        ["WebPush:Subject"] = "mailto:test@example.com",
                    })
                    .Build(),
                NullLogger<WebPushNotificationService>.Instance)
        {
            _statusCode = statusCode;
            _errorMessage = errorMessage;
        }

        protected override Task SendSubscriptionAsync(
            UserPushSubscription subscription,
            string payload,
            string subject,
            string publicKey,
            string privateKey,
            CancellationToken cancellationToken)
        {
            var pushSubscription = new WebPush.PushSubscription(subscription.Endpoint, subscription.P256dh, subscription.Auth);
            var response = new HttpResponseMessage(_statusCode);
            throw new WebPush.WebPushException(_errorMessage, pushSubscription, response);
        }
    }
}
