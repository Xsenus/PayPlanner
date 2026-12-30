using System.Data.Common;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services.Notifications;
using PayPlanner.Api.Services.Tasks;
using Xunit;

namespace PayPlanner.Api.Tests;

public partial class TasksControllerTests
{
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task DirectDeadlinePolicy_MissingTaskDuringRouteLookupDoesNotInventAnIndependentReviewer(bool single)
    {
        var visibility = new MissingDeadlineTaskInterceptor();
        await using var db = await CreateContextAsync(visibility);
        var author = await CreateTaskUserAsync(db, "lost-author@example.test", "Постановщик", canEdit: true);
        var worker = await CreateTaskUserAsync(db, "lost-worker@example.test", "Исполнитель", canEdit: true);
        var task = await CreateTaskAsync(db, author.Id, null, worker.Id);
        var controller = CreateController(db, new RecordingNotificationService(), worker);
        Assert.IsType<CreatedResult>((await controller.CreateDeadlineChangeRequest(task.Id,
            new() { RequestedDueAt = task.DueAt.AddDays(1), Reason = "Встреча перенесена." }, default)).Result);
        var request = await db.TaskJournalDeadlineChangeRequests.AsNoTracking().SingleAsync();
        Assert.Equal(author.Id, request.ReviewerUserId);

        visibility.Enabled = true;
        var result = single
            ? (await controller.GetDeadlineChangeRequest(task.Id, request.Id, default)).Result
            : (await controller.GetDeadlineChangeRequests(task.Id, default)).Result;
        Assert.True(visibility.Hidden);
        Assert.IsType<NotFoundResult>(result);

        visibility.Enabled = false;
        var current = await controller.GetDeadlineChangeRequest(task.Id, request.Id, default);
        var dto = Assert.IsType<TaskJournalDeadlineChangeRequestDto>(Assert.IsType<OkObjectResult>(current.Result).Value);
        Assert.False(dto.RequiresIndependentReviewer);
        Assert.Equal(author.Id, dto.ReviewerUserId);
    }

    // Simulate loss of visibility between the request read and the subsequent route lookup.
    private sealed class MissingDeadlineTaskInterceptor : DbCommandInterceptor
    {
        public bool Enabled { get; set; }
        public bool Hidden { get; private set; }
        private bool _readRequests;

        public override async ValueTask<DbDataReader> ReaderExecutedAsync(
            DbCommand command, CommandExecutedEventData eventData, DbDataReader result, CancellationToken cancellationToken = default)
        {
            if (!Enabled) return result;
            if (command.CommandText.Contains("TaskJournalDeadlineChangeRequests", StringComparison.OrdinalIgnoreCase))
                _readRequests = true;
            else if (_readRequests && command.CommandText.Contains("TaskJournalItems", StringComparison.OrdinalIgnoreCase))
            {
                while (await result.ReadAsync(cancellationToken)) Hidden = true;
            }
            return result;
        }
    }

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

