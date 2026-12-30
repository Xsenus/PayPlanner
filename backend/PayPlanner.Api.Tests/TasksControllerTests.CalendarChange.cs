using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Npgsql;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services.Tasks;
using Xunit;

namespace PayPlanner.Api.Tests;

public partial class TasksControllerTests
{
    private static UpsertTaskJournalItemRequest CalendarMove(TaskJournalItem task, DateTime dueAt,
        string policy = "block", bool calendarView = true, string? operation = "move") => new()
        {
            ClientId = task.ClientId,
            Title = task.Title,
            AssigneeUserId = task.AssigneeUserId,
            DueAt = dueAt,
            ExpectedDueAt = task.DueAt,
            PlannedDurationMinutes = task.PlannedDurationMinutes,
            Status = task.Status,
            CalendarChange = new()
            {
                ConflictPolicy = policy,
                CalendarView = calendarView,
                Operation = operation,
                ExpectedUpdatedAt = task.UpdatedAt is DateTime version ? DateTime.SpecifyKind(version, DateTimeKind.Utc).ToString("O") : null,
            },
        };

    [Theory]
    [InlineData(1499, true)]
    [InlineData(1500, false)]
    public async Task CalendarChangeScheduleIncludesOngoingImportWithoutChangingOrdinaryJournal(int offset, bool overlaps)
    {
        await using var db = await CreateContextAsync();
        var actor = await CreateAdminUserAsync(db, "actor@example.test", "Автор");
        var client = await CreateClientAsync(db, "Клиент");
        var busy = await CreateTaskAsync(db, actor.Id, client.Id, actor.Id);
        busy.DueAt = new DateTime(2026, 12, 27, 9, 0, 0, DateTimeKind.Utc);
        busy.PlannedDurationMinutes = 1500;
        await db.SaveChangesAsync();
        var start = busy.DueAt.AddMinutes(offset);
        var controller = CreateController(db, new RecordingNotificationService(), actor);
        foreach (var includeOngoing in new[] { false, true })
        {
            var result = await controller.GetTasks(null, "active", null, actor.Id, start, start.AddMinutes(30),
                includeOngoing: includeOngoing, pageSize: 1, ct: CancellationToken.None);
            var page = Assert.IsType<PagedResponse<TaskJournalItemDto>>(Assert.IsType<OkObjectResult>(result.Result).Value);
            Assert.Equal(includeOngoing && overlaps ? 1 : 0, page.Total);
            if (includeOngoing && overlaps) Assert.Equal(busy.Id, Assert.Single(page.Items).Id);
            else Assert.Empty(page.Items);
        }

        var create = await controller.CreateTask(new UpsertTaskJournalItemRequest
        {
            ClientId = client.Id,
            Title = "Новая задача",
            DueAt = start,
            AssigneeUserId = actor.Id,
            CalendarChange = new() { ConflictPolicy = "block", CalendarView = false, ExpectedUpdatedAt = null },
        }, CancellationToken.None);
        if (overlaps)
        {
            var failure = Assert.IsType<ConflictObjectResult>(create.Result);
            Assert.Equal("calendarConflict", JsonSerializer.SerializeToElement(failure.Value).GetProperty("code").GetString());
            Assert.Single(await db.TaskJournalItems.AsNoTracking().ToArrayAsync());
        }
        else Assert.IsType<CreatedResult>(create.Result);
    }

    [Theory]
    [InlineData("warn")]
    [InlineData("block")]
    public async Task CalendarChangeChecksCreationBeforeSaving(string policy)
    {
        await using var db = await CreateContextAsync();
        var actor = await CreateAdminUserAsync(db, "actor@example.test", "Автор");
        var client = await CreateClientAsync(db, "Клиент");
        var item = await CreateTaskAsync(db, actor.Id, client.Id, actor.Id);
        var result = await CreateController(db, new RecordingNotificationService(), actor)
            .CreateTask(new UpsertTaskJournalItemRequest
            {
                ClientId = client.Id,
                Title = "Новая задача",
                DueAt = item.DueAt,
                AssigneeUserId = actor.Id,
                CalendarChange = new() { ConflictPolicy = policy, CalendarView = true, ExpectedUpdatedAt = null },
            }, CancellationToken.None);
        if (policy == "block")
        {
            Assert.IsType<ConflictObjectResult>(result.Result);
            Assert.Single(await db.TaskJournalItems.AsNoTracking().ToArrayAsync());
            Assert.False(await db.TaskJournalComments.AnyAsync());
        }
        else
        {
            var created = Assert.IsType<TaskJournalItemDto>(Assert.IsType<CreatedResult>(result.Result).Value);
            Assert.True(created.CalendarConflict);
            Assert.Equal(2, await db.TaskJournalItems.CountAsync());
        }
    }

