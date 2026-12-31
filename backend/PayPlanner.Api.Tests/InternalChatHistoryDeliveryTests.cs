using System.Reflection;
using System.Text.Json;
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
    [Fact]
    public async Task PersonalHistory_DeliveryPausesHiddenRemindersBeforeTakingTheBatchAndResumesOnRestore()
    {
        await using var fixture = await Fixture.CreateAsync();
        var (reader, _, threadId) = await SeedHistoryDeliveryAsync(fixture);
        var due = DateTime.UtcNow.AddMinutes(-5);
        var messages = Enumerable.Range(0, 101).Select(index => new InternalChatMessage
        {
            ThreadId = threadId,
            AuthorUserId = reader.Id,
            Text = $"Обсуждение {index}",
            Kind = InternalChatMessageKinds.User,
            NextNoReplyReminderAt = due.AddSeconds(index)
        }).ToArray();
        fixture.Db.InternalChatMessages.AddRange(messages);
        await fixture.Db.SaveChangesAsync();
        var hidden = State(await fixture.Controller(reader).SetHistoryVisibility(threadId, Body(messages[99].Id, 0), default));
        var notifications = DispatchProxy.Create<INotificationService, NotificationProxy>();
        using var services = new ServiceCollection().AddScoped(_ => fixture.NewDb()).AddSingleton(notifications).BuildServiceProvider();
        var service = new InternalChatNoReplyReminderService(services.GetRequiredService<IServiceScopeFactory>(),
            NullLogger<InternalChatNoReplyReminderService>.Instance);

        Assert.Equal(1, await service.RunOnceAsync());
        var events = ((NotificationProxy)(object)notifications).Events;
        Assert.StartsWith($"chat:{messages[100].Id}:no-reply:", Assert.Single(events).EventKey);
        Assert.Equal(0, await service.RunOnceAsync());
        Assert.Equal(100, await fixture.Db.InternalChatMessages.AsNoTracking()
            .CountAsync(message => message.ThreadId == threadId && message.NextNoReplyReminderAt < DateTime.UtcNow));
        State(await fixture.Controller(reader).SetHistoryVisibility(threadId, Body(null, hidden.Revision), default));
        Assert.Equal(100, await service.RunOnceAsync());
        Assert.Equal(0, await service.RunOnceAsync());
        Assert.Equal(101, events.Select(item => item.EventKey).Distinct().Count());
    }

    private static async Task<(User Reader, User Colleague, int ThreadId)> SeedHistoryDeliveryAsync(Fixture fixture)
    {
        var reader = await fixture.AddUserAsync("delivery-reader@example.test", "Читатель");
        var colleague = await fixture.AddUserAsync("delivery-colleague@example.test", "Коллега");
        async Task<int> CreateChannel(string name)
        {
            var result = await fixture.Controller(colleague).CreateChannel(new CreateInternalChatChannelRequest
            {
                Name = name,
                MemberUserIds = [reader.Id]
            }, default);
            return Assert.IsType<InternalChatThreadDto>(Assert.IsType<CreatedAtActionResult>(result.Result).Value).Id;
        }

        var threadId = await CreateChannel("Основной канал");
        var otherId = await CreateChannel("Другой доступный канал");
        // Id 430 must never match the prefix for 43, even though the recipient belongs to both channels.
        fixture.Db.InternalChatMessages.AddRange(
            new InternalChatMessage { Id = 41, ThreadId = threadId, AuthorUserId = colleague.Id, Text = "Прежнее" },
            new InternalChatMessage { Id = 42, ThreadId = threadId, AuthorUserId = colleague.Id, Text = "Граница" },
            new InternalChatMessage { Id = 43, ThreadId = threadId, AuthorUserId = colleague.Id, Text = "Новое" },
            new InternalChatMessage { Id = 430, ThreadId = otherId, AuthorUserId = colleague.Id, Text = "Другая беседа" });
        await fixture.Db.SaveChangesAsync();
        fixture.Db.ChangeTracker.Clear();
        return (reader, colleague, threadId);
    }

    private static UserNotification HistoryDeliveryNotification(
        int userId, int? threadId, int messageId, string type = UserNotificationTypes.ChatMessage)
        => new()
        {
            RecipientUserId = userId,
            ObjectType = "internalChat",
            ObjectId = threadId,
            Type = type,
            EventKey = type switch
            {
                UserNotificationTypes.ChatTaskCreated => $"chat:{messageId}:{userId}:task-created",
                UserNotificationTypes.ChatNoReplyReminder => $"chat:{messageId}:no-reply:202611091030",
                _ => $"chat:{messageId}:{userId}:{type}"
            },
            Title = "Событие чата",
            BodyPreview = "Сохранённый текст",
            MetadataJson = JsonSerializer.Serialize(new { threadId, messageId })
        };

    private static async Task AssertHistoryDeliveryAsync(Fixture fixture, UserNotification item, bool expected)
    {
        Assert.Equal(expected, await InternalChatDeliveryGuard.CanSendAsync(fixture.Db, item, default));
        Assert.Equal(expected, await InternalChatDeliveryGuard.CanSendQueuedChatAsync(
            fixture.Db, item.RecipientUserId, item.EventKey, item.Type, default));
    }

    [Theory]
    [InlineData(UserNotificationTypes.ChatMessage)]
    [InlineData(UserNotificationTypes.ChatMention)]
    [InlineData(UserNotificationTypes.ChatReply)]
    [InlineData(UserNotificationTypes.ChatTaskCreated)]
    [InlineData(UserNotificationTypes.ChatNoReplyReminder)]
    public async Task PersonalHistory_DeliveryRechecksExistingNotificationsAtEachBoundary(string type)
    {
        await using var fixture = await Fixture.CreateAsync();
        var (reader, colleague, threadId) = await SeedHistoryDeliveryAsync(fixture);
        if (type == UserNotificationTypes.ChatNoReplyReminder)
            await fixture.Db.InternalChatMessages.Where(message => message.ThreadId == threadId)
                .ExecuteUpdateAsync(set => set.SetProperty(message => message.AuthorUserId, reader.Id));
        var older = HistoryDeliveryNotification(reader.Id, threadId, 41, type);
        var boundary = HistoryDeliveryNotification(reader.Id, threadId, 42, type);
        var newer = HistoryDeliveryNotification(reader.Id, threadId, 43, type);
        var unaffected = HistoryDeliveryNotification(colleague.Id, threadId, 42, type);
        fixture.Db.UserNotifications.AddRange(older, boundary, newer, unaffected);
        await fixture.Db.SaveChangesAsync();
        await AssertHistoryDeliveryAsync(fixture, boundary, true);

        var hidden = State(await fixture.Controller(reader).SetHistoryVisibility(threadId, Body(42, 0), default));
        await AssertHistoryDeliveryAsync(fixture, older, false);
        await AssertHistoryDeliveryAsync(fixture, boundary, false);
        await AssertHistoryDeliveryAsync(fixture, newer, true);
        await AssertHistoryDeliveryAsync(fixture, unaffected, true);

        State(await fixture.Controller(reader).SetHistoryVisibility(threadId, Body(null, hidden.Revision), default));
        await AssertHistoryDeliveryAsync(fixture, older, true);
        await AssertHistoryDeliveryAsync(fixture, boundary, true);
        Assert.Equal(4, await fixture.Db.UserNotifications.CountAsync());
    }

    [Fact]
    public async Task PersonalHistory_DeliveryRejectsAnotherAuthorsNoReplyReminderForTheSameThread()
    {
        await using var fixture = await Fixture.CreateAsync();
        var (reader, _, threadId) = await SeedHistoryDeliveryAsync(fixture);
        var item = HistoryDeliveryNotification(reader.Id, threadId, 43, UserNotificationTypes.ChatNoReplyReminder);
        fixture.Db.UserNotifications.Add(item);
        await fixture.Db.SaveChangesAsync();
        State(await fixture.Controller(reader).SetHistoryVisibility(threadId, Body(42, 0), default));
        await AssertHistoryDeliveryAsync(fixture, item, false);
    }

    [Fact]
    public async Task PersonalHistory_DeliveryKeepsEditedMessageButRejectsDeletedOrUnrelatedSources()
    {
        await using var fixture = await Fixture.CreateAsync();
        var (reader, _, threadId) = await SeedHistoryDeliveryAsync(fixture);
        var current = HistoryDeliveryNotification(reader.Id, threadId, 43);
        var otherThread = HistoryDeliveryNotification(reader.Id, threadId, 430);
        var missing = HistoryDeliveryNotification(reader.Id, threadId, 44);
        var unbound = HistoryDeliveryNotification(reader.Id, null, 43, UserNotificationTypes.ChatReply);
        var mismatched = HistoryDeliveryNotification(reader.Id, threadId, 41);
        mismatched.MetadataJson = current.MetadataJson;
        fixture.Db.UserNotifications.AddRange(current, otherThread, missing, unbound, mismatched);
        await fixture.Db.SaveChangesAsync();
        State(await fixture.Controller(reader).SetHistoryVisibility(threadId, Body(42, 0), default));
        await AssertHistoryDeliveryAsync(fixture, otherThread, false);
        await AssertHistoryDeliveryAsync(fixture, missing, false);
        await AssertHistoryDeliveryAsync(fixture, unbound, false);
        await AssertHistoryDeliveryAsync(fixture, mismatched, false);

        var source = fixture.Db.InternalChatMessages.Where(item => item.Id == 43);
        var now = DateTime.UtcNow;
        await source.ExecuteUpdateAsync(update => update.SetProperty(item => item.Text, "Исправленный текст")
            .SetProperty(item => item.EditedAt, now));
        await AssertHistoryDeliveryAsync(fixture, current, true);
        await source.ExecuteUpdateAsync(update => update.SetProperty(item => item.DeletedAt, now));
        await AssertHistoryDeliveryAsync(fixture, current, false);
    }

    [Fact]
    public async Task PersonalHistory_DeliveryKeepsLegacyMembershipRulesOnlyWithNoPositiveBoundary()
    {
        await using var fixture = await Fixture.CreateAsync();
        var (reader, _, threadId) = await SeedHistoryDeliveryAsync(fixture);
        var legacy = HistoryDeliveryNotification(reader.Id, threadId, 43, UserNotificationTypes.ChatTaskCreated);
        legacy.EventKey = "request-chat";
        fixture.Db.UserNotifications.Add(legacy);
        await fixture.Db.SaveChangesAsync();
        await AssertHistoryDeliveryAsync(fixture, legacy, true);
        var zero = State(await fixture.Controller(reader).SetHistoryVisibility(threadId, Body(0, 0), default));
        Assert.Equal(0, zero.HiddenThroughMessageId);
        Assert.Equal(0, State(await fixture.Controller(reader).GetHistoryVisibility(threadId, default)).HiddenThroughMessageId);
        await AssertHistoryDeliveryAsync(fixture, legacy, true);
        var hidden = State(await fixture.Controller(reader).SetHistoryVisibility(threadId, Body(42, zero.Revision), default));
        await AssertHistoryDeliveryAsync(fixture, legacy, false);
        State(await fixture.Controller(reader).SetHistoryVisibility(threadId, Body(null, hidden.Revision), default));
        await AssertHistoryDeliveryAsync(fixture, legacy, true);
        await fixture.Db.InternalChatMembers.Where(member => member.ThreadId == threadId && member.UserId == reader.Id)
            .ExecuteUpdateAsync(update => update.SetProperty(member => member.IsActive, false));
        await AssertHistoryDeliveryAsync(fixture, legacy, false);
    }

    [Fact]
    public async Task PersonalHistory_DeliveryRequiresMatchingStoredSourceForQueuedMax()
    {
        await using var fixture = await Fixture.CreateAsync();
        var (reader, colleague, threadId) = await SeedHistoryDeliveryAsync(fixture);
        State(await fixture.Controller(reader).SetHistoryVisibility(threadId, Body(42, 0), default));
        var source = HistoryDeliveryNotification(reader.Id, threadId, 43);
        Assert.False(await InternalChatDeliveryGuard.CanSendQueuedChatAsync(
            fixture.Db, reader.Id, source.EventKey, source.Type, default));
        fixture.Db.UserNotifications.Add(source);
        await fixture.Db.SaveChangesAsync();
        await AssertHistoryDeliveryAsync(fixture, source, true);
        Assert.False(await InternalChatDeliveryGuard.CanSendQueuedChatAsync(
            fixture.Db, reader.Id, source.EventKey, UserNotificationTypes.ChatReply, default));
        Assert.False(await InternalChatDeliveryGuard.CanSendQueuedChatAsync(
            fixture.Db, colleague.Id, source.EventKey, source.Type, default));
    }
}
