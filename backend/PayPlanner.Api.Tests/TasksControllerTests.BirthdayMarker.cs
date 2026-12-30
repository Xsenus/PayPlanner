using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Notifications;
using Xunit;

namespace PayPlanner.Api.Tests;

public partial class TasksControllerTests
{
    private sealed record BirthdaySource(User Assignee, DateTime Now, string Marker);

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task BirthdayMarker_SimilarTagInOldTaskDoesNotProveThatTheBirthdayWasHandled(bool employee)
    {
        await using var db = await CreateContextAsync();
        var source = await SeedBirthdaySourceAsync(db, employee);
        db.TaskJournalItems.Add(new TaskJournalItem
        {
            Title = "Старая запись",
            DueAt = source.Now,
            CreatedAt = source.Now,
            TagsJson = JsonSerializer.Serialize(new[] { "auto-birthday-черновик", source.Marker }),
        });
        await db.SaveChangesAsync();
        var notifications = new RecordingNotificationService();
        await RunBirthdayCheckAsync(db, notifications, source.Now);
        await RunBirthdayCheckAsync(db, notifications, source.Now.AddMinutes(1), duplicate: true);
        Assert.Single(notifications.AssignedTaskIds);
        Assert.Equal(2, await db.TaskJournalItems.CountAsync());
    }

    private static async Task<BirthdaySource> SeedBirthdaySourceAsync(PaymentContext db, bool employee)
    {
        var assignee = await CreateAdminUserAsync(db, "birthday-owner@example.test", "Ответственный");
        var now = DateTime.UtcNow.Date.AddHours(7);
        var occurrence = now.AddDays(3);
        var birthDate = new DateTime(1992, occurrence.Month, occurrence.Day);
        string marker;
        if (employee)
        {
            var colleague = await CreateTaskUserAsync(db, "birthday-employee@example.test", "Коллега", canEdit: false);
            colleague.IsEmployee = true;
            colleague.DateOfBirth = birthDate;
            marker = $"employee-birthday:{colleague.Id}:{occurrence.Year}";
        }
        else
        {
            var client = await CreateClientAsync(db, "Именинник");
            client.BirthDate = birthDate;
            client.ResponsibleUserId = assignee.Id;
            marker = $"birthday:{client.Id}:{occurrence.Year}";
        }
        db.SystemSettings.AddRange(
            new SystemSetting { Key = ClientBirthdayTaskSchedulerService.EnabledSettingKey, Value = employee ? "false" : "true" },
            new SystemSetting { Key = ClientBirthdayTaskSchedulerService.EmployeeEnabledSettingKey, Value = employee ? "true" : "false" },
            new SystemSetting { Key = ClientBirthdayTaskSchedulerService.AssigneeUserIdSettingKey, Value = assignee.Id.ToString() },
            new SystemSetting { Key = "tasks.automation.caseControl.scheduleTimeZone", Value = "UTC" });
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        return new(assignee, now, marker);
    }

    private static async Task RunBirthdayCheckAsync(
        PaymentContext db, RecordingNotificationService notifications, DateTime now, bool duplicate = false)
    {
        // A new service and context each time. Only the open SQLite connection and recording stub survive a restart.
        var services = new ServiceCollection();
        services.AddDbContext<PaymentContext>(options => options.UseSqlite(db.Database.GetDbConnection()));
        services.AddSingleton<INotificationService>(notifications);
        await using var provider = services.BuildServiceProvider();
        var scheduler = new ClientBirthdayTaskSchedulerService(
            provider.GetRequiredService<IServiceScopeFactory>(),
            new ConfigurationBuilder().Build(),
            NullLogger<ClientBirthdayTaskSchedulerService>.Instance);
        var result = await scheduler.RunOnceAsync(now);
        Assert.Null(result.Error);
        Assert.Equal(duplicate ? 0 : 1, result.CreatedCount);
        Assert.Equal(duplicate ? 1 : 0, result.SkippedCount);
    }

