using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services.Notifications;
using PayPlanner.Api.Services.Tasks;
using Xunit;

namespace PayPlanner.Api.Tests;

public partial class TasksControllerTests
{
    private const string GoogleRequestSource = "Google Calendar";
    private const string YandexRequestSource = "Яндекс Календаре";

    [Theory]
    [InlineData(GoogleRequestSource, YandexRequestSource)]
    [InlineData(YandexRequestSource, GoogleRequestSource)]
    public async Task CalendarRequest_ReplayAcrossProvidersKeepsOneProtectedRequestAndOneComment(string source, string other)
    {
        await using var db = await CreateContextAsync();
        var sample = await SeedCalendarRequestAsync(db);
        Assert.True(await QueueCalendarMoveAsync(db, sample, source));
        var request = await db.TaskJournalDeadlineChangeRequests.AsNoTracking().SingleAsync();
        var comment = await db.TaskJournalComments.AsNoTracking().SingleAsync();
        Assert.Equal("pending", request.Status);
        Assert.Equal(sample.Executor.Id, request.RequestedByUserId);
        Assert.Equal(sample.Author.Id, request.ReviewerUserId);
        Assert.True(request.ReviewerDispatchPending);
        Assert.Equal(sample.Current, request.CurrentDueAt);
        Assert.Equal(sample.Proposed, request.RequestedDueAt);
        Assert.Equal(comment.Id, request.CreatedCommentId);
        Assert.Contains(source, request.Reason);
        Assert.Contains(TaskDeadlinePolicy.IndependentReviewerMarker, comment.MetadataJson);

        await AssertCalendarReplayAsync(db, sample, source, expected: true);
        await AssertCalendarReplayAsync(db, sample, other, expected: true);
        Assert.Equal(sample.Current, (await db.TaskJournalItems.AsNoTracking().SingleAsync()).DueAt);
    }

    [Theory]
    [InlineData("done", GoogleRequestSource)]
    [InlineData("CANCELLED", YandexRequestSource)]
    [InlineData(" Done ", YandexRequestSource)]
    public async Task CalendarRequest_ClosedTaskCannotStartOrReuseRequest(string status, string source)
    {
        await using var db = await CreateContextAsync();
        var sample = await SeedCalendarRequestAsync(db);
        await db.TaskJournalItems.ExecuteUpdateAsync(set => set.SetProperty(task => task.Status, status));
        await AssertCalendarReplayAsync(db, sample, source, expected: false);
        Assert.Empty(await db.TaskJournalDeadlineChangeRequests.ToListAsync());
        Assert.Empty(await db.TaskJournalComments.ToListAsync());

        await db.TaskJournalItems.ExecuteUpdateAsync(set => set.SetProperty(task => task.Status, "new"));
        Assert.True(await QueueCalendarMoveAsync(db, sample, GoogleRequestSource));
        await db.TaskJournalItems.ExecuteUpdateAsync(set => set.SetProperty(task => task.Status, status));
        await AssertCalendarReplayAsync(db, sample, source, expected: false);
    }

    [Theory]
    [InlineData("current")]
    [InlineData("proposed")]
    [InlineData("otherExecutor")]
    [InlineData("missingComment")]
    [InlineData("missingMarker")]
    [InlineData("falseMarker")]
    public async Task CalendarRequest_RequiresSameExecutorBothExactDatesAndIndependentReview(string mismatch)
    {
        await using var db = await CreateContextAsync();
        var sample = await SeedCalendarRequestAsync(db);
        Assert.True(await QueueCalendarMoveAsync(db, sample, GoogleRequestSource));
        switch (mismatch)
        {
            case "current":
                await db.TaskJournalItems.ExecuteUpdateAsync(set => set.SetProperty(task => task.DueAt, sample.Current.AddMilliseconds(1)));
                break;
            case "proposed":
                sample = sample with { Proposed = sample.Proposed.AddMilliseconds(1) };
                break;
            case "otherExecutor":
                var other = await CreateTaskUserAsync(db, "calendar-second@example.test", "Второй исполнитель", canEdit: false);
                db.TaskJournalParticipants.Add(new TaskJournalParticipant
                {
                    TaskJournalItemId = sample.TaskId,
                    Role = "assignee",
                    UserId = other.Id,
                    DisplayName = other.FullName,
                });
                await db.SaveChangesAsync();
                sample = sample with { Executor = other };
                break;
            case "missingComment":
                await db.TaskJournalDeadlineChangeRequests.ExecuteUpdateAsync(set => set.SetProperty(row => row.CreatedCommentId, (int?)null));
                break;
            case "missingMarker":
            case "falseMarker":
                var metadata = mismatch == "missingMarker"
                    ? """{"type":"deadlineChangeRequest"}"""
                    : """{"type":"deadlineChangeRequest","requiresIndependentReviewer":false}""";
                await db.TaskJournalComments.ExecuteUpdateAsync(set => set.SetProperty(row => row.MetadataJson, metadata));
                break;
        }

        await AssertCalendarReplayAsync(db, sample, YandexRequestSource, expected: false);
    }

