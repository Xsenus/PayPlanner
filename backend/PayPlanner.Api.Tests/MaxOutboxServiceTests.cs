using System.Text.Json;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.Logging.Abstractions;
using PayPlanner.Api.Data;
using PayPlanner.Api.Controllers;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services.Notifications;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed partial class MaxOutboxServiceTests
{
    [Fact]
    public async Task AdminDeliveryJournalFiltersByRecipientAndExactTaskBeforeLimit()
    {
        await using var fixture = await Fixture.CreateAsync();
        var match = await fixture.Outbox.QueueAsync(fixture.Request() with { EventKey = "task:7:assigned" }, CancellationToken.None);
        fixture.MoveTimeTo(new DateTimeOffset(fixture.Now.AddMinutes(1), TimeSpan.Zero));
        await fixture.Outbox.QueueAsync(fixture.Request() with { EventKey = "task:70:assigned" }, CancellationToken.None);
        var otherRecipient = await fixture.Outbox.QueueAsync(fixture.Request() with { EventKey = "task:7:completed" }, CancellationToken.None);
        otherRecipient.RecipientUserId = null;
        var cancelled = await fixture.Outbox.QueueAsync(fixture.Request() with { EventKey = "task:7:reminder" }, CancellationToken.None);
        cancelled.Status = MaxOutboxStatuses.Cancelled;
        await fixture.Db.SaveChangesAsync();

        var controller = fixture.JournalController();
        var response = Assert.IsType<OkObjectResult>(await controller.GetMessages(1, CancellationToken.None, fixture.UserId, 7,
            MaxOutboxStatuses.Queued));
        var row = Assert.Single(JsonSerializer.SerializeToElement(response.Value).EnumerateArray());
        Assert.Equal(match.PublicId, row.GetProperty("PublicId").GetGuid());
        Assert.Equal(JsonValueKind.Null, row.GetProperty("ProviderMessageId").ValueKind);
        Assert.IsType<BadRequestObjectResult>(await controller.GetMessages(taskId: 0));
        Assert.IsType<BadRequestObjectResult>(await controller.GetMessages(status: "unknown"));
    }

    [Fact]
    public async Task AdminDeliveryJournalFiltersByActualSendTimeBeforeLimit()
    {
        await using var fixture = await Fixture.CreateAsync();
        var from = new DateTimeOffset(2026, 11, 13, 0, 0, 0, TimeSpan.FromHours(7));
        var before = from.AddDays(1);
        var match = await fixture.Outbox.QueueAsync(fixture.Request() with { EventKey = "task:7:reminder:dailyOverdue:20261113" }, CancellationToken.None);
        match.Status = MaxOutboxStatuses.Sent;
        match.SentAt = from.UtcDateTime;

        fixture.MoveTimeTo(new DateTimeOffset(fixture.Now.AddMinutes(1), TimeSpan.Zero));
        var later = await fixture.Outbox.QueueAsync(fixture.Request() with { EventKey = "task:7:reminder:dailyOverdue:20261114" }, CancellationToken.None);
        later.Status = MaxOutboxStatuses.Sent;
        later.SentAt = before.UtcDateTime;
        await fixture.Outbox.QueueAsync(fixture.Request() with { EventKey = "task:7:reminder:dailyOverdue:20261115" }, CancellationToken.None);
        var middle = await fixture.Outbox.QueueAsync(fixture.Request() with { EventKey = "task:7:reminder:atDue:20261113100000" }, default);
        middle.Status = MaxOutboxStatuses.Sent;
        middle.SentAt = from.AddHours(9).UtcDateTime;
        fixture.MoveTimeTo(new DateTimeOffset(fixture.Now.AddMinutes(1), TimeSpan.Zero));
        var tied = await fixture.Outbox.QueueAsync(fixture.Request() with { EventKey = "task:7:reminder:before1h:20261113100000" }, default);
        tied.Status = MaxOutboxStatuses.Sent;
        tied.SentAt = middle.SentAt;
        tied.ProviderMessageId = "mid.synthetic-first";
        fixture.MoveTimeTo(new DateTimeOffset(fixture.Now.AddMinutes(1), TimeSpan.Zero));
        var newestCreated = await fixture.Outbox.QueueAsync(fixture.Request() with { EventKey = "task:7:reminder:before15m:20261113100000" }, default);
        newestCreated.Status = MaxOutboxStatuses.Sent;
        newestCreated.SentAt = from.AddHours(1).UtcDateTime;
        match.ProviderMessageId = " ";
        await fixture.Db.SaveChangesAsync();

        var controller = fixture.JournalController();
        var response = Assert.IsType<OkObjectResult>(await controller.GetMessages(take: 1, taskId: 7, sentFrom: from, sentBefore: before));
        var row = Assert.Single(JsonSerializer.SerializeToElement(response.Value).EnumerateArray());
        Assert.Equal(tied.PublicId, row.GetProperty("PublicId").GetGuid());
        Assert.Equal("mid.synthetic-first", row.GetProperty("ProviderMessageId").GetString());
        Assert.Equal(JsonValueKind.Null, row.GetProperty("CancelledAt").ValueKind);
        var next = Assert.IsType<OkObjectResult>(await controller.GetMessages(take: 3, taskId: 7, sentFrom: from, sentBefore: before, skip: 1));
        Assert.Equal(new[] { middle.PublicId, newestCreated.PublicId, match.PublicId },
            JsonSerializer.SerializeToElement(next.Value).EnumerateArray().Select(item => item.GetProperty("PublicId").GetGuid()));
        Assert.All(JsonSerializer.SerializeToElement(next.Value).EnumerateArray(),
            item => Assert.Equal(JsonValueKind.Null, item.GetProperty("ProviderMessageId").ValueKind));
        Assert.IsType<BadRequestObjectResult>(await controller.GetMessages(sentFrom: before, sentBefore: from));
        Assert.IsType<BadRequestObjectResult>(await controller.GetMessages(skip: -1));
    }

    [Fact]
    public async Task AdminDeliveryJournalSearchesExactProviderIdBeforePaging()
    {
        await using var fixture = await Fixture.CreateAsync();
        var match = await fixture.Outbox.QueueAsync(fixture.Request() with { EventKey = "task:7:assigned" }, default);
        match.Status = MaxOutboxStatuses.Sent;
        match.SentAt = fixture.Now;
        match.ProviderMessageId = "mid.Target";
        fixture.MoveTimeTo(new DateTimeOffset(fixture.Now.AddMinutes(1), TimeSpan.Zero));
        var prefix = await fixture.Outbox.QueueAsync(fixture.Request() with { EventKey = "task:7:completed" }, default);
        prefix.Status = MaxOutboxStatuses.Sent;
        prefix.SentAt = fixture.Now;
        prefix.ProviderMessageId = "mid.Target-extra";
        var queued = await fixture.Outbox.QueueAsync(fixture.Request() with { EventKey = "task:7:reminder" }, default);
        queued.ProviderMessageId = match.ProviderMessageId;
        await fixture.Db.SaveChangesAsync();

        var controller = fixture.JournalController();
        var response = Assert.IsType<OkObjectResult>(await controller.GetMessages(take: 1, taskId: 7, providerMessageId: " mid.Target "));
        var row = Assert.Single(JsonSerializer.SerializeToElement(response.Value).EnumerateArray());
        Assert.Equal(match.PublicId, row.GetProperty("PublicId").GetGuid());
        var differentCase = Assert.IsType<OkObjectResult>(await controller.GetMessages(providerMessageId: "mid.target"));
        Assert.Empty(JsonSerializer.SerializeToElement(differentCase.Value).EnumerateArray());
        var nextPage = Assert.IsType<OkObjectResult>(await controller.GetMessages(skip: 1, providerMessageId: "mid.Target"));
        Assert.Empty(JsonSerializer.SerializeToElement(nextPage.Value).EnumerateArray());
        Assert.IsType<BadRequestObjectResult>(await controller.GetMessages(providerMessageId: new string('x', 257)));
    }

    [Fact]
    public async Task AdminDeliveryJournalCountsMatchingRemindersAcrossPages()
    {
        await using var fixture = await Fixture.CreateAsync();
        var from = new DateTimeOffset(2026, 11, 13, 0, 0, 0, TimeSpan.Zero);
        fixture.MoveTimeTo(from);
        var original = await fixture.Outbox.QueueAsync(fixture.Request() with
        {
            EventKey = "task:7:reminder:dailyOverdue:20261113",
        }, default);
        original.Status = MaxOutboxStatuses.Sent;
        original.SentAt = from.UtcDateTime;
        MaxOutboxMessage AddHistoricalRow(string key, int? taskId, int? recipientUserId, DateTimeOffset created)
        {
            var row = new MaxOutboxMessage
            {
                EventKey = key,
                TaskId = taskId,
                Scenario = original.Scenario,
                RecipientLinkId = original.RecipientLinkId,
                RecipientUserId = recipientUserId,
                ProtectedText = original.ProtectedText,
                IdempotencyKey = Guid.NewGuid().ToString("N"),
                CreatedAt = created.UtcDateTime,
                UpdatedAt = created.UtcDateTime,
                Status = MaxOutboxStatuses.Sent,
                SentAt = created.UtcDateTime,
            };
            fixture.Db.MaxOutboxMessages.Add(row);
            return row;
        }
        var latest = AddHistoricalRow(original.EventKey, 7, fixture.UserId, from.AddMinutes(2));
        AddHistoricalRow("task:7:reminder:atDue:20261113110000", 7, fixture.UserId, from.AddMinutes(1));
        AddHistoricalRow(original.EventKey, 8, fixture.UserId, from.AddMinutes(3));
        var recipientUnknown = AddHistoricalRow(original.EventKey, 7, null, from.AddMinutes(4));
        AddHistoricalRow(original.EventKey, 7, fixture.UserId, from.AddDays(1));
        var cancelled = AddHistoricalRow(original.EventKey, 7, fixture.UserId, from.AddMinutes(5));
        cancelled.Status = MaxOutboxStatuses.Cancelled;
        cancelled.SentAt = null;
        await fixture.Db.SaveChangesAsync();

        var controller = fixture.JournalController();
        var page = Assert.IsType<OkObjectResult>(await controller.GetMessages(take: 1, recipientUserId: fixture.UserId,
            taskId: 7, sentFrom: from, sentBefore: from.AddDays(1)));
        var result = Assert.Single(JsonSerializer.SerializeToElement(page.Value).EnumerateArray());
        Assert.Equal(latest.PublicId, result.GetProperty("PublicId").GetGuid());
        Assert.Equal(2, result.GetProperty("ReminderCounts").GetProperty("Total").GetInt32());
        Assert.Equal(2, result.GetProperty("ReminderCounts").GetProperty("Sent").GetInt32());

        var lastPage = Assert.IsType<OkObjectResult>(await controller.GetMessages(take: 1, recipientUserId: fixture.UserId,
            taskId: 7, sentFrom: from, sentBefore: from.AddDays(1), skip: 2));
        var earlier = Assert.Single(JsonSerializer.SerializeToElement(lastPage.Value).EnumerateArray());
        Assert.Equal(original.PublicId, earlier.GetProperty("PublicId").GetGuid());
        Assert.Equal(2, earlier.GetProperty("ReminderCounts").GetProperty("Sent").GetInt32());

        var byCreation = Assert.IsType<OkObjectResult>(await controller.GetMessages(take: 1, recipientUserId: fixture.UserId,
            taskId: 7, createdFrom: from, createdBefore: from.AddDays(1)));
        var newest = Assert.Single(JsonSerializer.SerializeToElement(byCreation.Value).EnumerateArray());
        Assert.Equal(cancelled.PublicId, newest.GetProperty("PublicId").GetGuid());
        Assert.Equal(3, newest.GetProperty("ReminderCounts").GetProperty("Total").GetInt32());
        Assert.Equal(2, newest.GetProperty("ReminderCounts").GetProperty("Sent").GetInt32());

        var history = Assert.IsType<OkObjectResult>(await controller.GetMessages(recipientUserId: fixture.UserId,
            taskId: 7, reminderEventKey: original.EventKey));
        var historyRows = JsonSerializer.SerializeToElement(history.Value).EnumerateArray().ToArray();
        Assert.Equal(4, historyRows.Length);
        Assert.Contains(historyRows, row => row.GetProperty("PublicId").GetGuid() == cancelled.PublicId);
        Assert.All(historyRows, row => Assert.Equal(original.EventKey, row.GetProperty("EventKey").GetString()));
        var allRecipients = Assert.IsType<OkObjectResult>(await controller.GetMessages(taskId: 7, reminderEventKey: original.EventKey));
        var allRecipientRows = JsonSerializer.SerializeToElement(allRecipients.Value).EnumerateArray().ToArray();
        Assert.Equal(5, allRecipientRows.Length);
        Assert.Contains(allRecipientRows, row => row.GetProperty("PublicId").GetGuid() == recipientUnknown.PublicId);
        Assert.All(allRecipientRows, row => Assert.Equal(original.EventKey, row.GetProperty("EventKey").GetString()));
        Assert.IsType<BadRequestObjectResult>(await controller.GetMessages(reminderEventKey: original.EventKey));
        Assert.IsType<BadRequestObjectResult>(await controller.GetMessages(recipientUserId: fixture.UserId, taskId: 8, reminderEventKey: original.EventKey));
    }

    [Fact]
    public async Task AdminDeliveryJournalFiltersByCreationTimeBeforeLimitIncludingCancelledRows()
    {
        await using var fixture = await Fixture.CreateAsync();
        var from = new DateTimeOffset(2026, 11, 13, 0, 0, 0, TimeSpan.FromHours(7));
        var before = from.AddDays(1);
        fixture.MoveTimeTo(from);
        var match = await fixture.Outbox.QueueAsync(fixture.Request() with { EventKey = "task:7:reminder:dailyOverdue:20261113" }, default);
        match.Status = MaxOutboxStatuses.Cancelled;
        match.UpdatedAt = from.AddMinutes(3).AddSeconds(12).UtcDateTime;
        await fixture.Db.SaveChangesAsync();
        fixture.MoveTimeTo(before);
        var later = await fixture.Outbox.QueueAsync(fixture.Request() with { EventKey = "task:7:reminder:dailyOverdue:20261114" }, default);
        later.Status = MaxOutboxStatuses.Cancelled;
        await fixture.Db.SaveChangesAsync();

        var controller = fixture.JournalController();
        var response = Assert.IsType<OkObjectResult>(await controller.GetMessages(take: 1, taskId: 7,
            status: MaxOutboxStatuses.Cancelled, createdFrom: from, createdBefore: before));
        var row = Assert.Single(JsonSerializer.SerializeToElement(response.Value).EnumerateArray());
        Assert.Equal(match.PublicId, row.GetProperty("PublicId").GetGuid());
        Assert.Equal(from.UtcDateTime, row.GetProperty("CreatedAt").GetDateTime());
        Assert.Equal(match.UpdatedAt, row.GetProperty("CancelledAt").GetDateTime());
        Assert.Equal(JsonValueKind.Null, row.GetProperty("SentAt").ValueKind);
        Assert.IsType<BadRequestObjectResult>(await controller.GetMessages(createdFrom: before, createdBefore: from));
    }

    [Fact]
    public async Task AdminDeliveryJournalFiltersAndOrdersByCancellationTimeBeforeLimit()
    {
        await using var fixture = await Fixture.CreateAsync();
        var start = new DateTimeOffset(2026, 11, 13, 0, 0, 0, TimeSpan.FromHours(7));
        var end = start.AddDays(1);
        fixture.MoveTimeTo(start.AddDays(-2));
        var latest = await fixture.Outbox.QueueAsync(fixture.Request() with { EventKey = "task:7:reminder:atDue:20261111180000" }, default);
        latest.Status = MaxOutboxStatuses.Cancelled;
        latest.UpdatedAt = end.AddSeconds(-1).UtcDateTime;
        fixture.MoveTimeTo(start.AddDays(-1));
        var earliest = await fixture.Outbox.QueueAsync(fixture.Request() with { EventKey = "task:7:reminder:atDue:20261112180000" }, default);
        earliest.Status = MaxOutboxStatuses.Cancelled;
        earliest.UpdatedAt = start.UtcDateTime;
        earliest.LastErrorCode = "task-reminder-task-closed";
        var outside = await fixture.Outbox.QueueAsync(fixture.Request() with { EventKey = "task:7:reminder:atDue:20261112200000" }, default);
        outside.Status = MaxOutboxStatuses.Cancelled;
        outside.UpdatedAt = end.UtcDateTime;
        outside.LastErrorCode = earliest.LastErrorCode;
        var queued = await fixture.Outbox.QueueAsync(fixture.Request() with { EventKey = "task:7:reminder:atDue:20261112210000" }, default);
        queued.UpdatedAt = end.AddSeconds(-1).UtcDateTime;
        queued.LastErrorCode = earliest.LastErrorCode;
        await fixture.Db.SaveChangesAsync();

        var controller = fixture.JournalController();
        var response = Assert.IsType<OkObjectResult>(await controller.GetMessages(take: 2, taskId: 7,
            recipientUserId: fixture.UserId, cancelledFrom: start, cancelledBefore: end));
        var rows = JsonSerializer.SerializeToElement(response.Value).EnumerateArray().ToArray();
        Assert.Equal(new[] { latest.PublicId, earliest.PublicId }, rows.Select(row => row.GetProperty("PublicId").GetGuid()));
        Assert.Equal(latest.UpdatedAt, rows[0].GetProperty("CancelledAt").GetDateTime());
        var filtered = Assert.IsType<OkObjectResult>(await controller.GetMessages(take: 1, taskId: 7,
            recipientUserId: fixture.UserId, cancelledFrom: start, cancelledBefore: end,
            cancellationCode: earliest.LastErrorCode));
        var match = Assert.Single(JsonSerializer.SerializeToElement(filtered.Value).EnumerateArray());
        Assert.Equal(earliest.PublicId, match.GetProperty("PublicId").GetGuid());
        Assert.IsType<BadRequestObjectResult>(await controller.GetMessages(status: MaxOutboxStatuses.Sent,
            cancellationCode: earliest.LastErrorCode));
        Assert.IsType<BadRequestObjectResult>(await controller.GetMessages(sentFrom: start,
            cancellationCode: earliest.LastErrorCode));
        Assert.IsType<BadRequestObjectResult>(await controller.GetMessages(cancelledFrom: end, cancelledBefore: start));
        Assert.IsType<BadRequestObjectResult>(await controller.GetMessages(status: MaxOutboxStatuses.Sent, cancelledFrom: start));
    }

    [Fact]
    public async Task AdminDeliveryJournalFindsTaskWithHashedEventKey()
    {
        await using var fixture = await Fixture.CreateAsync();
        var task = await AddMaxTaskAsync(fixture);
        var delivery = await fixture.Outbox.QueueAsync(TaskRequest(fixture, task) with
        {
            TaskId = task.Id,
            EventKey = $"task:{task.Id}:{new string('x', 100)}",
        }, CancellationToken.None);
        Assert.StartsWith("sha256:", delivery.EventKey);
        Assert.Equal(task.Id, delivery.TaskId);

        var controller = fixture.JournalController();
        var response = Assert.IsType<OkObjectResult>(await controller.GetMessages(taskId: task.Id));
        var row = Assert.Single(JsonSerializer.SerializeToElement(response.Value).EnumerateArray());
        Assert.Equal(delivery.PublicId, row.GetProperty("PublicId").GetGuid());
        Assert.Equal(task.Id, row.GetProperty("TaskId").GetInt32());
        response = Assert.IsType<OkObjectResult>(await controller.GetMessages(taskId: task.Id + 1));
        Assert.Equal(0, JsonSerializer.SerializeToElement(response.Value).GetArrayLength());
    }

    [Fact]
    public async Task AdminDeliveryJournalShowsOnlyCatalogLabelsForRecognizedTaskEvents()
    {
        await using var fixture = await Fixture.CreateAsync();
        var task = await AddMaxTaskAsync(fixture);
        var assigned = await fixture.Outbox.QueueAsync(TaskRequest(fixture, task) with
        {
            TaskId = task.Id,
            EventKey = $"task:{task.Id}:{new string('a', 90)}",
            NotificationType = UserNotificationTypes.TaskAssigned,
        }, default);
        var comment = await fixture.Outbox.QueueAsync(TaskRequest(fixture, task) with
        {
            EventKey = $"task:{task.Id}:comment:2",
            NotificationType = UserNotificationTypes.TaskComment,
        }, default);
        var reassigned = await fixture.Outbox.QueueAsync(TaskRequest(fixture, task) with
        {
            TaskId = task.Id,
            EventKey = $"task:{task.Id}:reassigned-to:{fixture.UserId}:{new string('1', 70)}",
            NotificationType = UserNotificationTypes.TaskAssigned,
        }, default);
        var removed = await fixture.Outbox.QueueAsync(TaskRequest(fixture, task) with
        {
            TaskId = task.Id,
            EventKey = $"task:{task.Id}:reassigned-from:{fixture.UserId}:20261115091000000",
            NotificationType = UserNotificationTypes.TaskChanged,
        }, default);
        var dueAt = await fixture.Outbox.QueueAsync(TaskRequest(fixture, task) with
        {
            TaskId = task.Id,
            EventKey = $"task:{task.Id}:due-at:202611150910:{fixture.UserId}:638000000000000000",
            NotificationType = UserNotificationTypes.TaskChanged,
        }, default);
        var mismatched = await fixture.Outbox.QueueAsync(TaskRequest(fixture, task) with
        {
            TaskId = task.Id,
            EventKey = $"task:{task.Id}:due-at:202611160910:{fixture.UserId}:638000000000000001",
            NotificationType = UserNotificationTypes.TaskChanged,
        }, default);
        mismatched.TaskId = task.Id + 1;
        var corrupted = await fixture.Outbox.QueueAsync(TaskRequest(fixture, task) with
        {
            EventKey = $"task:{task.Id}:comment:3",
            NotificationType = UserNotificationTypes.TaskComment,
        }, default);
        corrupted.ProtectedText = "invalid protected value";
        var system = await fixture.Outbox.QueueAsync(fixture.Request(), default);
        await fixture.Db.SaveChangesAsync();

        var response = Assert.IsType<OkObjectResult>(await fixture.JournalController().GetMessages());
        var rows = JsonSerializer.SerializeToElement(response.Value).EnumerateArray()
            .ToDictionary(row => row.GetProperty("PublicId").GetGuid());
        Assert.Equal("Новая задача", rows[assigned.PublicId].GetProperty("TaskEventLabel").GetString());
        Assert.Equal("Комментарий по задаче", rows[comment.PublicId].GetProperty("TaskEventLabel").GetString());
        Assert.StartsWith("sha256:", reassigned.EventKey);
        Assert.Equal("Задача назначена вам", rows[reassigned.PublicId].GetProperty("TaskEventLabel").GetString());
        Assert.Equal("Задача снята с вас", rows[removed.PublicId].GetProperty("TaskEventLabel").GetString());
        Assert.Equal("Изменён срок задачи", rows[dueAt.PublicId].GetProperty("TaskEventLabel").GetString());
        Assert.Equal(UserNotificationTypes.Find(UserNotificationTypes.TaskChanged)!.Label,
            rows[mismatched.PublicId].GetProperty("TaskEventLabel").GetString());
        Assert.Equal(JsonValueKind.Null, rows[corrupted.PublicId].GetProperty("TaskEventLabel").ValueKind);
        Assert.Equal(JsonValueKind.Null, rows[system.PublicId].GetProperty("TaskEventLabel").ValueKind);
        Assert.All(rows.Values, row => Assert.False(row.TryGetProperty("ProtectedText", out _)));
    }

    [Theory]
    [InlineData(UserNotificationTypes.TaskReminder, "provider-timeout", true)]
    [InlineData(UserNotificationTypes.TaskReminder, "rate-limited", false)]
    [InlineData(UserNotificationTypes.SystemAdminWarning, "provider-timeout", false)]
    [InlineData(UserNotificationTypes.SystemAdminWarning, "delivery-outcome-unknown", true)]
    public async Task AdminDeliveryJournalAndRetryAgreeOnUnconfirmedOutcome(string type, string errorCode, bool unconfirmed)
    {
        await using var fixture = await Fixture.CreateAsync();
        var delivery = await fixture.Outbox.QueueAsync(fixture.Request() with
        {
            EventKey = new string('e', 90),
            NotificationType = type,
        }, CancellationToken.None);
        delivery.Status = MaxOutboxStatuses.Failed;
        delivery.LastErrorCode = errorCode;
        delivery.AttemptCount = 1;
        await fixture.Db.SaveChangesAsync();

        var response = Assert.IsType<OkObjectResult>(await fixture.JournalController().GetMessages());
        var row = Assert.Single(JsonSerializer.SerializeToElement(response.Value).EnumerateArray());
        Assert.Equal(unconfirmed, row.GetProperty("DeliveryUnconfirmed").GetBoolean());
        Assert.False(row.TryGetProperty("ProtectedText", out _));
        if (unconfirmed)
        {
            await Assert.ThrowsAsync<InvalidOperationException>(() => fixture.Outbox.RetryAsync(
                delivery.PublicId, fixture.UserId, "Администратор", CancellationToken.None));
            fixture.Db.ChangeTracker.Clear();
            var api = new RecordingApiClient();
            var processor = fixture.Processor(api);
            Assert.Equal(1, await processor.ProcessBatchAsync(CancellationToken.None));
            Assert.Equal(0, await processor.ProcessBatchAsync(CancellationToken.None));
            Assert.Empty(api.Messages);
            Assert.Equal("delivery-outcome-unknown",
                (await fixture.Db.MaxOutboxMessages.SingleAsync()).LastErrorCode);
        }
        else
        {
            Assert.True(await fixture.Outbox.RetryAsync(delivery.PublicId, fixture.UserId, "Администратор", CancellationToken.None));
        }
    }

    [Fact]
    public async Task QueueRequiresVerifiedRecipientAndEnabledScenario()
    {
        await using var fixture = await Fixture.CreateAsync(linked: false);
        var request = fixture.Request();
        await Assert.ThrowsAsync<InvalidOperationException>(() => fixture.Outbox.QueueAsync(request, CancellationToken.None));
        Assert.Empty(await fixture.Db.MaxOutboxMessages.ToListAsync());
    }

    [Fact]
    public async Task NotificationHonorsPersonalMaxPreference()
    {
        await using var fixture = await Fixture.CreateAsync();
        fixture.Db.UserSettings.Add(new UserSetting
        {
            UserId = fixture.UserId,
            Key = UserNotificationPreferenceSettings.SettingKey,
            Value = UserNotificationPreferenceSettings.Serialize(new UserNotificationPreferenceSnapshot(
                [],
                new Dictionary<string, IReadOnlyList<string>>
                {
                    [UserNotificationTypes.SystemAdminWarning] = [NotificationChannels.Max],
                })),
        });
        await fixture.Db.SaveChangesAsync();

        await Assert.ThrowsAsync<InvalidOperationException>(() => fixture.Outbox.QueueAsync(fixture.Request(), CancellationToken.None));
        Assert.Empty(await fixture.Db.MaxOutboxMessages.ToListAsync());
    }

    [Fact]
    public async Task LongEventKeyRechecksPersonalMaxOptOutBeforeDelivery()
    {
        await using var fixture = await Fixture.CreateAsync();
        var eventKey = "task:completed:" + new string('я', 100);
        var request = fixture.Request() with { EventKey = eventKey, NotificationType = UserNotificationTypes.TaskCompleted };
        var queued = await fixture.Outbox.QueueAsync(request, CancellationToken.None);
        fixture.Db.UserNotifications.Add(new UserNotification
        {
            RecipientUserId = fixture.UserId,
            EventKey = eventKey,
            Type = UserNotificationTypes.TaskCompleted,
            Title = "Задача выполнена",
            ObjectType = "system",
        });
        fixture.Db.UserSettings.Add(new UserSetting
        {
            UserId = fixture.UserId,
            Key = UserNotificationPreferenceSettings.SettingKey,
            Value = UserNotificationPreferenceSettings.Serialize(new UserNotificationPreferenceSnapshot(
                [], new Dictionary<string, IReadOnlyList<string>>
                {
                    [UserNotificationTypes.TaskCompleted] = [NotificationChannels.Max],
                })),
        });
        await fixture.Db.SaveChangesAsync();
        var api = new RecordingApiClient();

        Assert.Equal(1, await fixture.Processor(api).ProcessBatchAsync(CancellationToken.None));

        Assert.Equal(MaxOutboxStatuses.Cancelled, queued.Status);
        Assert.Equal("recipient-preference-disabled", queued.LastErrorCode);
        Assert.Equal(0, queued.AttemptCount);
        Assert.Empty(api.Messages);
    }

    [Fact]
    public async Task QueueIsIdempotentAndProtectsTextAndUrl()
    {
        await using var fixture = await Fixture.CreateAsync();
        var first = await fixture.Outbox.QueueAsync(fixture.Request(), CancellationToken.None);
        var second = await fixture.Outbox.QueueAsync(fixture.Request(), CancellationToken.None);

        Assert.Equal(first.Id, second.Id);
        Assert.DoesNotContain("Критическое уведомление", first.ProtectedText);
        Assert.DoesNotContain("opaque-link", first.ProtectedActionUrl);
        Assert.Equal("Содержимое скрыто: сообщение MAX.", first.BodyPreview);
        Assert.Single(await fixture.Db.MaxOutboxMessages.ToListAsync());
    }

    [Fact]
    public async Task DocumentsRequireHttpsLink()
    {
        await using var fixture = await Fixture.CreateAsync();
        var request = fixture.Request() with { Scenario = MaxMessengerScenarios.Documents, ActionUrl = null };
        await Assert.ThrowsAsync<InvalidOperationException>(() => fixture.Outbox.QueueAsync(request, CancellationToken.None));
        request = request with { ActionUrl = "http://crm.example.test/document" };
        await Assert.ThrowsAsync<InvalidOperationException>(() => fixture.Outbox.QueueAsync(request, CancellationToken.None));
    }

    [Fact]
    public async Task NotificationsWaitForQuietHoursToEndAndDailyLimitStillApplies()
    {
        await using var fixture = await Fixture.CreateAsync();
        await fixture.ConfigureLimitsAsync(quietHoursEnabled: true, dailyLimit: 20);
        var deferred = await fixture.Outbox.QueueAsync(fixture.Request(), CancellationToken.None);
        Assert.Equal(new DateTime(2026, 8, 1, 2, 0, 0, DateTimeKind.Utc), deferred.NextAttemptAt);
        var api = new RecordingApiClient();
        Assert.Equal(0, await fixture.Processor(api).ProcessBatchAsync(CancellationToken.None));
        fixture.MoveTimeTo(new DateTimeOffset(2026, 8, 1, 2, 0, 0, TimeSpan.Zero));
        Assert.Equal(1, await fixture.Processor(api).ProcessBatchAsync(CancellationToken.None));
        Assert.Single(api.Messages);

        await fixture.ConfigureLimitsAsync(quietHoursEnabled: false, dailyLimit: 1);
        Assert.Equal(deferred.Id, (await fixture.Outbox.QueueAsync(fixture.Request(), CancellationToken.None)).Id);
        var overflow = await fixture.Outbox.QueueAsync(
            fixture.Request() with { EventKey = "critical:event:2" }, CancellationToken.None);
        Assert.Equal(new DateTime(2026, 8, 1, 17, 0, 0, DateTimeKind.Utc), overflow.NextAttemptAt);
        Assert.Equal(MaxOutboxStatuses.Queued, overflow.Status);
        Assert.Equal(2, await fixture.Db.MaxOutboxMessages.CountAsync());
        Assert.Equal(0, await fixture.Processor(api).ProcessBatchAsync(CancellationToken.None));
        Assert.Single(api.Messages);
    }

    [Theory]
    [InlineData(MaxOutboxStatuses.Queued)]
    [InlineData(MaxOutboxStatuses.Failed)]
    [InlineData(MaxOutboxStatuses.Processing)]
    public async Task ProcessorSpreadsBacklogAcrossDaysAfterLimitIsReduced(string status)
    {
        await using var fixture = await Fixture.CreateAsync();
        for (var i = 0; i < 3; i++)
            await fixture.Outbox.QueueAsync(fixture.Request() with { EventKey = $"backlog:{i}" }, CancellationToken.None);
        var priorAttempts = status == MaxOutboxStatuses.Queued ? 0 : 1;
        foreach (var message in await fixture.Db.MaxOutboxMessages.ToListAsync())
        {
            message.Status = status;
            message.AttemptCount = priorAttempts;
            message.UpdatedAt = fixture.Now.AddMinutes(-6);
        }
        await fixture.Db.SaveChangesAsync();
        await fixture.ConfigureLimitsAsync(quietHoursEnabled: false, dailyLimit: 1);
        var api = new RecordingApiClient();

        Assert.Equal(3, await fixture.Processor(api).ProcessBatchAsync(CancellationToken.None));
        Assert.Single(api.Messages);
        var deferred = await fixture.Db.MaxOutboxMessages.Where(item => item.Status == MaxOutboxStatuses.Queued).ToListAsync();
        Assert.Equal(2, deferred.Count);
        Assert.All(deferred, item =>
        {
            Assert.Equal(new DateTime(2026, 7, 31, 17, 0, 0, DateTimeKind.Utc), item.NextAttemptAt);
            Assert.Equal(priorAttempts, item.AttemptCount);
        });
        Assert.Equal(0, await fixture.Processor(api).ProcessBatchAsync(CancellationToken.None));

        fixture.MoveTimeTo(new DateTimeOffset(2026, 7, 31, 17, 0, 0, TimeSpan.Zero));
        Assert.Equal(2, await fixture.Processor(api).ProcessBatchAsync(CancellationToken.None));
        Assert.Equal(2, api.Messages.Count);
        fixture.MoveTimeTo(new DateTimeOffset(2026, 8, 1, 17, 0, 0, TimeSpan.Zero));
        Assert.Equal(1, await fixture.Processor(api).ProcessBatchAsync(CancellationToken.None));
        Assert.Equal(3, api.Messages.Count);
        Assert.Equal(3, await fixture.Db.MaxOutboxMessages.CountAsync(item => item.Status == MaxOutboxStatuses.Sent));
    }

    [Fact]
    public async Task DailyQuotaUsesActualDeliveryDayAndLeavesManualDocumentsLimited()
    {
        await using var fixture = await Fixture.CreateAsync();
        var sent = await fixture.Outbox.QueueAsync(fixture.Request(), CancellationToken.None);
        sent.Status = MaxOutboxStatuses.Sent;
        sent.NextAttemptAt = fixture.Now.AddDays(-1);
        sent.SentAt = fixture.Now;
        await fixture.Db.SaveChangesAsync();
        await fixture.ConfigureLimitsAsync(quietHoursEnabled: false, dailyLimit: 1);

        var deferred = await fixture.Outbox.QueueAsync(fixture.Request() with { EventKey = "quota:actual-day" }, CancellationToken.None);

        Assert.Equal(new DateTime(2026, 7, 31, 17, 0, 0, DateTimeKind.Utc), deferred.NextAttemptAt);
        await Assert.ThrowsAsync<InvalidOperationException>(() => fixture.Outbox.QueueAsync(
            fixture.Request() with { EventKey = "document:limited", Scenario = MaxMessengerScenarios.Documents }, CancellationToken.None));
        Assert.Equal(2, await fixture.Db.MaxOutboxMessages.CountAsync());
    }

    [Theory]
    [InlineData("Asia/Novosibirsk", "2026-10-25T02:00:00Z")]
    [InlineData("Europe/Berlin", "2026-10-25T08:00:00Z")]
    public async Task QuotaDeferralRespectsQuietHoursAndDaylightSavingTime(string timeZone, string expectedUtc)
    {
        await using var fixture = await Fixture.CreateAsync();
        fixture.MoveTimeTo(new DateTimeOffset(2026, 10, 24, 10, 0, 0, TimeSpan.Zero));
        await fixture.ConfigureLimitsAsync(quietHoursEnabled: true, dailyLimit: 1, timeZone: timeZone);
        var api = new RecordingApiClient();
        await fixture.Outbox.QueueAsync(fixture.Request(), CancellationToken.None);
        Assert.Equal(1, await fixture.Processor(api).ProcessBatchAsync(CancellationToken.None));

        var request = fixture.Request() with { EventKey = "quota:quiet-hours", NotificationType = UserNotificationTypes.PaymentChanged };
        var deferred = await fixture.Outbox.QueueAsync(request, CancellationToken.None);
        Assert.Equal(DateTimeOffset.Parse(expectedUtc).UtcDateTime, deferred.NextAttemptAt);
        Assert.Equal(deferred.Id, (await fixture.Outbox.QueueAsync(request, CancellationToken.None)).Id);
        Assert.Equal(0, await fixture.Processor(api).ProcessBatchAsync(CancellationToken.None));
        fixture.MoveTimeTo(new DateTimeOffset(deferred.NextAttemptAt));
        Assert.Equal(1, await fixture.Processor(api).ProcessBatchAsync(CancellationToken.None));
        Assert.Equal(2, api.Messages.Count);
        Assert.Equal(0, await fixture.Processor(api).ProcessBatchAsync(CancellationToken.None));
    }

    [Fact]
    public async Task ProcessorAppliesDailyLimitAfterQuietHoursMoveBacklogIntoSameMorning()
    {
        await using var fixture = await Fixture.CreateAsync();
        for (var i = 0; i < 3; i++)
            await fixture.Outbox.QueueAsync(fixture.Request() with { EventKey = $"quiet-backlog:{i}" }, CancellationToken.None);
        await fixture.ConfigureLimitsAsync(quietHoursEnabled: true, dailyLimit: 1);
        var api = new RecordingApiClient();
        Assert.Equal(3, await fixture.Processor(api).ProcessBatchAsync(CancellationToken.None));
        Assert.Empty(api.Messages);
        fixture.MoveTimeTo(new DateTimeOffset(2026, 8, 1, 2, 0, 0, TimeSpan.Zero));

        Assert.Equal(3, await fixture.Processor(api).ProcessBatchAsync(CancellationToken.None));

        Assert.Single(api.Messages);
        var pending = await fixture.Db.MaxOutboxMessages.Where(item => item.Status == MaxOutboxStatuses.Queued).ToListAsync();
        Assert.Equal(2, pending.Count);
        Assert.All(pending, item => Assert.Equal(new DateTime(2026, 8, 2, 2, 0, 0, DateTimeKind.Utc), item.NextAttemptAt));
        Assert.Equal(0, await fixture.Processor(api).ProcessBatchAsync(CancellationToken.None));
    }

    [Theory]
    [InlineData("unlinked", "recipient-unlinked")]
    [InlineData("inactive", "recipient-preference-disabled")]
    [InlineData("unapproved", "recipient-preference-disabled")]
    public async Task DeferredNotificationRechecksRecipientAccess(string reason, string errorCode)
    {
        await using var fixture = await Fixture.CreateAsync();
        await fixture.ConfigureLimitsAsync(quietHoursEnabled: false, dailyLimit: 1);
        await fixture.Outbox.QueueAsync(fixture.Request(), CancellationToken.None);
        await fixture.Processor(new RecordingApiClient()).ProcessBatchAsync(CancellationToken.None);
        var deferred = await fixture.Outbox.QueueAsync(fixture.Request() with { EventKey = "quota:access-revoked" }, CancellationToken.None);
        if (reason == "unlinked")
            (await fixture.Db.MaxRecipientLinks.SingleAsync()).Status = MaxRecipientLinkStatuses.OptedOut;
        else
        {
            var user = await fixture.Db.Users.SingleAsync();
            user.IsActive = reason != "inactive";
            user.IsApproved = reason != "unapproved";
        }
        await fixture.Db.SaveChangesAsync();
        fixture.MoveTimeTo(new DateTimeOffset(deferred.NextAttemptAt));
        var api = new RecordingApiClient();

        Assert.Equal(1, await fixture.Processor(api).ProcessBatchAsync(CancellationToken.None));

        Assert.Equal(MaxOutboxStatuses.Cancelled, deferred.Status);
        Assert.Equal(errorCode, deferred.LastErrorCode);
        Assert.Equal(0, deferred.AttemptCount);
        Assert.Empty(api.Messages);
    }

    [Fact]
    public async Task ProcessorDefersAlreadyQueuedMessageWhenQuietHoursTurnedOn()
    {
        await using var fixture = await Fixture.CreateAsync();
        var queued = await fixture.Outbox.QueueAsync(fixture.Request(), CancellationToken.None);
        await fixture.ConfigureLimitsAsync(quietHoursEnabled: true, dailyLimit: 20);
        var api = new RecordingApiClient();

        Assert.Equal(1, await fixture.Processor(api).ProcessBatchAsync(CancellationToken.None));
        var stored = await fixture.Db.MaxOutboxMessages.AsNoTracking().SingleAsync(item => item.Id == queued.Id);
        Assert.Equal(MaxOutboxStatuses.Queued, stored.Status);
        Assert.Equal(new DateTime(2026, 8, 1, 2, 0, 0, DateTimeKind.Utc), stored.NextAttemptAt);
        Assert.Equal(0, stored.AttemptCount);
        Assert.Empty(api.Messages);
    }

    [Fact]
    public async Task ProcessorCancelsPendingNotificationAfterPersonalMaxOptOut()
    {
        await using var fixture = await Fixture.CreateAsync();
        var queued = await fixture.Outbox.QueueAsync(fixture.Request(), CancellationToken.None);
        fixture.Db.UserNotifications.Add(new UserNotification
        {
            RecipientUserId = fixture.UserId,
            Type = UserNotificationTypes.SystemAdminWarning,
            EventKey = "critical:event:1",
            Title = "Системное предупреждение",
            BodyPreview = "Подробности остаются в CRM",
            ObjectType = "system",
        });
        fixture.Db.UserSettings.Add(new UserSetting
        {
            UserId = fixture.UserId,
            Key = UserNotificationPreferenceSettings.SettingKey,
            Value = UserNotificationPreferenceSettings.Serialize(new UserNotificationPreferenceSnapshot(
                [], new Dictionary<string, IReadOnlyList<string>>
                {
                    [UserNotificationTypes.SystemAdminWarning] = [NotificationChannels.Max],
                })),
        });
        await fixture.Db.SaveChangesAsync();
        var api = new RecordingApiClient();

        Assert.Equal(1, await fixture.Processor(api).ProcessBatchAsync(CancellationToken.None));
        var stored = await fixture.Db.MaxOutboxMessages.AsNoTracking().SingleAsync(message => message.Id == queued.Id);
        Assert.Equal(MaxOutboxStatuses.Cancelled, stored.Status);
        Assert.Equal("recipient-preference-disabled", stored.LastErrorCode);
        Assert.Empty(api.Messages);
    }

    [Fact]
    public async Task ProcessorSendsQueuedMessageAndStoresOnlyProviderId()
    {
        await using var fixture = await Fixture.CreateAsync();
        var queued = await fixture.Outbox.QueueAsync(fixture.Request(), CancellationToken.None);
        var api = new RecordingApiClient();
        var processor = fixture.Processor(api);

        Assert.Equal(1, await processor.ProcessBatchAsync(CancellationToken.None));
        var stored = await fixture.Db.MaxOutboxMessages.AsNoTracking().SingleAsync(item => item.Id == queued.Id);
        Assert.Equal(MaxOutboxStatuses.Sent, stored.Status);
        Assert.Equal("max-message-1", stored.ProviderMessageId);
        Assert.Single(api.Messages);
        Assert.Equal(MaxMessageTemplateCatalog.RenderNotification(UserNotificationTypes.SystemAdminWarning), api.Messages[0].Text);
        Assert.Equal("https://crm.example.test/opaque-link", api.Messages[0].Url?.AbsoluteUri);
    }

    [Fact]
    public async Task NotificationUsesSafeServerTemplateAndRequiresHttpsAction()
    {
        await using var fixture = await Fixture.CreateAsync();
        var unsafeRequest = fixture.Request() with
        {
            Text = "Паспорт 1234 567890",
            ActionUrl = null,
        };
        await Assert.ThrowsAsync<InvalidOperationException>(() => fixture.Outbox.QueueAsync(unsafeRequest, CancellationToken.None));

        var queued = await fixture.Outbox.QueueAsync(unsafeRequest with { ActionUrl = "https://crm.example.test/open/opaque" }, CancellationToken.None);
        var api = new RecordingApiClient();
        await fixture.Processor(api).ProcessBatchAsync(CancellationToken.None);
        Assert.DoesNotContain("1234", queued.ProtectedText, StringComparison.Ordinal);
        Assert.DoesNotContain("567890", queued.ProtectedText, StringComparison.Ordinal);
        Assert.Equal(MaxMessageTemplateCatalog.RenderNotification(UserNotificationTypes.SystemAdminWarning), api.Messages.Single().Text);
    }

    [Theory]
    [InlineData(UserNotificationTypes.TaskAssigned, "Новая задача")]
    [InlineData(UserNotificationTypes.CourtDecisionRecorded, "Судебное решение")]
    [InlineData(UserNotificationTypes.CourtDecisionPublished, "Судебный акт или решение")]
    [InlineData(UserNotificationTypes.PaymentChanged, "Изменение платежа")]
    public async Task NotificationTypesUseNeutralTemplatesWithoutSourceDetails(string type, string label)
    {
        await using var fixture = await Fixture.CreateAsync();
        var task = type == UserNotificationTypes.TaskAssigned ? await AddMaxTaskAsync(fixture) : null;
        var request = task is null ? fixture.Request() : TaskRequest(fixture, task);
        var queued = await fixture.QueueForFrontend(TaskFrontend).QueueAsync(request with
        {
            NotificationType = type,
            Text = "Секретное содержание дела №123 и платёж 500 ₽",
            EventKey = task is null ? $"event:{type}:123" : $"task:{task.Id}:assigned",
        }, CancellationToken.None);

        var api = new RecordingApiClient();
        await fixture.Processor(api, TaskFrontend).ProcessBatchAsync(CancellationToken.None);
        var sentText = Assert.Single(api.Messages).Text;
        Assert.Contains(label, sentText, StringComparison.Ordinal);
        if (task is not null) Assert.Contains(task.Title, sentText, StringComparison.Ordinal);
        Assert.DoesNotContain("№123", sentText, StringComparison.Ordinal);
        Assert.DoesNotContain("500", sentText, StringComparison.Ordinal);
        Assert.DoesNotContain("Секретное", queued.ProtectedText, StringComparison.Ordinal);
    }

    [Fact]
    public async Task UnknownAndSilentNotificationTypesCannotBeQueued()
    {
        await using var fixture = await Fixture.CreateAsync();
        await Assert.ThrowsAsync<InvalidOperationException>(() => fixture.Outbox.QueueAsync(
            fixture.Request() with { NotificationType = "unknown" }, CancellationToken.None));
        await Assert.ThrowsAsync<InvalidOperationException>(() => fixture.Outbox.QueueAsync(
            fixture.Request() with { NotificationType = UserNotificationTypes.CaseDocument }, CancellationToken.None));
        Assert.Empty(await fixture.Db.MaxOutboxMessages.ToListAsync());
    }

    [Fact]
    public async Task TransientFailureGetsBoundedBackoffAndUnlinkedRecipientIsCancelled()
    {
        await using var fixture = await Fixture.CreateAsync();
        var queued = await fixture.Outbox.QueueAsync(fixture.Request(), CancellationToken.None);
        await fixture.Processor(new RecordingApiClient(transientFailure: true)).ProcessBatchAsync(CancellationToken.None);
        var failed = await fixture.Db.MaxOutboxMessages.SingleAsync(item => item.Id == queued.Id);
        Assert.Equal(MaxOutboxStatuses.Failed, failed.Status);
        Assert.Equal(fixture.Now.AddMinutes(1), failed.NextAttemptAt);

        failed.NextAttemptAt = fixture.Now;
        failed.RecipientLink.Status = MaxRecipientLinkStatuses.OptedOut;
        await fixture.Db.SaveChangesAsync();
        await fixture.Processor(new RecordingApiClient()).ProcessBatchAsync(CancellationToken.None);
        fixture.Db.ChangeTracker.Clear();
        var cancelled = await fixture.Db.MaxOutboxMessages.AsNoTracking().SingleAsync(item => item.Id == queued.Id);
        Assert.Equal(MaxOutboxStatuses.Cancelled, cancelled.Status);
        Assert.Equal("recipient-unlinked", cancelled.LastErrorCode);
    }

    [Fact]
    public async Task ProcessorCancelsVerifiedLinkWithoutProviderRecipientId()
    {
        await using var fixture = await Fixture.CreateAsync();
        var queued = await fixture.Outbox.QueueAsync(fixture.Request(), CancellationToken.None);
        var link = await fixture.Db.MaxRecipientLinks.SingleAsync(item => item.UserId == fixture.UserId);
        link.MaxUserId = null;
        await fixture.Db.SaveChangesAsync();
        var api = new RecordingApiClient();

        Assert.Equal(1, await fixture.Processor(api).ProcessBatchAsync(CancellationToken.None));

        fixture.Db.ChangeTracker.Clear();
        var cancelled = await fixture.Db.MaxOutboxMessages.AsNoTracking().SingleAsync(item => item.Id == queued.Id);
        Assert.Equal(MaxOutboxStatuses.Cancelled, cancelled.Status);
        Assert.Equal("recipient-unlinked", cancelled.LastErrorCode);
        Assert.Empty(api.Messages);
    }

    [Fact]
    public async Task ProviderTimeoutGetsRetryWithoutLeakingException()
    {
        await using var fixture = await Fixture.CreateAsync();
        var queued = await fixture.Outbox.QueueAsync(fixture.Request(), CancellationToken.None);
        await fixture.Processor(new TimeoutApiClient()).ProcessBatchAsync(CancellationToken.None);

        var failed = await fixture.Db.MaxOutboxMessages.AsNoTracking().SingleAsync(item => item.Id == queued.Id);
        Assert.Equal(MaxOutboxStatuses.Failed, failed.Status);
        Assert.Equal("provider-timeout", failed.LastErrorCode);
        Assert.Equal(fixture.Now.AddMinutes(1), failed.NextAttemptAt);
    }

    [Fact]
    public async Task ManualRetryRequeuesFailedMessageAndCreatesAuditEvent()
    {
        await using var fixture = await Fixture.CreateAsync();
        var queued = await fixture.Outbox.QueueAsync(fixture.Request(), CancellationToken.None);
        await fixture.Processor(new RecordingApiClient(transientFailure: true)).ProcessBatchAsync(CancellationToken.None);

        var retried = await fixture.Outbox.RetryAsync(queued.PublicId, fixture.UserId, "Администратор", CancellationToken.None);
        var stored = await fixture.Db.MaxOutboxMessages.AsNoTracking().SingleAsync(item => item.Id == queued.Id);
        var audit = await fixture.Db.ObjectAuditEvents.AsNoTracking().SingleAsync(item => item.ObjectType == "max-outbox-message");

        Assert.True(retried);
        Assert.Equal(MaxOutboxStatuses.Queued, stored.Status);
        Assert.Equal("Retried", audit.Action);
        Assert.DoesNotContain("Критическое уведомление", audit.MetadataJson, StringComparison.Ordinal);
    }

    [Fact]
    public void MaxSettingsAuditListsChangesWithoutSecrets()
    {
        var previous = new MaxNotificationDiagnosticsDto();
        var next = new MaxNotificationDiagnosticsDto
        {
            Enabled = true,
            BotTokenSet = true,
            WebhookSecretSet = true,
            DocumentsEnabled = true,
            DailyLimitPerRecipient = 15,
            TechnicalPayloadRetentionDays = 30
        };

        var audit = NotificationSettingsAudit.CreateMaxSettingsUpdatedEvent(
            null, previous, next, botTokenChanged: true, webhookSecretChanged: true);

        Assert.NotNull(audit);
        Assert.Contains("MaxBotToken", audit.MetadataJson, StringComparison.Ordinal);
        Assert.Contains("MaxWebhookSecret", audit.MetadataJson, StringComparison.Ordinal);
        Assert.DoesNotContain("bot-token", audit.MetadataJson, StringComparison.Ordinal);
        Assert.DoesNotContain("webhook-secret", audit.MetadataJson, StringComparison.Ordinal);
    }

    private sealed class Fixture : IAsyncDisposable
    {
        private readonly SqliteConnection _connection;
        private readonly DirectoryInfo _keys;
        private readonly IDataProtectionProvider _protection;
        private readonly SystemMaxNotificationService _settings;
        private readonly FixedTimeProvider _time;
        public PaymentContext Db { get; }
        public MaxOutboxService Outbox { get; }
        public int UserId { get; }
        public DateTime Now => _time.GetUtcNow().UtcDateTime;
        public void MoveTimeTo(DateTimeOffset now) => _time.Set(now);
        public void SetPayload(MaxOutboxMessage message, string payload)
            => message.ProtectedText = _protection.CreateProtector("PayPlanner.Notifications.Max.Outbox.v1").Protect(payload);
        public string ReadPayload(MaxOutboxMessage message)
            => _protection.CreateProtector("PayPlanner.Notifications.Max.Outbox.v1").Unprotect(message.ProtectedText);
        public MaxMessengerController JournalController() => new(null!, Outbox, null!, Db, _protection);

        private Fixture(SqliteConnection connection, DirectoryInfo keys, IDataProtectionProvider protection, SystemMaxNotificationService settings, FixedTimeProvider time, PaymentContext db, MaxOutboxService outbox, int userId)
        {
            _connection = connection; _keys = keys; _protection = protection; _settings = settings; _time = time;
            Db = db; Outbox = outbox; UserId = userId;
        }

        public MaxQueueRequest Request() => new(
            UserId,
            MaxMessengerScenarios.Notifications,
            "critical:event:1",
            "Критическое уведомление",
            "Открыть CRM",
            "https://crm.example.test/opaque-link",
            UserNotificationTypes.SystemAdminWarning);

        public MaxOutboxProcessor Processor(IMaxApiClient api, Microsoft.Extensions.Configuration.IConfiguration? configuration = null) => new(
            Db, _settings, api, _protection, _time, NullLogger<MaxOutboxProcessor>.Instance, configuration);

        public MaxOutboxService QueueForFrontend(Microsoft.Extensions.Configuration.IConfiguration configuration) =>
            new(Db, _settings, _protection, _time, configuration);

        public async Task ConfigureLimitsAsync(bool quietHoursEnabled, int dailyLimit, string timeZone = "Asia/Novosibirsk") => await _settings.UpdateSettingsAsync(new UpdateMaxNotificationSettingsRequest
        {
            Enabled = true,
            KeepExistingBotToken = true,
            KeepExistingWebhookSecret = true,
            NotificationsEnabled = true,
            DocumentsEnabled = true,
            QuietHoursEnabled = quietHoursEnabled,
            QuietHoursStart = "20:00",
            QuietHoursEnd = "09:00",
            QuietHoursTimeZone = timeZone,
            DailyLimitPerRecipient = dailyLimit,
        });

        public static async Task<Fixture> CreateAsync(bool linked = true, DbCommandInterceptor? interceptor = null)
        {
            var connection = new SqliteConnection("Data Source=:memory:");
            await connection.OpenAsync();
            var options = new DbContextOptionsBuilder<PaymentContext>().UseSqlite(connection);
            if (interceptor is not null) options.AddInterceptors(interceptor);
            var db = new PaymentContext(options.Options, useObjectAuditModel: false);
            await db.Database.EnsureCreatedAsync();
            var role = new Role { Name = "employee", Description = "Сотрудник" };
            var user = new User { Email = "max@example.test", FullName = "MAX", PasswordHash = "hash", Role = role, IsActive = true, IsApproved = true };
            db.Users.Add(user);
            await db.SaveChangesAsync();
            if (linked)
            {
                db.MaxRecipientLinks.Add(new MaxRecipientLink
                {
                    UserId = user.Id,
                    MaxUserId = 7001,
                    MaxChatId = 7001,
                    Status = MaxRecipientLinkStatuses.Verified,
                    LinkTokenHash = Guid.NewGuid().ToString("N"),
                    LinkTokenExpiresAt = DateTime.UtcNow.AddMinutes(-1),
                    VerifiedAt = DateTime.UtcNow
                });
                await db.SaveChangesAsync();
            }
            var keys = Directory.CreateTempSubdirectory("pp-max-outbox-");
            var protection = DataProtectionProvider.Create(keys);
            var settings = new SystemMaxNotificationService(db, protection);
            await settings.UpdateSettingsAsync(new UpdateMaxNotificationSettingsRequest
            {
                Enabled = true,
                BotToken = "bot-token",
                KeepExistingBotToken = false,
                WebhookSecret = "webhook-secret",
                KeepExistingWebhookSecret = false,
                NotificationsEnabled = true,
                DocumentsEnabled = true,
                QuietHoursEnabled = false
            });
            var time = new FixedTimeProvider(new DateTimeOffset(2026, 7, 31, 16, 0, 0, TimeSpan.Zero));
            var outbox = new MaxOutboxService(db, settings, protection, time);
            return new Fixture(connection, keys, protection, settings, time, db, outbox, user.Id);
        }

        public async ValueTask DisposeAsync()
        {
            await Db.DisposeAsync(); await _connection.DisposeAsync(); _keys.Delete(true);
        }
    }

    private sealed class RecordingApiClient(bool transientFailure = false, string failureCode = "rate-limited",
        Func<CancellationToken, Task>? afterRequest = null) : IMaxApiClient
    {
        public List<(long UserId, string Text, Uri? Url)> Messages { get; } = [];
        public Task<MaxApiResult> CheckHealthAsync(string botToken, CancellationToken cancellationToken = default) => Task.FromResult(new MaxApiResult(true));
        public Task<MaxUploadSlotResult> CreateUploadSlotAsync(string mediaType, string botToken, CancellationToken cancellationToken = default) => Task.FromResult(new MaxUploadSlotResult(false));
        public async Task<MaxApiResult> SendTextAsync(long userId, string text, string botToken, string? actionText = null, Uri? actionUrl = null, CancellationToken cancellationToken = default)
        {
            Messages.Add((userId, text, actionUrl));
            if (afterRequest is not null) await afterRequest(cancellationToken);
            return transientFailure
                ? new MaxApiResult(false, ErrorCode: failureCode, IsTransient: true)
                : new MaxApiResult(true, "max-message-1");
        }
    }

    private sealed class TimeoutApiClient : IMaxApiClient
    {
        public Task<MaxApiResult> CheckHealthAsync(string botToken, CancellationToken cancellationToken = default) => Task.FromResult(new MaxApiResult(true));
        public Task<MaxUploadSlotResult> CreateUploadSlotAsync(string mediaType, string botToken, CancellationToken cancellationToken = default) => Task.FromResult(new MaxUploadSlotResult(false));
        public Task<MaxApiResult> SendTextAsync(long userId, string text, string botToken, string? actionText = null, Uri? actionUrl = null, CancellationToken cancellationToken = default) =>
            Task.FromException<MaxApiResult>(new TaskCanceledException("timeout"));
    }

    private sealed class FixedTimeProvider(DateTimeOffset now) : TimeProvider
    {
        private DateTimeOffset _now = now;
        public void Set(DateTimeOffset value) => _now = value;
        public override DateTimeOffset GetUtcNow() => _now;
    }
}
