using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed class TaskDeletionSmsIntentMigrationTests(PostgreSqlMigratedTemplate template)
    : IClassFixture<PostgreSqlMigratedTemplate>
{
    [Theory]
    [InlineData(false, false)]
    [InlineData(false, true)]
    [InlineData(true, false)]
    [InlineData(true, true)]
    public async Task CleanAndUpgradeKeepAcceptedIntentIndependentOfDeletedTask(bool postgres, bool upgrade)
    {
        await using var database = postgres ? await template.CreateDatabaseAsync("pp_delete_sms_migration_") : null;
        await using var sqlite = postgres ? null : new SqliteConnection("Data Source=:memory:");
        if (sqlite is not null) await sqlite.OpenAsync();
        await using PaymentContext db = postgres
            ? new PostgreSqlPaymentContext(new DbContextOptionsBuilder<PostgreSqlPaymentContext>().UseNpgsql(database!.ConnectionString).Options)
            : new PaymentContext(new DbContextOptionsBuilder<PaymentContext>().UseSqlite(sqlite!).UsePayPlannerSqliteMigrations().Options);
        var migrations = db.Database.GetMigrations().ToArray();
        var migration = Assert.Single(migrations, name => name.Contains("AddTaskDeletionSmsIntents", StringComparison.Ordinal));
        var previous = migrations.TakeWhile(name => name != migration).Last();
        if (upgrade) await db.Database.MigrateAsync(previous);
        else await db.Database.MigrateAsync();

        const string marker = "synthetic.task-deletion-sms-migration";
        db.SystemSettings.Add(new SystemSetting { Key = marker, Value = "preserved" });
        await db.SaveChangesAsync();
        if (upgrade) await db.Database.MigrateAsync();

        Assert.False(db.Database.HasPendingModelChanges());
        Assert.Empty(db.Model.FindEntityType(typeof(TaskDeletionSmsIntent))!.GetForeignKeys());
        Assert.Equal("preserved", await db.SystemSettings.Where(item => item.Key == marker).Select(item => item.Value).SingleAsync());
        var intent = new TaskDeletionSmsIntent
        {
            Id = Guid.NewGuid(),
            TaskId = int.MaxValue,
            RecipientUserId = int.MaxValue,
            EventKey = "task:2147483647:cancelled:удалена",
            ProtectedMessage = "synthetic-protected",
            CreatedAt = DateTime.UtcNow,
            NextAttemptAt = DateTime.UtcNow,
        };
        db.TaskDeletionSmsIntents.Add(intent);
        await db.SaveChangesAsync();

        if (postgres)
        {
            var error = await Assert.ThrowsAsync<PostgresException>(() => db.Database.MigrateAsync(previous));
            Assert.Equal(PostgresErrorCodes.CheckViolation, error.SqlState);
        }
        else
        {
            var error = await Assert.ThrowsAsync<SqliteException>(() => db.Database.MigrateAsync(previous));
            Assert.Equal(19, error.SqliteErrorCode);
        }
        Assert.Equal(intent.Id, await db.TaskDeletionSmsIntents.AsNoTracking().Select(item => item.Id).SingleAsync());
    }
}
