using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services.Notifications;
using Xunit;

namespace PayPlanner.Api.Tests;

internal static class RequestChatDeliveryScenario
{
    public static async Task<UserNotification> CreateAsync(PaymentContext db, int recipientId)
    {
        var recipient = await db.Users.SingleAsync(user => user.Id == recipientId);
        var owner = new User
        {
            Email = "owner@example.test",
            FullName = "Owner",
            PasswordHash = "test",
            RoleId = recipient.RoleId,
            IsActive = true,
            IsApproved = true
        };
        var client = new Client { Name = "Client" };
        var status = new SalesRequestStatus { Key = "request-chat", Title = "Initial" };
        db.AddRange(owner, client, status, new RolePermission
        {
            RoleId = recipient.RoleId,
            Section = RolePermissionCatalog.Tasks,
            CanView = true,
            ViewScope = DataVisibilityScope.All
        }, new RolePermission
        {
            RoleId = recipient.RoleId,
            Section = RolePermissionCatalog.Requests,
            CanView = true,
            ViewScope = DataVisibilityScope.All
        });
        await db.SaveChangesAsync();
        var request = new SalesRequest
        {
            ClientId = client.Id,
            StatusId = status.Id,
            Summary = "Request",
            ResponsibleUserId = owner.Id,
            CreatedByUserId = owner.Id
        };
        db.SalesRequests.Add(request);
        await db.SaveChangesAsync();

        var thread = new InternalChatThread
        {
            Kind = InternalChatThreadKinds.Task,
            Name = "Private discussion",
            TaskJournalItem = new TaskJournalItem
            {
                ObjectName = "Request",
                Title = "Private task",
                AuthorUserId = owner.Id,
                AssigneeUserId = recipientId,
                SalesRequestId = request.Id,
                DueAt = DateTime.UtcNow.AddDays(1)
            },
            Members = [new InternalChatMember { UserId = recipientId }]
        };
        db.InternalChatThreads.Add(thread);
        await db.SaveChangesAsync();

        // The new task remains accessible even after access to the original chat is revoked.
        var notification = new UserNotification
        {
            RecipientUserId = recipientId,
            EventKey = $"chat:1:{recipientId}:task-created",
            Type = UserNotificationTypes.ChatTaskCreated,
            ObjectType = "internalChat",
            ObjectId = thread.Id,
            Title = thread.Name,
            BodyPreview = "Private preview",
            TaskJournalItem = new TaskJournalItem
            {
                ObjectName = "Case",
                Title = "New task",
                AuthorUserId = owner.Id,
                AssigneeUserId = recipientId,
                DueAt = DateTime.UtcNow.AddDays(1)
            }
        };
        db.UserNotifications.Add(notification);
        await db.SaveChangesAsync();
        return notification;
    }

    public static async Task RevokeAsync(PaymentContext db, int recipientId)
    {
        var roleId = await db.Users.Where(user => user.Id == recipientId).Select(user => user.RoleId).SingleAsync();
        Assert.Equal(1, await db.RolePermissions
            .Where(permission => permission.RoleId == roleId && permission.Section == RolePermissionCatalog.Requests)
            .ExecuteUpdateAsync(set => set.SetProperty(permission => permission.CanView, false)));
    }
}
