using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Controllers;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using Xunit;
using static PayPlanner.Api.Models.ExternalCalendarTaskSyncRequestStatuses;
using static PayPlanner.Api.Services.ExternalCalendarSyncCoordinator;

namespace PayPlanner.Api.Tests;

public partial class AppFeatureFlagsTests
{
    [Fact]
    public async Task CalendarSyncController_SeparatesSkippedFromSuccessfulOperations()
    {
        await using var scope = await CreateDbScopeAsync();
        scope.Db.AddRange(
            new GoogleCalendarSyncLog { Operation = "skip", Status = "success", Message = "skipped" },
            new GoogleCalendarSyncLog { Operation = "upsert", Status = "skip", Message = "skipped" },
            new YandexCalendarSyncLog { Operation = "update-task", Status = "skipped", Message = "skipped" },
            new YandexCalendarSyncLog { Operation = "skip", Status = "error", Message = "error" },
            new YandexCalendarSyncLog { Operation = "upsert", Status = "success", Message = "completed" });
        await scope.Db.SaveChangesAsync();
        var controller = new CalendarSyncController(new TestOptionsSnapshot<AppFeatureFlagsOptions>(new()), scope.Db);
        async Task<CalendarSyncLogPageDto> Logs(string status) =>
            Assert.IsType<CalendarSyncLogPageDto>(Assert.IsType<OkObjectResult>(
                (await controller.GetLogs(null, status, null, null)).Result).Value);
        var skipped = await Logs("skipped");
        Assert.Equal(3, skipped.Total);
        Assert.All(skipped.Items, item => Assert.Equal("Пропущено", item.StatusLabel));
        Assert.Equal(3, (await Logs("skip")).Total);
        Assert.Equal("completed", Assert.Single((await Logs("success")).Items).Message);
        Assert.Equal("error", Assert.Single((await Logs("error")).Items).Status);
    }

    [Theory]
    [InlineData(GoogleProvider, YandexProvider, "Permanent")]
    [InlineData(YandexProvider, GoogleProvider, "Temporary")]
    public async Task CalendarSyncController_RetryIsBoundToOneFailure(string target, string source, string kind)
    {
        await using var scope = await CreateDbScopeAsync();
        var (controller, request, _) = await PrepareQueueAsync(scope.Db);
        request.SourceProvider = source;
        request.LastError = $"{target}: {kind}";
        await scope.Db.SaveChangesAsync();
        var signal = new ExternalCalendarTaskSyncWakeSignal();
        var wake = signal.WaitAsync(TimeSpan.FromMinutes(1), default);

        var item = Assert.Single((await QueuePage(controller)).Items);
        Assert.Equal(target, item.Provider);
        Assert.True(item.CanRetry);
        Assert.IsType<NoContentResult>(await controller.RetryRequest(request.Id, signal));
        await wake.WaitAsync(TimeSpan.FromSeconds(1));
        Assert.IsType<ConflictResult>(await controller.RetryRequest(request.Id, signal));
        var row = await scope.Db.ExternalCalendarTaskSyncRequests.AsNoTracking().SingleAsync();
        Assert.Equal(Queued, row.Status);
        Assert.Equal(source, row.SourceProvider);
        Assert.Equal(request.TaskJournalItemId, row.TaskJournalItemId);
        Assert.Equal(0, row.AttemptCount);
        Assert.Null(row.LastError);
        var page = await QueuePage(controller);
        Assert.Equal(1, page.Pending);
        Assert.Empty(page.Items);
    }

    [Theory]
    [InlineData("unknown")]
    [InlineData("wrong-provider")]
    [InlineData("legacy")]
    [InlineData("raw-error")]
    [InlineData("missing")]
    [InlineData("cooldown")]
    [InlineData("backoff")]
    [InlineData("disconnected")]
    [InlineData("disabled")]
    [InlineData("newer")]
    [InlineData("in-flight")]
    [InlineData("quarantine")]
    [InlineData("pending")]
    public async Task CalendarSyncController_RefusesUnsafeOrStaleRetry(string condition)
    {
        await using var scope = await CreateDbScopeAsync();
        var db = scope.Db;
        var (controller, request, _) = await PrepareQueueAsync(db);
        Assert.True(Assert.Single((await QueuePage(controller)).Items).CanRetry);
        switch (condition)
        {
            case "unknown": request.Status = UnknownOutcome; break;
            case "wrong-provider": request.SourceProvider = GoogleProvider; break;
            case "legacy": request.SourceProvider = CrmProvider; break;
            case "raw-error": request.LastError = "synthetic-private-value"; break;
            case "missing": request.TaskJournalItemId++; break;
            case "cooldown": request.UpdatedAt = DateTime.UtcNow; break;
            case "backoff": request.NextAttemptAt = DateTime.UtcNow.AddMinutes(5); break;
            case "disconnected": (await db.GoogleCalendarConnections.SingleAsync()).IsEnabled = false; break;
            case "disabled": (await db.SystemSettings.SingleAsync(s => s.Key == "calendarSync.settings")).Value = "{}"; break;
            default:
                db.ExternalCalendarTaskSyncRequests.Add(new()
                {
                    TaskJournalItemId = request.TaskJournalItemId,
                    SourceProvider = condition == "newer" ? YandexProvider : GoogleProvider,
                    Status = condition switch
                    {
                        "in-flight" => Dispatching,
                        "quarantine" => UnknownOutcome,
                        "pending" => Queued,
                        _ => Failed
                    },
                });
                break;
        }
        await db.SaveChangesAsync();
        var page = await QueuePage(controller);
        Assert.DoesNotContain("synthetic-private-value", JsonSerializer.Serialize(page));
        Assert.False(page.Items.Single(row => row.Id == request.Id.ToString()).CanRetry);
        Assert.IsType<ConflictResult>(await controller.RetryRequest(request.Id, new()));
        Assert.Equal(request.Status, await db.ExternalCalendarTaskSyncRequests.AsNoTracking()
            .Where(row => row.Id == request.Id).Select(row => row.Status).SingleAsync());
    }