    [Theory]
    [InlineData("executorView")]
    [InlineData("executorApproval")]
    [InlineData("reviewerView")]
    [InlineData("reviewerApproval")]
    [InlineData("reviewerAssigned")]
    public async Task CalendarRequest_RechecksLiveAccessAndIndependentReviewerOnReplay(string revoke)
    {
        await using var db = await CreateContextAsync();
        var sample = await SeedCalendarRequestAsync(db);
        Assert.True(await QueueCalendarMoveAsync(db, sample, YandexRequestSource));
        var user = revoke.StartsWith("executor", StringComparison.Ordinal) ? sample.Executor : sample.Author;
        if (revoke == "reviewerAssigned")
        {
            db.TaskJournalParticipants.Add(new TaskJournalParticipant
            {
                TaskJournalItemId = sample.TaskId,
                Role = "assignee",
                UserId = user.Id,
                DisplayName = user.FullName,
            });
            await db.SaveChangesAsync();
        }
        else if (revoke.EndsWith("Approval", StringComparison.Ordinal))
        {
            await db.Users.Where(row => row.Id == user.Id).ExecuteUpdateAsync(set => set.SetProperty(row => row.IsApproved, false));
        }
        else
        {
            await db.RolePermissions.Where(row => row.RoleId == user.RoleId && row.Section == RolePermissionCatalog.Tasks)
                .ExecuteUpdateAsync(set => set.SetProperty(row => row.CanView, false));
        }

        await AssertCalendarReplayAsync(db, sample, GoogleRequestSource, expected: false);
    }

    [Fact]
    public async Task CalendarRequest_AllowsReplayAfterReroutingToIndependentFallback()
    {
        await using var db = await CreateContextAsync();
        var fallback = await CreateAdminUserAsync(db, "calendar-fallback@example.test", "Руководитель");
        var sample = await SeedCalendarRequestAsync(db, fallback.Id);
        Assert.True(await QueueCalendarMoveAsync(db, sample, GoogleRequestSource));
        var first = await db.TaskJournalDeadlineChangeRequests.AsNoTracking().SingleAsync();
        Assert.Equal(sample.Author.Id, first.ReviewerUserId);
        await db.Users.Where(row => row.Id == sample.Author.Id).ExecuteUpdateAsync(set => set.SetProperty(row => row.IsActive, false));

        var dispatch = new TaskDeadlineReviewerDispatchProcessor(db, new RecordingNotificationService());
        await dispatch.RefreshRoutesAsync(0, default);
        var rerouted = await db.TaskJournalDeadlineChangeRequests.AsNoTracking().SingleAsync();
        Assert.Equal(first.Id, rerouted.Id);
        Assert.Equal(fallback.Id, rerouted.ReviewerUserId);
        await AssertCalendarReplayAsync(db, sample, YandexRequestSource, expected: true);
    }

    private sealed record CalendarRequestSample(int TaskId, User Executor, User Author, DateTime Current, DateTime Proposed);

    private static async Task<CalendarRequestSample> SeedCalendarRequestAsync(PaymentContext db, int? fallbackId = null)
    {
        var executor = await CreateTaskUserAsync(db, "calendar-executor@example.test", "Исполнитель", canEdit: false);
        var author = await CreateTaskUserAsync(db, "calendar-author@example.test", "Постановщик", canEdit: true);
        await EnableDirectDeadlinePolicyAsync(db, fallbackId ?? author.Id);
        var current = new DateTime(2027, 3, 12, 9, 0, 0, DateTimeKind.Utc);
        var task = await CreateTaskAsync(db, author.Id, null, executor.Id, dueAt: current);
        return new(task.Id, executor, author, current, current.AddHours(2));
    }

    private static async Task<bool> QueueCalendarMoveAsync(PaymentContext db, CalendarRequestSample sample, string source)
    {
        db.ChangeTracker.Clear();
        await using var lease = await TaskDeadlineRequestLease.TryAcquireAsync(db, sample.Executor.Id, sample.TaskId, default);
        Assert.NotNull(lease);
        var task = await db.TaskJournalItems.Include(row => row.Participants).SingleAsync(row => row.Id == sample.TaskId);
        var policy = await TaskDeadlinePolicy.ReadAsync(db, default);
        var result = await policy.QueueCalendarRequestAsync(db, task, sample.Executor.Id, sample.Proposed, source, default);
        await db.SaveChangesAsync();
        await lease.CommitAsync(default);
        return result;
    }

    private static async Task AssertCalendarReplayAsync(PaymentContext db, CalendarRequestSample sample, string source, bool expected)
    {
        var original = await db.TaskJournalItems.AsNoTracking().SingleAsync();
        var requests = await db.TaskJournalDeadlineChangeRequests.AsNoTracking().ToArrayAsync();
        var comments = await db.TaskJournalComments.AsNoTracking().ToArrayAsync();

        Assert.Equal(expected, await QueueCalendarMoveAsync(db, sample, source));

        var current = await db.TaskJournalItems.AsNoTracking().SingleAsync();
        Assert.Equal(original.DueAt, current.DueAt);
        Assert.Equal(original.UpdatedAt, current.UpdatedAt);
        Assert.Equivalent(requests, await db.TaskJournalDeadlineChangeRequests.AsNoTracking().ToArrayAsync(), strict: true);
        Assert.Equivalent(comments, await db.TaskJournalComments.AsNoTracking().ToArrayAsync(), strict: true);
    }
}
