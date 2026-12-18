using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Models;
using Xunit;

namespace PayPlanner.Api.Tests;

public partial class TasksControllerTests
{
    [Theory]
    [InlineData("bulk-submit")]
    [InlineData("bulk-then-submit")]
    [InlineData("edit-then-submit")]
    public async Task CompletionApprovalReassignmentAfterRevisionRequiresFreshDecisions(string channel)
    {
        await using var db = await CreateContextAsync();
        var admin = await CreateAdminUserAsync(db, "dispatcher@example.test", "Администратор");
        var manager = await CreateAdminUserAsync(db, "reviewer@example.test", "Руководитель");
        var second = await CreateTaskUserAsync(db, "second@example.test", "Второй", canEdit: false);
        var oldWorker = await CreateTaskUserAsync(db, "first-worker@example.test", "Первый исполнитель", canEdit: true);
        var newWorker = await CreateTaskUserAsync(db, "next-worker@example.test", "Новый исполнитель", canEdit: true);
        var client = await CreateClientAsync(db, "Учебный клиент");
        var task = await CreateTaskAsync(db, manager.Id, client.Id, oldWorker.Id, result: "Первая версия", status: "revision");
        var notifications = new RecordingNotificationService();
        var controller = CreateController(db, notifications, admin);
        ApprovalOk(await controller.UpdateSettings(new()
        {
            CompletionApprovalMode = "all",
            CompletionApprovalReviewerUserId = manager.Id,
        }, default));
        task.Participants.Add(new()
        {
            Role = "approver",
            UserId = manager.Id,
            DisplayName = "Руководитель",
            SortOrder = 1,
            ApprovalStatus = "approved",
            Resolution = "Принято",
            RespondedAt = DateTime.UtcNow.AddDays(-2),
        });
        task.Participants.Add(new()
        {
            Role = "approver",
            UserId = second.Id,
            DisplayName = "Второй",
            SortOrder = 2,
            ApprovalStatus = "revisionRequested",
            Resolution = "Уточните результат",
            RespondedAt = DateTime.UtcNow.AddDays(-1),
        });
        await db.SaveChangesAsync();

        const string revisedResult = "Результат нового исполнителя";
        if (channel == "edit-then-submit")
        {
            ApprovalOk(await controller.UpdateTask(task.Id, new()
            {
                ClientId = client.Id,
                AssigneeUserId = newWorker.Id,
                Title = task.Title,
                DueAt = task.DueAt,
                Status = "inProgress",
                Result = task.Result,
                Participants =
                [
                    new() { Role = "approver", UserId = manager.Id, SortOrder = 1, ApprovalStatus = "approved" },
                    new() { Role = "approver", UserId = second.Id, SortOrder = 2, ApprovalStatus = "revisionRequested" },
                ],
            }, default));
        }
        else
        {
            var submitNow = channel == "bulk-submit";
            var response = await controller.BulkUpdateTasks(new()
            {
                Ids = [task.Id],
                AssigneeUserId = newWorker.Id,
                Status = submitNow ? "onApproval" : null,
                Result = submitNow ? revisedResult : null,
            }, default);
            Assert.Equal(1, GetAnonymousInt(Assert.IsType<OkObjectResult>(response.Result).Value, "updated"));
        }

        db.ChangeTracker.Clear();
        var executor = CreateController(db, notifications, newWorker);
        if (channel != "bulk-submit")
        {
            Assert.Equal("Руководитель", ApprovalOk(await executor.GetCompletionRoute(task.Id, default)).ReviewerName);
            ApprovalOk(await executor.UpdateStatus(task.Id, new() { Status = "onApproval", Result = revisedResult }, default));
        }
        var saved = await db.TaskJournalItems.AsNoTracking().Include(row => row.Participants).SingleAsync(row => row.Id == task.Id);
        Assert.Equal(newWorker.Id, saved.AssigneeUserId);
        Assert.Equal("onApproval", saved.Status);
        Assert.Equal(revisedResult, saved.Result);
        var stages = saved.Participants.Where(row => row.Role == "approver").OrderBy(row => row.SortOrder).ToArray();
        Assert.Equal(2, stages.Length);
        Assert.Equal(manager.Id, stages[0].UserId);
        Assert.Equal(second.Id, stages[1].UserId);
        Assert.All(stages, stage =>
        {
            Assert.Equal("pending", stage.ApprovalStatus);
            Assert.Null(stage.RespondedAt);
            Assert.Null(stage.Resolution);
        });
        Assert.Equal("Руководитель", ApprovalOk(await executor.GetCompletionRoute(task.Id, default)).ReviewerName);
    }

