using System.Text.RegularExpressions;
using Xunit;

namespace PayPlanner.Api.Tests;

public class CalendarNotificationInventoryTests
{
    [Fact]
    public void CalendarTaskMutationEndpoints_KeepNotificationsAndExternalSync()
    {
        var controllerSource = ReadSourceFile("backend", "Controllers", "TasksController.cs");

        AssertMethodContains(
            controllerSource,
            "CreateTask",
            "NotifyTaskAssignedAsync",
            "NotifyTaskScheduleConflictIfNeededAsync",
            "SafeSyncExternalCalendarTaskAsync");

        Assert.Matches(
            """\[HttpPut\("\{id:int\}"\)\]\s+public\s+Task<ActionResult<TaskJournalItemDto>>\s+UpdateTask\([^)]*\)\s*=>\s*UpdateTaskCoreAsync\(id, request, previewOnly: false, ct\);""",
            controllerSource);
        AssertMethodContains(controllerSource, "PreviewTaskSchedule",
            "UpdateTaskCoreAsync(id, request, previewOnly: true, ct)");
        AssertMethodContains(
            controllerSource,
            "UpdateTaskCoreAsync",
            "NotifyTaskChangedAsync",
            "NotifyTaskReassignedAsync",
            "NotifyTaskCancelledAsync",
            "NotifyTaskScheduleConflictIfNeededAsync",
            "SafeSyncExternalCalendarTaskAsync");

        Assert.Matches(
            """\[HttpPatch\("\{id:int\}/status"\)\]\s+public\s+Task<ActionResult<TaskJournalItemDto>>\s+UpdateStatus\([^)]*\)\s*=>\s*UpdateStatusCoreAsync\(id, request, null, ct\);""",
            controllerSource);
        Assert.Matches(
            """\[HttpPost\("\{id:int\}/completion-exception"\)\]\s+public\s+Task<ActionResult<TaskJournalItemDto>>\s+CompleteWithoutApproval\([^)]*\)\s*=>\s*UpdateStatusCoreAsync\(id, new UpdateTaskJournalStatusRequest \{ Status = "done", Result = request.Result \},\s*request, ct\);""",
            controllerSource);
        AssertMethodContains(
            controllerSource,
            "UpdateStatusCoreAsync",
            "NotifyTaskChangedAsync",
            "NotifyTaskCancelledAsync",
            "SafeSyncExternalCalendarTaskAsync");

        AssertMethodContains(
            controllerSource,
            "BulkUpdateTasks",
            "NotifyTaskChangedAsync",
            "NotifyTaskReassignedAsync",
            "NotifyTaskCancelledAsync",
            "NotifyTaskScheduleConflictIfNeededAsync",
            "SafeSyncExternalCalendarTaskAsync");

        AssertMethodContains(
            controllerSource,
            "UpdateApproval",
            "NotifyTaskApprovalDecisionAsync",
            "SafeSyncExternalCalendarTaskAsync");

        foreach (var method in new[] { "CreateTask", "UpdateTaskCoreAsync", "UpdateStatusCoreAsync", "BulkUpdateTasks", "UpdateApproval" })
        {
            AssertMethodContains(controllerSource, method,
                "new TaskStatusNotificationOutbox", "_db.TaskStatusNotificationOutboxes.Add(statusNotification)",
                "StatusTransitionToken = entity.StatusTransitionToken", "\"approval\"",
                "new TaskStatusNotificationDispatchProcessor", "processor.ProcessAsync(");
        }

        foreach (var method in new[] { "UpdateTaskCoreAsync", "UpdateStatusCoreAsync", "BulkUpdateTasks" })
        {
            AssertMethodContains(controllerSource, method,
                "TaskCompletionNotificationPolicy.CoalescedEventType",
                "TaskCompletionNotificationPolicy.OrdinaryEventType");
        }
        AssertMethodContains(controllerSource, "UpdateApproval",
            "EventType = notifyNextApprover ? \"approval\" : TaskCompletionNotificationPolicy.ApprovalEventType");

        var dispatcherSource = ReadSourceFile("backend", "Services", "Notifications", "TaskStatusNotificationDispatchProcessor.cs");
        AssertMethodContains(dispatcherSource, "ProcessAsync",
            "item.EventType == \"approval\"", "notifications.NotifyApprovalForEventAsync",
            "notifications.NotifyCompletionForEventAsync", "item.EventKey", "task.StatusTransitionToken",
            "TaskCompletionNotificationPolicy.OrdinaryEventType", "TaskCompletionNotificationPolicy.CoalescedEventType",
            "TaskCompletionNotificationPolicy.ApprovalEventType", "notifications.NotifyApprovalCompletionForEventAsync",
            "TaskCompletionNotificationPolicy.OriginForEventType(item.EventType)");

        foreach (var method in new[] { "DeleteTask", "BulkDeleteTasks" })
        {
            AssertMethodContains(controllerSource, method,
                "DeleteTaskForConnectedUsersAsync",
                "PrepareTaskDeletionNotificationAsync",
                "deleteTransaction.CommitAsync",
                "sendSms(ct)",
                "PublishTaskJournalChangedAsync");
        }

        var notificationSource = ReadSourceFile("backend", "Services", "Notifications", "NotificationService.cs");
        Assert.Matches(
            """PrepareTaskDeletionNotificationAsync\([^)]*\)\s*=>\s*NotifyTaskCancellationAsync\(task, actorName, actorUserId, "Удалена", smsAfterCommit, cancellationToken\);""",
            notificationSource);
        AssertMethodContains(notificationSource, "NotifyTaskCancellationAsync",
            "UserNotificationTypes.TaskCancelled", "StageTaskDeletionSms");
    }

