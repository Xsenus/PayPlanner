using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;

namespace PayPlanner.Api.Tests;

/// <summary>
/// Seed an existing pre-SecurityCenter schema through the normal audit pipeline.
/// Only the seed context has the earlier audit shape. The original context owns
/// the connection and performs every migration and current-model assertion.
/// </summary>
internal static class HistoricalAuditSeed
{
    internal static PaymentContext Open(PaymentContext db)
    {
        var connection = db.Database.GetDbConnection();
        if (db.Database.IsNpgsql())
            return new PostgreSqlPaymentContext(new DbContextOptionsBuilder<PostgreSqlPaymentContext>()
                .UseNpgsql(connection)
                .ReplaceService<IModelCustomizer, EarlierAuditModel>()
                .Options);
        if (db.Database.IsSqlite())
            return new PaymentContext(new DbContextOptionsBuilder<PaymentContext>()
                .UseSqlite(connection).UsePayPlannerSqliteMigrations()
                .ReplaceService<IModelCustomizer, EarlierAuditModel>()
                .Options);
        throw new NotSupportedException(db.Database.ProviderName);
    }

    internal static async Task InsertAsync(PaymentContext db, params object[] entities)
    {
        await using var seed = Open(db);
        seed.AddRange(entities);
        await seed.SaveChangesAsync();
    }

    private sealed class EarlierAuditModel(ModelCustomizerDependencies dependencies)
        : RelationalModelCustomizer(dependencies)
    {
        public override void Customize(ModelBuilder modelBuilder, DbContext context)
        {
            base.Customize(modelBuilder, context);
            modelBuilder.Entity<ObjectAuditEvent>().Ignore(item => item.SessionId);
        }
    }
}
