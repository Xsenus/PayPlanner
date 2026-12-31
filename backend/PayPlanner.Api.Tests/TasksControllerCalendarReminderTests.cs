using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services.Clients;
using Xunit;

namespace PayPlanner.Api.Tests;

public partial class TasksControllerTests
{
    private static readonly JsonSerializerOptions ReminderJsonOptions = new(JsonSerializerDefaults.Web);

    [Theory]
    [InlineData("{}", "atDue")]
    [InlineData("""{"reminders":[]}""", null)]
    [InlineData("""{"reminders":["before12h","BEFORE12H"]}""", "before12h")]
    public async Task CalendarReminders_TaskRoundTripAndHistory(string body, string? key)
    {
        await using var db = await CreateContextAsync();
        var author = await CreateAdminUserAsync(db, "task-reminders@example.test", "Автор");
        var controller = CreateController(db, new RecordingNotificationService(), author);
        var request = JsonSerializer.Deserialize<UpsertTaskJournalItemRequest>(body, ReminderJsonOptions)!;
        request.ClientId = (await CreateClientAsync(db, "Клиент")).Id;
        request.Title = "Напоминания";
        request.DueAt = DateTime.UtcNow.AddDays(3);
        request.AssigneeUserId = author.Id;
        request.Channels = ["inApp"];
        string[] expected = key is null ? [] : [key];

        var result = await controller.CreateTask(request, default);
        var task = Assert.IsType<TaskJournalItemDto>(Assert.IsType<CreatedResult>(result.Result).Value);
        Assert.Equal(expected, task.Reminders);
        db.ChangeTracker.Clear();
        var detail = await controller.GetTask(task.Id, default);
        Assert.Equal(expected, Assert.IsType<TaskJournalItemDto>(Assert.IsType<OkObjectResult>(detail.Result).Value).Reminders);
        var page = await controller.GetTasks(null, null, null, null, null, null, ct: default);
        var list = Assert.IsType<PagedResponse<TaskJournalItemDto>>(Assert.IsType<OkObjectResult>(page.Result).Value);
        Assert.Equal(expected, Assert.Single(list.Items, item => item.Id == task.Id).Reminders);

        request.Title = "Изменён только заголовок";
        request.Reminders = null;
        var edited = await controller.UpdateTask(task.Id, request, default);
        var unchanged = Assert.IsType<TaskJournalItemDto>(Assert.IsType<OkObjectResult>(edited.Result).Value);
        Assert.Equal(expected, unchanged.Reminders);
        Assert.Equal(new[] { "inApp" }, unchanged.Channels);
        var history = db.TaskJournalComments.AsNoTracking().Where(row =>
            row.TaskJournalItemId == task.Id && row.Text.Contains("Напоминания:"));
        Assert.False(await history.AnyAsync());

        request.Reminders = key is null ? ["before12h"] : [];
        for (var attempt = 0; attempt < 2; attempt++)
        {
            db.ChangeTracker.Clear();
            var update = await controller.UpdateTask(task.Id, request, default);
            var changed = Assert.IsType<TaskJournalItemDto>(Assert.IsType<OkObjectResult>(update.Result).Value);
            Assert.Equal(request.Reminders, changed.Reminders);
            Assert.Equal(unchanged.Channels, changed.Channels);
        }
        var text = await history.Select(row => row.Text).SingleAsync();
        Assert.Contains("выключены", text, StringComparison.Ordinal);
        if (key != "atDue") Assert.Contains("за 12 часов", text, StringComparison.Ordinal);
        var raw = await db.TaskJournalItems.AsNoTracking().Where(row => row.Id == task.Id)
            .Select(row => row.RemindersJson).SingleAsync();
        Assert.Equal(JsonSerializer.Serialize(request.Reminders), raw);
    }

