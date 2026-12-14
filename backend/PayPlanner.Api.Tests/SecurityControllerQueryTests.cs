using System.Data.Common;
using System.Security.Claims;
using System.Text.Json;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using PayPlanner.Api.Controllers;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services.Security;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed class SecurityControllerQueryTests : IAsyncLifetime
{
    private const int Owner = 42, Other = 43, Admin = 44, Disabled = 45, Pending = 46;
    private const string DeviceId = "shared-browser";
    private static readonly DateTime Now = new(2026, 12, 14, 6, 0, 0, DateTimeKind.Utc);
    private readonly SqliteConnection _connection = new("Data Source=:memory:");
    private readonly QueryCounter _counter = new();
    private PaymentContext _db = null!;

    public async Task InitializeAsync()
    {
        await _connection.OpenAsync();
        var options = new DbContextOptionsBuilder<PaymentContext>().UseSqlite(_connection)
            .AddInterceptors(_counter).Options;
        _db = new PaymentContext(options, useObjectAuditModel: false);
        await _db.Database.EnsureCreatedAsync();
        var role = new Role { Name = "user" };
        foreach (var id in new[] { Owner, Other, Admin, Disabled, Pending })
            _db.Users.Add(new User
            {
                Id = id,
                Email = $"security-query-{id}@example.test",
                FullName = $"Employee {id}",
                PasswordHash = "test",
                Role = id == Admin ? new Role { Name = "admin" } : role,
                IsActive = id != Disabled,
                IsApproved = id != Pending,
                AuthTokenVersion = 3,
            });
        foreach (var id in new[] { Owner, Other })
            _db.SecurityDevices.Add(new SecurityDevice
            {
                UserId = id,
                DeviceId = DeviceId,
                Name = $"Browser {id}",
                FirstSeenAt = Now.AddDays(-1),
                LastSeenAt = Now,
            });
        await _db.SaveChangesAsync();
    }

    public async Task DisposeAsync()
    {
        await _db.DisposeAsync();
        await _connection.DisposeAsync();
    }

    private SecurityController Controller(int id)
    {
        var clock = new FixedClock();
        var context = new DefaultHttpContext
        {
            User = new ClaimsPrincipal(new ClaimsIdentity(
            [
                new Claim(ClaimTypes.NameIdentifier, id.ToString()),
                new Claim(ClaimTypes.Role, id == Admin ? "admin" : "user"),
            ], "test")),
        };
        var totp = new TotpService(_db, new EphemeralDataProtectionProvider(), clock);
        var security = new SessionSecurityService(_db, new HttpContextAccessor { HttpContext = context }, totp, clock);
        return new SecurityController(_db, security, totp, clock)
        {
            ControllerContext = new ControllerContext { HttpContext = context },
        };
    }

    private static JsonElement Body(IActionResult result)
        => JsonSerializer.SerializeToElement(Assert.IsType<OkObjectResult>(result).Value, JsonSerializerOptions.Web);

    private static SecuritySession Session(int userId, string id) => new()
    {
        Id = id,
        UserId = userId,
        DeviceId = DeviceId,
        TokenVersion = 3,
        StartedAt = Now.AddHours(-1),
        LastSeenAt = Now,
        ExpiresAt = Now.AddHours(1),
    };

    private static SecurityEvent Event(int? userId, string kind, DateTime at) => new()
    {
        UserId = userId,
        DeviceId = DeviceId,
        At = at,
        Kind = kind,
    };

    [Fact]
    public async Task SharedBrowserDoesNotExposeOtherEmployeesOrReviewNotes()
    {
        var reviewed = Event(Owner, "switch", Now);
        reviewed.SessionId = "mine";
        reviewed.Alert = true;
        reviewed.Muted = true;
        reviewed.ReviewerId = Admin;
        reviewed.ReviewedAt = Now;
        reviewed.Comment = "private review";
        _db.SecurityEvents.AddRange(reviewed, Event(Other, "login", Now), Event(null, "failed", Now));
        _db.SecuritySessions.AddRange(Session(Owner, "mine"), Session(Other, "theirs"));
        await _db.SaveChangesAsync();
        var employee = Controller(Owner);
        var own = new SecurityListQuery { DeviceId = DeviceId };
        var events = Body(await employee.GetEvents(own, default));
        var sessions = Body(await employee.GetSessions(own, default));
        var devices = Body(await employee.GetDevices(own, default));
        foreach (var response in new[] { events, sessions, devices })
        {
            Assert.Equal(1, response.GetProperty("total").GetInt32());
            var item = Assert.Single(response.GetProperty("items").EnumerateArray());
            Assert.Equal(Owner, item.GetProperty("userId").GetInt32());
            Assert.Equal("Employee 42", item.GetProperty("userName").GetString());
        }
        var entry = events.GetProperty("items")[0];
        Assert.Equal("Browser 42", entry.GetProperty("deviceName").GetString());
        Assert.Equal(JsonValueKind.Null, entry.GetProperty("reviewedBy").ValueKind);
        Assert.Equal(JsonValueKind.Null, entry.GetProperty("comment").ValueKind);
        Assert.False(entry.GetProperty("muted").GetBoolean());
        Assert.Equal(DateTimeKind.Utc, entry.GetProperty("at").GetDateTime().Kind);
        Assert.Equal("Browser 42", sessions.GetProperty("items")[0].GetProperty("deviceName").GetString());
        Assert.Equal("Browser 42", devices.GetProperty("items")[0].GetProperty("name").GetString());

        var foreign = new SecurityListQuery { UserId = Other };
        Assert.IsType<ForbidResult>(await employee.GetEvents(foreign, default));
        Assert.IsType<ForbidResult>(await employee.GetSessions(foreign, default));
        Assert.IsType<ForbidResult>(await employee.GetDevices(foreign, default));
        Assert.IsType<ForbidResult>(await employee.GetSummary(default));
        Assert.IsType<ForbidResult>(await employee.GetSecurityUsers(default));
        var otherSession = new SecurityListQuery { SessionId = "theirs" };
        Assert.Equal(0, Body(await employee.GetDevices(otherSession, default)).GetProperty("total").GetInt32());
        Assert.Equal(0, Body(await employee.GetSessions(otherSession, default)).GetProperty("total").GetInt32());

        var admin = Controller(Admin);
        Assert.Equal(3, Body(await admin.GetEvents(own, default)).GetProperty("total").GetInt32());
        var alerts = Body(await admin.GetEvents(new SecurityListQuery { AlertsOnly = true }, default));
        var alert = Assert.Single(alerts.GetProperty("items").EnumerateArray());
        Assert.Equal("private review", alert.GetProperty("comment").GetString());
        Assert.True(alert.GetProperty("muted").GetBoolean());
        Assert.Equal("Employee 44", alert.GetProperty("reviewedBy").GetString());
    }

    [Fact]
    public async Task EventFiltersUseHalfOpenUtcIntervalAndStableBoundedPagesWithoutPerRowQueries()
    {
        var start = Now.AddHours(-1);
        for (var i = 0; i < 102; i++)
        {
            var item = Event(Owner, "login", start);
            item.SessionId = "selected";
            _db.SecurityEvents.Add(item);
        }
        foreach (var item in new[]
        {
            Event(Owner, "login", start.AddSeconds(-1)), Event(Owner, "login", Now),
            Event(Owner, "logout", start), Event(Other, "login", start),
        })
        {
            item.SessionId = "selected";
            _db.SecurityEvents.Add(item);
        }
        _db.SecurityEvents.Add(Event(Owner, "login", start));
        await _db.SaveChangesAsync();
        var admin = Controller(Admin);
        var filter = new SecurityListQuery
        {
            From = new DateTimeOffset(start).ToOffset(TimeSpan.FromHours(7)),
            To = Now,
            UserId = Owner,
            DeviceId = DeviceId,
            SessionId = "selected",
            Kind = "login",
            PageSize = 500,
        };
        _counter.Reads = 0;
        var first = Body(await admin.GetEvents(filter, default));
        Assert.Equal(2, _counter.Reads);
        Assert.Equal(102, first.GetProperty("total").GetInt32());
        Assert.Equal(100, first.GetProperty("items").GetArrayLength());
        filter.Page = 2;
        var second = Body(await admin.GetEvents(filter, default));
        Assert.Equal(2, second.GetProperty("items").GetArrayLength());
        Assert.True(first.GetProperty("items")[99].GetProperty("id").GetInt64()
            > second.GetProperty("items")[0].GetProperty("id").GetInt64());
        filter.Page = int.MaxValue;
        Assert.Empty(Body(await admin.GetEvents(filter, default)).GetProperty("items").EnumerateArray());
        filter.To = start;
        Assert.IsType<BadRequestObjectResult>(await admin.GetEvents(filter, default));
    }

    [Fact]
    public async Task ActiveSessionsAndSummaryUseExpiryLockAccountAndTokenVersionWithDistinctDevices()
    {
        var valid = Session(Owner, "valid");
        valid.LockedAt = Now.AddMinutes(1);
        var locked = Session(Owner, "locked");
        locked.LockedAt = Now;
        var cutoff = Session(Owner, "cutoff");
        cutoff.PinUntil = Now;
        var ended = Session(Owner, "ended");
        ended.EndedAt = Now;
        var expired = Session(Owner, "expired");
        expired.ExpiresAt = Now;
        var revoked = Session(Owner, "revoked");
        revoked.TokenVersion--;
        _db.SecuritySessions.AddRange(valid, locked, cutoff, ended, expired, revoked, Session(Owner, "another"),
            Session(Disabled, "disabled"), Session(Pending, "pending"));
        var pending = Event(Other, "outsideHours", Now.AddDays(-2));
        pending.Alert = true;
        var muted = Event(Owner, "switch", Now);
        muted.Alert = muted.Muted = true;
        var reviewed = Event(Owner, "failed", Now.AddHours(-1));
        reviewed.Alert = true;
        reviewed.ReviewedAt = Now;
        _db.SecurityEvents.AddRange(pending, muted, reviewed, Event(null, "failed", Now),
            Event(Owner, "login", Now.AddHours(-24)), Event(Other, "login", Now.AddHours(-25)),
            Event(Other, "switch", Now.AddHours(1)));
        await _db.SaveChangesAsync();
        var controller = Controller(Admin);
        var filter = new SecurityListQuery { ActiveOnly = true };
        Assert.Equal(2, Body(await controller.GetSessions(filter, default)).GetProperty("total").GetInt32());
        Assert.Equal(1, Body(await controller.GetDevices(filter, default)).GetProperty("total").GetInt32());
        var sessions = Body(await controller.GetSessions(new SecurityListQuery(), default));
        Assert.All(sessions.GetProperty("items").EnumerateArray(), item =>
            Assert.Equal(item.GetProperty("id").GetString() is "valid" or "another", item.GetProperty("active").GetBoolean()));
        var summary = Body(await controller.GetSummary(default));
        Assert.Equal(2, summary.GetProperty("activeSessions").GetInt32());
        Assert.Equal(1, summary.GetProperty("activeUsers").GetInt32());
        Assert.Equal(1, summary.GetProperty("devices").GetInt32());
        Assert.Equal(1, summary.GetProperty("unreviewed").GetInt32());
        Assert.Equal(2, summary.GetProperty("failedLogins").GetInt32());
        Assert.Equal(1, summary.GetProperty("logins").GetInt32());
        Assert.Equal(1, summary.GetProperty("switches").GetInt32());
    }

    [Fact]
    public async Task UsersExposeEnforcedRulesAndConfirmedTotpOnly()
    {
        _db.SecurityPreferences.AddRange(
            new SecurityPreference { UserId = Owner, TrustedOnly = true, SingleSession = true },
            new SecurityPreference { UserId = Other, EnforcedTrustedOnly = true, EnforcedSingleSession = true, EnforcedTotp = true });
        _db.SecurityTotps.AddRange(
            new SecurityTotp { UserId = Owner, ProtectedSecret = "hidden", SetupExpiresAt = Now.AddMinutes(5) },
            new SecurityTotp { UserId = Other, ProtectedSecret = "hidden", EnabledAt = Now });
        await _db.SaveChangesAsync();
        var users = Body(await Controller(Admin).GetSecurityUsers(default));
        Assert.DoesNotContain("hidden", users.GetRawText());
        foreach (var id in new[] { Owner, Other, Admin })
        {
            var user = Assert.Single(users.EnumerateArray(), item => item.GetProperty("id").GetInt32() == id);
            foreach (var name in new[] { "trustedOnly", "singleSession", "requireTotp", "totpEnabled" })
                Assert.Equal(id == Other, user.GetProperty(name).GetBoolean());
        }
    }

    [Fact]
    public async Task ObjectActivityRequiresAdminSessionAndMatchingActorAndOmitsAuditPayloads()
    {
        _db.SecuritySessions.Add(Session(Owner, "selected"));
        foreach (var (id, session) in new[] { (Owner, "selected"), (Other, "selected"), (Owner, "different") })
            _db.ObjectAuditEvents.Add(new ObjectAuditEvent
            {
                SessionId = session,
                ActorUserId = id,
                ActorUserName = "private actor",
                CreatedAt = Now,
                ObjectId = 902,
                ObjectType = "client-case",
                Action = "Updated",
                Description = "private description",
                MetadataJson = "{\"private\":true}",
            });
        await _db.SaveChangesAsync();
        var admin = Controller(Admin);
        var query = new SecurityListQuery { Kind = "activity", UserId = Owner };
        Assert.IsType<BadRequestObjectResult>(await admin.GetEvents(query, default));
        query.SessionId = "selected";
        Assert.IsType<ForbidResult>(await Controller(Owner).GetEvents(query, default));
        var response = Body(await admin.GetEvents(query, default));
        var item = Assert.Single(response.GetProperty("items").EnumerateArray());
        Assert.DoesNotContain("private", item.GetRawText());
        Assert.Equal("activity", item.GetProperty("kind").GetString());
        Assert.Equal("Дело № 902 · Изменение", item.GetProperty("detail").GetString());
        query.UserId = Other;
        Assert.Equal(0, Body(await admin.GetEvents(query, default)).GetProperty("total").GetInt32());
    }

    private sealed class FixedClock : TimeProvider
    {
        public override DateTimeOffset GetUtcNow() => new(Now);
    }

    private sealed class QueryCounter : DbCommandInterceptor
    {
        public int Reads { get; set; }
        public override ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(
            DbCommand command, CommandEventData eventData, InterceptionResult<DbDataReader> result,
            CancellationToken ct = default)
        {
            Reads++;
            return ValueTask.FromResult(result);
        }
    }
}
