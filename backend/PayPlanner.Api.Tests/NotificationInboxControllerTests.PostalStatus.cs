using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services.Notifications;
using Xunit;

namespace PayPlanner.Api.Tests;

public partial class NotificationInboxControllerTests
{
    [Fact]
    public async Task PostalStatus_QueuesOnePrivateInboxEventPerRecipientAndRevisionUntilCommit()
    {
        await using var db = await CreateContextAsync();
        var (owner, clientOwner, clientCase, entry) = await SeedPostalCaseAsync(db);
        var email = new NotificationServiceTests.RecordingEmailService();
        var telegram = new NotificationServiceTests.RecordingTelegramService();
        var realtime = new NotificationServiceTests.RecordingRealtimeNotificationPublisher();
        var push = new NotificationServiceTests.RecordingWebPushNotificationService();
        var service = NotificationServiceTests.CreateService(db, email, telegram, realtime, push);
        var worker = new CaseDocumentNotificationDispatchProcessor(db, service);
        var controller = CreateController(db, owner.Id);
        var types = Assert.IsAssignableFrom<IReadOnlyList<UserNotificationTypeDto>>(
            Assert.IsType<OkObjectResult>(controller.GetTypes().Result).Value);
        var postal = Assert.Single(types, item => item.Key == UserNotificationTypes.CasePostalStatus);
        Assert.Equal(UserNotificationDomains.Case, postal.Domain);
        Assert.Equal(NotificationChannels.InApp, Assert.Single(postal.Channels));
        Assert.False(postal.ShowToastByDefault);
        Assert.False(postal.PushEligible);

        await using (var transaction = await db.Database.BeginTransactionAsync())
        {
            var revisionId = await AddPostalRevisionAsync(db, entry, "ready");
            await service.NotifyPostalStatusAsync(clientCase.Id, revisionId);
            await service.NotifyPostalStatusAsync(clientCase.Id, revisionId);
            var notifications = await db.UserNotifications.OrderBy(item => item.RecipientUserId).ToArrayAsync();
            Assert.Equal(new[] { owner.Id, clientOwner.Id }, notifications.Select(row => row.RecipientUserId));
            Assert.All(notifications, row =>
            {
                Assert.Equal(UserNotificationTypes.CasePostalStatus, row.Type);
                Assert.Equal("case", row.ObjectType);
                Assert.Equal(clientCase.Id, row.ObjectId);
                Assert.Equal($"case:{clientCase.Id}:postal:{revisionId}", row.EventKey);
                Assert.Equal("Изменился статус почтового отправления", row.Title);
                Assert.Equal("Ожидает получения", row.BodyPreview);
                Assert.Equal("{}", row.MetadataJson);
            });
            Assert.Equal(2, await db.CaseDocumentNotificationDispatches.CountAsync());
            Assert.Empty(realtime.Notifications);
            await transaction.CommitAsync();
        }

        Assert.Equal(2, await worker.ProcessBatchAsync(default));
        Assert.Equal(0, await worker.ProcessBatchAsync(default));
        Assert.Equal(2, realtime.Notifications.Count);
        Assert.All(realtime.ToastEnabledValues, value => Assert.False(value));
        var manualRevision = await AddPostalRevisionAsync(db, entry, "received", owner.Id);
        await service.NotifyPostalStatusAsync(clientCase.Id, manualRevision);
        Assert.Equal(1, await worker.ProcessBatchAsync(default));
        Assert.Equal(clientOwner.Id, realtime.Notifications.Last().RecipientUserId);
        Assert.Equal("Получено", realtime.Notifications.Last().BodyPreview);
        Assert.Equal(3, await db.UserNotifications.CountAsync());
        Assert.Empty(email.Messages);
        Assert.Empty(telegram.Messages);
        Assert.Empty(push.Notifications);
        Assert.False(await db.NotificationDeliveries.AnyAsync());
    }

