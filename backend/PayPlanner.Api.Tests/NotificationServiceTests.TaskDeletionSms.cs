using System.Data.Common;
using System.Reflection;
using System.Security.Claims;
using System.Text.Json;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using PayPlanner.Api.Controllers;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services.Notifications;
using Xunit;

namespace PayPlanner.Api.Tests;

public partial class NotificationServiceTests
{
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task TaskDeletionSms_DoesNotDeferForSubscriptionOnlyObserver(bool durable)
    {
        await using var db = await CreateContextAsync();
        var author = await CreateUserAsync(db, "deletion-author@example.test");
        var observer = new User
        {
            Email = "deletion-observer@example.test",
            FullName = "Наблюдатель",
            PasswordHash = "test",
            PhoneNumber = "+79993330045",
            IsActive = true,
            IsApproved = true,
            Role = new Role
            {
                Name = "deletion-observer",
                Permissions = [new RolePermission
                {
                    Section = RolePermissionCatalog.Tasks,
                    CanView = true,
                    ViewScope = DataVisibilityScope.All,
                }],
            },
        };
        var task = new TaskJournalItem
        {
            Title = "Тестовая задача наблюдателя",
            AuthorUserId = author.Id,
            DueAt = DateTime.UtcNow.AddDays(1),
            ChannelsJson = """["sms"]""",
            Participants = [new() { User = observer, Role = "observer", IsObserverSubscription = true }],
        };
        db.TaskJournalItems.Add(task);
        await db.SaveChangesAsync();
        db.UserSettings.Add(new UserSetting
        {
            UserId = observer.Id,
            Key = UserNotificationPreferenceSettings.SettingKey,
            Value = UserNotificationPreferenceSettings.Serialize(UserNotificationPreferenceSettings.Empty),
        });
        await db.SaveChangesAsync();
        var configuration = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
        {
            [TaskDeletionSmsConfigurationKey] = durable.ToString(),
        }).Build();
        var sms = new RecordingSmsNotificationService();
        var service = new NotificationService(db, configuration, new RecordingEmailService(),
            new RecordingTelegramService(), NullLogger<NotificationService>.Instance,
            smsService: sms, dataProtection: new EphemeralDataProtectionProvider());
        var cancelled = await service.NotifyTaskCancelledAsync(task, author.FullName, author.Id, "Отменена");
        Assert.Equal(task.Id, Assert.Single(cancelled).ObserverTaskId);
        Assert.Single(sms.Messages);

