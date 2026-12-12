using System.Data.Common;
using System.Security.Claims;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.EntityFrameworkCore.Storage;
using Npgsql;
using PayPlanner.Api.Controllers;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services.Notifications;
using Xunit;

namespace PayPlanner.Api.Tests;

public partial class NotificationServiceTests
{
    [Fact]
    public async Task SmsAdmission_CompetingCommittedReservationConsumesLastSlot()
    {
        var directory = Directory.CreateTempSubdirectory("payplanner-sms-admission-");
        try
        {
            var connectionString = new SqliteConnectionStringBuilder
            {
                DataSource = Path.Combine(directory.FullName, "notifications.sqlite"),
                Pooling = false,
            }.ConnectionString;
            PaymentContext Open(IInterceptor[] interceptors) => new(new DbContextOptionsBuilder<PaymentContext>()
                .UseSqlite(connectionString).AddInterceptors(interceptors).Options);
            await using (var setup = Open([]))
            {
                await setup.Database.EnsureCreatedAsync();
                await setup.Database.OpenConnectionAsync();
                await using var journalMode = setup.Database.GetDbConnection().CreateCommand();
                journalMode.CommandText = "PRAGMA journal_mode=WAL";
                Assert.Equal("wal", Assert.IsType<string>(await journalMode.ExecuteScalarAsync()));
            }

            await AssertSmsAdmissionAcrossConnectionsAsync(Open, postgres: false);
        }
        finally
        {
            directory.Delete(recursive: true);
        }
    }

    [Theory]
    [InlineData(false, false)]
    [InlineData(false, true)]
    [InlineData(true, false)]
    [InlineData(true, true)]
    public async Task TaskDeleteSms_OnlyUsesProviderAfterDeletionCommit(bool bulk, bool rejectCommit)
    {
        await using var connection = new SqliteConnection("Data Source=:memory:");
        await connection.OpenAsync();
        var commitFault = new TaskDeletionCommitFault();
        var options = new DbContextOptionsBuilder<PaymentContext>()
            .UseSqlite(connection).AddInterceptors(commitFault).Options;
        await using var db = new PaymentContext(options);
        await db.Database.EnsureCreatedAsync();
        var author = await CreateUserAsync(db, "sms-delete-author@example.test");
        (await db.Roles.SingleAsync(role => role.Id == author.RoleId)).Name = "admin";
        await db.SaveChangesAsync();
        var assignee = await CreateUserAsync(db, "sms-delete-assignee@example.test", phoneNumber: "+79993330044");
        db.UserSettings.Add(new UserSetting
        {
            UserId = assignee.Id,
            Key = UserNotificationPreferenceSettings.SettingKey,
            Value = UserNotificationPreferenceSettings.Serialize(UserNotificationPreferenceSettings.Empty),
        });
        var task = new TaskJournalItem
        {
            ObjectName = "Внутренняя задача",
            Title = "Тестовая задача",
            AuthorUserId = author.Id,
            AuthorName = author.FullName,
            AssigneeUserId = assignee.Id,
            AssigneeName = assignee.FullName,
            DueAt = DateTime.UtcNow.AddHours(1),
            Status = "new",
            ChannelsJson = "[\"sms\"]",
            RemindersJson = "[]",
        };
        db.TaskJournalItems.Add(task);
        await db.SaveChangesAsync();

        var sms = new RecordingSmsNotificationService
        {
            BeforeSendAsync = async cancellationToken =>
            {
                Assert.Null(db.Database.CurrentTransaction);
                Assert.False(await db.TaskJournalItems.AsNoTracking().AnyAsync(row => row.Id == task.Id, cancellationToken));
            },
        };
        var service = CreateService(db, new RecordingEmailService(), new RecordingTelegramService(), smsNotificationService: sms);
        var controller = new TasksController(db, service)
        {
            ControllerContext = new ControllerContext
            {
                HttpContext = new DefaultHttpContext
                {
                    User = new ClaimsPrincipal(new ClaimsIdentity(
                        [new Claim(ClaimTypes.NameIdentifier, author.Id.ToString())], "TestAuth")),
                },
            },
        };
        async Task<IActionResult?> DeleteAsync() => bulk
            ? (await controller.BulkDeleteTasks(new() { Ids = [task.Id] }, CancellationToken.None)).Result
            : await controller.DeleteTask(task.Id, CancellationToken.None);

        if (rejectCommit)
        {
            commitFault.Enabled = true;
            await Assert.ThrowsAsync<IOException>(DeleteAsync);
            Assert.True(await db.TaskJournalItems.AsNoTracking().AnyAsync(row => row.Id == task.Id));
            Assert.Empty(sms.Messages);
            Assert.False(await db.NotificationDeliveries.AnyAsync());
            return;
        }

        var result = await DeleteAsync();
        if (bulk)
            Assert.IsType<OkObjectResult>(result);
        else
            Assert.IsType<NoContentResult>(result);
        Assert.Single(sms.Messages);
        Assert.Equal(NotificationDeliveryStatus.Sent, (await db.NotificationDeliveries.SingleAsync()).Status);
    }

