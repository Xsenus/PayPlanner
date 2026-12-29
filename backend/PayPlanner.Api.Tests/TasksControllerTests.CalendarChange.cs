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
        string policy = "block", bool calendarView = true) => new()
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
                ExpectedUpdatedAt = task.UpdatedAt is DateTime version ? DateTime.SpecifyKind(version, DateTimeKind.Utc).ToString("O") : null,
            },
        };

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
        var request = CalendarMove(item, item.DueAt);
        request.PlannedDurationMinutes = duration;
        db.ChangeTracker.Clear();
        var result = await CreateController(db, new RecordingNotificationService(), actor)
            .UpdateTask(item.Id, request, CancellationToken.None);
        if (blocked) Assert.IsType<ConflictObjectResult>(result.Result);
        else Assert.IsType<OkObjectResult>(result.Result);
        Assert.Equal(blocked ? 60 : duration, await db.TaskJournalItems.AsNoTracking()
            .Where(t => t.Id == item.Id).Select(t => t.PlannedDurationMinutes).SingleAsync());
    }

    [Fact]
    public async Task CalendarChangeRejectsStaleDurationEvenIfDeadlineDidNotChange()
    {
        await using var db = await CreateContextAsync();
        var actor = await CreateAdminUserAsync(db, "actor@example.test", "Автор");
        var client = await CreateClientAsync(db, "Клиент");
        var item = await CreateTaskAsync(db, actor.Id, client.Id, actor.Id);
        var request = CalendarMove(item, item.DueAt);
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
        Task<bool> Check(int? userId, string name) => TaskCalendarAvailability.CheckAsync(db, db.TaskJournalItems,
            0, item.DueAt, 60, [(userId, name)], CancellationToken.None);
        Assert.False(await Check(actor.Id + 1, "Тёзка"));
        Assert.False(await Check(null, "Свидетель"));
        Assert.False(await Check(null, "Тёзка"));
        item.AssigneeUserId = null;
        await db.SaveChangesAsync();
        Assert.True(await Check(null, " ТЁЗКА "));
        Assert.False(await TaskCalendarAvailability.CheckAsync(db, db.TaskJournalItems.Where(t => t.Id != item.Id),
            0, item.DueAt, 60, [(null, "Тёзка")], CancellationToken.None));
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