    [Fact]
    public async Task DirectDeadlinePolicy_SelectedSettingsArePrivateValidatedAndPreservedByOlderClients()
    {
        await using var db = await CreateContextAsync();
        var admin = await CreateAdminUserAsync(db, "deadline-select-admin@example.test", "Администратор");
        var employee = await CreateTaskUserAsync(db, "deadline-select-worker@example.test", "Исполнитель", canEdit: true);
        var other = await CreateTaskUserAsync(db, "deadline-select-other@example.test", "Другой исполнитель", canEdit: true);
        var controller = CreateController(db, new RecordingNotificationService(), admin);
        var member = CreateController(db, new RecordingNotificationService(), employee);
        await EnableDirectDeadlinePolicyAsync(db, admin.Id);

        static TaskJournalSettingsDto Read(ActionResult<TaskJournalSettingsDto> response) =>
            Assert.IsType<TaskJournalSettingsDto>(Assert.IsType<OkObjectResult>(response.Result).Value);
        var legacy = Read(await controller.GetSettings(default));
        Assert.Equal("all", legacy.DeadlineChangeRestrictionMode);
        Assert.Empty(legacy.DeadlineChangeRestrictedUserIds!);
        Assert.True(legacy.ExecutorDeadlineRestrictionApplies);

        var update = new TaskJournalSettingsRequest
        {
            DeadlineChangeRestrictionMode = "selected",
            DeadlineChangeRestrictedUserIds = [employee.Id, employee.Id],
        };
        Assert.IsType<ForbidResult>((await member.UpdateSettings(update, default)).Result);
        Assert.IsType<BadRequestObjectResult>((await controller.UpdateSettings(new()
        {
            DeadlineChangeRestrictionMode = "unknown",
        }, default)).Result);
        Assert.IsType<BadRequestObjectResult>((await controller.UpdateSettings(new()
        {
            DeadlineChangeRestrictionMode = "selected",
        }, default)).Result);
        var saved = Read(await controller.UpdateSettings(update, default));
        Assert.True(saved.RestrictExecutorDeadlineChanges);
        Assert.False(saved.ExecutorDeadlineRestrictionApplies);
        Assert.Equal("selected", saved.DeadlineChangeRestrictionMode);
        Assert.Equal(new[] { employee.Id }, saved.DeadlineChangeRestrictedUserIds);

        var employeeSettings = Read(await member.GetSettings(default));
        Assert.True(employeeSettings.ExecutorDeadlineRestrictionApplies);
        Assert.Null(employeeSettings.DeadlineChangeRestrictionMode);
        Assert.Null(employeeSettings.DeadlineChangeRestrictedUserIds);
        var outside = Read(await CreateController(db, new RecordingNotificationService(), other).GetSettings(default));
        Assert.True(outside.RestrictExecutorDeadlineChanges);
        Assert.False(outside.ExecutorDeadlineRestrictionApplies);
        Assert.Null(outside.DeadlineChangeRestrictedUserIds);

        other.IsApproved = false;
        await db.SaveChangesAsync();
        foreach (var invalid in new int[][] { [], [0], [-1], [employee.Id, int.MaxValue], [employee.Id, other.Id] })
            Assert.IsType<BadRequestObjectResult>((await controller.UpdateSettings(new()
            {
                DeadlineChangeRestrictedUserIds = invalid.ToList(),
            }, default)).Result);
        var preserved = Read(await controller.UpdateSettings(new() { RestrictExecutorDeadlineChanges = true }, default));
        Assert.Equal("selected", preserved.DeadlineChangeRestrictionMode);
        Assert.Equal(new[] { employee.Id }, preserved.DeadlineChangeRestrictedUserIds);

        employee.IsActive = false;
        other.IsApproved = true;
        await db.SaveChangesAsync();
        var retained = Read(await controller.UpdateSettings(new()
        {
            DeadlineChangeRestrictedUserIds = [other.Id, employee.Id],
        }, default));
        Assert.Equal(new[] { employee.Id, other.Id }, retained.DeadlineChangeRestrictedUserIds);
        var all = Read(await controller.UpdateSettings(new() { DeadlineChangeRestrictionMode = "all" }, default));
        Assert.True(all.ExecutorDeadlineRestrictionApplies);
        Assert.Equal(retained.DeadlineChangeRestrictedUserIds, all.DeadlineChangeRestrictedUserIds);
        var disabled = Read(await controller.UpdateSettings(new()
        {
            RestrictExecutorDeadlineChanges = false,
            DeadlineChangeRestrictionMode = "selected",
        }, default));
        Assert.False(disabled.ExecutorDeadlineRestrictionApplies);
        Assert.Equal(retained.DeadlineChangeRestrictedUserIds, disabled.DeadlineChangeRestrictedUserIds);
        Assert.Empty(Read(await controller.UpdateSettings(new() { DeadlineChangeRestrictedUserIds = [] }, default))
            .DeadlineChangeRestrictedUserIds!);
        Assert.IsType<BadRequestObjectResult>((await controller.UpdateSettings(new() { RestrictExecutorDeadlineChanges = true }, default)).Result);
    }

