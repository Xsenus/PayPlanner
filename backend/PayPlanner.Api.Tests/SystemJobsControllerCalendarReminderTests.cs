using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services.Notifications;
using Xunit;

namespace PayPlanner.Api.Tests;

public partial class SystemJobsControllerTests
{
    [Fact]
    public async Task CalendarReminders_HalfDayWindowIsBoundedAndDeduplicatedAcrossRestart()
    {
        await using var scope = await CreateDbScopeAsync();
        var db = scope.Db;
        var worker = await CreateUserAsync(db, "admin");
        var now = DateTime.UtcNow;
        TaskJournalItem Job(string title, int hours, string reminders = """["before12h"]""", string status = "new") =>
            new()
            {
                Title = title,
                ObjectName = "Клиент",
                Status = status,
                AssigneeUserId = worker.Id,
                AssigneeName = worker.FullName,
                DueAt = now.AddHours(hours),
                RemindersJson = reminders,
                ChannelsJson = """["inApp"]"""
            };

        var active = Job("Проверить документы", 12);
        active.Participants.Add(new TaskJournalParticipant
        {
            UserId = worker.Id,
            DisplayName = worker.FullName,
            Role = "assignee"
        });
        db.TaskJournalItems.AddRange(
            Job("Срок уже прошёл", -2),
            Job("Отключено", -1, "[]"),
            Job("Выполнено", 5, status: "done"),
            Job("Отменено", 6, status: "cancelled"),
            active,
            Job("Слишком рано", 13));
        await db.SaveChangesAsync();
        var email = new NotificationServiceTests.RecordingEmailService();
        var telegram = new NotificationServiceTests.RecordingTelegramService();
        var realtime = new NotificationServiceTests.RecordingRealtimeNotificationPublisher();
        var services = new ServiceCollection();
        services.AddScoped(_ => new PaymentContext(scope.Options, useObjectAuditModel: false));
        services.AddScoped<INotificationService>(provider => NotificationServiceTests.CreateService(
            provider.GetRequiredService<PaymentContext>(), email, telegram, realtime));
        await using var provider = services.BuildServiceProvider();
        var configuration = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
        {
            ["Notifications:TaskReminders:BatchSize"] = "1"
        }).Build();
        TaskJournalReminderNotificationService CreatePoller() => new(
            provider.GetRequiredService<IServiceScopeFactory>(), configuration,
            NullLogger<TaskJournalReminderNotificationService>.Instance);

        // Run exactly one batch at a time. In-app reminders only create inbox entries.
        using (var poller = CreatePoller())
        {
            for (var i = 0; i < 2; i++)
            {
                Assert.Equal(0, await poller.RunOnceAsync());
                Assert.False(await db.UserNotifications.AnyAsync());
            }
            Assert.Equal(0, await poller.RunOnceAsync());
            var notice = await db.UserNotifications.AsNoTracking().SingleAsync();
            Assert.Equal(worker.Id, notice.RecipientUserId);
            Assert.Equal(active.Id, notice.TaskJournalItemId);
            Assert.Equal(UserNotificationTypes.TaskReminder, notice.Type);
            Assert.Contains(":reminder:before12h:", notice.EventKey, StringComparison.Ordinal);
            Assert.Contains("12 часов", notice.BodyPreview, StringComparison.Ordinal);
            for (var i = 0; i < 4; i++) Assert.Equal(0, await poller.RunOnceAsync());
        }

        using var restarted = CreatePoller();
        for (var i = 0; i < 4; i++) Assert.Equal(0, await restarted.RunOnceAsync());
        Assert.Equal(1, await db.UserNotifications.CountAsync());
        Assert.Single(realtime.Notifications);
        Assert.Empty(email.Messages);
        Assert.Empty(telegram.Messages);
    }
}