    [Theory]
    [InlineData("block", -59, "new", true, true)]
    [InlineData("warn", -59, "waiting", true, false)]
    [InlineData("block", -60, "new", false, false)]
    [InlineData("block", 60, "new", false, false)]
    [InlineData("block", 59, "done", false, false)]
    [InlineData("block", 59, "cancelled", false, false)]
    public async Task CalendarChangeChecksSecondaryExecutorAcrossMidnight(string policy, int offset,
        string status, bool overlap, bool blocked)
    {
        await using var db = await CreateContextAsync();
        var actor = await CreateAdminUserAsync(db, "actor@example.test", "Автор");
        var other = await CreateAdminUserAsync(db, "other@example.test", "Второй");
        var client = await CreateClientAsync(db, "Клиент");
        var start = DateTime.UtcNow.Date.AddDays(4).AddMinutes(15);
        var item = await CreateTaskAsync(db, actor.Id, client.Id, actor.Id, dueAt: start.AddDays(-2));
        var busy = await CreateTaskAsync(db, other.Id, client.Id, other.Id, dueAt: start.AddMinutes(offset), status: status);
        busy.Title = "Заголовок чужой задачи";
        busy.Participants.Add(new() { UserId = actor.Id, DisplayName = actor.FullName, Role = "assignee" });
        await db.SaveChangesAsync();
        var request = CalendarMove(item, start, policy);
        db.ChangeTracker.Clear();
        var result = await CreateController(db, new RecordingNotificationService(), actor)
            .UpdateTask(item.Id, request, CancellationToken.None);
        if (blocked)
        {
            var error = JsonSerializer.Serialize(Assert.IsType<ConflictObjectResult>(result.Result).Value);
            Assert.Contains("calendarConflict", error);
            Assert.DoesNotContain(busy.Title, JsonSerializer.Deserialize<JsonElement>(error).GetProperty("message").GetString());
            Assert.False(await db.TaskJournalComments.AnyAsync());
        }
        else
        {
            var saved = Assert.IsType<TaskJournalItemDto>(Assert.IsType<OkObjectResult>(result.Result).Value);
            Assert.Equal(overlap, saved.CalendarConflict);
        }
        Assert.Equal(blocked ? item.DueAt : start,
            await db.TaskJournalItems.AsNoTracking().Where(t => t.Id == item.Id).Select(t => t.DueAt).SingleAsync());
    }

    [Theory]
    [InlineData(75, true)]
    [InlineData(45, false)]
    public async Task CalendarChangeChecksExtensionButAllowsShortening(int duration, bool blocked)
    {
        await using var db = await CreateContextAsync();
        var actor = await CreateAdminUserAsync(db, "actor@example.test", "Автор");
        var client = await CreateClientAsync(db, "Клиент");
        var item = await CreateTaskAsync(db, actor.Id, client.Id, actor.Id);
        await CreateTaskAsync(db, actor.Id, client.Id, actor.Id, dueAt: item.DueAt.AddMinutes(blocked ? 65 : 10));
        var request = CalendarMove(item, item.DueAt, operation: "resize");
        request.PlannedDurationMinutes = duration;
        db.ChangeTracker.Clear();
        var result = await CreateController(db, new RecordingNotificationService(), actor)
            .UpdateTask(item.Id, request, CancellationToken.None);
        if (blocked) Assert.IsType<ConflictObjectResult>(result.Result);
        else Assert.IsType<OkObjectResult>(result.Result);
        Assert.Equal(blocked ? 60 : duration, await db.TaskJournalItems.AsNoTracking()
            .Where(t => t.Id == item.Id).Select(t => t.PlannedDurationMinutes).SingleAsync());
    }

    [Theory]
    [InlineData(65, 60, true, true, false)]
    [InlineData(65, 60, false, true, false)]
    [InlineData(65, 65, true, false, false)]
    [InlineData(53, 53, false, false, false)]
    [InlineData(5, 14, false, true, false)]
    [InlineData(5, 15, true, false, false)]
    [InlineData(481, 480, false, true, false)]
    [InlineData(1500, 1499, true, true, false)]
    [InlineData(1500, 1499, false, true, false)]
    [InlineData(1500, 1499, false, true, true)]
    [InlineData(1500, 1500, false, false, false)]
    public async Task CalendarMoveUsesStoredMinutesForBothIntervals(
        int importedMinutes, int distance, bool moveImported, bool blocked, bool postgres)
    {
        await using var template = postgres ? new PostgreSqlModelTemplate() : null;
        if (template is not null) await template.InitializeAsync();
        await using var database = template is not null ? await template.CreateDatabaseAsync() : null;
        await using var db = postgres
            ? new PostgreSqlPaymentContext(new DbContextOptionsBuilder<PostgreSqlPaymentContext>()
                .UseNpgsql(database!.ConnectionString).Options)
            : await CreateContextAsync();
        var actor = await CreateAdminUserAsync(db, "actor@example.test", "Автор");
        var client = await CreateClientAsync(db, "Клиент");
        var start = DateTime.UtcNow.Date.AddDays(4).AddMinutes(moveImported ? -10 : 10).AddMilliseconds(123);
        var item = await CreateTaskAsync(db, actor.Id, client.Id, actor.Id, dueAt: start.AddDays(-3));
        var busy = await CreateTaskAsync(db, actor.Id, client.Id, actor.Id,
            dueAt: start.AddMinutes(moveImported ? distance : -distance));
        var imported = moveImported ? item : busy;
        imported.PlannedDurationMinutes = importedMinutes;
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        // A calendar client starts from the stored version, not the pre-write change tracker.
        item = await db.TaskJournalItems.AsNoTracking().SingleAsync(task => task.Id == item.Id);
        var request = CalendarMove(item, start);
        request.PlannedDurationMinutes = 60;

        var result = await CreateController(db, new RecordingNotificationService(), actor)
            .UpdateTask(item.Id, request, default);
        if (blocked)
            Assert.Contains("calendarConflict", JsonSerializer.Serialize(Assert.IsType<ConflictObjectResult>(result.Result).Value));
        else
            Assert.IsType<OkObjectResult>(result.Result);
        var saved = await db.TaskJournalItems.AsNoTracking().SingleAsync(task => task.Id == item.Id);
        Assert.Equal(blocked ? item.DueAt : start, saved.DueAt);
        Assert.Equal(moveImported ? importedMinutes : 60, saved.PlannedDurationMinutes);
    }