    [Theory]
    [InlineData(true, false)]
    [InlineData(false, false)]
    [InlineData(true, true)]
    public async Task DirectDeadlinePolicy_SelectionAndRoleExceptionApplyToCardStatusAndBatch(bool selected, bool roleException)
    {
        await using var db = await CreateContextAsync();
        var user = await CreateAdminUserAsync(db, "deadline-scope-actor@example.test", "Исполнитель");
        var other = await CreateAdminUserAsync(db, "deadline-scope-other@example.test", "Другой сотрудник");
        var client = await CreateClientAsync(db, "Клиент переноса");
        var task = await CreateTaskAsync(db, user.Id, client.Id, user.Id);
        await EnableDirectDeadlinePolicyAsync(db, other.Id);
        var actor = CreateController(db, new RecordingNotificationService(), user);
        var settings = await actor.UpdateSettings(new()
        {
            RestrictExecutorEditing = false,
            DeadlineChangeRestrictionMode = "selected",
            DeadlineChangeRestrictedUserIds = [selected ? user.Id : other.Id],
            DeadlineChangeAdminExceptionRoleIds = roleException ? [user.RoleId] : [],
        }, default);
        Assert.IsType<OkObjectResult>(settings.Result);
        var original = task.DueAt;
        var first = original.AddDays(1);
        var second = original.AddDays(2);
        var third = original.AddDays(3);
        var blocked = selected && !roleException;
        var card = await actor.UpdateTask(task.Id, DeadlineCardUpdate(task, original, first), default);
        if (blocked) Assert.IsType<ConflictObjectResult>(card.Result);
        else Assert.IsType<OkObjectResult>(card.Result);

        var status = await actor.UpdateStatus(task.Id, new()
        {
            Status = "inProgress",
            DueAt = second,
            ExpectedDueAt = blocked ? original : first,
        }, default);
        if (blocked) Assert.IsType<ConflictObjectResult>(status.Result);
        else Assert.IsType<OkObjectResult>(status.Result);

        Assert.IsType<OkObjectResult>((await actor.BulkUpdateTasks(new()
        {
            Ids = [task.Id],
            DueAt = third,
            ExpectedDueAtById = new() { [task.Id] = blocked ? original : second },
        }, default)).Result);
        Assert.Equal(blocked ? original : third, (await db.TaskJournalItems.AsNoTracking().SingleAsync()).DueAt);
        var request = await actor.CreateDeadlineChangeRequest(task.Id, new()
        {
            RequestedDueAt = original.AddDays(4),
            Reason = "Нужны документы.",
        }, default);
        if (selected) Assert.IsType<CreatedResult>(request.Result);
        else Assert.IsType<ForbidResult>(request.Result);
    }

    [Fact]
    public async Task DirectDeadlinePolicy_UnselectedExecutorStillNeedsTaskVisibilityAndFullEditPermission()
    {
        await using var db = await CreateContextAsync();
        var author = await CreateAdminUserAsync(db, "deadline-access-author@example.test", "Автор");
        var employee = await CreateTaskUserAsync(db, "deadline-access-executor@example.test", "Исполнитель", canEdit: true);
        var own = await CreateTaskAsync(db, author.Id, null, employee.Id);
        var hidden = await CreateTaskAsync(db, author.Id, null, author.Id);
        var admin = CreateController(db, new RecordingNotificationService(), author);
        Assert.IsType<OkObjectResult>((await admin.UpdateSettings(new()
        {
            RestrictExecutorEditing = true,
            RestrictExecutorDeadlineChanges = true,
            DeadlineChangeRestrictionMode = "selected",
            DeadlineChangeRestrictedUserIds = [author.Id],
        }, default)).Result);
        var actor = CreateController(db, new RecordingNotificationService(), employee);
        var current = own.DueAt;
        Assert.IsType<ForbidResult>((await actor.UpdateStatus(own.Id, new()
        {
            Status = "inProgress",
            DueAt = current.AddHours(1),
            ExpectedDueAt = current,
        }, default)).Result);
        Assert.IsType<NotFoundResult>((await actor.CreateDeadlineChangeRequest(hidden.Id, new()
        {
            RequestedDueAt = current.AddDays(1),
            Reason = "Исходные данные.",
        }, default)).Result);
        Assert.Equal(current, await db.TaskJournalItems.Where(item => item.Id == own.Id).Select(item => item.DueAt).SingleAsync());
    }