    [Fact]
    public async Task PostalStatus_RealtimeFailureRetriesTheSameInboxRow()
    {
        await using var db = await CreateContextAsync();
        var (owner, clientOwner, clientCase, entry) = await SeedPostalCaseAsync(db);
        var realtime = new PaymentOverdueDeliveryTests.ProbeRealtime { Failures = 1 };
        var service = PostalService(db, realtime);
        var worker = new CaseDocumentNotificationDispatchProcessor(db, service);
        var revisionId = await AddPostalRevisionAsync(db, entry, "sent", owner.Id);
        await service.NotifyPostalStatusAsync(clientCase.Id, revisionId);
        Assert.Equal(0, await worker.ProcessBatchAsync(default));
        var failed = await db.CaseDocumentNotificationDispatches.AsNoTracking().SingleAsync();
        Assert.Equal("failed", failed.Status);
        Assert.Equal(1, failed.AttemptCount);

        await db.CaseDocumentNotificationDispatches.ExecuteUpdateAsync(update =>
            update.SetProperty(row => row.NextAttemptAt, DateTime.UtcNow.AddMinutes(-1)));
        Assert.Equal(1, await worker.ProcessBatchAsync(default));
        Assert.Equal(clientOwner.Id, Assert.Single(realtime.Recipients));
        Assert.Equal(failed.UserNotificationId, (await db.UserNotifications.SingleAsync()).Id);
    }

    [Fact]
    public async Task PostalStatus_RollbackLeavesNoInboxOrDispatchRows()
    {
        await using var db = await CreateContextAsync();
        var (_, _, clientCase, entry) = await SeedPostalCaseAsync(db);
        var service = PostalService(db);
        await using (var transaction = await db.Database.BeginTransactionAsync())
        {
            var revisionId = await AddPostalRevisionAsync(db, entry, "transit");
            await service.NotifyPostalStatusAsync(clientCase.Id, revisionId);
            Assert.True(await db.UserNotifications.AnyAsync());
            await transaction.RollbackAsync();
        }
        Assert.False(await db.UserNotifications.AnyAsync());
        Assert.False(await db.CaseDocumentNotificationDispatches.AnyAsync());
    }

    [Fact]
    public async Task PostalStatus_HonorsRoleDefaultsPersonalOverridesAndChannelOptOut()
    {
        await using var db = await CreateContextAsync();
        var (owner, clientOwner, clientCase, entry) = await SeedPostalCaseAsync(db);
        var realtime = new NotificationServiceTests.RecordingRealtimeNotificationPublisher();
        var service = PostalService(db, realtime);
        db.SystemSettings.Add(new SystemSetting
        {
            Key = RoleNotificationPreferenceSettings.SettingKey,
            Value = RoleNotificationPreferenceSettings.Serialize(new Dictionary<int, UserNotificationPreferenceSnapshot>
            {
                [owner.RoleId] = UserNotificationPreferenceSettings.Parse("""{"disabledTypes":["casePostalStatus"]}""")
            })
        });
        var channel = new UserSetting
        {
            UserId = clientOwner.Id,
            Key = UserNotificationPreferenceSettings.SettingKey,
            Value = """{"disabledChannels":{"casePostalStatus":["inApp"]}}"""
        };
        db.UserSettings.Add(channel);
        var first = await AddPostalRevisionAsync(db, entry, "transit");
        await service.NotifyPostalStatusAsync(clientCase.Id, first);
        Assert.False(await db.UserNotifications.AnyAsync());

        var personal = new UserSetting { UserId = owner.Id, Key = UserNotificationPreferenceSettings.SettingKey, Value = "{}" };
        db.UserSettings.Add(personal);
        var second = await AddPostalRevisionAsync(db, entry, "failedAttempt");
        await service.NotifyPostalStatusAsync(clientCase.Id, second);
        Assert.Equal(owner.Id, (await db.UserNotifications.SingleAsync()).RecipientUserId);
        personal.Value = """{"disabledTypes":["casePostalStatus"]}""";
        var third = await AddPostalRevisionAsync(db, entry, "returning");
        await service.NotifyPostalStatusAsync(clientCase.Id, third);
        Assert.Equal(1, await db.UserNotifications.CountAsync());
        Assert.Equal(0, await new CaseDocumentNotificationDispatchProcessor(db, service).ProcessBatchAsync(default));
        Assert.Empty(realtime.Notifications);
        Assert.Equal("skipped", (await db.CaseDocumentNotificationDispatches.AsNoTracking().SingleAsync()).Status);
    }

