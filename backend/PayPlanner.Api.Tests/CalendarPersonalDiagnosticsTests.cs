using System.Text.Json;
using PayPlanner.Api.Models;
using Xunit;

namespace PayPlanner.Api.Tests;

public partial class GoogleCalendarSyncServiceTests
{
    [Fact]
    public async Task PersonalDiagnostics_ExcludesHistoricalTaskAndTechnicalDetails()
    {
        await using var db = await CreateContextAsync();
        var user = await CreateUserAsync(db, "calendar-diagnostics@synthetic.test", "user");
        var connection = await CreateConnectionAsync(db, user.Id);
        var calendar = await CreateCalendarAsync(db, connection.Id, "test", "Test");
        var task = await CreateTaskAsync(db, user.Id, "restricted-task");
        calendar.LastError = connection.LastError = "private-provider-response";
        db.GoogleCalendarSyncLogs.AddRange(new GoogleCalendarSyncLog
        {
            TaskJournalItemId = task.Id,
            ConnectionId = connection.Id,
            Operation = "update-event",
            Message = "private-provider-response",
            Status = "error",
        }, new GoogleCalendarSyncLog
        {
            TaskJournalItemId = task.Id,
            ConnectionId = connection.Id,
            Operation = "skip",
            Message = "restricted-task",
            Status = "success",
        });
        await db.SaveChangesAsync();

        var service = CreateService(db, new FakeHttpClientFactory());
        var result = await service.GetStatusAsync(user.Id, CreateHttpRequest(user.Id));
        var json = JsonSerializer.Serialize(result);
        Assert.DoesNotContain("private-provider-response", json);
        Assert.DoesNotContain("restricted-task", json);
        Assert.False(string.IsNullOrWhiteSpace(result.Connection!.LastError));
        Assert.All(result.RecentLogs, log => Assert.Null(log.TaskJournalItemId));
        Assert.Contains(result.RecentLogs, log => log.Status == "skip");
        Assert.Contains(result.RecentLogs, log => log.Status == "error" && log.Message.Contains("Проверьте"));
    }

    [Fact]
    public async Task PersonalDiagnostics_DisabledConnectionDoesNotReportSuccess()
    {
        await using var db = await CreateContextAsync();
        var user = await CreateUserAsync(db, "calendar-disabled@synthetic.test", "user");
        var connection = await CreateConnectionAsync(db, user.Id);
        connection.SyncEnabled = false;
        await db.SaveChangesAsync();
        var service = CreateService(db, new FakeHttpClientFactory());
        var error = await Assert.ThrowsAsync<InvalidOperationException>(() =>
            service.SyncNowAsync(user.Id, CreateHttpRequest(user.Id)));
        Assert.Contains("Проверьте подключение", error.Message);
        Assert.Null(connection.LastFullSyncAt);
    }
}

public partial class YandexCalendarSyncServiceTests
{
    [Fact]
    public async Task PersonalDiagnostics_ExcludesHistoricalTaskAndTechnicalDetails()
    {
        await using var db = await CreateContextAsync();
        var user = await CreateUserAsync(db, "calendar-diagnostics@synthetic.test", "user");
        var connection = await CreateConnectionAsync(db, user.Id);
        var calendar = await CreateCalendarAsync(db, connection.Id, "test", "Test");
        var task = await CreateTaskAsync(db, user.Id, "restricted-task");
        calendar.LastError = connection.LastError = "private-provider-response";
        db.YandexCalendarSyncLogs.AddRange(new YandexCalendarSyncLog
        {
            TaskJournalItemId = task.Id,
            ConnectionId = connection.Id,
            Operation = "update-event",
            Message = "private-provider-response",
            Status = "error",
        }, new YandexCalendarSyncLog
        {
            TaskJournalItemId = task.Id,
            ConnectionId = connection.Id,
            Operation = "skip",
            Message = "restricted-task",
            Status = "success",
        });
        await db.SaveChangesAsync();

        var service = CreateService(db, new FakeHttpClientFactory());
        var result = await service.GetStatusAsync(user.Id, CreateHttpRequest(user.Id));
        var json = JsonSerializer.Serialize(result);
        Assert.DoesNotContain("private-provider-response", json);
        Assert.DoesNotContain("restricted-task", json);
        Assert.False(string.IsNullOrWhiteSpace(result.Connection!.LastError));
        Assert.All(result.RecentLogs, log => Assert.Null(log.TaskJournalItemId));
        Assert.Contains(result.RecentLogs, log => log.Status == "skip");
        Assert.Contains(result.RecentLogs, log => log.Status == "error" && log.Message.Contains("Проверьте"));
    }

    [Fact]
    public async Task PersonalDiagnostics_DisabledConnectionDoesNotReportSuccess()
    {
        await using var db = await CreateContextAsync();
        var user = await CreateUserAsync(db, "calendar-disabled@synthetic.test", "user");
        var connection = await CreateConnectionAsync(db, user.Id);
        connection.SyncEnabled = false;
        await db.SaveChangesAsync();
        var service = CreateService(db, new FakeHttpClientFactory());
        var error = await Assert.ThrowsAsync<InvalidOperationException>(() =>
            service.SyncNowAsync(user.Id, CreateHttpRequest(user.Id)));
        Assert.Contains("Проверьте подключение", error.Message);
        Assert.Null(connection.LastFullSyncAt);
    }
}
