using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Services;
using Xunit;

namespace PayPlanner.Api.Tests;

public partial class TasksControllerTests
{
    [Fact]
    public async Task CourtTaskRules_TaskEditorCannotForgeReplaceOrTransferCourtSourceTags()
    {
        await using var db = await CreateContextAsync();
        var author = await CreateAdminUserAsync(db, "rules-editor@example.test", "Юрист");
        var client = await CreateClientAsync(db, "Клиент");
        var first = await CreateCaseAsync(db, client.Id, "Основное дело");
        var second = await CreateCaseAsync(db, client.Id, "Другое дело");
        var controller = CreateController(db, new RecordingNotificationService(), author);
        var date = DateTime.UtcNow.Date.AddDays(20).AddHours(10);
        var request = new UpsertTaskJournalItemRequest
        {
            ClientId = client.Id,
            ClientCaseId = first.Id,
            Title = "Работа юриста",
            Type = "courtHearing",
            DueAt = date.AddDays(2),
            Tags = ["ручная", "case-deadline", " CASE-DEADLINE:hearing "],
        };
        var created = await controller.CreateTask(request, default);
        Assert.IsType<CreatedResult>(created.Result);
        var manual = await db.TaskJournalItems.SingleAsync();
        Assert.Equal(new[] { "ручная" }, JsonSerializer.Deserialize<string[]>(manual.TagsJson));
        first.NextHearingAt = date;
        await db.SaveChangesAsync();
        await ClientCaseDeadlineTaskSyncService.SyncAsync(db, first.Id, author.Id, author.FullName, default);
        var attendance = await db.TaskJournalItems.SingleAsync(task => task.DueAt == date);
        request.DueAt = date;
        request.Tags = ["новая", "case-deadline:court-event-123"];
        Assert.IsType<OkObjectResult>((await controller.UpdateTask(attendance.Id, request, default)).Result);
        await db.Entry(attendance).ReloadAsync();
        Assert.Contains("case-deadline:attendance-hearing", attendance.TagsJson);
        Assert.DoesNotContain("court-event-123", attendance.TagsJson);
        Assert.Contains("новая", JsonSerializer.Deserialize<string[]>(attendance.TagsJson)!);
        request.ClientCaseId = second.Id;
        Assert.IsType<OkObjectResult>((await controller.UpdateTask(attendance.Id, request, default)).Result);
        await db.Entry(attendance).ReloadAsync();
        Assert.Equal(second.Id, attendance.ClientCaseId);
        Assert.Equal(new[] { "новая" }, JsonSerializer.Deserialize<string[]>(attendance.TagsJson));
    }
}
