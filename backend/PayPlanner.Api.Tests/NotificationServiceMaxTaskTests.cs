using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services.Notifications;
using Xunit;

namespace PayPlanner.Api.Tests;

public partial class NotificationServiceTests
{
    [Theory]
    [InlineData(null, true, true, false, false)]
    [InlineData("""{"disabledChannels":{"taskApproved":["webPush"]}}""", true, false, false, false)]
    [InlineData("""{"disabledChannels":{"taskCompleted":["max"]}}""", false, false, true, false)]
    [InlineData("""{"disabledChannels":{"taskCompleted":["max","forcedModal"]}}""", false, false, true, true)]
    [InlineData("""{"disabledChannels":{"taskCompleted":["max","forcedModal","toast"]}}""", false, false, false, false)]
    [InlineData("""{"disabledChannels":{"taskCompleted":["inApp","max"]}}""", false, false, false, false)]
    [InlineData("""{"disabledTypes":["taskCompleted"]}""", false, false, false, false)]
    public async Task FinalApproval_CombinesCompletionForAuthorWhenChannelsAllow(
        string? preferences, bool combined, bool completionPush, bool suppressApprovalPopup, bool completionToast)
    {
        await using var db = await CreateContextAsync();
        var (task, author, assignee, observer) = await CreateTaskWithObserverAsync(db, "final-approval");
        (await db.Roles.SingleAsync(item => item.Id == author.RoleId)).Name = "admin";
        await db.SaveChangesAsync();
        var reviewer = await CreateUserAsync(db, "final-reviewer@fixture.local");
        if (preferences is not null)
        {
            db.UserSettings.Add(new UserSetting
            {
                UserId = author.Id,
                Key = UserNotificationPreferenceSettings.SettingKey,
                Value = preferences,
            });
        }
        var approver = new TaskJournalParticipant
        {
            UserId = reviewer.Id, DisplayName = "Согласующий", Role = "approver",
            ApprovalStatus = "approved", Resolution = "Принято с замечанием",
        };
        task.Participants.Add(approver);
        task.Status = "done";
        task.Result = "Договор проверен";
        var completion = new TaskStatusNotificationOutbox
        {
            TaskJournalItemId = task.Id, EventKey = $"task:{task.Id}:status:{Guid.NewGuid():N}",
            StatusTransitionToken = task.StatusTransitionToken,
            EventType = "completion", ApprovalParticipant = approver, ActorUserId = reviewer.Id,
            ActorName = reviewer.FullName, CreatedAt = DateTime.UtcNow,
        };
        db.TaskStatusNotificationOutboxes.Add(completion);
        db.MaxRecipientLinks.Add(new MaxRecipientLink
        {
            UserId = author.Id, MaxUserId = 7001, Status = MaxRecipientLinkStatuses.Verified,
            LinkTokenHash = Guid.NewGuid().ToString("N"), VerifiedAt = DateTime.UtcNow,
        });
        await db.SaveChangesAsync();
        var max = new RecordingMaxOutboxService();
        var push = new RecordingWebPushNotificationService();
        var realtime = new RecordingRealtimeNotificationPublisher();
        var service = CreateService(db, new RecordingEmailService(), new RecordingTelegramService(), realtime, push,
            maxService: new ReadyMaxNotificationService(), maxOutboxService: max,
            configurationValues: new Dictionary<string, string?> { ["App:FrontendUrl"] = "https://crm.example.test/" });

        await service.NotifyTaskApprovalDecisionAsync(task, approver, "approved", reviewer.FullName, reviewer.Id,
            approver.Resolution, hasCompletionEvent: true);
        await service.NotifyCompletionForEventAsync(task, completion.EventKey);

        var rows = await db.UserNotifications.AsNoTracking().OrderBy(item => item.RecipientUserId).ToListAsync();
        foreach (var userId in new[] { assignee.Id, observer.Id })
        {
            var approval = Assert.Single(rows, item => item.RecipientUserId == userId);
            Assert.Equal(UserNotificationTypes.TaskApproved, approval.Type);
            using var metadata = JsonDocument.Parse(approval.MetadataJson);
            Assert.False(metadata.RootElement.GetProperty("suppressApprovalPopup").GetBoolean());
        }
        var authorRows = rows.Where(item => item.RecipientUserId == author.Id).ToArray();
        Assert.Equal(combined ? 0 : 1, authorRows.Count(item => item.Type == UserNotificationTypes.TaskApproved));
        if (combined)
        {
            var only = Assert.Single(authorRows);
            Assert.Equal(completion.EventKey, only.EventKey);
            Assert.Contains("Договор проверен", only.BodyPreview, StringComparison.Ordinal);
            Assert.Contains("Принято с замечанием", only.BodyPreview, StringComparison.Ordinal);
        }
        else
        {
            var approval = Assert.Single(authorRows, item => item.Type == UserNotificationTypes.TaskApproved);
            using var metadata = JsonDocument.Parse(approval.MetadataJson);
            Assert.Equal(suppressApprovalPopup, metadata.RootElement.GetProperty("suppressApprovalPopup").GetBoolean());
            var approvalIndex = realtime.Notifications.FindIndex(item => item.Id == approval.Id);
            Assert.True(approvalIndex >= 0);
            Assert.Equal(!suppressApprovalPopup, realtime.ToastEnabledValues[approvalIndex]);
        }
        var completionToasts = realtime.Notifications.Zip(realtime.ToastEnabledValues)
            .Count(delivery => delivery.First.RecipientUserId == author.Id
                && delivery.First.Type == UserNotificationTypes.TaskCompleted && delivery.Second);
        Assert.Equal(completionToast ? 1 : 0, completionToasts);
        var maxRequest = Assert.Single(max.Requests, item => item.RecipientUserId == author.Id);
        Assert.Equal(combined ? UserNotificationTypes.TaskCompleted : UserNotificationTypes.TaskApproved, maxRequest.NotificationType);
        Assert.Equal(completionPush ? 1 : 0, push.Notifications.Count(item => item.RecipientUserId == author.Id
            && item.Type == UserNotificationTypes.TaskCompleted));
        Assert.Equal(combined ? 0 : 1, push.Notifications.Count(item => item.RecipientUserId == author.Id
            && item.Type == UserNotificationTypes.TaskApproved));
    }

