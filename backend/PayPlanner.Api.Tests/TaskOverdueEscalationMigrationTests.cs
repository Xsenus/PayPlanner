using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed class TaskOverdueEscalationMigrationTests
{
    [Fact]
    public async Task SqliteCleanInstallAndUpgradePreserveExistingTaskAndDispatch()
    {
        await using var connection = new SqliteConnection("Data Source=:memory:");
        await connection.OpenAsync();
        await using var db = new PaymentContext(new DbContextOptionsBuilder<PaymentContext>()
            .UseSqlite(connection).UsePayPlannerSqliteMigrations().Options);
        await AssertCleanAndUpgradeAsync(db, "_AddTaskOverdueEscalation");
    }

    [Fact]
    public async Task PostgreSqlCleanInstallAndUpgradePreserveExistingTaskAndDispatch()
    {
        await using var template = new PostgreSqlMigratedTemplate();
        await using var lease = await template.CreateDatabaseAsync("pp_overdue_upgrade_");
        await using var db = new PostgreSqlPaymentContext(new DbContextOptionsBuilder<PostgreSqlPaymentContext>()
            .UseNpgsql(lease.ConnectionString).Options);
        await AssertCleanAndUpgradeAsync(db, "_AddTaskOverdueEscalationPostgres");
    }

    private static async Task AssertCleanAndUpgradeAsync(PaymentContext db, string migrationSuffix)
    {
        Assert.False(db.Database.HasPendingModelChanges());
        var (previousMigration, escalationMigration) = FindEscalationMigration(db, migrationSuffix);
        await db.Database.MigrateAsync();
        Assert.Contains(escalationMigration, await db.Database.GetAppliedMigrationsAsync());
        Assert.Empty(await db.TaskStatusNotificationOutboxes.ToArrayAsync());
        Assert.Empty(await db.Database.GetPendingMigrationsAsync());

        var original = new TaskJournalItem
        {
            Title = "Historical task",
            Status = "done",
            DueAt = new DateTime(2026, 11, 1, 12, 0, 0, DateTimeKind.Utc),
            OverdueEscalationCycleToken = Guid.NewGuid().ToString("N")
        };
        db.TaskStatusNotificationOutboxes.Add(new TaskStatusNotificationOutbox
        {
            TaskJournalItem = original,
            EventKey = "historical-task-dispatch",
            EventType = "completion",
            ActorUserId = 1,
            ActorName = "Historical user",
            CreatedAt = original.DueAt
        });
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        var migrator = db.GetService<IMigrator>();
        await migrator.MigrateAsync(previousMigration);
        await migrator.MigrateAsync();
        Assert.Contains(escalationMigration, await db.Database.GetAppliedMigrationsAsync());
        Assert.Empty(await db.Database.GetPendingMigrationsAsync());

        var task = await db.TaskJournalItems.SingleAsync(item => item.Id == original.Id);
        var dispatch = await db.TaskStatusNotificationOutboxes.SingleAsync(item => item.TaskJournalItemId == task.Id);
        Assert.Equal("Historical task", task.Title);
        Assert.Null(task.OverdueEscalationCycleToken);
        Assert.Equal("historical-task-dispatch", dispatch.EventKey);
        Assert.Null(dispatch.OverdueEscalationDeliveredAt);
        Assert.Null(dispatch.OverdueEscalationRouteToken);
    }

    private static (string Previous, string Escalation) FindEscalationMigration(PaymentContext db, string suffix)
    {
        var migrations = db.Database.GetMigrations().ToArray();
        var escalation = Assert.Single(migrations, migration => migration.EndsWith(suffix, StringComparison.Ordinal));
        var index = Array.IndexOf(migrations, escalation);
        Assert.True(index > 0);
        return (migrations[index - 1], escalation);
    }

    [Fact]
    public void PostgreSqlSnapshotMatchesAndMigrationGeneratesReversibleSql()
    {
        // SQL generation and model comparison need no database server or credentials.
        using var db = new PostgreSqlPaymentContext(new DbContextOptionsBuilder<PostgreSqlPaymentContext>()
            .UseNpgsql("Host=127.0.0.1;Database=unused_local_migration_check").Options);
        Assert.False(db.Database.HasPendingModelChanges());
        var (previousMigration, escalationMigration) = FindEscalationMigration(db, "_AddTaskOverdueEscalationPostgres");
        var migrator = db.GetService<IMigrator>();
        var up = migrator.GenerateScript(previousMigration, escalationMigration);
        var down = migrator.GenerateScript(escalationMigration, previousMigration);
        foreach (var column in new[] { "OverdueEscalationCycleToken", "OverdueEscalationRouteToken", "OverdueEscalationDeliveredAt" })
        {
            Assert.Contains($"ADD \"{column}\"", up);
            Assert.Contains($"DROP COLUMN \"{column}\"", down);
        }
    }
}
