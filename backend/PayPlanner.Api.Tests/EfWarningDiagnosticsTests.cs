using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.EntityFrameworkCore.Infrastructure;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using Xunit;

namespace PayPlanner.Api.Tests;

public class EfWarningDiagnosticsTests
{
    // EF keys its internal providers by warning policy. Both diagnostics can enforce
    // both warnings while keeping a separate connection and context per test.
    private static DbContextOptions<PaymentContext> DiagnosticOptions(SqliteConnection connection)
        => new DbContextOptionsBuilder<PaymentContext>()
            .UseSqlite(connection)
            .ConfigureWarnings(warnings => warnings.Throw(
                CoreEventId.PossibleIncorrectRequiredNavigationWithQueryFilterInteractionWarning,
                RelationalEventId.MultipleCollectionIncludeWarning))
            .Options;

    [Fact]
    public async Task DiagnosticContextsReuseSingletonServicesButIsolateModelsTrackingAndRows()
    {
        await using var first = new SqliteConnection("Data Source=:memory:;Pooling=False");
        await using var second = new SqliteConnection("Data Source=:memory:;Pooling=False");
        await first.OpenAsync();
        await second.OpenAsync();
        await using var audited = new PaymentContext(DiagnosticOptions(first));
        await using var plain = new PaymentContext(DiagnosticOptions(second), useObjectAuditModel: false);
        Assert.Same(audited.GetService<IModelCacheKeyFactory>(), plain.GetService<IModelCacheKeyFactory>());
        Assert.NotSame(audited.Model, plain.Model);
        Assert.NotSame(audited.ChangeTracker, plain.ChangeTracker);
        foreach (var db in new[] { audited, plain })
        {
            var policy = db.GetService<IDbContextOptions>().FindExtension<CoreOptionsExtension>()!.WarningsConfiguration;
            Assert.Equal(WarningBehavior.Throw, policy.GetBehavior(CoreEventId.ManyServiceProvidersCreatedWarning));
            Assert.Equal(WarningBehavior.Throw, policy.GetBehavior(CoreEventId.PossibleIncorrectRequiredNavigationWithQueryFilterInteractionWarning));
            Assert.Equal(WarningBehavior.Throw, policy.GetBehavior(RelationalEventId.MultipleCollectionIncludeWarning));
            await db.Database.EnsureCreatedAsync();
        }
        const string key = "synthetic.ef.isolation";
        audited.SystemSettings.Add(new SystemSetting { Key = key, Value = "first" });
        await audited.SaveChangesAsync();
        Assert.True(await audited.SystemSettings.AnyAsync(row => row.Key == key));
        Assert.Empty(plain.ChangeTracker.Entries());
        Assert.False(await plain.SystemSettings.AnyAsync(row => row.Key == key));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void PaymentContextModel_QueryFiltersDoNotRequireSchemaChanges(bool postgres)
    {
        using PaymentContext context = postgres
            ? new PostgreSqlPaymentContext(new DbContextOptionsBuilder<PostgreSqlPaymentContext>()
                .UseNpgsql("Host=127.0.0.1;Port=5433;Database=metadata_only;Username=metadata_only").Options)
            : new PaymentContext(new DbContextOptionsBuilder<PaymentContext>()
                .UseSqlite("Data Source=:memory:").UsePayPlannerSqliteMigrations().Options);
        Assert.False(context.Database.HasPendingModelChanges());
    }

    [Fact]
    public void PaymentContextModel_DoesNotWarnAboutRequiredFilteredNavigations()
    {
        using var connection = new SqliteConnection("Data Source=:memory:");
        connection.Open();

        using var context = new PaymentContext(DiagnosticOptions(connection));
        Assert.NotEmpty(context.Model.GetEntityTypes());
    }

    [Fact]
    public async Task BackgroundCollectionQueries_UseSplitQueries()
    {
        using var connection = new SqliteConnection("Data Source=:memory:");
        connection.Open();

        await using var context = new PaymentContext(DiagnosticOptions(connection));
        await context.Database.EnsureCreatedAsync();

        await context.GoogleCalendarConnections
            .AsNoTracking()
            .Include(item => item.User)
            .ThenInclude(item => item!.Role)
            .Include(item => item.TaskLinks)
            .Include(item => item.Calendars)
            .ThenInclude(item => item.OwnerUser)
            .AsSplitQuery()
            .ToListAsync();

        await context.YandexCalendarConnections
            .AsNoTracking()
            .Include(item => item.User)
            .ThenInclude(item => item!.Role)
            .Include(item => item.TaskLinks)
            .Include(item => item.Calendars)
            .ThenInclude(item => item.OwnerUser)
            .AsSplitQuery()
            .ToListAsync();

        await context.TaskJournalItems
            .AsNoTracking()
            .Include(item => item.ClientCase)
            .Include(item => item.Participants)
            .Include(item => item.Comments)
            .AsSplitQuery()
            .ToListAsync();

        await context.StickyNotes
            .AsNoTracking()
            .Include(item => item.Board)
            .ThenInclude(board => board!.Members)
            .Include(item => item.AssignedUser)
            .ThenInclude(user => user!.Role)
            .ThenInclude(role => role!.Permissions)
            .AsSplitQuery()
            .ToListAsync();
    }
}
