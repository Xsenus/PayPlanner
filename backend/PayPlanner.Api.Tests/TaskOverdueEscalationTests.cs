using System.Collections.Concurrent;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.Logging.Abstractions;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Notifications;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed class TaskOverdueEscalationTests
{
    [Fact]
    public async Task FirstAndRepeatAreEligibleAtExactBoundariesAndStopAfterTwoRounds()
    {
        await using var fixture = await Fixture.CreateAsync();
        fixture.Clock.Now = fixture.DueAt.AddHours(24).AddTicks(-1);
        await fixture.ProcessAsync();
        Assert.Empty(await fixture.InboxAsync());

        fixture.Clock.Now = fixture.DueAt.AddHours(24);
        await fixture.ProcessAsync();
        Assert.Single(await fixture.InboxAsync());
        fixture.Clock.Now = fixture.DueAt.AddHours(48).AddTicks(-1);
        await fixture.ProcessAsync();
        Assert.Single(await fixture.InboxAsync());

        fixture.Clock.Now = fixture.DueAt.AddHours(48);
        await fixture.ProcessAsync();
        fixture.Clock.Now = fixture.DueAt.AddDays(30);
        await fixture.ProcessAsync();
        var inbox = await fixture.InboxAsync();
        Assert.Equal(["Задача просрочена", "Задача всё ещё просрочена"], inbox.Select(item => item.Title));
        Assert.All(inbox, notification =>
        {
            Assert.Equal(fixture.RecipientId, notification.RecipientUserId);
            Assert.Equal(fixture.TaskId, notification.TaskJournalItemId);
            Assert.Equal(UserNotificationTypes.TaskOverdueEscalation, notification.Type);
            Assert.Equal("task", notification.ObjectType);
            Assert.Equal(fixture.TaskId, notification.ObjectId);
        });
        Assert.Equal(2, fixture.Realtime.Published.Count);
    }

    [Fact]
    public async Task OutageDoesNotSendBothRoundsTogether()
    {
        await using var fixture = await Fixture.CreateAsync();
        fixture.Clock.Now = fixture.DueAt.AddDays(4);
        await fixture.ProcessAsync();
        await fixture.ProcessAsync();
        Assert.Single(await fixture.InboxAsync());
        fixture.Clock.Now = fixture.Clock.Now.AddHours(24);
        await fixture.ProcessAsync();
        Assert.Equal(2, (await fixture.InboxAsync()).Length);
    }

    [Theory]
    [InlineData("finish")]
    [InlineData("cancel")]
    [InlineData("delete")]
    [InlineData("move")]
    [InlineData("moveBack")]
    [InlineData("deactivate")]
    [InlineData("unapprove")]
    [InlineData("revokeRole")]
    [InlineData("revokeTask")]
    [InlineData("disable")]
    public async Task DeliveryRechecksDeadlineStatusRouteAndAccessAfterStaging(string change)
    {
        await using var fixture = await Fixture.CreateAsync();
        fixture.Clock.Now = fixture.DueAt.AddHours(24);
        await fixture.StageAsync();
        var id = await fixture.PendingAsync();
        await using (var db = fixture.Context())
        {
            var task = await db.TaskJournalItems.SingleAsync();
            var recipient = await db.Users.SingleAsync(user => user.Id == fixture.RecipientId);
            switch (change)
            {
                case "finish": task.Status = "done"; break;
                case "cancel": task.Status = "cancelled"; break;
                case "delete": db.TaskJournalItems.Remove(task); break;
                case "move": task.DueAt = fixture.Clock.Now.AddDays(1); break;
                case "moveBack":
                    task.DueAt = fixture.Clock.Now.AddDays(1);
                    await db.SaveChangesAsync();
                    task.DueAt = fixture.DueAt;
                    break;
                case "deactivate": recipient.IsActive = false; break;
                case "unapprove": recipient.IsApproved = false; break;
                case "revokeRole": (await db.RolePermissions.SingleAsync()).CanView = false; break;
                case "revokeTask": task.AssigneeUserId = fixture.ReplacementId; break;
                case "disable": (await db.SystemSettings.SingleAsync()).Value = TaskOverdueEscalation.WriteRoute(new()); break;
            }
            await db.SaveChangesAsync();
        }
        Assert.Equal(1, await fixture.DispatchAsync());
        Assert.Empty(await fixture.InboxAsync());
        await using (var db = fixture.Context())
        {
            var item = await db.TaskStatusNotificationOutboxes.IgnoreQueryFilters().SingleAsync(entry => entry.Id == id);
            Assert.NotNull(item.CompletedAt);
            Assert.Null(item.OverdueEscalationDeliveredAt);
        }
        if (change == "moveBack")
        {
            await fixture.ProcessAsync();
            Assert.Single(await fixture.InboxAsync());
        }
    }

    [Fact]
    public async Task ReplacingTheRouteSendsOnlyToCurrentRecipientAndKeepsBusinessRounds()
    {
        await using var fixture = await Fixture.CreateAsync();
        fixture.Clock.Now = fixture.DueAt.AddHours(24);
        await fixture.StageAsync();
        await fixture.SetRouteAsync(new(true, "employee", fixture.ReplacementId));
        Assert.Equal(1, await fixture.DispatchAsync());
        Assert.Empty(await fixture.InboxAsync());
        await fixture.ProcessAsync();
        Assert.Equal(fixture.ReplacementId, Assert.Single(await fixture.InboxAsync()).RecipientUserId);

        await fixture.SetRouteAsync(new(true, "employee", fixture.RecipientId));
        await fixture.ProcessAsync();
        Assert.Single(await fixture.InboxAsync());
        fixture.Clock.Now = fixture.DueAt.AddHours(48);
        await fixture.ProcessAsync();
        Assert.Equal([fixture.ReplacementId, fixture.RecipientId],
            (await fixture.InboxAsync()).Select(item => item.RecipientUserId));
    }

    [Fact]
    public async Task DepartmentUsesOneExplicitMemberAndRechecksTheDepartmentById()
    {
        await using var fixture = await Fixture.CreateAsync();
        int departmentId;
        int otherDepartmentId;
        await using (var db = fixture.Context())
        {
            var department = new DepartmentDictionaryItem { Name = "Подразделение", IsActive = true };
            var other = new DepartmentDictionaryItem { Name = "Другой отдел", IsActive = true };
            db.Departments.AddRange(department, other);
            await db.SaveChangesAsync();
            departmentId = department.Id;
            otherDepartmentId = other.Id;
            foreach (var user in await db.Users.ToListAsync())
            {
                user.DepartmentId = departmentId;
                user.Department = department.Name;
            }
            await db.SaveChangesAsync();
        }
        await fixture.SetRouteAsync(new(true, "department", fixture.RecipientId, departmentId));
        fixture.Clock.Now = fixture.DueAt.AddHours(24);
        await fixture.StageAsync();
        await using (var db = fixture.Context())
        {
            var recipient = await db.Users.SingleAsync(user => user.Id == fixture.RecipientId);
            recipient.DepartmentId = otherDepartmentId; // Legacy label still matches the former department.
            await db.SaveChangesAsync();
        }
        Assert.Equal(1, await fixture.DispatchAsync());
        await fixture.ProcessAsync();
        Assert.Empty(await fixture.InboxAsync());
        await fixture.SetRouteAsync(new(true, "department", fixture.ReplacementId, departmentId));
        await fixture.ProcessAsync();
        Assert.Equal(fixture.ReplacementId, Assert.Single(await fixture.InboxAsync()).RecipientUserId);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task StorageFailureRollsBackTheBusinessRoundAndRetryDeduplicates(bool afterWrite)
    {
        await using var fixture = await Fixture.CreateAsync();
        fixture.Clock.Now = fixture.DueAt.AddHours(24);
        await fixture.StageAsync();
        var failure = new FailInboxSave(afterWrite);
        Assert.Equal(0, await fixture.DispatchAsync(failure));
        Assert.Equal(1, failure.Failures);
        Assert.Empty(await fixture.InboxAsync());
        Assert.Empty(fixture.Realtime.Published);

        Assert.Equal(0, await fixture.DispatchAsync());
        fixture.Clock.Now = fixture.Clock.Now.AddMinutes(2);
        Assert.Equal(1, await fixture.DispatchAsync());
        Assert.Equal(0, await fixture.DispatchAsync());
        Assert.Single(await fixture.InboxAsync());
        Assert.Single(fixture.Realtime.Published);
        await using var db = fixture.Context();
        Assert.Equal(2, (await db.TaskStatusNotificationOutboxes.SingleAsync()).Attempts);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task TwoWorkersStageAndDeliverExactlyOnce(bool postgres)
    {
        await using var fixture = await Fixture.CreateAsync(postgres);
        fixture.Clock.Now = fixture.DueAt.AddHours(24);
        await Task.WhenAll(Task.Run(() => fixture.StageAsync()), Task.Run(() => fixture.StageAsync()));
        var attempts = await Task.WhenAll(Task.Run(() => fixture.DispatchAsync()), Task.Run(() => fixture.DispatchAsync()));
        Assert.Equal(1, attempts.Sum());
        Assert.Single(await fixture.InboxAsync());
        Assert.Single(fixture.Realtime.Published);
        await using var db = fixture.Context();
        Assert.Equal(1, await db.TaskStatusNotificationOutboxes.CountAsync());
    }

    [Fact]
    public async Task AnInvisiblePageDoesNotStarveTheNextVisibleOverdueTask()
    {
        await using var fixture = await Fixture.CreateAsync();
        await using (var db = fixture.Context())
        {
            db.TaskJournalItems.AddRange(Enumerable.Range(1, 50).Select(number => new TaskJournalItem
            {
                Title = $"Чужая задача {number}",
                Status = "new",
                AssigneeUserId = fixture.ReplacementId,
                DueAt = fixture.DueAt.AddHours(-number),
            }));
            await db.SaveChangesAsync();
        }
        fixture.Clock.Now = fixture.DueAt.AddHours(24);
        var cursor = await fixture.StageAsync();
        Assert.NotNull(cursor);
        Assert.Equal(0, await fixture.DispatchAsync());
        await fixture.StageAsync(cursor);
        Assert.Equal(1, await fixture.DispatchAsync());
        Assert.Equal(fixture.TaskId, Assert.Single(await fixture.InboxAsync()).TaskJournalItemId);
    }

    [Fact]
    public async Task LaterOverdueEventDoesNotRetireAnEarlierApprovalEvent()
    {
        await using var fixture = await Fixture.CreateAsync();
        await using (var db = fixture.Context())
        {
            var task = await db.TaskJournalItems.SingleAsync();
            task.Status = "onApproval";
            var approver = new TaskJournalParticipant
            {
                UserId = fixture.ReplacementId,
                Role = "approver",
                ApprovalStatus = "pending",
                DisplayName = "Согласующий"
            };
            task.Participants.Add(approver);
            db.TaskStatusNotificationOutboxes.Add(new TaskStatusNotificationOutbox
            {
                TaskJournalItem = task,
                ApprovalParticipant = approver,
                EventKey = "approval-before-overdue",
                EventType = "approval",
                ActorUserId = fixture.RecipientId
            });
            await db.SaveChangesAsync();
        }
        fixture.Clock.Now = fixture.DueAt.AddHours(24);
        await fixture.ProcessAsync();
        Assert.Equal(1, fixture.Ordinary.Approvals);
        Assert.Single(await fixture.InboxAsync());
    }

    private sealed class TestClock : TimeProvider
    {
        public DateTime Now { get; set; }
        public override DateTimeOffset GetUtcNow() => new(Now);
    }

    private sealed class RealtimeProbe : IRealtimeNotificationPublisher
    {
        public ConcurrentBag<int> Published { get; } = [];
        public Task PublishUserNotificationAsync(UserNotification notification, bool toastEnabled, CancellationToken ct)
        {
            Assert.False(toastEnabled);
            Published.Add(notification.Id);
            return Task.CompletedTask;
        }
        public Task PublishTaskJournalChangedAsync(CancellationToken ct) => Task.CompletedTask;
    }

    private sealed class OrdinaryProbe : IDurableTaskStatusNotificationService
    {
        public int Approvals { get; private set; }
        public Task<IReadOnlyList<NotificationDelivery>> NotifyApprovalForEventAsync(
            TaskJournalItem task, string actorName, int actorUserId, string eventKey, CancellationToken cancellationToken)
        {
            Approvals++;
            return Task.FromResult<IReadOnlyList<NotificationDelivery>>([]);
        }

        public Task<IReadOnlyList<NotificationDelivery>> NotifyCompletionForEventAsync(
            TaskJournalItem task, string eventKey, CancellationToken cancellationToken)
            => Task.FromResult<IReadOnlyList<NotificationDelivery>>([]);
    }

    private sealed class FailInboxSave(bool afterWrite) : SaveChangesInterceptor
    {
        private bool insertsInbox;
        public int Failures { get; private set; }
        public override ValueTask<InterceptionResult<int>> SavingChangesAsync(
            DbContextEventData eventData, InterceptionResult<int> result, CancellationToken cancellationToken = default)
        {
            insertsInbox = eventData.Context!.ChangeTracker.Entries<UserNotification>().Any(entry => entry.State == EntityState.Added);
            if (insertsInbox && !afterWrite) Fail();
            return ValueTask.FromResult(result);
        }
        public override ValueTask<int> SavedChangesAsync(
            SaveChangesCompletedEventData eventData, int result, CancellationToken cancellationToken = default)
        {
            if (insertsInbox && afterWrite) Fail();
            return ValueTask.FromResult(result);
        }
        private void Fail()
        {
            Failures++;
            throw new InvalidOperationException("Synthetic inbox storage outage.");
        }
    }

    private sealed class Fixture(SqliteConnection? connection, PostgreSqlModelTemplate? template,
        PostgreSqlModelTemplate.DatabaseLease? lease) : IAsyncDisposable
    {
        public DateTime DueAt { get; } = new(2026, 12, 1, 10, 30, 0, DateTimeKind.Utc);
        public TestClock Clock { get; } = new();
        public RealtimeProbe Realtime { get; } = new();
        public OrdinaryProbe Ordinary { get; } = new();
        public int TaskId { get; private set; }
        public int RecipientId { get; private set; }
        public int ReplacementId { get; private set; }

        public static async Task<Fixture> CreateAsync(bool postgres = false)
        {
            if (postgres)
            {
                var template = new PostgreSqlModelTemplate();
                try
                {
                    await template.InitializeAsync();
                    var lease = await template.CreateDatabaseAsync();
                    var postgresFixture = new Fixture(null, template, lease);
                    await postgresFixture.SeedAsync();
                    return postgresFixture;
                }
                catch
                {
                    await template.DisposeAsync();
                    throw;
                }
            }
            var connection = new SqliteConnection(new SqliteConnectionStringBuilder
            {
                DataSource = "payplanner_task_overdue_" + Guid.NewGuid().ToString("N"),
                Mode = SqliteOpenMode.Memory,
                Cache = SqliteCacheMode.Shared,
                Pooling = false
            }.ConnectionString);
            await connection.OpenAsync();
            var fixture = new Fixture(connection, null, null);
            await using (var db = fixture.Context())
                await db.Database.EnsureCreatedAsync();
            await fixture.SeedAsync();
            return fixture;
        }

        private async Task SeedAsync()
        {
            await using var db = Context();
            var role = new Role { Name = "worker" };
            db.RolePermissions.Add(new RolePermission { Role = role, Section = RolePermissionCatalog.Tasks, CanView = true });
            var recipient = new User
            {
                Email = "selected@example.test",
                FullName = "Сотрудник",
                Role = role,
                PasswordHash = "test",
                IsActive = true,
                IsApproved = true
            };
            var replacement = new User
            {
                Email = "configured-other@example.test",
                FullName = "Другой сотрудник",
                Role = new Role { Name = "admin" },
                PasswordHash = "test",
                IsActive = true,
                IsApproved = true
            };
            var task = new TaskJournalItem
            {
                Title = "Изолированная задача",
                Status = "new",
                AssigneeUser = recipient,
                AuthorUser = replacement,
                DueAt = DueAt
            };
            db.TaskJournalItems.Add(task);
            await db.SaveChangesAsync();
            TaskId = task.Id;
            RecipientId = recipient.Id;
            ReplacementId = replacement.Id;
            db.SystemSettings.Add(new SystemSetting
            {
                Key = TaskOverdueEscalation.SettingKey,
                Value = TaskOverdueEscalation.WriteRoute(new(true, "employee", recipient.Id))
            });
            await db.SaveChangesAsync();
        }

        public PaymentContext Context(IInterceptor? interceptor = null)
        {
            if (lease is not null)
            {
                var postgres = new DbContextOptionsBuilder<PostgreSqlPaymentContext>().UseNpgsql(lease.ConnectionString);
                if (interceptor is not null) postgres.AddInterceptors(interceptor);
                return new PostgreSqlPaymentContext(postgres.Options);
            }
            var options = new DbContextOptionsBuilder<PaymentContext>().UseSqlite(connection!.ConnectionString);
            if (interceptor is not null) options.AddInterceptors(interceptor);
            return new PaymentContext(options.Options);
        }

        public async Task SetRouteAsync(TaskOverdueEscalationSettingsDto settings)
        {
            await using var db = Context();
            (await db.SystemSettings.SingleAsync()).Value = TaskOverdueEscalation.WriteRoute(settings);
            await db.SaveChangesAsync();
        }

        public async Task<long> PendingAsync()
        {
            await using var db = Context();
            return await db.TaskStatusNotificationOutboxes.Where(row => row.CompletedAt == null).Select(row => row.Id).SingleAsync();
        }

        public async Task<UserNotification[]> InboxAsync()
        {
            await using var db = Context();
            return await db.UserNotifications.OrderBy(notification => notification.Id).ToArrayAsync();
        }

        public async Task<TaskOverdueEscalation.Cursor?> StageAsync(TaskOverdueEscalation.Cursor? cursor = null)
        {
            await using var db = Context();
            return await Service(db).StageBatchAsync(cursor, CancellationToken.None);
        }

        public async Task<int> DispatchAsync(IInterceptor? interceptor = null)
        {
            await using var db = Context(interceptor);
            return await new TaskStatusNotificationDispatchProcessor(db, Ordinary, Clock, overdueEscalation: Service(db))
                .ProcessBatchAsync(CancellationToken.None);
        }

        public async Task ProcessAsync()
        {
            await StageAsync();
            await DispatchAsync();
        }

        private TaskOverdueEscalation Service(PaymentContext db)
            => new(db, Realtime, Clock, NullLogger<TaskOverdueEscalation>.Instance);

        public async ValueTask DisposeAsync()
        {
            if (connection is not null) await connection.DisposeAsync();
            if (lease is not null) await lease.DisposeAsync();
            if (template is not null) await template.DisposeAsync();
        }
    }
}