    private sealed class TaskDeletionCommitFault : DbTransactionInterceptor
    {
        internal bool Enabled { get; set; }

        public override ValueTask<InterceptionResult> TransactionCommittingAsync(
            DbTransaction transaction, TransactionEventData eventData, InterceptionResult result,
            CancellationToken cancellationToken = default)
        {
            if (Enabled) throw new IOException("Synthetic task delete commit failure.");
            return ValueTask.FromResult(result);
        }
    }

    internal static async Task AssertSmsAdmissionAcrossConnectionsAsync(
        Func<IInterceptor[], PaymentContext> open, bool postgres)
    {
        const string eventKey = "sms:test:cross-connection-admission";
        const string address = "+79993330044";
        const string advisorySql = "SELECT pg_advisory_xact_lock(831036)";
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(20));
        var token = timeout.Token;
        await using var competing = open([]);
        await using var competingTransaction = await competing.Database.BeginTransactionAsync(token);
        if (postgres)
        {
            await competing.Database.ExecuteSqlRawAsync(advisorySql, token);
        }

        // This independent writer models another app process. It cannot share a CLR semaphore.
        var existing = await CreateSmsDeliveryAsync(competing, address, NotificationDeliveryStatus.Pending, DateTime.UtcNow);
        var boundary = new SmsAdmissionBoundary(advisorySql);
        await using var db = open([boundary, boundary.SqliteAdmission]);
        var sms = new RecordingSmsNotificationService();
        sms.Settings.DailyLimit = 1;
        var service = CreateService(db, new RecordingEmailService(), new RecordingTelegramService(), smsNotificationService: sms);
        var recipient = new NotificationRecipient(null, "Synthetic recipient", null, null, address);
        var message = new NotificationMessage("SMS", "Synthetic admission test");
        var attempt = Task.Run(() => service.SendAsync(recipient, message, [NotificationChannels.Sms], eventKey, token), token);
        try
        {
            var reached = await boundary.Reached.Task.WaitAsync(token);
            if (reached is int postgresProcessId)
            {
                await using var waitQuery = competing.Database.GetDbConnection().CreateCommand();
                waitQuery.Transaction = competingTransaction.GetDbTransaction();
                waitQuery.CommandText = "SELECT EXISTS (SELECT 1 FROM pg_locks WHERE pid = @pid AND locktype = 'advisory' AND NOT granted)";
                var pid = waitQuery.CreateParameter();
                pid.ParameterName = "pid";
                pid.Value = postgresProcessId;
                waitQuery.Parameters.Add(pid);
                while (!Equals(await waitQuery.ExecuteScalarAsync(token), true))
                {
                    await Task.Delay(TimeSpan.FromMilliseconds(20), token);
                }
            }

            await competingTransaction.CommitAsync(token);
        }
        catch
        {
            timeout.Cancel();
            boundary.Resume.TrySetResult();
            await competingTransaction.DisposeAsync();
            try { await attempt; }
            catch (Exception) { /* Preserve the original failure at the controlled boundary. */ }
            throw;
        }

