using System.Data.Common;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed class SecurityCenterMigrationTests
{
    [Fact]
    public async Task SqliteRevertsOnlyBeforeFirstUse()
    {
        await using var connection = new SqliteConnection("Data Source=:memory:");
        await connection.OpenAsync();
        await using var db = new PaymentContext(new DbContextOptionsBuilder<PaymentContext>()
            .UseSqlite(connection).UsePayPlannerSqliteMigrations().Options);
        await db.Database.MigrateAsync();
        await VerifyBoundariesAsync(db, "20261214080856_AddSecurityCenter");
    }

    [Fact]
    public async Task PostgreSqlRevertsOnlyBeforeFirstUse()
    {
        await using var template = new PostgreSqlMigratedTemplate();
        await using var lease = await template.CreateDatabaseAsync("pp_security_upgrade_");
        await using var db = new PostgreSqlPaymentContext(new DbContextOptionsBuilder<PostgreSqlPaymentContext>()
            .UseNpgsql(lease.ConnectionString).Options);
        await VerifyBoundariesAsync(db, "20261214080905_AddSecurityCenterPostgreSql");
    }

    private static async Task VerifyBoundariesAsync(PaymentContext db, string migration)
    {
        Assert.False(db.Database.HasPendingModelChanges());
        var migrator = db.GetService<IMigrator>();
        var previous = db.Database.GetMigrations().TakeWhile(id => id != migration).Last();
        Assert.Contains(migration, await db.Database.GetAppliedMigrationsAsync());

        var entry = new ObjectAuditEvent
        {
            ObjectType = "task",
            ObjectId = 1,
            Action = "Updated",
            CreatedAt = DateTime.UtcNow
        };
        db.ObjectAuditEvents.Add(entry);
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        await migrator.MigrateAsync(previous);
        Assert.DoesNotContain(migration, await db.Database.GetAppliedMigrationsAsync());
        await migrator.MigrateAsync(migration);
        var restored = await db.ObjectAuditEvents.SingleAsync(row => row.Id == entry.Id);
        Assert.Null(restored.SessionId);

        var policy = new SecurityPolicy { Id = 1, RetentionDays = 123 };
        db.SecurityPolicies.Add(policy);
        await db.SaveChangesAsync();
        await Assert.ThrowsAnyAsync<DbException>(() => migrator.MigrateAsync(previous));
        Assert.Contains(migration, await db.Database.GetAppliedMigrationsAsync());
        Assert.Equal(123, (await db.SecurityPolicies.AsNoTracking().SingleAsync()).RetentionDays);

        // A link in the audit log alone must block rollback even after retention clears the session.
        db.SecurityPolicies.Remove(policy);
        restored.SessionId = Guid.NewGuid().ToString("N");
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        await Assert.ThrowsAnyAsync<DbException>(() => migrator.MigrateAsync(previous));
        Assert.Contains(migration, await db.Database.GetAppliedMigrationsAsync());
        Assert.Equal(restored.SessionId, (await db.ObjectAuditEvents.AsNoTracking().SingleAsync(row => row.Id == entry.Id)).SessionId);
    }
}
