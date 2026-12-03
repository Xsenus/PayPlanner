using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Controllers;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services.Notifications;
using Xunit;

namespace PayPlanner.Api.Tests;

public partial class NotificationInboxControllerTests
{
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task MenuSummaryCountsDistinctVisibleTaskAssignmentsAndOpeningOnlyMarksThoseNotifications(bool postgreSql)
    {
        await using var templates = new CurrentModelDatabaseTemplates();
        await using var lease = postgreSql ? await templates.PostgreSql.CreateDatabaseAsync("pp_menu_unread_") : null;
        await using var db = postgreSql
            ? new PostgreSqlPaymentContext(new DbContextOptionsBuilder<PostgreSqlPaymentContext>()
                .UseNpgsql(lease!.ConnectionString).Options)
            : await CreateContextAsync();
        var user = await CreateUserAsync(db, "menu-reader@example.local");
        var other = await CreateUserAsync(db, "menu-other@example.local");
        db.RolePermissions.Add(new RolePermission
        {
            RoleId = user.RoleId,
            Section = RolePermissionCatalog.Tasks,
            CanView = true,
            ViewScope = DataVisibilityScope.Own,
        });
        var visible = CreateTask(user.Id, "Видимая задача");
        var hidden = CreateTask(other.Id, "Чужая задача");
        var snoozed = CreateTask(user.Id, "Отложенная задача");
        db.TaskJournalItems.AddRange(visible, hidden, snoozed);
        await db.SaveChangesAsync();
        var primary = CreateNotification(user.Id, "menu-first", UserNotificationTypes.TaskAssigned);
        primary.TaskJournalItemId = visible.Id;
        var duplicate = CreateNotification(user.Id, "menu-dupe", UserNotificationTypes.TaskAssigned);
        duplicate.ObjectType = "task";
        duplicate.ObjectId = visible.Id;
        var invisible = CreateNotification(user.Id, "menu-hidden", UserNotificationTypes.TaskAssigned);
        invisible.TaskJournalItemId = hidden.Id;
        var anotherUser = CreateNotification(other.Id, "menu-other", UserNotificationTypes.TaskAssigned);
        anotherUser.TaskJournalItemId = visible.Id;
        var anotherType = CreateNotification(user.Id, "menu-changed", UserNotificationTypes.TaskChanged);
        anotherType.TaskJournalItemId = visible.Id;
        var sleeping = CreateNotification(user.Id, "menu-snoozed", UserNotificationTypes.TaskAssigned);
        sleeping.TaskJournalItemId = snoozed.Id;
        sleeping.SnoozedUntil = DateTime.SpecifyKind(DateTime.UtcNow.AddHours(3), DateTimeKind.Unspecified);
        db.UserNotifications.AddRange(primary, duplicate, invisible, anotherUser, anotherType, sleeping);
        await db.SaveChangesAsync();

        var controller = CreateController(db, user.Id);
        var summary = await MenuSummary(controller);
        Assert.Equal(new MenuUnreadSummaryDto(3, 1, 0), summary);
        var originalCount = Assert.IsType<int>(Assert.IsType<OkObjectResult>((await controller.GetUnreadCount(default)).Result).Value);
        Assert.Equal(originalCount, summary.Notifications);
        Assert.Equal(0, await MarkAssignment(controller, hidden.Id));
        Assert.Equal(2, await MarkAssignment(controller, visible.Id));
        Assert.Equal(0, await MarkAssignment(controller, visible.Id));
        Assert.Equal(new MenuUnreadSummaryDto(1, 0, 0), await MenuSummary(controller));
        var stillUnread = await db.UserNotifications.AsNoTracking().Where(item => !item.IsRead).Select(item => item.Id).ToListAsync();
        Assert.Equal(new[] { invisible.Id, anotherUser.Id, anotherType.Id, sleeping.Id }.Order(), stillUnread.Order());
    }

    [Fact]
    public async Task MenuSummaryUsesTheSameVisibleUnreadChatScopeAndExcludesPersonalArchive()
    {
        await using var db = await CreateContextAsync();
        var user = await CreateUserAsync(db, "menu-chat-viewer@example.local");
        var other = await CreateUserAsync(db, "menu-chat-author@example.local");
        var inactive = await CreateUserAsync(db, "menu-chat-revoked@example.local");
        var foreignTask = CreateTask(other.Id, "Недоступная задача");
        db.TaskJournalItems.Add(foreignTask);

        InternalChatThread Thread(string name, bool isArchived = false, bool isHidden = false, bool staleTaskMembership = false)
        {
            var thread = new InternalChatThread
            {
                Name = name,
                Kind = staleTaskMembership ? InternalChatThreadKinds.Task : InternalChatThreadKinds.Channel,
                TaskJournalItem = staleTaskMembership ? foreignTask : null,
            };
            thread.Members.Add(new InternalChatMember { UserId = user.Id, IsArchived = isArchived, HiddenAfterMessageId = isHidden ? int.MaxValue : null });
            thread.Messages.Add(new InternalChatMessage { AuthorUserId = other.Id, Text = "Доступность сообщения" });
            return thread;
        }
        var visible = Thread("Рабочий чат");
        visible.Messages.Add(new InternalChatMessage { AuthorUserId = user.Id, Text = "Своё сообщение" });
        visible.Messages.Add(new InternalChatMessage { AuthorUserId = other.Id, Text = "Удалённое сообщение", DeletedAt = DateTime.UtcNow });
        var inactiveMembership = new InternalChatMember { UserId = inactive.Id, Thread = visible };
        db.InternalChatMembers.Add(inactiveMembership);
        inactive.IsActive = false;
        db.InternalChatThreads.AddRange(visible, Thread("Архив", isArchived: true),
            Thread("Скрытый чат", isHidden: true), Thread("Бывшая задача", staleTaskMembership: true));
        await db.SaveChangesAsync();

        Assert.Equal(1, (await MenuSummary(CreateController(db, user.Id))).UnreadMessages);
        Assert.Equal(0, (await MenuSummary(CreateController(db, other.Id))).UnreadMessages);
        Assert.Equal(0, (await MenuSummary(CreateController(db, inactive.Id))).UnreadMessages);

        var membership = Assert.Single(visible.Members, member => member.UserId == user.Id);
        membership.HistoryHiddenThroughMessageId = visible.Messages.Where(item => item.AuthorUserId == other.Id).Max(item => item.Id);
        await db.SaveChangesAsync();
        Assert.Equal(0, (await MenuSummary(CreateController(db, user.Id))).UnreadMessages);
    }

    private static async Task<MenuUnreadSummaryDto> MenuSummary(NotificationInboxController controller)
        => Assert.IsType<MenuUnreadSummaryDto>(Assert.IsType<OkObjectResult>((await controller.GetUnreadSummary(default)).Result).Value);

    private static async Task<int> MarkAssignment(NotificationInboxController controller, int taskId)
        => Assert.IsType<UserNotificationBulkActionResultDto>(
            Assert.IsType<OkObjectResult>((await controller.MarkTaskAssignmentRead(taskId, default)).Result).Value).UpdatedCount;
}