    private static UpsertTaskJournalItemRequest EditBirthday(TaskJournalItem task) => new()
    {
        ClientId = task.ClientId,
        IsInternal = !task.ClientId.HasValue,
        ClientBillingClassification = TaskClientBillingClassification.Internal,
        Title = task.Title,
        Description = task.Description,
        AssigneeUserId = task.AssigneeUserId,
        DueAt = DateTime.SpecifyKind(task.DueAt, DateTimeKind.Utc),
        PlannedDurationMinutes = task.PlannedDurationMinutes,
        Channels = ["inApp"],
    };

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task BirthdayMarker_RemovingTagsDoesNotRepeatTheGreetingOrReportAFalseChange(bool employee)
    {
        await using var db = await CreateContextAsync();
        var source = await SeedBirthdaySourceAsync(db, employee);
        var notifications = new RecordingNotificationService();
        await RunBirthdayCheckAsync(db, notifications, source.Now);
        var task = await db.TaskJournalItems.AsNoTracking().SingleAsync();
        Assert.Equal(source.Assignee.Id, task.AssigneeUserId);
        var original = new[] { "auto-birthday", source.Marker };
        Assert.Equal(original, JsonSerializer.Deserialize<string[]>(task.TagsJson));
        var request = EditBirthday(task);
        request.Title += " (уточнено)";
        request.Tags = [];
        if (task.ClientId is int clientId)
            request.ClientCaseId = (await CreateCaseAsync(db, clientId, "Дело клиента")).Id;
        var controller = CreateController(db, notifications, source.Assignee);

        var update = await controller.UpdateTask(task.Id, request, default);
        Assert.IsType<OkObjectResult>(update.Result);

        var stored = await db.TaskJournalItems.AsNoTracking().SingleAsync();
        Assert.Equal(request.Title, stored.Title);
        Assert.Equal(request.ClientCaseId, stored.ClientCaseId);
        Assert.Equal(original, JsonSerializer.Deserialize<string[]>(stored.TagsJson));
        var history = await db.TaskJournalComments.AsNoTracking().Where(row => row.TaskJournalItemId == task.Id)
            .Select(row => row.Text).ToListAsync();
        Assert.Contains(history, text => text.Contains("уточнено", StringComparison.Ordinal));
        Assert.DoesNotContain(history, text => text.Contains("Теги:", StringComparison.Ordinal));
        await RunBirthdayCheckAsync(db, notifications, source.Now.AddHours(1), duplicate: true);
        Assert.Equal(task.Id, Assert.Single(notifications.AssignedTaskIds));
        Assert.Equal(task.Id, (await db.TaskJournalItems.AsNoTracking().SingleAsync()).Id);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task BirthdayMarker_OriginalPairHasPriorityAtTagLimitAndHistoryUsesSavedValues(bool employee)
    {
        await using var db = await CreateContextAsync();
        var source = await SeedBirthdaySourceAsync(db, employee);
        var notifications = new RecordingNotificationService();
        await RunBirthdayCheckAsync(db, notifications, source.Now);
        var task = await db.TaskJournalItems.AsNoTracking().SingleAsync();
        var controller = CreateController(db, notifications, source.Assignee);
        var request = EditBirthday(task);
        var labels = Enumerable.Range(1, 20).Select(index => $"метка-{index:00}").ToArray();
        request.Tags = [" AUTO-BIRTHDAY ", "birthday:999999:2031", "employee-birthday:999999:2031", .. labels];

        Assert.IsType<OkObjectResult>((await controller.UpdateTask(task.Id, request, default)).Result);
        db.ChangeTracker.Clear();
        Assert.IsType<OkObjectResult>((await controller.UpdateTask(task.Id, request, default)).Result);

        var stored = await db.TaskJournalItems.AsNoTracking().SingleAsync();
        var expected = new[] { "auto-birthday", source.Marker }.Concat(labels.Take(18)).ToArray();
        Assert.Equal(expected, JsonSerializer.Deserialize<string[]>(stored.TagsJson));
        var history = await db.TaskJournalComments.AsNoTracking()
            .Where(row => row.TaskJournalItemId == task.Id && row.Kind == "system" && row.Text.Contains("Теги:"))
            .Select(row => row.Text).SingleAsync();
        Assert.Contains(labels[17], history, StringComparison.Ordinal);
        Assert.DoesNotContain(labels[18], history, StringComparison.Ordinal);
        Assert.DoesNotContain(labels[19], history, StringComparison.Ordinal);
        Assert.DoesNotContain("999999", history, StringComparison.Ordinal);
        await RunBirthdayCheckAsync(db, notifications, source.Now.AddHours(1), duplicate: true);
        Assert.Equal(task.Id, Assert.Single(notifications.AssignedTaskIds));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task BirthdayMarker_CopiedTagsCannotSuppressARealBirthdayOnCreateOrUpdate(bool employee)
    {
        await using var db = await CreateContextAsync();
        var source = await SeedBirthdaySourceAsync(db, employee);
        var notifications = new RecordingNotificationService();
        var controller = CreateController(db, notifications, source.Assignee);
        var editable = new[] { "auto-birthday-черновик", "birthday:семья", "employee-birthday:архив", "Праздник" };
        var request = new UpsertTaskJournalItemRequest
        {
            IsInternal = true,
            Title = "Копия",
            DueAt = source.Now.AddDays(1),
            Tags = ["auto-birthday", source.Marker, .. editable, " праздник "],
        };

        var create = await controller.CreateTask(request, default);
        var copy = Assert.IsType<TaskJournalItemDto>(Assert.IsType<CreatedResult>(create.Result).Value);
        Assert.Equal(editable, copy.Tags);
        db.ChangeTracker.Clear();
        request.Title = "Копия с уточнениями";
        request.Tags = [" auto-birthday ", source.Marker.ToUpperInvariant(), source.Marker, .. editable];
        Assert.IsType<OkObjectResult>((await controller.UpdateTask(copy.Id, request, default)).Result);
        var stored = await db.TaskJournalItems.AsNoTracking().SingleAsync();
        Assert.Equal(editable, JsonSerializer.Deserialize<string[]>(stored.TagsJson));
        Assert.False(await db.TaskJournalComments.AnyAsync(row => row.TaskJournalItemId == copy.Id && row.Text.Contains("Теги:")));

        await RunBirthdayCheckAsync(db, notifications, source.Now);
        await RunBirthdayCheckAsync(db, notifications, source.Now.AddHours(1), duplicate: true);
        var real = await db.TaskJournalItems.AsNoTracking().SingleAsync(row => row.Id != copy.Id);
        Assert.Equal(new[] { "auto-birthday", source.Marker }, JsonSerializer.Deserialize<string[]>(real.TagsJson));
        Assert.Equal(new[] { copy.Id, real.Id }, notifications.AssignedTaskIds);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task BirthdayMarker_NewRecurrenceCopiesOnlyEditableTags(bool employee)
    {
        await using var db = await CreateContextAsync();
        var source = await SeedBirthdaySourceAsync(db, employee);
        var notifications = new RecordingNotificationService();
        await RunBirthdayCheckAsync(db, notifications, source.Now);
        var task = await db.TaskJournalItems.AsNoTracking().SingleAsync();
        var controller = CreateController(db, notifications, source.Assignee);
        var request = EditBirthday(task);
        request.Tags = ["auto-birthday", source.Marker, "Проверить контакт"];
        request.RecurrenceEnabled = true;
        request.RecurrenceFrequency = "daily";
        request.RecurrenceInterval = 1;
        request.RecurrenceTimeMinutes = 600;
        request.RecurrenceTimeZoneId = "UTC";
        Assert.IsType<OkObjectResult>((await controller.UpdateTask(task.Id, request, default)).Result);
        db.ChangeTracker.Clear();

        var done = await controller.UpdateStatus(task.Id,
            new UpdateTaskJournalStatusRequest { Status = "done", Result = "Выполнено" }, default);
        Assert.IsType<OkObjectResult>(done.Result);

        var next = await db.TaskJournalItems.AsNoTracking().SingleAsync(row => row.RecurrencePreviousTaskId == task.Id);
        Assert.Equal(new[] { "Проверить контакт" }, JsonSerializer.Deserialize<string[]>(next.TagsJson));
        var original = await db.TaskJournalItems.AsNoTracking().SingleAsync(row => row.Id == task.Id);
        Assert.Equal(new[] { "auto-birthday", source.Marker, "Проверить контакт" }, JsonSerializer.Deserialize<string[]>(original.TagsJson));
        await RunBirthdayCheckAsync(db, notifications, source.Now.AddHours(1), duplicate: true);
        Assert.Equal(2, await db.TaskJournalItems.CountAsync());
    }
}
