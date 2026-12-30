using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Notifications;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed partial class MaxOutboxServiceTests
{
    private static async Task<TaskJournalItem> AddScheduledMaxTaskAsync(Fixture fixture, string key, DateTime dueAt)
    {
        var task = await AddMaxTaskAsync(fixture);
        task.DueAt = dueAt;
        task.RemindersJson = JsonSerializer.Serialize(new[] { key });
        task.ChannelsJson = JsonSerializer.Serialize(new[] { NotificationChannels.InApp });
        await fixture.Db.SaveChangesAsync();
        return task;
    }

    private static MaxQueueRequest ScheduledMaxRequest(Fixture fixture, TaskJournalItem task, string key)
        => TaskRequest(fixture, task, UserNotificationTypes.TaskReminder) with
        {
            EventKey = FormattableString.Invariant($"task:{task.Id}:reminder:{key}:{task.DueAt:yyyyMMddHHmmss}"),
        };

    private static void AssertObsoleteMaxReminder(MaxOutboxMessage queued)
    {
        Assert.Equal(MaxOutboxStatuses.Cancelled, queued.Status);
        Assert.Equal("task-reminder-no-longer-current", queued.LastErrorCode);
        Assert.Null(queued.ProviderMessageId);
        Assert.Null(queued.SentAt);
    }

    private static async Task DeferMaxReminderAsync(Fixture fixture, MaxOutboxMessage queued, bool retry)
    {
        if (retry)
        {
            var provider = new RecordingApiClient(transientFailure: true);
            await fixture.Processor(provider, TaskFrontend).ProcessBatchAsync(default);
            Assert.Single(provider.Messages);
            Assert.Equal(MaxOutboxStatuses.Failed, queued.Status);
        }
        else
        {
            Assert.Equal(MaxOutboxStatuses.Queued, queued.Status);
            Assert.Equal(0, queued.AttemptCount);
        }
        Assert.True(queued.NextAttemptAt > fixture.Now);
        fixture.MoveTimeTo(new DateTimeOffset(queued.NextAttemptAt, TimeSpan.Zero));
    }

    [Theory]
    [InlineData("before7d", 10080, false, -60)]
    [InlineData("before3d", 4320, false, 60)]
    [InlineData("before1d", 1440, true, -1)]
    [InlineData("before12h", 720, false, 1)]
    [InlineData("before1h", 60, true, 60)]
    [InlineData("before15m", 15, true, -1)]
    [InlineData("atDue", 0, false, 86400)]
    [InlineData("atDue", 0, true, -86400)]
    [InlineData("before12h", 720, false, 0)]
    [InlineData("before15m", 15, true, 0)]
    [InlineData("atDue", 0, true, 0)]
    public async Task ReminderSchedule_ChecksTheUtcDeadlineAfterQuietHoursOrRetry(
        string key, int leadMinutes, bool retry, int shiftSeconds)
    {
        await using var fixture = await Fixture.CreateAsync();
        if (!retry) await fixture.ConfigureLimitsAsync(quietHoursEnabled: true, dailyLimit: 20);
        // Standard reminder keys record UTC to the second, even for a fractional stored timestamp.
        var task = await AddScheduledMaxTaskAsync(fixture, key, fixture.Now.AddMinutes(leadMinutes - 2).AddMilliseconds(125));
        var queued = await fixture.Outbox.QueueAsync(ScheduledMaxRequest(fixture, task, key), default);
        await DeferMaxReminderAsync(fixture, queued, retry);
        if (shiftSeconds != 0)
        {
            var moved = task.DueAt.AddSeconds(shiftSeconds);
            // Simulate an independent edit. The originally tracked entity still carries the old deadline.
            await fixture.Db.TaskJournalItems.Where(row => row.Id == task.Id)
                .ExecuteUpdateAsync(set => set.SetProperty(row => row.DueAt, moved));
        }
        var provider = new RecordingApiClient();
        var processor = fixture.Processor(provider, TaskFrontend);

        Assert.Equal(1, await processor.ProcessBatchAsync(default));

        var stored = await fixture.Db.MaxOutboxMessages.AsNoTracking().SingleAsync();
        if (shiftSeconds == 0)
        {
            Assert.Single(provider.Messages);
            Assert.Equal(MaxOutboxStatuses.Sent, stored.Status);
            Assert.Null(stored.LastErrorCode);
        }
        else
        {
            Assert.Empty(provider.Messages);
            AssertObsoleteMaxReminder(stored);
        }
        Assert.Equal(0, await processor.ProcessBatchAsync(default));
    }

    [Fact]
    public async Task ReminderSchedule_RechecksTheDeadlineAfterAnotherSendInTheSameBatch()
    {
        await using var fixture = await Fixture.CreateAsync();
        var task = await AddScheduledMaxTaskAsync(fixture, "atDue", fixture.Now.AddMinutes(-10));
        var first = await fixture.Outbox.QueueAsync(TaskRequest(fixture, task) with { EventKey = "assignment:first" }, default);
        var second = await fixture.Outbox.QueueAsync(ScheduledMaxRequest(fixture, task, "atDue"), default);
        var provider = new CallbackMaxApi(async () =>
        {
            var moved = task.DueAt.AddDays(2);
            await fixture.Db.TaskJournalItems.Where(row => row.Id == task.Id)
                .ExecuteUpdateAsync(set => set.SetProperty(row => row.DueAt, moved));
        });

        Assert.Equal(2, await fixture.Processor(provider, TaskFrontend).ProcessBatchAsync(default));

        Assert.Equal(1, provider.Calls);
        Assert.Equal(MaxOutboxStatuses.Sent, first.Status);
        AssertObsoleteMaxReminder(second);
    }

    [Theory]
    [InlineData("disabled")]
    [InlineData("invalid-options")]
    [InlineData("channel-disabled")]
    [InlineData("author-only")]
    [InlineData("observer")]
    [InlineData("additional-assignee")]
    [InlineData("wrong-task")]
    [InlineData("missing-deadline")]
    [InlineData("missing-task-link")]
    public async Task ReminderSchedule_RechecksRecipientAndOptionsEvenWhenTaskIsStillVisible(string state)
    {
        await using var fixture = await Fixture.CreateAsync();
        var task = await AddScheduledMaxTaskAsync(fixture, "atDue", fixture.Now.AddMinutes(-10));
        var request = ScheduledMaxRequest(fixture, task, "atDue");
        request = state switch
        {
            "wrong-task" => request with { EventKey = $"task:{task.Id + 1}:reminder:atDue:{task.DueAt:yyyyMMddHHmmss}" },
            "missing-deadline" => request with { EventKey = $"task:{task.Id}:reminder:atDue" },
            "missing-task-link" => request with { ActionUrl = "https://crm.example.test/" },
            _ => request,
        };
        var queued = await fixture.Outbox.QueueAsync(request, default);
        task.AuthorUserId = fixture.UserId;
        if (state == "disabled") task.RemindersJson = "[\"before1h\"]";
        if (state == "invalid-options") task.RemindersJson = "[";
        if (state == "channel-disabled") task.ChannelsJson = "[\"email\"]";
        if (state is "author-only" or "observer" or "additional-assignee")
            task.AssigneeUserId = null;
        if (state is "observer" or "additional-assignee")
            task.Participants.Add(new TaskJournalParticipant
            {
                UserId = fixture.UserId,
                DisplayName = "Сотрудник",
                Role = state == "observer" ? "observer" : "Assignee",
            });
        await fixture.Db.SaveChangesAsync();
        var provider = new RecordingApiClient();
        await fixture.Processor(provider, TaskFrontend).ProcessBatchAsync(default);
        if (state == "additional-assignee")
        {
            Assert.Single(provider.Messages);
            Assert.Equal(MaxOutboxStatuses.Sent, queued.Status);
        }
        else
        {
            Assert.Empty(provider.Messages);
            Assert.Equal(MaxOutboxStatuses.Cancelled, queued.Status);
            Assert.Equal(state == "missing-task-link" ? "task-link-invalid" : "task-reminder-no-longer-current", queued.LastErrorCode);
        }
    }

    [Fact]
    public async Task ReminderSchedule_OldAndReplacementKeysDeliverOnlyTheCurrentReminderOnce()
    {
        await using var fixture = await Fixture.CreateAsync();
        var task = await AddScheduledMaxTaskAsync(fixture, "atDue", fixture.Now.AddHours(-1));
        var previous = await fixture.Outbox.QueueAsync(ScheduledMaxRequest(fixture, task, "atDue"), default);
        task.DueAt = fixture.Now.AddMinutes(-1);
        await fixture.Db.SaveChangesAsync();
        var replacement = ScheduledMaxRequest(fixture, task, "atDue");
        var current = await fixture.Outbox.QueueAsync(replacement, default);
        Assert.NotEqual(previous.Id, current.Id);
        Assert.Equal(current.Id, (await fixture.Outbox.QueueAsync(replacement, default)).Id);
        var provider = new RecordingApiClient();
        var processor = fixture.Processor(provider, TaskFrontend);

        Assert.Equal(2, await processor.ProcessBatchAsync(default));
        Assert.Equal(0, await processor.ProcessBatchAsync(default));

        AssertObsoleteMaxReminder(previous);
        Assert.Equal(MaxOutboxStatuses.Sent, current.Status);
        Assert.Single(provider.Messages);
    }

    [Theory]
    [InlineData("current", true)]
    [InlineData("sqlite-date", true)]
    [InlineData("rescheduled", false)]
    [InlineData("future", false)]
    [InlineData("same-local-day", false)]
    [InlineData("wrong-day", false)]
    [InlineData("wrong-task", false)]
    [InlineData("missing-inbox", false)]
    [InlineData("missing-due", false)]
    [InlineData("invalid-json", false)]
    [InlineData("wrong-kind", false)]
    public async Task ReminderSchedule_DailyOverdueRequiresLocalDayAndOriginalDeadlineForThisTask(string state, bool shouldSend)
    {
        await using var fixture = await Fixture.CreateAsync();
        // 31 July in UTC, 1 August in the recipient's own time zone.
        fixture.MoveTimeTo(new DateTimeOffset(2026, 7, 31, 16, 0, 0, TimeSpan.Zero));
        fixture.Db.UserSettings.Add(new UserSetting
        {
            UserId = fixture.UserId,
            Key = CalendarTimeZoneHelper.UserTimeZoneSettingKey,
            Value = "Asia/Kamchatka",
        });
        var dueAt = state switch
        {
            "future" => fixture.Now.AddDays(1),
            "same-local-day" => fixture.Now.AddHours(-1),
            _ => fixture.Now.AddDays(-2),
        };
        var task = await AddScheduledMaxTaskAsync(fixture, "dailyOverdue", dueAt);
        var day = state == "wrong-day" ? "20260731" : "20260801";
        var key = FormattableString.Invariant($"task:{task.Id}:reminder:dailyOverdue:{day}");
        var sourceTask = task;
        if (state == "wrong-task")
        {
            sourceTask = new TaskJournalItem { Title = "Другая задача", DueAt = dueAt };
            fixture.Db.TaskJournalItems.Add(sourceTask);
            await fixture.Db.SaveChangesAsync();
        }
        if (state != "missing-inbox")
        {
            var reminderKey = state == "wrong-kind" ? "atDue" : "dailyOverdue";
            var snapshot = state == "sqlite-date" ? DateTime.SpecifyKind(dueAt, DateTimeKind.Unspecified) : dueAt;
            fixture.Db.UserNotifications.Add(new UserNotification
            {
                RecipientUserId = fixture.UserId,
                EventKey = key,
                Type = UserNotificationTypes.TaskReminder,
                ObjectType = "task",
                ObjectId = sourceTask.Id,
                TaskJournalItemId = sourceTask.Id,
                MetadataJson = state switch
                {
                    "invalid-json" => "{",
                    "missing-due" => JsonSerializer.Serialize(new { reminderKey }),
                    _ => JsonSerializer.Serialize(new { reminderKey, dueAt = snapshot }),
                },
            });
            await fixture.Db.SaveChangesAsync();
        }
        var queued = await fixture.Outbox.QueueAsync(
            TaskRequest(fixture, task, UserNotificationTypes.TaskReminder) with { EventKey = key }, default);
        if (state == "rescheduled")
        {
            await DeferMaxReminderAsync(fixture, queued, retry: true);
            // Still overdue on the same local day, but this reminder described a different deadline.
            task.DueAt = dueAt.AddHours(1);
            await fixture.Db.SaveChangesAsync();
        }
        var provider = new RecordingApiClient();

        await fixture.Processor(provider, TaskFrontend).ProcessBatchAsync(default);

        if (shouldSend)
        {
            Assert.Single(provider.Messages);
            Assert.Equal(MaxOutboxStatuses.Sent, queued.Status);
        }
        else
        {
            Assert.Empty(provider.Messages);
            AssertObsoleteMaxReminder(queued);
        }
    }
}