    [Fact]
    public async Task CalendarMoveResponseSupportsNextGestureOnPostgres()
    {
        await using var template = new PostgreSqlModelTemplate();
        await using var lease = await template.CreateDatabaseAsync();
        await using var db = new PostgreSqlPaymentContext(new DbContextOptionsBuilder<PostgreSqlPaymentContext>()
            .UseNpgsql(lease.ConnectionString).Options);
        await AssertCalendarMoveRoundTripAsync(db);
    }

    [Fact]
    public async Task CalendarMoveResponseSupportsNextGestureOnSqlite()
    {
        await using var db = await CreateContextAsync();
        await AssertCalendarMoveRoundTripAsync(db);
    }

    private async Task AssertCalendarMoveRoundTripAsync(PaymentContext db)
    {
        var actor = await CreateAdminUserAsync(db, "actor@example.test", "Автор");
        var client = await CreateClientAsync(db, "Клиент");
        var start = DateTime.UtcNow.Date.AddDays(4).AddTicks(1234567);
        await CreateTaskAsync(db, actor.Id, client.Id, actor.Id, dueAt: start.AddDays(-1));
        db.ChangeTracker.Clear();
        var item = await db.TaskJournalItems.AsNoTracking().SingleAsync();
        var controller = CreateController(db, new RecordingNotificationService(), actor);
        var first = await controller.UpdateTask(item.Id, CalendarMove(item, start), default);
        var returned = Assert.IsType<TaskJournalItemDto>(Assert.IsType<OkObjectResult>(first.Result).Value);
        db.ChangeTracker.Clear();
        var saved = await db.TaskJournalItems.AsNoTracking().SingleAsync();
        Assert.Equal(DateTime.SpecifyKind(saved.DueAt, DateTimeKind.Utc).ToString("O"), returned.DueAt);
        Assert.NotNull(saved.UpdatedAt);
        Assert.Equal(DateTime.SpecifyKind(saved.UpdatedAt.Value, DateTimeKind.Utc).ToString("O"), returned.UpdatedAt);

        var next = CalendarMove(item, start.AddHours(1));
        next.ExpectedDueAt = JsonSerializer.SerializeToElement(returned.DueAt).GetDateTime();
        next.CalendarChange = new() { Operation = "move", CalendarView = true, ConflictPolicy = "block", ExpectedUpdatedAt = returned.UpdatedAt };
        var second = await controller.UpdateTask(item.Id, next, default);
        Assert.IsType<OkObjectResult>(second.Result);
        db.ChangeTracker.Clear();
        var replay = await controller.UpdateTask(item.Id, next, default);
        var conflict = Assert.IsType<ConflictObjectResult>(replay.Result);
        Assert.Equal("staleCalendarTask", JsonSerializer.SerializeToElement(conflict.Value).GetProperty("code").GetString());
    }

    [Theory]
    [InlineData("done")]
    [InlineData("cancelled")]
    public async Task CalendarCardReactivationChecksExistingSlotBeforeReopening(string previous)
    {
        await using var db = await CreateContextAsync();
        var actor = await CreateAdminUserAsync(db, "actor@example.test", "Автор");
        var client = await CreateClientAsync(db, "Клиент");
        var start = DateTime.UtcNow.Date.AddDays(3);
        var item = await CreateTaskAsync(db, actor.Id, client.Id, actor.Id, dueAt: start, status: previous);
        item.PlannedDurationMinutes = 65;
        await CreateTaskAsync(db, actor.Id, client.Id, actor.Id, dueAt: start.AddMinutes(64));
        var request = CalendarMove(item, start, calendarView: false, operation: null);
        request.Status = "inProgress";
        db.ChangeTracker.Clear();

        var result = await CreateController(db, new RecordingNotificationService(), actor)
            .UpdateTask(item.Id, request, default);
        Assert.Contains("calendarConflict", JsonSerializer.Serialize(Assert.IsType<ConflictObjectResult>(result.Result).Value));
        var original = await db.TaskJournalItems.AsNoTracking().SingleAsync(task => task.Id == item.Id);
        Assert.Equal(previous, original.Status);
        Assert.Equal(start, original.DueAt);
        Assert.Equal(65, original.PlannedDurationMinutes);
        Assert.False(await db.TaskJournalComments.AnyAsync());
    }