    [Theory]
    [InlineData("requester")]
    [InlineData("author-executor")]
    [InlineData("admin-executor")]
    [InlineData("other")]
    public async Task DirectDeadlinePolicy_IndependentReviewUsesRequesterAndPreventsCoExecutorOverride(string restricted)
    {
        await using var db = await CreateContextAsync();
        var author = await CreateAdminUserAsync(db, "deadline-route-author@example.test", "Постановщик");
        var admin = await CreateAdminUserAsync(db, "deadline-route-admin@example.test", "Администратор");
        var employee = await CreateTaskUserAsync(db, "deadline-route-employee@example.test", "Исполнитель", canEdit: true);
        var manager = await CreateAdminUserAsync(db, "deadline-route-manager@example.test", "Руководитель");
        var task = await CreateTaskAsync(db, author.Id, null, employee.Id);
        var selected = restricted switch
        {
            "requester" => employee,
            "author-executor" => author,
            "admin-executor" => admin,
            _ => manager,
        };
        if (restricted is "author-executor" or "admin-executor")
            db.TaskJournalParticipants.Add(new TaskJournalParticipant
            {
                TaskJournalItemId = task.Id,
                Role = "assignee",
                DisplayName = selected.FullName,
                UserId = selected.Id,
            });
        db.SystemSettings.AddRange(
            new SystemSetting { Key = "tasks.deadlineChangeRestrictionMode", Value = "selected" },
            new SystemSetting { Key = "tasks.deadlineChangeRestrictedUserIds", Value = $"[{selected.Id}]" });
        await EnableDirectDeadlinePolicyAsync(db, manager.Id);
        var notifications = new RecordingNotificationService();
        var actor = CreateController(db, notifications, employee);
        var proposed = task.DueAt.AddHours(2);
        Assert.IsType<CreatedResult>((await actor.CreateDeadlineChangeRequest(task.Id,
            new() { RequestedDueAt = proposed, Reason = "Перенос встречи." }, default)).Result);
        var request = await db.TaskJournalDeadlineChangeRequests.AsNoTracking().SingleAsync();
        Assert.Equal(restricted == "author-executor" ? manager.Id : author.Id, request.ReviewerUserId);
        var reviewer = CreateController(db, notifications, restricted == "author-executor" ? author : admin);
        var row = await reviewer.GetDeadlineChangeRequest(task.Id, request.Id, default);
        var details = Assert.IsType<TaskJournalDeadlineChangeRequestDto>(Assert.IsType<OkObjectResult>(row.Result).Value);
        Assert.Equal(restricted == "requester", details.DeadlineRestrictionAppliesToRequester);
        Assert.Equal(restricted != "other", details.RequiresIndependentReviewer);
        var response = await reviewer.GetTasks(null, null, null, null, null, null, includeDeadlineChangeRequests: true);
        var listed = Assert.Single(Assert.Single(Assert.IsType<PagedResponse<TaskJournalItemDto>>(
            Assert.IsType<OkObjectResult>(response.Result).Value).Items).ActiveDeadlineChangeRequests);
        Assert.Equal(details.DeadlineRestrictionAppliesToRequester, listed.DeadlineRestrictionAppliesToRequester);
        Assert.Equal(details.RequiresIndependentReviewer, listed.RequiresIndependentReviewer);

        if (restricted == "requester")
        {
            // Removing the requester later cannot erase the stored independent-review marker.
            await db.SystemSettings.Where(item => item.Key == "tasks.deadlineChangeRestrictedUserIds")
                .ExecuteUpdateAsync(set => set.SetProperty(item => item.Value, $"[{manager.Id}]"));
        }
        if (restricted != "other")
        {
            Assert.IsType<ForbidResult>((await reviewer.RejectDeadlineChangeRequest(task.Id, request.Id,
                new() { Comment = "Изменить срок." }, default)).Result);
            Assert.IsType<ForbidResult>((await reviewer.ApproveDeadlineChangeRequest(task.Id, request.Id,
                new() { ApprovedDueAt = proposed.AddDays(2) }, default)).Result);
            reviewer = CreateController(db, notifications, restricted == "author-executor" ? manager : author);
        }
        Assert.IsType<OkObjectResult>((await reviewer.ApproveDeadlineChangeRequest(task.Id, request.Id,
            new() { ApprovedDueAt = proposed }, default)).Result);
        Assert.Equal(proposed, (await db.TaskJournalItems.AsNoTracking().SingleAsync()).DueAt);
    }

