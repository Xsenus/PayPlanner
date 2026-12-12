using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed class TaskObserverMigrationTests
{
    [Fact]
    public async Task ObserverMigrationPreservesPreviouslyGrantedParticipationOnSqlite()
    {
        await using var connection = new SqliteConnection("Data Source=:memory:");
        await connection.OpenAsync();
        await using var db = new PaymentContext(new DbContextOptionsBuilder<PaymentContext>()
            .UseSqlite(connection).UsePayPlannerSqliteMigrations().Options);
        Assert.False(db.Database.HasPendingModelChanges());
        await db.Database.MigrateAsync();
        const string previous = "20261203095500_AddTaskOverdueEscalation";
        var task = new TaskJournalItem
        {
            Title = "Historical task",
            DueAt = DateTime.UtcNow.AddDays(1),
            Participants = [new TaskJournalParticipant { Role = "observer", DisplayName = "Historical participant" }]
        };
        db.TaskJournalItems.Add(task);
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        await db.GetService<IMigrator>().MigrateAsync(previous);
        await db.Database.MigrateAsync();
        var preserved = await db.TaskJournalParticipants.SingleAsync(item => item.TaskJournalItemId == task.Id);
        Assert.Equal("Historical participant", preserved.DisplayName);
        Assert.False(preserved.IsObserverSubscription);
        Assert.Empty(await db.Database.GetPendingMigrationsAsync());
    }

    [Fact]
    public void ObserverPostgreSqlModelMatchesSnapshotAndUsesAdditiveColumns()
    {
        using var db = new PostgreSqlPaymentContext(new DbContextOptionsBuilder<PostgreSqlPaymentContext>()
            .UseNpgsql("Host=127.0.0.1;Database=unused_observer_schema_test").Options);
        Assert.False(db.Database.HasPendingModelChanges());
        const string previous = "20261203095501_AddTaskOverdueEscalationPostgres";
        const string current = "20261203153001_AddTaskObserverSubscriptionsPostgres";
        Assert.Contains(current, db.Database.GetMigrations());
        var sql = db.GetService<IMigrator>().GenerateScript(previous, current);
        Assert.Contains("\"IsObserverSubscription\" boolean NOT NULL DEFAULT FALSE", sql, StringComparison.OrdinalIgnoreCase);
        Assert.Contains("MaxOutboxMessages", sql);
    }
}
