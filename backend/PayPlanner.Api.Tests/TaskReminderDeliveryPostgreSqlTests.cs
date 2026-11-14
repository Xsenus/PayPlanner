using System.Data.Common;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Npgsql;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services.Notifications;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed class TaskReminderDeliveryPostgreSqlTests(PostgreSqlMigratedTemplate databases)
    : IClassFixture<PostgreSqlMigratedTemplate>
{
    [Fact]
    public async Task SchedulerWaitsForConcurrentRetryReservationAndSendsOnlyOnce()
    {
        await using var lease = await databases.CreateDatabaseAsync("pp_task_reminder_race_");
        var race = new ReminderReservationRace();
        var options = new DbContextOptionsBuilder<PostgreSqlPaymentContext>().UseNpgsql(lease.ConnectionString)
            .AddInterceptors(race).Options;
        await using var retryDb = new PostgreSqlPaymentContext(options, useObjectAuditModel: false);
        await using var schedulerDb = new PostgreSqlPaymentContext(options, useObjectAuditModel: false);
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(30));
        var ct = timeout.Token;
        var user = new User
        {
            Email = "reminder-race@example.test",
            FullName = "Исполнитель",
            PasswordHash = "hash",
            Role = new Role { Name = "reminder-race", Description = "Тест" },
            IsActive = true,
            IsApproved = true,
        };
        retryDb.Users.Add(user);
        await retryDb.SaveChangesAsync(ct);
        var now = new DateTime(2026, 6, 4, 17, 30, 0, DateTimeKind.Utc);
        var task = new TaskJournalItem
        {
            ObjectName = "Дело",
            Title = "Напоминание",
            AssigneeUserId = user.Id,
            DueAt = now,
            Status = "new",
            RemindersJson = """["atDue"]""",
            ChannelsJson = """["email"]""",
        };
        retryDb.TaskJournalItems.Add(task);
        await retryDb.SaveChangesAsync(ct);
        var original = new NotificationDelivery
        {
            EventKey = FormattableString.Invariant($"task:{task.Id}:reminder:atDue:{now:yyyyMMddHHmmss}"),
            Channel = NotificationChannels.Email,
            RecipientUserId = user.Id,
            RecipientAddress = user.Email,
            Subject = "Напоминание",
            Status = NotificationDeliveryStatus.Failed,
        };
        retryDb.NotificationDeliveries.Add(original);
        await retryDb.SaveChangesAsync(ct);

        var retryEmail = new NotificationServiceTests.RecordingEmailService();
        var schedulerEmail = new NotificationServiceTests.RecordingEmailService();
        var configuration = new Dictionary<string, string?>
        {
            ["Email:Enabled"] = "true",
            ["Email:SmtpHost"] = "smtp.example.test",
            ["Email:SmtpUsername"] = "robot@example.test",
            ["Email:SmtpPassword"] = "test",
            ["Email:FromEmail"] = "robot@example.test",
        };
        var clock = new FixedTimeProvider(now);
        var retryService = NotificationServiceTests.CreateService(retryDb, retryEmail,
            new NotificationServiceTests.RecordingTelegramService(), timeProvider: clock, configurationValues: configuration);
        var schedulerService = NotificationServiceTests.CreateService(schedulerDb, schedulerEmail,
            new NotificationServiceTests.RecordingTelegramService(), timeProvider: clock, configurationValues: configuration);
        await retryDb.Database.OpenConnectionAsync(ct);
        await schedulerDb.Database.OpenConnectionAsync(ct);
        var retryPid = ((NpgsqlConnection)retryDb.Database.GetDbConnection()).ProcessID;
        var schedulerPid = ((NpgsqlConnection)schedulerDb.Database.GetDbConnection()).ProcessID;
        var retry = retryService.RetryDeliveryAsync(original.Id, ct);
        Task<IReadOnlyList<NotificationDelivery>>? scheduled = null;
        try
        {
            await race.FirstLockAcquired.Task.WaitAsync(ct);
            scheduled = schedulerService.NotifyTaskReminderAsync(task, "atDue", now, ct);
            await using var observer = new NpgsqlConnection(lease.ConnectionString);
            await observer.OpenAsync(ct);
            await using var query = new NpgsqlCommand("SELECT @blocker = ANY(pg_blocking_pids(@waiter))", observer);
            query.Parameters.AddWithValue("blocker", retryPid);
            query.Parameters.AddWithValue("waiter", schedulerPid);
            while (await query.ExecuteScalarAsync(ct) is not true)
            {
                Assert.False(scheduled.IsCompleted, "Планировщик завершился, не дождавшись блокировки отправки.");
                await Task.Delay(10, ct);
            }
        }
        finally
        {
            race.ReleaseFirst.TrySetResult();
            if (scheduled is null)
                await retry;
            else
                await Task.WhenAll(retry, scheduled);
        }

        Assert.Equal(NotificationDeliveryStatus.Sent, Assert.Single(await retry).Status);
        Assert.NotNull(scheduled);
        Assert.Empty(await scheduled);
        Assert.Single(retryEmail.Messages);
        Assert.Empty(schedulerEmail.Messages);
        var statuses = await schedulerDb.NotificationDeliveries.OrderBy(delivery => delivery.Id)
            .Select(delivery => delivery.Status).ToArrayAsync(ct);
        Assert.Equal(new[] { NotificationDeliveryStatus.Failed, NotificationDeliveryStatus.Sent }, statuses);
    }

    private sealed class ReminderReservationRace : DbCommandInterceptor
    {
        private int acquired;
        public TaskCompletionSource FirstLockAcquired { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public TaskCompletionSource ReleaseFirst { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public override async ValueTask<int> NonQueryExecutedAsync(DbCommand command, CommandExecutedEventData eventData,
            int result, CancellationToken cancellationToken = default)
        {
            if (command.CommandText.Contains("pg_advisory_xact_lock(831038", StringComparison.Ordinal)
                && Interlocked.Increment(ref acquired) == 1)
            {
                FirstLockAcquired.SetResult();
                await ReleaseFirst.Task.WaitAsync(cancellationToken);
            }
            return result;
        }
    }

    private sealed class FixedTimeProvider(DateTimeOffset now) : TimeProvider
    {
        public override DateTimeOffset GetUtcNow() => now;
    }
}
