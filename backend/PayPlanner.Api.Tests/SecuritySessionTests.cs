using System.IdentityModel.Tokens.Jwt;
using System.Security.Claims;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using PayPlanner.Api.Controllers;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Security;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed class SecuritySessionTests : IAsyncLifetime
{
    private readonly SqliteConnection _connection = new("Data Source=:memory:");
    private readonly EphemeralDataProtectionProvider _keys = new();
    private readonly TestClock _clock = new();
    private readonly Accessor _accessor = new();
    private readonly PasswordHasher<User> _hasher = new();
    private PaymentContext _db = null!;
    private DbContextOptions<PaymentContext> _options = null!;
    private TotpService _totp = null!;
    private SessionSecurityService _security = null!;
    private AuthService _auth = null!;
    private static readonly CancellationToken Ct = CancellationToken.None;

    private sealed class Accessor : IHttpContextAccessor { public HttpContext? HttpContext { get; set; } }
    private sealed class Factory(DbContextOptions<PaymentContext> options) : IDbContextFactory<PaymentContext>
    {
        public PaymentContext CreateDbContext() => new(options);
    }

    private sealed class TestClock : TimeProvider
    {
        public DateTimeOffset Now = new(2026, 12, 14, 8, 0, 0, TimeSpan.Zero);
        public override DateTimeOffset GetUtcNow() => Now;
    }

    public async Task InitializeAsync()
    {
        await _connection.OpenAsync();
        _options = new DbContextOptionsBuilder<PaymentContext>().UseSqlite(_connection).Options;
        _db = new PaymentContext(_options, _accessor);
        await _db.Database.EnsureCreatedAsync();
        var role = new Role { Name = "user" };
        foreach (var id in new[] { 42, 43 })
        {
            var u = new User { Id = id, Email = $"{id}@example.test", FullName = $"Test {id}", IsActive = true, IsApproved = true, Role = role };
            u.PasswordHash = _hasher.HashPassword(u, "test password");
            _db.Users.Add(u);
        }
        await _db.SaveChangesAsync();
        _totp = new TotpService(_db, _keys, _clock);
        _security = new SessionSecurityService(_db, _accessor, _totp, _clock);
        var config = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
        {
            ["Jwt:Secret"] = Convert.ToHexString(System.Security.Cryptography.RandomNumberGenerator.GetBytes(48))
        }).Build();
        _auth = new AuthService(_db, config, null!, null!, _hasher, security: _security);
        Context('A');
    }

    public async Task DisposeAsync()
    {
        await _db.DisposeAsync();
        await _connection.DisposeAsync();
    }

    private SecurityController Context(char device, string? sid = null, int actor = 42, bool admin = false)
    {
        _db.ChangeTracker.Clear();
        var http = new DefaultHttpContext();
        http.Request.Scheme = "https";
        http.Request.Headers.Cookie = "__Host-pp-device=" + new string(device, 64);
        http.Connection.RemoteIpAddress = System.Net.IPAddress.Loopback;
        http.Request.Headers.UserAgent = "Chrome/120 Windows";
        var identity = new ClaimsIdentity([new(ClaimTypes.NameIdentifier, actor.ToString()),
            new(ClaimTypes.Role, admin ? "admin" : "user"), AuthSessionClaims.CreateTokenVersionClaim(0)], "Test");
        if (sid != null) identity.AddClaim(new Claim(AuthSessionClaims.SessionIdClaimType, sid));
        http.User = new ClaimsPrincipal(identity);
        _accessor.HttpContext = http;
        return new SecurityController(_db, _security, _totp, _clock) { ControllerContext = new() { HttpContext = http } };
    }

    private async Task<bool> Valid() => (await new CurrentUserClaimsTransformation(new Factory(_options), _accessor, _clock)
        .TransformAsync(_accessor.HttpContext!.User)).Identity!.IsAuthenticated;

    private static string Id(LoginResponse? result)
        => new JwtSecurityTokenHandler().ReadJwtToken(result!.Token).Claims.Single(x => x.Type == AuthSessionClaims.SessionIdClaimType).Value;

    private Task<LoginResponse?> Login(int id = 42) => _auth.LoginAsync($"{id}@example.test", "test password", Ct);

    [Fact]
    public async Task ChangedZoneRequiresNewLoginAndUsesInclusiveStartAndExclusiveEnd()
    {
        // 08:00 UTC is 11:00 in the default zone, exactly 15:00 in Novosibirsk.
        var old = Id(await Login());
        var ctl = Context('A', old);
        Assert.IsType<OkObjectResult>(await ctl.Configure(new(5, false, true, true, false, false, true, 8, 15), Ct));
        Assert.IsType<NoContentResult>(await ctl.ChangePin(new("042718"), Ct));
        var settings = new UserSettingsController(_db, _clock) { ControllerContext = ctl.ControllerContext };
        var changed = await settings.Initialize(CalendarTimeZoneHelper.UserTimeZoneSettingKey, new() { Value = "Asia/Novosibirsk" });
        Assert.IsType<OkObjectResult>(changed.Result);
        Context('A', old);
        Assert.False(await Valid());
        Context('A');
        await Assert.ThrowsAsync<SignInDeniedException>(() => Login());
        _clock.Now = new DateTimeOffset(2026, 12, 15, 0, 59, 59, TimeSpan.Zero);
        Context('A');
        await Assert.ThrowsAsync<SignInDeniedException>(() => Login());
        _clock.Now = _clock.Now.AddSeconds(1);
        Context('A');
        var current = Id(await Login());
        Assert.NotEqual(old, current);
        Context('A', current);
        Assert.True(await Valid());
        var prior = Context('A', old);
        Assert.False(await Valid());
        Assert.IsType<UnauthorizedResult>(await prior.Unlock(new("042718"), Ct));
        Assert.Null(await _auth.RefreshSessionAsync(42, 0, Ct));
    }

    [Fact]
    public async Task LoginRefreshTargetedRevocationAndGlobalLogoutAreDifferentOperations()
    {
        var sid = Id(await Login());
        Context('A', sid);
        Assert.True(await Valid());
        Assert.Equal(sid, Id(await _auth.RefreshSessionAsync(42, 0, Ct)));
        Context('B');
        var other = Id(await Login());
        Assert.NotEqual(sid, other);
        var ctl = Context('B', other);
        Assert.IsType<NoContentResult>(await ctl.Revoke(sid, Ct));
        Context('A', sid);
        Assert.False(await Valid());
        Assert.Null(await _auth.RefreshSessionAsync(42, 0, Ct));
        Context('B', other);
        Assert.True(await Valid());
        Assert.True(await _auth.RevokeSessionsAsync(42, 0, Ct));
        Assert.False(await Valid());
        Assert.Equal(2, await _db.SecurityEvents.CountAsync(x => x.Kind == "login"));
        Assert.Single(await _db.SecurityEvents.Where(x => x.Kind == "logout").ToListAsync());
        Assert.Empty(await _db.SecuritySessions.Where(x => x.EndedAt == null).ToListAsync());
    }

    [Fact]
    public async Task LegacyBearerIsUpgradedOnlyOnceAndCannotUndoRevocation()
    {
        Assert.True(await Valid());
        var sid = Id(await _auth.RefreshSessionAsync(42, 0, Ct));
        Context('A');
        Assert.False(await Valid());
        Context('B');
        var admin = Context('B', Id(await Login(43)), 43, true);
        Assert.IsType<NoContentResult>(await admin.Revoke(sid, Ct));
        var target = await _db.SecurityEvents.SingleAsync(x => x.UserId == 42 && x.Kind == "revoked");
        Assert.Equal(sid, target.SessionId);
        Assert.Null(target.Ip);
        Assert.Null(target.Browser);
        Context('A');
        await Assert.ThrowsAsync<SignInDeniedException>(() => _auth.RefreshSessionAsync(42, 0, Ct));
        Assert.False(await _db.SecuritySessions.AnyAsync(s => s.UserId == 42 && s.EndedAt == null));
    }

    [Fact]
    public async Task ASharedAddressAndBrowserVersionDoNotProveSwitchButCookieDoes()
    {
        var first = Id(await Login());
        _clock.Now = _clock.Now.AddMinutes(1);
        Context('B');
        await Login(43);
        Assert.False(await _db.SecurityEvents.AnyAsync(x => x.Kind == "switch"));
        _clock.Now = _clock.Now.AddMinutes(1);
        Context('A');
        var next = Id(await Login(43));
        var changed = await _db.SecurityEvents.SingleAsync(x => x.Kind == "switch");
        Assert.Equal(next, changed.SessionId);
        Assert.True(changed.Alert);
        Assert.Equal(43, changed.UserId);
        Context('A', first);
        Assert.False(await Valid());
        var controller = Context('A', next, 43);
        Assert.IsType<NotFoundResult>(await controller.Revoke(first, Ct));
        Assert.IsType<ForbidResult>(await controller.RevokeAll(42, Ct));
        Assert.IsType<ForbidResult>(await controller.ReviewAlert(changed.Id, new("a", false), Ct));
    }

    [Fact]
    public async Task NoActiveSessionOrProfileBeforeSecondFactorForPasswordAndExternal()
    {
        _clock.Now = DateTimeOffset.FromUnixTimeSeconds(59);
        _db.SecurityTotps.Add(new SecurityTotp
        {
            UserId = 42,
            EnabledAt = DateTime.UnixEpoch,
            Version = Guid.NewGuid(),
            ProtectedSecret = Convert.ToBase64String(_keys.CreateProtector("PayPlanner.Security.Totp.v1", "42")
                .Protect("12345678901234567890"u8.ToArray()))
        });
        await _db.SaveChangesAsync();
        var result = await Login();
        Assert.StartsWith("challenge.", result!.Token);
        Assert.Null(result.User);
        var external = await _auth.BuildLoginResponseAsync(await _db.Users.SingleAsync(u => u.Id == 42), Ct, "telegram");
        Assert.StartsWith("challenge.", external.Token);
        Assert.Null(external.User);
        Assert.False(await _db.SecuritySessions.AnyAsync());
        Assert.Null(await _db.Users.Where(u => u.Id == 42).Select(u => u.LastLoginAt).SingleAsync());
        var input = new SecurityController.Verification(result.Token, "287082");
        Assert.IsType<UnauthorizedResult>(await Context('B').Verify(input, _auth, Ct));
        var controller = Context('A');
        var confirmed = Assert.IsType<LoginResponse>(Assert.IsType<OkObjectResult>(await controller.Verify(input, _auth, Ct)).Value);
        Assert.Equal(42, confirmed.User.Id);
        Assert.NotEmpty(Id(confirmed));
        Assert.IsType<UnauthorizedResult>(await controller.Verify(input, _auth, Ct));
        _clock.Now = _clock.Now.AddMinutes(6);
        Assert.Null(await _security.ResolveChallenge(external.Token, Ct));
    }

    [Fact]
    public async Task TrustIsScopedAndChangingPoliciesCannotLeaveLegacyAuthorizationsAlive()
    {
        var sid = Id(await Login());
        var ctl = Context('A', sid);
        var device = _security.Device(false)!;
        Assert.IsType<NoContentResult>(await ctl.UpdateDevice(device, new(42, "Office", true, false), Ct));
        Assert.IsType<OkObjectResult>(await ctl.Configure(new(0, false, true, true, true, false, false, 8, 18), Ct));
        Context('B');
        Assert.False(await Valid());
        await Assert.ThrowsAsync<SignInDeniedException>(() => Login());
        Assert.True(await _db.SecurityEvents.AnyAsync(x => x.Kind == "denied"));
        Context('A');
        Assert.NotEmpty(Id(await Login()));
    }

    [Fact]
    public async Task UnknownUserAndBadPasswordPersistFailuresWithoutCredentials()
    {
        for (var i = 0; i < 5; i++)
            Assert.Null(await _auth.LoginAsync("unknown@example.test", "not logged", Ct));
        Assert.Null(await _auth.LoginAsync("42@example.test", "not logged", Ct));
        var failures = await _db.SecurityEvents.Where(e => e.Kind == "failed").ToListAsync();
        Assert.Equal(6, failures.Count);
        Assert.Contains(failures, e => e.Alert && e.UserId == null);
        Assert.Contains(failures, e => e.UserId == 42);
        Assert.DoesNotContain(failures, e => e.Detail!.Contains('@') || e.Detail.Contains("not logged"));
    }

    [Fact]
    public async Task ObjectAuditIsAttributedOnlyToTheAuthenticatedActorsSession()
    {
        var sid = Id(await Login());
        Context('A', sid);
        var own = new ObjectAuditEvent { ObjectType = "task", ObjectId = 1, ActorUserId = 42, Action = "Updated", CreatedAt = DateTime.UtcNow };
        var other = new ObjectAuditEvent { ObjectType = "task", ObjectId = 2, ActorUserId = 43, Action = "Updated", CreatedAt = DateTime.UtcNow };
        _db.ObjectAuditEvents.AddRange(own, other);
        await _db.SaveChangesAsync();
        Assert.Equal(sid, own.SessionId);
        Assert.Null(other.SessionId);
    }
}