    [Theory]
    [InlineData("{}", "atDue")]
    [InlineData("""{"reminders":[]}""", null)]
    [InlineData("""{"reminders":["before12h"]}""", "before12h")]
    public async Task CalendarReminders_TemplatePreservesExplicitChoiceWhenEditingAnUnrelatedField(string body, string? key)
    {
        await using var db = await CreateContextAsync();
        var author = await CreateAdminUserAsync(db, "template-reminders@example.test", "Автор");
        var controller = CreateController(db, new RecordingNotificationService(), author);
        var draft = JsonSerializer.Deserialize<UpsertTaskJournalTemplateRequest>(body, ReminderJsonOptions)!;
        draft.Name = "Шаблон";
        draft.Title = "Поручение";
        draft.Channels = ["inApp", "telegram"];
        var result = await controller.CreateTemplate(draft, default);
        var template = Assert.IsType<TaskJournalTemplateDto>(Assert.IsType<CreatedResult>(result.Result).Value);
        string[] expected = key is null ? [] : [key];
        Assert.Equal(expected, template.Reminders);

        draft.Title = "Новое поручение";
        draft.Reminders = null;
        Assert.IsType<OkObjectResult>((await controller.UpdateTemplate(template.Id, draft, default)).Result);
        db.ChangeTracker.Clear();
        var detail = await controller.GetTemplate(template.Id, default);
        var saved = Assert.IsType<TaskJournalTemplateDto>(Assert.IsType<OkObjectResult>(detail.Result).Value);
        Assert.Equal(expected, saved.Reminders);
        Assert.Equal(draft.Channels, saved.Channels);

        draft.Reminders = key is null ? ["before12h"] : [];
        Assert.IsType<OkObjectResult>((await controller.UpdateTemplate(template.Id, draft, default)).Result);
        db.ChangeTracker.Clear();
        var page = await controller.GetTemplates(null, true, null, null, null, null, default);
        var items = Assert.IsAssignableFrom<IReadOnlyList<TaskJournalTemplateDto>>(Assert.IsType<OkObjectResult>(page.Result).Value);
        Assert.Equal(draft.Reminders, Assert.Single(items).Reminders);
    }

    [Theory]
    [InlineData("[]")]
    [InlineData("""["before12h"]""")]
    public async Task CalendarReminders_RecurringTaskCopiesReminderChoice(string remindersJson)
    {
        await using var db = await CreateContextAsync();
        var author = await CreateAdminUserAsync(db, "recurring-reminders@example.test", "Автор");
        var task = await CreateTaskAsync(db, author.Id, (await CreateClientAsync(db, "Клиент")).Id, author.Id);
        var next = DateTime.UtcNow.Date.AddDays(20).AddHours(10);
        task.RecurrenceEnabled = true;
        task.RecurrenceFrequency = "monthly";
        task.RecurrenceInterval = 1;
        task.RecurrenceDayOfMonth = next.Day;
        task.RecurrenceTimeMinutes = 600;
        task.RecurrenceTimeZoneId = "UTC";
        task.RecurrenceNextAt = next;
        task.RemindersJson = remindersJson;
        await db.SaveChangesAsync();
        var controller = CreateController(db, new RecordingNotificationService(), author);
        var result = await controller.UpdateStatus(task.Id, new UpdateTaskJournalStatusRequest
        {
            Status = "done",
            Result = "Готово"
        }, default);
        Assert.IsType<OkObjectResult>(result.Result);
        var copy = await db.TaskJournalItems.AsNoTracking().SingleAsync(row => row.RecurrencePreviousTaskId == task.Id);
        Assert.Equal(remindersJson, copy.RemindersJson);
        Assert.Equal(task.ChannelsJson, copy.ChannelsJson);
    }

    [Theory]
    [InlineData(TerminationRefundControl.DetailsDueReminder)]
    [InlineData(TerminationFinalActTasks.SendEscalationReminder)]
    public async Task CalendarReminders_UserSelectionCannotReplaceManagedDeadline(string managedKey)
    {
        await using var db = await CreateContextAsync();
        var author = await CreateAdminUserAsync(db, "service-reminders@example.test", "Автор");
        var task = await CreateTaskAsync(db, author.Id, (await CreateClientAsync(db, "Клиент")).Id, author.Id);
        var original = JsonSerializer.Serialize(new[] { managedKey });
        task.RemindersJson = original;
        await db.SaveChangesAsync();
        var draft = DeadlineCardUpdate(task, task.DueAt, task.DueAt);
        draft.Reminders = [];
        var controller = CreateController(db, new RecordingNotificationService(), author);
        Assert.IsType<OkObjectResult>((await controller.UpdateTask(task.Id, draft, default)).Result);
        Assert.Equal(original, (await db.TaskJournalItems.AsNoTracking().SingleAsync()).RemindersJson);
    }
}
