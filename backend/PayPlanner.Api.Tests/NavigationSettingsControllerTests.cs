using System.Security.Claims;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Controllers;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed class NavigationSettingsControllerTests
{
    [Fact]
    public async Task Get_ReadsLegacyConfigurationWithoutGroups()
    {
        await using var db = await CreateContextAsync();
        var user = await CreateUserAsync(db, "admin", canEditRoles: false);
        db.SystemSettings.Add(new SystemSetting
        {
            Key = "navigation.sidebar.configuration.v1",
            Value = """{"order":["tasks","calendar"],"labels":{"tasks":"Рабочие задачи"}}""",
            CreatedAt = DateTime.UtcNow,
            UpdatedAt = DateTime.UtcNow,
        });
        await db.SaveChangesAsync();
        var controller = CreateController(db, user.Id);

        var dto = AssertOk(await controller.Get(CancellationToken.None));

        Assert.Empty(dto.Groups);
        Assert.Equal("workspace", dto.Order[0]);
        Assert.Equal("tasks", dto.Order[1]);
        Assert.Contains("payroll", dto.Order);
        Assert.Equal("Рабочие задачи", dto.Labels["tasks"]);
    }

    [Fact]
    public async Task Update_PersistsNormalizedConfiguration_ForAdministrator()
    {
        await using var db = await CreateContextAsync();
        var user = await CreateUserAsync(db, "admin", canEditRoles: false);
        var controller = CreateController(db, user.Id);

        var result = await controller.Update(
            new UpdateNavigationSettingsRequest(
                ["tasks", "tasks", "unknown", "calendar"],
                new Dictionary<string, string>
                {
                    ["tasks"] = "  Рабочие задачи  ",
                    ["unknown"] = "Неизвестный пункт",
                },
                [
                    new NavigationGroupDto("group-accounting", "  Бухгалтерия  ", ["accounts", "acts", "unknown"]),
                    new NavigationGroupDto("invalid", "Не сохранится", ["payments"]),
                ]),
            CancellationToken.None);

        var dto = AssertOk(result);
        Assert.Equal("workspace", dto.Order[0]);
        Assert.Equal("tasks", dto.Order[1]);
        Assert.Equal("calendar", dto.Order[2]);
        Assert.Equal("Рабочие задачи", dto.Labels["tasks"]);
        Assert.DoesNotContain("unknown", dto.Order);
        Assert.False(dto.Labels.ContainsKey("unknown"));
        var group = Assert.Single(dto.Groups);
        Assert.Equal("group-accounting", group.Id);
        Assert.Equal("Бухгалтерия", group.Name);
        Assert.Equal(["accountingOverview", "accounts", "acts"], group.ItemIds);
        Assert.DoesNotContain("accounts", dto.Order);
        Assert.Contains("group-accounting", dto.Order);
        var persistedOrder = dto.Order.ToArray();
        Assert.Equal(Array.IndexOf(persistedOrder, "group-accounting") + 1, Array.IndexOf(persistedOrder, "payroll"));
        Assert.Single(await db.SystemSettings.AsNoTracking().ToListAsync());
    }

    [Fact]
    public async Task Update_ForbidsDelegatedRoleEditor()
    {
        await using var db = await CreateContextAsync();
        var user = await CreateUserAsync(db, "office-manager", canEditRoles: true);
        var controller = CreateController(db, user.Id);

        var result = await controller.Update(
            new UpdateNavigationSettingsRequest(["clients", "calendar"], new Dictionary<string, string>()),
            CancellationToken.None);

        Assert.IsType<ForbidResult>(result.Result);
        Assert.Empty(await db.SystemSettings.AsNoTracking().ToListAsync());
    }

    [Fact]
    public async Task Update_ForbidsOrdinaryUser()
    {
        await using var db = await CreateContextAsync();
        var user = await CreateUserAsync(db, "lawyer", canEditRoles: false);
        var controller = CreateController(db, user.Id);

        var result = await controller.Update(
            new UpdateNavigationSettingsRequest(["clients", "calendar"], new Dictionary<string, string>()),
            CancellationToken.None);

        Assert.IsType<ForbidResult>(result.Result);
        Assert.Empty(await db.SystemSettings.AsNoTracking().ToListAsync());
    }

    [Fact]
    public async Task Update_AssignsEachSectionToOnlyOneGroup()
    {
        await using var db = await CreateContextAsync();
        var user = await CreateUserAsync(db, "admin", canEditRoles: false);
        var controller = CreateController(db, user.Id);

        var result = await controller.Update(
            new UpdateNavigationSettingsRequest(
                ["group-accounting", "group-management"],
                new Dictionary<string, string>(),
                [
                    new NavigationGroupDto("group-accounting", "Бухгалтерия", ["accounts", "acts"]),
                    new NavigationGroupDto("group-management", "Управление", ["accounts", "users"]),
                ]),
            CancellationToken.None);

        var dto = AssertOk(result);
        Assert.Equal(["accountingOverview", "accounts", "acts"], dto.Groups[0].ItemIds);
        Assert.Equal(["users"], dto.Groups[1].ItemIds);
    }

    [Fact]
    public async Task Update_PreservesAccountingOverviewMovedOutOfDefaultGroup()
    {
        await using var db = await CreateContextAsync();
        var user = await CreateUserAsync(db, "admin", canEditRoles: false);
        var controller = CreateController(db, user.Id);

        await controller.Update(new UpdateNavigationSettingsRequest(
            ["accountingOverview", "group-accounting"],
            new Dictionary<string, string>(),
            [new NavigationGroupDto("group-accounting", "Бухгалтерия", ["accounts"])]),
            CancellationToken.None);

        var dto = AssertOk(await controller.Get(CancellationToken.None));
        Assert.Contains("accountingOverview", dto.Order);
        Assert.Equal(["accounts"], Assert.Single(dto.Groups).ItemIds);
    }

    [Fact]
    public async Task Update_PreservesCourtCasesBeforeMovedGroup()
    {
        await using var db = await CreateContextAsync();
        var user = await CreateUserAsync(db, "admin", canEditRoles: false);
        var controller = CreateController(db, user.Id);

        var result = await controller.Update(
            new UpdateNavigationSettingsRequest(
                ["courtCases", "group-management"],
                new Dictionary<string, string>(),
                [new NavigationGroupDto("group-management", "Управление", ["users", "roles"])]),
            CancellationToken.None);

        var dto = AssertOk(result);
        var order = dto.Order.ToArray();
        Assert.Contains("courtCases", order);
        Assert.True(Array.IndexOf(order, "courtCases") < Array.IndexOf(order, "group-management"));

        var reloaded = AssertOk(await CreateController(db, user.Id).Get(CancellationToken.None));
        Assert.Equal(order, reloaded.Order);
    }

    private static NavigationSettingsController CreateController(PaymentContext db, int userId)
        => new(db, new RoleManagementAccessService(db))
        {
            ControllerContext = new ControllerContext
            {
                HttpContext = new DefaultHttpContext
                {
                    User = new ClaimsPrincipal(new ClaimsIdentity(
                        [new Claim(ClaimTypes.NameIdentifier, userId.ToString())],
                        "test")),
                },
            },
        };

    private static async Task<User> CreateUserAsync(PaymentContext db, string roleName, bool canEditRoles)
    {
        var role = new Role { Name = roleName, Description = roleName };
        var user = new User
        {
            Email = $"{Guid.NewGuid():N}@example.com",
            PasswordHash = "hash",
            FullName = roleName,
            Role = role,
            IsActive = true,
            IsApproved = true,
        };
        db.Users.Add(user);
        await db.SaveChangesAsync();

        if (!string.Equals(roleName, "admin", StringComparison.OrdinalIgnoreCase))
        {
            db.RolePermissions.Add(new RolePermission
            {
                RoleId = role.Id,
                Section = RolePermissionCatalog.Roles,
                CanView = canEditRoles,
                CanEdit = canEditRoles,
            });
            await db.SaveChangesAsync();
        }

        return user;
    }

    private static NavigationSettingsDto AssertOk(ActionResult<NavigationSettingsDto> result)
    {
        var ok = Assert.IsType<OkObjectResult>(result.Result);
        return Assert.IsType<NavigationSettingsDto>(ok.Value);
    }

    private static async Task<PaymentContext> CreateContextAsync()
    {
        var connection = new SqliteConnection("Data Source=:memory:");
        await connection.OpenAsync();
        var options = new DbContextOptionsBuilder<PaymentContext>().UseSqlite(connection).Options;
        var db = new PaymentContext(options);
        await db.Database.EnsureCreatedAsync();
        return db;
    }
}
