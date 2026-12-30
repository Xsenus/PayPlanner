using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services;
using Xunit;

namespace PayPlanner.Api.Tests;

public partial class GoogleCalendarSyncServiceTests
{
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task CalendarComments_FilterSalesRequestAccessBeforeExport(bool fullSync)
    {
        await using var db = await CreateContextAsync();
        var owner = await CreateUserAsync(db, "calendar-comments@synthetic.test", "user");
        await EnableGoogleSettingsAsync(db);
        var connection = await CreateConnectionAsync(db, owner.Id);
        await CreateCalendarAsync(db, connection.Id, "calendar-comments", "Test");
        var privateTask = await CreateTaskAsync(db, owner.Id, "Private sales task");
        privateTask.SalesRequestId = 9857;
        var regular = await CreateTaskAsync(db, owner.Id, "Task A");
        var second = await CreateTaskAsync(db, owner.Id, "Task B");
        var tasks = new[] { privateTask, regular, second };
        foreach (var task in tasks)
        {
            db.TaskJournalComments.Add(new TaskJournalComment
            {
                TaskJournalItemId = task.Id,
                AuthorUserId = owner.Id,
                AuthorName = "Test",
                Text = "Visible " + task.Id,
                IsExternalCalendarVisible = true,
            });
        }
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        using var handler = new RecordingGoogleHandler();
        var service = CreateService(db, new FakeHttpClientFactory(handler));
        if (fullSync)
            await service.SyncNowAsync(owner.Id, CreateHttpRequest(owner.Id));
        else
            foreach (var task in tasks) await service.SyncTaskForConnectedUsersAsync(task.Id);
        var exported = await db.GoogleCalendarTaskLinks.AsNoTracking().OrderBy(link => link.TaskJournalItemId)
            .Select(link => link.TaskJournalItemId).ToArrayAsync();
        Assert.Equal(new[] { regular.Id, second.Id }, exported);
        foreach (var request in handler.Requests.Where(request => request.Content is not null))
        {
            var body = await request.Content!.ReadAsStringAsync();
            Assert.DoesNotContain("Private sales task", body);
            Assert.DoesNotContain("Visible " + privateTask.Id, body);
        }
    }
}

public partial class YandexCalendarSyncServiceTests
{
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task CalendarComments_FilterSalesRequestAccessBeforeExport(bool fullSync)
    {
        await using var db = await CreateContextAsync();
        var owner = await CreateUserAsync(db, "calendar-comments@synthetic.test", "user");
        var connection = await CreateConnectionAsync(db, owner.Id);
        await CreateCalendarAsync(db, connection.Id, "calendar-comments", "Test");
        var privateTask = await CreateTaskAsync(db, owner.Id, "Private sales task");
        privateTask.SalesRequestId = 9857;
        var regular = await CreateTaskAsync(db, owner.Id, "Task A");
        var second = await CreateTaskAsync(db, owner.Id, "Task B");
        var tasks = new[] { privateTask, regular, second };
        foreach (var task in tasks)
        {
            db.TaskJournalComments.Add(new TaskJournalComment
            {
                TaskJournalItemId = task.Id,
                AuthorUserId = owner.Id,
                AuthorName = "Test",
                Text = "Visible " + task.Id,
                IsExternalCalendarVisible = true,
            });
        }
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        using var handler = new RecordingYandexHandler();
        var service = CreateService(db, new FakeHttpClientFactory(handler));
        if (fullSync)
            await service.SyncNowAsync(owner.Id, CreateHttpRequest(owner.Id));
        else
            foreach (var task in tasks) await service.SyncTaskForConnectedUsersAsync(task.Id);
        var exported = await db.YandexCalendarTaskLinks.AsNoTracking().OrderBy(link => link.TaskJournalItemId)
            .Select(link => link.TaskJournalItemId).ToArrayAsync();
        Assert.Equal(new[] { regular.Id, second.Id }, exported);
        foreach (var request in handler.Requests.Where(request => request.Content is not null))
        {
            var body = await request.Content!.ReadAsStringAsync();
            Assert.DoesNotContain("Private sales task", body);
            Assert.DoesNotContain("Visible " + privateTask.Id, body);
        }
    }
}
