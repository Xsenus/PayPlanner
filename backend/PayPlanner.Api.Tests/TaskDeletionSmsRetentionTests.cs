using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services.Notifications;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed class TaskDeletionSmsRetentionTests(PostgreSqlMigratedTemplate template)
    : IClassFixture<PostgreSqlMigratedTemplate>
{
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task RetentionRemovesOnlyExpiredSettledIntentsInBatches(bool postgres)
    {
        await using var database = postgres ? await template.CreateDatabaseAsync("pp_sms_retention_") : null;
        await using var sqlite = postgres ? null : new SqliteConnection("Data Source=:memory:");
        if (sqlite is not null) await sqlite.OpenAsync();
        PaymentContext Open() => postgres
            ? new PostgreSqlPaymentContext(new DbContextOptionsBuilder<PostgreSqlPaymentContext>().UseNpgsql(database!.ConnectionString).Options)
            : new PaymentContext(new DbContextOptionsBuilder<PaymentContext>().UseSqlite(sqlite!).Options);

        await using var db = Open();
        if (sqlite is not null) await db.Database.EnsureCreatedAsync();
        var now = DateTime.UtcNow;
        var enabled = new SystemSetting { Key = NotificationDeliveryRetentionService.EnabledSettingKey, Value = "false" };
        db.SystemSettings.AddRange(enabled,
            new SystemSetting { Key = NotificationDeliveryRetentionService.RetentionDaysSettingKey, Value = "30" },
            new SystemSetting { Key = NotificationDeliveryRetentionService.BatchSizeSettingKey, Value = "1" });
        var role = new Role { Name = "synthetic-sms-retention" };
        var recipient = new User { Email = "retention-recipient@example.test", Role = role };
        var other = new User { Email = "retention-other@example.test", Role = role };
        db.Users.AddRange(recipient, other);
        await db.SaveChangesAsync();

        var oldest = CreateIntent(1, now.AddDays(-80));
        var later = CreateIntent(2, now.AddDays(-70));
        var unresolved = CreateIntent(3, now.AddDays(-90));
        var recent = CreateIntent(4, now.AddDays(-10));
        var waiting = CreateIntent(5, null);
        waiting.ProtectedMessage = "synthetic-pending";
        var blocked = CreateIntent(6, null);
        blocked.BlockedAt = now.AddDays(-55);
        blocked.ProtectedMessage = "synthetic-blocked";
        var stillProtected = CreateIntent(7, now.AddDays(-61));
        stillProtected.ProtectedMessage = "synthetic-retained";
        var leased = CreateIntent(8, now.AddDays(-62));
        leased.LeaseToken = Guid.NewGuid().ToString("N");
        leased.LeaseUntil = now.AddMinutes(1);
        db.TaskDeletionSmsIntents.AddRange(oldest, later, unresolved, recent, waiting, blocked, stillProtected, leased);

        var linked = CreateDelivery(unresolved, recipient.Id, NotificationChannels.Sms, NotificationDeliveryStatus.Pending);
        db.NotificationDeliveries.AddRange(linked,
            CreateDelivery(oldest, other.Id, NotificationChannels.Sms, NotificationDeliveryStatus.Pending),
            CreateDelivery(later, recipient.Id, NotificationChannels.Email, NotificationDeliveryStatus.Pending),
            CreateDelivery(oldest, recipient.Id, NotificationChannels.Sms, NotificationDeliveryStatus.Sent));
        await db.SaveChangesAsync();

        var services = new ServiceCollection().AddScoped(_ => Open());
        await using var provider = services.BuildServiceProvider();
        var service = new NotificationDeliveryRetentionService(
            provider.GetRequiredService<IServiceScopeFactory>(),
            new ConfigurationBuilder().Build(),
            NullLogger<NotificationDeliveryRetentionService>.Instance);

        Assert.False((await service.RunOnceAsync()).Enabled);
        Assert.Equal(8, await db.TaskDeletionSmsIntents.CountAsync());
        enabled.Value = "true";
        await db.SaveChangesAsync();

        Assert.Equal(1, (await service.RunOnceAsync()).DeletedCount);
        Assert.False(await db.TaskDeletionSmsIntents.AnyAsync(item => item.Id == oldest.Id));
        Assert.True(await db.TaskDeletionSmsIntents.AnyAsync(item => item.Id == later.Id));
        Assert.Equal(0, (await service.RunOnceAsync()).DeletedCount);
        Assert.False(await db.TaskDeletionSmsIntents.AnyAsync(item => item.Id == later.Id));
        Assert.True(await db.TaskDeletionSmsIntents.AnyAsync(item => item.Id == unresolved.Id));

        linked.Status = NotificationDeliveryStatus.Sent;
        await db.SaveChangesAsync();
        Assert.Equal(1, (await service.RunOnceAsync()).DeletedCount);
        var remaining = await db.TaskDeletionSmsIntents.AsNoTracking().ToDictionaryAsync(item => item.Id);
        Assert.Equal(5, remaining.Count);
        Assert.Equal(recent.CompletedAt!.Value, remaining[recent.Id].CompletedAt!.Value, TimeSpan.FromMilliseconds(1));
        Assert.Equal(waiting.ProtectedMessage, remaining[waiting.Id].ProtectedMessage);
        Assert.Equal(blocked.ProtectedMessage, remaining[blocked.Id].ProtectedMessage);
        Assert.Equal(stillProtected.ProtectedMessage, remaining[stillProtected.Id].ProtectedMessage);
        Assert.Equal(leased.LeaseToken, remaining[leased.Id].LeaseToken);

        TaskDeletionSmsIntent CreateIntent(int taskId, DateTime? completedAt) => new()
        {
            Id = Guid.NewGuid(),
            TaskId = taskId,
            RecipientUserId = recipient.Id,
            EventKey = $"task:{taskId}:cancelled:удалена",
            CreatedAt = now.AddDays(-100),
            NextAttemptAt = now.AddDays(-100),
            CompletedAt = completedAt,
        };

        NotificationDelivery CreateDelivery(TaskDeletionSmsIntent intent, int recipientId, string channel, string status) => new()
        {
            EventKey = intent.EventKey,
            RecipientUserId = recipientId,
            Channel = channel,
            Status = status,
            CreatedAt = now.AddDays(-100),
        };
    }
}