    [Theory]
    [InlineData("inactive")]
    [InlineData("unapproved")]
    [InlineData("demoted")]
    public async Task CalendarSyncController_QueueRechecksAdmin(string change)
    {
        await using var scope = await CreateDbScopeAsync();
        var (controller, request, user) = await PrepareQueueAsync(scope.Db);
        Assert.True(Assert.Single((await QueuePage(controller)).Items).CanRetry);
        if (change == "inactive") user.IsActive = false;
        if (change == "unapproved") user.IsApproved = false;
        if (change == "demoted") user.Role!.Name = "reader";
        await scope.Db.SaveChangesAsync();
        Assert.IsType<ForbidResult>((await controller.GetQueue()).Result);
        Assert.IsType<ForbidResult>(await controller.RetryRequest(request.Id, new()));
        Assert.Equal(Failed, (await scope.Db.ExternalCalendarTaskSyncRequests.AsNoTracking().SingleAsync()).Status);
    }

    [Fact]
    public async Task CalendarSyncController_QueueUsesExactCursorAndBounds()
    {
        await using var scope = await CreateDbScopeAsync();
        var (controller, request, _) = await PrepareQueueAsync(scope.Db);
        scope.Db.ExternalCalendarTaskSyncRequests.AddRange(Enumerable.Range(1, 20).Select(offset =>
            new ExternalCalendarTaskSyncRequest
            {
                Id = 9007199254740992L + offset,
                Status = UnknownOutcome,
                LastError = "synthetic-private-value",
                TaskJournalItemId = request.TaskJournalItemId,
            }));
        await scope.Db.SaveChangesAsync();
        var page = await QueuePage(controller);
        Assert.Equal(20, page.Items.Count);
        Assert.Equal("9007199254740993", page.NextBeforeId);
        Assert.Equal(page.Items[^1].Id, page.NextBeforeId);
        Assert.DoesNotContain("synthetic-private-value", JsonSerializer.Serialize(page));
        var older = await QueuePage(controller, long.Parse(page.NextBeforeId!));
        Assert.Null(older.NextBeforeId);
        Assert.Equal(request.Id.ToString(), Assert.Single(older.Items).Id);
        Assert.IsType<BadRequestResult>((await controller.GetQueue(0)).Result);
        Assert.IsType<BadRequestResult>(await controller.RetryRequest(-1, new()));
    }

    private static async Task<CalendarSyncQueuePageDto> QueuePage(CalendarSyncController controller, long? cursor = null)
        => Assert.IsType<CalendarSyncQueuePageDto>(Assert.IsType<OkObjectResult>((await controller.GetQueue(cursor)).Result).Value);

    private static async Task<(CalendarSyncController, ExternalCalendarTaskSyncRequest, User)> PrepareQueueAsync(PaymentContext db)
    {
        var user = await CreateCalendarSyncUserAsync(db, "calendar-admin", true);
        var task = new TaskJournalItem { Title = "Synthetic", ObjectName = "Test", DueAt = DateTime.UtcNow };
        db.AddRange(task, new GoogleCalendarConnection { User = user, RefreshTokenProtected = "synthetic" },
            new YandexCalendarConnection { User = user, AccessTokenProtected = "synthetic" },
            new SystemSetting
            {
                Key = "calendarSync.settings",
                Value = JsonSerializer.Serialize(CalendarSyncProviderRegistry.BuildDefaultSettings(true)),
            });
        await db.SaveChangesAsync();
        var request = new ExternalCalendarTaskSyncRequest
        {
            TaskJournalItemId = task.Id,
            Status = Failed,
            SourceProvider = YandexProvider,
            AttemptCount = 5,
            UpdatedAt = DateTime.UtcNow.AddMinutes(-10),
            NextAttemptAt = DateTime.UtcNow.AddMinutes(-5),
            LastError = GoogleProvider + ": Permanent",
        };
        db.ExternalCalendarTaskSyncRequests.Add(request);
        await db.SaveChangesAsync();
        return (CreateCalendarSyncControllerForUser(db, user.Id), request, user);
    }
}
