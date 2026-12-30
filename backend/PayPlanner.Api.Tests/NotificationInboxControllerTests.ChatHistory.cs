using System.Reflection;
using System.Text.Json;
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
    private sealed record InboxChat(int ThreadId, int ReaderId, int AuthorId, int ColleagueId);

    private class NoHistoryDelivery : DispatchProxy
    {
        protected override object? Invoke(MethodInfo? method, object?[]? args)
            => throw new InvalidOperationException("Changing history must not send notifications.");
    }

    private static async Task<InboxChat> CreateInboxChatAsync(PaymentContext db, bool admin = false, bool direct = false)
    {
        var reader = await CreateUserAsync(db, "history-reader@example.test");
        var author = await CreateUserAsync(db, "history-author@example.test");
        var colleague = await CreateUserAsync(db, "history-colleague@example.test");
        reader.IsEmployee = author.IsEmployee = colleague.IsEmployee = true;
        if (admin) (await db.Roles.SingleAsync(role => role.Id == reader.RoleId)).Name = "admin";
        foreach (var user in new[] { reader, colleague })
        {
            db.RolePermissions.Add(new RolePermission
            {
                RoleId = user.RoleId,
                Section = RolePermissionCatalog.Tasks,
                CanView = true,
                ViewScope = DataVisibilityScope.Own,
            });
        }
        var thread = new InternalChatThread
        {
            Name = "Личные границы истории",
            Kind = direct ? InternalChatThreadKinds.Direct : InternalChatThreadKinds.Channel,
            DirectKey = direct ? $"{reader.Id}:{author.Id}" : null,
            Members = [new() { UserId = reader.Id }, new() { UserId = author.Id }],
        };
        if (!direct) thread.Members.Add(new InternalChatMember { UserId = colleague.Id });
        db.InternalChatThreads.Add(thread);
        await db.SaveChangesAsync();
        return new(thread.Id, reader.Id, author.Id, colleague.Id);
    }

    private static async Task<InternalChatMessage> AddInboxMessageAsync(PaymentContext db, InboxChat chat, string body, bool mention = false)
    {
        var message = new InternalChatMessage { ThreadId = chat.ThreadId, AuthorUserId = chat.AuthorId, Text = body };
        if (mention) message.Mentions.Add(new InternalChatMention { UserId = chat.ReaderId });
        db.InternalChatMessages.Add(message);
        await db.SaveChangesAsync();
        return message;
    }

    private static UserNotification ChatInboxRow(int recipientId, InternalChatMessage message,
        string type = UserNotificationTypes.ChatMessage)
    {
        var row = CreateNotification(recipientId, $"chat:{message.Id}:{recipientId}:{type}", type,
            title: "Сообщение из чата", body: message.Text);
        row.ObjectType = "internalChat";
        row.ObjectId = message.ThreadId;
        row.MetadataJson = JsonSerializer.Serialize(new { threadId = message.ThreadId, messageId = message.Id });
        return row;
    }

    private static async Task SetInboxHistoryAsync(PaymentContext db, InboxChat chat, int? cutoff)
    {
        var controller = new InternalChatController(db,
            DispatchProxy.Create<INotificationService, NoHistoryDelivery>(), NoOpRealtimeNotificationPublisher.Instance)
        {
            ControllerContext = CreateController(db, chat.ReaderId).ControllerContext,
        };
        var state = Assert.IsType<InternalChatHistoryStateDto>(Assert.IsType<OkObjectResult>(
            (await controller.GetHistoryVisibility(chat.ThreadId, default)).Result).Value);
        var body = JsonSerializer.SerializeToElement(new { hiddenThroughMessageId = cutoff, expectedRevision = state.Revision });
        var updated = Assert.IsType<InternalChatHistoryStateDto>(Assert.IsType<OkObjectResult>(
            (await controller.SetHistoryVisibility(chat.ThreadId, body, default)).Result).Value);
        Assert.Equal(cutoff, updated.HiddenThroughMessageId);
        Assert.Equal(state.Revision + 1, updated.Revision);
        db.ChangeTracker.Clear();
    }

    private static async Task AssertInboxRowsAsync(NotificationInboxController inbox, string? search, params int[] ids)
    {
        var result = await inbox.GetNotifications("all", null, search);
        var page = Assert.IsType<PagedResponse<UserNotificationDto>>(Assert.IsType<OkObjectResult>(result.Result).Value);
        Assert.Equal(ids.Length, page.Total);
        Assert.Equal(ids.Order(), page.Items.Select(row => row.Id).Order());
    }

    private static async Task AssertInboxCountsAsync(NotificationInboxController inbox, int notifications, int messages)
    {
        var count = Assert.IsType<int>(Assert.IsType<OkObjectResult>((await inbox.GetUnreadCount(default)).Result).Value);
        Assert.Equal(notifications, count);
        var summary = await MenuSummary(inbox);
        Assert.Equal(notifications, summary.Notifications);
        Assert.Equal(messages, summary.UnreadMessages);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task PersonalChatInbox_HideAndRestoreAffectOnlyThisReaderThroughTheSelectedMessage(bool admin)
    {
        await using var db = await CreateContextAsync();
        var chat = await CreateInboxChatAsync(db, admin);
        var reader = CreateController(db, chat.ReaderId);
        var colleague = CreateController(db, chat.ColleagueId);
        var earlier = await AddInboxMessageAsync(db, chat, "history-hidden-earlier");
        var boundary = await AddInboxMessageAsync(db, chat, "history-hidden-cutoff", mention: true);
        var old = ChatInboxRow(chat.ReaderId, earlier);
        var mention = ChatInboxRow(chat.ReaderId, boundary, UserNotificationTypes.ChatMention);
        var otherOld = ChatInboxRow(chat.ColleagueId, earlier);
        var otherBoundary = ChatInboxRow(chat.ColleagueId, boundary);
        db.UserNotifications.AddRange(old, mention, otherOld, otherBoundary);
        await db.SaveChangesAsync();
        await AssertInboxRowsAsync(reader, "history-hidden", old.Id, mention.Id);
        await AssertInboxCountsAsync(reader, 2, 2);

        await SetInboxHistoryAsync(db, chat, boundary.Id);

        await AssertInboxRowsAsync(reader, null);
        await AssertInboxCountsAsync(reader, 0, 0);
        var newer = await AddInboxMessageAsync(db, chat, "history-new");
        var recent = ChatInboxRow(chat.ReaderId, newer);
        var otherRecent = ChatInboxRow(chat.ColleagueId, newer);
        db.UserNotifications.AddRange(recent, otherRecent);
        await db.SaveChangesAsync();
        await AssertInboxRowsAsync(reader, null, recent.Id);
        await AssertInboxRowsAsync(reader, "history-new", recent.Id);
        await AssertInboxRowsAsync(reader, "history-hidden");
        await AssertInboxCountsAsync(reader, 1, 1);
        Assert.IsType<NotFoundResult>((await reader.MarkRead(mention.Id, default)).Result);
        Assert.IsType<NotFoundResult>((await reader.Archive(old.Id, default)).Result);
        Assert.IsType<NotFoundResult>(await reader.Delete(mention.Id, default));
        var bulk = await reader.MarkAllRead("active", null, "history-hidden");
        Assert.Equal(0, Assert.IsType<UserNotificationBulkActionResultDto>(Assert.IsType<OkObjectResult>(bulk.Result).Value).UpdatedCount);
        Assert.IsType<OkObjectResult>((await reader.MarkRead(recent.Id, default)).Result);
        await AssertInboxCountsAsync(reader, 0, 1);
        await AssertInboxRowsAsync(colleague, null, otherOld.Id, otherBoundary.Id, otherRecent.Id);
        await AssertInboxCountsAsync(colleague, 3, 3);

        await SetInboxHistoryAsync(db, chat, null);

        await AssertInboxRowsAsync(reader, null, old.Id, mention.Id, recent.Id);
        await AssertInboxRowsAsync(reader, "history-hidden", old.Id, mention.Id);
        await AssertInboxCountsAsync(reader, 2, 3);
        Assert.IsType<OkObjectResult>((await reader.MarkRead(mention.Id, default)).Result);
        await AssertInboxCountsAsync(colleague, 3, 3);
        Assert.Equal(3, await db.InternalChatMessages.CountAsync());
        Assert.Equal(6, await db.UserNotifications.CountAsync());
    }

    [Fact]
    public async Task PersonalChatInbox_StandaloneConversationIsIndependentOfAccessToOtherSections()
    {
        await using var db = await CreateContextAsync();
        var chat = await CreateInboxChatAsync(db, direct: true);
        var readerRoleId = await db.Users.Where(user => user.Id == chat.ReaderId).Select(user => user.RoleId).SingleAsync();
        (await db.RolePermissions.SingleAsync(permission =>
            permission.RoleId == readerRoleId && permission.Section == RolePermissionCatalog.Tasks)).CanView = false;
        await db.SaveChangesAsync();
        var inbox = CreateController(db, chat.ReaderId);
        var old = await AddInboxMessageAsync(db, chat, "Первое сообщение");
        var first = ChatInboxRow(chat.ReaderId, old);
        db.UserNotifications.Add(first);
        await db.SaveChangesAsync();
        await AssertInboxRowsAsync(inbox, null, first.Id);
        await SetInboxHistoryAsync(db, chat, old.Id);
        var current = await AddInboxMessageAsync(db, chat, "Новое сообщение");
        var second = ChatInboxRow(chat.ReaderId, current);
        var privateTask = ChatInboxRow(chat.ReaderId, current, UserNotificationTypes.ChatTaskCreated);
        privateTask.EventKey = $"chat:{current.Id}:{chat.ReaderId}:task-created";
        privateTask.TaskJournalItem = new TaskJournalItem { Title = "Скрытая задача", AuthorUserId = chat.AuthorId };
        db.UserNotifications.AddRange(second, privateTask);
        await db.SaveChangesAsync();
        await AssertInboxRowsAsync(inbox, null, second.Id);
        await SetInboxHistoryAsync(db, chat, null);
        await AssertInboxRowsAsync(inbox, null, first.Id, second.Id);
        Assert.IsType<NotFoundResult>((await inbox.MarkRead(privateTask.Id, default)).Result);
    }

    [Fact]
    public async Task PersonalChatInbox_DirectChatBulkActionsOnlyChangeVisibleRows()
    {
        await using var db = await CreateContextAsync();
        var chat = await CreateInboxChatAsync(db, direct: true);
        var inbox = CreateController(db, chat.ReaderId);
        var boundary = await AddInboxMessageAsync(db, chat, "direct-before");
        var hidden = ChatInboxRow(chat.ReaderId, boundary);
        db.UserNotifications.Add(hidden);
        await db.SaveChangesAsync();
        await SetInboxHistoryAsync(db, chat, boundary.Id);
        var visible = ChatInboxRow(chat.ReaderId, await AddInboxMessageAsync(db, chat, "direct-after"));
        db.UserNotifications.Add(visible);
        await db.SaveChangesAsync();

        var archived = await inbox.ArchiveSelected(new() { Ids = [hidden.Id, visible.Id] }, default);
        var deleted = await inbox.DeleteSelected(new() { Ids = [hidden.Id] }, default);

        Assert.Equal(1, Assert.IsType<UserNotificationBulkActionResultDto>(Assert.IsType<OkObjectResult>(archived.Result).Value).UpdatedCount);
        Assert.Equal(0, Assert.IsType<UserNotificationBulkActionResultDto>(Assert.IsType<OkObjectResult>(deleted.Result).Value).UpdatedCount);
        var stored = await db.UserNotifications.AsNoTracking().SingleAsync(row => row.Id == hidden.Id);
        Assert.False(stored.IsRead);
        Assert.False(stored.IsArchived);
        Assert.Null(stored.DeletedAt);
        Assert.True((await db.UserNotifications.AsNoTracking().SingleAsync(row => row.Id == visible.Id)).IsArchived);
        await SetInboxHistoryAsync(db, chat, null);
        await AssertInboxRowsAsync(inbox, null, hidden.Id, visible.Id);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task PersonalChatInbox_BoundaryRequiresAnUnambiguousMessageInThisThread(bool admin)
    {
        await using var db = await CreateContextAsync();
        var chat = await CreateInboxChatAsync(db, admin);
        var inbox = CreateController(db, chat.ReaderId);
        var boundary = await AddInboxMessageAsync(db, chat, "before");
        await SetInboxHistoryAsync(db, chat, boundary.Id);
        var recent = await AddInboxMessageAsync(db, chat, "after");
        var foreignThread = new InternalChatThread { Name = "Другой чат" };
        var foreign = new InternalChatMessage { Thread = foreignThread, AuthorUserId = chat.AuthorId, Text = "unrelated" };
        db.InternalChatMessages.Add(foreign);
        await db.SaveChangesAsync();
        var allowed = ChatInboxRow(chat.ReaderId, recent);
        var invalidKeys = new[]
        {
            "chat:legacy",
            $"chat:{int.MaxValue}:{chat.ReaderId}:{UserNotificationTypes.ChatMessage}",
            $"chat:{foreign.Id}:{chat.ReaderId}:{UserNotificationTypes.ChatMessage}",
            $"chat:{recent.Id}:{chat.ColleagueId}:{UserNotificationTypes.ChatMessage}",
            $"chat:{recent.Id}:{chat.ReaderId}:{UserNotificationTypes.ChatReply}",
        };
        var invalid = invalidKeys.Select(key =>
        {
            var row = ChatInboxRow(chat.ReaderId, recent);
            row.EventKey = key;
            row.MetadataJson = "{}";
            row.BodyPreview = "unresolved-source";
            return row;
        }).ToArray();
        db.UserNotifications.AddRange(invalid);
        db.UserNotifications.Add(allowed);
        await db.SaveChangesAsync();

        await AssertInboxRowsAsync(inbox, null, allowed.Id);
        await AssertInboxRowsAsync(inbox, "unresolved-source");
        await AssertInboxCountsAsync(inbox, 1, 1);
        Assert.IsType<NotFoundResult>((await inbox.MarkRead(invalid[2].Id, default)).Result);
    }

    [Theory]
    [InlineData("inactive")]
    [InlineData("unapproved")]
    [InlineData("membership")]
    [InlineData("deleted")]
    public async Task PersonalChatInbox_OrdinaryMemberRequiresCurrentAccessAndLiveMessage(string change)
    {
        await using var db = await CreateContextAsync();
        var chat = await CreateInboxChatAsync(db, direct: true);
        var inbox = CreateController(db, chat.ReaderId);
        var message = await AddInboxMessageAsync(db, chat, "direct-message");
        var row = ChatInboxRow(chat.ReaderId, message);
        db.UserNotifications.Add(row);
        await db.SaveChangesAsync();
        await AssertInboxRowsAsync(inbox, null, row.Id);

        if (change == "inactive") (await db.Users.SingleAsync(user => user.Id == chat.ReaderId)).IsActive = false;
        if (change == "unapproved") (await db.Users.SingleAsync(user => user.Id == chat.ReaderId)).IsApproved = false;
        if (change == "membership")
            (await db.InternalChatMembers.SingleAsync(member => member.ThreadId == chat.ThreadId && member.UserId == chat.ReaderId)).IsActive = false;
        if (change == "deleted") message.DeletedAt = DateTime.UtcNow;
        await db.SaveChangesAsync();

        await AssertInboxRowsAsync(inbox, null);
        Assert.IsType<NotFoundResult>((await inbox.MarkRead(row.Id, default)).Result);
        Assert.False((await db.UserNotifications.AsNoTracking().SingleAsync()).IsRead);
    }
}
