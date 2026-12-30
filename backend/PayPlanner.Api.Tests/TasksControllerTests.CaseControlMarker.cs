using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Services;
using Xunit;

namespace PayPlanner.Api.Tests;

public partial class TasksControllerTests
{
    private static Dictionary<string, string?> CaseControlMarkerSettings() => new()
    {
        ["TaskJournal:Automation:Enabled"] = "true",
        ["TaskJournal:Automation:InactiveDays"] = "14",
        ["TaskJournal:Automation:EscalationDays"] = "30",
        ["TaskJournal:Automation:Limit"] = "10",
    };

    private static Task<CaseInactivityAutomationCaseRow> ReadCaseControlMarkerAsync(PaymentContext db, DateTime now)
        => CaseInactivityAutomationQuery.Build(db, [], false, now.AddDays(-14), now.AddDays(-30)).SingleAsync();

    [Fact]
    public async Task CaseControlMarker_SchedulerCreatedTaskRepeatsOnceAndItsOwnHistoryDoesNotResetActivity()
    {
        await using var db = await CreateContextAsync();
        var responsible = await CreateAdminUserAsync(db, "control-cycle@example.test", "Ответственный");
        var client = await CreateClientAsync(db, "Клиент");
        client.ResponsibleUserId = responsible.Id;
        var clientCase = await CreateCaseAsync(db, client.Id, "Синтетическое дело");
        var now = DateTime.UtcNow;
        clientCase.CreatedAt = now.AddDays(-21);
        await db.SaveChangesAsync();
        var notifications = new RecordingNotificationService();
        var (scheduler, provider) = CreateAutomationScheduler(db, CaseControlMarkerSettings(), notifications);
        using var services = provider;

        var created = await scheduler.RunOnceAsync(default);
        Assert.Null(created.Error);
        Assert.Equal(1, created.CreatedCount);
        var original = await db.TaskJournalItems.AsNoTracking().SingleAsync();
        Assert.Equal(1, original.InactivityControlCycleNumber);
        Assert.Contains("автоконтроль", JsonSerializer.Deserialize<string[]>(original.TagsJson)!);
        // Keep the exact tag and system comment written by the producer. Only
        // move the creation time and the stored 2-day check into the past.
        var started = now.AddHours(-49);
        db.ChangeTracker.Clear();
        await db.TaskJournalItems.ExecuteUpdateAsync(update => update
            .SetProperty(item => item.CreatedAt, started)
            .SetProperty(item => item.InactivityControlNextCheckAt, started.AddDays(2)));
        var repeat = await scheduler.RunOnceAsync(default);
        Assert.Null(repeat.Error);
        Assert.Equal(1, repeat.EscalatedCount);
        var replay = await scheduler.RunOnceAsync(default);
        Assert.Null(replay.Error);
        Assert.Equal(0, replay.EscalatedCount);
        Assert.Equal(0, repeat.CreatedCount + replay.CreatedCount);
        Assert.Single(notifications.CaseInactivityControls);
        Assert.Equal(original.Id, Assert.Single(notifications.ChangedTasks).TaskId);
        var task = await db.TaskJournalItems.AsNoTracking().Include(item => item.Comments).SingleAsync();
        Assert.Equal(original.Id, task.Id);
        Assert.Equal(2, task.InactivityControlCycleNumber);
        Assert.Equal(started.AddDays(4), task.InactivityControlNextCheckAt);
        Assert.Single(task.Comments, row => row.MetadataJson.Contains("caseInactivityControlEscalation"));

        db.ChangeTracker.Clear();
        var ended = DateTime.UtcNow;
        await db.TaskJournalItems.ExecuteUpdateAsync(update => update
            .SetProperty(item => item.Status, "done")
            .SetProperty(item => item.UpdatedAt, ended));
        var signals = await ReadCaseControlMarkerAsync(db, ended);
        Assert.Null(signals.LastTaskAt);
        Assert.Null(signals.LastTaskCommentAt);
        Assert.Equal(clientCase.CreatedAt, signals.LastMeaningfulActivityAt);
        Assert.Equal(ended, signals.LastControlCycleEndedAt);
        Assert.Equal(ended, signals.LastControlAnchorAt);
        Assert.False(signals.IsCandidate);
        Assert.True(signals.IsRecentlyActive);
    }