    [Theory]
    [InlineData(53, 53, 53)]
    [InlineData(65, 65, 65)]
    [InlineData(1500, 1500, 1500)]
    [InlineData(53, 60, 60)]
    [InlineData(53, 65, 60)]
    [InlineData(65, 1500, 480)]
    public async Task FullCardSaveOnlyNormalizesChangedMinutes(int original, int requested, int expected)
    {
        await using var db = await CreateContextAsync();
        var actor = await CreateAdminUserAsync(db, "actor@example.test", "Автор");
        var client = await CreateClientAsync(db, "Клиент");
        var item = await CreateTaskAsync(db, actor.Id, client.Id, actor.Id);
        item.PlannedDurationMinutes = original;
        await db.SaveChangesAsync();
        var request = CalendarMove(item, item.DueAt, operation: null);
        request.CalendarChange = null;
        request.Title = "Новый заголовок";
        request.PlannedDurationMinutes = requested;
        db.ChangeTracker.Clear();

        var result = await CreateController(db, new RecordingNotificationService(), actor)
            .UpdateTask(item.Id, request, default);
        var saved = Assert.IsType<TaskJournalItemDto>(Assert.IsType<OkObjectResult>(result.Result).Value);
        Assert.Equal(request.Title, saved.Title);
        Assert.Equal(expected, saved.PlannedDurationMinutes);
        Assert.Equal(expected, (await db.TaskJournalItems.AsNoTracking().SingleAsync()).PlannedDurationMinutes);
        var history = (await db.TaskJournalComments.AsNoTracking().SingleAsync()).Text;
        Assert.Contains("Наименование", history);
        if (original == expected)
            Assert.DoesNotContain("Длительность", history);
        else
            Assert.Contains($"Длительность: {original} мин. -> {expected} мин.", history);
    }

    [Theory]
    [InlineData(53, 52, true)]
    [InlineData(53, 53, false)]
    [InlineData(53, 55, false)]
    [InlineData(65, 60, true)]
    [InlineData(65, 65, false)]
    [InlineData(1500, 1499, true)]
    [InlineData(1500, 1500, false)]
    public async Task CalendarCardDeadlineEditUsesImportedMinutes(int minutes, int busyOffset, bool blocked)
    {
        await using var db = await CreateContextAsync();
        var actor = await CreateAdminUserAsync(db, "actor@example.test", "Автор");
        var client = await CreateClientAsync(db, "Клиент");
        var start = DateTime.UtcNow.Date.AddDays(5).AddMinutes(-10);
        var item = await CreateTaskAsync(db, actor.Id, client.Id, actor.Id, dueAt: start.AddDays(-3));
        item.PlannedDurationMinutes = minutes;
        await CreateTaskAsync(db, actor.Id, client.Id, actor.Id, dueAt: start.AddMinutes(busyOffset));
        var request = CalendarMove(item, start, operation: null);
        db.ChangeTracker.Clear();

        var result = await CreateController(db, new RecordingNotificationService(), actor)
            .UpdateTask(item.Id, request, default);
        if (blocked)
        {
            Assert.Contains("calendarConflict", JsonSerializer.Serialize(Assert.IsType<ConflictObjectResult>(result.Result).Value));
            Assert.False(await db.TaskJournalComments.AnyAsync());
        }
        else
        {
            var saved = Assert.IsType<TaskJournalItemDto>(Assert.IsType<OkObjectResult>(result.Result).Value);
            Assert.False(saved.CalendarConflict);
            Assert.Equal(minutes, saved.PlannedDurationMinutes);
            var history = (await db.TaskJournalComments.AsNoTracking().SingleAsync()).Text;
            Assert.Contains("Срок:", history);
            Assert.DoesNotContain("Длительность", history);
        }
        var stored = await db.TaskJournalItems.AsNoTracking().SingleAsync(task => task.Id == item.Id);
        Assert.Equal(blocked ? item.DueAt : start, stored.DueAt);
        Assert.Equal(minutes, stored.PlannedDurationMinutes);
    }

