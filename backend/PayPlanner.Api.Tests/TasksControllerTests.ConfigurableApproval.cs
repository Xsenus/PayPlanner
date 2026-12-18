using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Models.Requests;
using Xunit;

namespace PayPlanner.Api.Tests;

public partial class TasksControllerTests
{
    [Fact]
    public async Task CompletionApprovalAdminSettingsRejectInvalidChangesAndSurviveLegacyClients()
    {
        await using var db = await CreateContextAsync();
        var owner = await CreateAdminUserAsync(db, "owner@example.test", "Руководитель");
        var worker = await CreateTaskUserAsync(db, "worker@example.test", "Исполнитель", canEdit: true);
        var notifications = new RecordingNotificationService();
        var admin = CreateController(db, notifications, owner);
        var defaults = ApprovalOk(await admin.GetSettings(default));
        Assert.Equal("keepOrder", defaults.CompletionApprovalStageOrder);
        Assert.Equal("resume", defaults.CompletionApprovalOnRevision);
        var settings = new TaskJournalSettingsRequest
        {
            CompletionApprovalStageOrder = "requiredFirst",
            CompletionApprovalOnRevision = "restart",
        };
        Assert.IsType<ForbidResult>((await CreateController(db, notifications, worker).UpdateSettings(settings, default)).Result);
        ApprovalOk(await admin.UpdateSettings(settings, default));
        Assert.IsType<BadRequestObjectResult>((await admin.UpdateSettings(new()
        {
            CompletionApprovalStageOrder = "keepOrder",
            CompletionApprovalOnRevision = "ignored",
        }, default)).Result);
        Assert.IsType<BadRequestObjectResult>((await admin.UpdateSettings(new()
        {
            CompletionApprovalStageOrder = "ignored",
            CompletionApprovalOnRevision = "resume",
        }, default)).Result);
        ApprovalOk(await admin.UpdateSettings(new(), default));
        db.ChangeTracker.Clear();
        var actual = ApprovalOk(await admin.GetSettings(default));
        Assert.Equal("requiredFirst", actual.CompletionApprovalStageOrder);
        Assert.Equal("restart", actual.CompletionApprovalOnRevision);
    }

