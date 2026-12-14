using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services.Notifications;
using PayPlanner.Api.Services.Security;
using Xunit;

namespace PayPlanner.Api.Tests;

public partial class NotificationInboxControllerTests
{
    [Theory]
    [InlineData(false, "newDevice")]
    [InlineData(true, "switch")]
    public async Task InboxShowsOnlyPersonalSecurityAlertsWithoutLinkedTargets(bool canViewOwnTasks, string kind)
    {
        await using var db = await CreateContextAsync();
        var user = await CreateUserAsync(db, "alert-reader@example.test");
        var other = await CreateUserAsync(db, "alert-other@example.test");
        await SetNotesPermissionAsync(db, user, canView: false);
        db.RolePermissions.Add(new RolePermission
        {
            RoleId = user.RoleId,
            Section = RolePermissionCatalog.Tasks,
            CanView = canViewOwnTasks,
            ViewScope = DataVisibilityScope.Own,
        });
        var task = CreateTask(user.Id, "Собственная задача");
        db.TaskJournalItems.Add(task);
        await db.SaveChangesAsync();

        foreach (var recipient in new[] { user, other })
        {
            var securityEvent = new SecurityEvent
            {
                UserId = recipient.Id,
                Kind = kind,
                DeviceId = "test-device",
                At = DateTime.UtcNow,
            };
            await SecurityAlerts.QueueAsync(db, securityEvent, new SecurityPreference { UserId = recipient.Id },
                new SecurityPolicy { AlertAdmins = false }, default);
        }
        await db.SaveChangesAsync();
        var own = await db.UserNotifications.SingleAsync(item => item.RecipientUserId == user.Id);
        var foreign = await db.UserNotifications.SingleAsync(item => item.RecipientUserId == other.Id);

        UserNotification SystemNotice()
        {
            var key = $"security:{new string('A', 64)}:{Guid.NewGuid():N}";
            var notice = CreateNotification(user.Id, key, UserNotificationTypes.SystemAdminWarning);
            notice.ObjectType = "system";
            return notice;
        }

        var regular = SystemNotice();
        regular.EventKey = "calendar:sync-error";
        var invalidKey = SystemNotice();
        invalidKey.EventKey = $"security:{new string('Z', 64)}:{Guid.NewGuid():N}";
        var wrongType = SystemNotice();
        wrongType.Type = UserNotificationTypes.TaskChanged;
        var wrongTarget = SystemNotice();
        wrongTarget.ObjectType = string.Empty;
        var withObject = SystemNotice();
        withObject.ObjectId = task.Id;
        var withTask = SystemNotice();
        withTask.TaskJournalItemId = task.Id;
        var observer = SystemNotice();
        observer.ObserverTaskId = task.Id;
        db.UserNotifications.AddRange(regular, invalidKey, wrongType, wrongTarget, withObject, withTask, observer);
        await db.SaveChangesAsync();

        var controller = CreateController(db, user.Id);
        var result = await controller.GetNotifications("active", null, null);
        var page = Assert.IsType<PagedResponse<UserNotificationDto>>(Assert.IsType<OkObjectResult>(result.Result).Value);
        Assert.Equal(own.Id, Assert.Single(page.Items).Id);
        var unread = await controller.GetUnreadCount(default);
        Assert.Equal(1, Assert.IsType<int>(Assert.IsType<OkObjectResult>(unread.Result).Value));
        Assert.Equal(new MenuUnreadSummaryDto(1, 0, 0), await MenuSummary(controller));
        Assert.IsType<NotFoundResult>((await controller.MarkRead(foreign.Id, default)).Result);
        Assert.IsType<NotFoundResult>((await controller.MarkRead(withTask.Id, default)).Result);
        var read = await controller.MarkRead(own.Id, default);
        Assert.True(Assert.IsType<UserNotificationDto>(Assert.IsType<OkObjectResult>(read.Result).Value).IsRead);
        Assert.Equal(0, (await MenuSummary(controller)).Notifications);

        var archive = await controller.ArchiveSelected(new BulkIdsRequest
        {
            Ids = await db.UserNotifications.Select(item => item.Id).ToListAsync(),
        }, default);
        var updated = Assert.IsType<UserNotificationBulkActionResultDto>(Assert.IsType<OkObjectResult>(archive.Result).Value);
        Assert.Equal(1, updated.UpdatedCount);
        Assert.Equal(own.Id, await db.UserNotifications.Where(item => item.IsArchived).Select(item => item.Id).SingleAsync());
    }
}
