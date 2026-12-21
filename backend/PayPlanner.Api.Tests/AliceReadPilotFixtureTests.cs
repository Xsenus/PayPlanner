using System.Data.Common;
using System.Reflection;
using System.Security.Claims;
using System.Text.Json;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using PayPlanner.Api.Controllers;
using PayPlanner.Api.Controllers.V2;
using PayPlanner.Api.Data;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Notifications;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed class AliceReadPilotFixtureTests
{
    [Fact]
    public async Task SameCaseNumberUsesCurrentCompanyAndVisibleOpenTasks()
    {
        await using var fixture = await Fixture.CreateAsync();
        var alpha = await fixture.ReadAsync(Principal(1), " DEMO-01 ");
        var beta = await fixture.ReadAsync(Principal(3), "DEMO-01");

        Assert.Equal(fixture.CaseLink(101), alpha.Case!.Url);
        Assert.Equal(2, alpha.OpenTaskCount);
        Assert.Equal(new[] { "Alpha early", "Alpha late" }, alpha.Tasks!.Select(x => x.Title));
        Assert.Equal(Due(2), alpha.Tasks![0].DueAt);
        Assert.Equal(fixture.TaskLink(1001), alpha.Tasks[0].Url);
        Assert.Equal(fixture.CaseLink(201), beta.Case!.Url);
        Assert.Equal(1, beta.OpenTaskCount);
        Assert.Equal("Beta task", Assert.Single(beta.Tasks!).Title);
        Assert.Equal(alpha.OpenTaskCount, await fixture.CountInCrmAsync(Principal(1), 101));
        Assert.Equal(beta.OpenTaskCount, await fixture.CountInCrmAsync(Principal(3), 201));
    }

    [Fact]
    public async Task BroadCrmPermissionsDoNotSubstituteForCompanyOwnership()
    {
        await using var fixture = await Fixture.CreateAsync();
        await fixture.ChangeTasksAsync(permission => permission.ViewScope = DataVisibilityScope.All);
        await fixture.ChangeCasesAsync(permission => permission.ViewScope = DataVisibilityScope.All);
        await fixture.AddMisassignedTasksAsync();

        Assert.Equal(5, await fixture.CountInCrmAsync(Principal(1), 101));
        var result = await fixture.ReadAsync(Principal(1), "DEMO-01");
        Assert.Equal(3, result.OpenTaskCount);
        Assert.Equal(new[] { "Alpha hidden task", "Alpha early", "Alpha late" }, result.Tasks!.Select(x => x.Title));
        Assert.Equal(fixture.CaseLink(101), result.Case!.Url);
        Assert.Equal(Miss, Serialize(await fixture.ReadAsync(Principal(1), "BETA-ONLY")));
    }

    [Fact]
    public async Task ForeignHiddenAndMissingHaveTheSameWireAnswerWithoutReadingTasks()
    {
        await using var fixture = await Fixture.CreateAsync();

        // The ordinary CRM route deliberately offers a separate request-access hint.
        Assert.Equal(StatusCodes.Status403Forbidden,
            Assert.IsType<ObjectResult>(await fixture.CrmCaseAsync(Principal(1), 102)).StatusCode);
        Assert.IsType<NotFoundResult>(await fixture.CrmCaseAsync(Principal(1), 999));

        fixture.Selects.Commands.Clear();
        var foreign = Serialize(await fixture.ReadAsync(Principal(1), "BETA-ONLY"));
        var hidden = Serialize(await fixture.ReadAsync(Principal(1), "ALPHA-HIDDEN"));
        var missing = Serialize(await fixture.ReadAsync(Principal(1), "MISSING"));
        Assert.Equal(Miss, foreign);
        Assert.Equal(missing, foreign);
        Assert.Equal(missing, hidden);
        Assert.DoesNotContain(fixture.Selects.Commands, sql => sql.Contains("TaskJournalItems", StringComparison.Ordinal));
    }

    [Fact]
    public async Task SamePrincipalLosesAccessOnTheNextCallAfterRoleOrCompanyChange()
    {
        await using var fixture = await Fixture.CreateAsync();
        var session = Principal(1);
        Assert.Equal(2, (await fixture.ReadAsync(session, "DEMO-01")).OpenTaskCount);

        await fixture.ChangeTasksAsync(permission => permission.CanView = false);
        fixture.Selects.Commands.Clear();
        var restricted = await fixture.ReadAsync(session, "DEMO-01");
        Assert.Equal("tasks_restricted", restricted.Status);
        Assert.NotNull(restricted.Case);
        Assert.Null(restricted.OpenTaskCount);
        Assert.Null(restricted.Tasks);
        Assert.DoesNotContain(fixture.Selects.Commands, sql => sql.Contains("TaskJournalItems", StringComparison.Ordinal));

        await fixture.ChangeTasksAsync(permission => permission.CanView = true);
        await fixture.ChangeCasesAsync(permission => permission.CanView = false);
        Assert.Equal(Miss, Serialize(await fixture.ReadAsync(session, "DEMO-01")));

        await fixture.ChangeCasesAsync(permission => permission.CanView = true);
        Assert.Equal(2, (await fixture.ReadAsync(session, "DEMO-01")).OpenTaskCount);
        fixture.RevokeCompany(1);
        Assert.Equal(Miss, Serialize(await fixture.ReadAsync(session, "DEMO-01")));
    }

    [Theory]
    [InlineData(false, true)]
    [InlineData(true, false)]
    public async Task SamePrincipalStopsReadingWhenUserIsDisabledOrApprovalIsRevoked(bool active, bool approved)
    {
        await using var fixture = await Fixture.CreateAsync();
        var session = Principal(1);
        Assert.Equal(2, (await fixture.ReadAsync(session, "DEMO-01")).OpenTaskCount);

        var user = await fixture.Db.Users.SingleAsync(item => item.Id == 1);
        user.IsActive = active;
        user.IsApproved = approved;
        await fixture.Db.SaveChangesAsync();

        Assert.Equal(Miss, Serialize(await fixture.ReadAsync(session, "DEMO-01")));
    }

    [Fact]
    public async Task VisibleEmptyCaseReturnsZeroAndAnEmptyList()
    {
        await using var fixture = await Fixture.CreateAsync();
        var empty = await fixture.ReadAsync(Principal(1), "ALPHA-EMPTY");

        Assert.Equal("found", empty.Status);
        Assert.Equal(0, empty.OpenTaskCount);
        Assert.Empty(empty.Tasks!);
        Assert.Equal(fixture.CaseLink(103), empty.Case!.Url);
    }

    [Fact]
    public async Task TaskLimitKeepsTheFullCountAndUsesASpecificOrderForEqualDeadlines()
    {
        await using var fixture = await Fixture.CreateAsync();
        await fixture.AddOpenTasksAsync();
        var result = await fixture.ReadAsync(Principal(1), "DEMO-01");

        Assert.Equal(7, result.OpenTaskCount);
        Assert.Equal(new[] { "Alpha early", "Extra 1010", "Extra 1011", "Alpha late", "Extra 1012" },
            result.Tasks!.Select(item => item.Title));
    }

    [Fact]
    public async Task AmbiguityShowsOnlyAllowedCasesAndNeverIncludesTaskCounts()
    {
        await using var fixture = await Fixture.CreateAsync();
        await fixture.AddVisibleDuplicateAsync();
        var result = await fixture.ReadAsync(Principal(1), "DEMO-01");

        Assert.Equal("choose_case", result.Status);
        Assert.Equal(new[] { fixture.CaseLink(101), fixture.CaseLink(104) }, result.Choices!.Select(option => option.Url));
        Assert.Null(result.OpenTaskCount);
        Assert.Null(result.Tasks);
    }

    [Fact]
    public async Task SharedCredentialsAndExternalCompanyOrRoleClaimsDoNotGrantAccess()
    {
        await using var fixture = await Fixture.CreateAsync();
        var shared = new ClaimsPrincipal(new ClaimsIdentity(
            [new Claim("client_id", "synthetic-service"), new Claim("company", "alpha")], "SyntheticClient"));
        Assert.Equal(Miss, Serialize(await fixture.ReadAsync(shared, "DEMO-01")));
        Assert.Equal(Miss, Serialize(await fixture.ReadAsync(null, "DEMO-01")));
        var unsigned = new ClaimsPrincipal(new ClaimsIdentity([new Claim(ClaimTypes.NameIdentifier, "1")]));
        Assert.Equal(Miss, Serialize(await fixture.ReadAsync(unsigned, "DEMO-01")));

        var principal = Principal(1, new Claim("company", "beta"), new Claim(ClaimTypes.Role, "admin"));
        Assert.Equal(Miss, Serialize(await fixture.ReadAsync(principal, "BETA-ONLY")));
        Assert.Equal(2, (await fixture.ReadAsync(principal, "DEMO-01")).OpenTaskCount);
    }

    private const string Miss = """{"status":"not_found","message":"Дело не найдено среди доступных"}""";
    private static DateTime Due(int day) => new(2030, 1, day, 8, 30, 0, DateTimeKind.Utc);

    private static ClaimsPrincipal Principal(int id, params Claim[] hints)
        => new(new ClaimsIdentity(
            new[] { new Claim(ClaimTypes.NameIdentifier, id.ToString()) }.Concat(hints), "SyntheticVerifiedEmployee"));

    private static string Serialize(Reply reply) => JsonSerializer.Serialize(reply, new JsonSerializerOptions(JsonSerializerDefaults.Web)
    {
        DefaultIgnoreCondition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull,
        Encoder = System.Text.Encodings.Web.JavaScriptEncoder.Create(
            System.Text.Unicode.UnicodeRanges.BasicLatin, System.Text.Unicode.UnicodeRanges.Cyrillic),
    });

    private sealed record CaseRef(string Number, string Title, string Url);
    private sealed record TaskRef(string Title, string Status, DateTime DueAt, string Url);
    private sealed record Reply(string Status, string? Message = null, CaseRef? Case = null,
        int? OpenTaskCount = null, List<TaskRef>? Tasks = null, List<CaseRef>? Choices = null);

    // This fixture combines the existing CRM queries with a controlled ownership map.
    // It is only an oracle for acceptance cases; it never hosts an MCP server or issues tokens.
    private sealed class Fixture(SqliteConnection connection, DbContextOptions<PaymentContext> options, SelectRecorder selects)
        : IAsyncDisposable
    {
        private readonly Dictionary<int, string> _memberCompanies = new() { [1] = "alpha", [2] = "alpha", [3] = "beta" };
        private readonly Dictionary<int, string> _caseCompanies =
            new() { [101] = "alpha", [102] = "alpha", [103] = "alpha", [201] = "beta", [202] = "beta" };
        private readonly Dictionary<int, string> _taskCompanies = new();
        public PaymentContext Db { get; } = new(options);
        public SelectRecorder Selects { get; } = selects;

        public static async Task<Fixture> CreateAsync()
        {
            var connection = new SqliteConnection("Data Source=:memory:");
            await connection.OpenAsync();
            var selects = new SelectRecorder();
            var options = new DbContextOptionsBuilder<PaymentContext>().UseSqlite(connection).AddInterceptors(selects).Options;
            var fixture = new Fixture(connection, options, selects);
            await fixture.Db.Database.EnsureCreatedAsync();
            foreach (var id in new[] { 1, 2, 3 })
            {
                fixture.Db.Users.Add(new User
                {
                    Id = id,
                    Email = $"employee-{id}@alice-pilot.example.invalid",
                    FullName = $"Employee {id}",
                    PasswordHash = "unused",
                    IsActive = true,
                    IsApproved = true,
                    Role = new Role
                    {
                        Name = $"pilot-role-{id}",
                        Permissions = new[] { RolePermissionCatalog.Cases, RolePermissionCatalog.Tasks }
                            .Select(section => new RolePermission { Section = section, CanView = true, ViewScope = DataVisibilityScope.Own })
                            .ToList(),
                    },
                });
            }

            fixture.Db.ClientCases.AddRange(
                NewCase(101, "DEMO-01", "Alpha case", 1),
                NewCase(102, "ALPHA-HIDDEN", "Alpha hidden case", 1, hidden: true),
                NewCase(103, "ALPHA-EMPTY", "Alpha empty case", 1),
                NewCase(201, "DEMO-01", "Beta case", 3),
                NewCase(202, "BETA-ONLY", "Beta private case", 3));
            fixture.AddTask(1001, 101, 1, "alpha", "Alpha early", 2, "new");
            fixture.AddTask(1002, 101, 1, "alpha", "Alpha late", 5, "inProgress");
            fixture.AddTask(1003, 101, 2, "alpha", "Alpha hidden task", 1, "new");
            fixture.AddTask(1004, 101, 1, "alpha", "Alpha complete", 1, "done");
            fixture.AddTask(1005, 101, 1, "alpha", "Alpha cancelled", 1, "cancelled");
            fixture.AddTask(2001, 201, 3, "beta", "Beta task", 3, "new");
            fixture.AddTask(2002, 202, 3, "beta", "Beta private task", 1, "new");
            await fixture.Db.SaveChangesAsync();
            return fixture;
        }

        public async Task<Reply> ReadAsync(ClaimsPrincipal? caller, string caseNumber)
        {
            if (caller?.Identity?.IsAuthenticated != true)
                return new("not_found", "Дело не найдено среди доступных");

            await using var db = new PaymentContext(options);
            var caseAccess = await db.ResolveSectionAccessAsync(caller, RolePermissionCatalog.Cases, requireApprovedUser: true);
            if (caseAccess?.Permission?.CanView != true ||
                !_memberCompanies.TryGetValue(caseAccess.Visibility.UserId, out var company))
                return new("not_found", "Дело не найдено среди доступных");

            var allowedCases = _caseCompanies.Where(pair => pair.Value == company).Select(pair => pair.Key).ToArray();
            var found = await db.ClientCases.ApplyClientCaseVisibility(caseAccess.Visibility).AsNoTracking()
                .Where(item => allowedCases.Contains(item.Id) && item.CaseNumber == caseNumber.Trim())
                .OrderBy(item => item.Id)
                .Select(item => new { item.Id, item.CaseNumber, item.Title })
                .ToListAsync();
            if (found.Count == 0) return new("not_found", "Дело не найдено среди доступных");
            var references = found.Select(item => new CaseRef(item.CaseNumber, item.Title, CaseLink(item.Id))).ToList();
            if (references.Count > 1) return new("choose_case", Choices: references);

            var taskAccess = await db.ResolveSectionAccessAsync(caller, RolePermissionCatalog.Tasks, requireApprovedUser: true);
            if (taskAccess?.Permission?.CanView != true)
                return new("tasks_restricted", Case: references[0]);

            var caseId = found[0].Id;
            var allowedTasks = _taskCompanies.Where(pair => pair.Value == company).Select(pair => pair.Key).ToArray();
            var query = db.TaskJournalItems.ApplyTaskVisibility(taskAccess.Visibility, db).AsNoTracking()
                .Where(task => task.ClientCaseId == caseId && allowedTasks.Contains(task.Id)
                    && (task.Status == null || (task.Status.ToLower() != "done" && task.Status.ToLower() != "cancelled")));
            var count = await query.CountAsync();
            var tasks = await query.OrderBy(task => task.DueAt).ThenBy(task => task.Id).Take(5)
                .Select(task => new { task.Id, task.Title, task.Status, task.DueAt }).ToListAsync();

            return new("found", Case: references[0], OpenTaskCount: count,
                Tasks: tasks.Select(task => new TaskRef(task.Title, task.Status,
                    DateTime.SpecifyKind(task.DueAt, DateTimeKind.Utc), TaskLink(task.Id))).ToList());
        }

        public async Task<int> CountInCrmAsync(ClaimsPrincipal user, int caseId)
        {
            await using var db = new PaymentContext(options);
            var controller = new TasksController(db, DispatchProxy.Create<INotificationService, NoNotifications>())
            { ControllerContext = Context(user) };
            var result = await controller.GetTaskListSummary(
                search: null, status: "all", type: null, assigneeUserId: null, from: null, to: null, clientCaseId: caseId);
            return Assert.IsType<TaskJournalListSummaryDto>(Assert.IsType<OkObjectResult>(result.Result).Value).Active;
        }

        public async Task<IActionResult> CrmCaseAsync(ClaimsPrincipal user, int caseId)
        {
            await using var db = new PaymentContext(options);
            var controller = new CasesV2Controller(db) { ControllerContext = Context(user) };
            return await controller.GetById(caseId, CancellationToken.None);
        }

        private static ControllerContext Context(ClaimsPrincipal user) => new()
        { HttpContext = new DefaultHttpContext { User = user } };

        public async Task AddMisassignedTasksAsync()
        {
            AddTask(1006, 101, 1, "beta", "Wrong company", 1, "new");
            AddTask(1007, 101, 1, null, "Missing company", 1, "new");
            await Db.SaveChangesAsync();
        }

        public async Task AddOpenTasksAsync()
        {
            foreach (var id in new[] { 1010, 1011, 1012, 1013, 1014 })
                AddTask(id, 101, 1, "alpha", $"Extra {id}", id < 1012 ? 2 : 6, "new");
            await Db.SaveChangesAsync();
        }

        public async Task AddVisibleDuplicateAsync()
        {
            _caseCompanies.Add(104, "alpha");
            Db.ClientCases.Add(NewCase(104, "DEMO-01", "Alpha second case", 1));
            await Db.SaveChangesAsync();
        }

        private void AddTask(int id, int caseId, int owner, string? company, string title, int day, string status)
        {
            if (company is not null) _taskCompanies.Add(id, company);
            Db.TaskJournalItems.Add(new TaskJournalItem
            {
                Id = id,
                ClientCaseId = caseId,
                AssigneeUserId = owner,
                AuthorUserId = owner,
                Title = title,
                DueAt = Due(day),
                Status = status,
            });
        }

        private static ClientCase NewCase(int id, string number, string title, int owner, bool hidden = false)
            => new()
            {
                Id = id,
                CaseNumber = number,
                Title = title,
                ResponsibleUserId = owner,
                IsHiddenFromExecutor = hidden,
                Client = new Client { Name = $"Synthetic client {id}", ResponsibleUserId = owner, IsActive = true },
            };

        public Task ChangeTasksAsync(Action<RolePermission> change) => ChangePermissionAsync(RolePermissionCatalog.Tasks, change);
        public Task ChangeCasesAsync(Action<RolePermission> change) => ChangePermissionAsync(RolePermissionCatalog.Cases, change);

        private async Task ChangePermissionAsync(string section, Action<RolePermission> change)
        {
            var user = await Db.Users.SingleAsync(item => item.Id == 1);
            var permission = await Db.RolePermissions.SingleAsync(item => item.RoleId == user.RoleId && item.Section == section);
            change(permission);
            await Db.SaveChangesAsync();
        }

        public void RevokeCompany(int userId) => _memberCompanies.Remove(userId);
        public string CaseLink(int id) => $"https://alice-pilot.example.invalid/cases/{id}";
        public string TaskLink(int id) => $"https://alice-pilot.example.invalid/tasks/{id}";

        public async ValueTask DisposeAsync()
        {
            await Db.DisposeAsync();
            await connection.DisposeAsync();
        }
    }

    private sealed class SelectRecorder : DbCommandInterceptor
    {
        public List<string> Commands { get; } = [];

        public override ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(DbCommand command,
            CommandEventData eventData, InterceptionResult<DbDataReader> result, CancellationToken cancellationToken = default)
        {
            Commands.Add(command.CommandText);
            return base.ReaderExecutingAsync(command, eventData, result, cancellationToken);
        }
    }

    public class NoNotifications : DispatchProxy
    {
        protected override object? Invoke(MethodInfo? targetMethod, object?[]? args)
            => throw new InvalidOperationException("Read scenarios must never send notifications.");
    }
}