    [Fact]
    public void CalendarAccessAndExternalSyncWarnings_KeepRealtimeNotificationPaths()
    {
        var rolePermissionsSource = ReadSourceFile("backend", "Controllers", "RolePermissionsController.cs");
        var coordinatorSource = ReadSourceFile("backend", "Services", "ExternalCalendarSyncCoordinator.cs");
        var googleBackgroundSource = ReadSourceFile("backend", "Services", "GoogleCalendarBackgroundSyncService.cs");
        var yandexBackgroundSource = ReadSourceFile("backend", "Services", "YandexCalendarBackgroundSyncService.cs");

        Assert.Contains("NotifyCalendarAccessChangedAsync", rolePermissionsSource, StringComparison.Ordinal);
        Assert.Contains("NotifyCalendarWarningAsync", coordinatorSource, StringComparison.Ordinal);
        Assert.Contains("NotifyExternalCalendarSyncWarningAsync", coordinatorSource, StringComparison.Ordinal);
        Assert.Contains("NotifyExternalCalendarSyncWarningAsync", googleBackgroundSource, StringComparison.Ordinal);
        Assert.Contains("NotifyExternalCalendarSyncWarningAsync", yandexBackgroundSource, StringComparison.Ordinal);
    }

    private static void AssertMethodContains(string source, string methodName, params string[] expectedTokens)
    {
        var body = ExtractMethodBody(source, methodName);
        foreach (var token in expectedTokens)
        {
            Assert.Contains(token, body, StringComparison.Ordinal);
        }
    }

    private static string ExtractMethodBody(string source, string methodName)
    {
        var methodMatch = Regex.Match(
            source,
            $@"\b(?:public|private|protected|internal)\s+(?:[\w<>?,\[\].]+\s+)+{Regex.Escape(methodName)}\s*\(",
            RegexOptions.CultureInvariant);
        Assert.True(methodMatch.Success, $"Method {methodName} was not found.");

        var bodyStart = source.IndexOf('{', methodMatch.Index);
        Assert.True(bodyStart >= 0, $"Method {methodName} body start was not found.");

        var depth = 0;
        for (var index = bodyStart; index < source.Length; index++)
        {
            if (source[index] == '{')
            {
                depth++;
            }
            else if (source[index] == '}')
            {
                depth--;
                if (depth == 0)
                {
                    return source[bodyStart..(index + 1)];
                }
            }
        }

        throw new InvalidOperationException($"Method {methodName} body end was not found.");
    }

    private static string ReadSourceFile(params string[] pathParts)
        => File.ReadAllText(Path.Combine(ResolveRepositoryRoot(), Path.Combine(pathParts)));

    private static string ResolveRepositoryRoot()
    {
        var directory = TestRepository.FindDirectory();
        while (directory is not null)
        {
            if (File.Exists(Path.Combine(directory.FullName, "backend", "PayPlanner.Api.csproj")))
            {
                return directory.FullName;
            }

            directory = directory.Parent;
        }

        throw new InvalidOperationException("Repository root was not found.");
    }
}