    [Theory]
    [InlineData(65, 60, "resize", false)]
    [InlineData(700, 480, "resize", false)]
    [InlineData(53, 60, "resize", true)]
    [InlineData(53, 60, null, true)]
    public async Task CalendarDurationEditComparesToStoredMinutes(
        int original, int requested, string? operation, bool blocked)
    {
        await using var db = await CreateContextAsync();
        var actor = await CreateAdminUserAsync(db, "actor@example.test", "Автор");
        var client = await CreateClientAsync(db, "Клиент");
        var item = await CreateTaskAsync(db, actor.Id, client.Id, actor.Id);
        item.PlannedDurationMinutes = original;
        await CreateTaskAsync(db, actor.Id, client.Id, actor.Id, dueAt: item.DueAt.AddMinutes(55));
        var request = CalendarMove(item, item.DueAt, operation: operation);
        request.PlannedDurationMinutes = requested;
        db.ChangeTracker.Clear();

        var outbox = new RecordingExternalCalendarTaskSyncOutbox();
        var result = await CreateController(db, new RecordingNotificationService(), actor, externalCalendarTaskSyncOutbox: outbox)
            .UpdateTask(item.Id, request, default);
        if (blocked)
        {
            Assert.Contains("calendarConflict", JsonSerializer.Serialize(Assert.IsType<ConflictObjectResult>(result.Result).Value));
            Assert.Empty(outbox.TaskIds);
            Assert.False(await db.TaskJournalComments.AnyAsync());
        }
        else
        {
            Assert.IsType<OkObjectResult>(result.Result);
            Assert.Equal(item.Id, Assert.Single(outbox.TaskIds));
        }
        var saved = await db.TaskJournalItems.AsNoTracking().SingleAsync(task => task.Id == item.Id);
        Assert.Equal(blocked ? original : requested, saved.PlannedDurationMinutes);
        Assert.Equal(item.DueAt, saved.DueAt);
    }

    [Fact]
    public async Task CalendarChangeRejectsStaleDurationEvenIfDeadlineDidNotChange()
    {
        await using var db = await CreateContextAsync();
        var actor = await CreateAdminUserAsync(db, "actor@example.test", "Автор");
        var client = await CreateClientAsync(db, "Клиент");
        var item = await CreateTaskAsync(db, actor.Id, client.Id, actor.Id);
        var request = CalendarMove(item, item.DueAt, operation: "resize");
        request.PlannedDurationMinutes = 90;
        item.Title = "Новая редакция";
        item.UpdatedAt = DateTime.UtcNow;
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        var result = await CreateController(db, new RecordingNotificationService(), actor)
            .UpdateTask(item.Id, request, CancellationToken.None);
        Assert.Contains("staleCalendarTask", JsonSerializer.Serialize(Assert.IsType<ConflictObjectResult>(result.Result).Value));
        Assert.Equal("Новая редакция", (await db.TaskJournalItems.AsNoTracking().SingleAsync()).Title);
    }

    [Fact]
    public async Task CalendarChangeCannotUseDeniedCalendarScope()
    {
        await using var db = await CreateContextAsync();
        var actor = await CreateTaskUserAsync(db, "actor@example.test", "Автор", canEdit: true);
        var client = await CreateClientAsync(db, "Клиент");
        var item = await CreateTaskAsync(db, actor.Id, client.Id, actor.Id);
        var request = CalendarMove(item, item.DueAt.AddDays(1));
        db.ChangeTracker.Clear();
        var result = await CreateController(db, new RecordingNotificationService(), actor)
            .UpdateTask(item.Id, request, CancellationToken.None);
        Assert.IsType<ForbidResult>(result.Result);
        Assert.Equal(item.DueAt, (await db.TaskJournalItems.AsNoTracking().SingleAsync()).DueAt);
    }

    [Fact]
    public async Task CalendarChangeMatchesLegacyNamesWithoutConflatingDifferentAccounts()
    {
        await using var db = await CreateContextAsync();
        var actor = await CreateAdminUserAsync(db, "actor@example.test", "Автор");
        var client = await CreateClientAsync(db, "Клиент");
        var item = await CreateTaskAsync(db, actor.Id, client.Id, actor.Id);
        item.AssigneeName = "Тёзка";
        item.Participants.Add(new() { Role = "observer", DisplayName = "Свидетель" });
        await db.SaveChangesAsync();
        async Task<bool> Check(int? userId, string name) =>
            (await TaskCalendarAvailability.FindConflictsAsync(db, db.TaskJournalItems, 0, item.DueAt, 60,
                TaskCalendarAvailability.Executors(userId, name, []), CancellationToken.None)).Count > 0;
        Assert.False(await Check(actor.Id + 1, "Тёзка"));
        Assert.False(await Check(null, "Свидетель"));
        Assert.False(await Check(null, "Тёзка"));
        item.AssigneeUserId = null;
        await db.SaveChangesAsync();
        Assert.True(await Check(null, " ТЁЗКА "));
        Assert.Empty(await TaskCalendarAvailability.FindConflictsAsync(db, db.TaskJournalItems.Where(t => t.Id != item.Id),
            0, item.DueAt, 60, TaskCalendarAvailability.Executors(null, "Тёзка", []), CancellationToken.None));
    }

