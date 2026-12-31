using System.Reflection;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using PayPlanner.Api.Controllers;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services.Notifications;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed partial class InternalChatControllerTests
{
    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task NoReplyReminder_TaskLinkByColleagueAllowsEnablingAndKeepsDailyReminder(bool enableBeforeTask)
    {
        await using var fixture = await Fixture.CreateAsync();
        var (author, colleague, message) = await CreateReminderMessageAsync(fixture);
        fixture.Db.RolePermissions.Add(new RolePermission
        {
            RoleId = colleague.RoleId,
            Section = RolePermissionCatalog.Tasks,
            CanView = true,
            CanCreate = true
        });
        await fixture.Db.SaveChangesAsync();
        if (enableBeforeTask) await EnableReminderAsync(fixture, author, message.Id);

        var result = await fixture.Controller(colleague).CreateTaskFromMessage(message.Id,
            new CreateTaskFromInternalChatMessageRequest { Title = "Подготовить ответ", DueAt = DateTime.UtcNow.AddDays(1) }, default);
        var link = Assert.IsType<InternalChatMessageDto>(Assert.IsType<OkObjectResult>(result.Result).Value);
        Assert.Equal(InternalChatMessageKinds.TaskLink, link.Kind);
        Assert.Equal(colleague.Id, link.AuthorUserId);
        Assert.Equal(message.Id, link.ReplyToMessageId);
        Assert.Equal((await fixture.Db.TaskJournalItems.SingleAsync()).Id, link.CreatedTaskJournalItemId);

        if (!enableBeforeTask) await EnableReminderAsync(fixture, author, message.Id);
        await AssertDueReminderAsync(fixture, author, message);
    }

    [Theory]
    [InlineData("system")]
    [InlineData("missing-author")]
    [InlineData("deleted")]
    [InlineData("self")]
    [InlineData("other-thread")]
    public async Task NoReplyReminder_RequiresLiveDirectUserReplyFromAnotherAuthorInSameThread(string scenario)
    {
        await using var fixture = await Fixture.CreateAsync();
        var (author, colleague, message) = await CreateReminderMessageAsync(fixture);
        var threadId = message.ThreadId;
        if (scenario == "other-thread")
        {
            var other = await fixture.Controller(author).CreateChannel(
                new CreateInternalChatChannelRequest { Name = "Другая беседа", MemberUserIds = [colleague.Id] }, default);
            threadId = Assert.IsType<InternalChatThreadDto>(Assert.IsType<CreatedAtActionResult>(other.Result).Value).Id;
        }
        fixture.Db.InternalChatMessages.Add(new InternalChatMessage
        {
            ThreadId = threadId,
            ReplyToMessageId = message.Id,
            Kind = scenario == "system" ? InternalChatMessageKinds.System : InternalChatMessageKinds.User,
            AuthorUserId = scenario switch { "missing-author" => null, "self" => author.Id, _ => colleague.Id },
            DeletedAt = scenario == "deleted" ? DateTime.UtcNow : null,
            Text = scenario == "deleted" ? string.Empty : "Запись"
        });
        await fixture.Db.SaveChangesAsync();

        await EnableReminderAsync(fixture, author, message.Id);
        await AssertDueReminderAsync(fixture, author, message);
    }

    [Fact]
    public async Task NoReplyReminder_WorkerDiscardsStaleDueTimeAfterRealDirectReply()
    {
        await using var fixture = await Fixture.CreateAsync();
        var (author, colleague, message) = await CreateReminderMessageAsync(fixture);
        await EnableReminderAsync(fixture, author, message.Id);
        var reply = await fixture.Controller(colleague).SendMessage(message.ThreadId,
            new SendInternalChatMessageRequest { ReplyToMessageId = message.Id, Text = "Подтверждаю" }, default);
        Assert.IsType<CreatedAtActionResult>(reply.Result);
        var stored = await fixture.Db.InternalChatMessages.SingleAsync(item => item.Id == message.Id);
        Assert.Null(stored.NextNoReplyReminderAt);
        // Simulate a stale timer surviving publication so the worker must independently verify the reply.
        await AssertDueReminderAsync(fixture, author, message, answered: true);
    }

    private static async Task<(User Author, User Colleague, InternalChatMessageDto Message)> CreateReminderMessageAsync(Fixture fixture)
    {
        var author = await fixture.AddUserAsync("question@example.test", "Автор");
        var colleague = await fixture.AddUserAsync("answer@example.test", "Коллега");
        var created = await fixture.Controller(author).CreateChannel(
            new CreateInternalChatChannelRequest { Name = "Обсуждение", MemberUserIds = [colleague.Id] }, default);
        var thread = Assert.IsType<InternalChatThreadDto>(Assert.IsType<CreatedAtActionResult>(created.Result).Value);
        var sent = await fixture.Controller(author).SendMessage(thread.Id,
            new SendInternalChatMessageRequest { Text = "Когда будет готово?" }, default);
        return (author, colleague, Assert.IsType<InternalChatMessageDto>(Assert.IsType<CreatedAtActionResult>(sent.Result).Value));
    }

    private static async Task EnableReminderAsync(Fixture fixture, User author, int messageId)
    {
        var enabled = await fixture.Controller(author).SetNoReplyReminder(messageId,
            new SetInternalChatNoReplyReminderRequest { Enabled = true }, default);
        Assert.True(Assert.IsType<InternalChatMessageDto>(Assert.IsType<OkObjectResult>(enabled.Result).Value).NoReplyReminderEnabled);
    }

    private static async Task AssertDueReminderAsync(Fixture fixture, User author, InternalChatMessageDto message, bool answered = false)
    {
        var dueAt = DateTime.UtcNow.AddMinutes(-1);
        var source = fixture.Db.InternalChatMessages.Where(item => item.Id == message.Id);
        Assert.Equal(1, await source.Where(item => answered || item.NextNoReplyReminderAt != null)
            .ExecuteUpdateAsync(set => set.SetProperty(item => item.NextNoReplyReminderAt, dueAt)));
        var notifications = DispatchProxy.Create<INotificationService, NotificationProxy>();
        using var services = new ServiceCollection().AddScoped(_ => fixture.NewDb()).AddSingleton(notifications).BuildServiceProvider();
        var worker = new InternalChatNoReplyReminderService(services.GetRequiredService<IServiceScopeFactory>(),
            NullLogger<InternalChatNoReplyReminderService>.Instance);
        Assert.Equal(answered ? 0 : 1, await worker.RunOnceAsync());
        Assert.Equal(0, await worker.RunOnceAsync());
        var next = await source.Select(item => item.NextNoReplyReminderAt).SingleAsync();
        var events = ((NotificationProxy)(object)notifications).Events;
        if (answered)
        {
            Assert.Null(next);
            Assert.Empty(events);
            return;
        }

        var reminder = Assert.Single(events);
        Assert.Equal(author.Id, reminder.RecipientUserId);
        Assert.Equal(UserNotificationTypes.ChatNoReplyReminder, reminder.Type);
        Assert.Equal($"chat:{message.Id}:no-reply:{dueAt:yyyyMMddHHmm}", reminder.EventKey);
        Assert.InRange(next!.Value, DateTime.UtcNow.AddHours(23), DateTime.UtcNow.AddHours(25));
    }
}