    [Fact]
    public async Task PostalStatus_RevokedCaseVisibilityStopsCreationDispatchReadingAndCounting()
    {
        await using var db = await CreateContextAsync();
        var (owner, _, clientCase, entry) = await SeedPostalCaseAsync(db);
        var realtime = new NotificationServiceTests.RecordingRealtimeNotificationPublisher();
        var service = PostalService(db, realtime);
        var controller = CreateController(db, owner.Id);
        var revision = await AddPostalRevisionAsync(db, entry, "transit");
        await service.NotifyPostalStatusAsync(clientCase.Id, revision);
        var visible = await controller.GetNotifications("active", UserNotificationTypes.CasePostalStatus, null, domain: "case");
        var row = Assert.Single(Assert.IsType<PagedResponse<UserNotificationDto>>(Assert.IsType<OkObjectResult>(visible.Result).Value).Items);
        Assert.False(row.ToastEnabled);

        clientCase.IsHiddenFromExecutor = true;
        var hiddenRevision = await AddPostalRevisionAsync(db, entry, "ready");
        await service.NotifyPostalStatusAsync(clientCase.Id, hiddenRevision);
        Assert.Equal(2, await db.UserNotifications.CountAsync());
        Assert.Equal(0, await new CaseDocumentNotificationDispatchProcessor(db, service).ProcessBatchAsync(default));
        Assert.Empty(realtime.Notifications);
        var hidden = await controller.GetNotifications("all", null, null);
        Assert.Empty(Assert.IsType<PagedResponse<UserNotificationDto>>(Assert.IsType<OkObjectResult>(hidden.Result).Value).Items);
        var count = await controller.GetUnreadCount(default);
        Assert.Equal(0, Assert.IsType<int>(Assert.IsType<OkObjectResult>(count.Result).Value));
        Assert.IsType<NotFoundResult>((await controller.MarkRead(row.Id, default)).Result);
    }

    [Fact]
    public async Task PostalStatus_ReassignmentOrPermissionRemovalHidesExistingRowsAndUnreadCounters()
    {
        await using var db = await CreateContextAsync();
        var (owner, clientOwner, clientCase, entry) = await SeedPostalCaseAsync(db);
        var controller = CreateController(db, owner.Id);
        var permission = await db.RolePermissions.SingleAsync(p => p.RoleId == owner.RoleId && p.Section == RolePermissionCatalog.Cases);
        permission.ViewScope = DataVisibilityScope.All;
        var revision = await AddPostalRevisionAsync(db, entry, "delivered");
        await PostalService(db).NotifyPostalStatusAsync(clientCase.Id, revision);
        await AssertVisibleAsync(1);
        clientCase.ResponsibleUserId = clientOwner.Id;
        await db.SaveChangesAsync();
        await AssertVisibleAsync(0);
        clientCase.ResponsibleUserId = owner.Id;
        await db.SaveChangesAsync();
        await AssertVisibleAsync(1);
        permission.CanView = false;
        await db.SaveChangesAsync();
        await AssertVisibleAsync(0);
        db.RolePermissions.Remove(permission);
        await db.SaveChangesAsync();
        await AssertVisibleAsync(0);

        async Task AssertVisibleAsync(int expected)
        {
            var page = await controller.GetNotifications("all", null, null);
            Assert.Equal(expected, Assert.IsType<PagedResponse<UserNotificationDto>>(Assert.IsType<OkObjectResult>(page.Result).Value).Items.Count);
            var count = await controller.GetUnreadCount(default);
            Assert.Equal(expected, Assert.IsType<int>(Assert.IsType<OkObjectResult>(count.Result).Value));
            var menu = await controller.GetUnreadSummary(default);
            Assert.Equal(expected, Assert.IsType<MenuUnreadSummaryDto>(Assert.IsType<OkObjectResult>(menu.Result).Value).Notifications);
        }
    }