    [Theory]
    [InlineData(" ВНЕШНИЙ ", false, true)]
    [InlineData("Внешний", true, false)]
    [InlineData("Другой", false, false)]
    public async Task CalendarMoveChecksUnlinkedPrimaryAlongsideRegisteredCoExecutors(
        string busyName, bool linkedPrimary, bool blocked)
    {
        await using var db = await CreateContextAsync();
        var actor = await CreateAdminUserAsync(db, "actor@example.test", "Внешний");
        var first = await CreateAdminUserAsync(db, "first@example.test", "Напарник");
        var second = await CreateAdminUserAsync(db, "second@example.test", "Напарник");
        var client = await CreateClientAsync(db, "Клиент");
        var item = await CreateTaskAsync(db, actor.Id, client.Id);
        item.AssigneeName = "Внешний";
        item.Participants.Add(new() { UserId = first.Id, DisplayName = first.FullName, Role = "assignee" });
        var busy = await CreateTaskAsync(db, actor.Id, client.Id, linkedPrimary ? actor.Id : null, dueAt: item.DueAt.AddDays(1));
        busy.AssigneeName = busyName;
        busy.Participants.Add(new() { UserId = second.Id, DisplayName = second.FullName, Role = "assignee" });
        busy.Participants.Add(new() { UserId = first.Id, DisplayName = first.FullName, Role = "observer" });
        await db.SaveChangesAsync();
        var request = CalendarMove(item, busy.DueAt);
        db.ChangeTracker.Clear();

        var result = await CreateController(db, new RecordingNotificationService(), actor).UpdateTask(item.Id, request, default);
        if (blocked)
            Assert.Contains("calendarConflict", JsonSerializer.Serialize(Assert.IsType<ConflictObjectResult>(result.Result).Value));
        else
            Assert.False(Assert.IsType<TaskJournalItemDto>(Assert.IsType<OkObjectResult>(result.Result).Value).CalendarConflict);
        Assert.Equal(blocked ? item.DueAt : busy.DueAt,
            await db.TaskJournalItems.AsNoTracking().Where(task => task.Id == item.Id).Select(task => task.DueAt).SingleAsync());
    }

    [Theory]
    [InlineData("move")]
    [InlineData("resize")]
    public async Task CalendarGesturePreservesCardParticipantsAndPayment(string operation)
    {
        await using var db = await CreateContextAsync();
        var actor = await CreateAdminUserAsync(db, "actor@example.test", "Автор");
        var reviewer = await CreateAdminUserAsync(db, "reviewer@example.test", "Согласующий");
        var client = await CreateClientAsync(db, "Клиент");
        var item = await CreateTaskAsync(db, actor.Id, client.Id, actor.Id, result: "Готово", tagsJson: "[\"важное\"]");
        item.Description = "Сохранить описание";
        item.Priority = "high";
        item.ContractorPaymentEnabled = true;
        item.ContractorPaymentAmount = 1250m;
        item.ContractorPaymentDueDate = item.DueAt.Date.AddDays(3);
        item.RecurrenceEnabled = true;
        item.RecurrenceFrequency = "weekly";
        item.RecurrenceNextAt = item.DueAt.AddDays(7);
        item.Participants.Add(new()
        {
            UserId = reviewer.Id,
            DisplayName = reviewer.FullName,
            Role = "approver",
            ApprovalStatus = "approved",
            Resolution = "Проверено",
            RespondedAt = DateTime.UtcNow
        });
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        var before = await db.TaskJournalItems.AsNoTracking().SingleAsync();
        var participant = await db.TaskJournalParticipants.AsNoTracking().SingleAsync();
        var request = CalendarMove(before, before.DueAt.AddDays(1), operation: operation);
        request.PlannedDurationMinutes = 90;
        request.AuthorUserId = reviewer.Id;
        request.AssigneeUserId = reviewer.Id;
        request.Title = "Старая копия";
        request.Status = "done";
        var notifications = new RecordingNotificationService();
        var outbox = new RecordingExternalCalendarTaskSyncOutbox();
        var controller = CreateController(db, notifications, actor, externalCalendarTaskSyncOutbox: outbox);
        var preview = await controller.PreviewTaskSchedule(item.Id, request, default);
        Assert.IsType<TaskSchedulePreviewDto>(Assert.IsType<OkObjectResult>(preview.Result).Value);
        var unchanged = await db.TaskJournalItems.AsNoTracking().SingleAsync();
        Assert.Equal(before.DueAt, unchanged.DueAt);
        Assert.Equal(before.PlannedDurationMinutes, unchanged.PlannedDurationMinutes);
        Assert.Equal(before.UpdatedAt, unchanged.UpdatedAt);
        Assert.Empty(await db.TaskJournalComments.AsNoTracking().ToListAsync());
        var result = await controller.UpdateTask(item.Id, request, default);
        Assert.IsType<OkObjectResult>(result.Result);
        var after = await db.TaskJournalItems.AsNoTracking().SingleAsync();
        Assert.Equal(operation == "move" ? request.DueAt : before.DueAt, after.DueAt);
        Assert.Equal(operation == "resize" ? 90 : before.PlannedDurationMinutes, after.PlannedDurationMinutes);
        // PaymentContext renews the escalation identity only for a changed deadline.
        if (operation == "move") Assert.NotEqual(before.OverdueEscalationCycleToken, after.OverdueEscalationCycleToken);
        else Assert.Equal(before.OverdueEscalationCycleToken, after.OverdueEscalationCycleToken);
        var original = db.Entry(before).CurrentValues;
        var saved = db.Entry(after).CurrentValues;
        foreach (var field in original.Properties)
        {
            if (field.Name is nameof(TaskJournalItem.DueAt) or nameof(TaskJournalItem.UpdatedAt)
                or nameof(TaskJournalItem.PlannedDurationMinutes) or nameof(TaskJournalItem.OverdueEscalationCycleToken)) continue;
            Assert.Equal(original[field], saved[field]);
        }
        var step = await db.TaskJournalParticipants.AsNoTracking().SingleAsync();
        Assert.Equal(participant.Id, step.Id);
        Assert.Equal("approved", step.ApprovalStatus);
        Assert.Equal(participant.Resolution, step.Resolution);
        Assert.Equal(participant.RespondedAt, step.RespondedAt);
        var label = Assert.Single(Assert.Single(notifications.ChangedTasks).ChangeLabels);
        Assert.StartsWith(operation == "move" ? "Срок" : "Длительность", label);
        Assert.Contains(label, (await db.TaskJournalComments.AsNoTracking().SingleAsync()).Text);
        Assert.Equal(item.Id, Assert.Single(outbox.TaskIds));
    }