        await using var transaction = await db.Database.BeginTransactionAsync();
        var afterCommit = new List<Func<CancellationToken, Task>>();
        Assert.Empty(await service.PrepareTaskDeletionNotificationAsync(task, author.FullName, author.Id, afterCommit));
        Assert.Empty(afterCommit);
        Assert.Empty(db.TaskDeletionSmsIntents.Local);
        Assert.Single(sms.Messages);
    }

    [Theory]
    [InlineData(false, true, "send")]
    [InlineData(true, false, "send")]
    [InlineData(false, true, "ordinary")]
    [InlineData(false, false, "unknown")]
    [InlineData(true, true, "inactive")]
    [InlineData(true, false, "optout")]
    [InlineData(false, true, "rollback")]
    public async Task DurableTaskDeletionSms_RecoversOnlyCommittedUnattemptedIntent(bool bulk, bool softDelete, string outcome)
    {
        await using var connection = new SqliteConnection("Data Source=:memory:");
        await connection.OpenAsync();
        PaymentContext Open(IInterceptor[] interceptors)
            => new(new DbContextOptionsBuilder<PaymentContext>().UseSqlite(connection).AddInterceptors(interceptors).Options,
                useObjectAuditModel: softDelete);
        await using (var setup = Open([])) await setup.Database.EnsureCreatedAsync();
        await AssertDurableTaskDeletionSmsAsync(Open, bulk, softDelete, outcome);
    }

    internal static async Task AssertDurableTaskDeletionSmsAsync(Func<IInterceptor[], PaymentContext> open, bool bulk,
        bool softDelete, string outcome)
    {
        const string number = "+79993330044";
        const string templateSetting = "notifications.templates.v1";
        const string originalText = "Тест: задача удалена.";
        var protection = new EphemeralDataProtectionProvider();
        var configuration = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
        {
            [TaskDeletionSmsConfigurationKey] = "true",
        }).Build();
        var sms = new RecordingSmsNotificationService();
        NotificationService Notifications(PaymentContext db) => new(db, configuration, new RecordingEmailService(),
            new RecordingTelegramService(), NullLogger<NotificationService>.Instance, smsService: sms, dataProtection: protection);

        int taskId;
        int recipientId;
        var interrupt = new DurableTaskDeletionCommitInterruption(outcome == "rollback");
        await using (var deleting = open([interrupt]))
        {
            var actor = await CreateUserAsync(deleting, "durable-delete-author@example.test");
            (await deleting.Roles.SingleAsync(role => role.Id == actor.RoleId)).Name = "admin";
            var recipient = await CreateUserAsync(deleting, "durable-delete-assignee@example.test", phoneNumber: number);
            recipientId = recipient.Id;
            deleting.UserSettings.Add(new UserSetting
            {
                UserId = recipientId,
                Key = UserNotificationPreferenceSettings.SettingKey,
                Value = UserNotificationPreferenceSettings.Serialize(UserNotificationPreferenceSettings.Empty),
            });
            if (outcome == "send") deleting.SystemSettings.Add(new SystemSetting
            {
                Key = templateSetting,
                Value = Template(originalText),
            });
            var task = new TaskJournalItem
            {
                Title = "Синтетическая задача для удаления",
                ObjectName = "Синтетическое дело",
                AuthorUserId = actor.Id,
                AuthorName = actor.FullName,
                AssigneeUserId = recipientId,
                AssigneeName = recipient.FullName,
                DueAt = DateTime.UtcNow.AddHours(1),
                Status = "new",
                ChannelsJson = "[\"sms\"]",
                RemindersJson = "[]",
            };
            deleting.TaskJournalItems.Add(task);
            await deleting.SaveChangesAsync();
            taskId = task.Id;

            var controller = new TasksController(deleting, Notifications(deleting))
            {
                ControllerContext = new ControllerContext
                {
                    HttpContext = new DefaultHttpContext
                    {
                        User = new ClaimsPrincipal(new ClaimsIdentity(
                            [new Claim(ClaimTypes.NameIdentifier, actor.Id.ToString())], "TestAuth")),
                    },
                },
            };
            interrupt.Armed = outcome != "ordinary";
            async Task<IActionResult?> DeleteAsync()
            {
                return bulk ? (await controller.BulkDeleteTasks(new() { Ids = [taskId] }, default)).Result
                    : await controller.DeleteTask(taskId, default);
            }
            if (outcome == "ordinary") Assert.IsType<NoContentResult>(await DeleteAsync());
            else await Assert.ThrowsAsync<IOException>(DeleteAsync);
        }

        var eventKey = $"task:{taskId}:cancelled:удалена";
        Guid intentId;
        await using (var observed = open([]))
        {
            Assert.Empty(sms.Messages);
            Assert.False(await observed.NotificationDeliveries.AnyAsync());
            if (outcome == "rollback")
            {
                Assert.True(await observed.TaskJournalItems.AnyAsync(item => item.Id == taskId));
                Assert.False(await observed.TaskDeletionSmsIntents.AnyAsync());
                return;
            }
            Assert.False(await observed.TaskJournalItems.AnyAsync(item => item.Id == taskId));
            Assert.Equal(softDelete, await observed.TaskJournalItems.IgnoreQueryFilters().AnyAsync(item => item.Id == taskId));
            var intent = await observed.TaskDeletionSmsIntents.AsNoTracking().SingleAsync();
            intentId = intent.Id;
            Assert.Equal(eventKey, intent.EventKey);
            Assert.Equal(recipientId, intent.RecipientUserId);
            Assert.NotNull(intent.ProtectedMessage);
            Assert.DoesNotContain(number, intent.ProtectedMessage);
            Assert.DoesNotContain("Синтетическая задача", intent.ProtectedMessage);
            Assert.DoesNotContain(originalText, intent.ProtectedMessage);
            Assert.Null(intent.CompletedAt);
            if (outcome == "inactive")
                await observed.Users.Where(user => user.Id == recipientId)
                    .ExecuteUpdateAsync(set => set.SetProperty(user => user.IsActive, false));
            if (outcome == "optout")
            {
                var preferences = new UserNotificationPreferenceSnapshot([], new Dictionary<string, IReadOnlyList<string>>
                {
                    [UserNotificationTypes.TaskCancelled] = [NotificationChannels.Sms],
                });
                var serialized = UserNotificationPreferenceSettings.Serialize(preferences);
                await observed.UserSettings.Where(item => item.UserId == recipientId && item.Key == UserNotificationPreferenceSettings.SettingKey)
                    .ExecuteUpdateAsync(set => set.SetProperty(item => item.Value, serialized));
            }
            if (outcome == "send")
            {
                var changed = Template("Тест: новый текст шаблона.");
                await observed.SystemSettings.Where(item => item.Key == templateSetting)
                    .ExecuteUpdateAsync(set => set.SetProperty(item => item.Value, changed));
            }
        }

        sms.BeforeSendAsync = async cancellationToken =>
        {
            await using var admitted = open([]);
            var delivery = await admitted.NotificationDeliveries.AsNoTracking().SingleAsync(cancellationToken);
            Assert.Equal(eventKey, delivery.EventKey);
            Assert.Equal(NotificationDeliveryStatus.Pending, delivery.Status);
            Assert.Equal(recipientId, delivery.RecipientUserId);
            Assert.NotNull((await admitted.TaskDeletionSmsIntents.AsNoTracking().SingleAsync(item => item.Id == intentId, cancellationToken)).CompletedAt);
        };
        if (outcome == "unknown") sms.SendException = new OperationCanceledException("Synthetic interruption after accepting SMS.");

        await using (var worker = open([])) await ProcessTaskDeletionSmsBatchAsync(Notifications(worker));
        await using (var replay = open([])) await ProcessTaskDeletionSmsBatchAsync(Notifications(replay));
        await using var verified = open([]);
        var completed = await verified.TaskDeletionSmsIntents.AsNoTracking().SingleAsync();
        Assert.NotNull(completed.CompletedAt);
        Assert.Null(completed.ProtectedMessage);
        if (outcome is "inactive" or "optout")
        {
            Assert.Empty(sms.Messages);
            Assert.False(await verified.NotificationDeliveries.AnyAsync());
            return;
        }
        Assert.Single(sms.Messages);
        if (outcome == "send") Assert.Equal(originalText, sms.Messages.Single().Text);
        Assert.Equal(outcome == "unknown" ? NotificationDeliveryStatus.Pending : NotificationDeliveryStatus.Sent,
            (await verified.NotificationDeliveries.AsNoTracking().SingleAsync()).Status);

        static string Template(string body) => JsonSerializer.Serialize(new
        {
            templates = new[] { new { key = NotificationTemplateKeys.TaskCancelled, subject = "Удаление", body } },
        });
    }

    private const string TaskDeletionSmsConfigurationKey = "Notifications:DurableTaskDeletionSmsEnabled";

    private static Task ProcessTaskDeletionSmsBatchAsync(NotificationService service)
    {
        var method = typeof(NotificationService).GetMethod("ProcessTaskDeletionSmsBatchAsync",
            BindingFlags.Instance | BindingFlags.NonPublic);
        Assert.NotNull(method);
        return Assert.IsAssignableFrom<Task>(method.Invoke(service, [CancellationToken.None]));
    }

    private sealed class DurableTaskDeletionCommitInterruption(bool rollback) : DbTransactionInterceptor
    {
        internal bool Armed { get; set; }

        public override ValueTask<InterceptionResult> TransactionCommittingAsync(DbTransaction transaction,
            TransactionEventData eventData, InterceptionResult result, CancellationToken cancellationToken = default)
        {
            if (Armed && rollback) throw new IOException("Synthetic interruption before the task deletion commit.");
            return ValueTask.FromResult(result);
        }

        public override Task TransactionCommittedAsync(DbTransaction transaction, TransactionEndEventData eventData,
            CancellationToken cancellationToken = default)
        {
            if (Armed && !rollback) throw new IOException("Synthetic interruption after the task deletion commit.");
            return Task.CompletedTask;
        }
    }
}

