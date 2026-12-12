namespace PayPlanner.Api.Services;

public interface IExternalCalendarSyncCoordinator
{
    Task SyncTaskForConnectedUsersAsync(int taskId, string sourceProvider = "crm", CancellationToken cancellationToken = default);
    async Task<IReadOnlyList<CalendarTaskDispatchFailure>> DispatchTaskForConnectedUsersAsync(
        int taskId, string sourceProvider, CancellationToken cancellationToken = default)
    {
        await SyncTaskForConnectedUsersAsync(taskId, sourceProvider, cancellationToken);
        return [];
    }

    Task DeleteTaskForConnectedUsersAsync(int taskId, string sourceProvider = "crm", CancellationToken cancellationToken = default);
    Task CleanupDeletedUserAsync(int userId, int actorUserId, CancellationToken cancellationToken = default);
    Task HandleUserAccessRevokedAsync(int userId, int actorUserId, CancellationToken cancellationToken = default);
}
