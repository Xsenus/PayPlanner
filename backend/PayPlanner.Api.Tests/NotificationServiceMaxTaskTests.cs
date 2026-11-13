using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services.Notifications;
using Xunit;

namespace PayPlanner.Api.Tests;

public partial class NotificationServiceTests
{
    [Theory]
    [InlineData(null, true, true)]
    [InlineData("""{"disabledChannels":{"taskApproved":["webPush"]}}""", true, false)]
    [InlineData("""{"disabledChannels":{"taskCompleted":["max"]}}""", false, false)]
    [InlineData("""{"disabledTypes":["taskCompleted"]}""", false, false)]
    public async Task FinalApproval_CombinesCompletionForAuthorWhenChannelsAllow(string? preferences, bool combined, bool completionPush)
    {
        await using var db = await CreateContextAsync();
        var (task, author, assignee, observer) = await CreateTaskWithObserverAsync(db, "final-approval");
        var reviewer = await CreateUserAsync(db, "final-reviewer@fixture.local");
        (await db.Roles.SingleAsync(item => item.Id == author.RoleId)).Name = "admin";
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
        var service = CreateService(db, new RecordingEmailService(), new RecordingTelegramService(), webPushNotificationService: push,
            maxService: new ReadyMaxNotificationService(), maxOutboxService: max,
            configurationValues: new Dictionary<string, string?> { ["App:FrontendUrl"] = "https://crm.example.test/" });

        await service.NotifyTaskApprovalDecisionAsync(task, approver, "approved", reviewer.FullName, reviewer.Id,
            approver.Resolution, hasCompletionEvent: true);
        await service.NotifyCompletionForEventAsync(task, completion.EventKey);

        var rows = await db.UserNotifications.AsNoTracking().OrderBy(item => item.RecipientUserId).ToListAsync();
        foreach (var userId in new[] { assignee.Id, observer.Id })
            Assert.Equal(UserNotificationTypes.TaskApproved, Assert.Single(rows, item => item.RecipientUserId == userId).Type);
        var authorRows = rows.Where(item => item.RecipientUserId == author.Id).ToArray();
        Assert.Equal(combined ? 0 : 1, authorRows.Count(item => item.Type == UserNotificationTypes.TaskApproved));
        if (combined)
        {
            var only = Assert.Single(authorRows);
            Assert.Equal(completion.EventKey, only.EventKey);
            Assert.Contains("Договор проверен", only.BodyPreview, StringComparison.Ordinal);
            Assert.Contains("Принято с замечанием", only.BodyPreview, StringComparison.Ordinal);
        }
        var maxRequest = Assert.Single(max.Requests, item => item.RecipientUserId == author.Id);
        Assert.Equal(combined ? UserNotificationTypes.TaskCompleted : UserNotificationTypes.TaskApproved, maxRequest.NotificationType);
        Assert.Equal(completionPush ? 1 : 0, push.Notifications.Count(item => item.RecipientUserId == author.Id
            && item.Type == UserNotificationTypes.TaskCompleted));
        Assert.Equal(combined ? 0 : 1, push.Notifications.Count(item => item.RecipientUserId == author.Id
            && item.Type == UserNotificationTypes.TaskApproved));
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task NotifyAsync_TaskMaxLinkComesFromObjectAndNeverFromUserText(bool hasConsistentTaskId)
    {
        await using var db = await CreateContextAsync();
        var user = await CreateUserAsync(db, "max-task@fixture.local");
        var id = await CreateProtectedNotificationObjectAsync(db, "task", user);
        var linkedTaskId = hasConsistentTaskId ? id : await CreateProtectedNotificationObjectAsync(db, "task", user);
        var max = new RecordingMaxOutboxService();
        var service = CreateService(db, new RecordingEmailService(), new RecordingTelegramService(),
            maxService: new ReadyMaxNotificationService(), maxOutboxService: max,
            configurationValues: new Dictionary<string, string?> { ["App:FrontendUrl"] = "https://crm.example.test/" });
        var envelope = new NotificationEventEnvelope(user.Id, UserNotificationTypes.TaskAssigned, "max:task:1",
            "https://foreign.example/SECRET", "PRIVATE comment", "task", id, linkedTaskId);
        Assert.True(await service.NotifyAsync(envelope));
        var queued = Assert.Single(max.Requests);
        Assert.Empty(queued.Text);
        Assert.Equal(hasConsistentTaskId ? $"https://crm.example.test/tasks/{id}" : "https://crm.example.test/", queued.ActionUrl);
        Assert.Equal(hasConsistentTaskId ? "Открыть задачу" : "Открыть CRM", queued.ActionText);
        Assert.Equal(hasConsistentTaskId ? id : (int?)null, queued.TaskId);
        Assert.Single(await db.UserNotifications.ToListAsync());
    }
}