    [Theory]
    [InlineData("remove")]
    [InlineData("status")]
    [InlineData("bulk")]
    [InlineData("edit")]
    public async Task CompletionApprovalOptionalRecoveryRequiresAnAvailablePendingStep(string channel)
    {
        await using var db = await CreateContextAsync();
        var manager = await CreateAdminUserAsync(db, "manager@example.test", "Руководитель");
        var worker = await CreateTaskUserAsync(db, "worker@example.test", "Исполнитель", canEdit: true);
        var second = await CreateTaskUserAsync(db, "second@example.test", "Второй", canEdit: false);
        var client = await CreateClientAsync(db, "Учебный клиент");
        const string result = "Сохранённый результат";
        var task = await CreateTaskAsync(db, manager.Id, client.Id, worker.Id, result: result, status: "onApproval",
            updatedAt: DateTime.UtcNow.AddMinutes(-10), approvalDueAt: DateTime.UtcNow.AddHours(1));
        var notifications = new RecordingNotificationService();
        var controller = CreateController(db, notifications, manager);
        ApprovalOk(await controller.UpdateSettings(new() { CompletionApprovalMode = "off" }, default));
        task.Participants.Add(new()
        {
            Role = "approver",
            UserId = manager.Id,
            DisplayName = "Руководитель",
            SortOrder = 1,
            ApprovalStatus = "approved",
            Resolution = "Принято",
            RespondedAt = DateTime.UtcNow.AddDays(-1),
        });
        task.Participants.Add(new()
        {
            Role = "approver",
            UserId = second.Id,
            DisplayName = "Второй",
            SortOrder = 2,
            ApprovalStatus = "pending",
        });
        (await db.RolePermissions.SingleAsync(row => row.RoleId == second.RoleId && row.Section == RolePermissionCatalog.Tasks)).CanView = false;
        await db.SaveChangesAsync();
        var route = ApprovalOk(await controller.GetCompletionRoute(task.Id, default));
        Assert.True(route.CanReturnForCorrection);
        Assert.Equal(task.Participants.Single(row => row.UserId == second.Id).Id, route.BlockedParticipantId);
        var recovered = ApprovalOk(await controller.ReturnForApprovalCorrection(task.Id, new()
        {
            ExpectedUpdatedAt = task.UpdatedAt?.ToString("O"),
            ExpectedParticipantId = route.BlockedParticipantId,
            Reason = "Согласующий лишён доступа к задачам",
        }, default));
        Assert.Equal("inProgress", recovered.Status);
        Assert.Equal(result, recovered.Result);
        db.ChangeTracker.Clear();
        var executor = CreateController(db, notifications, worker);
        if (channel == "remove")
        {
            ApprovalOk(await controller.UpdateTask(task.Id, new()
            {
                ClientId = client.Id,
                Title = task.Title,
                AssigneeUserId = worker.Id,
                DueAt = task.DueAt,
                Status = "inProgress",
                Result = result,
                Participants = [new() { Role = "approver", UserId = manager.Id, ApprovalStatus = "approved" }],
            }, default));
            db.ChangeTracker.Clear();
            ApprovalOk(await executor.UpdateStatus(task.Id, new() { Status = "onApproval", Result = result }, default));
            var current = ApprovalOk(await controller.GetCompletionRoute(task.Id, default));
            Assert.True(current.Active);
            Assert.Equal("Руководитель", current.ReviewerName);
            Assert.False(current.CanReturnForCorrection);
        }
        else if (channel == "bulk")
        {
            var response = await controller.BulkUpdateTasks(new() { Ids = [task.Id], Status = "onApproval", Result = result }, default);
            Assert.Equal(0, GetAnonymousInt(Assert.IsType<OkObjectResult>(response.Result).Value, "updated"));
        }
        else if (channel == "edit")
        {
            var response = await controller.UpdateTask(task.Id, new()
            {
                ClientId = client.Id,
                Title = task.Title,
                AssigneeUserId = worker.Id,
                DueAt = task.DueAt,
                Status = "onApproval",
                Result = result,
                Participants =
                [
                    new() { Role = "approver", UserId = manager.Id },
                    new() { Role = "approver", UserId = second.Id },
                ],
            }, default);
            Assert.IsType<BadRequestObjectResult>(response.Result);
        }
        else
        {
            var response = await executor.UpdateStatus(task.Id, new() { Status = "onApproval", Result = result }, default);
            Assert.IsType<BadRequestObjectResult>(response.Result);
        }

        var saved = await db.TaskJournalItems.AsNoTracking().Include(row => row.Participants).SingleAsync(row => row.Id == task.Id);
        Assert.Equal(result, saved.Result);
        var stages = saved.Participants.Where(row => row.Role == "approver").ToArray();
        if (channel == "remove")
        {
            Assert.Equal("onApproval", saved.Status);
            var stage = Assert.Single(stages);
            Assert.Equal(manager.Id, stage.UserId);
            Assert.Equal("pending", stage.ApprovalStatus);
            Assert.Null(stage.RespondedAt);
            Assert.Null(stage.Resolution);
        }
        else
        {
            Assert.Equal("inProgress", saved.Status);
            Assert.Contains(stages, stage => stage.UserId == second.Id);
            Assert.Empty(await db.TaskStatusNotificationOutboxes.ToListAsync());
        }
    }
}
