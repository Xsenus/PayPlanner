using System.Net;
using System.Net.Http.Json;
using System.Security.Claims;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using PayPlanner.Api.Controllers;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services.Notifications;
using Xunit;

namespace PayPlanner.Api.Tests;

public partial class TasksControllerTests
{
    [Fact]
    public async Task CompletionApprovalModesPreserveSelectionAndKeepPolicyPrivate()
    {
        await using var db = await CreateContextAsync();
        var admin = await CreateAdminUserAsync(db, "approval-mode-admin@example.local", "Администратор");
        var user = await CreateTaskUserAsync(db, "approval-mode-user@example.local", "Исполнитель", canEdit: true);
        var notifications = new RecordingNotificationService();
        var adminController = CreateController(db, notifications, admin);
        var userController = CreateController(db, notifications, user);
        var task = await CreateTaskAsync(db, user.Id, null, user.Id, result: "Готово", status: "inProgress");
        var adminTask = await CreateTaskAsync(db, admin.Id, null, admin.Id, result: "Готово", status: "inProgress");
        var settings = new TaskJournalSettingsRequest
        {
            CompletionApprovalMode = "selected",
            CompletionApprovalRequiredUserIds = [user.Id],
            CompletionApprovalReviewerUserId = admin.Id,
        };
        var done = new UpdateTaskJournalStatusRequest { Status = "done" };

        var stored = ApprovalOk(await adminController.UpdateSettings(settings, default));
        Assert.Equal("selected", stored.CompletionApprovalMode);
        Assert.Equal([user.Id], stored.CompletionApprovalRequiredUserIds);
        var viewer = ApprovalOk(await userController.GetSettings(default));
        Assert.Empty(viewer.CompletionApprovalRequiredUserIds);
        Assert.True(viewer.CompletionApprovalRequiredForCurrentUser);
        Assert.False(viewer.CanCompleteWithoutApproval);
        Assert.True(ApprovalOk(await userController.GetTask(task.Id, default)).CompletionApprovalRequired);
        var savedTask = await userController.UpdateTask(task.Id, new UpsertTaskJournalItemRequest
        {
            IsInternal = true,
            DueAt = task.DueAt,
            Title = "Уточнение задачи",
            Result = task.Result,
            Status = task.Status,
            AssigneeUserId = user.Id,
        }, default);
        Assert.True(ApprovalOk(savedTask).CompletionApprovalRequired);
        Assert.IsType<BadRequestObjectResult>((await userController.UpdateStatus(task.Id, done, default)).Result);
        Assert.IsType<OkObjectResult>((await adminController.UpdateStatus(adminTask.Id, done, default)).Result);

        var legacy = ApprovalOk(await adminController.UpdateSettings(
            new TaskJournalSettingsRequest { RequireCompletionApproval = false }, default));
        Assert.Equal("selected", legacy.CompletionApprovalMode);
        settings.CompletionApprovalRequiredUserIds = null;
        settings.CompletionApprovalReviewerUserId = null;
        settings.CompletionApprovalMode = "all";
        var all = ApprovalOk(await adminController.UpdateSettings(settings, default));
        Assert.True(all.RequireCompletionApproval);
        Assert.Equal([user.Id], all.CompletionApprovalRequiredUserIds);
        var anotherAdminTask = await CreateTaskAsync(db, admin.Id, null, admin.Id, result: "Готово", status: "inProgress");
        Assert.IsType<BadRequestObjectResult>((await adminController.UpdateStatus(anotherAdminTask.Id, done, default)).Result);

        settings.CompletionApprovalMode = "off";
        var off = ApprovalOk(await adminController.UpdateSettings(settings, default));
        Assert.Equal([user.Id], off.CompletionApprovalRequiredUserIds);
        Assert.IsType<OkObjectResult>((await userController.UpdateStatus(task.Id, done, default)).Result);
        settings.CompletionApprovalMode = "selected";
        Assert.Equal([user.Id], ApprovalOk(await adminController.UpdateSettings(settings, default)).CompletionApprovalRequiredUserIds);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task CompletionApprovalUsesOldAndNewExecutorsWhenSaving(bool previouslySelected)
    {
        await using var db = await CreateContextAsync();
        var admin = await CreateAdminUserAsync(db, "assignment-approval-admin@example.local", "Администратор");
        var chosen = await CreateTaskUserAsync(db, "assignment-approval-chosen@example.local", "Выбранный", canEdit: true);
        var other = await CreateTaskUserAsync(db, "assignment-approval-other@example.local", "Другой", canEdit: true);
        var controller = CreateController(db, new RecordingNotificationService(), admin);
        var client = await CreateClientAsync(db, "Дело с меняющимся исполнителем");
        Assert.IsType<OkObjectResult>((await controller.UpdateSettings(new TaskJournalSettingsRequest
        {
            CompletionApprovalMode = "selected",
            CompletionApprovalRequiredUserIds = [chosen.Id],
            CompletionApprovalReviewerUserId = other.Id,
        }, default)).Result);
        var task = await CreateTaskAsync(db, admin.Id, client.Id, other.Id, result: "Готово", status: "inProgress");
        if (previouslySelected)
        {
            task.Participants.Add(new TaskJournalParticipant { UserId = chosen.Id, Role = "assignee", DisplayName = "Выбранный" });
            await db.SaveChangesAsync();
        }

        var request = new UpsertTaskJournalItemRequest
        {
            ClientId = client.Id,
            AssigneeUserId = previouslySelected ? other.Id : chosen.Id,
            Title = task.Title,
            DueAt = task.DueAt,
            Result = "Готово",
            Status = "done",
        };
        Assert.IsType<BadRequestObjectResult>((await controller.UpdateTask(task.Id, request, default)).Result);
        var bulk = await controller.BulkUpdateTasks(new BulkUpdateTaskJournalItemsRequest
        {
            Ids = [task.Id],
            Status = "done",
            AssigneeUserId = request.AssigneeUserId,
        }, default);
        Assert.Equal(0, GetAnonymousInt(Assert.IsType<OkObjectResult>(bulk.Result).Value, "updated"));
        Assert.Equal("inProgress", (await db.TaskJournalItems.AsNoTracking().SingleAsync(item => item.Id == task.Id)).Status);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task CompletionApprovalRequiresActualReviewerForAdministratorExecutor(bool additionalExecutor)
    {
        await using var db = await CreateContextAsync();
        var executor = await CreateAdminUserAsync(db, "executor-admin-approval@example.local", "Администратор-исполнитель");
        var unrelated = await CreateAdminUserAsync(db, "unrelated-admin-approval@example.local", "Другой администратор");
        var author = await CreateTaskUserAsync(db, "unavailable-author-approval@example.local", "Недоступный автор", canEdit: true);
        var reviewer = await CreateTaskUserAsync(db, "manager-admin-approval@example.local", "Руководитель", canEdit: false);
        db.RolePermissions.Add(new RolePermission { RoleId = executor.RoleId, Section = RolePermissionCatalog.Tasks, CanView = true, CanCompleteOthers = true });
        author.IsActive = false;
        await db.SaveChangesAsync();
        var notifications = new RecordingNotificationService();
        var controller = CreateController(db, notifications, executor);
        Assert.IsType<OkObjectResult>((await controller.UpdateSettings(new TaskJournalSettingsRequest
        {
            CompletionApprovalMode = "selected",
            CompletionApprovalRequiredUserIds = [executor.Id],
            CompletionApprovalReviewerUserId = reviewer.Id,
            AllowAdminCompleteAnyTask = false,
        }, default)).Result);
        var task = await CreateTaskAsync(db, additionalExecutor ? author.Id : executor.Id, null,
            additionalExecutor ? reviewer.Id : executor.Id, result: "Готово", status: "inProgress");
        if (additionalExecutor)
        {
            var primary = await CreateTaskUserAsync(db, "primary-approval-case@example.local", "Первый исполнитель", canEdit: false);
            task.AssigneeUserId = primary.Id;
            task.Participants.Add(new TaskJournalParticipant { UserId = executor.Id, Role = "assignee", DisplayName = "Администратор-исполнитель" });
            await db.SaveChangesAsync();
        }

        var draft = new UpdateTaskJournalStatusRequest { Status = "done" };
        Assert.IsType<BadRequestObjectResult>((await controller.UpdateStatus(task.Id, draft, default)).Result);
        draft.Status = "onApproval";
        Assert.IsType<OkObjectResult>((await controller.UpdateStatus(task.Id, draft, default)).Result);
        var reviewerParticipant = await db.TaskJournalParticipants.SingleAsync(item => item.TaskJournalItemId == task.Id && item.Role == "approver");
        Assert.Equal(reviewer.Id, reviewerParticipant.UserId);
        var decision = new UpdateTaskJournalApprovalRequest { ParticipantId = reviewerParticipant.Id, Decision = "approved", FinalAction = "complete" };
        Assert.IsType<BadRequestObjectResult>((await controller.UpdateApproval(task.Id, decision, default)).Result);
        Assert.IsType<ForbidResult>((await CreateController(db, notifications, unrelated).UpdateApproval(task.Id, decision, default)).Result);
        Assert.IsType<OkObjectResult>((await controller.UpdateSettings(
            new TaskJournalSettingsRequest { AllowAdminCompleteAnyTask = true }, default)).Result);
        Assert.IsType<ForbidResult>((await controller.CompleteWithoutApproval(task.Id,
            new CompleteTaskWithoutApprovalRequest { Reason = "Тестовая причина" }, default)).Result);

        var leader = CreateController(db, notifications, reviewer);
        decision.Decision = "revisionRequested";
        decision.Resolution = "Уточнить результат";
        Assert.Equal("revision", ApprovalOk(await leader.UpdateApproval(task.Id, decision, default)).Status);
        draft.Result = "Уточнённый результат";
        Assert.IsType<OkObjectResult>((await controller.UpdateStatus(task.Id, draft, default)).Result);
        decision.Decision = "approved";
        decision.Resolution = null;
        Assert.Equal("done", ApprovalOk(await leader.UpdateApproval(task.Id, decision, default)).Status);
    }

    [Fact]
    public async Task CompletionApprovalHttpStatusCannotUseTheExceptionPayload()
    {
        await using var db = await CreateContextAsync();
        var actor = await CreateAdminUserAsync(db, "approval-http-admin@example.local", "Администратор");
        var executor = await CreateTaskUserAsync(db, "approval-http-executor@example.local", "Исполнитель", canEdit: true);
        var leader = await CreateTaskUserAsync(db, "approval-http-leader@example.local", "Руководитель", canEdit: false);
        db.RolePermissions.Add(new RolePermission { RoleId = actor.RoleId, Section = RolePermissionCatalog.Tasks, CanView = true, CanCompleteOthers = true });
        await db.SaveChangesAsync();
        var task = await CreateTaskAsync(db, actor.Id, null, executor.Id, result: "Результат готов.", status: "inProgress");
        var notifications = new RecordingNotificationService();
        ApprovalOk(await CreateController(db, notifications, actor).UpdateSettings(new TaskJournalSettingsRequest
        {
            CompletionApprovalMode = "selected",
            CompletionApprovalRequiredUserIds = [executor.Id],
            CompletionApprovalReviewerUserId = leader.Id,
            AllowAdminCompleteAnyTask = true,
        }, default));
        using var server = new TestServer(new WebHostBuilder().UseEnvironment("Testing")
            .UseSetting("BackgroundServices:Enabled", "false").UseSetting("Email:Enabled", "false")
            .ConfigureServices(services =>
            {
                services.AddSingleton(db);
                services.AddSingleton<INotificationService>(notifications);
                services.AddAuthorization();
                services.AddControllers().AddApplicationPart(typeof(TasksController).Assembly);
            }).Configure(app =>
            {
                app.UseRouting();
                app.Use(next => context =>
                {
                    context.User = new ClaimsPrincipal(new ClaimsIdentity(
                        [new Claim(ClaimTypes.NameIdentifier, actor.Id.ToString())], "approval-fixture"));
                    return next(context);
                });
                app.UseAuthorization();
                app.UseEndpoints(endpoints => endpoints.MapControllers());
            }));
        using var client = server.CreateClient();
        using var rejected = await client.PatchAsJsonAsync($"/api/tasks/{task.Id}/status",
            new { status = "done", reason = "Попытка передать причину через обычный статус" });
        Assert.Equal(HttpStatusCode.BadRequest, rejected.StatusCode);
        using var completed = await client.PostAsJsonAsync($"/api/tasks/{task.Id}/completion-exception",
            new { reason = "Независимая проверка проведена вне CRM." });
        Assert.Equal(HttpStatusCode.OK, completed.StatusCode);
        var body = await completed.Content.ReadFromJsonAsync<TaskJournalItemDto>();
        Assert.Equal("done", body?.Status);
        Assert.True(body?.CompletionApprovalRequired);
    }

    private static T ApprovalOk<T>(ActionResult<T> result)
        => Assert.IsType<T>(Assert.IsType<OkObjectResult>(result.Result).Value);
}