        boundary.Resume.TrySetResult();
        Assert.Empty(await attempt.WaitAsync(token));
        Assert.Empty(sms.Messages);
        Assert.Equal(existing.Id, Assert.Single(await db.NotificationDeliveries.AsNoTracking().ToListAsync(token)).Id);

        sms.Settings.DailyLimit = 2;
        sms.BeforeSendAsync = async cancellationToken =>
        {
            await using var observer = open([]);
            var reservation = await observer.NotificationDeliveries.AsNoTracking()
                .SingleAsync(row => row.EventKey == eventKey, cancellationToken);
            Assert.Equal(NotificationDeliveryStatus.Pending, reservation.Status);
        };
        var admitted = await service.SendAsync(recipient, message, [NotificationChannels.Sms], eventKey, token);
        Assert.Equal(NotificationDeliveryStatus.Sent, Assert.Single(admitted).Status);
        Assert.Single(sms.Messages);
    }

    private sealed class SmsAdmissionBoundary(string advisorySql) : DbCommandInterceptor
    {
        internal TaskCompletionSource<int?> Reached { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        internal TaskCompletionSource Resume { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        internal DbTransactionInterceptor SqliteAdmission => new SqliteTransactionBoundary(this);

        public override ValueTask<InterceptionResult<int>> NonQueryExecutingAsync(
            DbCommand command, CommandEventData eventData, InterceptionResult<int> result,
            CancellationToken cancellationToken = default)
        {
            if (command.CommandText == advisorySql && command.Connection is NpgsqlConnection connection)
                Reached.TrySetResult(connection.ProcessID);
            return ValueTask.FromResult(result);
        }

        public override async ValueTask<DbDataReader> ReaderExecutedAsync(
            DbCommand command, CommandExecutedEventData eventData, DbDataReader result,
            CancellationToken cancellationToken = default)
        {
            if (command.Transaction is null
                && command.CommandText.Contains("\"NotificationDeliveries\"", StringComparison.Ordinal)
                && command.CommandText.Contains("GROUP BY", StringComparison.Ordinal))
            {
                // With a process-local semaphore the aggregate has already taken its stale snapshot.
                _ = result.HasRows;
                await ReachAsync(cancellationToken);
            }

            return result;
        }

        private async Task ReachAsync(CancellationToken cancellationToken)
        {
            if (Reached.TrySetResult(null)) await Resume.Task.WaitAsync(cancellationToken);
        }

        private sealed class SqliteTransactionBoundary(SmsAdmissionBoundary owner) : DbTransactionInterceptor
        {
            public override async ValueTask<InterceptionResult<DbTransaction>> TransactionStartingAsync(
                DbConnection connection, TransactionStartingEventData eventData, InterceptionResult<DbTransaction> result,
                CancellationToken cancellationToken = default)
            {
                if (connection is SqliteConnection)
                    await owner.ReachAsync(cancellationToken);
                return result;
            }
        }
    }
}

public sealed class NotificationServiceSmsAdmissionPostgresTests(PostgreSqlModelTemplate template)
    : IClassFixture<PostgreSqlModelTemplate>
{
    [Fact]
    public async Task SmsAdmission_CompetingCommittedReservationConsumesLastSlot()
    {
        await using var database = await template.CreateDatabaseAsync();
        await NotificationServiceTests.AssertSmsAdmissionAcrossConnectionsAsync(
            interceptors => new PostgreSqlPaymentContext(new DbContextOptionsBuilder<PostgreSqlPaymentContext>()
                .UseNpgsql(database.ConnectionString).AddInterceptors(interceptors).Options), postgres: true);
    }
}