    [Fact]
    public async Task PostalStatus_RejectsStaleForeignAndUnknownRevisions()
    {
        await using var db = await CreateContextAsync();
        var (_, _, clientCase, entry) = await SeedPostalCaseAsync(db);
        var service = PostalService(db);
        var oldId = await AddPostalRevisionAsync(db, entry, "transit");
        var latestId = await AddPostalRevisionAsync(db, entry, "delivered");
        await service.NotifyPostalStatusAsync(clientCase.Id, oldId);
        await service.NotifyPostalStatusAsync(clientCase.Id + 1, latestId);
        var unknownId = await AddPostalRevisionAsync(db, entry, "untrusted");
        await service.NotifyPostalStatusAsync(clientCase.Id, unknownId);
        entry.Kind = "enforcement";
        var otherKindId = await AddPostalRevisionAsync(db, entry, "error");
        await service.NotifyPostalStatusAsync(clientCase.Id, otherKindId);
        Assert.False(await db.UserNotifications.AnyAsync());
        Assert.False(await db.CaseDocumentNotificationDispatches.AnyAsync());
    }

    private static NotificationService PostalService(PaymentContext db, IRealtimeNotificationPublisher? realtime = null)
        => NotificationServiceTests.CreateService(db, new NotificationServiceTests.RecordingEmailService(),
            new NotificationServiceTests.RecordingTelegramService(), realtime);

    private static async Task<(User Owner, User ClientOwner, ClientCase Case, CaseJournalEntry Entry)> SeedPostalCaseAsync(PaymentContext db)
    {
        var owner = await CreateUserAsync(db, "owner@example.invalid");
        var clientOwner = await CreateUserAsync(db, "client-owner@example.invalid");
        foreach (var user in new[] { owner, clientOwner })
            db.RolePermissions.Add(new RolePermission { RoleId = user.RoleId, Section = RolePermissionCatalog.Cases, CanView = true });
        var client = CreateClient("Скрытый клиент");
        client.ResponsibleUserId = clientOwner.Id;
        var clientCase = CreateCase(client, "Скрытая тема дела");
        clientCase.ResponsibleUserId = owner.Id;
        db.ClientCases.Add(clientCase);
        await db.SaveChangesAsync();
        var entry = new CaseJournalEntry { ClientCaseId = clientCase.Id, Kind = "postal" };
        await AddPostalRevisionAsync(db, entry, "registered");
        return (owner, clientOwner, clientCase, entry);
    }

    private static async Task<int> AddPostalRevisionAsync(PaymentContext db, CaseJournalEntry entry, string status, int authorId = 0)
    {
        var revision = new CaseJournalRevision
        {
            Entry = entry,
            Version = ++entry.CurrentVersion,
            Status = status,
            AuthorId = authorId,
            AuthorName = "Скрытый автор",
            Subject = "Скрытая тема отправления",
            TrackingNumber = "12345678901234",
            Correspondent = "Скрытый получатель",
            SearchText = "Скрытый текст",
            RequestHash = "synthetic",
            OperationId = Guid.NewGuid(),
            CreatedAt = DateTime.UtcNow,
            OccurredAt = DateTime.UtcNow
        };
        db.CaseJournalRevisions.Add(revision);
        await db.SaveChangesAsync();
        return revision.Id;
    }
}
