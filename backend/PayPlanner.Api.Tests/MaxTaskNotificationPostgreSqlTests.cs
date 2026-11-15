using Microsoft.AspNetCore.DataProtection;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services.Notifications;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed partial class MaxOutboxQuotaPostgreSqlTests
{
    [Theory]
    [InlineData("participant", true)]
    [InlineData("department", true)]
    [InlineData("all", true)]
    [InlineData("admin", true)]
    [InlineData("foreign", false)]
    [InlineData("sales", false)]
    [InlineData("observer-switch", true)]
    public async Task ShortTaskMessageUsesFreshDatabaseVisibilityOnPostgreSql(string scope, bool allowed)
    {
        await using var lease = await databases.CreateDatabaseAsync("pp_max_task_access_");
        var options = new DbContextOptionsBuilder<PostgreSqlPaymentContext>().UseNpgsql(lease.ConnectionString).Options;
        await using var db = new PostgreSqlPaymentContext(options, useObjectAuditModel: false);
        var clock = new MutableTimeProvider(new DateTimeOffset(2026, 10, 23, 12, 0, 0, TimeSpan.Zero));
        var settings = new FixedMaxSettings();
        var protection = new EphemeralDataProtectionProvider();
        var role = new Role { Name = scope == "admin" ? "admin" : "max-reader" };
        var user = new User { Email = "max-reader@fixture.local", FullName = "MAX reader", PasswordHash = "unused", Role = role, IsActive = true, IsApproved = true, Department = "same department" };
        var colleague = new User { Email = "colleague@fixture.local", FullName = "Colleague", PasswordHash = "unused", Role = role, IsActive = true, IsApproved = true, Department = "same department" };
        db.Users.AddRange(user, colleague);
        await db.SaveChangesAsync();
        db.RolePermissions.Add(new RolePermission
        {
            RoleId = role.Id,
            Section = RolePermissionCatalog.Tasks,
            CanView = true,
            ViewScope = scope == "department" ? DataVisibilityScope.Department : scope == "all" ? DataVisibilityScope.All : DataVisibilityScope.Own
        });
        var task = new TaskJournalItem
        {
            Title = "Разрешённая задача PostgreSQL",
            ObjectName = "Synthetic",
            DueAt = clock.Now.UtcDateTime.AddDays(1),
            AssigneeUserId = colleague.Id,
            SalesRequestId = scope == "sales" ? 901 : null
        };
        if (scope is "sales" or "observer-switch") task.AssigneeUserId = user.Id;
        if (scope == "participant") task.Participants.Add(new TaskJournalParticipant { UserId = user.Id, DisplayName = user.FullName });
        db.TaskJournalItems.Add(task);
        db.MaxRecipientLinks.Add(new MaxRecipientLink
        {
            UserId = user.Id,
            MaxUserId = 7001,
            Status = MaxRecipientLinkStatuses.Verified,
            VerifiedAt = clock.Now.UtcDateTime,
            LinkTokenHash = Guid.NewGuid().ToString("N")
        });
        await db.SaveChangesAsync();
        var outbox = new MaxOutboxService(db, settings, protection, clock);
        var request = new MaxQueueRequest(user.Id, MaxMessengerScenarios.Notifications, new string('я', 240), "ignored",
            "Открыть задачу", $"https://crm.example.test/tasks/{task.Id}", UserNotificationTypes.TaskAssigned);
        int? observerMessageId = null;
        if (scope == "observer-switch")
        {
            request = request with { EventKey = $"task:{task.Id}:reassigned-to:{user.Id}:20261023114500000", TaskId = task.Id };
            db.UserNotifications.Add(new UserNotification
            {
                RecipientUserId = user.Id, Type = UserNotificationTypes.TaskAssigned, EventKey = request.EventKey,
                ObjectType = "task", ObjectId = task.Id, TaskJournalItemId = task.Id,
            });
            await db.SaveChangesAsync();
            var observerMessage = await outbox.QueueAsync(request with
            {
                EventKey = $"task:{task.Id}:reassigned-observer:{user.Id}:20261023113000000",
                NotificationType = UserNotificationTypes.TaskChanged,
            }, CancellationToken.None);
            observerMessageId = observerMessage.Id;
        }

        var queued = await outbox.QueueAsync(request, CancellationToken.None);
        db.ChangeTracker.Clear();
        var api = new BlockingMaxApi();
        api.Release.TrySetResult();
        var configuration = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?> { ["App:FrontendUrl"] = "https://crm.example.test/" }).Build();
        Assert.Equal(observerMessageId.HasValue ? 2 : 1, await new MaxOutboxProcessor(db, settings, api, protection, clock,
            NullLogger<MaxOutboxProcessor>.Instance, configuration).ProcessBatchAsync(CancellationToken.None));
        if (observerMessageId is int observerId)
        {
            var earlier = await db.MaxOutboxMessages.AsNoTracking().SingleAsync(x => x.Id == observerId);
            Assert.Equal(MaxOutboxStatuses.Cancelled, earlier.Status);
            Assert.Equal("task-reassignment-replaced", earlier.LastErrorCode);
        }
        var stored = await db.MaxOutboxMessages.AsNoTracking().SingleAsync(x => x.Id == queued.Id);
        Assert.Equal(allowed ? 1 : 0, api.Calls);
        Assert.Equal(allowed ? MaxOutboxStatuses.Sent : MaxOutboxStatuses.Cancelled, stored.Status);
    }
}
