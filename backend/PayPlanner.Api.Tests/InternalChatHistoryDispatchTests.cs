using System.Reflection;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Controllers;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services.Notifications;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed partial class InternalChatControllerTests
{
    private static async Task<InternalChatMessageDto> QueueHistoryNotificationAsync(
        Fixture fixture, User author, int threadId, SendInternalChatMessageRequest request)
    {
        var failed = DispatchProxy.Create<INotificationService, NotificationProxy>();
        var recorder = (NotificationProxy)(object)failed;
        recorder.FailNext = true;
        var sent = await fixture.Controller(author, notifications: failed).SendMessage(threadId, request, default);
        var message = Assert.IsType<InternalChatMessageDto>(Assert.IsType<CreatedAtActionResult>(sent.Result).Value);
        Assert.False(recorder.FailNext);
        Assert.Empty(recorder.Events);
        Assert.True(await fixture.Db.InternalChatMessages.AsNoTracking()
            .AnyAsync(item => item.Id == message.Id && item.NotificationDispatchPending));
        return message;
    }

    [Theory]
    [InlineData(false, false)]
    [InlineData(false, true)]
    [InlineData(true, false)]
    public async Task PersonalHistory_DispatchUsesEachRecipientsCurrentBoundary(bool restoreBeforeDispatch, bool reinvite)
    {
        await using var fixture = await Fixture.CreateAsync();
        var author = await fixture.AddUserAsync("dispatch-author@example.test", "Автор");
        var reader = await fixture.AddUserAsync("dispatch-reader@example.test", "Читатель");
        var other = await fixture.AddUserAsync("dispatch-other@example.test", "Коллега");
        var channel = await fixture.Controller(author).CreateChannel(new CreateInternalChatChannelRequest
        {
            Name = "Проверка доставки",
            MemberUserIds = [reader.Id, other.Id]
        }, default);
        var thread = Assert.IsType<InternalChatThreadDto>(Assert.IsType<CreatedAtActionResult>(channel.Result).Value);
        var earlier = await QueueHistoryNotificationAsync(fixture, author, thread.Id, new() { Text = "До границы" });
        var boundary = await QueueHistoryNotificationAsync(fixture, author, thread.Id,
            new() { Text = "Упоминание на границе", MentionUserIds = [reader.Id] });
        var hidden = State(await fixture.Controller(reader).SetHistoryVisibility(thread.Id, Body(boundary.Id, 0), default));
        Assert.Equal(boundary.Id, hidden.HiddenThroughMessageId);

        if (reinvite)
        {
            fixture.Db.ChangeTracker.Clear();
            var owner = fixture.Controller(author);
            Assert.IsType<NoContentResult>(await owner.UpdateChannelMembers(thread.Id,
                new UpdateInternalChatMembersRequest { MemberUserIds = [other.Id] }, default));
            Assert.IsType<ForbidResult>((await fixture.Controller(reader).GetHistoryVisibility(thread.Id, default)).Result);
            Assert.IsType<NoContentResult>(await owner.UpdateChannelMembers(thread.Id,
                new UpdateInternalChatMembersRequest { MemberUserIds = [reader.Id, other.Id] }, default));
            Assert.Equal(hidden, State(await fixture.Controller(reader).GetHistoryVisibility(thread.Id, default)));
        }

        var newer = await QueueHistoryNotificationAsync(fixture, author, thread.Id,
            new() { Text = "Новое сообщение", MentionUserIds = [reader.Id] });
        if (restoreBeforeDispatch)
        {
            var restored = State(await fixture.Controller(reader).SetHistoryVisibility(thread.Id, Body(null, hidden.Revision), default));
            Assert.Null(restored.HiddenThroughMessageId);
        }

        await using var worker = fixture.NewDb();
        var service = DispatchProxy.Create<INotificationService, NotificationProxy>();
        foreach (var message in new[] { earlier, boundary, newer })
        {
            Assert.True(await InternalChatNotificationRecoveryService.DispatchMessageAsync(worker, service, message.Id, default));
            Assert.False(await InternalChatNotificationRecoveryService.DispatchMessageAsync(worker, service, message.Id, default));
        }
        var events = ((NotificationProxy)(object)service).Events;
        var all = new[] { earlier.Text, boundary.Text, newer.Text };
        Assert.Equal(all, events.Where(item => item.RecipientUserId == other.Id).Select(item => item.BodyPreview));
        var personal = events.Where(item => item.RecipientUserId == reader.Id).ToList();
        Assert.Equal(restoreBeforeDispatch ? all : new[] { newer.Text }, personal.Select(item => item.BodyPreview));
        Assert.Equal(UserNotificationTypes.ChatMention, personal.Last().Type);
        Assert.DoesNotContain(events, item => item.RecipientUserId == author.Id);
        Assert.False(await worker.InternalChatMessages.AnyAsync(item => item.NotificationDispatchPending));
        Assert.Equal(all, await worker.InternalChatMessages.OrderBy(item => item.Id).Select(item => item.Text).ToArrayAsync());
    }

    [Fact]
    public async Task PersonalHistory_DispatchCompletesHiddenReplyWithoutSendingItAfterRestore()
    {
        await using var fixture = await Fixture.CreateAsync();
        var author = await fixture.AddUserAsync("dispatch-reply-author@example.test", "Автор");
        var reader = await fixture.AddUserAsync("dispatch-reply-reader@example.test", "Читатель");
        var channel = await fixture.Controller(author).CreateChannel(new CreateInternalChatChannelRequest
        {
            Name = "Ответ",
            MemberUserIds = [reader.Id]
        }, default);
        var thread = Assert.IsType<InternalChatThreadDto>(Assert.IsType<CreatedAtActionResult>(channel.Result).Value);
        var sent = await fixture.Controller(reader).SendMessage(thread.Id, new SendInternalChatMessageRequest { Text = "Вопрос" }, default);
        var question = Assert.IsType<InternalChatMessageDto>(Assert.IsType<CreatedAtActionResult>(sent.Result).Value);
        var reply = await QueueHistoryNotificationAsync(fixture, author, thread.Id,
            new() { Text = "Личный ответ", ReplyToMessageId = question.Id });
        var hidden = State(await fixture.Controller(reader).SetHistoryVisibility(thread.Id, Body(reply.Id, 0), default));

        await using var worker = fixture.NewDb();
        var service = DispatchProxy.Create<INotificationService, NotificationProxy>();
        Assert.True(await InternalChatNotificationRecoveryService.DispatchMessageAsync(worker, service, reply.Id, default));
        Assert.False(await worker.InternalChatMessages.AnyAsync(item => item.NotificationDispatchPending));
        var restored = State(await fixture.Controller(reader).SetHistoryVisibility(thread.Id, Body(null, hidden.Revision), default));
        Assert.Null(restored.HiddenThroughMessageId);
        Assert.False(await InternalChatNotificationRecoveryService.DispatchMessageAsync(worker, service, reply.Id, default));
        Assert.Empty(((NotificationProxy)(object)service).Events);
        Assert.Equal(2, (await Page(fixture.Controller(reader), thread.Id)).Items.Count);
    }
}