public sealed class NotificationServiceTaskDeletionSmsPostgresTests(PostgreSqlMigratedTemplate template)
    : IClassFixture<PostgreSqlMigratedTemplate>
{
    [Theory]
    [InlineData(false, true, "send")]
    [InlineData(true, false, "send")]
    [InlineData(false, true, "ordinary")]
    [InlineData(false, false, "unknown")]
    [InlineData(true, true, "inactive")]
    [InlineData(true, false, "optout")]
    [InlineData(true, false, "rollback")]
    public async Task DurableTaskDeletionSms_RecoversOnlyCommittedUnattemptedIntent(bool bulk, bool softDelete, string outcome)
    {
        await using var database = await template.CreateDatabaseAsync("pp_delete_sms_");
        await NotificationServiceTests.AssertDurableTaskDeletionSmsAsync(interceptors => new PostgreSqlPaymentContext(
            new DbContextOptionsBuilder<PostgreSqlPaymentContext>().UseNpgsql(database.ConnectionString).AddInterceptors(interceptors).Options,
            useObjectAuditModel: softDelete), bulk, softDelete, outcome);
    }

    [Theory]
    [InlineData("quarantine")]
    [InlineData("recover-key")]
    [InlineData("park-key")]
    public async Task DurableTaskDeletionSms_SeparatesQuarantineFromUnavailableProtection(string scenario)
    {
        await using var database = await template.CreateDatabaseAsync("pp_sms_recovery_");
        await NotificationServiceTests.AssertTaskDeletionSmsRecoveryClassificationAsync(() => new PostgreSqlPaymentContext(
            new DbContextOptionsBuilder<PostgreSqlPaymentContext>().UseNpgsql(database.ConnectionString).Options), scenario);
    }
}
