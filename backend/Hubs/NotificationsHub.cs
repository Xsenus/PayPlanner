using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.SignalR;
using PayPlanner.Api.Data;
using PayPlanner.Api.Services.Security;

namespace PayPlanner.Api.Hubs;

[Authorize]
public sealed class NotificationsHub(PaymentContext db, TimeProvider? clock = null) : Hub
{
    public const string Path = "/hubs/notifications";
    public const string UserNotificationCreatedEvent = "userNotificationCreated";
    public const string TaskJournalChangedEvent = "taskJournalChanged";
    public const string TaskJournalSettingsChangedEvent = "taskJournalSettingsChanged";
    public const string RolePermissionsChangedEvent = "rolePermissionsChanged";
    public const string UserRoleChangedEvent = "userRoleChanged";

    public static string UserGroup(int userId) => $"user:{userId}";

    public override async Task OnConnectedAsync()
    {
        var membership = await RealtimeSessionGroups.ConnectionAsync(db, Context.User, false,
            (clock ?? TimeProvider.System).GetUtcNow().UtcDateTime, Context.ConnectionAborted);
        if (membership is null)
        {
            Context.Abort();
            return;
        }

        // The per-user group is reserved for payload-free invalidation signals.
        await Groups.AddToGroupAsync(Context.ConnectionId, UserGroup(membership.Value.UserId), Context.ConnectionAborted);
        await Groups.AddToGroupAsync(Context.ConnectionId, membership.Value.Group, Context.ConnectionAborted);
        await base.OnConnectedAsync();
    }
}