    [Fact]
    public async Task CalendarChangeWithoutGestureStillSavesFullCard()
    {
        await using var db = await CreateContextAsync();
        var actor = await CreateAdminUserAsync(db, "actor@example.test", "Автор");
        var client = await CreateClientAsync(db, "Клиент");
        var item = await CreateTaskAsync(db, actor.Id, client.Id, actor.Id);
        var request = CalendarMove(item, item.DueAt.AddDays(1), operation: null);
        request.Title = "Новый заголовок";
        db.ChangeTracker.Clear();
        var result = await CreateController(db, new RecordingNotificationService(), actor).UpdateTask(item.Id, request, default);
        var saved = Assert.IsType<TaskJournalItemDto>(Assert.IsType<OkObjectResult>(result.Result).Value);
        Assert.False(saved.CalendarConflict);
        Assert.Equal(request.Title, saved.Title);
        Assert.Equal(request.DueAt, (await db.TaskJournalItems.AsNoTracking().SingleAsync()).DueAt);
    }

    [Fact]
    public async Task CalendarChangeChecksLegacyReassignmentAtSameTime()
    {
        await using var db = await CreateContextAsync();
        var actor = await CreateAdminUserAsync(db, "actor@example.test", "Автор");
        var client = await CreateClientAsync(db, "Клиент");
        var item = await CreateTaskAsync(db, actor.Id, client.Id);
        item.AssigneeName = "Первый исполнитель";
        var busy = await CreateTaskAsync(db, actor.Id, client.Id, dueAt: item.DueAt);
        busy.AssigneeName = "Новый исполнитель";
        await db.SaveChangesAsync();
        var request = CalendarMove(item, item.DueAt, operation: null);
        request.AssigneeName = " НОВЫЙ ИСПОЛНИТЕЛЬ ";
        db.ChangeTracker.Clear();
        var result = await CreateController(db, new RecordingNotificationService(), actor).UpdateTask(item.Id, request, default);
        Assert.Contains("calendarConflict", JsonSerializer.Serialize(Assert.IsType<ConflictObjectResult>(result.Result).Value));
        Assert.Equal(item.AssigneeName, (await db.TaskJournalItems.AsNoTracking().SingleAsync(task => task.Id == item.Id)).AssigneeName);
        Assert.False(await db.TaskJournalComments.AnyAsync());
    }

    [Fact]
    public async Task CalendarGestureUsesStoredCoExecutorEvenWhenMissingInPayload()
    {
        await using var db = await CreateContextAsync();
        var actor = await CreateAdminUserAsync(db, "actor@example.test", "Автор");
        var worker = await CreateAdminUserAsync(db, "worker@example.test", "Второй");
        var client = await CreateClientAsync(db, "Клиент");
        var item = await CreateTaskAsync(db, actor.Id, client.Id, actor.Id);
        item.Participants.Add(new() { UserId = worker.Id, DisplayName = worker.FullName, Role = "assignee" });
        var busy = await CreateTaskAsync(db, worker.Id, client.Id, worker.Id, dueAt: item.DueAt.AddDays(1));
        var request = CalendarMove(item, busy.DueAt);
        db.ChangeTracker.Clear();
        var result = await CreateController(db, new RecordingNotificationService(), actor).UpdateTask(item.Id, request, default);
        Assert.Contains("calendarConflict", JsonSerializer.Serialize(Assert.IsType<ConflictObjectResult>(result.Result).Value));
        Assert.Equal(item.DueAt, (await db.TaskJournalItems.AsNoTracking().SingleAsync(task => task.Id == item.Id)).DueAt);
    }

