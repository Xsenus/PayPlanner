using System.Data.Common;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using Xunit;

namespace PayPlanner.Api.Tests;

public partial class AppFeatureFlagsTests
{
    private static async Task<int> SeedCalendarReviewLogsAsync(PaymentContext db)
    {
        var user = await CreateCalendarSyncUserAsync(db, "calendar-review", isAdmin: true);
        var google = new GoogleCalendarSyncCalendar
        {
            Connection = new GoogleCalendarConnection { User = user },
            GoogleCalendarId = "test-google",
            Name = "Google test",
        };
        var yandex = new YandexCalendarSyncCalendar
        {
            Connection = new YandexCalendarConnection { User = user },
            YandexCalendarId = "test-yandex",
            Name = "Yandex test",
        };
        var task = new TaskJournalItem { Title = "private-task-title", ObjectName = "Test", DueAt = DateTime.UtcNow };
        db.AddRange(google, yandex, task);
        await db.SaveChangesAsync();

        var expired = DateTime.UtcNow.AddDays(-180);
        const string review = "review-external-change";
        const string details = """{"detail":"private-proposal","description":"private-description"}""";
        foreach (var state in new[] { "linked", "no-connection", "no-calendar", "no-task", "accepted" })
        {
            var status = state == "accepted" ? "accepted" : "pending";
            db.GoogleCalendarSyncLogs.Add(new GoogleCalendarSyncLog
            {
                ConnectionId = state == "no-connection" ? null : google.ConnectionId,
                CalendarSyncCalendarId = state == "no-calendar" ? null : google.Id,
                TaskJournalItemId = state == "no-task" ? null : task.Id,
                CreatedAt = expired,
                Operation = review,
                Status = status,
                Message = $"review-{state}",
                DetailsJson = details,
            });
            db.YandexCalendarSyncLogs.Add(new YandexCalendarSyncLog
            {
                ConnectionId = state == "no-connection" ? null : yandex.ConnectionId,
                CalendarSyncCalendarId = state == "no-calendar" ? null : yandex.Id,
                TaskJournalItemId = state == "no-task" ? null : task.Id,
                CreatedAt = expired,
                Operation = review,
                Status = status,
                Message = $"review-{state}",
                DetailsJson = details,
            });
        }

        // A different pending operation is a technical log, even with all three links.
        var visible = new TaskJournalItem { Title = "visible-task-title", ObjectName = "Test", DueAt = DateTime.UtcNow };
        db.AddRange(
            new GoogleCalendarSyncLog
            {
                ConnectionId = google.ConnectionId,
                CalendarSyncCalendarId = google.Id,
                TaskJournalItem = visible,
                Operation = "upsert",
                Status = "pending",
                CreatedAt = expired,
                Message = "visible-pending",
            },
            new YandexCalendarSyncLog
            {
                ConnectionId = yandex.ConnectionId,
                CalendarSyncCalendarId = yandex.Id,
                TaskJournalItem = visible,
                Operation = "upsert",
                Status = "pending",
                CreatedAt = expired,
                Message = "visible-pending",
            },
            new GoogleCalendarSyncLog { Operation = "upsert", Message = "visible-recent" },
            new YandexCalendarSyncLog { Operation = "upsert", Message = "visible-recent" });
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        return user.Id;
    }

    [Theory]
    [InlineData(null, 4)]
    [InlineData("google-calendar", 2)]
    [InlineData("yandex-calendar", 2)]
    public async Task CalendarReviewLogs_ExcludedBeforeSearchCountsAndPaging(string? provider, int expected)
    {
        await using var scope = await CreateDbScopeAsync();
        var adminId = await SeedCalendarReviewLogsAsync(scope.Db);
        var controller = CreateCalendarSyncControllerForUser(scope.Db, adminId);
        async Task<CalendarSyncLogPageDto> Read(string? search = null, string? operation = null, int pageSize = 20) =>
            Assert.IsType<CalendarSyncLogPageDto>(Assert.IsType<OkObjectResult>(
                (await controller.GetLogs(provider, null, operation, null, search: search, pageSize: pageSize)).Result).Value);

        var page = await Read(pageSize: 1);
        Assert.Equal(expected, page.Total);
        Assert.Equal("visible-recent", Assert.Single(page.Items).Message);
        Assert.All((await Read()).Items, item => Assert.Equal("upsert", item.Operation));
        Assert.Equal(expected / 2, (await Read("visible-task-title")).Total);
        Assert.Equal(0, (await Read(operation: "review-external-change")).Total);
        foreach (var search in new[] { "private-task-title", "private-proposal", "private-description", "review-no-", "review-accepted" })
        {
            var hidden = await Read(search);
            Assert.Equal(0, hidden.Total);
            Assert.Empty(hidden.Items);
        }
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task CalendarReviewLogs_KeepsLinkedPendingDecisionsDuringRetention(bool changedDuringDeletion)
    {
        await using var scope = await CreateDbScopeAsync();
        await SeedCalendarReviewLogsAsync(scope.Db);
        var options = new DbContextOptionsBuilder<PaymentContext>().UseSqlite(scope.Db.Database.GetDbConnection());
        if (changedDuringDeletion) options.AddInterceptors(new PendingReviewBeforeDelete());
        var services = new ServiceCollection();
        services.AddScoped(_ => new PaymentContext(options.Options, useObjectAuditModel: false));
        await using var provider = services.BuildServiceProvider();
        using var service = new CalendarSyncLogRetentionService(
            provider.GetRequiredService<IServiceScopeFactory>(), new ConfigurationBuilder().Build(),
            NullLogger<CalendarSyncLogRetentionService>.Instance);

        Assert.Equal(new CalendarSyncLogRetentionCounts(5, 5), await service.CountEligibleLogsAsync());
        var result = await service.RunOnceAsync();
        Assert.Equal(changedDuringDeletion ? 4 : 5, result.GoogleDeletedCount);
        Assert.Equal(changedDuringDeletion ? 4 : 5, result.YandexDeletedCount);
        var kept = changedDuringDeletion
            ? new[] { "review-accepted", "review-linked", "visible-recent" }
            : new[] { "review-linked", "visible-recent" };
        Assert.Equal(kept, await scope.Db.GoogleCalendarSyncLogs.OrderBy(item => item.Message).Select(item => item.Message).ToArrayAsync());
        Assert.Equal(kept, await scope.Db.YandexCalendarSyncLogs.OrderBy(item => item.Message).Select(item => item.Message).ToArrayAsync());
        Assert.Equal(0, (await service.CountEligibleLogsAsync()).TotalCount);
        Assert.Equal(0, (await service.RunOnceAsync()).TotalDeletedCount);
    }

    private sealed class PendingReviewBeforeDelete : DbCommandInterceptor
    {
        public override async ValueTask<InterceptionResult<int>> NonQueryExecutingAsync(
            DbCommand command, CommandEventData eventData, InterceptionResult<int> result,
            CancellationToken cancellationToken = default)
        {
            if (!command.CommandText.StartsWith("DELETE", StringComparison.OrdinalIgnoreCase)) return result;
            await using var change = command.Connection!.CreateCommand();
            change.Transaction = command.Transaction;
            change.CommandText = command.CommandText.Contains("GoogleCalendarSyncLogs", StringComparison.Ordinal)
                ? """UPDATE "GoogleCalendarSyncLogs" SET "Status" = 'pending' WHERE "Status" = 'accepted'"""
                : """UPDATE "YandexCalendarSyncLogs" SET "Status" = 'pending' WHERE "Status" = 'accepted'""";
            await change.ExecuteNonQueryAsync(cancellationToken);
            return result;
        }
    }
}