    [Theory]
    [InlineData("status", "keepOrder", "resume")]
    [InlineData("edit", "requiredFirst", "resume")]
    [InlineData("bulk", "requiredFirst", "resume")]
    [InlineData("status", "requiredFirst", "restart")]
    [InlineData("edit", "keepOrder", "restart")]
    [InlineData("bulk", "requiredFirst", "restart")]
    [InlineData("replaceTeam", "keepOrder", "resume")]
    public async Task CompletionApprovalSettingsMatchPreviewAndPersistedOrder(string channel, string order, string revision)
    {
        await using var db = await CreateContextAsync();
        var owner = await CreateAdminUserAsync(db, "owner@example.test", "Руководитель");
        var worker = await CreateTaskUserAsync(db, "worker@example.test", "Исполнитель", canEdit: true, canEditOthers: true);
        var helper = await CreateTaskUserAsync(db, "helper@example.test", "Помощник", canEdit: true);
        var manual = await CreateTaskUserAsync(db, "manual@example.test", "Согласующий", canEdit: false);
        var client = await CreateClientAsync(db, "Учебный клиент");
        var task = await CreateTaskAsync(db, owner.Id, client.Id, worker.Id, status: "revision");
        var notifications = new RecordingNotificationService();
        ApprovalOk(await CreateController(db, notifications, owner).UpdateSettings(new()
        {
            CompletionApprovalMode = "all",
            CompletionApprovalOrder = "managerOnly",
            CompletionApprovalReviewerUserId = owner.Id,
            CompletionApprovalStageOrder = order,
            CompletionApprovalOnRevision = revision,
            RestrictExecutorEditing = false,
        }, default));
        var when = DateTime.UtcNow.AddDays(-1);
        task.Participants.Add(new() { Role = "assignee", UserId = helper.Id, DisplayName = "Помощник", SortOrder = 1 });
        task.Participants.Add(new()
        {
            Role = "approver",
            UserId = manual.Id,
            DisplayName = "Согласующий",
            SortOrder = 0,
            ApprovalStatus = "approved",
            Resolution = "Проверено",
            RespondedAt = when,
        });
        task.Participants.Add(new()
        {
            Role = "approver",
            UserId = owner.Id,
            DisplayName = "Руководитель",
            SortOrder = 1,
            ApprovalStatus = "revisionRequested",
            Resolution = "Уточните",
            RespondedAt = when,
        });
        await db.SaveChangesAsync();
        var executor = CreateController(db, notifications, worker);
        var route = ApprovalOk(await executor.GetCompletionRoute(task.Id, default));
        var restart = revision == "restart";
        var move = order == "requiredFirst";
        Assert.Equal(restart && !move ? manual.Id : owner.Id, route.ReviewerUserId);
        if (channel is "bulk" or "replaceTeam")
        {
            var result = await executor.BulkUpdateTasks(new()
            {
                Ids = [task.Id],
                Status = "onApproval",
                Result = "Готово",
                AssigneeUserId = channel == "replaceTeam" ? worker.Id : null,
            }, default);
            Assert.Equal(1, GetAnonymousInt(Assert.IsType<OkObjectResult>(result.Result).Value, "updated"));
        }
        else if (channel == "edit")
        {
            ApprovalOk(await executor.UpdateTask(task.Id, new()
            {
                ClientId = client.Id,
                AssigneeUserId = worker.Id,
                Title = task.Title,
                DueAt = task.DueAt,
                Status = "onApproval",
                Result = "Готово",
                Participants =
                [
                    new() { Role = "assignee", UserId = worker.Id, SortOrder = 0 },
                    new() { Role = "assignee", UserId = helper.Id, SortOrder = 1 },
                    new() { Role = "approver", UserId = manual.Id, SortOrder = 0 },
                    new() { Role = "approver", UserId = owner.Id, SortOrder = 1, ApprovalStatus = "approved" },
                ],
            }, default));
        }
        else
        {
            ApprovalOk(await executor.UpdateStatus(task.Id, new() { Status = "onApproval", Result = "Готово" }, default));
        }
        db.ChangeTracker.Clear();
        var stages = await db.TaskJournalParticipants.Where(row => row.Role == "approver").OrderBy(row => row.SortOrder).ToListAsync();
        Assert.Equal(2, stages.Count);
        restart |= channel == "replaceTeam";
        Assert.Equal(move ? owner.Id : manual.Id, stages[0].UserId);
        var prior = Assert.Single(stages, row => row.UserId == manual.Id);
        Assert.Equal(restart ? "pending" : "approved", prior.ApprovalStatus);
        Assert.Equal(restart ? null : "Проверено", prior.Resolution);
        Assert.Equal(!restart, prior.RespondedAt.HasValue);
        var returned = Assert.Single(stages, row => row.UserId == owner.Id);
        Assert.Equal("pending", returned.ApprovalStatus);
        Assert.Null(returned.RespondedAt);
        Assert.Null(returned.Resolution);
        var expected = channel == "replaceTeam" ? manual.Id : route.ReviewerUserId;
        Assert.Equal(expected, stages.First(row => row.ApprovalStatus == "pending").UserId);
        Assert.Equal(expected, ApprovalOk(await executor.GetCompletionRoute(task.Id, default)).ReviewerUserId);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task CompletionApprovalOptionalModeRejectsExecutorAsManualReviewer(bool active)
    {
        await using var db = await CreateContextAsync();
        var owner = await CreateAdminUserAsync(db, "owner@example.test", "Руководитель");
        var worker = await CreateTaskUserAsync(db, "worker@example.test", "Исполнитель", canEdit: true, canEditOthers: true);
        var client = await CreateClientAsync(db, "Учебный клиент");
        var task = await CreateTaskAsync(db, owner.Id, client.Id, worker.Id, result: "Готово", status: active ? "onApproval" : "inProgress");
        task.Participants.Add(new()
        {
            Role = "approver",
            UserId = worker.Id,
            DisplayName = "Исполнитель",
            SortOrder = 0,
            ApprovalStatus = "pending",
        });
        await db.SaveChangesAsync();
        var notifications = new RecordingNotificationService();
        var executor = CreateController(db, notifications, worker);
        var step = task.Participants.Single(item => item.Role == "approver");
        if (active)
        {
            var request = new UpdateTaskJournalApprovalRequest { ParticipantId = step.Id, Decision = "approved", FinalAction = "complete" };
            Assert.IsType<BadRequestObjectResult>((await executor.UpdateApproval(task.Id, request, default)).Result);
            Assert.IsType<BadRequestObjectResult>((await CreateController(db, notifications, owner).UpdateApproval(task.Id, request, default)).Result);
        }
        else
        {
            Assert.IsType<BadRequestObjectResult>((await executor.UpdateStatus(task.Id,
                new() { Status = "onApproval", Result = "Готово" }, default)).Result);
            var result = await executor.BulkUpdateTasks(new() { Ids = [task.Id], Status = "onApproval", Result = "Готово" }, default);
            Assert.Equal(0, GetAnonymousInt(Assert.IsType<OkObjectResult>(result.Result).Value, "updated"));
        }
        db.ChangeTracker.Clear();
        Assert.Equal(active ? "onApproval" : "inProgress", (await db.TaskJournalItems.SingleAsync()).Status);
        Assert.Equal("pending", (await db.TaskJournalParticipants.SingleAsync(item => item.Role == "approver")).ApprovalStatus);
    }

    [Fact]
    public async Task CompletionApprovalOptionalQueueCannotTurnPendingReviewerIntoExecutorOrStartEmptyOverdue()
    {
        await using var db = await CreateContextAsync();
        var owner = await CreateAdminUserAsync(db, "owner@example.test", "Руководитель");
        var worker = await CreateTaskUserAsync(db, "worker@example.test", "Исполнитель", canEdit: true);
        var reviewer = await CreateTaskUserAsync(db, "review@example.test", "Согласующий", canEdit: true);
        var client = await CreateClientAsync(db, "Учебный клиент");
        var task = await CreateTaskAsync(db, owner.Id, client.Id, worker.Id, result: "Готово", status: "onApproval");
        var empty = await CreateTaskAsync(db, owner.Id, client.Id, worker.Id, status: "inProgress");
        task.Participants.Add(new()
        {
            Role = "approver",
            UserId = reviewer.Id,
            DisplayName = "Согласующий",
            SortOrder = 0,
            ApprovalStatus = "pending",
        });
        await db.SaveChangesAsync();
        var admin = CreateController(db, new RecordingNotificationService(), owner);
        var result = await admin.BulkUpdateTasks(new() { Ids = [task.Id], AssigneeUserId = reviewer.Id }, default);
        Assert.Equal(0, GetAnonymousInt(Assert.IsType<OkObjectResult>(result.Result).Value, "updated"));
        Assert.IsType<BadRequestObjectResult>((await admin.UpdateTask(task.Id, new()
        {
            ClientId = client.Id,
            AssigneeUserId = reviewer.Id,
            Title = task.Title,
            DueAt = task.DueAt,
            Status = "onApproval",
            Result = task.Result,
            Participants = [new() { Role = "approver", UserId = reviewer.Id }],
        }, default)).Result);
        Assert.IsType<BadRequestObjectResult>((await admin.UpdateStatus(empty.Id,
            new() { Status = "overdueApproval", Result = "Готово" }, default)).Result);
        db.ChangeTracker.Clear();
        Assert.Equal(worker.Id, (await db.TaskJournalItems.SingleAsync(item => item.Id == task.Id)).AssigneeUserId);
        Assert.Equal("inProgress", (await db.TaskJournalItems.SingleAsync(item => item.Id == empty.Id)).Status);
    }

    [Theory]
    [InlineData("missing")]
    [InlineData("invalid")]
    [InlineData("old-stage")]
    [InlineData("old-version")]
    public async Task CompletionApprovalRejectsStaleOrMissingDecisionWithoutSideEffects(string error)
    {
        await using var db = await CreateContextAsync();
        var owner = await CreateAdminUserAsync(db, "owner@example.test", "Руководитель");
        var worker = await CreateTaskUserAsync(db, "worker@example.test", "Исполнитель", canEdit: true);
        var client = await CreateClientAsync(db, "Учебный клиент");
        var task = await CreateTaskAsync(db, owner.Id, client.Id, worker.Id, result: "После доработки",
            status: "onApproval", updatedAt: DateTime.UtcNow.AddMinutes(-1));
        task.Participants.Add(new()
        {
            Role = "approver",
            UserId = owner.Id,
            DisplayName = "Руководитель",
            ApprovalStatus = "pending",
        });
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        var admin = CreateController(db, new RecordingNotificationService(), owner);
        var view = ApprovalOk(await admin.GetTask(task.Id, default));
        Assert.NotNull(view.UpdatedAt);
        var stage = Assert.Single(view.Participants, item => item.Role == "approver");
        var request = new UpdateTaskJournalApprovalRequest
        {
            ParticipantId = error == "old-stage" ? stage.Id + 1 : stage.Id,
            ExpectedUpdatedAt = error switch
            {
                "old-stage" => view.UpdatedAt,
                "invalid" => "invalid",
                "old-version" => DateTime.UtcNow.AddDays(-1).ToString("O"),
                _ => null,
            },
            Decision = "approved",
            FinalAction = "complete",
        };
        Assert.IsType<ConflictObjectResult>((await admin.UpdateApproval(task.Id, request, default)).Result);
        db.ChangeTracker.Clear();
        Assert.Equal("onApproval", (await db.TaskJournalItems.SingleAsync()).Status);
        Assert.Equal("pending", (await db.TaskJournalParticipants.SingleAsync(item => item.Role == "approver")).ApprovalStatus);
        Assert.False(await db.TaskStatusNotificationOutboxes.AnyAsync());
        Assert.False(await db.TaskJournalComments.AnyAsync());
        request.ExpectedUpdatedAt = view.UpdatedAt;
        request.ParticipantId = stage.Id;
        Assert.Equal("done", ApprovalOk(await admin.UpdateApproval(task.Id, request, default)).Status);
    }
}
