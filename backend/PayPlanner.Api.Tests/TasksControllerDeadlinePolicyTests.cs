using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Services.Notifications;
using Xunit;

namespace PayPlanner.Api.Tests;

public partial class TasksControllerTests
{
    [Theory]
    [InlineData("done")]
    [InlineData("CANCELLED")]
    public async Task DirectDeadlinePolicy_RejectsNewRequestForClosedTask(string status)
    {
        await using var db = await CreateContextAsync();
        var executor = await CreateAdminUserAsync(db, "closed-deadline-executor@example.test", "Исполнитель");
        var reviewer = await CreateAdminUserAsync(db, "closed-deadline-reviewer@example.test", "Руководитель");
        var task = await CreateTaskAsync(db, executor.Id, null, executor.Id, status: status);
        await EnableDirectDeadlinePolicyAsync(db, reviewer.Id);
        var original = task.DueAt;
        var controller = CreateController(db, new RecordingNotificationService(), executor);

        var result = await controller.CreateDeadlineChangeRequest(task.Id, new CreateTaskJournalDeadlineChangeRequest
        {
            RequestedDueAt = original.AddHours(2),
            Reason = "Ожидаю документы.",
        }, default);

        Assert.IsType<ConflictObjectResult>(result.Result);
        Assert.Empty(await db.TaskJournalDeadlineChangeRequests.ToListAsync());
        Assert.Equal(original, task.DueAt);
    }

