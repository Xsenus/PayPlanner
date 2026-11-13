using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services.Notifications;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed partial class MaxOutboxServiceTests
{
    [Theory]
    [InlineData("timeout", true)]
    [InlineData("connection-reset", true)]
    [InlineData("invalid-response", true)]
    [InlineData("provider-error", true)]
    [InlineData("service-unavailable", true)]
    [InlineData("rate-limited", false)]
    public async Task TaskNotificationRetriesOnlyWhenMaxExplicitlyRejectsTheRequest(string failure, bool ambiguous)
    {
        await using var fixture = await Fixture.CreateAsync();
        var task = await AddMaxTaskAsync(fixture);
        var message = await fixture.Outbox.QueueAsync(TaskRequest(fixture, task), CancellationToken.None);
        IMaxApiClient failedApi = failure switch
        {
            "timeout" => new TimeoutApiClient(),
            "connection-reset" => new RecordingApiClient(afterRequest: _ => Task.FromException(new HttpRequestException())),
            _ => new RecordingApiClient(true, failure),
        };
        Assert.Equal(1, await fixture.Processor(failedApi, TaskFrontend).ProcessBatchAsync(CancellationToken.None));
        var stored = await fixture.Db.MaxOutboxMessages.AsNoTracking().SingleAsync(item => item.Id == message.Id);
        Assert.Equal(MaxOutboxStatuses.Failed, stored.Status);
        Assert.Equal(ambiguous ? "delivery-outcome-unknown" : failure, stored.LastErrorCode);
        Assert.Null(stored.SentAt);
        if (ambiguous)
            await Assert.ThrowsAsync<InvalidOperationException>(() => fixture.Outbox.RetryAsync(
                message.PublicId, fixture.UserId, "Администратор", CancellationToken.None));

        fixture.MoveTimeTo(fixture.Now.AddMinutes(2));
        var api = new RecordingApiClient();
        Assert.Equal(ambiguous ? 0 : 1, await fixture.Processor(api, TaskFrontend).ProcessBatchAsync(CancellationToken.None));
        Assert.Equal(ambiguous ? MaxOutboxStatuses.Failed : MaxOutboxStatuses.Sent, message.Status);
        Assert.Equal(ambiguous ? 0 : 1, api.Messages.Count);
    }

    [Theory]
    [InlineData("task-delivery-not-started", true)]
    [InlineData("delivery-outcome-unknown", false)]
    [InlineData(null, false)]
    public async Task TaskNotificationRecoversOnlyAnUnstartedRequest(string? error, bool shouldSend)
    {
        await using var fixture = await Fixture.CreateAsync();
        var task = await AddMaxTaskAsync(fixture);
        var message = await fixture.Outbox.QueueAsync(TaskRequest(fixture, task), CancellationToken.None);
        message.Status = MaxOutboxStatuses.Processing;
        message.LastErrorCode = error;
        message.AttemptCount = 1;
        message.UpdatedAt = fixture.Now.AddMinutes(-6);
        await fixture.Db.SaveChangesAsync();
        var api = new RecordingApiClient();

        Assert.Equal(1, await fixture.Processor(api, TaskFrontend).ProcessBatchAsync(CancellationToken.None));
        Assert.Equal(shouldSend ? MaxOutboxStatuses.Sent : MaxOutboxStatuses.Failed, message.Status);
        Assert.Equal(shouldSend ? null : "delivery-outcome-unknown", message.LastErrorCode);
        Assert.Equal(shouldSend ? 1 : message.MaxAttempts, message.AttemptCount);
        Assert.Equal(shouldSend ? 1 : 0, api.Messages.Count);
    }

    [Fact]
    public async Task TaskNotificationRecoveryAfterShutdownSkipsStartedRequestAndSendsTheRest()
    {
        await using var fixture = await Fixture.CreateAsync();
        var task = await AddMaxTaskAsync(fixture);
        var first = await fixture.Outbox.QueueAsync(TaskRequest(fixture, task), CancellationToken.None);
        var next = await fixture.Outbox.QueueAsync(TaskRequest(fixture, task) with { EventKey = "task:next" }, CancellationToken.None);
        using var stopping = new CancellationTokenSource();
        var interrupted = new RecordingApiClient(afterRequest: async ct =>
        {
            var stored = await fixture.Db.MaxOutboxMessages.AsNoTracking().SingleAsync(item => item.Id == first.Id, ct);
            Assert.Equal("delivery-outcome-unknown", stored.LastErrorCode);
            stopping.Cancel();
            ct.ThrowIfCancellationRequested();
        });
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() =>
            fixture.Processor(interrupted, TaskFrontend).ProcessBatchAsync(stopping.Token));
        Assert.Single(interrupted.Messages);

        fixture.Db.ChangeTracker.Clear();
        fixture.MoveTimeTo(fixture.Now.AddMinutes(6));
        var api = new RecordingApiClient();
        Assert.Equal(2, await fixture.Processor(api, TaskFrontend).ProcessBatchAsync(CancellationToken.None));
        Assert.Single(api.Messages);
        var storedFirst = await fixture.Db.MaxOutboxMessages.AsNoTracking().SingleAsync(item => item.Id == first.Id);
        var storedNext = await fixture.Db.MaxOutboxMessages.AsNoTracking().SingleAsync(item => item.Id == next.Id);
        Assert.Equal(MaxOutboxStatuses.Failed, storedFirst.Status);
        Assert.Equal("delivery-outcome-unknown", storedFirst.LastErrorCode);
        Assert.Equal(MaxOutboxStatuses.Sent, storedNext.Status);
        Assert.Equal(1, storedNext.AttemptCount);
    }

    [Fact]
    public async Task LegacyTaskTimeoutReservesQuotaAndCannotBeRetriedManually()
    {
        await using var fixture = await Fixture.CreateAsync();
        var task = await AddMaxTaskAsync(fixture);
        var interrupted = await fixture.Outbox.QueueAsync(TaskRequest(fixture, task), CancellationToken.None);
        interrupted.Status = MaxOutboxStatuses.Failed;
        interrupted.AttemptCount = 1;
        interrupted.LastErrorCode = "provider-timeout";
        var pending = await fixture.Outbox.QueueAsync(fixture.Request() with { EventKey = "recovery:older-task-backlog" }, CancellationToken.None);
        pending.NextAttemptAt = fixture.Now.AddDays(-1);
        await fixture.Db.SaveChangesAsync();
        await fixture.ConfigureLimitsAsync(quietHoursEnabled: false, dailyLimit: 1);
        var api = new RecordingApiClient();

        await Assert.ThrowsAsync<InvalidOperationException>(() => fixture.Outbox.RetryAsync(
            interrupted.PublicId, fixture.UserId, "Администратор", CancellationToken.None));
        Assert.Equal(2, await fixture.Processor(api, TaskFrontend).ProcessBatchAsync(CancellationToken.None));
        Assert.Equal("delivery-outcome-unknown", interrupted.LastErrorCode);
        Assert.Equal(MaxOutboxStatuses.Queued, pending.Status);
        Assert.Empty(api.Messages);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ExpiredFinalAttemptReservesOnlyRecoveryDayWithoutResending(bool previousDay)
    {
        await using var fixture = await Fixture.CreateAsync();
        await fixture.ConfigureLimitsAsync(quietHoursEnabled: false, dailyLimit: 1);
        var interrupted = await fixture.Outbox.QueueAsync(fixture.Request(), CancellationToken.None);
        interrupted.Status = MaxOutboxStatuses.Processing;
        interrupted.AttemptCount = interrupted.MaxAttempts;
        interrupted.UpdatedAt = fixture.Now.AddMinutes(-6).AddDays(previousDay ? -1 : 0);
        interrupted.NextAttemptAt = interrupted.UpdatedAt;
        await fixture.Db.SaveChangesAsync();
        var api = new RecordingApiClient();

        Assert.Equal(1, await fixture.Processor(api).ProcessBatchAsync(CancellationToken.None));
        Assert.Equal(MaxOutboxStatuses.Failed, interrupted.Status);
        Assert.Equal("delivery-outcome-unknown", interrupted.LastErrorCode);
        Assert.Equal(interrupted.MaxAttempts, interrupted.AttemptCount);
        Assert.Null(interrupted.SentAt);
        Assert.Null(interrupted.ProviderMessageId);
        Assert.Empty(api.Messages);
        await Assert.ThrowsAsync<InvalidOperationException>(() => fixture.Outbox.RetryAsync(
            interrupted.PublicId, fixture.UserId, "Администратор", CancellationToken.None));

        var nextDay = new DateTime(2026, 7, 31, 17, 0, 0, DateTimeKind.Utc);
        var pending = await fixture.Outbox.QueueAsync(
            fixture.Request() with { EventKey = "recovery:next" }, CancellationToken.None);
        Assert.Equal(nextDay, pending.NextAttemptAt);
        // Имитируем уже накопленную запись, которую нужно повторно проверить в worker.
        pending.NextAttemptAt = fixture.Now;
        await fixture.Db.SaveChangesAsync();
        Assert.Equal(1, await fixture.Processor(api).ProcessBatchAsync(CancellationToken.None));
        Assert.Equal(nextDay, pending.NextAttemptAt);
        Assert.Equal(0, pending.AttemptCount);
        Assert.Empty(api.Messages);

        fixture.MoveTimeTo(new DateTimeOffset(nextDay));
        Assert.Equal(1, await fixture.Processor(api).ProcessBatchAsync(CancellationToken.None));
        Assert.Equal(MaxOutboxStatuses.Sent, pending.Status);
        Assert.Single(api.Messages);
        Assert.Equal(0, await fixture.Processor(api).ProcessBatchAsync(CancellationToken.None));
        Assert.Equal(MaxOutboxStatuses.Failed, interrupted.Status);
        Assert.Equal("delivery-outcome-unknown", interrupted.LastErrorCode);
        Assert.Equal(2, await fixture.Db.MaxOutboxMessages.CountAsync());
    }

    [Fact]
    public async Task ExpiredFinalAttemptReservesQuotaBeforeOlderQueuedItemInSameBatch()
    {
        await using var fixture = await Fixture.CreateAsync();
        var interrupted = await fixture.Outbox.QueueAsync(fixture.Request(), CancellationToken.None);
        var pending = await fixture.Outbox.QueueAsync(
            fixture.Request() with { EventKey = "recovery:older-backlog" }, CancellationToken.None);
        interrupted.Status = MaxOutboxStatuses.Processing;
        interrupted.AttemptCount = interrupted.MaxAttempts;
        interrupted.UpdatedAt = fixture.Now.AddMinutes(-6);
        interrupted.NextAttemptAt = interrupted.UpdatedAt;
        pending.NextAttemptAt = fixture.Now.AddDays(-1);
        await fixture.Db.SaveChangesAsync();
        await fixture.ConfigureLimitsAsync(quietHoursEnabled: false, dailyLimit: 1);
        var api = new RecordingApiClient();

        Assert.Equal(2, await fixture.Processor(api).ProcessBatchAsync(CancellationToken.None));

        Assert.Empty(api.Messages);
        Assert.Equal(MaxOutboxStatuses.Failed, interrupted.Status);
        Assert.Equal("delivery-outcome-unknown", interrupted.LastErrorCode);
        Assert.Equal(MaxOutboxStatuses.Queued, pending.Status);
        Assert.Equal(new DateTime(2026, 7, 31, 17, 0, 0, DateTimeKind.Utc), pending.NextAttemptAt);
        Assert.Equal(0, pending.AttemptCount);
    }

    [Fact]
    public async Task FreshFinalAttemptStillReservesQuotaAcrossLocalMidnight()
    {
        await using var fixture = await Fixture.CreateAsync();
        await fixture.ConfigureLimitsAsync(quietHoursEnabled: false, dailyLimit: 1);
        var inFlight = await fixture.Outbox.QueueAsync(fixture.Request(), CancellationToken.None);
        inFlight.Status = MaxOutboxStatuses.Processing;
        inFlight.AttemptCount = inFlight.MaxAttempts;
        inFlight.UpdatedAt = new DateTime(2026, 7, 31, 16, 59, 0, DateTimeKind.Utc);
        await fixture.Db.SaveChangesAsync();
        fixture.MoveTimeTo(new DateTimeOffset(2026, 7, 31, 17, 1, 0, TimeSpan.Zero));

        var pending = await fixture.Outbox.QueueAsync(
            fixture.Request() with { EventKey = "midnight:final-in-flight" }, CancellationToken.None);
        var nextDay = new DateTime(2026, 8, 1, 17, 0, 0, DateTimeKind.Utc);
        Assert.Equal(nextDay, pending.NextAttemptAt);
        pending.NextAttemptAt = fixture.Now;
        await fixture.Db.SaveChangesAsync();
        var api = new RecordingApiClient();

        Assert.Equal(1, await fixture.Processor(api).ProcessBatchAsync(CancellationToken.None));
        Assert.Equal(MaxOutboxStatuses.Processing, inFlight.Status);
        Assert.Equal(inFlight.MaxAttempts, inFlight.AttemptCount);
        Assert.Equal(nextDay, pending.NextAttemptAt);
        Assert.Equal(0, pending.AttemptCount);
        Assert.Empty(api.Messages);
    }
}
