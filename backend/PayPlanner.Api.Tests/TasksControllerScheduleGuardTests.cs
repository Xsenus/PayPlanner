using System.Globalization;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Models.Responses;
using Xunit;

namespace PayPlanner.Api.Tests;

public partial class TasksControllerTests
{
    [Theory]
    [InlineData(false, false)]
    [InlineData(false, true)]
    [InlineData(true, false)]
    [InlineData(true, true)]
    public async Task ScheduleGuard_RequiresConfirmationBeforeMovingOrExtending(bool resize, bool preview)
    {
        await using var db = await CreateContextAsync();
        var (actor, task, busy, request) = await SeedScheduleConflictAsync(db, resize);
        var originalDueAt = task.DueAt;
        var notifications = new RecordingNotificationService();
        var realtime = new RecordingRealtimeNotificationPublisher();
        var controller = CreateController(db, notifications, actor, realtimePublisher: realtime);

        // Cancel at either stage. Neither the preview nor a rejected PUT may save the draft.
        var response = preview
            ? (await controller.PreviewTaskSchedule(task.Id, request, default)).Result
            : (await controller.UpdateTask(task.Id, request, default)).Result;
        var token = ReadScheduleConfirmation(response, preview, busy);
        await AssertScheduleUnchangedAsync(db, task.Id, originalDueAt, notifications);
        Assert.Equal(0, realtime.TaskJournalChangeCount);

        db.ChangeTracker.Clear();
        request.ScheduleConfirmationToken = token;
        var saved = await CreateController(db, notifications, actor, realtimePublisher: realtime)
            .UpdateTask(task.Id, request, default);

        Assert.IsType<OkObjectResult>(saved.Result);
        var row = await db.TaskJournalItems.AsNoTracking().SingleAsync(item => item.Id == task.Id);
        Assert.Equal(request.DueAt, row.DueAt);
        Assert.Equal(resize ? 90 : 60, row.PlannedDurationMinutes);
        Assert.Equal(1, await db.TaskJournalComments.CountAsync(comment => comment.TaskJournalItemId == task.Id));
        Assert.Equal(1, realtime.TaskJournalChangeCount);
        var notice = Assert.Single(notifications.ScheduleConflictTasks);
        Assert.Equal(task.Id, notice.TaskId);
        Assert.Equal(busy.Id, Assert.Single(notice.ConflictIds));
    }

    [Theory]
    [InlineData("actor")]
    [InlineData("slot")]
    [InlineData("duration")]
    [InlineData("version")]
    [InlineData("assignees")]
    [InlineData("conflicts")]
    public async Task ScheduleGuard_ChangedProposalOrScheduleRequiresFreshConsent(string change)
    {
        await using var db = await CreateContextAsync();
        var (actor, task, busy, request) = await SeedScheduleConflictAsync(db);
        var originalDueAt = task.DueAt;
        var notifications = new RecordingNotificationService();
        var preview = await CreateController(db, notifications, actor).PreviewTaskSchedule(task.Id, request, default);
        request.ScheduleConfirmationToken = ReadScheduleConfirmation(preview.Result, true, busy);

        switch (change)
        {
            case "actor":
                actor = await CreateAdminUserAsync(db, "second-manager@example.test", "Другой руководитель");
                break;
            case "slot":
                request.DueAt = request.DueAt.AddMinutes(15);
                break;
            case "duration":
                request.PlannedDurationMinutes = 75;
                break;
            case "version":
                await db.TaskJournalItems.Where(item => item.Id == task.Id)
                    .ExecuteUpdateAsync(set => set.SetProperty(item => item.UpdatedAt, DateTime.UtcNow.AddMinutes(1)));
                break;
            case "assignees":
                var extra = await CreateTaskUserAsync(db, "coassignee@example.test", "Соисполнитель", canEdit: true);
                request.Participants.Add(new TaskJournalParticipantRequest { Role = "assignee", UserId = extra.Id });
                break;
            case "conflicts":
                await CreateTaskAsync(db, actor.Id, task.ClientId, task.AssigneeUserId, dueAt: request.DueAt.AddMinutes(15));
                break;
        }

        db.ChangeTracker.Clear();
        var result = await CreateController(db, notifications, actor).UpdateTask(task.Id, request, default);
        var fresh = ReadScheduleConfirmation(result.Result, false, busy);
        Assert.NotEqual(request.ScheduleConfirmationToken, fresh);
        await AssertScheduleUnchangedAsync(db, task.Id, originalDueAt, notifications);
    }

