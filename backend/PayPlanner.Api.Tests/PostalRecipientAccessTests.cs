using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed class PostalRecipientAccessTests
{
    [Theory]
    [InlineData(false, true, true, true, true)]
    [InlineData(true, true, true, true, false)]
    [InlineData(false, false, true, true, false)]
    [InlineData(false, true, false, true, false)]
    [InlineData(false, true, true, false, false)]
    public async Task ResolveAsync_filters_current_access_and_deduplicates_responsible_user(
        bool hidden, bool canView, bool active, bool approved, bool expected)
    {
        await using var connection = new SqliteConnection("Data Source=:memory:");
        await connection.OpenAsync();
        var options = new DbContextOptionsBuilder<PaymentContext>().UseSqlite(connection).Options;
        await using var db = new PaymentContext(options);
        await db.Database.EnsureCreatedAsync();

        var role = new Role { Name = "postal-test", CreatedAt = DateTime.UtcNow };
        db.Roles.Add(role);
        await db.SaveChangesAsync();
        var permission = new RolePermission
        {
            RoleId = role.Id,
            Section = RolePermissionCatalog.Cases,
            ViewScope = DataVisibilityScope.Own,
            CanView = true,
        };
        db.RolePermissions.Add(permission);
        var user = new User
        {
            RoleId = role.Id,
            Email = "postal-recipient@example.invalid",
            FullName = "Synthetic postal recipient",
            PasswordHash = "test-only",
            IsActive = true,
            IsApproved = true,
            CreatedAt = DateTime.UtcNow,
            UpdatedAt = DateTime.UtcNow,
        };
        db.Users.Add(user);
        await db.SaveChangesAsync();

        // Один сотрудник назначен одновременно на дело и на клиента.
        var client = new Client { Name = "Synthetic postal client", IsActive = true, ResponsibleUserId = user.Id };
        db.Clients.Add(client);
        await db.SaveChangesAsync();
        var clientCase = new ClientCase
        {
            ClientId = client.Id,
            Title = "Synthetic postal case",
            Status = ClientCaseStatus.Open,
            ResponsibleUserId = user.Id,
        };
        db.ClientCases.Add(clientCase);
        await db.SaveChangesAsync();
        Assert.Equal(user.Id, Assert.Single(await CaseNotificationRecipients.ResolveAsync(db, clientCase.Id, default)));

        clientCase.IsHiddenFromExecutor = hidden;
        permission.CanView = canView;
        user.IsActive = active;
        user.IsApproved = approved;
        await db.SaveChangesAsync();

        // Новый контекст имитирует отдельную доставку после смены статуса.
        await using var fresh = new PaymentContext(options);
        var recipients = await CaseNotificationRecipients.ResolveAsync(fresh, clientCase.Id, default);
        if (expected)
            Assert.Equal(user.Id, Assert.Single(recipients));
        else
            Assert.Empty(recipients);
    }
}