    [Theory]
    [InlineData("literal", true)]
    [InlineData("web", true)]
    [InlineData("lower-hex", true)]
    [InlineData("stored-cycle", true)]
    [InlineData("similar", false)]
    [InlineData("similar-web", false)]
    public async Task CaseControlMarker_IdentifiesStoredCycleAndExactLegacyTagsAcrossActivityAndRepeats(string format, bool control)
    {
        await using var db = await CreateContextAsync();
        var responsible = await CreateAdminUserAsync(db, "control-marker@example.test", "Ответственный");
        var client = await CreateClientAsync(db, "Клиент");
        client.ResponsibleUserId = responsible.Id;
        var clientCase = await CreateCaseAsync(db, client.Id, "Проверка прежних меток");
        var now = DateTime.UtcNow;
        clientCase.CreatedAt = now.AddDays(-21);
        var tags = format switch
        {
            "literal" => "[ \"начало\", \"автоконтроль\", \"конец\" ]",
            "web" => JsonSerializer.Serialize(new[] { "начало", "автоконтроль", "конец" }),
            "lower-hex" => JsonSerializer.Serialize(new[] { "автоконтроль" }).ToLowerInvariant(),
            "stored-cycle" => "[]",
            "similar" => "[\"не-автоконтроль\",\"автоконтроль-черновик\"]",
            _ => JsonSerializer.Serialize(new[] { "не-автоконтроль", "автоконтроль-черновик" }),
        };
        var task = await CreateTaskAsync(db, responsible.Id, client.Id, responsible.Id,
            clientCaseId: clientCase.Id, createdAt: now.AddHours(-49), tagsJson: tags);
        task.Type = "control";
        if (format == "stored-cycle")
        {
            task.InactivityControlCycleNumber = 1;
            task.InactivityControlNextCheckAt = now.AddHours(-1);
        }
        task.Comments.Add(new TaskJournalComment
        {
            AuthorName = "Система",
            Kind = "system",
            Text = "Сохранение задачи",
            CreatedAt = now,
        });
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        var signals = await ReadCaseControlMarkerAsync(db, now);
        Assert.Equal(control, signals.LastTaskAt is null);
        Assert.Equal(control, signals.LastTaskCommentAt is null);
        Assert.True(signals.IsBlockedByActiveTask);
        var (scheduler, provider) = CreateAutomationScheduler(db, CaseControlMarkerSettings());
        using var services = provider;
        var run = await scheduler.RunOnceAsync(default);
        Assert.Null(run.Error);
        Assert.Equal(control ? 1 : 0, run.EscalatedCount);
        Assert.Equal(0, run.CreatedCount);
        var stored = await db.TaskJournalItems.AsNoTracking().SingleAsync();
        Assert.Equal(tags, stored.TagsJson);
        Assert.Equal(control ? 2 : (int?)null, stored.InactivityControlCycleNumber);
        if (!control) Assert.Null(stored.InactivityControlNextCheckAt);
    }

    [Fact]
    public async Task CaseControlMarker_TaskEditorCannotForgeRemoveOrTransferAControlCycle()
    {
        await using var db = await CreateContextAsync();
        var author = await CreateAdminUserAsync(db, "control-editor@example.test", "Юрист");
        var client = await CreateClientAsync(db, "Клиент");
        var first = await CreateCaseAsync(db, client.Id, "Основное дело");
        var second = await CreateCaseAsync(db, client.Id, "Другое дело");
        var controller = CreateController(db, new RecordingNotificationService(), author);
        var request = new UpsertTaskJournalItemRequest
        {
            ClientId = client.Id,
            ClientCaseId = first.Id,
            Title = "Проверка",
            Type = "control",
            DueAt = DateTime.UtcNow.Date.AddDays(5).AddHours(10),
            Tags = ["не-автоконтроль", " автоконтроль ", "АВТОКОНТРОЛЬ"],
        };
        Assert.IsType<CreatedResult>((await controller.CreateTask(request, default)).Result);
        var task = await db.TaskJournalItems.SingleAsync();
        Assert.Equal(new[] { "не-автоконтроль" }, JsonSerializer.Deserialize<string[]>(task.TagsJson));
        Assert.Null(task.InactivityControlCycleNumber);
        task.TagsJson = "[\"автоконтроль\"]";
        task.InactivityControlCycleNumber = 1;
        task.InactivityControlNextCheckAt = request.DueAt;
        await db.SaveChangesAsync();
        request.Tags = ["срочно"];
        Assert.IsType<OkObjectResult>((await controller.UpdateTask(task.Id, request, default)).Result);
        await db.Entry(task).ReloadAsync();
        Assert.Equal(new[] { "автоконтроль", "срочно" }, JsonSerializer.Deserialize<string[]>(task.TagsJson));
        Assert.Equal(1, task.InactivityControlCycleNumber);
        Assert.Equal(request.DueAt, task.InactivityControlNextCheckAt);
        request.ClientCaseId = second.Id;
        Assert.IsType<OkObjectResult>((await controller.UpdateTask(task.Id, request, default)).Result);
        await db.Entry(task).ReloadAsync();
        Assert.Equal(second.Id, task.ClientCaseId);
        Assert.Equal(new[] { "срочно" }, JsonSerializer.Deserialize<string[]>(task.TagsJson));
        Assert.Null(task.InactivityControlCycleNumber);
        Assert.Null(task.InactivityControlNextCheckAt);
    }
}