    [Theory]
    [InlineData("current", true)]
    [InlineData("different-link", false)]
    [InlineData("different-event", false)]
    public async Task NotifyAsync_OnlyQueuesMaxWithAConsistentTaskLink(string scenario, bool shouldQueue)
    {
        await using var db = await CreateContextAsync();
        var user = await CreateUserAsync(db, "max-task@fixture.local");
        var id = await CreateProtectedNotificationObjectAsync(db, "task", user);
        var otherTaskId = await CreateProtectedNotificationObjectAsync(db, "task", user);
        var linkedTaskId = scenario == "different-link" ? otherTaskId : id;
        var eventKey = $"task:{(scenario == "different-event" ? otherTaskId : id)}:assigned";
        var max = new RecordingMaxOutboxService();
        var service = CreateService(db, new RecordingEmailService(), new RecordingTelegramService(),
            maxService: new ReadyMaxNotificationService(), maxOutboxService: max,
            configurationValues: new Dictionary<string, string?> { ["App:FrontendUrl"] = "https://crm.example.test/" });
        var envelope = new NotificationEventEnvelope(user.Id, UserNotificationTypes.TaskAssigned, eventKey,
            "https://foreign.example/SECRET", "PRIVATE comment", "task", id, linkedTaskId);
        Assert.True(await service.NotifyAsync(envelope));
        if (shouldQueue)
        {
            var queued = Assert.Single(max.Requests);
            Assert.Empty(queued.Text);
            Assert.Equal($"https://crm.example.test/tasks/{id}", queued.ActionUrl);
            Assert.Equal("Открыть задачу", queued.ActionText);
            Assert.Equal(id, queued.TaskId);
        }
        else Assert.Empty(max.Requests);
        Assert.Single(await db.UserNotifications.ToListAsync());
    }

    [Fact]
    public async Task TaskCancellationCreatesOneMaxEventPerRecipientAndTransition()
    {
        await using var db = await CreateContextAsync();
        var (task, author, assignee, observer) = await CreateTaskWithObserverAsync(db, "max-task-cancel");
        (await db.Roles.SingleAsync(item => item.Id == author.RoleId)).Name = "admin";
        task.Status = "cancelled";
        await db.SaveChangesAsync();
        var firstToken = task.StatusTransitionToken;
        var max = new RecordingMaxOutboxService();
        var service = CreateService(db, new RecordingEmailService(), new RecordingTelegramService(),
            maxService: new ReadyMaxNotificationService(), maxOutboxService: max,
            configurationValues: new Dictionary<string, string?> { ["App:FrontendUrl"] = "https://crm.example.test/" });

        await service.NotifyTaskCancelledAsync(task, author.FullName, author.Id, "Отменена");
        await service.NotifyTaskCancelledAsync(task, author.FullName, author.Id, "Отменена");
        Assert.Equal(2, max.Requests.Count);
        Assert.All(max.Requests, request => Assert.Equal($"task:{task.Id}:cancelled:отменена:{firstToken}", request.EventKey));

        task.Status = "inProgress";
        await db.SaveChangesAsync();
        task.Status = "cancelled";
        await db.SaveChangesAsync();
        Assert.NotEqual(firstToken, task.StatusTransitionToken);
        await service.NotifyTaskCancelledAsync(task, author.FullName, author.Id, "Отменена");

        Assert.Equal(4, max.Requests.Count);
        Assert.All(max.Requests.Skip(2), request =>
        {
            Assert.Equal($"task:{task.Id}:cancelled:отменена:{task.StatusTransitionToken}", request.EventKey);
            Assert.Equal(UserNotificationTypes.TaskCancelled, request.NotificationType);
            Assert.Equal(task.Id, request.TaskId);
        });
        Assert.Equal(new int?[] { assignee.Id, observer.Id }.OrderBy(id => id),
            max.Requests.Skip(2).Select(request => request.RecipientUserId).OrderBy(id => id));
    }
}
