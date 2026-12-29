using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Models.Responses;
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

    [Fact]
    public async Task DirectDeadlinePolicy_SettingsValidateAdministratorRolesAndPreserveOldClients()
    {
        await using var db = await CreateContextAsync();
        var admin = await CreateAdminUserAsync(db, "deadline-settings-admin@example.test", "Администратор");
        var member = await CreateTaskUserAsync(db, "deadline-settings-member@example.test", "Сотрудник", canEdit: true);
        await EnableDirectDeadlinePolicyAsync(db, member.Id);
        var adminController = CreateController(db, new RecordingNotificationService(), admin);
        var memberController = CreateController(db, new RecordingNotificationService(), member);

        static TaskJournalSettingsDto Read(ActionResult<TaskJournalSettingsDto> response) =>
            Assert.IsType<TaskJournalSettingsDto>(Assert.IsType<OkObjectResult>(response.Result).Value);
        Assert.Empty(Read(await adminController.GetSettings(default)).DeadlineChangeAdminExceptionRoleIds!);
        Assert.IsType<ForbidResult>((await memberController.UpdateSettings(new()
        {
            DeadlineChangeAdminExceptionRoleIds = [admin.RoleId],
        }, default)).Result);
        Assert.IsType<BadRequestObjectResult>((await adminController.UpdateSettings(new()
        {
            DeadlineChangeAdminExceptionRoleIds = [member.RoleId],
        }, default)).Result);
        var saved = Read(await adminController.UpdateSettings(new()
        {
            DeadlineChangeAdminExceptionRoleIds = [admin.RoleId, admin.RoleId],
        }, default));
        Assert.Equal(new[] { admin.RoleId }, saved.DeadlineChangeAdminExceptionRoleIds);
        Assert.True(saved.CanDirectlyMoveSelfAssignedDeadline);
        Assert.Null(Read(await memberController.GetSettings(default)).DeadlineChangeAdminExceptionRoleIds);
        Assert.False(Read(await memberController.GetSettings(default)).CanDirectlyMoveSelfAssignedDeadline);
        Assert.Equal(new[] { admin.RoleId }, Read(await adminController.UpdateSettings(new(), default)).DeadlineChangeAdminExceptionRoleIds);
        Assert.False(Read(await adminController.UpdateSettings(new() { DeadlineChangeAdminExceptionRoleIds = [] }, default))
            .CanDirectlyMoveSelfAssignedDeadline);
    }

    [Fact]
    public async Task DirectDeadlinePolicy_SelectedAdminCanMoveOnlyOwnAssignedTasksAndLosesExceptionOnRoleChange()
    {
        await using var db = await CreateContextAsync();
        var admin = await CreateAdminUserAsync(db, "deadline-exception-admin@example.test", "Администратор");
        var other = await CreateTaskUserAsync(db, "deadline-exception-member@example.test", "Другой автор", canEdit: true);
        var client = await CreateClientAsync(db, "Клиент исключения");
        var own = await CreateTaskAsync(db, admin.Id, client.Id, admin.Id);
        // The first move starts exactly when the other one-hour task ends.
        var foreign = await CreateTaskAsync(db, other.Id, client.Id, admin.Id, dueAt: own.DueAt);
        await EnableDirectDeadlinePolicyAsync(db, other.Id);
        db.SystemSettings.Add(new SystemSetting { Key = "tasks.deadlineChangeAdminExceptionRoleIds", Value = $"[{admin.RoleId}]" });
        await db.SaveChangesAsync();
        var controller = CreateController(db, new RecordingNotificationService(), admin);
        var ownOriginal = own.DueAt;
        var foreignOriginal = foreign.DueAt;

        var firstDate = ownOriginal.AddHours(1);
        var authorChange = DeadlineCardUpdate(own, ownOriginal, firstDate);
        authorChange.AuthorUserId = other.Id;
        Assert.IsType<ConflictObjectResult>((await controller.UpdateTask(own.Id, authorChange, default)).Result);
        var executorChange = DeadlineCardUpdate(own, ownOriginal, firstDate);
        executorChange.AssigneeUserId = other.Id;
        Assert.IsType<ConflictObjectResult>((await controller.UpdateTask(own.Id, executorChange, default)).Result);
        Assert.IsType<OkObjectResult>((await controller.UpdateTask(own.Id, DeadlineCardUpdate(own, ownOriginal, firstDate), default)).Result);

        var secondDate = firstDate.AddHours(1);
        var direct = new UpdateTaskJournalStatusRequest { Status = "inProgress", DueAt = secondDate, ExpectedDueAt = ownOriginal };
        Assert.IsType<ConflictObjectResult>((await controller.UpdateStatus(own.Id, direct, default)).Result);
        direct.ExpectedDueAt = firstDate;
        Assert.IsType<OkObjectResult>((await controller.UpdateStatus(own.Id, direct, default)).Result);
        direct.ExpectedDueAt = foreignOriginal;
        Assert.IsType<ConflictObjectResult>((await controller.UpdateStatus(foreign.Id, direct, default)).Result);

        var batchDate = secondDate.AddHours(1);
        var batch = await controller.BulkUpdateTasks(new BulkUpdateTaskJournalItemsRequest
        {
            Ids = [own.Id, foreign.Id],
            DueAt = batchDate,
            ExpectedDueAtById = new() { [own.Id] = secondDate, [foreign.Id] = foreignOriginal },
        }, default);
        Assert.IsType<OkObjectResult>(batch.Result);
        Assert.Equal(batchDate, await db.TaskJournalItems.Where(row => row.Id == own.Id).Select(row => row.DueAt).SingleAsync());
        Assert.Equal(foreignOriginal, await db.TaskJournalItems.Where(row => row.Id == foreign.Id).Select(row => row.DueAt).SingleAsync());

        direct.DueAt = batchDate.AddHours(1);
        direct.ExpectedDueAt = batchDate;
        var unselectedRole = new Role { Name = "ADMIN", Description = "Другая роль администратора" };
        db.Roles.Add(unselectedRole);
        await db.SaveChangesAsync();
        await db.Users.Where(user => user.Id == admin.Id).ExecuteUpdateAsync(set => set.SetProperty(user => user.RoleId, unselectedRole.Id));
        Assert.IsType<ConflictObjectResult>((await controller.UpdateStatus(own.Id, direct, default)).Result);

        await db.Users.Where(user => user.Id == admin.Id).ExecuteUpdateAsync(set => set.SetProperty(user => user.RoleId, other.RoleId));
        Assert.IsType<ConflictObjectResult>((await controller.UpdateStatus(own.Id, direct, default)).Result);
        Assert.Equal(batchDate, await db.TaskJournalItems.Where(row => row.Id == own.Id).Select(row => row.DueAt).SingleAsync());
    }

    [Fact]
    public async Task DirectDeadlinePolicy_OtherAuthorRolesAreOptInIndependentAndHiddenFromMembers()
    {
        await using var db = await CreateContextAsync();
        var admin = await CreateAdminUserAsync(db, "other-settings-admin@example.test", "Администратор");
        var member = await CreateTaskUserAsync(db, "other-settings-user@example.test", "Сотрудник", canEdit: true);
        await EnableDirectDeadlinePolicyAsync(db, member.Id);
        var actor = CreateController(db, new RecordingNotificationService(), admin);
        var employee = CreateController(db, new RecordingNotificationService(), member);
        static TaskJournalSettingsDto Read(ActionResult<TaskJournalSettingsDto> response) =>
            Assert.IsType<TaskJournalSettingsDto>(Assert.IsType<OkObjectResult>(response.Result).Value);

        var initial = Read(await actor.GetSettings(default));
        Assert.Empty(initial.DeadlineChangeAdminOtherAuthorRoleIds!);
        Assert.False(initial.CanDirectlyMoveOtherAuthorDeadline);
        Assert.IsType<ForbidResult>((await employee.UpdateSettings(new() { DeadlineChangeAdminOtherAuthorRoleIds = [admin.RoleId] }, default)).Result);
        Assert.IsType<BadRequestObjectResult>((await actor.UpdateSettings(new()
        {
            DeadlineChangeAdminExceptionRoleIds = [admin.RoleId],
            DeadlineChangeAdminOtherAuthorRoleIds = [member.RoleId],
        }, default)).Result);
        Assert.False(Read(await actor.GetSettings(default)).CanDirectlyMoveSelfAssignedDeadline);

        var selected = Read(await actor.UpdateSettings(new() { DeadlineChangeAdminOtherAuthorRoleIds = [admin.RoleId, admin.RoleId] }, default));
        Assert.Equal(new[] { admin.RoleId }, selected.DeadlineChangeAdminOtherAuthorRoleIds);
        Assert.True(selected.CanDirectlyMoveOtherAuthorDeadline);
        Assert.False(selected.CanDirectlyMoveSelfAssignedDeadline);
        var hidden = Read(await employee.GetSettings(default));
        Assert.Null(hidden.DeadlineChangeAdminOtherAuthorRoleIds);
        Assert.False(hidden.CanDirectlyMoveOtherAuthorDeadline);

        var legacy = Read(await actor.UpdateSettings(new() { DeadlineChangeAdminExceptionRoleIds = [admin.RoleId] }, default));
        Assert.True(legacy.CanDirectlyMoveOtherAuthorDeadline);
        Assert.True(legacy.CanDirectlyMoveSelfAssignedDeadline);
        var cleared = Read(await actor.UpdateSettings(new() { DeadlineChangeAdminOtherAuthorRoleIds = [] }, default));
        Assert.False(cleared.CanDirectlyMoveOtherAuthorDeadline);
        Assert.True(cleared.CanDirectlyMoveSelfAssignedDeadline);
    }

    [Theory]
    [InlineData("card")]
    [InlineData("status")]
    [InlineData("bulk")]
    public async Task DirectDeadlinePolicy_OtherAuthorMoveSupersedesWithoutDecisionEvenAfterReturningToOriginal(string via)
    {
        await using var db = await CreateContextAsync();
        var admin = await CreateAdminUserAsync(db, "other-request-admin@example.test", "Исполнитель");
        var author = await CreateTaskUserAsync(db, "other-request-author@example.test", "Автор", canEdit: true);
        var task = await CreateTaskAsync(db, author.Id, (await CreateClientAsync(db, "Клиент")).Id, admin.Id);
        await EnableDirectDeadlinePolicyAsync(db, author.Id);
        var notifications = new RecordingNotificationService();
        var actor = CreateController(db, notifications, admin);
        var original = task.DueAt;
        var proposed = original.AddHours(3);
        var transfer = new CreateTaskJournalDeadlineChangeRequest { RequestedDueAt = proposed, Reason = "Ожидаю документы." };
        Assert.IsType<ConflictObjectResult>((await actor.UpdateTask(task.Id, DeadlineCardUpdate(task, original, proposed), default)).Result);
        Assert.IsType<CreatedResult>((await actor.CreateDeadlineChangeRequest(task.Id, transfer, default)).Result);
        var request = await db.TaskJournalDeadlineChangeRequests.AsNoTracking().SingleAsync();
        Assert.Equal(author.Id, request.ReviewerUserId);
        Assert.IsType<OkObjectResult>((await actor.UpdateSettings(new() { DeadlineChangeAdminOtherAuthorRoleIds = [admin.RoleId] }, default)).Result);

        var revised = original.AddHours(2);
        var change = DeadlineCardUpdate(task, original, revised);
        change.ExpectedDueAt = null;
        Assert.IsType<ConflictObjectResult>((await actor.UpdateTask(task.Id, change, default)).Result);
        change.ExpectedDueAt = original.AddMinutes(-1);
        Assert.IsType<ConflictObjectResult>((await actor.UpdateTask(task.Id, change, default)).Result);
        Assert.IsType<OkObjectResult>((await actor.UpdateTask(task.Id, DeadlineCardUpdate(task, original, original), default)).Result);
        Assert.Equal("pending", (await db.TaskJournalDeadlineChangeRequests.AsNoTracking().SingleAsync()).Status);
        var decision = new ApproveTaskJournalDeadlineChangeRequest { ApprovedDueAt = proposed };
        var rejection = new RejectTaskJournalDeadlineChangeRequest { Comment = "Предложите другой срок." };
        Assert.IsType<ForbidResult>((await actor.ApproveDeadlineChangeRequest(task.Id, request.Id, decision, default)).Result);
        Assert.IsType<ForbidResult>((await actor.RejectDeadlineChangeRequest(task.Id, request.Id, rejection, default)).Result);

        if (via == "bulk")
            Assert.IsType<OkObjectResult>((await actor.BulkUpdateTasks(new()
            {
                Ids = [task.Id],
                DueAt = revised,
                ExpectedDueAtById = new() { [task.Id] = original },
            }, default)).Result);
        else if (via == "status")
            Assert.IsType<OkObjectResult>((await actor.UpdateStatus(task.Id, new()
            {
                Status = "inProgress",
                DueAt = revised,
                ExpectedDueAt = original,
            }, default)).Result);
        else
            Assert.IsType<OkObjectResult>((await actor.UpdateTask(task.Id, DeadlineCardUpdate(task, original, revised), default)).Result);

        Assert.Equal(revised, (await db.TaskJournalItems.AsNoTracking().SingleAsync()).DueAt);
        var replaced = await db.TaskJournalDeadlineChangeRequests.AsNoTracking().SingleAsync();
        Assert.Equal(request.Id, replaced.Id);
        Assert.Equal("superseded", replaced.Status);
        Assert.Equal(original, replaced.CurrentDueAt);
        Assert.Equal(proposed, replaced.RequestedDueAt);
        Assert.NotNull(replaced.CreatedCommentId);
        Assert.Null(replaced.DecidedByUserId);
        Assert.Null(replaced.DecidedAt);
        Assert.Null(replaced.DecisionDueAt);
        Assert.Null(replaced.DecisionCommentId);
        Assert.False(replaced.ReviewerDispatchPending);
        Assert.False(await new TaskDeadlineReviewerDispatchProcessor(db, notifications).ProcessAsync(request.Id, default));
        var history = await db.TaskJournalComments.AsNoTracking().SingleAsync(item => item.MetadataJson.Contains("deadlineChangeSuperseded"));
        Assert.Equal(task.Id, history.TaskJournalItemId);
        Assert.Equal(admin.Id, history.AuthorUserId);
        Assert.Equal("system", history.Kind);
        using var metadata = System.Text.Json.JsonDocument.Parse(history.MetadataJson);
        Assert.Equal(request.Id, metadata.RootElement.GetProperty("deadlineChangeRequestId").GetInt32());
        Assert.Equal(original, metadata.RootElement.GetProperty("previousDueAt").GetDateTime());
        Assert.Equal(revised, metadata.RootElement.GetProperty("currentDueAt").GetDateTime());

        Assert.IsType<OkObjectResult>((await actor.UpdateTask(task.Id, DeadlineCardUpdate(task, revised, original), default)).Result);
        var reviewer = CreateController(db, notifications, author);
        Assert.IsType<BadRequestObjectResult>((await reviewer.ApproveDeadlineChangeRequest(task.Id, request.Id, decision, default)).Result);
        Assert.IsType<BadRequestObjectResult>((await reviewer.RejectDeadlineChangeRequest(task.Id, request.Id, rejection, default)).Result);
        Assert.Empty(notifications.DeadlineChangeApprovedTaskIds);
        Assert.Empty(notifications.DeadlineChangeRejectedTaskIds);
        Assert.Equal(original, (await db.TaskJournalItems.AsNoTracking().SingleAsync()).DueAt);

        Assert.IsType<CreatedResult>((await actor.CreateDeadlineChangeRequest(task.Id, transfer, default)).Result);
        var next = await db.TaskJournalDeadlineChangeRequests.AsNoTracking().SingleAsync(row => row.Status == "pending");
        Assert.NotEqual(request.Id, next.Id);
        Assert.Equal(original, next.CurrentDueAt);
        Assert.IsType<OkObjectResult>((await reviewer.RejectDeadlineChangeRequest(task.Id, next.Id, rejection, default)).Result);
        Assert.Equal("superseded", (await db.TaskJournalDeadlineChangeRequests.AsNoTracking().SingleAsync(row => row.Id == request.Id)).Status);
    }

    [Theory]
    [InlineData("done", "done")]
    [InlineData("cancelled", "cancelled")]
    [InlineData("done", "inProgress")]
    [InlineData("cancelled", "inProgress")]
    [InlineData("inProgress", "done")]
    [InlineData("inProgress", "cancelled")]
    public async Task DirectDeadlinePolicy_OtherAuthorNeedsActiveTaskBeforeAndAfterMove(string before, string after)
    {
        await using var db = await CreateContextAsync();
        var admin = await CreateAdminUserAsync(db, "inactive-admin@example.test", "Исполнитель");
        var author = await CreateTaskUserAsync(db, "inactive-author@example.test", "Автор", canEdit: true);
        var task = await CreateTaskAsync(db, author.Id, (await CreateClientAsync(db, "Клиент")).Id, admin.Id);
        var original = task.DueAt;
        var revised = original.AddHours(2);
        await EnableDirectDeadlinePolicyAsync(db, author.Id);
        var notifications = new RecordingNotificationService();
        var actor = CreateController(db, notifications, admin);
        Assert.IsType<CreatedResult>((await actor.CreateDeadlineChangeRequest(task.Id, new()
        {
            RequestedDueAt = original.AddHours(1),
            Reason = "Жду документы.",
        }, default)).Result);
        task.Status = before;
        task.Result = "Подготовлено";
        await db.SaveChangesAsync();
        Assert.IsType<OkObjectResult>((await actor.UpdateSettings(new() { DeadlineChangeAdminOtherAuthorRoleIds = [admin.RoleId] }, default)).Result);
        var historyCount = await db.TaskJournalComments.CountAsync();
        var card = DeadlineCardUpdate(task, original, revised);
        card.Status = after;
        card.Result = task.Result;
        card.CancellationReason = "Не требуется";
        var rejected = Assert.IsType<ConflictObjectResult>((await actor.UpdateTask(task.Id, card, default)).Result);
        Assert.Equal("inactiveDeadlineMove", System.Text.Json.JsonSerializer.SerializeToElement(rejected.Value).GetProperty("code").GetString());
        Assert.IsType<ConflictObjectResult>((await actor.UpdateStatus(task.Id, new()
        {
            Status = after,
            Result = task.Result,
            CancellationReason = card.CancellationReason,
            DueAt = revised,
            ExpectedDueAt = original,
        }, default)).Result);
        var batch = Assert.IsType<OkObjectResult>((await actor.BulkUpdateTasks(new()
        {
            Ids = [task.Id],
            Status = after == before ? null : after,
            Result = task.Result,
            CancellationReason = card.CancellationReason,
            DueAt = revised,
            ExpectedDueAtById = new() { [task.Id] = original },
        }, default)).Result);
        var counts = System.Text.Json.JsonSerializer.SerializeToElement(batch.Value);
        Assert.Equal(1, counts.GetProperty("deadlineSkipped").GetInt32());
        Assert.Equal(0, counts.GetProperty("updated").GetInt32());
        var saved = await db.TaskJournalItems.AsNoTracking().SingleAsync();
        Assert.Equal(before, saved.Status);
        Assert.Equal(original, saved.DueAt);
        Assert.Equal("pending", (await db.TaskJournalDeadlineChangeRequests.AsNoTracking().SingleAsync()).Status);
        Assert.Equal(historyCount, await db.TaskJournalComments.CountAsync());
        Assert.Empty(notifications.DeadlineChangeApprovedTaskIds);
        Assert.Empty(notifications.DeadlineChangeRejectedTaskIds);
    }

    [Fact]
    public async Task DirectDeadlinePolicy_FailedSupersessionRollsBackTaskAndHistory()
    {
        await using var db = await CreateContextAsync();
        var admin = await CreateAdminUserAsync(db, "rollback-admin@example.test", "Исполнитель");
        var author = await CreateTaskUserAsync(db, "rollback-author@example.test", "Автор", canEdit: true);
        var task = await CreateTaskAsync(db, author.Id, (await CreateClientAsync(db, "Клиент")).Id, admin.Id);
        var original = task.DueAt;
        await EnableDirectDeadlinePolicyAsync(db, author.Id);
        var actor = CreateController(db, new RecordingNotificationService(), admin);
        Assert.IsType<CreatedResult>((await actor.CreateDeadlineChangeRequest(task.Id, new()
        {
            RequestedDueAt = original.AddHours(3),
            Reason = "Ожидаю документы.",
        }, default)).Result);
        Assert.IsType<OkObjectResult>((await actor.UpdateSettings(new() { DeadlineChangeAdminOtherAuthorRoleIds = [admin.RoleId] }, default)).Result);
        var before = await db.TaskJournalComments.CountAsync();
        await db.Database.ExecuteSqlRawAsync("""
            CREATE TEMP TRIGGER FailSupersession BEFORE UPDATE OF Status ON TaskJournalDeadlineChangeRequests
            WHEN NEW.Status = 'superseded' BEGIN SELECT RAISE(ABORT, 'test-supersession'); END;
            """);
        var error = await Assert.ThrowsAsync<DbUpdateException>(() =>
            actor.UpdateTask(task.Id, DeadlineCardUpdate(task, original, original.AddHours(1)), default));
        Assert.Contains("test-supersession", error.GetBaseException().Message);
        db.ChangeTracker.Clear();
        Assert.Equal(original, (await db.TaskJournalItems.SingleAsync()).DueAt);
        Assert.Equal("pending", (await db.TaskJournalDeadlineChangeRequests.SingleAsync()).Status);
        Assert.Equal(before, await db.TaskJournalComments.CountAsync());
    }

    [Fact]
    public async Task DirectDeadlinePolicy_OtherAuthorExceptionChecksEveryTaskAndCurrentAssignment()
    {
        await using var db = await CreateContextAsync();
        var admin = await CreateAdminUserAsync(db, "other-move-admin@example.test", "Администратор");
        var author = await CreateTaskUserAsync(db, "other-move-author@example.test", "Автор", canEdit: true);
        var other = await CreateTaskUserAsync(db, "other-move-member@example.test", "Сотрудник", canEdit: true);
        var client = await CreateClientAsync(db, "Клиент");
        var original = DateTime.UtcNow.AddDays(1);
        var own = await CreateTaskAsync(db, admin.Id, client.Id, admin.Id, dueAt: original);
        var assigned = await CreateTaskAsync(db, author.Id, client.Id, admin.Id, dueAt: original);
        var coassigned = await CreateTaskAsync(db, author.Id, client.Id, other.Id, dueAt: original);
        var unassigned = await CreateTaskAsync(db, author.Id, client.Id, other.Id, dueAt: original);
        db.TaskJournalParticipants.Add(new TaskJournalParticipant
        {
            TaskJournalItemId = coassigned.Id,
            UserId = admin.Id,
            Role = "assignee",
            DisplayName = "Администратор",
        });
        db.SystemSettings.Add(new SystemSetting { Key = "tasks.deadlineChangeAdminOtherAuthorRoleIds", Value = $"[{admin.RoleId}]" });
        await EnableDirectDeadlinePolicyAsync(db, author.Id);
        var actor = CreateController(db, new RecordingNotificationService(), admin);
        var proposed = original.AddHours(2);

        var replace = DeadlineCardUpdate(assigned, original, proposed);
        replace.AuthorUserId = other.Id;
        Assert.IsType<ConflictObjectResult>((await actor.UpdateTask(assigned.Id, replace, default)).Result);
        var remove = DeadlineCardUpdate(assigned, original, proposed);
        remove.AssigneeUserId = other.Id;
        Assert.IsType<ConflictObjectResult>((await actor.UpdateTask(assigned.Id, remove, default)).Result);
        var add = DeadlineCardUpdate(unassigned, original, proposed);
        add.AssigneeUserId = admin.Id;
        Assert.IsType<ConflictObjectResult>((await actor.UpdateTask(unassigned.Id, add, default)).Result);
        var status = new UpdateTaskJournalStatusRequest { Status = "inProgress", DueAt = proposed, ExpectedDueAt = original };
        Assert.IsType<ConflictObjectResult>((await CreateController(db, new RecordingNotificationService(), other)
            .UpdateStatus(unassigned.Id, status, default)).Result);
        Assert.IsType<OkObjectResult>((await actor.UpdateStatus(assigned.Id, status, default)).Result);

        var transfer = new CreateTaskJournalDeadlineChangeRequest { RequestedDueAt = proposed.AddDays(1), Reason = "Нужен ответ." };
        Assert.IsType<CreatedResult>((await actor.CreateDeadlineChangeRequest(assigned.Id, transfer, default)).Result);
        var employee = CreateController(db, new RecordingNotificationService(), other);
        Assert.IsType<CreatedResult>((await employee.CreateDeadlineChangeRequest(coassigned.Id, transfer, default)).Result);
        var batch = proposed.AddHours(1);
        Assert.IsType<OkObjectResult>((await actor.BulkUpdateTasks(new()
        {
            Ids = [own.Id, assigned.Id, coassigned.Id],
            DueAt = batch,
            ExpectedDueAtById = new() { [own.Id] = original, [assigned.Id] = original, [coassigned.Id] = original },
        }, default)).Result);
        var dates = await db.TaskJournalItems.AsNoTracking().ToDictionaryAsync(row => row.Id, row => row.DueAt);
        Assert.Equal(original, dates[own.Id]);
        Assert.Equal(proposed, dates[assigned.Id]);
        Assert.Equal(batch, dates[coassigned.Id]);
        Assert.Equal(original, dates[unassigned.Id]);
        var requests = await db.TaskJournalDeadlineChangeRequests.AsNoTracking().ToDictionaryAsync(row => row.TaskJournalItemId);
        Assert.Equal("pending", requests[assigned.Id].Status);
        Assert.Equal("superseded", requests[coassigned.Id].Status);
        Assert.Equal(other.Id, requests[coassigned.Id].RequestedByUserId);
        Assert.Null(requests[coassigned.Id].DecidedByUserId);

        var unselectedRole = new Role { Name = "ADMIN", Description = "Другая роль администратора" };
        db.Roles.Add(unselectedRole);
        await db.SaveChangesAsync();
        await db.Users.Where(user => user.Id == admin.Id).ExecuteUpdateAsync(set => set.SetProperty(user => user.RoleId, unselectedRole.Id));
        status.DueAt = batch;
        status.ExpectedDueAt = proposed;
        Assert.IsType<ConflictObjectResult>((await actor.UpdateStatus(assigned.Id, status, default)).Result);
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