    [Fact]
    public async Task DirectDeadlinePolicy_BackgroundReroutesOnlySelectedLegacyRequests()
    {
        await using var db = await CreateContextAsync();
        var author = await CreateAdminUserAsync(db, "deadline-refresh-author@example.test", "Постановщик");
        var manager = await CreateAdminUserAsync(db, "deadline-refresh-manager@example.test", "Руководитель");
        var employee = await CreateTaskUserAsync(db, "deadline-refresh-employee@example.test", "Исполнитель", canEdit: true);
        var other = await CreateTaskUserAsync(db, "deadline-refresh-other@example.test", "Ещё один исполнитель", canEdit: true);
        var notifications = new RecordingNotificationService();
        foreach (var executor in new[] { employee, other })
        {
            var task = await CreateTaskAsync(db, author.Id, null, executor.Id);
            var actor = CreateController(db, notifications, executor);
            Assert.IsType<CreatedResult>((await actor.CreateDeadlineChangeRequest(task.Id,
                new() { RequestedDueAt = task.DueAt.AddHours(1), Reason = "Перенос встречи." }, default)).Result);
        }
        await db.Users.Where(user => user.Id == author.Id).ExecuteUpdateAsync(set => set.SetProperty(user => user.IsActive, false));
        db.SystemSettings.AddRange(
            new SystemSetting { Key = "tasks.deadlineChangeRestrictionMode", Value = "selected" },
            new SystemSetting { Key = "tasks.deadlineChangeRestrictedUserIds", Value = $"[{employee.Id}]" });
        await EnableDirectDeadlinePolicyAsync(db, manager.Id);
        await new TaskDeadlineReviewerDispatchProcessor(db, notifications).RefreshRoutesAsync(0, default);
        var assignments = await db.TaskJournalDeadlineChangeRequests.AsNoTracking()
            .ToDictionaryAsync(item => item.RequestedByUserId!.Value, item => item.ReviewerUserId);
        Assert.Equal(manager.Id, assignments[employee.Id]);
        Assert.Equal(author.Id, assignments[other.Id]);
    }

