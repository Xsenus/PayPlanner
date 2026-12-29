using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Models;
using Xunit;

namespace PayPlanner.Api.Tests;

public partial class GoogleCalendarSyncServiceTests
{
    [Theory]
    [InlineData(false, false, null, false)]
    [InlineData(true, false, null, false)]
    [InlineData(false, true, null, false)]
    [InlineData(false, true, true, false)]
    [InlineData(false, false, false, false)]
    [InlineData(false, true, false, true)]
    public async Task DirectDeadlinePolicy_GoogleHoldsEventWithoutVerifiedEditorAndRetriesWithoutDuplicates(
        bool failFirstSave, bool selectedAdmin, bool? restrictedActor, bool delegatedCalendar)
    {
        await using var db = await CreateContextAsync();
        var user = await CreateUserAsync(db, "google-deadline-actor@example.test", "admin");
        var reviewer = await CreateUserAsync(db, "google-deadline-reviewer@example.test", "admin");
        await EnableGoogleSettingsAsync(db);
        var connection = await CreateConnectionAsync(db, user.Id, delegatedCalendar ? "adminByAssignee" : "personal");
        var calendar = await CreateCalendarAsync(db, connection.Id, "calendar-google-deadline", "PayPlanner задачи",
            delegatedCalendar ? reviewer.Id : null);
        var original = DateTime.UtcNow.Date.AddDays(2).AddHours(8);
        var proposed = original.AddHours(4);
        var task = await CreateTaskAsync(db, delegatedCalendar ? reviewer.Id : user.Id, "Срок в календаре", dueAt: original);
        task.AuthorUserId = user.Id;
        db.SystemSettings.AddRange(
            new SystemSetting { Key = "tasks.restrictExecutorDeadlineChanges", Value = "true" },
            new SystemSetting { Key = "tasks.deadlineChangeReviewerUserId", Value = reviewer.Id.ToString() },
            new SystemSetting { Key = "tasks.completionApprovalMode", Value = "selected" },
            new SystemSetting { Key = "tasks.completionApprovalRequiredUserIds", Value = $"[{user.Id}]" });
        if (restrictedActor.HasValue)
            db.SystemSettings.AddRange(
                new SystemSetting { Key = "tasks.deadlineChangeRestrictionMode", Value = "selected" },
                new SystemSetting { Key = "tasks.deadlineChangeRestrictedUserIds", Value = $"[{(restrictedActor.Value ? user.Id : reviewer.Id)}]" });
        if (selectedAdmin)
            db.SystemSettings.Add(new SystemSetting { Key = "tasks.deadlineChangeAdminExceptionRoleIds", Value = $"[{user.RoleId}]" });
        db.GoogleCalendarTaskLinks.Add(new GoogleCalendarTaskLink
        {
            ConnectionId = connection.Id,
            CalendarSyncCalendarId = calendar.Id,
            TaskJournalItemId = task.Id,
            GoogleCalendarId = calendar.GoogleCalendarId,
            GoogleEventId = "event-1",
            LastCrmHash = "old-crm-hash",
            LastGoogleHash = "old-google-hash",
        });
        await db.SaveChangesAsync();
        object EventAt(DateTime due, string summary) => new
        {
            id = "event-1",
            etag = "\"deadline-event\"",
            status = "confirmed",
            summary,
            start = new { dateTime = due.ToString("O") },
            end = new { dateTime = due.AddHours(1).ToString("O") },
            extendedProperties = new { @private = new Dictionary<string, string> { ["payPlannerTaskId"] = task.Id.ToString() } },
        };
        var handler = new RecordingGoogleHandler(eventItems: [EventAt(proposed, "[Готово] Новое название")]);
        var service = CreateService(db, new FakeHttpClientFactory(handler));

        if (failFirstSave)
        {
            await db.Database.ExecuteSqlRawAsync("""
                CREATE TRIGGER fail_deadline_request BEFORE INSERT ON "TaskJournalDeadlineChangeRequests"
                BEGIN SELECT RAISE(ABORT, 'synthetic deadline request failure'); END
                """);
            var failed = await service.SyncDueConnectionsAsync(1);
            Assert.Equal(1, failed.ErrorCount);
            Assert.Empty(await db.TaskJournalDeadlineChangeRequests.AsNoTracking().ToListAsync());
            Assert.DoesNotContain(handler.Requests, request => request.Method == HttpMethod.Put);
            await db.Database.ExecuteSqlRawAsync("DROP TRIGGER fail_deadline_request");
        }

        async Task Sync()
        {
            db.ChangeTracker.Clear();
            Assert.Equal(0, (await service.SyncDueConnectionsAsync(1)).ErrorCount);
        }

        await Sync();
        if (restrictedActor == false)
        {
            Assert.Empty(await db.TaskJournalDeadlineChangeRequests.AsNoTracking().ToListAsync());
            Assert.Equal(delegatedCalendar ? original : proposed, (await db.TaskJournalItems.AsNoTracking().SingleAsync()).DueAt);
            if (delegatedCalendar)
                Assert.True(await db.GoogleCalendarSyncLogs.AnyAsync(log =>
                    log.Operation == "deadline-request" && log.Status == "skip" && log.TaskJournalItemId == task.Id));
            return;
        }
        await Sync();
        var pending = await db.TaskJournalDeadlineChangeRequests.AsNoTracking().SingleAsync();
        Assert.Equal(user.Id, pending.RequestedByUserId);
        Assert.Equal(reviewer.Id, pending.ReviewerUserId);
        Assert.Equal(proposed, pending.RequestedDueAt);
        var storedTask = await db.TaskJournalItems.AsNoTracking().SingleAsync();
        Assert.Equal(original, storedTask.DueAt);
        Assert.Equal("Новое название", storedTask.Title);
        Assert.Equal("new", storedTask.Status);
        Assert.DoesNotContain(handler.Requests, request => request.Method == HttpMethod.Put);

        await db.TaskJournalDeadlineChangeRequests.Where(item => item.Id == pending.Id)
            .ExecuteUpdateAsync(set => set.SetProperty(item => item.Status, "rejected"));
        await Sync();
        Assert.Single(handler.Requests, request => request.Method == HttpMethod.Put &&
            request.RequestUri!.AbsolutePath.EndsWith("/events/event-1", StringComparison.Ordinal));
        handler.EventItems = [EventAt(original, "[Готово] Новое название")];
        await Sync();
        Assert.Equal("rejected", (await db.TaskJournalDeadlineChangeRequests.AsNoTracking().SingleAsync()).Status);
        Assert.Equal(original, (await db.TaskJournalItems.AsNoTracking().SingleAsync()).DueAt);
        Assert.Equal("new", (await db.TaskJournalItems.AsNoTracking().SingleAsync()).Status);
    }
}
