using System.Data.Common;
using System.Globalization;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.Configuration;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Notifications;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed partial class MaxOutboxServiceTests
{
    private const string UnknownDeliveryError = "delivery-outcome-unknown";

    private static IConfiguration TaskFrontend => new ConfigurationBuilder().AddInMemoryCollection(
        new Dictionary<string, string?> { ["App:FrontendUrl"] = "https://crm.example.test/" }).Build();

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task QuotaRechecksTheSlotReservedForAnUnsentTask(bool closesBeforeDelivery)
    {
        await using var fixture = await Fixture.CreateAsync();
        await fixture.ConfigureLimitsAsync(quietHoursEnabled: false, dailyLimit: 1);
        var task = await AddMaxTaskAsync(fixture);
        var assignment = await fixture.Outbox.QueueAsync(TaskRequest(fixture, task) with
        {
            EventKey = $"task:{task.Id}:assigned",
            TaskId = task.Id,
        }, default);
        var next = await fixture.Outbox.QueueAsync(fixture.Request() with { EventKey = "quota:next-notification" }, default);
        var initialDay = fixture.Now;
        Assert.Equal(initialDay, next.NextAttemptAt);

        if (closesBeforeDelivery)
        {
            task.Status = "done";
            await fixture.Db.SaveChangesAsync();
        }
        var api = new RecordingApiClient();
        var processor = fixture.Processor(api, TaskFrontend);
        Assert.Equal(2, await processor.ProcessBatchAsync(default));
        Assert.Equal(closesBeforeDelivery ? MaxOutboxStatuses.Cancelled : MaxOutboxStatuses.Sent, assignment.Status);
        Assert.Equal(closesBeforeDelivery ? 0 : 1, api.Messages.Count);
        Assert.Equal(initialDay.AddMinutes(1), next.NextAttemptAt);
        Assert.Equal(0, next.AttemptCount);

        fixture.MoveTimeTo(new DateTimeOffset(next.NextAttemptAt));
        Assert.Equal(1, await processor.ProcessBatchAsync(default));
        if (closesBeforeDelivery)
        {
            Assert.Single(api.Messages);
            Assert.Equal(MaxOutboxStatuses.Sent, next.Status);
        }
        else
        {
            Assert.Single(api.Messages);
            Assert.Equal(MaxOutboxStatuses.Queued, next.Status);
            Assert.Equal(new DateTime(2026, 7, 31, 17, 0, 0, DateTimeKind.Utc), next.NextAttemptAt);
            Assert.Equal(0, next.AttemptCount);
        }
    }

    private static async Task<TaskJournalItem> AddMaxTaskAsync(Fixture fixture, string title = "Подготовить договор")
    {
        var user = await fixture.Db.Users.SingleAsync(x => x.Id == fixture.UserId);
        fixture.Db.RolePermissions.Add(new RolePermission
        {
            RoleId = user.RoleId,
            Section = RolePermissionCatalog.Tasks,
            CanView = true,
            ViewScope = DataVisibilityScope.Own,
        });
        var task = new TaskJournalItem
        {
            Title = title,
            ObjectName = "Synthetic object",
            AssigneeUserId = user.Id,
            Description = "PRIVATE body with client and financial data",
            DueAt = fixture.Now.AddDays(1),
        };
        fixture.Db.TaskJournalItems.Add(task);
        await fixture.Db.SaveChangesAsync();
        return task;
    }

    private static MaxQueueRequest TaskRequest(Fixture fixture, TaskJournalItem task, string type = UserNotificationTypes.TaskAssigned) =>
        fixture.Request() with
        {
            NotificationType = type,
            ActionUrl = $"https://crm.example.test/tasks/{task.Id}",
            ActionText = "Открыть задачу",
            EventKey = type == UserNotificationTypes.TaskReminder
                ? FormattableString.Invariant($"task:{task.Id}:reminder:atDue:{task.DueAt:yyyyMMddHHmmss}") : fixture.Request().EventKey,
        };

    private static string DeadlineChangeKey(int taskId, DateTime dueAt, int actorId, DateTime changedAt)
        => FormattableString.Invariant($"task:{taskId}:due-at:{dueAt:yyyyMMddHHmmssffffff}:{actorId}:{changedAt.Ticks}");

    [Theory]
    [InlineData(null, true)]
    [InlineData("sent", true)]
    [InlineData("processing", true)]
    [InlineData("unknown-outcome", true)]
    [InlineData("cancelled", false)]
    public async Task TaskReminder_QueueKeepsOneDeliveryAcrossFrontendAddressChanges(string? legacyState, bool reuseOriginal)
    {
        await using var fixture = await Fixture.CreateAsync();
        var task = await AddMaxTaskAsync(fixture);
        var request = TaskRequest(fixture, task, UserNotificationTypes.TaskReminder) with { TaskId = task.Id };
        var original = await fixture.QueueForFrontend(TaskFrontend).QueueAsync(legacyState is null ? request : request with { TaskId = null },
            CancellationToken.None);
        var originalProtectedUrl = original.ProtectedActionUrl;
        if (legacyState is not null)
        {
            original.Status = legacyState == "unknown-outcome" ? MaxOutboxStatuses.Failed : legacyState;
            if (legacyState == "sent") original.SentAt = fixture.Now;
            if (legacyState == "unknown-outcome") original.LastErrorCode = "delivery-outcome-unknown";
            await fixture.Db.SaveChangesAsync();
            fixture.Db.ChangeTracker.Clear();
        }

        var changedAddress = request with { ActionUrl = $"https://new-crm.example.test/tasks/{task.Id}" };
        var newFrontend = new ConfigurationBuilder().AddInMemoryCollection(
            new Dictionary<string, string?> { ["App:FrontendUrl"] = "https://new-crm.example.test/" }).Build();
        var queue = fixture.QueueForFrontend(newFrontend);
        var queued = await queue.QueueAsync(changedAddress, CancellationToken.None);
        Assert.Equal(reuseOriginal, queued.Id == original.Id);
        if (legacyState is null) Assert.NotEqual(originalProtectedUrl, queued.ProtectedActionUrl);
        else if (reuseOriginal) Assert.Equal(originalProtectedUrl, queued.ProtectedActionUrl);
        Assert.Equal(queued.Id, (await queue.QueueAsync(changedAddress, CancellationToken.None)).Id);

        var anotherReminder = await queue.QueueAsync(changedAddress with
        {
            EventKey = FormattableString.Invariant($"task:{task.Id}:reminder:dailyOverdue:20260801"),
        }, CancellationToken.None);
        Assert.NotEqual(queued.Id, anotherReminder.Id);
        Assert.Equal(reuseOriginal ? 2 : 3, await fixture.Db.MaxOutboxMessages.CountAsync());
    }

    [Theory]
    [InlineData(MaxOutboxStatuses.Sent, null, "intact", true)]
    [InlineData(MaxOutboxStatuses.Failed, UnknownDeliveryError, "intact", true)]
    [InlineData(MaxOutboxStatuses.Processing, null, "intact", true)]
    [InlineData(MaxOutboxStatuses.Processing, "task-delivery-not-started", "intact", false)]
    [InlineData(MaxOutboxStatuses.Queued, null, "intact", false)]
    [InlineData(MaxOutboxStatuses.Cancelled, "recipient-unlinked", "intact", false)]
    [InlineData(MaxOutboxStatuses.Sent, null, "unreadable", true)]
    [InlineData(MaxOutboxStatuses.Failed, UnknownDeliveryError, "unreadable", true)]
    [InlineData(MaxOutboxStatuses.Queued, null, "unreadable", false)]
    [InlineData(MaxOutboxStatuses.Sent, null, "unreadable-without-task", false)]
    [InlineData(MaxOutboxStatuses.Sent, null, "other-task", false)]
    [InlineData(MaxOutboxStatuses.Sent, null, "other-type", false)]
    public async Task TaskReminder_QueueChecksPreviousLinkForTheSameEmployee(
        string status, string? lastError, string history, bool reuseOriginal)
    {
        await using var fixture = await Fixture.CreateAsync();
        var task = await AddMaxTaskAsync(fixture);
        var request = TaskRequest(fixture, task, UserNotificationTypes.TaskReminder) with { TaskId = task.Id };
        var queue = fixture.QueueForFrontend(TaskFrontend);
        var previous = await queue.QueueAsync(request, CancellationToken.None);
        var previousLink = await fixture.Db.MaxRecipientLinks.SingleAsync();
        previous.Status = status;
        previous.LastErrorCode = lastError;
        previous.SentAt = status == MaxOutboxStatuses.Sent ? fixture.Now : null;
        if (history is "unreadable" or "unreadable-without-task") previous.ProtectedText = "invalid-protected-payload";
        if (history == "unreadable-without-task") previous.TaskId = null;
        if (history == "other-task") previous.TaskId = task.Id + 1;
        if (history == "other-type")
            fixture.SetPayload(previous, $"pp-max-notification:v1:{UserNotificationTypes.TaskAssigned}");
        previousLink.Status = MaxRecipientLinkStatuses.Blocked;
        var currentLink = new MaxRecipientLink
        {
            UserId = fixture.UserId,
            MaxUserId = previousLink.MaxUserId,
            MaxChatId = previousLink.MaxChatId,
            Status = MaxRecipientLinkStatuses.Verified,
            LinkTokenHash = Guid.NewGuid().ToString("N"),
            VerifiedAt = fixture.Now,
        };
        fixture.Db.MaxRecipientLinks.Add(currentLink);
        await fixture.Db.SaveChangesAsync();

        var queued = await queue.QueueAsync(request, CancellationToken.None);

        Assert.Equal(reuseOriginal, queued.Id == previous.Id);
        Assert.Equal(reuseOriginal ? previousLink.Id : currentLink.Id, queued.RecipientLinkId);
        Assert.Equal(reuseOriginal ? 1 : 2, await fixture.Db.MaxOutboxMessages.CountAsync());
    }

    [Theory]
    [InlineData(" done ", "assignee", true, false)]
    [InlineData("CANCELLED", "assignee", true, false)]
    [InlineData("new", "observer", false, false)]
    [InlineData("new", "assignee", false, true)]
    [InlineData("new", "observer", true, true)]
    public async Task TaskReminder_ChecksStatusAndAssignmentAtDelivery(
        string status, string role, bool primaryAssignee, bool shouldSend)
    {
        await using var fixture = await Fixture.CreateAsync();
        var task = await AddMaxTaskAsync(fixture);
        task.DueAt = fixture.Now.AddMinutes(-1);
        task.ChannelsJson = """["inApp"]""";
        task.RemindersJson = """["atDue"]""";
        (await fixture.Db.RolePermissions.SingleAsync()).ViewScope = DataVisibilityScope.All;
        await fixture.Db.SaveChangesAsync();
        var message = await fixture.Outbox.QueueAsync(TaskRequest(fixture, task, UserNotificationTypes.TaskReminder), CancellationToken.None);

        task.Status = status;
        task.AssigneeUserId = primaryAssignee ? fixture.UserId : null;
        task.Participants.Add(new TaskJournalParticipant { UserId = fixture.UserId, Role = role });
        await fixture.Db.SaveChangesAsync();

        var api = new RecordingApiClient();
        await fixture.Processor(api, TaskFrontend).ProcessBatchAsync(CancellationToken.None);
        Assert.Equal(shouldSend ? 1 : 0, api.Messages.Count);
        Assert.Equal(shouldSend ? MaxOutboxStatuses.Sent : MaxOutboxStatuses.Cancelled, message.Status);
    }

    [Theory]
    [InlineData(MaxOutboxStatuses.Queued, UserNotificationTypes.TaskReminder)]
    [InlineData(MaxOutboxStatuses.Sent, UserNotificationTypes.TaskReminder)]
    [InlineData(MaxOutboxStatuses.Failed, UserNotificationTypes.TaskReminder)]
    [InlineData(MaxOutboxStatuses.Queued, UserNotificationTypes.TaskCompleted)]
    [InlineData(MaxOutboxStatuses.Sent, UserNotificationTypes.TaskCompleted)]
    [InlineData(MaxOutboxStatuses.Failed, UserNotificationTypes.TaskCompleted)]
    [InlineData("known-failure", UserNotificationTypes.TaskCompleted)]
    [InlineData(MaxOutboxStatuses.Queued, UserNotificationTypes.TaskAssigned)]
    [InlineData(MaxOutboxStatuses.Sent, UserNotificationTypes.TaskAssigned)]
    [InlineData(MaxOutboxStatuses.Failed, UserNotificationTypes.TaskAssigned)]
    [InlineData("known-failure", UserNotificationTypes.TaskAssigned)]
    [InlineData(MaxOutboxStatuses.Queued, UserNotificationTypes.TaskAssigned, true)]
    [InlineData(MaxOutboxStatuses.Queued, UserNotificationTypes.TaskChanged)]
    [InlineData(MaxOutboxStatuses.Sent, UserNotificationTypes.TaskChanged)]
    [InlineData(MaxOutboxStatuses.Failed, UserNotificationTypes.TaskChanged)]
    [InlineData("known-failure", UserNotificationTypes.TaskChanged)]
    [InlineData(MaxOutboxStatuses.Queued, UserNotificationTypes.TaskComment)]
    [InlineData(MaxOutboxStatuses.Sent, UserNotificationTypes.TaskComment)]
    [InlineData(MaxOutboxStatuses.Failed, UserNotificationTypes.TaskComment)]
    [InlineData("known-failure", UserNotificationTypes.TaskComment)]
    [InlineData(MaxOutboxStatuses.Queued, UserNotificationTypes.TaskCancelled)]
    [InlineData(MaxOutboxStatuses.Sent, UserNotificationTypes.TaskCancelled)]
    [InlineData(MaxOutboxStatuses.Failed, UserNotificationTypes.TaskCancelled)]
    [InlineData("known-failure", UserNotificationTypes.TaskCancelled)]
    public async Task TaskProcessorSuppressesAnAlreadyQueuedDuplicate(string previousStatus, string notificationType, bool reassignment = false)
    {
        await using var fixture = await Fixture.CreateAsync();
        var task = await AddMaxTaskAsync(fixture);
        task.DueAt = fixture.Now;
        task.ChannelsJson = """["inApp"]""";
        task.RemindersJson = """["atDue"]""";
        var completion = notificationType == UserNotificationTypes.TaskCompleted;
        if (completion)
        {
            task.Status = "done";
            task.AuthorUserId = fixture.UserId;
        }
        if (notificationType == UserNotificationTypes.TaskCancelled) task.Status = "cancelled";
        await fixture.Db.SaveChangesAsync();
        var request = TaskRequest(fixture, task, notificationType);
        if (completion) request = request with { EventKey = $"task:{task.Id}:completed" };
        if (notificationType == UserNotificationTypes.TaskCancelled)
            request = request with { EventKey = $"task:{task.Id}:cancelled:отменена:{task.StatusTransitionToken}", TaskId = task.Id };
        if (notificationType == UserNotificationTypes.TaskAssigned)
        {
            var key = reassignment
                ? FormattableString.Invariant($"task:{task.Id}:reassigned-to:{fixture.UserId}:{fixture.Now:yyyyMMddHHmmssfff}")
                : FormattableString.Invariant($"task:{task.Id}:assigned");
            request = request with { EventKey = key, TaskId = task.Id };
        }
        if (notificationType == UserNotificationTypes.TaskChanged)
        {
            var key = DeadlineChangeKey(task.Id, task.DueAt, fixture.UserId, fixture.Now);
            request = request with { EventKey = key, TaskId = task.Id };
        }
        if (notificationType == UserNotificationTypes.TaskComment)
        {
            var comment = new TaskJournalComment { TaskJournalItemId = task.Id, AuthorName = "Автор", Text = "Комментарий" };
            fixture.Db.TaskJournalComments.Add(comment);
            await fixture.Db.SaveChangesAsync();
            request = request with { EventKey = FormattableString.Invariant($"task:{task.Id}:comment:{comment.Id}"), TaskId = task.Id };
        }
        var first = await fixture.Outbox.QueueAsync(request, default);
        var knownFailure = previousStatus == "known-failure";
        first.Status = knownFailure ? MaxOutboxStatuses.Failed : previousStatus;
        if (previousStatus == MaxOutboxStatuses.Sent) first.SentAt = fixture.Now;
        if (first.Status == MaxOutboxStatuses.Failed)
        {
            first.LastErrorCode = knownFailure ? "rate-limited" : UnknownDeliveryError;
            first.AttemptCount = first.MaxAttempts;
        }
        // An old link or frontend address could give the same event a different queue key.
        var duplicate = new MaxOutboxMessage
        {
            EventKey = first.EventKey,
            TaskId = task.Id,
            Scenario = first.Scenario,
            RecipientLinkId = first.RecipientLinkId,
            RecipientUserId = fixture.UserId,
            ProtectedText = first.ProtectedText,
            ProtectedActionUrl = first.ProtectedActionUrl,
            IdempotencyKey = Guid.NewGuid().ToString("N"),
            CreatedAt = fixture.Now,
            UpdatedAt = fixture.Now,
            NextAttemptAt = fixture.Now,
        };
        fixture.Db.MaxOutboxMessages.Add(duplicate);
        await fixture.Db.SaveChangesAsync();

        var api = new RecordingApiClient();
        await fixture.Processor(api, TaskFrontend).ProcessBatchAsync(default);
        await fixture.Db.Entry(duplicate).ReloadAsync();

        Assert.Equal(previousStatus == MaxOutboxStatuses.Queued || knownFailure ? 1 : 0, api.Messages.Count);
        Assert.Equal(previousStatus == MaxOutboxStatuses.Failed || knownFailure ? MaxOutboxStatuses.Failed : MaxOutboxStatuses.Sent, first.Status);
        Assert.Equal(knownFailure ? MaxOutboxStatuses.Sent : MaxOutboxStatuses.Cancelled, duplicate.Status);
        if (knownFailure)
        {
            Assert.Null(duplicate.LastErrorCode);
            Assert.NotNull(duplicate.SentAt);
        }
        else
        {
            var expectedCode = notificationType switch
            {
                UserNotificationTypes.TaskCompleted => "task-completion-duplicate",
                UserNotificationTypes.TaskCancelled => "task-cancellation-duplicate",
                UserNotificationTypes.TaskAssigned => "task-assignment-duplicate",
                UserNotificationTypes.TaskChanged => "task-due-at-duplicate",
                UserNotificationTypes.TaskComment => "task-comment-duplicate",
                _ => "task-reminder-duplicate",
            };
            Assert.Equal(expectedCode, duplicate.LastErrorCode);
            Assert.Null(duplicate.SentAt);
        }
    }

    [Theory]
    [InlineData("changed-address", true)]
    [InlineData("relinked-after-send", true)]
    [InlineData("relinked-after-unknown-outcome", true)]
    [InlineData("relinked-after-cancellation", false)]
    [InlineData("changed-address", true, UserNotificationTypes.TaskAssigned)]
    [InlineData("relinked-after-send", true, UserNotificationTypes.TaskAssigned)]
    [InlineData("relinked-after-unknown-outcome", true, UserNotificationTypes.TaskAssigned)]
    [InlineData("relinked-after-cancellation", false, UserNotificationTypes.TaskAssigned)]
    [InlineData("changed-address", true, UserNotificationTypes.TaskAssigned, true)]
    [InlineData("changed-address", true, UserNotificationTypes.TaskChanged)]
    [InlineData("relinked-after-send", true, UserNotificationTypes.TaskChanged)]
    [InlineData("relinked-after-unknown-outcome", true, UserNotificationTypes.TaskChanged)]
    [InlineData("relinked-after-cancellation", false, UserNotificationTypes.TaskChanged)]
    [InlineData("changed-address", true, UserNotificationTypes.TaskComment)]
    [InlineData("relinked-after-send", true, UserNotificationTypes.TaskComment)]
    [InlineData("relinked-after-unknown-outcome", true, UserNotificationTypes.TaskComment)]
    [InlineData("relinked-after-cancellation", false, UserNotificationTypes.TaskComment)]
    [InlineData("changed-address", true, UserNotificationTypes.TaskCancelled)]
    [InlineData("relinked-after-send", true, UserNotificationTypes.TaskCancelled)]
    [InlineData("relinked-after-unknown-outcome", true, UserNotificationTypes.TaskCancelled)]
    [InlineData("relinked-after-cancellation", false, UserNotificationTypes.TaskCancelled)]
    public async Task TaskQueueKeepsOneDeliveryAcrossAddressAndLinkChanges(string scenario, bool reuseOriginal,
        string notificationType = UserNotificationTypes.TaskCompleted, bool reassignment = false)
    {
        await using var fixture = await Fixture.CreateAsync();
        var task = await AddMaxTaskAsync(fixture);
        var assignment = notificationType == UserNotificationTypes.TaskAssigned;
        var deadlineChange = notificationType == UserNotificationTypes.TaskChanged;
        var reassignmentPrefix = FormattableString.Invariant($"task:{task.Id}:reassigned-to:{fixture.UserId}:");
        var request = TaskRequest(fixture, task, notificationType) with
        {
            EventKey = (assignment, reassignment) switch
            {
                (true, true) => FormattableString.Invariant($"{reassignmentPrefix}{fixture.Now:yyyyMMddHHmmssfff}"),
                (true, false) => FormattableString.Invariant($"task:{task.Id}:assigned"),
                _ when deadlineChange => DeadlineChangeKey(task.Id, task.DueAt, fixture.UserId, fixture.Now),
                _ when notificationType == UserNotificationTypes.TaskComment => FormattableString.Invariant($"task:{task.Id}:comment:125"),
                _ when notificationType == UserNotificationTypes.TaskCancelled => FormattableString.Invariant($"task:{task.Id}:cancelled:отменена:{Guid.NewGuid():N}"),
                _ => FormattableString.Invariant($"task:{task.Id}:status:{Guid.NewGuid():N}"),
            },
            TaskId = task.Id,
        };
        var original = await fixture.QueueForFrontend(TaskFrontend).QueueAsync(request, default);
        var originalUrl = original.ProtectedActionUrl;
        if (scenario != "changed-address")
        {
            var priorLink = await fixture.Db.MaxRecipientLinks.SingleAsync();
            priorLink.Status = MaxRecipientLinkStatuses.Blocked;
            fixture.Db.MaxRecipientLinks.Add(new MaxRecipientLink
            {
                UserId = fixture.UserId,
                MaxUserId = priorLink.MaxUserId,
                Status = MaxRecipientLinkStatuses.Verified,
                LinkTokenHash = Guid.NewGuid().ToString("N"),
                VerifiedAt = fixture.Now,
            });
            original.Status = scenario switch
            {
                "relinked-after-send" => MaxOutboxStatuses.Sent,
                "relinked-after-unknown-outcome" => MaxOutboxStatuses.Failed,
                _ => MaxOutboxStatuses.Cancelled,
            };
            if (original.Status == MaxOutboxStatuses.Sent) original.SentAt = fixture.Now;
            if (original.Status == MaxOutboxStatuses.Failed) original.LastErrorCode = UnknownDeliveryError;
            await fixture.Db.SaveChangesAsync();
        }

        var updatedFrontend = new ConfigurationBuilder().AddInMemoryCollection(
            new Dictionary<string, string?> { ["App:FrontendUrl"] = "https://new-crm.example.test/" }).Build();
        var queue = fixture.QueueForFrontend(updatedFrontend);
        var updated = request with { ActionUrl = $"https://new-crm.example.test/tasks/{task.Id}" };
        var saved = await queue.QueueAsync(updated, default);
        Assert.Equal(reuseOriginal, saved.Id == original.Id);
        if (scenario == "changed-address") Assert.NotEqual(originalUrl, saved.ProtectedActionUrl);
        Assert.Equal(saved.Id, (await queue.QueueAsync(updated, default)).Id);

        var nextEventKey = notificationType switch
        {
            UserNotificationTypes.TaskAssigned => FormattableString.Invariant($"{reassignmentPrefix}{fixture.Now.AddMilliseconds(1):yyyyMMddHHmmssfff}"),
            UserNotificationTypes.TaskChanged => DeadlineChangeKey(task.Id, task.DueAt.AddHours(1), fixture.UserId, fixture.Now.AddMilliseconds(1)),
            UserNotificationTypes.TaskComment => FormattableString.Invariant($"task:{task.Id}:comment:126"),
            UserNotificationTypes.TaskCancelled => FormattableString.Invariant($"task:{task.Id}:cancelled:отменена:{Guid.NewGuid():N}"),
            _ => FormattableString.Invariant($"task:{task.Id}:status:{Guid.NewGuid():N}"),
        };
        var nextEvent = await queue.QueueAsync(updated with { EventKey = nextEventKey }, default);
        Assert.NotEqual(saved.Id, nextEvent.Id);
        Assert.Equal(reuseOriginal ? 2 : 3, await fixture.Db.MaxOutboxMessages.CountAsync());
    }

    [Theory]
    [InlineData("before15m", 5, "Напоминание за 15 минут")]
    [InlineData("before1h", 40, "Напоминание за час")]
    [InlineData("atDue", 0, "Напоминание в срок")]
    [InlineData("dailyOverdue", -2880, "Ежедневное напоминание о просрочке")]
    [InlineData("dailyOverdue", -2880, null)]
    public async Task TaskReminder_DeliversWhenTheOriginalScheduleIsStillCurrent(string reminder, int dueInMinutes, string? expectedLabel)
    {
        await using var fixture = await Fixture.CreateAsync();
        var task = await AddMaxTaskAsync(fixture);
        task.DueAt = fixture.Now.AddMinutes(dueInMinutes);
        task.ChannelsJson = """["inApp"]""";
        task.RemindersJson = JsonSerializer.Serialize(new[] { reminder });
        if (reminder == "dailyOverdue")
        {
            fixture.MoveTimeTo(new DateTimeOffset(2026, 7, 31, 18, 30, 0, TimeSpan.Zero));
            fixture.Db.UserSettings.Add(new UserSetting
            {
                UserId = fixture.UserId,
                Key = CalendarTimeZoneHelper.UserTimeZoneSettingKey,
                Value = "Asia/Novosibirsk",
            });
        }
        await fixture.Db.SaveChangesAsync();

        var keyDate = reminder == "dailyOverdue"
            ? CalendarTimeZoneHelper.ToUserLocal(fixture.Now,
                CalendarTimeZoneHelper.ResolveTimeZone("Asia/Novosibirsk")).ToString("yyyyMMdd", CultureInfo.InvariantCulture)
            : task.DueAt.ToString("yyyyMMddHHmmss", CultureInfo.InvariantCulture);
        var eventKey = FormattableString.Invariant($"task:{task.Id}:reminder:{reminder}:{keyDate}");
        fixture.Db.UserNotifications.Add(new UserNotification
        {
            RecipientUserId = fixture.UserId,
            EventKey = eventKey,
            Type = UserNotificationTypes.TaskReminder,
            ObjectType = "task",
            ObjectId = task.Id,
            TaskJournalItemId = task.Id,
            MetadataJson = JsonSerializer.Serialize(new { reminderKey = reminder, dueAt = task.DueAt }),
        });
        await fixture.Db.SaveChangesAsync();
        var message = await fixture.Outbox.QueueAsync(
            TaskRequest(fixture, task, UserNotificationTypes.TaskReminder) with { EventKey = eventKey }, default);

        if (expectedLabel is null)
        {
            task.DueAt = task.DueAt.AddMinutes(30);
            await fixture.Db.SaveChangesAsync();
        }

        var api = new RecordingApiClient();
        await fixture.Processor(api, TaskFrontend).ProcessBatchAsync(CancellationToken.None);
        if (expectedLabel is null)
        {
            Assert.Empty(api.Messages);
            Assert.Equal(MaxOutboxStatuses.Cancelled, message.Status);
            Assert.Equal("task-reminder-outside-current-schedule", message.LastErrorCode);
            return;
        }

        var sent = Assert.Single(api.Messages);
        Assert.Equal($"Задача: {task.Title}\n{expectedLabel}\nhttps://crm.example.test/tasks/{task.Id}", sent.Text);
        Assert.Equal(MaxOutboxStatuses.Sent, message.Status);
    }

    [Theory]
    [InlineData("missing-source", "task-reminder-schedule-unconfirmed")]
    [InlineData("missing-deadline", "task-reminder-schedule-unconfirmed")]
    [InlineData("invalid-deadline", "task-reminder-outside-current-schedule")]
    public async Task TaskReminder_DailyOverdueRequiresTheSourceDeadline(string source, string expectedCode)
    {
        await using var fixture = await Fixture.CreateAsync();
        fixture.MoveTimeTo(new DateTimeOffset(2026, 8, 1, 9, 0, 0, TimeSpan.Zero));
        var task = await AddMaxTaskAsync(fixture);
        task.DueAt = fixture.Now.AddDays(-2);
        task.ChannelsJson = """["inApp"]""";
        task.RemindersJson = """["dailyOverdue"]""";
        var eventKey = FormattableString.Invariant($"task:{task.Id}:reminder:dailyOverdue:20260801");
        if (source != "missing-source")
        {
            fixture.Db.UserNotifications.Add(new UserNotification
            {
                RecipientUserId = fixture.UserId,
                EventKey = eventKey,
                Type = UserNotificationTypes.TaskReminder,
                ObjectType = "task",
                ObjectId = task.Id,
                TaskJournalItemId = task.Id,
                MetadataJson = source == "missing-deadline" ? "{}" : """{"dueAt":"invalid"}""",
            });
        }
        await fixture.Db.SaveChangesAsync();
        var message = await fixture.Outbox.QueueAsync(TaskRequest(fixture, task, UserNotificationTypes.TaskReminder)
            with { EventKey = eventKey, TaskId = task.Id }, CancellationToken.None);
        // A new deadline can still be overdue on the same day, so the daily key is unchanged.
        task.DueAt = task.DueAt.AddHours(1);
        await fixture.Db.SaveChangesAsync();

        var api = new RecordingApiClient();
        await fixture.Processor(api, TaskFrontend).ProcessBatchAsync(CancellationToken.None);

        Assert.Empty(api.Messages);
        Assert.Equal(MaxOutboxStatuses.Cancelled, message.Status);
        Assert.Equal(expectedCode, message.LastErrorCode);
        Assert.Null(message.SentAt);
    }

    [Theory]
    [InlineData(true, MaxRecipientLinkStatuses.Verified, true)]
    [InlineData(false, MaxRecipientLinkStatuses.Verified, false)]
    [InlineData(true, MaxRecipientLinkStatuses.Blocked, false)]
    public async Task TaskReminder_ChecksWhetherMaxAccountHasAnotherVerifiedOwner(bool otherOwner, string status, bool cancelled)
    {
        await using var fixture = await Fixture.CreateAsync();
        var task = await AddMaxTaskAsync(fixture);
        task.DueAt = fixture.Now.AddMinutes(-1);
        task.ChannelsJson = """["inApp"]""";
        task.RemindersJson = """["atDue"]""";
        await fixture.Db.SaveChangesAsync();
        var message = await fixture.Outbox.QueueAsync(
            TaskRequest(fixture, task, UserNotificationTypes.TaskReminder), default);
        await AddMaxRecipientLinkForDeliveryTestAsync(fixture, otherOwner, status);

        var api = new RecordingApiClient();
        await fixture.Processor(api, TaskFrontend).ProcessBatchAsync(default);

        Assert.Equal(cancelled ? MaxOutboxStatuses.Cancelled : MaxOutboxStatuses.Sent, message.Status);
        Assert.Equal(cancelled ? "recipient-link-conflict" : null, message.LastErrorCode);
        Assert.Equal(cancelled ? 0 : 1, api.Messages.Count);
        Assert.Equal(!cancelled, message.SentAt.HasValue);
    }

    private static async Task<int> AddMaxRecipientLinkForDeliveryTestAsync(Fixture fixture, bool otherOwner, string status)
    {
        var original = await fixture.Db.MaxRecipientLinks.SingleAsync(item => item.UserId == fixture.UserId);
        var ownerId = fixture.UserId;
        if (otherOwner)
        {
            var roleId = await fixture.Db.Users.Where(item => item.Id == fixture.UserId).Select(item => item.RoleId).SingleAsync();
            var other = new User
            {
                Email = "other-max-owner@example.test",
                FullName = "Другой сотрудник",
                PasswordHash = "hash",
                RoleId = roleId,
                IsActive = true,
                IsApproved = true,
            };
            fixture.Db.Users.Add(other);
            await fixture.Db.SaveChangesAsync();
            ownerId = other.Id;
        }
        var link = new MaxRecipientLink
        {
            UserId = ownerId,
            MaxUserId = original.MaxUserId,
            MaxChatId = original.MaxChatId,
            Status = status,
            LinkTokenHash = "another-verified-link-test",
            VerifiedAt = fixture.Now,
        };
        fixture.Db.MaxRecipientLinks.Add(link);
        await fixture.Db.SaveChangesAsync();
        return link.Id;
    }

    [Theory]
    [InlineData("due-date-changed", "task-reminder-outside-current-schedule")]
    [InlineData("reminder-removed", "task-reminder-settings-changed")]
    [InlineData("channel-disabled", "task-reminder-settings-changed")]
    [InlineData("expired-before-due", "task-reminder-outside-current-schedule")]
    [InlineData("old-overdue-day", "task-reminder-outside-current-schedule")]
    [InlineData("different-task", "task-link-invalid")]
    [InlineData("missing-event", "task-reminder-schedule-unconfirmed")]
    [InlineData("closed", "task-reminder-task-closed")]
    [InlineData("cancelled", "task-reminder-task-closed")]
    [InlineData("author-only", "task-reminder-recipient-not-assigned")]
    [InlineData("no-access", "task-access-revoked")]
    public async Task TaskReminder_CancelsAQueuedReminderWithTheCurrentReason(string change, string expectedCode)
    {
        await using var fixture = await Fixture.CreateAsync();
        var task = await AddMaxTaskAsync(fixture);
        task.DueAt = change == "old-overdue-day" ? fixture.Now.AddDays(-2) : fixture.Now.AddMinutes(5);
        task.ChannelsJson = """["inApp"]""";
        task.RemindersJson = """["before15m","dailyOverdue"]""";
        await fixture.Db.SaveChangesAsync();

        var taskId = change == "different-task" ? task.Id + 1 : task.Id;
        var eventKey = change switch
        {
            "old-overdue-day" => FormattableString.Invariant($"task:{taskId}:reminder:dailyOverdue:{fixture.Now.AddDays(-1):yyyyMMdd}"),
            "missing-event" => "legacy-reminder-without-schedule",
            _ => FormattableString.Invariant($"task:{taskId}:reminder:before15m:{task.DueAt:yyyyMMddHHmmss}"),
        };
        if (change == "old-overdue-day")
        {
            fixture.Db.UserNotifications.Add(new UserNotification
            {
                RecipientUserId = fixture.UserId,
                EventKey = eventKey,
                Type = UserNotificationTypes.TaskReminder,
                ObjectType = "task",
                ObjectId = task.Id,
                TaskJournalItemId = task.Id,
                MetadataJson = JsonSerializer.Serialize(new { dueAt = task.DueAt }),
            });
            await fixture.Db.SaveChangesAsync();
        }
        var message = await fixture.Outbox.QueueAsync(
            TaskRequest(fixture, task, UserNotificationTypes.TaskReminder) with { EventKey = eventKey }, CancellationToken.None);

        if (change == "due-date-changed") task.DueAt = task.DueAt.AddMinutes(1);
        if (change == "reminder-removed") task.RemindersJson = "[]";
        if (change == "channel-disabled") task.ChannelsJson = """["email"]""";
        if (change == "expired-before-due") fixture.MoveTimeTo(fixture.Now.AddMinutes(6));
        if (change == "closed") task.Status = " Done ";
        if (change == "cancelled") task.Status = "cancelled";
        if (change is "author-only" or "no-access") task.AssigneeUserId = null;
        if (change == "author-only") task.AuthorUserId = fixture.UserId;
        await fixture.Db.SaveChangesAsync();

        var api = new RecordingApiClient();
        await fixture.Processor(api, TaskFrontend).ProcessBatchAsync(CancellationToken.None);
        Assert.Empty(api.Messages);
        Assert.Equal(MaxOutboxStatuses.Cancelled, message.Status);
        Assert.Equal(expectedCode, message.LastErrorCode);
        Assert.Null(message.SentAt);
    }

    [Theory]
    [InlineData("closed", "task-reminder-task-closed")]
    [InlineData("unassigned", "task-reminder-recipient-not-assigned")]
    [InlineData("access-revoked", "task-access-revoked")]
    [InlineData("max-unlinked", "recipient-unlinked")]
    [InlineData("max-link-conflict", "recipient-link-conflict")]
    public async Task TaskReminder_RechecksTaskAfterDeliveryLeaseWrite(string changeKind, string expectedCode)
    {
        var change = new ChangeTaskAfterDeliveryLease(changeKind);
        await using var fixture = await Fixture.CreateAsync(interceptor: change);
        var task = await AddMaxTaskAsync(fixture);
        task.DueAt = fixture.Now.AddMinutes(-1);
        task.ChannelsJson = """["inApp"]""";
        task.RemindersJson = """["atDue"]""";
        task.AuthorUserId = fixture.UserId;
        await fixture.Db.SaveChangesAsync();
        var message = await fixture.Outbox.QueueAsync(
            TaskRequest(fixture, task, UserNotificationTypes.TaskReminder), CancellationToken.None);
        change.TaskId = task.Id;
        change.UserId = fixture.UserId;
        if (changeKind == "max-link-conflict")
            change.ConflictingLinkId = await AddMaxRecipientLinkForDeliveryTestAsync(fixture, otherOwner: true, MaxRecipientLinkStatuses.Blocked);

        var api = new RecordingApiClient();
        await fixture.Processor(api, TaskFrontend).ProcessBatchAsync(CancellationToken.None);

        Assert.True(change.Triggered);
        Assert.Empty(api.Messages);
        Assert.Equal(MaxOutboxStatuses.Cancelled, message.Status);
        Assert.Equal(expectedCode, message.LastErrorCode);
        Assert.Null(message.SentAt);
    }

    [Theory]
    [InlineData("closed", "task-reminder-task-closed")]
    [InlineData("unassigned", "task-reminder-recipient-not-assigned")]
    [InlineData("channel-disabled", "task-reminder-settings-changed")]
    [InlineData("deadline-changed", "task-reminder-outside-current-schedule")]
    [InlineData("next-local-day", "task-reminder-outside-current-schedule")]
    [InlineData("renamed", null)]
    public async Task DailyTaskReminder_UsesCurrentTaskAndDayAfterReadingTheTimeZone(string changeKind, string? expectedCode)
    {
        var change = new ChangeTaskAfterDeliveryLease(changeKind, DeliveryChangeMoment.TimeZoneRead);
        await using var fixture = await Fixture.CreateAsync(interceptor: change);
        var beforeMidnight = new DateTimeOffset(2026, 8, 1, 16, 59, 59, TimeSpan.Zero);
        fixture.MoveTimeTo(beforeMidnight);
        var task = await AddMaxTaskAsync(fixture);
        task.DueAt = fixture.Now.AddDays(-2);
        task.ChannelsJson = """["inApp"]""";
        task.RemindersJson = """["dailyOverdue"]""";
        task.AuthorUserId = fixture.UserId;
        var eventKey = FormattableString.Invariant($"task:{task.Id}:reminder:dailyOverdue:20260801");
        fixture.Db.UserNotifications.Add(new UserNotification
        {
            RecipientUserId = fixture.UserId,
            EventKey = eventKey,
            Type = UserNotificationTypes.TaskReminder,
            ObjectType = "task",
            ObjectId = task.Id,
            TaskJournalItemId = task.Id,
            MetadataJson = JsonSerializer.Serialize(new { dueAt = task.DueAt }),
        });
        fixture.Db.UserSettings.Add(new UserSetting
        {
            UserId = fixture.UserId,
            Key = CalendarTimeZoneHelper.UserTimeZoneSettingKey,
            Value = "Asia/Novosibirsk",
        });
        await fixture.Db.SaveChangesAsync();
        var message = await fixture.Outbox.QueueAsync(
            TaskRequest(fixture, task, UserNotificationTypes.TaskReminder) with { EventKey = eventKey, TaskId = task.Id }, default);
        change.TaskId = task.Id;
        if (changeKind == "next-local-day") change.AdvanceClock = () => fixture.MoveTimeTo(beforeMidnight.AddSeconds(2));

        var api = new RecordingApiClient();
        await fixture.Processor(api, TaskFrontend).ProcessBatchAsync(default);

        Assert.True(change.Triggered);
        Assert.Equal(expectedCode, message.LastErrorCode);
        if (expectedCode is null)
        {
            Assert.Equal(MaxOutboxStatuses.Sent, message.Status);
            Assert.Contains("Задача: Актуальное название\n", Assert.Single(api.Messages).Text, StringComparison.Ordinal);
        }
        else
        {
            Assert.Empty(api.Messages);
            Assert.Equal(MaxOutboxStatuses.Cancelled, message.Status);
            Assert.Null(message.SentAt);
        }
    }

    [Theory]
    [InlineData(UserNotificationTypes.TaskAssigned, "closed", "task-assignment-no-longer-current")]
    [InlineData(UserNotificationTypes.TaskAssigned, "unassigned", "task-assignment-no-longer-current")]
    [InlineData(UserNotificationTypes.TaskAssigned, "renamed", null)]
    [InlineData(UserNotificationTypes.TaskCompleted, "reopened", "task-completion-no-longer-current")]
    [InlineData(UserNotificationTypes.TaskCompleted, "max-unlinked", "recipient-unlinked")]
    public async Task TaskNotification_RechecksCurrentEventAfterDeliveryLeaseWrite(
        string notificationType, string changeKind, string? expectedCancellation)
    {
        var change = new ChangeTaskAfterDeliveryLease(changeKind);
        await using var fixture = await Fixture.CreateAsync(interceptor: change);
        var task = await AddMaxTaskAsync(fixture);
        if (notificationType == UserNotificationTypes.TaskCompleted)
        {
            task.Status = "done";
            task.AuthorUserId = fixture.UserId;
            await fixture.Db.SaveChangesAsync();
        }

        var request = TaskRequest(fixture, task, notificationType) with
        {
            EventKey = notificationType == UserNotificationTypes.TaskCompleted
                ? $"task:{task.Id}:completed"
                : $"task:{task.Id}:reassigned-to:{fixture.UserId}:20261114043000000",
        };
        var message = await fixture.Outbox.QueueAsync(request, CancellationToken.None);
        change.TaskId = task.Id;
        change.UserId = fixture.UserId;

        var api = new RecordingApiClient();
        await fixture.Processor(api, TaskFrontend).ProcessBatchAsync(CancellationToken.None);

        Assert.True(change.Triggered);
        if (expectedCancellation is not null)
        {
            Assert.Empty(api.Messages);
            Assert.Equal(MaxOutboxStatuses.Cancelled, message.Status);
            Assert.Equal(expectedCancellation, message.LastErrorCode);
            Assert.Null(message.SentAt);
            return;
        }

        var sent = Assert.Single(api.Messages);
        Assert.Contains("Актуальное название", sent.Text);
        Assert.DoesNotContain(task.Title, sent.Text);
        Assert.Equal(MaxOutboxStatuses.Sent, message.Status);
    }

    private enum DeliveryChangeMoment { LeaseWritten, TimeZoneRead, NoticeHistoryRead, ScheduleCandidatesRead }

    private sealed class ChangeTaskAfterDeliveryLease(string changeKind, DeliveryChangeMoment moment = DeliveryChangeMoment.LeaseWritten) : DbCommandInterceptor
    {
        private bool _leaseWritten;
        public int TaskId { get; set; }
        public int UserId { get; set; }
        public int ConflictingLinkId { get; set; }
        public int ApproverId { get; set; }
        public Action? AdvanceClock { get; set; }
        public bool Triggered { get; private set; }

        public override async ValueTask<int> NonQueryExecutedAsync(DbCommand command, CommandExecutedEventData eventData,
            int result, CancellationToken cancellationToken = default)
        {
            if (!_leaseWritten && TaskId > 0 && result == 1
                && command.CommandText.StartsWith("UPDATE \"MaxOutboxMessages\"", StringComparison.Ordinal)
                && (command.CommandText.Contains($"'{UnknownDeliveryError}'", StringComparison.Ordinal)
                    || command.Parameters.Cast<DbParameter>().Any(parameter => Equals(parameter.Value, UnknownDeliveryError))))
            {
                _leaseWritten = true;
                if (moment == DeliveryChangeMoment.LeaseWritten) await ApplyChangeAsync(command, cancellationToken);
            }
            return result;
        }

        public override async ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(DbCommand command,
            CommandEventData eventData, InterceptionResult<DbDataReader> result, CancellationToken cancellationToken = default)
        {
            const string timeZoneKey = CalendarTimeZoneHelper.UserTimeZoneSettingKey;
            if (!_leaseWritten || Triggered) return result;
            var matches = moment switch
            {
                DeliveryChangeMoment.TimeZoneRead => command.CommandText.Contains("FROM \"UserSettings\"", StringComparison.Ordinal)
                    && (command.CommandText.Contains($"'{timeZoneKey}'", StringComparison.Ordinal)
                        || command.Parameters.Cast<DbParameter>().Any(parameter => Equals(parameter.Value, timeZoneKey))),
                DeliveryChangeMoment.NoticeHistoryRead => command.CommandText.Contains("FROM \"UserNotifications\"", StringComparison.Ordinal),
                DeliveryChangeMoment.ScheduleCandidatesRead => command.CommandText.Contains("FROM \"TaskJournalItems\"", StringComparison.Ordinal)
                    && command.Parameters.Cast<DbParameter>().Any(parameter => parameter.ParameterName.Contains("candidateIds", StringComparison.Ordinal)),
                _ => false,
            };
            if (matches)
            {
                await ApplyChangeAsync(command, cancellationToken);
            }
            return result;
        }

        private async Task ApplyChangeAsync(DbCommand command, CancellationToken cancellationToken)
        {
            Triggered = true;
            if (AdvanceClock is { } advanceClock)
            {
                advanceClock();
                return;
            }

            using var update = command.Connection!.CreateCommand();
            update.Transaction = command.Transaction;
            var (sql, targetId) = changeKind switch
            {
                "closed" => ("""UPDATE "TaskJournalItems" SET "Status" = 'done' WHERE "Id" = @id""", TaskId),
                "reopened" => ("""UPDATE "TaskJournalItems" SET "Status" = 'new' WHERE "Id" = @id""", TaskId),
                "renamed" => ("""UPDATE "TaskJournalItems" SET "Title" = 'Актуальное название' WHERE "Id" = @id""", TaskId),
                "unassigned" => ("""UPDATE "TaskJournalItems" SET "AssigneeUserId" = NULL WHERE "Id" = @id""", TaskId),
                "channel-disabled" => ("""UPDATE "TaskJournalItems" SET "ChannelsJson" = '["email"]' WHERE "Id" = @id""", TaskId),
                "deadline-changed" => ("""UPDATE "TaskJournalItems" SET "DueAt" = '2026-07-30 18:00:00' WHERE "Id" = @id""", TaskId),
                "duration-changed" => ("""UPDATE "TaskJournalItems" SET "PlannedDurationMinutes" = 75 WHERE "Id" = @id""", TaskId),
                "approval-deadline-changed" => ("""UPDATE "TaskJournalItems" SET "ApprovalDueAt" = '2026-08-01 15:50:00' WHERE "Id" = @id""", TaskId),
                "approver-changed" => ("""UPDATE "TaskJournalParticipants" SET "UserId" = NULL WHERE "Id" = @id""", ApproverId),
                "access-revoked" => ("""UPDATE "RolePermissions" SET "CanView" = 0 WHERE "RoleId" = (SELECT "RoleId" FROM "Users" WHERE "Id" = @id) AND "Section" = 'tasks'""", UserId),
                "max-unlinked" => ("""UPDATE "MaxRecipientLinks" SET "Status" = 'opted-out' WHERE "UserId" = @id""", UserId),
                "max-link-conflict" => ("""UPDATE "MaxRecipientLinks" SET "Status" = 'verified' WHERE "Id" = @id""", ConflictingLinkId),
                _ => throw new ArgumentOutOfRangeException(nameof(changeKind)),
            };
            update.CommandText = sql;
            var parameter = update.CreateParameter();
            parameter.ParameterName = "@id";
            parameter.Value = targetId;
            update.Parameters.Add(parameter);
            Assert.Equal(1, await update.ExecuteNonQueryAsync(cancellationToken));
        }
    }

    [Fact]
    public async Task TaskReminder_DoesNotDeliverWithoutVerifiedTaskLink()
    {
        await using var fixture = await Fixture.CreateAsync();
        var task = await AddMaxTaskAsync(fixture);
        var request = TaskRequest(fixture, task, UserNotificationTypes.TaskReminder) with
        {
            ActionUrl = "https://crm.example.test/",
        };
        var message = await fixture.Outbox.QueueAsync(request, CancellationToken.None);

        var api = new RecordingApiClient();
        await fixture.Processor(api, TaskFrontend).ProcessBatchAsync(CancellationToken.None);
        Assert.Empty(api.Messages);
        Assert.Equal("task-reminder-link-invalid", message.LastErrorCode);
    }

    [Theory]
    [InlineData(UserNotificationTypes.TaskAssigned)]
    [InlineData(UserNotificationTypes.TaskChanged)]
    [InlineData(UserNotificationTypes.TaskComment)]
    [InlineData(UserNotificationTypes.TaskCompleted)]
    [InlineData(UserNotificationTypes.TaskDeadlineChangeRejected)]
    public async Task TaskNotification_RendersFreshTitleEventAndCanonicalLink(string type)
    {
        await using var fixture = await Fixture.CreateAsync();
        var task = await AddMaxTaskAsync(fixture);
        if (type == UserNotificationTypes.TaskCompleted)
        {
            task.Status = "done";
            task.AuthorUserId = fixture.UserId;
            await fixture.Db.SaveChangesAsync();
        }
        var eventKey = type == UserNotificationTypes.TaskCompleted ? $"task:{task.Id}:completed" : new string('я', 240);
        if (type == UserNotificationTypes.TaskComment)
        {
            var comment = new TaskJournalComment { TaskJournalItemId = task.Id, AuthorName = "Автор", Text = "Синтетический комментарий" };
            fixture.Db.TaskJournalComments.Add(comment);
            await fixture.Db.SaveChangesAsync();
            eventKey = $"task:{task.Id}:comment:{comment.Id}";
        }
        if (type == UserNotificationTypes.TaskDeadlineChangeRejected)
        {
            var request = new TaskJournalDeadlineChangeRequest
            {
                TaskJournalItemId = task.Id, RequestedByUserId = fixture.UserId, Status = "rejected",
                CurrentDueAt = task.DueAt, RequestedDueAt = task.DueAt.AddDays(1), DecidedAt = fixture.Now,
            };
            fixture.Db.TaskJournalDeadlineChangeRequests.Add(request);
            await fixture.Db.SaveChangesAsync();
            eventKey = $"task:{task.Id}:deadline-change-request:{request.Id}:rejected";
        }
        var message = await fixture.Outbox.QueueAsync(TaskRequest(fixture, task, type) with { EventKey = eventKey }, CancellationToken.None);
        Assert.DoesNotContain(task.Title, fixture.ReadPayload(message));
        task.Title = "Актуальное название";
        await fixture.Db.SaveChangesAsync();
        var api = new RecordingApiClient();
        await fixture.Processor(api, TaskFrontend).ProcessBatchAsync(CancellationToken.None);

        var sent = Assert.Single(api.Messages);
        Assert.Equal($"Задача: Актуальное название\n{UserNotificationTypes.Find(type)!.Label}\nhttps://crm.example.test/tasks/{task.Id}", sent.Text);
        Assert.Equal($"https://crm.example.test/tasks/{task.Id}", sent.Url!.AbsoluteUri);
        Assert.DoesNotContain("PRIVATE", sent.Text);
        Assert.Equal(MaxOutboxStatuses.Sent, message.Status);
    }

    [Theory]
    [InlineData("matched", true)]
    [InlineData("legacy-task-reference-only", true)]
    [InlineData("legacy-no-reference", false)]
    [InlineData("different-task", false)]
    [InlineData("conflicting-task-references", false)]
    [InlineData("different-object-type", false)]
    [InlineData("invalid-json", false)]
    public async Task TaskChangeNotification_UsesOnlyAllowlistedFieldsFromTheMatchingTask(string source, bool includesFields)
    {
        await using var fixture = await Fixture.CreateAsync();
        var task = await AddMaxTaskAsync(fixture);
        var request = TaskRequest(fixture, task, UserNotificationTypes.TaskChanged) with
        {
            EventKey = $"task:{task.Id}:changed:{new string('x', 72)}",
        };
        int? otherTaskId = null;
        if (source == "conflicting-task-references")
        {
            var otherTask = new TaskJournalItem { Title = "Другая задача", ObjectName = task.ObjectName };
            fixture.Db.TaskJournalItems.Add(otherTask);
            await fixture.Db.SaveChangesAsync();
            otherTaskId = otherTask.Id;
        }
        fixture.Db.UserNotifications.Add(new UserNotification
        {
            RecipientUserId = fixture.UserId,
            Type = UserNotificationTypes.TaskChanged,
            EventKey = request.EventKey,
            ObjectType = source switch
            {
                "different-object-type" => "case",
                "legacy-task-reference-only" or "legacy-no-reference" => string.Empty,
                _ => "task",
            },
            ObjectId = source switch
            {
                "different-task" => task.Id + 1,
                "legacy-task-reference-only" or "legacy-no-reference" => null,
                _ => task.Id,
            },
            TaskJournalItemId = otherTaskId ?? (source == "legacy-task-reference-only" ? task.Id : null),
            MetadataJson = source == "invalid-json" ? "{invalid" : JsonSerializer.Serialize(new
            {
                changeLabels = new[] { "Неизвестное поле: PRIVATE", "Описание: PRIVATE", "Срок: PRIVATE",
                    "Срок: PRIVATE", "Исполнитель: PRIVATE", "Статус: PRIVATE", "Приоритет: PRIVATE" },
            }),
        });
        await fixture.Db.SaveChangesAsync();
        await fixture.Outbox.QueueAsync(request, CancellationToken.None);
        var api = new RecordingApiClient();
        await fixture.Processor(api, TaskFrontend).ProcessBatchAsync(CancellationToken.None);

        if (source is "different-task" or "conflicting-task-references" or "different-object-type")
        {
            Assert.Empty(api.Messages);
            Assert.Equal("task-link-invalid", (await fixture.Db.MaxOutboxMessages.SingleAsync()).LastErrorCode);
            return;
        }
        var text = Assert.Single(api.Messages).Text;
        var summary = includesFields ? "Изменения: срок, исполнитель, статус"
            : UserNotificationTypes.Find(UserNotificationTypes.TaskChanged)!.Label;
        Assert.Equal($"Задача: {task.Title}\n{summary}\nhttps://crm.example.test/tasks/{task.Id}", text);
    }

    [Theory]
    [InlineData("current", true)]
    [InlineData("legacy", true)]
    [InlineData("reopened", false)]
    [InlineData("completed-again", false)]
    [InlineData("former-author", false)]
    [InlineData("newer-event", false)]
    [InlineData("missing-event", false)]
    [InlineData("different-event-type", false)]
    [InlineData("invalid-link", false)]
    [InlineData("long-current", true)]
    [InlineData("long-missing-key", false)]
    [InlineData("long-reopened", false)]
    [InlineData("long-mismatched-link", false)]
    public async Task TaskCompletionSendsOnlyForTheCurrentTransitionAndAuthor(string change, bool shouldSend)
    {
        await using var fixture = await Fixture.CreateAsync();
        var task = await AddMaxTaskAsync(fixture);
        task.Status = "done";
        task.AuthorUserId = fixture.UserId;
        var completion = new TaskStatusNotificationOutbox
        {
            TaskJournalItemId = task.Id,
            EventKey = change.StartsWith("long-", StringComparison.Ordinal)
                ? $"task:{task.Id}:status:{new string('x', 72)}" : $"task:{task.Id}:status:{Guid.NewGuid():N}",
            EventType = change == "different-event-type" ? "approval" : "completion",
            ActorName = "Исполнитель",
            CreatedAt = fixture.Now,
            CompletedAt = fixture.Now,
        };
        if (change is not ("missing-event" or "legacy")) fixture.Db.TaskStatusNotificationOutboxes.Add(completion);
        await fixture.Db.SaveChangesAsync();
        var request = TaskRequest(fixture, task, UserNotificationTypes.TaskCompleted);
        var message = await fixture.Outbox.QueueAsync(request with
        {
            EventKey = change == "legacy" ? $"task:{task.Id}:completed" : completion.EventKey,
            ActionUrl = change == "invalid-link" ? "https://crm.example.test/" : request.ActionUrl,
            TaskId = change switch
            {
                "long-mismatched-link" => task.Id + 1,
                _ when change.StartsWith("long-", StringComparison.Ordinal) => task.Id,
                _ => null,
            },
        }, CancellationToken.None);
        if (change == "long-missing-key")
            fixture.SetPayload(message, $"pp-max-notification:v1:{UserNotificationTypes.TaskCompleted}");

        if (change is "reopened" or "completed-again" or "long-reopened")
        {
            task.Status = "inProgress";
            await fixture.Db.SaveChangesAsync();
            if (change == "completed-again") task.Status = "done";
        }
        if (change == "former-author") task.AuthorUserId = null;
        if (change == "newer-event")
        {
            fixture.Db.TaskStatusNotificationOutboxes.Add(new TaskStatusNotificationOutbox
            {
                TaskJournalItemId = task.Id,
                EventKey = $"task:{task.Id}:status:{Guid.NewGuid():N}",
                EventType = "completion",
                StatusTransitionToken = task.StatusTransitionToken,
                ActorName = "Исполнитель",
                CreatedAt = fixture.Now,
            });
        }
        await fixture.Db.SaveChangesAsync();
        var api = new RecordingApiClient();
        await fixture.Processor(api, TaskFrontend).ProcessBatchAsync(CancellationToken.None);

        Assert.Equal(shouldSend ? MaxOutboxStatuses.Sent : MaxOutboxStatuses.Cancelled, message.Status);
        Assert.Equal(shouldSend ? 1 : 0, api.Messages.Count);
        Assert.Equal(shouldSend ? null : change switch
        {
            "invalid-link" => "task-completion-link-invalid",
            "long-mismatched-link" => "task-link-invalid",
            "long-missing-key" => "task-source-unresolved",
            _ => "task-completion-no-longer-current",
        }, message.LastErrorCode);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task TaskCompletionPrefersCurrentTransitionOverQueuedLegacyEvent(bool reopened)
    {
        await using var fixture = await Fixture.CreateAsync();
        var task = await AddMaxTaskAsync(fixture);
        task.Status = "done";
        task.AuthorUserId = fixture.UserId;
        await fixture.Db.SaveChangesAsync();
        var request = TaskRequest(fixture, task, UserNotificationTypes.TaskCompleted) with { TaskId = task.Id };
        var legacy = await fixture.Outbox.QueueAsync(request with { EventKey = $"task:{task.Id}:completed" }, default);

        if (reopened)
        {
            task.Status = "inProgress";
            await fixture.Db.SaveChangesAsync();
            task.Status = "done";
        }

        var key = $"task:{task.Id}:status:{Guid.NewGuid():N}";
        fixture.Db.TaskStatusNotificationOutboxes.Add(new TaskStatusNotificationOutbox
        {
            TaskJournalItemId = task.Id,
            EventKey = key,
            EventType = "completion",
            StatusTransitionToken = task.StatusTransitionToken,
            CreatedAt = fixture.Now,
        });
        await fixture.Db.SaveChangesAsync();
        var current = await fixture.Outbox.QueueAsync(request with { EventKey = key }, default);

        var api = new RecordingApiClient();
        await fixture.Processor(api, TaskFrontend).ProcessBatchAsync(default);

        Assert.Single(api.Messages);
        Assert.Equal(MaxOutboxStatuses.Cancelled, legacy.Status);
        Assert.Equal("task-completion-no-longer-current", legacy.LastErrorCode);
        Assert.Null(legacy.SentAt);
        Assert.Equal(MaxOutboxStatuses.Sent, current.Status);
        Assert.NotNull(current.SentAt);
    }

    [Theory]
    [InlineData("current-request", true)]
    [InlineData("other-stage", false)]
    [InlineData("closed", false)]
    [InlineData("reopened", false)]
    [InlineData("current-overdue", true)]
    [InlineData("legacy-overdue", true)]
    [InlineData("overdue-new-cycle", false)]
    [InlineData("moved-deadline", false)]
    [InlineData("previous-day", false)]
    [InlineData("missing-source", false)]
    [InlineData("channel-disabled", false)]
    [InlineData("late-channel-disabled", false)]
    [InlineData("late-closed-at-time-zone", false)]
    [InlineData("late-deadline-at-time-zone", false)]
    [InlineData("late-approver-at-time-zone", false)]
    [InlineData("late-channel-at-time-zone", false)]
    [InlineData("late-midnight-at-time-zone", false)]
    [InlineData("late-rename-at-time-zone", true)]
    [InlineData("changed-approver", false)]
    public async Task ApprovalDeliveryRechecksStageRecipientAndDeadline(string state, bool shouldSend)
    {
        var lateChange = state switch
        {
            "late-channel-disabled" => new ChangeTaskAfterDeliveryLease("channel-disabled"),
            "late-closed-at-time-zone" => new ChangeTaskAfterDeliveryLease("closed", DeliveryChangeMoment.TimeZoneRead),
            "late-deadline-at-time-zone" => new ChangeTaskAfterDeliveryLease("approval-deadline-changed", DeliveryChangeMoment.TimeZoneRead),
            "late-approver-at-time-zone" => new ChangeTaskAfterDeliveryLease("approver-changed", DeliveryChangeMoment.TimeZoneRead),
            "late-channel-at-time-zone" => new ChangeTaskAfterDeliveryLease("channel-disabled", DeliveryChangeMoment.TimeZoneRead),
            "late-midnight-at-time-zone" => new ChangeTaskAfterDeliveryLease("midnight", DeliveryChangeMoment.TimeZoneRead),
            "late-rename-at-time-zone" => new ChangeTaskAfterDeliveryLease("renamed", DeliveryChangeMoment.TimeZoneRead),
            _ => null,
        };
        await using var fixture = await Fixture.CreateAsync(interceptor: lateChange);
        if (state.EndsWith("-at-time-zone", StringComparison.Ordinal))
        {
            var beforeMidnight = new DateTimeOffset(2026, 8, 1, 16, 59, 59, TimeSpan.Zero);
            fixture.MoveTimeTo(beforeMidnight);
            fixture.Db.UserSettings.Add(new UserSetting
            {
                UserId = fixture.UserId,
                Key = CalendarTimeZoneHelper.UserTimeZoneSettingKey,
                Value = "Asia/Novosibirsk",
            });
            if (state == "late-midnight-at-time-zone") lateChange!.AdvanceClock = () => fixture.MoveTimeTo(beforeMidnight.AddSeconds(2));
        }
        var task = await AddMaxTaskAsync(fixture);
        (await fixture.Db.RolePermissions.SingleAsync()).ViewScope = DataVisibilityScope.All;
        task.AssigneeUserId = null;
        task.Status = "onApproval";
        task.ChannelsJson = """["inApp"]""";
        task.ApprovalDueAt = fixture.Now.AddMinutes(-1);
        if (state == "changed-approver") task.AuthorUserId = fixture.UserId;
        var approver = new TaskJournalParticipant { UserId = fixture.UserId, Role = "approver", SortOrder = 0 };
        task.Participants.Add(approver);
        task.Participants.Add(new TaskJournalParticipant { Role = "approver", SortOrder = 1 });
        await fixture.Db.SaveChangesAsync();

        var overdue = state is "current-overdue" or "legacy-overdue" or "overdue-new-cycle" or "moved-deadline"
            or "missing-source" or "previous-day" or "channel-disabled" or "changed-approver" || lateChange is not null;
        var type = overdue ? UserNotificationTypes.TaskApprovalOverdue : UserNotificationTypes.TaskApprovalRequested;
        var zone = await CalendarTimeZoneHelper.ResolveUserTimeZoneAsync(fixture.Db, fixture.UserId, default);
        var day = CalendarTimeZoneHelper.ToUserLocal(fixture.Now, zone).AddDays(state == "previous-day" ? -1 : 0);
        var key = overdue ? FormattableString.Invariant($"task:{task.Id}:approval-overdue:{day:yyyyMMdd}") : $"task:{task.Id}:status:{Guid.NewGuid():N}";
        if (!overdue)
        {
            fixture.Db.TaskStatusNotificationOutboxes.Add(new TaskStatusNotificationOutbox
            {
                TaskJournalItemId = task.Id, EventKey = key, EventType = "approval",
                StatusTransitionToken = task.StatusTransitionToken, ApprovalParticipantId = approver.Id,
            });
        }
        else if (state != "missing-source")
        {
            var metadata = new Dictionary<string, object?>
            {
                ["currentApproverId"] = approver.Id,
                ["approvalDueAt"] = task.ApprovalDueAt,
                ["statusTransitionToken"] = task.StatusTransitionToken,
            };
            if (state != "legacy-overdue") metadata["currentApproverUserId"] = approver.UserId;
            fixture.Db.UserNotifications.Add(new UserNotification
            {
                RecipientUserId = fixture.UserId, Type = type, EventKey = key, ObjectType = "task", ObjectId = task.Id,
                MetadataJson = JsonSerializer.Serialize(metadata),
            });
        }
        await fixture.Db.SaveChangesAsync();
        var message = await fixture.Outbox.QueueAsync(TaskRequest(fixture, task, type) with { EventKey = key, TaskId = task.Id }, default);

        if (state == "other-stage") approver.ApprovalStatus = "approved";
        if (state is "closed" or "reopened" or "overdue-new-cycle") task.Status = "done";
        if (state == "moved-deadline") task.ApprovalDueAt = fixture.Now.AddSeconds(-10);
        if (state == "channel-disabled") task.ChannelsJson = """["email"]""";
        if (state == "changed-approver") approver.UserId = null;
        if (lateChange is not null)
        {
            lateChange.TaskId = task.Id;
            lateChange.ApproverId = approver.Id;
        }
        await fixture.Db.SaveChangesAsync();
        if (state is "reopened" or "overdue-new-cycle")
        {
            task.Status = "onApproval";
            await fixture.Db.SaveChangesAsync();
        }

        var api = new RecordingApiClient();
        await fixture.Processor(api, TaskFrontend).ProcessBatchAsync(default);
        if (lateChange is not null) Assert.True(lateChange.Triggered);
        Assert.Equal(shouldSend ? MaxOutboxStatuses.Sent : MaxOutboxStatuses.Cancelled, message.Status);
        Assert.Equal(shouldSend ? null : "task-approval-no-longer-current", message.LastErrorCode);
        Assert.Equal(shouldSend ? 1 : 0, api.Messages.Count);
        if (state == "late-rename-at-time-zone")
            Assert.Contains("Задача: Актуальное название\n", Assert.Single(api.Messages).Text, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("done", "current", true)]
    [InlineData("approved", "current", true)]
    [InlineData("revision", "current", true)]
    [InlineData("done", "observer", true)]
    [InlineData("done", "reopened", false)]
    [InlineData("done", "repeated-transition", false)]
    [InlineData("revision", "repeated-transition", false)]
    [InlineData("approved", "closed", false)]
    [InlineData("revision", "closed", false)]
    [InlineData("done", "removed-recipient", false)]
    [InlineData("done", "approver-only", false)]
    [InlineData("done", "reset-decision", false)]
    [InlineData("revision", "newer-decision-same-status", false)]
    [InlineData("done", "missing-source", false)]
    [InlineData("done", "legacy", true)]
    [InlineData("done", "legacy-new-decision", false)]
    public async Task ApprovalDecisionDeliveryRechecksTheDecisionAndRecipient(string status, string scenario, bool shouldSend)
    {
        await using var fixture = await Fixture.CreateAsync();
        var task = await AddMaxTaskAsync(fixture);
        (await fixture.Db.RolePermissions.SingleAsync()).ViewScope = DataVisibilityScope.All;
        task.Status = status;
        var decision = status == "revision" ? "revisionRequested" : "approved";
        var approver = new TaskJournalParticipant
        {
            UserId = scenario == "approver-only" ? fixture.UserId : null,
            Role = "approver",
            ApprovalStatus = decision,
            RespondedAt = fixture.Now.AddSeconds(-1),
        };
        task.Participants.Add(approver);
        if (scenario == "observer")
        {
            task.AssigneeUserId = null;
            task.Participants.Add(new TaskJournalParticipant { UserId = fixture.UserId, Role = "observer" });
        }
        await fixture.Db.SaveChangesAsync();

        var key = FormattableString.Invariant($"task:{task.Id}:approval-decision:{approver.Id}:{decision}:{fixture.Now:yyyyMMddHHmmssfff}");
        var type = status == "revision" ? UserNotificationTypes.TaskRevisionRequested : UserNotificationTypes.TaskApproved;
        if (scenario != "missing-source")
        {
            fixture.Db.UserNotifications.Add(new UserNotification
            {
                RecipientUserId = fixture.UserId,
                Type = type,
                EventKey = key,
                ObjectType = "task",
                ObjectId = task.Id,
                TaskJournalItemId = task.Id,
                MetadataJson = scenario.StartsWith("legacy", StringComparison.Ordinal)
                    ? JsonSerializer.Serialize(new { resultingStatus = status })
                    : JsonSerializer.Serialize(new { resultingStatus = status, statusTransitionToken = task.StatusTransitionToken }),
            });
            await fixture.Db.SaveChangesAsync();
        }
        var message = await fixture.Outbox.QueueAsync(TaskRequest(fixture, task, type) with { EventKey = key, TaskId = task.Id }, default);

        if (scenario is "removed-recipient" or "approver-only") task.AssigneeUserId = null;
        if (scenario is "reopened" or "repeated-transition" or "legacy-new-decision") task.Status = "inProgress";
        if (scenario == "closed") task.Status = "done";
        if (scenario == "reset-decision") approver.ApprovalStatus = "pending";
        if (scenario == "newer-decision-same-status") approver.RespondedAt = fixture.Now.AddSeconds(1);
        await fixture.Db.SaveChangesAsync();
        if (scenario is "repeated-transition" or "legacy-new-decision")
        {
            task.Status = status;
            approver.RespondedAt = fixture.Now.AddSeconds(1);
            await fixture.Db.SaveChangesAsync();
        }

        var api = new RecordingApiClient();
        await fixture.Processor(api, TaskFrontend).ProcessBatchAsync(default);
        Assert.Equal(shouldSend ? MaxOutboxStatuses.Sent : MaxOutboxStatuses.Cancelled, message.Status);
        Assert.Equal(shouldSend ? null : "task-approval-decision-no-longer-current", message.LastErrorCode);
        Assert.Equal(shouldSend ? 1 : 0, api.Messages.Count);
    }

    [Theory]
    [InlineData("reviewer", true)]
    [InlineData("legacy-link", true)]
    [InlineData("fallback-author", true)]
    [InlineData("observer", true)]
    [InlineData("requester", false)]
    [InlineData("unrelated", false)]
    [InlineData("removed-observer", false)]
    [InlineData("approved", false)]
    [InlineData("rejected", false)]
    [InlineData("closed", false)]
    [InlineData("cancelled", false)]
    [InlineData("reassigned-before-send", false)]
    [InlineData("current-reassignment", true)]
    [InlineData("reassignment-invalid-ticks", false)]
    [InlineData("reassignment-wrong-reviewer", false)]
    [InlineData("reassigned-again", false)]
    [InlineData("unconfirmed-request", false)]
    public async Task DeadlineChangeRequestDeliveryRechecksPendingRequestAndAudience(string scenario, bool shouldSend)
    {
        await using var fixture = await Fixture.CreateAsync();
        var task = await AddMaxTaskAsync(fixture);
        (await fixture.Db.RolePermissions.SingleAsync()).ViewScope = DataVisibilityScope.All;
        if (scenario == "fallback-author") task.AuthorUserId = fixture.UserId;
        var isObserver = scenario is "observer" or "removed-observer";
        var observer = new TaskJournalParticipant { Role = "observer", UserId = fixture.UserId };
        if (isObserver) task.Participants.Add(observer);
        var isReassignment = scenario is "current-reassignment" or "reassigned-again"
            or "reassignment-invalid-ticks" or "reassignment-wrong-reviewer";
        var request = new TaskJournalDeadlineChangeRequest
        {
            TaskJournalItemId = task.Id,
            ReviewerUserId = isObserver || scenario is "unrelated" or "fallback-author" ? null : fixture.UserId,
            RequestedByUserId = scenario == "requester" ? fixture.UserId : null,
            CurrentDueAt = task.DueAt, RequestedDueAt = task.DueAt.AddDays(1),
            CreatedAt = fixture.Now.AddMinutes(-10), UpdatedAt = isReassignment ? fixture.Now.AddMinutes(-5) : null,
        };
        fixture.Db.TaskJournalDeadlineChangeRequests.Add(request);
        await fixture.Db.SaveChangesAsync();

        var requestId = scenario == "unconfirmed-request" ? request.Id + 1 : request.Id;
        var reviewerId = scenario == "reassignment-wrong-reviewer" ? fixture.UserId + 1 : fixture.UserId;
        var revisionTicks = scenario == "reassignment-invalid-ticks" ? long.MaxValue : request.UpdatedAt?.Ticks;
        var key = isReassignment
            ? FormattableString.Invariant($"task:{task.Id}:deadline-change-request:{requestId}:reviewer:{reviewerId}:{revisionTicks}")
            : FormattableString.Invariant($"task:{task.Id}:deadline-change-request:{requestId}:requested");
        var notification = TaskRequest(fixture, task, UserNotificationTypes.TaskDeadlineChangeRequested);
        var legacy = scenario == "legacy-link";
        var queued = await fixture.Outbox.QueueAsync(notification with
        {
            EventKey = key,
            TaskId = legacy ? null : task.Id,
            ActionUrl = legacy ? "https://crm.example.test/" : notification.ActionUrl,
        }, default);

        if (scenario is "approved" or "rejected") request.Status = scenario;
        if (scenario is "closed" or "cancelled") task.Status = scenario == "closed" ? "done" : "cancelled";
        if (scenario == "removed-observer") fixture.Db.TaskJournalParticipants.Remove(observer);
        if (scenario == "reassigned-before-send") request.ReviewerUserId = null;
        if (scenario is "reassigned-before-send" or "reassigned-again") request.UpdatedAt = fixture.Now;
        await fixture.Db.SaveChangesAsync();

        var api = new RecordingApiClient();
        await fixture.Processor(api, TaskFrontend).ProcessBatchAsync(default);
        Assert.Equal(shouldSend ? MaxOutboxStatuses.Sent : MaxOutboxStatuses.Cancelled, queued.Status);
        Assert.Equal(shouldSend ? null : "task-deadline-request-no-longer-current", queued.LastErrorCode);
        if (shouldSend)
            Assert.Equal(notification.ActionUrl, Assert.Single(api.Messages).Url?.AbsoluteUri);
        else
            Assert.Empty(api.Messages);
    }

    [Theory]
    [InlineData("approved", "requester", true)]
    [InlineData("rejected", "requester", true)]
    [InlineData("approved", "observer", true)]
    [InlineData("rejected", "co-assignee", true)]
    [InlineData("approved", "reviewer", true)]
    [InlineData("approved", "legacy-requester", true)]
    [InlineData("rejected", "legacy-link", true)]
    [InlineData("approved", "former-requester", false)]
    [InlineData("approved", "former-reviewer", false)]
    [InlineData("approved", "unrelated-assignee", false)]
    [InlineData("rejected", "removed-observer", false)]
    [InlineData("approved", "self", false)]
    [InlineData("approved", "wrong-decision", false)]
    [InlineData("rejected", "not-decided", false)]
    [InlineData("approved", "no-approved-due", false)]
    [InlineData("approved", "rescheduled", false)]
    [InlineData("rejected", "newer-request", false)]
    [InlineData("approved", "closed", false)]
    [InlineData("rejected", "unknown-request", false)]
    public async Task DeadlineChangeDecisionDeliveryRechecksOutcomeAndAudience(string status, string scenario, bool shouldSend)
    {
        await using var fixture = await Fixture.CreateAsync();
        var task = await AddMaxTaskAsync(fixture);
        (await fixture.Db.RolePermissions.SingleAsync()).ViewScope = DataVisibilityScope.All;
        if (scenario is "reviewer" or "former-reviewer") task.AuthorUserId = fixture.UserId;
        var observer = new TaskJournalParticipant { Role = "observer", UserId = fixture.UserId };
        if (scenario is "observer" or "removed-observer") task.Participants.Add(observer);
        if (scenario == "co-assignee")
            task.Participants.Add(new TaskJournalParticipant { Role = "assignee", UserId = fixture.UserId });
        if (scenario is "observer" or "removed-observer" or "co-assignee" or "reviewer" or "former-reviewer")
            task.AssigneeUserId = null;
        var request = new TaskJournalDeadlineChangeRequest
        {
            TaskJournalItemId = task.Id,
            ReviewerUserId = task.AuthorUserId,
            RequestedByUserId = scenario is "observer" or "removed-observer" or "reviewer" or "former-reviewer" or "legacy-requester"
                ? null : fixture.UserId,
            DecidedByUserId = scenario == "self" ? fixture.UserId : null,
            Status = scenario == "wrong-decision" ? "rejected" : status,
            DecidedAt = scenario == "not-decided" ? null : fixture.Now,
            CurrentDueAt = task.DueAt.AddDays(-1), RequestedDueAt = task.DueAt,
            DecisionDueAt = status == "approved" && scenario != "no-approved-due" ? task.DueAt : null,
        };
        if (scenario == "unrelated-assignee")
        {
            request.RequestedByUser = new User
            {
                Email = "previous-requester@example.test", FullName = "Прежний исполнитель",
                RoleId = (await fixture.Db.Users.SingleAsync(user => user.Id == fixture.UserId)).RoleId,
                PasswordHash = "hash", IsActive = true, IsApproved = true,
            };
        }
        fixture.Db.TaskJournalDeadlineChangeRequests.Add(request);
        await fixture.Db.SaveChangesAsync();

        var requestId = scenario == "unknown-request" ? request.Id + 1 : request.Id;
        var key = FormattableString.Invariant($"task:{task.Id}:deadline-change-request:{requestId}:{status}");
        var type = status == "approved" ? UserNotificationTypes.TaskDeadlineChangeApproved : UserNotificationTypes.TaskDeadlineChangeRejected;
        var legacyLink = scenario == "legacy-link";
        var notification = TaskRequest(fixture, task, type);
        var queued = await fixture.Outbox.QueueAsync(notification with
        {
            EventKey = key,
            TaskId = legacyLink ? null : task.Id,
            ActionUrl = legacyLink ? "https://crm.example.test/" : notification.ActionUrl,
        }, default);

        if (scenario == "former-requester") task.AssigneeUserId = null;
        if (scenario == "former-reviewer") task.AuthorUserId = null;
        if (scenario == "removed-observer") fixture.Db.TaskJournalParticipants.Remove(observer);
        if (scenario == "closed") task.Status = "done";
        if (scenario == "rescheduled") task.DueAt = task.DueAt.AddDays(1);
        if (scenario == "newer-request")
        {
            fixture.Db.TaskJournalDeadlineChangeRequests.Add(new TaskJournalDeadlineChangeRequest
            {
                TaskJournalItemId = task.Id, CurrentDueAt = task.DueAt, RequestedDueAt = task.DueAt.AddDays(2),
            });
        }
        await fixture.Db.SaveChangesAsync();

        var api = new RecordingApiClient();
        await fixture.Processor(api, TaskFrontend).ProcessBatchAsync(default);
        Assert.Equal(shouldSend ? MaxOutboxStatuses.Sent : MaxOutboxStatuses.Cancelled, queued.Status);
        Assert.Equal(shouldSend ? null : "task-deadline-decision-no-longer-current", queued.LastErrorCode);
        if (shouldSend)
            Assert.Equal(notification.ActionUrl, Assert.Single(api.Messages).Url?.AbsoluteUri);
        else
            Assert.Empty(api.Messages);
    }

    [Theory]
    [InlineData("change-removed", false)]
    [InlineData("change-observer", true)]
    [InlineData("change-explicit", true)]
    [InlineData("change-explicit-after-close", false)]
    [InlineData("change-explicit-current-author", true)]
    [InlineData("change-explicit-author-restored", false)]
    [InlineData("change-explicit-author-cleared", false)]
    [InlineData("change-explicit-invalid-author", false)]
    [InlineData("change-explicit-no-author", true)]
    [InlineData("change-former-assignee", true)]
    [InlineData("change-former-assignee-restored", false)]
    [InlineData("change-former-assignee-co-assignee", false)]
    [InlineData("change-former-assignee-closed", false)]
    [InlineData("change-former-assignee-wrong-recipient", false)]
    [InlineData("change-former-assignee-invalid-timestamp", false)]
    [InlineData("comment-removed-recipient", false)]
    [InlineData("comment-current", true)]
    [InlineData("comment-before-close", false)]
    [InlineData("comment-before-cancellation", false)]
    [InlineData("comment-legacy-before-close", false)]
    [InlineData("comment-after-close", true)]
    [InlineData("comment-before-active-status-change", true)]
    [InlineData("comment-before-reclose", false)]
    [InlineData("comment-deleted", false)]
    [InlineData("comment-missing", false)]
    [InlineData("comment-without-reference", false)]
    [InlineData("comment-by-recipient", false)]
    public async Task TaskDiscussionNotification_RechecksRecipientAndComment(string scenario, bool shouldSend)
    {
        await using var fixture = await Fixture.CreateAsync();
        var task = await AddMaxTaskAsync(fixture);
        (await fixture.Db.RolePermissions.SingleAsync()).ViewScope = DataVisibilityScope.All;
        var isComment = scenario.StartsWith("comment-", StringComparison.Ordinal);
        var type = isComment ? UserNotificationTypes.TaskComment : UserNotificationTypes.TaskChanged;
        if (scenario is "comment-after-close" or "comment-before-reclose")
        {
            task.Status = "done";
            await fixture.Db.SaveChangesAsync();
        }
        var key = $"task:{task.Id}:changed:example";
        TaskJournalComment? comment = null;
        if (isComment)
        {
            comment = new TaskJournalComment { TaskJournalItemId = task.Id, AuthorName = "Автор", Text = "Синтетический комментарий" };
            fixture.Db.TaskJournalComments.Add(comment);
            await fixture.Db.SaveChangesAsync();
            key = scenario == "comment-without-reference" ? $"task:{task.Id}:comment"
                : $"task:{task.Id}:comment:{comment.Id}";
        }
        if (isComment)
        {
            fixture.Db.UserNotifications.Add(new UserNotification
            {
                RecipientUserId = fixture.UserId,
                Type = type,
                EventKey = key,
                ObjectType = "task",
                ObjectId = task.Id,
                MetadataJson = scenario == "comment-legacy-before-close"
                    ? JsonSerializer.Serialize(new { commentId = comment!.Id })
                    : JsonSerializer.Serialize(new { statusTransitionToken = task.StatusTransitionToken }),
            });
            await fixture.Db.SaveChangesAsync();
        }
        var isRemoval = scenario.StartsWith("change-former-assignee", StringComparison.Ordinal);
        if (isRemoval)
        {
            var recipientInKey = scenario == "change-former-assignee-wrong-recipient" ? fixture.UserId + 1 : fixture.UserId;
            var stamp = scenario == "change-former-assignee-invalid-timestamp" ? "20261314044000000" : "20261114044000000";
            key = $"task:{task.Id}:reassigned-from:{recipientInKey}:{stamp}";
        }
        if (scenario.StartsWith("change-explicit", StringComparison.Ordinal))
        {
            var usesRecordedAuthor = scenario is "change-explicit-current-author" or "change-explicit-author-restored"
                or "change-explicit-author-cleared";
            if (usesRecordedAuthor)
            {
                var author = new User
                {
                    Email = "replacement-author@example.test", FullName = "Новый постановщик", PasswordHash = "hash",
                    RoleId = await fixture.Db.Roles.Select(role => role.Id).SingleAsync(),
                };
                task.AuthorUser = author;
                await fixture.Db.SaveChangesAsync();
            }
            var metadata = scenario switch
            {
                "change-explicit-invalid-author" => """{"explicitlyIncludedRecipient":true,"authorUserId":"bad"}""",
                "change-explicit-no-author" => """{"explicitlyIncludedRecipient":true,"authorUserId":null}""",
                _ when usesRecordedAuthor => JsonSerializer.Serialize(new
                {
                    explicitlyIncludedRecipient = true,
                    authorUserId = task.AuthorUserId,
                }),
                _ => """{"explicitlyIncludedRecipient":true}""",
            };
            fixture.Db.UserNotifications.Add(new UserNotification
            {
                RecipientUserId = fixture.UserId, Type = type, EventKey = key, ObjectType = "task", ObjectId = task.Id,
                MetadataJson = metadata,
            });
            await fixture.Db.SaveChangesAsync();
        }
        var queued = await fixture.Outbox.QueueAsync(TaskRequest(fixture, task, type) with
        {
            EventKey = key, TaskId = task.Id,
        }, CancellationToken.None);

        if (scenario == "comment-removed-recipient" || (!isComment && scenario != "change-former-assignee-restored"))
            task.AssigneeUserId = null;
        if (scenario == "change-explicit-author-restored") task.AuthorUserId = fixture.UserId;
        if (scenario == "change-explicit-author-cleared") task.AuthorUserId = null;
        if (scenario is "change-observer" or "change-former-assignee-co-assignee" or "change-former-assignee-wrong-recipient")
            task.Participants.Add(new TaskJournalParticipant
            {
                UserId = fixture.UserId,
                Role = scenario == "change-former-assignee-co-assignee" ? "assignee" : "observer",
                DisplayName = "Участник",
            });
        if (scenario == "comment-before-reclose")
        {
            task.Status = "new";
            await fixture.Db.SaveChangesAsync();
        }
        if (scenario is "change-former-assignee-closed" or "change-explicit-after-close"
            or "comment-before-close" or "comment-legacy-before-close" or "comment-before-reclose")
            task.Status = "done";
        if (scenario == "comment-before-cancellation") task.Status = "cancelled";
        if (scenario == "comment-before-active-status-change") task.Status = "inProgress";
        if (scenario == "comment-deleted") comment!.ExternalDeletedAt = fixture.Now;
        if (scenario == "comment-missing") fixture.Db.TaskJournalComments.Remove(comment!);
        if (scenario == "comment-by-recipient") comment!.AuthorUserId = fixture.UserId;
        await fixture.Db.SaveChangesAsync();

        var api = new RecordingApiClient();
        await fixture.Processor(api, TaskFrontend).ProcessBatchAsync(CancellationToken.None);

        Assert.Equal(shouldSend ? 1 : 0, api.Messages.Count);
        Assert.Equal(shouldSend ? MaxOutboxStatuses.Sent : MaxOutboxStatuses.Cancelled, queued.Status);
        var cancellationCode = isRemoval ? "task-removal-no-longer-current"
            : isComment ? "task-discussion-no-longer-current" : "task-change-no-longer-current";
        Assert.Equal(shouldSend ? null : cancellationCode, queued.LastErrorCode);
        if (isRemoval && shouldSend)
            Assert.Equal($"Задача: {task.Title}\nЗадача снята с вас\nhttps://crm.example.test/tasks/{task.Id}",
                Assert.Single(api.Messages).Text);
    }

    [Theory]
    [InlineData("current", true)]
    [InlineData("closed", false)]
    [InlineData("cancelled", false)]
    [InlineData("reopened", false)]
    [InlineData("new-change-after-reopen", true)]
    public async Task TaskChangeNotification_RechecksOpenStatusAndOriginalTransition(string scenario, bool shouldSend)
    {
        await using var fixture = await Fixture.CreateAsync();
        var task = await AddMaxTaskAsync(fixture);
        if (scenario == "new-change-after-reopen")
        {
            task.Status = "done";
            await fixture.Db.SaveChangesAsync();
            task.Status = "new";
            await fixture.Db.SaveChangesAsync();
        }
        var key = $"task:{task.Id}:changed:fixture";
        fixture.Db.UserNotifications.Add(new UserNotification
        {
            RecipientUserId = fixture.UserId, Type = UserNotificationTypes.TaskChanged, EventKey = key,
            ObjectType = "task", ObjectId = task.Id, TaskJournalItemId = task.Id,
            MetadataJson = JsonSerializer.Serialize(new { statusTransitionToken = task.StatusTransitionToken }),
        });
        await fixture.Db.SaveChangesAsync();
        var queued = await fixture.Outbox.QueueAsync(TaskRequest(fixture, task, UserNotificationTypes.TaskChanged) with
        {
            EventKey = key, TaskId = task.Id,
        }, default);

        if (scenario is "closed" or "reopened") task.Status = "done";
        if (scenario == "cancelled") task.Status = "cancelled";
        await fixture.Db.SaveChangesAsync();
        if (scenario == "reopened")
        {
            task.Status = "new";
            await fixture.Db.SaveChangesAsync();
        }

        var api = new RecordingApiClient();
        await fixture.Processor(api, TaskFrontend).ProcessBatchAsync(default);
        Assert.Equal(shouldSend ? MaxOutboxStatuses.Sent : MaxOutboxStatuses.Cancelled, queued.Status);
        Assert.Equal(shouldSend ? null : "task-change-no-longer-current", queued.LastErrorCode);
        Assert.Equal(shouldSend ? 1 : 0, api.Messages.Count);
    }

    [Theory]
    [InlineData("current", true)]
    [InlineData("current-different-tick", true)]
    [InlineData("legacy-current", true)]
    [InlineData("rescheduled", false)]
    [InlineData("rescheduled-same-minute", false)]
    [InlineData("rescheduled-by-microsecond", false)]
    [InlineData("legacy-rescheduled", false)]
    [InlineData("done", false)]
    [InlineData("cancelled", false)]
    [InlineData("malformed", false)]
    public async Task TaskDeadlineChange_RequiresOpenTaskAndCurrentDeadline(string scenario, bool shouldSend)
    {
        await using var fixture = await Fixture.CreateAsync();
        var task = await AddMaxTaskAsync(fixture);
        task.DueAt = new DateTime(2026, 11, 15, 9, 10, 45, DateTimeKind.Utc).AddTicks(1234561);
        await fixture.Db.SaveChangesAsync();
        var format = scenario.StartsWith("legacy-", StringComparison.Ordinal) ? "yyyyMMddHHmm" : "yyyyMMddHHmmssffffff";
        var stamp = scenario == "malformed" ? "unknown" : task.DueAt.ToString(format, CultureInfo.InvariantCulture);
        var queued = await fixture.Outbox.QueueAsync(TaskRequest(fixture, task, UserNotificationTypes.TaskChanged) with
        {
            EventKey = FormattableString.Invariant($"task:{task.Id}:due-at:{stamp}:1:{task.DueAt.Ticks}"),
            TaskId = task.Id,
        }, default);

        task.DueAt = scenario switch
        {
            "rescheduled" or "legacy-rescheduled" => task.DueAt.AddMinutes(1),
            "rescheduled-same-minute" => task.DueAt.AddSeconds(1),
            "rescheduled-by-microsecond" => task.DueAt.AddMicroseconds(1),
            "current-different-tick" => task.DueAt.AddTicks(1),
            _ => task.DueAt,
        };
        if (scenario is "done" or "cancelled") task.Status = scenario;
        await fixture.Db.SaveChangesAsync();

        var api = new RecordingApiClient();
        await fixture.Processor(api, TaskFrontend).ProcessBatchAsync(default);
        Assert.Equal(shouldSend ? 1 : 0, api.Messages.Count);
        Assert.Equal(shouldSend ? MaxOutboxStatuses.Sent : MaxOutboxStatuses.Cancelled, queued.Status);
        Assert.Equal(shouldSend ? null : "task-due-at-no-longer-current", queued.LastErrorCode);
        if (shouldSend)
            Assert.Equal($"Задача: {task.Title}\nИзменён срок задачи\nhttps://crm.example.test/tasks/{task.Id}",
                Assert.Single(api.Messages).Text);
    }

    [Theory]
    [InlineData("current", true)]
    [InlineData("legacy-first", true)]
    [InlineData("foreign-recipient", false)]
    [InlineData("foreign-task", false)]
    [InlineData("wrong-type", false)]
    [InlineData("same-version", false)]
    [InlineData("malformed", false)]
    public async Task TaskDeadlineChange_SendsOnlyTheLatestNoticeWhenADeadlineReturns(string scenario, bool superseded)
    {
        await using var fixture = await Fixture.CreateAsync();
        var task = await AddMaxTaskAsync(fixture);
        var version = fixture.Now.Ticks;
        var prefix = $"task:{task.Id}:due-at:";
        var firstStamp = task.DueAt.ToString(scenario == "legacy-first" ? "yyyyMMddHHmm" : "yyyyMMddHHmmssffffff", CultureInfo.InvariantCulture);
        var firstKey = $"{prefix}{firstStamp}:1:{version}";
        var laterStamp = scenario == "malformed" ? "20991301091000000000" : task.DueAt.ToString("yyyyMMddHHmmssffffff", CultureInfo.InvariantCulture);
        var laterVersion = scenario == "same-version" ? version : version + 1;
        var laterKey = $"{prefix}{laterStamp}:2:{laterVersion}";
        var recipientId = fixture.UserId;
        if (scenario == "foreign-recipient")
        {
            var other = new User
            {
                Email = "other-deadline-recipient@example.test", FullName = "Другой сотрудник", PasswordHash = "hash",
                RoleId = await fixture.Db.Roles.Select(role => role.Id).SingleAsync(),
            };
            fixture.Db.Users.Add(other);
            await fixture.Db.SaveChangesAsync();
            recipientId = other.Id;
        }
        fixture.Db.UserNotifications.Add(new UserNotification
        {
            RecipientUserId = recipientId,
            Type = scenario == "wrong-type" ? UserNotificationTypes.TaskAssigned : UserNotificationTypes.TaskChanged,
            EventKey = laterKey,
            ObjectType = "task", ObjectId = scenario == "foreign-task" ? task.Id + 1 : task.Id, TaskJournalItemId = task.Id,
        });
        await fixture.Db.SaveChangesAsync();

        var request = TaskRequest(fixture, task, UserNotificationTypes.TaskChanged) with { EventKey = firstKey, TaskId = task.Id };
        var first = await fixture.Outbox.QueueAsync(request, default);
        var latest = superseded ? await fixture.Outbox.QueueAsync(request with { EventKey = laterKey }, default) : null;
        var api = new RecordingApiClient();
        await fixture.Processor(api, TaskFrontend).ProcessBatchAsync(default);

        Assert.Single(api.Messages);
        Assert.Equal(superseded ? MaxOutboxStatuses.Cancelled : MaxOutboxStatuses.Sent, first.Status);
        Assert.Equal(superseded ? "task-due-at-no-longer-current" : null, first.LastErrorCode);
        if (latest is not null) Assert.Equal(MaxOutboxStatuses.Sent, latest.Status);
    }

    [Theory]
    [InlineData(false, "closed", "task-due-at-no-longer-current")]
    [InlineData(false, "deadline-changed", "task-due-at-no-longer-current")]
    [InlineData(false, "renamed", null)]
    [InlineData(true, "closed", "task-assignment-no-longer-current")]
    [InlineData(true, "unassigned", "task-assignment-no-longer-current")]
    [InlineData(true, "renamed", null)]
    public async Task TaskDelivery_ReadsCurrentStateAfterNoticeHistory(bool reassignment, string changeKind, string? expectedCode)
    {
        var change = new ChangeTaskAfterDeliveryLease(changeKind, DeliveryChangeMoment.NoticeHistoryRead);
        await using var fixture = await Fixture.CreateAsync(interceptor: change);
        var task = await AddMaxTaskAsync(fixture);
        var type = reassignment ? UserNotificationTypes.TaskAssigned : UserNotificationTypes.TaskChanged;
        var key = reassignment
            ? FormattableString.Invariant($"task:{task.Id}:reassigned-to:{fixture.UserId}:{fixture.Now:yyyyMMddHHmmssfff}")
            : DeadlineChangeKey(task.Id, task.DueAt, 1, fixture.Now);
        var message = await fixture.Outbox.QueueAsync(TaskRequest(fixture, task, type) with { EventKey = key, TaskId = task.Id }, default);
        change.TaskId = task.Id;

        var api = new RecordingApiClient();
        await fixture.Processor(api, TaskFrontend).ProcessBatchAsync(default);

        Assert.True(change.Triggered);
        Assert.Equal(expectedCode, message.LastErrorCode);
        if (expectedCode is null)
        {
            Assert.Equal(MaxOutboxStatuses.Sent, message.Status);
            Assert.Contains("Задача: Актуальное название\n", Assert.Single(api.Messages).Text, StringComparison.Ordinal);
        }
        else
        {
            Assert.Empty(api.Messages);
            Assert.Equal(MaxOutboxStatuses.Cancelled, message.Status);
            Assert.Null(message.SentAt);
        }
    }

    [Theory]
    [InlineData("current", UserNotificationTypes.TaskChanged, true, null)]
    [InlineData("removed", UserNotificationTypes.TaskChanged, false, "task-change-no-longer-current")]
    [InlineData("closed", UserNotificationTypes.TaskChanged, false, "task-change-no-longer-current")]
    [InlineData("unknown-task", UserNotificationTypes.TaskChanged, false, "task-link-invalid")]
    [InlineData("removed", UserNotificationTypes.TaskComment, false, "task-discussion-no-longer-current")]
    [InlineData("source-only", UserNotificationTypes.TaskChanged, true, null)]
    [InlineData("closed", UserNotificationTypes.TaskAssigned, false, "task-assignment-no-longer-current")]
    [InlineData("different-link", UserNotificationTypes.TaskAssigned, false, "task-link-invalid")]
    [InlineData("home-with-fragment", UserNotificationTypes.TaskChanged, false, "task-link-invalid")]
    public async Task LegacyTaskNotificationsValidateTheKnownTaskBeforeSending(
        string state, string type, bool shouldSend, string? reason)
    {
        await using var fixture = await Fixture.CreateAsync();
        var task = await AddMaxTaskAsync(fixture);
        (await fixture.Db.RolePermissions.SingleAsync()).ViewScope = DataVisibilityScope.All;
        var key = type == UserNotificationTypes.TaskAssigned ? $"task:{task.Id}:assigned" : $"task:{task.Id}:changed:legacy";
        if (state == "unknown-task") key = "legacy-task-change";
        if (type == UserNotificationTypes.TaskComment)
        {
            var comment = new TaskJournalComment { TaskJournalItemId = task.Id, AuthorName = "Автор", Text = "Синтетический комментарий" };
            fixture.Db.TaskJournalComments.Add(comment);
            await fixture.Db.SaveChangesAsync();
            key = $"task:{task.Id}:comment:{comment.Id}";
        }
        if (state == "source-only")
        {
            key = "legacy-task-change";
            fixture.Db.UserNotifications.Add(new UserNotification
            {
                RecipientUserId = fixture.UserId, Type = type, EventKey = key, ObjectType = "task", ObjectId = task.Id,
            });
            await fixture.Db.SaveChangesAsync();
        }
        var url = state switch
        {
            "different-link" => $"https://crm.example.test/tasks/{task.Id + 1}",
            "home-with-fragment" => "https://crm.example.test/#other",
            _ => "https://crm.example.test/",
        };
        var queued = await fixture.Outbox.QueueAsync(TaskRequest(fixture, task, type) with
        {
            EventKey = key, ActionUrl = url, TaskId = null,
        }, default);
        if (state == "removed") task.AssigneeUserId = null;
        if (state == "closed") task.Status = "done";
        await fixture.Db.SaveChangesAsync();

        var api = new RecordingApiClient();
        await fixture.Processor(api, TaskFrontend).ProcessBatchAsync(default);

        Assert.Equal(shouldSend ? MaxOutboxStatuses.Sent : MaxOutboxStatuses.Cancelled, queued.Status);
        Assert.Equal(reason, queued.LastErrorCode);
        if (shouldSend)
            Assert.Equal($"https://crm.example.test/tasks/{task.Id}", Assert.Single(api.Messages).Url?.AbsoluteUri);
        else
            Assert.Empty(api.Messages);
    }

    [Theory]
    [InlineData(UserNotificationTypes.TaskAssigned)]
    [InlineData(UserNotificationTypes.TaskComment)]
    [InlineData(UserNotificationTypes.TaskCompleted)]
    [InlineData(UserNotificationTypes.TaskCancelled)]
    [InlineData(UserNotificationTypes.TaskScheduleConflict)]
    public async Task LegacyTaskNotificationWithoutATaskReferenceNeverReachesMax(string type)
    {
        await using var fixture = await Fixture.CreateAsync();
        await AddMaxTaskAsync(fixture);
        var request = fixture.Request() with
        {
            EventKey = "legacy-task-event",
            NotificationType = type,
            ActionUrl = "https://crm.example.test/",
        };
        var queued = await fixture.Outbox.QueueAsync(request, default);
        fixture.SetPayload(queued, MaxMessageTemplateCatalog.RenderNotification(type));
        await fixture.Db.SaveChangesAsync();

        var api = new RecordingApiClient();
        await fixture.Processor(api, TaskFrontend).ProcessBatchAsync(default);

        Assert.Empty(api.Messages);
        Assert.Equal(MaxOutboxStatuses.Cancelled, queued.Status);
        Assert.Equal("task-source-unresolved", queued.LastErrorCode);
    }

    [Theory]
    [InlineData("current", true)]
    [InlineData("legacy-link", true)]
    [InlineData("co-assignee", true)]
    [InlineData("closed-task", false)]
    [InlineData("closed-conflict", false)]
    [InlineData("shifted-task", false)]
    [InlineData("different-duration", false)]
    [InlineData("touching-boundaries", false)]
    [InlineData("other-conflict-only", false)]
    [InlineData("no-shared-assignee", false)]
    [InlineData("recipient-removed", false)]
    [InlineData("malformed-key", false)]
    [InlineData("late-closed", false)]
    [InlineData("late-unassigned", false)]
    [InlineData("late-deadline-changed", false)]
    [InlineData("late-duration-changed", false)]
    [InlineData("late-renamed", true)]
    public async Task ScheduleConflictDeliveryRechecksOriginalOverlapAndAudience(string scenario, bool shouldSend)
    {
        var change = scenario.StartsWith("late-", StringComparison.Ordinal)
            ? new ChangeTaskAfterDeliveryLease(scenario[5..], DeliveryChangeMoment.ScheduleCandidatesRead) : null;
        await using var fixture = await Fixture.CreateAsync(interceptor: change);
        var task = await AddMaxTaskAsync(fixture);
        (await fixture.Db.RolePermissions.SingleAsync()).ViewScope = DataVisibilityScope.All;
        var conflict = new TaskJournalItem
        {
            Title = "Другая задача",
            ObjectName = "Synthetic object",
            AssigneeUserId = fixture.UserId,
            Status = "new",
            DueAt = task.DueAt.AddMinutes(30),
            PlannedDurationMinutes = 60,
        };
        fixture.Db.TaskJournalItems.Add(conflict);
        await fixture.Db.SaveChangesAsync();

        var eventKey = FormattableString.Invariant(
            $"task:{task.Id}:schedule-conflict:{task.DueAt:yyyyMMddHHmm}:{task.PlannedDurationMinutes}:{conflict.Id}");
        var request = TaskRequest(fixture, task, UserNotificationTypes.TaskScheduleConflict) with
        {
            EventKey = scenario == "malformed-key" ? eventKey + "-invalid" : eventKey,
            TaskId = scenario == "legacy-link" ? null : task.Id,
            ActionUrl = scenario == "legacy-link" ? "https://crm.example.test/" : $"https://crm.example.test/tasks/{task.Id}",
        };
        var queued = await fixture.Outbox.QueueAsync(request, default);
        if (change is not null) change.TaskId = task.Id;

        switch (scenario)
        {
            case "co-assignee":
                conflict.AssigneeUserId = null;
                conflict.Participants.Add(new TaskJournalParticipant { Role = "assignee", UserId = fixture.UserId, DisplayName = "Исполнитель" });
                break;
            case "closed-task":
                task.Status = "done";
                break;
            case "closed-conflict":
                conflict.Status = "cancelled";
                break;
            case "shifted-task":
                task.DueAt = task.DueAt.AddMinutes(10);
                break;
            case "different-duration":
                task.PlannedDurationMinutes += 15;
                break;
            case "touching-boundaries":
                conflict.DueAt = task.DueAt.AddMinutes(task.PlannedDurationMinutes);
                break;
            case "other-conflict-only":
                conflict.Status = "done";
                fixture.Db.TaskJournalItems.Add(new TaskJournalItem
                {
                    Title = "Новое пересечение",
                    ObjectName = "Synthetic object",
                    Status = "new",
                    DueAt = conflict.DueAt,
                    AssigneeUserId = fixture.UserId,
                });
                break;
            case "no-shared-assignee":
                conflict.AssigneeUserId = null;
                break;
            case "recipient-removed":
                task.AssigneeUserId = null;
                task.AssigneeName = conflict.AssigneeName = "Другой исполнитель";
                break;
        }
        await fixture.Db.SaveChangesAsync();

        var api = new RecordingApiClient();
        await fixture.Processor(api, TaskFrontend).ProcessBatchAsync(default);

        Assert.Equal(shouldSend ? MaxOutboxStatuses.Sent : MaxOutboxStatuses.Cancelled, queued.Status);
        if (change is not null) Assert.True(change.Triggered);
        Assert.Equal(shouldSend ? null : "task-schedule-conflict-no-longer-current", queued.LastErrorCode);
        if (shouldSend)
        {
            var message = Assert.Single(api.Messages);
            Assert.Equal($"https://crm.example.test/tasks/{task.Id}", message.Url?.AbsoluteUri);
            var title = scenario == "late-renamed" ? "Актуальное название" : task.Title;
            Assert.Equal($"Задача: {title}\nКонфликт расписания\nhttps://crm.example.test/tasks/{task.Id}", message.Text);
        }
        else Assert.Empty(api.Messages);
    }

    [Theory]
    [InlineData("current", true)]
    [InlineData("observer", true)]
    [InlineData("reopened", false)]
    [InlineData("cancelled-again", false)]
    [InlineData("removed-recipient", false)]
    [InlineData("deleted-row", false)]
    [InlineData("legacy-cancellation", false)]
    [InlineData("deletion-event", false)]
    public async Task CancellationDeliveryRequiresTheOriginalTransitionAndCurrentParticipant(string scenario, bool shouldSend)
    {
        await using var fixture = await Fixture.CreateAsync();
        var task = await AddMaxTaskAsync(fixture);
        (await fixture.Db.RolePermissions.SingleAsync()).ViewScope = DataVisibilityScope.All;
        if (scenario == "observer")
        {
            task.AssigneeUserId = null;
            task.Participants.Add(new TaskJournalParticipant { UserId = fixture.UserId, Role = "observer", DisplayName = "Наблюдатель" });
        }
        task.Status = "cancelled";
        await fixture.Db.SaveChangesAsync();
        var originalToken = task.StatusTransitionToken;
        var eventKey = scenario switch
        {
            "legacy-cancellation" => $"task:{task.Id}:cancelled:отменена",
            "deletion-event" => $"task:{task.Id}:cancelled:удалена",
            _ => $"task:{task.Id}:cancelled:отменена:{originalToken}",
        };
        var message = await fixture.Outbox.QueueAsync(TaskRequest(fixture, task, UserNotificationTypes.TaskCancelled) with
        {
            TaskId = task.Id,
            EventKey = eventKey,
        }, default);

        if (scenario is "reopened" or "cancelled-again")
        {
            task.Status = "inProgress";
            await fixture.Db.SaveChangesAsync();
        }
        if (scenario == "cancelled-again") task.Status = "cancelled";
        if (scenario == "removed-recipient") task.AssigneeUserId = null;
        if (scenario == "deleted-row") fixture.Db.TaskJournalItems.Remove(task);
        await fixture.Db.SaveChangesAsync();
        if (scenario == "cancelled-again") Assert.NotEqual(originalToken, task.StatusTransitionToken);

        var api = new RecordingApiClient();
        await fixture.Processor(api, TaskFrontend).ProcessBatchAsync(default);
        Assert.Equal(shouldSend ? MaxOutboxStatuses.Sent : MaxOutboxStatuses.Cancelled, message.Status);
        Assert.Equal(shouldSend ? null : "task-cancellation-no-longer-current", message.LastErrorCode);
        if (shouldSend)
            Assert.Equal($"Задача: {task.Title}\nЗадача отменена\nhttps://crm.example.test/tasks/{task.Id}", Assert.Single(api.Messages).Text);
        else
            Assert.Empty(api.Messages);
    }

    [Theory]
    [InlineData("initial", "author", "new", true)]
    [InlineData("initial", "observer", "new", true)]
    [InlineData("initial", "unrelated", "new", false)]
    [InlineData("initial-former-assignee", "observer", "new", false)]
    [InlineData("initial-former-co-assignee", "author", "new", false)]
    [InlineData("initial-former-co-assignee", "co-assignee", "new", true)]
    [InlineData("initial-current-observer", "observer", "new", true)]
    [InlineData("reassigned", "author", "new", false)]
    [InlineData("reassigned", "observer", "new", false)]
    [InlineData("reassigned", "assignee", "new", true)]
    [InlineData("reassigned", "co-assignee", "new", true)]
    [InlineData("reassigned", "assignee", "done", false)]
    [InlineData("initial", "assignee", " CANCELLED ", false)]
    [InlineData("wrong-recipient-key", "assignee", "new", false)]
    [InlineData("invalid-timestamp", "assignee", "new", false)]
    public async Task TaskAssignmentNotification_RequiresCurrentRoleAndOpenTask(
        string assignment, string role, string status, bool shouldSend)
    {
        await using var fixture = await Fixture.CreateAsync();
        var task = await AddMaxTaskAsync(fixture);
        (await fixture.Db.RolePermissions.SingleAsync()).ViewScope = DataVisibilityScope.All;
        var initial = assignment.StartsWith("initial", StringComparison.Ordinal);
        var stamp = assignment == "invalid-timestamp" ? "20261314043000000" : "20261114043000000";
        var request = TaskRequest(fixture, task) with
        {
            EventKey = initial ? $"task:{task.Id}:assigned"
                : $"task:{task.Id}:reassigned-to:{(assignment == "wrong-recipient-key" ? fixture.UserId + 1 : fixture.UserId)}:{stamp}",
        };
        var metadata = assignment switch
        {
            "initial-former-assignee" => JsonSerializer.Serialize(new { assigneeUserId = fixture.UserId }),
            "initial-former-co-assignee" => JsonSerializer.Serialize(new { recipientWasAssignee = true }),
            "initial-current-observer" => JsonSerializer.Serialize(new { recipientWasAssignee = false }),
            _ => null,
        };
        if (metadata is not null)
        {
            fixture.Db.UserNotifications.Add(new UserNotification
            {
                RecipientUserId = fixture.UserId, Type = UserNotificationTypes.TaskAssigned,
                EventKey = request.EventKey!, ObjectType = "task", ObjectId = task.Id, TaskJournalItemId = task.Id,
                MetadataJson = metadata,
            });
            await fixture.Db.SaveChangesAsync();
        }
        var queued = await fixture.Outbox.QueueAsync(request, CancellationToken.None);
        task.Status = status;
        task.AssigneeUserId = role == "assignee" ? fixture.UserId : null;
        task.AuthorUserId = role == "author" ? fixture.UserId : null;
        if (role is "observer" or "co-assignee")
            task.Participants.Add(new TaskJournalParticipant
            {
                UserId = fixture.UserId,
                Role = role == "observer" ? "observer" : "assignee",
                DisplayName = "Сотрудник",
            });
        await fixture.Db.SaveChangesAsync();

        var api = new RecordingApiClient();
        await fixture.Processor(api, TaskFrontend).ProcessBatchAsync(CancellationToken.None);

        Assert.Equal(shouldSend ? 1 : 0, api.Messages.Count);
        Assert.Equal(shouldSend ? MaxOutboxStatuses.Sent : MaxOutboxStatuses.Cancelled, queued.Status);
        Assert.Equal(shouldSend ? null : "task-assignment-no-longer-current", queued.LastErrorCode);
        if (shouldSend)
        {
            var label = initial ? UserNotificationTypes.Find(UserNotificationTypes.TaskAssigned)!.Label
                : "Задача назначена вам";
            Assert.Equal($"Задача: {task.Title}\n{label}\nhttps://crm.example.test/tasks/{task.Id}", Assert.Single(api.Messages).Text);
        }
    }

    [Theory]
    [InlineData("same-recipient", true)]
    [InlineData("other-recipient", false)]
    [InlineData("other-task", false)]
    [InlineData("wrong-type", false)]
    [InlineData("malformed", false)]
    [InlineData("observer-notice", false)]
    [InlineData("removal-notice", false)]
    public async Task InitialAssignmentDoesNotRepeatASubsequentAssignmentToTheSameRecipient(string scenario, bool superseded)
    {
        await using var fixture = await Fixture.CreateAsync();
        var task = await AddMaxTaskAsync(fixture);
        (await fixture.Db.RolePermissions.SingleAsync()).ViewScope = DataVisibilityScope.All;
        var initialKey = $"task:{task.Id}:assigned";
        var recipientInKey = scenario == "other-recipient" ? fixture.UserId + 1 : fixture.UserId;
        var change = scenario switch
        {
            "observer-notice" => "observer",
            "removal-notice" => "from",
            _ => "to",
        };
        var stamp = scenario == "malformed" ? "20261314043100000" : "20261114043100000";
        var latestKey = $"task:{task.Id}:reassigned-{change}:{recipientInKey}:{stamp}";
        var type = change == "to" && scenario != "wrong-type" ? UserNotificationTypes.TaskAssigned : UserNotificationTypes.TaskChanged;
        fixture.Db.UserNotifications.AddRange(new UserNotification
        {
            RecipientUserId = fixture.UserId, Type = UserNotificationTypes.TaskAssigned, EventKey = initialKey,
            ObjectType = "task", ObjectId = task.Id, TaskJournalItemId = task.Id,
            MetadataJson = JsonSerializer.Serialize(new { recipientWasAssignee = true }),
        }, new UserNotification
        {
            RecipientUserId = fixture.UserId, Type = type, EventKey = latestKey, ObjectType = "task",
            ObjectId = scenario == "other-task" ? task.Id + 1 : task.Id, TaskJournalItemId = task.Id,
        });
        await fixture.Db.SaveChangesAsync();
        var request = TaskRequest(fixture, task) with { EventKey = initialKey, TaskId = task.Id };
        var initial = await fixture.Outbox.QueueAsync(request, default);
        var latest = superseded ? await fixture.Outbox.QueueAsync(request with { EventKey = latestKey }, default) : null;

        var api = new RecordingApiClient();
        await fixture.Processor(api, TaskFrontend).ProcessBatchAsync(default);

        var expectedLabel = superseded ? "Задача назначена вам" : UserNotificationTypes.Find(UserNotificationTypes.TaskAssigned)!.Label;
        Assert.Equal($"Задача: {task.Title}\n{expectedLabel}\nhttps://crm.example.test/tasks/{task.Id}", Assert.Single(api.Messages).Text);
        Assert.Equal(superseded ? MaxOutboxStatuses.Cancelled : MaxOutboxStatuses.Sent, initial.Status);
        Assert.Equal(superseded ? "task-reassignment-replaced" : null, initial.LastErrorCode);
        if (latest is not null) Assert.Equal(MaxOutboxStatuses.Sent, latest.Status);
    }

    [Theory]
    [InlineData(false, true)]
    [InlineData(true, true)]
    [InlineData(false, false)]
    public async Task ReassignmentDeliversOnlyTheLatestMatchingNotice(bool removal, bool matchingSource)
    {
        await using var fixture = await Fixture.CreateAsync();
        var task = await AddMaxTaskAsync(fixture);
        (await fixture.Db.RolePermissions.SingleAsync()).ViewScope = DataVisibilityScope.All;
        if (removal) task.AssigneeUserId = null;
        var type = removal ? UserNotificationTypes.TaskChanged : UserNotificationTypes.TaskAssigned;
        var prefix = $"task:{task.Id}:{(removal ? "reassigned-from" : "reassigned-to")}:{fixture.UserId}:";
        var firstKey = prefix + "20261114043000000";
        var latestKey = prefix + "20261114043100000";
        foreach (var key in new[] { firstKey, latestKey })
        {
            var sourceTaskId = matchingSource || key == firstKey ? task.Id : task.Id + 1;
            fixture.Db.UserNotifications.Add(new UserNotification
            {
                RecipientUserId = fixture.UserId,
                Type = type,
                EventKey = key,
                ObjectType = "task",
                ObjectId = sourceTaskId,
                TaskJournalItemId = task.Id,
            });
        }
        await fixture.Db.SaveChangesAsync();
        var request = TaskRequest(fixture, task, type) with { EventKey = firstKey, TaskId = task.Id };
        var earlier = await fixture.Outbox.QueueAsync(request, CancellationToken.None);
        var latest = matchingSource
            ? await fixture.Outbox.QueueAsync(request with { EventKey = latestKey }, CancellationToken.None)
            : null;

        var api = new RecordingApiClient();
        await fixture.Processor(api, TaskFrontend).ProcessBatchAsync(CancellationToken.None);

        Assert.Single(api.Messages);
        Assert.Equal(matchingSource ? MaxOutboxStatuses.Cancelled : MaxOutboxStatuses.Sent, earlier.Status);
        Assert.Equal(matchingSource ? "task-reassignment-replaced" : null, earlier.LastErrorCode);
        if (latest is not null) Assert.Equal(MaxOutboxStatuses.Sent, latest.Status);
    }

    [Theory]
    [InlineData("observer", true)]
    [InlineData("to", true)]
    [InlineData("from", true)]
    [InlineData("foreign-task", false)]
    [InlineData("wrong-recipient-key", false)]
    [InlineData("wrong-type", false)]
    [InlineData("malformed", false)]
    [InlineData("removed-observer", false)]
    [InlineData("closed", false)]
    [InlineData("wrong-original-recipient", false)]
    public async Task ObserverReassignmentSendsOnlyTheCurrentChangeToAParticipant(string newer, bool superseded)
    {
        await using var fixture = await Fixture.CreateAsync();
        var task = await AddMaxTaskAsync(fixture);
        (await fixture.Db.RolePermissions.SingleAsync()).ViewScope = DataVisibilityScope.All;
        task.AssigneeUserId = newer == "to" ? fixture.UserId : null;
        task.AuthorUserId = null;
        if (newer != "removed-observer")
            task.Participants.Add(new TaskJournalParticipant
            {
                UserId = fixture.UserId, Role = "observer", DisplayName = "Наблюдатель",
            });
        if (newer == "closed") task.Status = "done";

        var prefix = $"task:{task.Id}:reassigned-observer:{fixture.UserId}:";
        var firstKey = newer == "wrong-original-recipient"
            ? $"task:{task.Id}:reassigned-observer:{fixture.UserId + 1}:20261114043000000"
            : prefix + "20261114043000000";
        var newerType = newer is "to" or "wrong-type" ? UserNotificationTypes.TaskAssigned : UserNotificationTypes.TaskChanged;
        var newerKey = newer switch
        {
            "to" or "from" => $"task:{task.Id}:reassigned-{newer}:{fixture.UserId}:20261114043100000",
            "wrong-recipient-key" => $"task:{task.Id}:reassigned-observer:{fixture.UserId + 1}:20261114043100000",
            _ => prefix + (newer == "malformed" ? "20991301000000000" : "20261114043100000"),
        };

        fixture.Db.UserNotifications.Add(new UserNotification
        {
            RecipientUserId = fixture.UserId, Type = newerType, EventKey = newerKey,
            ObjectType = "task", ObjectId = newer == "foreign-task" ? task.Id + 1 : task.Id, TaskJournalItemId = task.Id,
        });
        if (superseded)
        {
            fixture.Db.UserNotifications.Add(new UserNotification
            {
                RecipientUserId = fixture.UserId, Type = UserNotificationTypes.TaskChanged, EventKey = prefix + "20991301000000000",
                ObjectType = "task", ObjectId = task.Id, TaskJournalItemId = task.Id,
            });
        }
        await fixture.Db.SaveChangesAsync();

        var request = TaskRequest(fixture, task, UserNotificationTypes.TaskChanged) with { EventKey = firstKey, TaskId = task.Id };
        var first = await fixture.Outbox.QueueAsync(request, CancellationToken.None);
        var current = superseded
            ? await fixture.Outbox.QueueAsync(request with { EventKey = newerKey, NotificationType = newerType }, CancellationToken.None)
            : null;

        var api = new RecordingApiClient();
        await fixture.Processor(api, TaskFrontend).ProcessBatchAsync(CancellationToken.None);

        if (newer is "removed-observer" or "closed" or "wrong-original-recipient")
        {
            Assert.Empty(api.Messages);
            Assert.Equal(MaxOutboxStatuses.Cancelled, first.Status);
            Assert.Equal("task-change-no-longer-current", first.LastErrorCode);
            return;
        }

        var label = newer switch { "to" => "Задача назначена вам", "from" => "Задача снята с вас", _ => "Изменён исполнитель задачи" };
        Assert.Equal($"Задача: {task.Title}\n{label}\nhttps://crm.example.test/tasks/{task.Id}", Assert.Single(api.Messages).Text);
        Assert.Equal(superseded ? MaxOutboxStatuses.Cancelled : MaxOutboxStatuses.Sent, first.Status);
        Assert.Equal(superseded ? "task-reassignment-replaced" : null, first.LastErrorCode);
        if (current is not null) Assert.Equal(MaxOutboxStatuses.Sent, current.Status);
    }

    [Theory]
    [InlineData("current-assignee", true)]
    [InlineData("changed-assignee", false)]
    [InlineData("still-unassigned", true)]
    [InlineData("assigned-since-queue", false)]
    [InlineData("legacy-metadata", true)]
    public async Task ObserverReassignmentChecksTheRecordedAssigneeWithoutWaitingForANewerNotice(string scenario, bool shouldSend)
    {
        await using var fixture = await Fixture.CreateAsync();
        var task = await AddMaxTaskAsync(fixture);
        var permissions = await fixture.Db.RolePermissions.SingleAsync();
        permissions.ViewScope = DataVisibilityScope.All;
        task.Participants.Add(new TaskJournalParticipant
        {
            UserId = fixture.UserId, Role = "observer", DisplayName = "Наблюдатель",
        });
        var assignee = new User
        {
            Email = "observer-reassignment-assignee@example.test", FullName = "Исполнитель", PasswordHash = "hash",
            RoleId = permissions.RoleId, IsActive = true, IsApproved = true,
        };
        fixture.Db.Users.Add(assignee);
        await fixture.Db.SaveChangesAsync();
        var originalAssigneeId = scenario is "still-unassigned" or "assigned-since-queue" ? (int?)null : assignee.Id;
        task.AssigneeUserId = originalAssigneeId;
        var key = $"task:{task.Id}:reassigned-observer:{fixture.UserId}:20261114043000000";
        fixture.Db.UserNotifications.Add(new UserNotification
        {
            RecipientUserId = fixture.UserId, Type = UserNotificationTypes.TaskChanged, EventKey = key,
            ObjectType = "task", ObjectId = task.Id, TaskJournalItemId = task.Id,
            MetadataJson = scenario == "legacy-metadata" ? "{}" : JsonSerializer.Serialize(new { assigneeUserId = originalAssigneeId }),
        });
        await fixture.Db.SaveChangesAsync();

        var message = await fixture.Outbox.QueueAsync(TaskRequest(fixture, task, UserNotificationTypes.TaskChanged) with
        {
            EventKey = key, TaskId = task.Id,
        }, default);

        if (scenario is "changed-assignee" or "legacy-metadata") task.AssigneeUserId = null;
        if (scenario == "assigned-since-queue") task.AssigneeUserId = assignee.Id;
        await fixture.Db.SaveChangesAsync();

        var api = new RecordingApiClient();
        await fixture.Processor(api, TaskFrontend).ProcessBatchAsync(default);

        Assert.Equal(shouldSend ? 1 : 0, api.Messages.Count);
        Assert.Equal(shouldSend ? MaxOutboxStatuses.Sent : MaxOutboxStatuses.Cancelled, message.Status);
        Assert.Equal(shouldSend ? null : "task-change-no-longer-current", message.LastErrorCode);
    }

    [Theory]
    [InlineData("permission")]
    [InlineData("participant")]
    [InlineData("active")]
    [InlineData("approval")]
    [InlineData("deleted")]
    [InlineData("sales")]
    public async Task TaskNotification_CancelsAfterAccessIsLost(string change)
    {
        await using var fixture = await Fixture.CreateAsync();
        var task = await AddMaxTaskAsync(fixture);
        var message = await fixture.Outbox.QueueAsync(TaskRequest(fixture, task), CancellationToken.None);
        var user = await fixture.Db.Users.SingleAsync();
        if (change == "permission") (await fixture.Db.RolePermissions.SingleAsync()).CanView = false;
        if (change == "participant") task.AssigneeUserId = null;
        if (change == "active") user.IsActive = false;
        if (change == "approval") user.IsApproved = false;
        if (change == "deleted") fixture.Db.TaskJournalItems.Remove(task);
        if (change == "sales") task.SalesRequestId = 900;
        await fixture.Db.SaveChangesAsync();
        var api = new RecordingApiClient();
        await fixture.Processor(api, TaskFrontend).ProcessBatchAsync(CancellationToken.None);
        Assert.Empty(api.Messages);
        Assert.Equal(MaxOutboxStatuses.Cancelled, message.Status);
    }

    [Theory]
    [InlineData("https://foreign.example.test/tasks/1")]
    [InlineData("https://crm.example.test:444/tasks/1")]
    [InlineData("https://actor@crm.example.test/tasks/1")]
    [InlineData("https://crm.example.test/tasks/1?export=1")]
    [InlineData("https://crm.example.test/tasks/1#private")]
    [InlineData("https://crm.example.test/tasks/01")]
    [InlineData("https://crm.example.test/tasks/-1")]
    [InlineData("https://crm.example.test/tasks/2147483648")]
    [InlineData("https://crm.example.test/tasks/1/files")]
    public async Task TaskNotification_RejectsNoncanonicalTaskLinks(string url)
    {
        await using var fixture = await Fixture.CreateAsync();
        var task = await AddMaxTaskAsync(fixture);
        var message = await fixture.Outbox.QueueAsync(TaskRequest(fixture, task) with { ActionUrl = url }, CancellationToken.None);
        var api = new RecordingApiClient();
        await fixture.Processor(api, TaskFrontend).ProcessBatchAsync(CancellationToken.None);
        Assert.Empty(api.Messages);
        Assert.Equal("task-link-invalid", message.LastErrorCode);
    }

    [Theory]
    [InlineData("optout")]
    [InlineData("unlink")]
    [InlineData("permission")]
    [InlineData("participant")]
    public async Task TaskNotification_RechecksSecurityAfterEarlierMessageInSameBatch(string revoke)
    {
        await using var fixture = await Fixture.CreateAsync();
        var task = await AddMaxTaskAsync(fixture);
        await fixture.Outbox.QueueAsync(TaskRequest(fixture, task) with { EventKey = "task:first" }, CancellationToken.None);
        var second = await fixture.Outbox.QueueAsync(TaskRequest(fixture, task) with { EventKey = "task:second" }, CancellationToken.None);
        var api = new CallbackMaxApi(async () =>
        {
            if (revoke == "optout") fixture.Db.UserSettings.Add(new UserSetting
            {
                UserId = fixture.UserId,
                Key = UserNotificationPreferenceSettings.SettingKey,
                Value = UserNotificationPreferenceSettings.Serialize(new UserNotificationPreferenceSnapshot(
                    [UserNotificationTypes.TaskAssigned], new Dictionary<string, IReadOnlyList<string>>())),
            });
            if (revoke == "unlink") (await fixture.Db.MaxRecipientLinks.SingleAsync()).Status = MaxRecipientLinkStatuses.OptedOut;
            if (revoke == "permission") (await fixture.Db.RolePermissions.SingleAsync()).CanView = false;
            if (revoke == "participant") task.AssigneeUserId = null;
            await fixture.Db.SaveChangesAsync();
        });
        await fixture.Processor(api, TaskFrontend).ProcessBatchAsync(CancellationToken.None);
        Assert.Equal(1, api.Calls);
        Assert.Equal(MaxOutboxStatuses.Cancelled, second.Status);
    }

    [Fact]
    public async Task TaskNotification_FormatsOneLineTitleWithoutBreakingEmojiOrCopyingBody()
    {
        await using var fixture = await Fixture.CreateAsync();
        var task = await AddMaxTaskAsync(fixture, "  Договор\r\n\tготов\u202E " + string.Concat(Enumerable.Repeat("👩‍💻", 170)));
        await fixture.Outbox.QueueAsync(TaskRequest(fixture, task), CancellationToken.None);
        var api = new RecordingApiClient();
        await fixture.Processor(api, TaskFrontend).ProcessBatchAsync(CancellationToken.None);
        var text = Assert.Single(api.Messages).Text;
        var lines = text.Split('\n');
        Assert.Equal(3, lines.Length);
        Assert.StartsWith("Задача: Договор готов 👩‍💻", lines[0]);
        Assert.EndsWith("👩‍💻…", lines[0]);
        Assert.DoesNotContain('\u202E', text);
        Assert.DoesNotContain('\r', text);
        Assert.DoesNotContain("PRIVATE", text);
        Assert.True(text.Length < MaxApiClient.MaxTextLength);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task TaskNotification_DeferredRetryStillChecksAccess(bool retry)
    {
        await using var fixture = await Fixture.CreateAsync();
        var task = await AddMaxTaskAsync(fixture);
        if (!retry) await fixture.ConfigureLimitsAsync(quietHoursEnabled: true, dailyLimit: 20);
        var queued = await fixture.Outbox.QueueAsync(TaskRequest(fixture, task), CancellationToken.None);
        if (retry) await fixture.Processor(new RecordingApiClient(transientFailure: true), TaskFrontend).ProcessBatchAsync(CancellationToken.None);
        fixture.MoveTimeTo(new DateTimeOffset(queued.NextAttemptAt, TimeSpan.Zero));
        task.AssigneeUserId = null;
        await fixture.Db.SaveChangesAsync();
        var api = new RecordingApiClient();
        await fixture.Processor(api, TaskFrontend).ProcessBatchAsync(CancellationToken.None);
        Assert.Empty(api.Messages);
        Assert.Equal(MaxOutboxStatuses.Cancelled, queued.Status);
    }

    private sealed class CallbackMaxApi(Func<Task> afterFirstSend) : IMaxApiClient
    {
        public int Calls { get; private set; }
        public Task<MaxApiResult> CheckHealthAsync(string botToken, CancellationToken cancellationToken = default) => Task.FromResult(new MaxApiResult(true));
        public Task<MaxUploadSlotResult> CreateUploadSlotAsync(string mediaType, string botToken, CancellationToken cancellationToken = default) => Task.FromResult(new MaxUploadSlotResult(false));
        public async Task<MaxApiResult> SendTextAsync(long userId, string text, string botToken, string? actionText = null, Uri? actionUrl = null, CancellationToken cancellationToken = default)
        {
            Calls++;
            if (Calls == 1) await afterFirstSend();
            return new MaxApiResult(true, "synthetic");
        }
    }
}