    [Theory]
    [InlineData("selected", "[2]", false)]
    [InlineData("selected", "[]", true)]
    [InlineData("selected", "invalid", true)]
    [InlineData("unknown", "[2]", true)]
    [InlineData("all", "[2]", true)]
    public async Task DirectDeadlinePolicy_UsesActorAndPreservesProtectionWithIncompleteSettings(
        string mode, string ids, bool restrictFirst)
    {
        await using var db = await CreateContextAsync();
        db.SystemSettings.AddRange(
            new SystemSetting { Key = "tasks.restrictExecutorDeadlineChanges", Value = "true" },
            new SystemSetting { Key = "tasks.deadlineChangeRestrictionMode", Value = mode },
            new SystemSetting { Key = "tasks.deadlineChangeRestrictedUserIds", Value = ids });
        await db.SaveChangesAsync();
        var policy = await TaskDeadlinePolicy.ReadAsync(db, default);
        var task = new TaskJournalItem
        {
            AuthorUserId = 3,
            AssigneeUserId = 1,
            Participants = [new TaskJournalParticipant { Role = "assignee", UserId = 2 }],
        };

        Assert.Equal(restrictFirst, policy.RestrictsDirectMove(task, 1, false));
        Assert.True(policy.RestrictsDirectMove(task, 2, false));
        Assert.False(policy.RestrictsDirectMove(task, 3, false));
        var exceptions = new TaskDeadlinePolicy.AdminExceptions(false, true);
        Assert.Equal(TaskDeadlinePolicy.MovePermission.OtherAuthorException, policy.CheckJournalMove(task, 2, exceptions, 3, true));
        Assert.Equal(TaskDeadlinePolicy.MovePermission.RequestRequired, policy.CheckJournalMove(task, 2, exceptions, 3, false));
        Assert.Equal(TaskDeadlinePolicy.MovePermission.RequestRequired, policy.CheckJournalMove(task, 2, exceptions, 2, true));
        Assert.False((policy with { Restrict = false }).AppliesTo(2));
    }