    [Theory]
    [InlineData(true, "staleCalendarTask")]
    [InlineData(false, "deadlineRequestRequired")]
    public async Task CalendarGestureHonorsVersionAndSelectedExecutorRestriction(bool stale, string expected)
    {
        await using var db = await CreateContextAsync();
        var actor = await CreateAdminUserAsync(db, "actor@example.test", "Автор");
        var other = await CreateAdminUserAsync(db, "other@example.test", "Другой");
        var client = await CreateClientAsync(db, "Клиент");
        var item = await CreateTaskAsync(db, actor.Id, client.Id, actor.Id);
        db.SystemSettings.AddRange(
            new SystemSetting { Key = "tasks.restrictExecutorDeadlineChanges", Value = "true" },
            new SystemSetting { Key = "tasks.deadlineChangeRestrictionMode", Value = "selected" },
            new SystemSetting { Key = "tasks.deadlineChangeRestrictedUserIds", Value = $"[{actor.Id}]" });
        await db.SaveChangesAsync();
        var request = CalendarMove(item, item.DueAt.AddDays(1));
        if (stale) request.ExpectedDueAt = item.DueAt.AddHours(-1);
        request.AssigneeUserId = other.Id;
        db.ChangeTracker.Clear();
        var outbox = new RecordingExternalCalendarTaskSyncOutbox();
        var result = await CreateController(db, new RecordingNotificationService(), actor, externalCalendarTaskSyncOutbox: outbox)
            .UpdateTask(item.Id, request, default);
        Assert.Contains(expected, JsonSerializer.Serialize(Assert.IsType<ConflictObjectResult>(result.Result).Value));
        Assert.Equal(item.DueAt, (await db.TaskJournalItems.AsNoTracking().SingleAsync()).DueAt);
        Assert.Empty(outbox.TaskIds);
        Assert.False(await db.TaskJournalComments.AnyAsync());
    }

    [Fact]
    public async Task CalendarChangeSerializesDifferentTasksForSameExecutorOnPostgres()
    {
        if (string.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable("PAYPLANNER_TEST_POSTGRES")))
        {
            Assert.False(string.Equals(Environment.GetEnvironmentVariable("CI"), "true", StringComparison.OrdinalIgnoreCase));
            return;
        }

        await using var template = new PostgreSqlModelTemplate();
        await using var lease = await template.CreateDatabaseAsync();
        var options = new DbContextOptionsBuilder<PostgreSqlPaymentContext>().UseNpgsql(lease.ConnectionString);
        await using var db = new PostgreSqlPaymentContext(options.Options);
        var actor = await CreateAdminUserAsync(db, "actor@example.test", "Автор");
        var client = await CreateClientAsync(db, "Клиент");
        var start = DateTime.UtcNow.Date.AddDays(4);
        await CreateTaskAsync(db, actor.Id, client.Id, actor.Id, dueAt: start.AddDays(-2));
        await CreateTaskAsync(db, actor.Id, client.Id, actor.Id, dueAt: start.AddDays(-1));
        var items = await db.TaskJournalItems.AsNoTracking().OrderBy(t => t.Id).ToArrayAsync();
        var barrier = new CalendarSaveBarrier();
        await using var second = new PostgreSqlPaymentContext(options.Options);
        await using var first = new PostgreSqlPaymentContext(options.AddInterceptors(barrier).Options);
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(30));
        var ct = timeout.Token;
        await second.Database.OpenConnectionAsync(ct);
        var pid = ((NpgsqlConnection)second.Database.GetDbConnection()).ProcessID;
        var pending = CreateController(first, new RecordingNotificationService(), actor)
            .UpdateTask(items[0].Id, CalendarMove(items[0], start), ct);
        Task<ActionResult<TaskJournalItemDto>> competing;
        try
        {
            if (await Task.WhenAny(pending, barrier.Arrived.Task) == pending)
                Assert.Fail($"First move returned before saving: {(await pending).Result}");
            competing = CreateController(second, new RecordingNotificationService(), actor)
                .UpdateTask(items[1].Id, CalendarMove(items[1], start), ct);
            await using var observer = new NpgsqlConnection(lease.ConnectionString);
            await observer.OpenAsync(ct);
            await using var query = new NpgsqlCommand("SELECT cardinality(pg_blocking_pids(@pid)) > 0", observer);
            query.Parameters.AddWithValue("pid", pid);
            while (!competing.IsCompleted && await query.ExecuteScalarAsync(ct) is not true)
                await Task.Delay(10, ct);
        }
        finally { barrier.Release.TrySetResult(); }
        Assert.IsType<OkObjectResult>((await pending).Result);
        Assert.IsType<ConflictObjectResult>((await competing).Result);
        Assert.Equal(1, await db.TaskJournalItems.CountAsync(t => t.DueAt == start, ct));
    }

    private sealed class CalendarSaveBarrier : SaveChangesInterceptor
    {
        internal TaskCompletionSource Arrived { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        internal TaskCompletionSource Release { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public override async ValueTask<InterceptionResult<int>> SavingChangesAsync(DbContextEventData eventData,
            InterceptionResult<int> result, CancellationToken cancellationToken = default)
        {
            Arrived.TrySetResult();
            await Release.Task.WaitAsync(cancellationToken);
            return result;
        }
    }
}
