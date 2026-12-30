using System.Collections.Concurrent;
using System.Data.Common;
using System.Reflection;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Notifications;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed class ClientBirthdayTaskSchedulerConcurrencyTests
{
    [Fact]
    public async Task RunOnceAsync_TwoInstancesCreateOneTaskAndNotifyOnceAfterCommit()
    {
        var connectionString = $"Data Source=birthdays-{Guid.NewGuid():N};Mode=Memory;Cache=Shared;Pooling=False;Default Timeout=5";
        await using var anchor = new SqliteConnection(connectionString);
        await anchor.OpenAsync();
        await using var db = new PaymentContext(new DbContextOptionsBuilder<PaymentContext>().UseSqlite(anchor).Options);
        await db.Database.EnsureCreatedAsync();
        var owner = new User
        {
            Email = "birthday-owner@example.test",
            FullName = "Ответственный",
            PasswordHash = "test",
            IsActive = true,
            IsApproved = true,
            Role = new Role { Name = "employee", Description = "Сотрудник" },
        };
        var client = new Client
        {
            Name = "Клиент",
            BirthDate = new DateTime(1990, 9, 28),
            ResponsibleUser = owner,
            IsActive = true,
        };
        db.Clients.Add(client);
        db.SystemSettings.AddRange(
            new SystemSetting { Key = ClientBirthdayTaskSchedulerService.EnabledSettingKey, Value = "true" },
            new SystemSetting { Key = "tasks.automation.caseControl.scheduleTimeZone", Value = "UTC" });
        await db.SaveChangesAsync();

        var gate = new BeforeBirthdayTransaction();
        var recorders = new ConcurrentBag<CommittedAssignments>();
        var services = new ServiceCollection();
        services.AddDbContext<PaymentContext>(options => options.UseSqlite(connectionString).AddInterceptors(gate));
        services.AddScoped<INotificationService>(scope =>
        {
            var proxy = DispatchProxy.Create<INotificationService, CommittedAssignments>();
            var recorder = (CommittedAssignments)proxy;
            recorder.Context = scope.GetRequiredService<PaymentContext>();
            recorders.Add(recorder);
            return proxy;
        });
        await using var provider = services.BuildServiceProvider();
        ClientBirthdayTaskSchedulerService Scheduler() => new(
            provider.GetRequiredService<IServiceScopeFactory>(), new ConfigurationBuilder().Build(),
            NullLogger<ClientBirthdayTaskSchedulerService>.Instance);
        using var first = Scheduler();
        using var second = Scheduler();
        var now = new DateTime(2026, 9, 25, 3, 0, 0, DateTimeKind.Utc);
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(15));
        var results = await Task.WhenAll(first.RunOnceAsync(now, timeout.Token), second.RunOnceAsync(now, timeout.Token));

        Assert.All(results, result => Assert.Null(result.Error));
        Assert.Equal(2, gate.Connections.Distinct().Count());
        Assert.Equal(1, results.Sum(result => result.CreatedCount));
        Assert.Equal(1, results.Sum(result => result.SkippedCount));
        var task = await db.TaskJournalItems.AsNoTracking().SingleAsync();
        Assert.Equal(client.Id, task.ClientId);
        Assert.Equal(owner.Id, task.AssigneeUserId);
        Assert.Contains($"birthday:{client.Id}:2026", task.TagsJson, StringComparison.Ordinal);
        var notification = Assert.Single(recorders.SelectMany(recorder => recorder.AssignedTasks));
        Assert.Equal(task.Id, notification.Task.Id);
        Assert.Equal(0, notification.ActorUserId);
    }

    private sealed class BeforeBirthdayTransaction : DbTransactionInterceptor
    {
        private readonly TaskCompletionSource _bothReady = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public ConcurrentBag<DbConnection> Connections { get; } = new();

        public override async ValueTask<InterceptionResult<DbTransaction>> TransactionStartingAsync(
            DbConnection connection, TransactionStartingEventData eventData, InterceptionResult<DbTransaction> result,
            CancellationToken cancellationToken = default)
        {
            // Оба запуска дошли до транзакции. Если её открывает только SaveChanges, оба уже прочли пустой список меток.
            Connections.Add(connection);
            if (Connections.Count == 2) _bothReady.TrySetResult();
            await _bothReady.Task.WaitAsync(TimeSpan.FromSeconds(10), cancellationToken);
            return result;
        }
    }

    public class CommittedAssignments : ClientBirthdayTaskSchedulerServiceTests.RecordingBirthdayNotificationServiceProxy
    {
        public PaymentContext Context { get; set; } = null!;

        protected override object? Invoke(MethodInfo? targetMethod, object?[]? args)
        {
            Assert.Null(Context.Database.CurrentTransaction);
            return base.Invoke(targetMethod, args);
        }
    }
}