    [Theory]
    [InlineData(true, false)]
    [InlineData(false, false)]
    [InlineData(true, true)]
    [InlineData(false, true)]
    public async Task DirectDeadlinePolicy_ReassignedPendingReturnsToAuthorOnlyWhenUnmarked(bool selectedMode, bool marked)
    {
        await using var db = await CreateContextAsync();
        var author = await CreateTaskUserAsync(db, "deadline-return-author@example.test", "Постановщик", canEdit: true);
        var worker = await CreateTaskUserAsync(db, "deadline-return-worker@example.test", "Исполнитель", canEdit: true);
        var fallback = await CreateTaskUserAsync(db, "deadline-return-manager@example.test", "Руководитель",
            canEdit: true, viewScope: DataVisibilityScope.All);
        var task = await CreateTaskAsync(db, author.Id, null, worker.Id);
        task.AuthorName = author.FullName;
        await db.SaveChangesAsync();
        if (marked) await EnableDirectDeadlinePolicyAsync(db, fallback.Id);
        var notifications = new RecordingNotificationService();
        var requester = CreateController(db, notifications, worker);
        var due = task.DueAt.AddDays(1);
        Assert.IsType<CreatedResult>((await requester.CreateDeadlineChangeRequest(task.Id,
            new() { RequestedDueAt = due, Reason = "Встреча перенесена." }, default)).Result);
        var original = await db.TaskJournalDeadlineChangeRequests.AsNoTracking().Include(item => item.CreatedComment).SingleAsync();
        Assert.Equal(author.Id, original.ReviewerUserId);
        if (!marked) await EnableDirectDeadlinePolicyAsync(db, fallback.Id);

        // Once the author also executes the task, the worker must assign the fallback reviewer.
        db.TaskJournalParticipants.Add(new TaskJournalParticipant
        {
            TaskJournalItemId = task.Id,
            UserId = author.Id,
            Role = "assignee",
            DisplayName = author.FullName,
        });
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        var dispatcher = new TaskDeadlineReviewerDispatchProcessor(db, notifications);
        await dispatcher.RefreshRoutesAsync(0, default);
        var routed = await db.TaskJournalDeadlineChangeRequests.AsNoTracking().SingleAsync();
        Assert.Equal(fallback.Id, routed.ReviewerUserId);
        Assert.True(routed.ReviewerDispatchPending);
        notifications.DeadlineReviewers.Clear();

        if (selectedMode)
        {
            db.SystemSettings.AddRange(
                new SystemSetting { Key = "tasks.deadlineChangeRestrictionMode", Value = "selected" },
                new SystemSetting { Key = "tasks.deadlineChangeRestrictedUserIds", Value = $"[{fallback.Id}]" });
            await db.SaveChangesAsync();
        }
        else
        {
            await db.SystemSettings.Where(item => item.Key == "tasks.restrictExecutorDeadlineChanges")
                .ExecuteUpdateAsync(set => set.SetProperty(item => item.Value, "false"));
        }

        var expected = marked ? fallback : author;
        var reviewer = CreateController(db, notifications, expected);
        var previous = CreateController(db, notifications, marked ? author : fallback);
        var result = await reviewer.GetDeadlineChangeRequest(task.Id, original.Id, default);
        var detail = Assert.IsType<TaskJournalDeadlineChangeRequestDto>(Assert.IsType<OkObjectResult>(result.Result).Value);
        var list = await reviewer.GetTasks(null, null, null, null, null, null, approvalScope: true, includeDeadlineChangeRequests: true);
        var row = Assert.Single(Assert.Single(Assert.IsType<PagedResponse<TaskJournalItemDto>>(
            Assert.IsType<OkObjectResult>(list.Result).Value).Items).ActiveDeadlineChangeRequests);
        foreach (var item in new[] { detail, row })
        {
            Assert.Equal(marked, item.RequiresIndependentReviewer);
            Assert.Equal(expected.Id, item.ReviewerUserId);
            Assert.Equal(expected.FullName, item.ReviewerName);
        }
        var excluded = await previous.GetTasks(null, null, null, null, null, null, approvalScope: true);
        Assert.Empty(Assert.IsType<PagedResponse<TaskJournalItemDto>>(Assert.IsType<OkObjectResult>(excluded.Result).Value).Items);
        Assert.Equal(fallback.Id, (await db.TaskJournalDeadlineChangeRequests.AsNoTracking().SingleAsync()).ReviewerUserId);
        Assert.IsType<ForbidResult>((await previous.RejectDeadlineChangeRequest(task.Id, original.Id,
            new() { Comment = "Недоступное решение." }, default)).Result);

        // Delivery may run before the next routing page. Do not notify an obsolete fallback.
        await dispatcher.ProcessAsync(original.Id, default);
        if (!marked) Assert.Empty(notifications.DeadlineReviewers);
        await dispatcher.RefreshRoutesAsync(0, default);
        await dispatcher.ProcessBatchAsync(default);
        Assert.Equal(expected.Id, Assert.Single(notifications.DeadlineReviewers));
        var current = await db.TaskJournalDeadlineChangeRequests.AsNoTracking().Include(item => item.CreatedComment).SingleAsync();
        Assert.Equal(expected.Id, current.ReviewerUserId);
        Assert.Equal(original.CreatedComment!.MetadataJson, current.CreatedComment!.MetadataJson);
        Assert.Equal("pending", current.Status);
        Assert.IsType<OkObjectResult>((await reviewer.ApproveDeadlineChangeRequest(task.Id, original.Id,
            new() { ApprovedDueAt = due }, default)).Result);
        Assert.Equal(due, (await db.TaskJournalItems.AsNoTracking().SingleAsync()).DueAt);
    }