    [Theory]
    [InlineData("before")]
    [InlineData("after")]
    [InlineData("same-name")]
    [InlineData("done")]
    [InlineData("cancelled")]
    [InlineData("shorten")]
    public async Task ScheduleGuard_NoConfirmationForFreeSlotOrShorterDuration(string scenario)
    {
        await using var db = await CreateContextAsync();
        var (actor, task, busy, request) = await SeedScheduleConflictAsync(db);
        switch (scenario)
        {
            case "before": busy.DueAt = request.DueAt.AddMinutes(-60); break;
            case "after": busy.DueAt = request.DueAt.AddMinutes(60); break;
            case "same-name":
                var other = await CreateTaskUserAsync(db, "other@example.test", busy.AssigneeName, canEdit: true);
                busy.AssigneeUserId = other.Id;
                break;
            case "done":
            case "cancelled":
                busy.Status = scenario;
                break;
            case "shorten":
                busy.DueAt = task.DueAt.AddMinutes(15);
                request.DueAt = task.DueAt;
                request.PlannedDurationMinutes = 30;
                break;
        }
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        var controller = CreateController(db, new RecordingNotificationService(), actor);
        var preview = await controller.PreviewTaskSchedule(task.Id, request, default);
        var data = JsonSerializer.SerializeToElement(Assert.IsType<OkObjectResult>(preview.Result).Value, ScheduleJsonOptions);
        Assert.Equal(JsonValueKind.Null, data.GetProperty("scheduleConfirmationToken").ValueKind);
        Assert.False(await db.TaskJournalComments.AnyAsync());
        db.ChangeTracker.Clear();

        // A legacy client can still save an unambiguous change without either optional field.
        request.ExpectedPlannedDurationMinutes = null;
        Assert.IsType<OkObjectResult>((await controller.UpdateTask(task.Id, request, default)).Result);
        var updated = await db.TaskJournalItems.AsNoTracking().SingleAsync(item => item.Id == task.Id);
        Assert.Equal(request.DueAt, updated.DueAt);
        Assert.Equal(request.PlannedDurationMinutes, updated.PlannedDurationMinutes);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task ScheduleGuard_IncludesAdditionalAssigneesOnEitherSide(bool onDraft)
    {
        await using var db = await CreateContextAsync();
        var (actor, task, busy, request) = await SeedScheduleConflictAsync(db);
        var other = await CreateTaskUserAsync(db, "extra@example.test", "Соисполнитель", canEdit: true);
        busy.AssigneeUserId = other.Id;
        busy.AssigneeName = other.FullName;
        if (onDraft)
            request.Participants.Add(new TaskJournalParticipantRequest { Role = "assignee", UserId = other.Id });
        else
            busy.Participants.Add(new TaskJournalParticipant
            {
                UserId = task.AssigneeUserId,
                DisplayName = task.AssigneeName,
                Role = "assignee"
            });
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        var result = await CreateController(db, new RecordingNotificationService(), actor).UpdateTask(task.Id, request, default);
        ReadScheduleConfirmation(result.Result, false, busy);
    }

    [Theory]
    [InlineData("staleSchedule")]
    [InlineData("staleDeadline")]
    [InlineData("deadlineRequestRequired")]
    [InlineData("deadlineRequestRequired", true)]
    [InlineData("revoked")]
    public async Task ScheduleGuard_ConsentDoesNotOverrideCurrentPermissionsOrVersion(string reason, bool resize = false)
    {
        await using var db = await CreateContextAsync();
        var (actor, task, busy, request) = await SeedScheduleConflictAsync(db, resize, selfAssigned: reason == "deadlineRequestRequired");
        var originalDueAt = task.DueAt;
        var notifications = new RecordingNotificationService();
        var preview = await CreateController(db, notifications, actor).PreviewTaskSchedule(task.Id, request, default);
        request.ScheduleConfirmationToken = ReadScheduleConfirmation(preview.Result, true, busy);

        switch (reason)
        {
            case "staleSchedule": request.ExpectedPlannedDurationMinutes = 45; break;
            case "staleDeadline": request.ExpectedDueAt = originalDueAt.AddMinutes(-15); break;
            case "deadlineRequestRequired":
                var reviewer = await CreateAdminUserAsync(db, "review@example.test", "Руководитель");
                await EnableDirectDeadlinePolicyAsync(db, reviewer.Id);
                break;
            case "revoked":
                var reader = await CreateTaskUserAsync(db, "reader@example.test", "Читатель", canEdit: false);
                await db.Users.Where(user => user.Id == actor.Id)
                    .ExecuteUpdateAsync(set => set.SetProperty(user => user.RoleId, reader.RoleId));
                break;
        }

        db.ChangeTracker.Clear();
        var response = await CreateController(db, notifications, actor).UpdateTask(task.Id, request, default);
        if (reason == "revoked")
            Assert.IsType<ForbidResult>(response.Result);
        else
        {
            var result = Assert.IsAssignableFrom<ObjectResult>(response.Result);
            Assert.Equal(409, result.StatusCode);
            Assert.Equal(reason, JsonSerializer.SerializeToElement(result.Value, ScheduleJsonOptions).GetProperty("code").GetString());
        }
        await AssertScheduleUnchangedAsync(db, task.Id, originalDueAt, notifications);
    }

    [Theory]
    [InlineData(65, 64, true)]
    [InlineData(65, 65, false)]
    [InlineData(53, 53, false)]
    [InlineData(1500, 1499, true)]
    [InlineData(1500, 1500, false)]
    public async Task ScheduleGuard_UsesStoredMinutesOnBothSides(int minutes, int distance, bool overlaps)
    {
        await using var db = await CreateContextAsync();
        var (actor, task, busy, request) = await SeedScheduleConflictAsync(db);
        task.PlannedDurationMinutes = busy.PlannedDurationMinutes = minutes;
        request.ExpectedPlannedDurationMinutes = minutes;
        request.PlannedDurationMinutes = null;
        var notifications = new RecordingNotificationService();
        foreach (var offset in new[] { -distance, distance })
        {
            busy.DueAt = request.DueAt.AddMinutes(offset);
            await db.SaveChangesAsync();
            db.ChangeTracker.Clear();
            var result = await CreateController(db, notifications, actor).PreviewTaskSchedule(task.Id, request, default);
            var preview = Assert.IsType<TaskSchedulePreviewDto>(Assert.IsType<OkObjectResult>(result.Result).Value);
            Assert.Equal(overlaps, !string.IsNullOrWhiteSpace(preview.ScheduleConfirmationToken));
            var saved = await db.TaskJournalItems.AsNoTracking().SingleAsync(row => row.Id == task.Id);
            Assert.Equal(minutes, saved.PlannedDurationMinutes);
            Assert.Equal(task.DueAt, saved.DueAt);
            busy = await db.TaskJournalItems.SingleAsync(row => row.Id == busy.Id);
        }
        Assert.Empty(notifications.ScheduleConflictTasks);
        Assert.Empty(notifications.ChangedTasks);
    }

    [Fact]
    public async Task ScheduleGuard_DoesNotResizeWhenLegacyClientOmitsDuration()
    {
        await using var db = await CreateContextAsync();
        var (actor, task, busy, request) = await SeedScheduleConflictAsync(db);
        task.PlannedDurationMinutes = 30;
        busy.DueAt = request.DueAt.AddMinutes(30);
        request.PlannedDurationMinutes = request.ExpectedPlannedDurationMinutes = null;
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        var response = await CreateController(db, new RecordingNotificationService(), actor)
            .UpdateTask(task.Id, request, default);
        Assert.IsType<OkObjectResult>(response.Result);
        var saved = await db.TaskJournalItems.AsNoTracking().SingleAsync(row => row.Id == task.Id);
        Assert.Equal(30, saved.PlannedDurationMinutes);
        Assert.Equal(request.DueAt, saved.DueAt);
    }

    [Fact]
    public async Task ScheduleGuard_StaleVersionBlocksPreviewAndSaveEvenIfTheSlotIsFree()
    {
        await using var db = await CreateContextAsync();
        var (actor, task, _, request) = await SeedScheduleConflictAsync(db);
        request.DueAt = request.DueAt.AddDays(1);
        request.ExpectedScheduleVersion = task.CreatedAt.AddMinutes(-1);
        var notifications = new RecordingNotificationService();
        var controller = CreateController(db, notifications, actor);
        Assert.IsType<ConflictObjectResult>((await controller.PreviewTaskSchedule(task.Id, request, default)).Result);
        db.ChangeTracker.Clear();
        Assert.IsType<ConflictObjectResult>((await controller.UpdateTask(task.Id, request, default)).Result);
        await AssertScheduleUnchangedAsync(db, task.Id, task.DueAt, notifications);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task ScheduleGuard_ConcurrentEditorAlreadyChoseSameTarget(bool resize)
    {
        await using var db = await CreateContextAsync();
        var (actor, task, _, request) = await SeedScheduleConflictAsync(db, resize);
        task.DueAt = request.DueAt;
        task.PlannedDurationMinutes = request.PlannedDurationMinutes!.Value;
        task.Title = "Изменено другим сотрудником";
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        var controller = CreateController(db, new RecordingNotificationService(), actor);
        var response = await controller.UpdateTask(task.Id, request, default);
        var rejected = Assert.IsType<ConflictObjectResult>(response.Result);
        var error = JsonSerializer.SerializeToElement(rejected.Value, ScheduleJsonOptions);
        Assert.Equal(resize ? "staleSchedule" : "staleDeadline", error.GetProperty("code").GetString());
        Assert.Equal(task.Title, await db.TaskJournalItems.AsNoTracking().Where(row => row.Id == task.Id)
            .Select(row => row.Title).SingleAsync());
        Assert.False(await db.TaskJournalComments.AnyAsync());
    }

    private static async Task<(User Actor, TaskJournalItem Task, TaskJournalItem Busy, UpsertTaskJournalItemRequest Request)>
        SeedScheduleConflictAsync(PaymentContext db, bool resize = false, bool selfAssigned = false)
    {
        var actor = await CreateAdminUserAsync(db, "schedule-admin@example.test", "Автор");
        var worker = selfAssigned ? actor : await CreateTaskUserAsync(db, "worker@example.test", "Исполнитель", canEdit: true);
        var client = await CreateClientAsync(db, "Тестовый клиент");
        var target = DateTime.UtcNow.Date.AddDays(7).AddMinutes(15);
        var task = await CreateTaskAsync(db, actor.Id, client.Id, worker.Id, dueAt: resize ? target : target.AddDays(-2));
        // The move overlaps the previous day. The resize starts in a free hour and extends into the next.
        var busy = await CreateTaskAsync(db, actor.Id, client.Id, worker.Id, dueAt: target.AddMinutes(resize ? 60 : -30));
        task.AssigneeName = busy.AssigneeName = worker.FullName;
        busy.Title = "PRIVATE_OTHER_TASK";
        await db.SaveChangesAsync();
        var request = DeadlineCardUpdate(task, task.DueAt, target);
        request.PlannedDurationMinutes = resize ? 90 : 60;
        request.ExpectedPlannedDurationMinutes = task.PlannedDurationMinutes;
        return (actor, task, busy, request);
    }

    private static readonly JsonSerializerOptions ScheduleJsonOptions = new(JsonSerializerDefaults.Web);

    private static string ReadScheduleConfirmation(IActionResult? response, bool preview, TaskJournalItem busy)
    {
        var result = Assert.IsAssignableFrom<ObjectResult>(response);
        Assert.Equal(preview ? 200 : 409, result.StatusCode);
        var data = JsonSerializer.SerializeToElement(result.Value, ScheduleJsonOptions);
        if (!preview)
        {
            Assert.Equal("scheduleConflict", data.GetProperty("code").GetString());
            var message = Assert.IsType<string>(data.GetProperty("message").GetString());
            Assert.False(string.IsNullOrWhiteSpace(message));
            Assert.DoesNotContain(busy.Id.ToString(CultureInfo.InvariantCulture), message, StringComparison.Ordinal);
        }
        Assert.DoesNotContain(busy.Title, data.GetRawText(), StringComparison.Ordinal);
        Assert.All(data.EnumerateObject(), field =>
            Assert.True(field.Name == "scheduleConfirmationToken" || (!preview && (field.Name is "code" or "message"))));
        var token = Assert.IsType<string>(data.GetProperty("scheduleConfirmationToken").GetString());
        Assert.False(string.IsNullOrWhiteSpace(token));
        return token;
    }

    private static async Task AssertScheduleUnchangedAsync(
        PaymentContext db, int taskId, DateTime originalDueAt, RecordingNotificationService notifications)
    {
        var row = await db.TaskJournalItems.AsNoTracking().SingleAsync(item => item.Id == taskId);
        Assert.Equal(originalDueAt, row.DueAt);
        Assert.Equal(60, row.PlannedDurationMinutes);
        Assert.False(await db.TaskJournalComments.AnyAsync(comment => comment.TaskJournalItemId == taskId));
        Assert.Empty(notifications.ScheduleConflictTasks);
        Assert.Empty(notifications.ChangedTasks);
        Assert.Empty(notifications.ReassignedTasks);
    }
}