    [Fact]
    public async Task DirectDeadlinePolicy_SelfAssignedAdministratorMustRequestAndCannotDecide()
    {
        await using var db = await CreateContextAsync();
        var executor = await CreateAdminUserAsync(db, "deadline-self-admin@example.test", "Исполнитель");
        var reviewer = await CreateAdminUserAsync(db, "deadline-review-manager@example.test", "Руководитель");
        var client = await CreateClientAsync(db, "Клиент переноса");
        var task = await CreateTaskAsync(db, executor.Id, client.Id, executor.Id);
        await EnableDirectDeadlinePolicyAsync(db, reviewer.Id);
        var original = task.DueAt;
        var proposed = original.AddDays(2);
        var notifications = new RecordingNotificationService();
        var acting = CreateController(db, notifications, executor);

        var update = DeadlineCardUpdate(task, original, proposed);
        Assert.IsType<ConflictObjectResult>((await acting.UpdateTask(task.Id, update, default)).Result);
        Assert.IsType<ConflictObjectResult>((await acting.UpdateStatus(task.Id, new UpdateTaskJournalStatusRequest
        {
            Status = "inProgress",
            DueAt = proposed,
            ExpectedDueAt = original,
        }, default)).Result);
        Assert.IsType<OkObjectResult>((await acting.BulkUpdateTasks(new BulkUpdateTaskJournalItemsRequest
        {
            Ids = [task.Id],
            DueAt = proposed,
            ExpectedDueAtById = new() { [task.Id] = original },
        }, default)).Result);
        Assert.Equal(original, (await db.TaskJournalItems.AsNoTracking().SingleAsync()).DueAt);

        update.DueAt = original;
        update.Title = "Описание можно сохранить";
        Assert.IsType<OkObjectResult>((await acting.UpdateTask(task.Id, update, default)).Result);
        var requestBody = new CreateTaskJournalDeadlineChangeRequest { RequestedDueAt = proposed, Reason = "Нужны исходные данные." };
        Assert.IsType<CreatedResult>((await acting.CreateDeadlineChangeRequest(task.Id, requestBody, default)).Result);
        Assert.IsType<BadRequestObjectResult>((await acting.CreateDeadlineChangeRequest(task.Id, requestBody, default)).Result);
        var request = await db.TaskJournalDeadlineChangeRequests.AsNoTracking().SingleAsync();
        Assert.Equal(reviewer.Id, request.ReviewerUserId);
        Assert.Equal(original, (await db.TaskJournalItems.AsNoTracking().SingleAsync()).DueAt);

        var decision = new ApproveTaskJournalDeadlineChangeRequest { ApprovedDueAt = proposed };
        Assert.IsType<ForbidResult>((await acting.ApproveDeadlineChangeRequest(task.Id, request.Id, decision, default)).Result);
        var replacement = await CreateTaskUserAsync(db, "deadline-replacement@example.test", "Другой исполнитель", canEdit: true);
        var changeExecutor = DeadlineCardUpdate(task, original, original);
        changeExecutor.AssigneeUserId = replacement.Id;
        Assert.IsType<OkObjectResult>((await acting.UpdateTask(task.Id, changeExecutor, default)).Result);
        Assert.IsType<ForbidResult>((await acting.ApproveDeadlineChangeRequest(task.Id, request.Id, decision, default)).Result);
        var manager = CreateController(db, notifications, reviewer);
        Assert.IsType<OkObjectResult>((await manager.ApproveDeadlineChangeRequest(task.Id, request.Id, decision, default)).Result);
        Assert.Equal(proposed, (await db.TaskJournalItems.AsNoTracking().SingleAsync()).DueAt);
        var history = await db.TaskJournalDeadlineChangeRequests.AsNoTracking().SingleAsync();
        Assert.Equal(reviewer.Id, history.DecidedByUserId);
        Assert.NotNull(history.CreatedCommentId);
        Assert.NotNull(history.DecisionCommentId);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task DirectDeadlinePolicy_ChecksAdditionalAssigneesBeforeAndAfterSave(bool assignedInitially)
    {
        await using var db = await CreateContextAsync();
        var actor = await CreateAdminUserAsync(db, "deadline-extra-admin@example.test", "Редактор");
        var executor = await CreateTaskUserAsync(db, "deadline-other@example.test", "Исполнитель", canEdit: true);
        var task = await CreateTaskAsync(db, actor.Id, (await CreateClientAsync(db, "Клиент")).Id, executor.Id);
        if (assignedInitially)
            db.TaskJournalParticipants.Add(new TaskJournalParticipant { TaskJournalItemId = task.Id, UserId = actor.Id, Role = "assignee", DisplayName = "Редактор" });
        await EnableDirectDeadlinePolicyAsync(db, actor.Id);
        var original = task.DueAt;
        var update = DeadlineCardUpdate(task, original, original.AddHours(3));
        if (!assignedInitially) update.Participants.Add(new TaskJournalParticipantRequest { UserId = actor.Id, Role = "assignee" });
        var controller = CreateController(db, new RecordingNotificationService(), actor);

        Assert.IsType<ConflictObjectResult>((await controller.UpdateTask(task.Id, update, default)).Result);
        Assert.Equal(original, (await db.TaskJournalItems.AsNoTracking().SingleAsync()).DueAt);
        Assert.Equal(assignedInitially, await db.TaskJournalParticipants.AnyAsync(row => row.UserId == actor.Id));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task DirectDeadlinePolicy_ReroutesOnRevocationAndRejectsAStaleDecision(bool revokeRole)
    {
        await using var db = await CreateContextAsync();
        var author = await CreateTaskUserAsync(db, "deadline-author-revoked@example.test", "Автор", canEdit: true);
        var executor = await CreateTaskUserAsync(db, "deadline-executor@example.test", "Исполнитель", canEdit: true);
        var reviewer = await CreateAdminUserAsync(db, "deadline-fallback@example.test", "Руководитель");
        var task = await CreateTaskAsync(db, author.Id, (await CreateClientAsync(db, "Клиент")).Id, executor.Id);
        await EnableDirectDeadlinePolicyAsync(db, reviewer.Id);
        var original = task.DueAt;
        var proposed = original.AddDays(2);
        var notifications = new RecordingNotificationService();
        var acting = CreateController(db, notifications, executor);
        Assert.IsType<CreatedResult>((await acting.CreateDeadlineChangeRequest(task.Id, new CreateTaskJournalDeadlineChangeRequest
        {
            RequestedDueAt = proposed,
            Reason = "Изменилось расписание.",
        }, default)).Result);
        var request = await db.TaskJournalDeadlineChangeRequests.AsNoTracking().SingleAsync();
        Assert.Equal(author.Id, request.ReviewerUserId);

        if (revokeRole)
        {
            var permission = await db.RolePermissions.SingleAsync(item => item.RoleId == author.RoleId && item.CanView);
            permission.CanView = false;
        }
        else
        {
            author.IsActive = false;
        }
        await db.SaveChangesAsync();
        var dispatch = new TaskDeadlineReviewerDispatchProcessor(db, notifications);
        await dispatch.RefreshRoutesAsync(0, default);
        request = await db.TaskJournalDeadlineChangeRequests.AsNoTracking().SingleAsync();
        Assert.Equal(reviewer.Id, request.ReviewerUserId);
        Assert.True(request.ReviewerDispatchPending);
        await dispatch.ProcessBatchAsync(default);

        var manager = CreateController(db, notifications, reviewer);
        var revised = original.AddDays(1);
        Assert.IsType<OkObjectResult>((await manager.UpdateTask(task.Id, DeadlineCardUpdate(task, original, revised), default)).Result);
        Assert.IsType<ConflictObjectResult>((await manager.UpdateTask(task.Id, DeadlineCardUpdate(task, original, original), default)).Result);
        Assert.IsType<ConflictObjectResult>((await manager.ApproveDeadlineChangeRequest(task.Id, request.Id,
            new ApproveTaskJournalDeadlineChangeRequest { ApprovedDueAt = proposed }, default)).Result);
        Assert.Equal(revised, (await db.TaskJournalItems.AsNoTracking().SingleAsync()).DueAt);
        Assert.IsType<OkObjectResult>((await manager.RejectDeadlineChangeRequest(task.Id, request.Id,
            new RejectTaskJournalDeadlineChangeRequest { Comment = "Срок уже обновлён." }, default)).Result);
        Assert.Equal("rejected", (await db.TaskJournalDeadlineChangeRequests.AsNoTracking().SingleAsync()).Status);
    }

    private static async Task EnableDirectDeadlinePolicyAsync(PaymentContext db, int reviewerId)
    {
        db.SystemSettings.AddRange(
            new SystemSetting { Key = "tasks.restrictExecutorDeadlineChanges", Value = "true" },
            new SystemSetting { Key = "tasks.restrictExecutorEditing", Value = "false" },
            new SystemSetting { Key = "tasks.deadlineChangeReviewerUserId", Value = reviewerId.ToString() });
        await db.SaveChangesAsync();
    }

    private static UpsertTaskJournalItemRequest DeadlineCardUpdate(TaskJournalItem task, DateTime expected, DateTime proposed) =>
        new()
        {
            ClientId = task.ClientId,
            ObjectName = task.ObjectName,
            Title = task.Title,
            AssigneeUserId = task.AssigneeUserId,
            AssigneeName = task.AssigneeName,
            ExpectedDueAt = expected,
            DueAt = proposed,
            Status = task.Status
        };
}