    [Theory]
    [InlineData("requester")]
    [InlineData("co-executor-author")]
    [InlineData("hidden")]
    [InlineData("co-executor-manager")]
    [InlineData("eligible-author")]
    public async Task DirectDeadlinePolicy_ApprovalListUsesCurrentReviewerBeforeBackgroundRefresh(string scenario)
    {
        await using var db = await CreateContextAsync();
        var author = await CreateTaskUserAsync(db, "route-author@example.test", "Постановщик", canEdit: true);
        var worker = await CreateTaskUserAsync(db, "route-worker@example.test", "Исполнитель", canEdit: true);
        var manager = await CreateTaskUserAsync(db, "route-manager@example.test", "Руководитель", canEdit: true,
            viewScope: scenario == "hidden" ? DataVisibilityScope.Own : DataVisibilityScope.All);
        var task = await CreateTaskAsync(db, author.Id, null, worker.Id);
        task.AuthorName = author.FullName;
        if (scenario != "eligible-author")
            db.TaskJournalParticipants.Add(new TaskJournalParticipant
            {
                TaskJournalItemId = task.Id,
                UserId = author.Id,
                Role = "assignee",
                DisplayName = author.FullName,
            });
        if (scenario == "co-executor-manager")
            db.TaskJournalParticipants.Add(new TaskJournalParticipant
            {
                TaskJournalItemId = task.Id,
                UserId = manager.Id,
                Role = "assignee",
                DisplayName = manager.FullName,
            });
        await db.SaveChangesAsync();
        var notifications = new RecordingNotificationService();
        var requester = CreateController(db, notifications, worker);
        Assert.IsType<CreatedResult>((await requester.CreateDeadlineChangeRequest(task.Id,
            new() { RequestedDueAt = task.DueAt.AddDays(1), Reason = "Перенос встречи." }, default)).Result);
        var original = await db.TaskJournalDeadlineChangeRequests.AsNoTracking().SingleAsync();
        Assert.Equal(author.Id, original.ReviewerUserId);
        notifications.DeadlineReviewers.Clear();

        var restrictedId = scenario == "co-executor-author" ? author.Id : worker.Id;
        db.SystemSettings.AddRange(
            new SystemSetting { Key = "tasks.deadlineChangeRestrictionMode", Value = "selected" },
            new SystemSetting { Key = "tasks.deadlineChangeRestrictedUserIds", Value = $"[{restrictedId}]" });
        await EnableDirectDeadlinePolicyAsync(db, manager.Id);
        db.ChangeTracker.Clear();
        var expected = scenario switch
        {
            "hidden" or "co-executor-manager" => null,
            "eligible-author" => author,
            _ => manager,
        };
        var result = await requester.GetDeadlineChangeRequest(task.Id, original.Id, default);
        var detail = Assert.IsType<TaskJournalDeadlineChangeRequestDto>(Assert.IsType<OkObjectResult>(result.Result).Value);
        Assert.True(detail.RequiresIndependentReviewer);
        Assert.Equal(expected?.Id, detail.ReviewerUserId);
        foreach (var user in new[] { author, manager })
        {
            var viewer = CreateController(db, notifications, user);
            var list = await viewer.GetTasks(null, null, null, null, null, null, approvalScope: true,
                includeDeadlineChangeRequests: true, pageSize: 1);
            var page = Assert.IsType<PagedResponse<TaskJournalItemDto>>(Assert.IsType<OkObjectResult>(list.Result).Value);
            var summary = await viewer.GetTaskListSummary(null, null, null, null, null, null, approvalScope: true);
            var counts = Assert.IsType<TaskJournalListSummaryDto>(Assert.IsType<OkObjectResult>(summary.Result).Value);
            Assert.Equal(expected?.Id == user.Id ? 1 : 0, page.Total);
            Assert.Equal(page.Total, counts.Total);
            if (expected?.Id != user.Id)
            {
                Assert.Empty(page.Items);
                continue;
            }
            var row = Assert.Single(Assert.Single(page.Items).ActiveDeadlineChangeRequests);
            Assert.True(row.RequiresIndependentReviewer);
            Assert.Equal(detail.ReviewerUserId, row.ReviewerUserId);
            Assert.Equal(detail.ReviewerName, row.ReviewerName);
        }
        var saved = await db.TaskJournalDeadlineChangeRequests.AsNoTracking().SingleAsync();
        Assert.Equal(author.Id, saved.ReviewerUserId);
        Assert.Equal(original.UpdatedAt, saved.UpdatedAt);
        Assert.Equal("pending", saved.Status);
        Assert.Empty(notifications.DeadlineReviewers);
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
