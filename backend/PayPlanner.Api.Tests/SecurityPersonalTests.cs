using System.Net;
using System.Net.Http.Json;
using System.Security.Claims;
using System.Security.Cryptography;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using PayPlanner.Api.Controllers;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Security;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed class SecurityPersonalTests : IAsyncLifetime
{
    private const int Actor = 42;
    private const string SessionId = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    private const string Pin = "042718";
    private static readonly string Cookie = new('A', 64);
    private static readonly string DeviceId = Convert.ToHexString(SHA256.HashData(Encoding.ASCII.GetBytes(Cookie)));
    // 17:00 in Novosibirsk. The 18:00 boundary is one hour away, midnight is seven hours away.
    private static readonly DateTime Start = new(2026, 12, 14, 10, 0, 0, DateTimeKind.Utc);
    private static readonly SecurityController.Personal Personal = new(
        IdleMinutes: 5, DailyReauth: false, NotifyNewDevice: true, NotifySwitch: true,
        TrustedOnly: false, SingleSession: false, RestrictHours: false, AccessStart: 8, AccessEnd: 18);
    private readonly Clock _clock = new();
    private readonly SqliteConnection _connection = new("Data Source=:memory:");
    private PaymentContext _db = null!;
    private TestServer _server = null!;
    private HttpClient _client = null!;

    public async Task InitializeAsync()
    {
        await _connection.OpenAsync();
        var factory = new ContextFactory(new DbContextOptionsBuilder<PaymentContext>().UseSqlite(_connection).Options);
        _db = factory.CreateDbContext();
        await _db.Database.EnsureCreatedAsync();
        _db.Users.Add(new User
        {
            Id = Actor,
            Email = "personal@example.test",
            FullName = "Test",
            Role = new Role { Name = "user" },
            PasswordHash = "test",
            IsActive = true,
            IsApproved = true,
            AuthTokenVersion = 3,
        });
        _db.UserSettings.Add(new UserSetting
        {
            UserId = Actor,
            Key = CalendarTimeZoneHelper.UserTimeZoneSettingKey,
            Value = "Asia/Novosibirsk",
        });
        _db.SecurityDevices.Add(new SecurityDevice
        {
            UserId = Actor,
            DeviceId = DeviceId,
            FirstSeenAt = Start,
            LastSeenAt = Start,
        });
        _db.SecuritySessions.Add(new SecuritySession
        {
            Id = SessionId,
            UserId = Actor,
            DeviceId = DeviceId,
            TokenVersion = 3,
            FreshLogin = true,
            StartedAt = Start,
            LastSeenAt = Start,
            ExpiresAt = Start.AddDays(7),
        });
        await _db.SaveChangesAsync();
        _db.ChangeTracker.Clear();

        _server = new TestServer(new WebHostBuilder()
            .UseSetting("BackgroundServices:Enabled", "false").UseSetting("Email:Enabled", "false")
            .ConfigureServices(services =>
            {
                services.AddLogging();
                services.AddHttpContextAccessor();
                services.AddSingleton<TimeProvider>(_clock);
                services.AddSingleton<IDataProtectionProvider>(new EphemeralDataProtectionProvider());
                services.AddSingleton<IDbContextFactory<PaymentContext>>(factory);
                services.AddScoped(_ => factory.CreateDbContext());
                services.AddScoped<TotpService>();
                services.AddScoped<SessionSecurityService>();
                services.AddScoped<CurrentUserClaimsTransformation>();
                services.AddAuthentication("personal-test")
                    .AddScheme<AuthenticationSchemeOptions, TestIdentity>("personal-test", _ => { });
                services.AddAuthorization();
                services.AddRateLimiter(AuthRateLimitPolicies.AddPolicies);
                services.AddControllers().AddApplicationPart(typeof(SecurityController).Assembly);
            })
            .Configure(app =>
            {
                app.UseRouting();
                app.UseRateLimiter();
                app.UseAuthentication();
                app.UseAuthorization();
                app.UseEndpoints(routes => routes.MapControllers());
            }));
        _client = _server.CreateClient();
        _client.BaseAddress = new Uri("https://localhost/api/security/");
        SetDeviceCookie(Cookie);
    }

    public async Task DisposeAsync()
    {
        _client.Dispose();
        _server.Dispose();
        await _db.DisposeAsync();
        await _connection.DisposeAsync();
    }

    private void SetDeviceCookie(string value)
    {
        _client.DefaultRequestHeaders.Remove("Cookie");
        _client.DefaultRequestHeaders.Add("Cookie", $"__Host-pp-device={value}");
    }

    private Task<SecuritySession> SessionAsync()
        => _db.SecuritySessions.AsNoTracking().SingleAsync(item => item.Id == SessionId);

    private async Task<HttpStatusCode> SendPin(string path, string? pin = Pin)
    {
        using var result = await _client.PostAsJsonAsync(path, new { pin });
        return result.StatusCode;
    }

    private async Task<HttpStatusCode> Configure(SecurityController.Personal personal)
    {
        using var response = await _client.PutAsJsonAsync("me", personal);
        return response.StatusCode;
    }

    [Theory]
    [InlineData(true, false)]
    [InlineData(false, true)]
    [InlineData(false, false)]
    public async Task EffectiveTimeZoneChangeEndsOnlySessionsWithLocalTimeRules(bool restrict, bool daily)
    {
        Assert.Equal(HttpStatusCode.OK, await Configure(Personal with { DailyReauth = daily, RestrictHours = restrict }));
        Assert.Equal(HttpStatusCode.NoContent, await SendPin("pin"));
        const string path = "/api/user-settings/profile.timeZoneId";
        // A delayed default and an unchanged explicit setting must preserve the current session.
        using var ignored = await _client.PutAsJsonAsync(path + "/initialize", new { value = "Asia/Irkutsk" });
        Assert.Equal(HttpStatusCode.OK, ignored.StatusCode);
        using var same = await _client.PutAsJsonAsync(path, new { value = "Asia/Novosibirsk" });
        Assert.Equal(HttpStatusCode.OK, same.StatusCode);
        Assert.Null((await SessionAsync()).EndedAt);
        using var changed = await _client.PutAsJsonAsync(path, new { value = "Asia/Irkutsk" });
        Assert.Equal(HttpStatusCode.OK, changed.StatusCode);
        var session = await SessionAsync();
        Assert.Equal(restrict || daily ? Start : (DateTime?)null, session.EndedAt);
        using var state = await _client.GetAsync("me");
        Assert.Equal(restrict || daily ? HttpStatusCode.Unauthorized : HttpStatusCode.OK, state.StatusCode);
        _clock.Now = Start.AddMinutes(6);
        Assert.Equal(restrict || daily ? HttpStatusCode.Unauthorized : HttpStatusCode.OK, await SendPin("unlock"));
    }

    [Fact]
    public async Task BackgroundReadsDoNotRenewSessionAndActivityOnlyExtendsUnexpiredIdleDeadline()
    {
        Assert.Equal(HttpStatusCode.OK, await Configure(Personal));
        _clock.Now = Start.AddMinutes(4);
        using var state = await _client.GetAsync("me");
        Assert.Equal(HttpStatusCode.OK, state.StatusCode);
        var body = await state.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal(Start.AddMinutes(5), body.GetProperty("lockedAt").GetDateTime());
        using var sessions = await _client.GetAsync("sessions");
        Assert.Equal(HttpStatusCode.OK, sessions.StatusCode);
        var unchanged = await SessionAsync();
        Assert.Equal(Start, unchanged.LastSeenAt);
        Assert.Equal(Start.AddMinutes(5), unchanged.LockedAt);
        using var activity = await _client.PostAsync("activity", null);
        Assert.Equal(HttpStatusCode.OK, activity.StatusCode);
        var updated = await SessionAsync();
        Assert.Equal(_clock.Now, updated.LastSeenAt);
        Assert.Equal(Start.AddMinutes(9), updated.LockedAt);
        Assert.Equal(Start.AddDays(7), updated.ExpiresAt);

        _clock.Now = Start.AddMinutes(9);
        using var expired = await _client.PostAsync("activity", null);
        Assert.Equal(HttpStatusCode.Unauthorized, expired.StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, (await _client.GetAsync("me")).StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, await SendPin("unlock"));
        Assert.Equal(updated.LastSeenAt, (await SessionAsync()).LastSeenAt);
    }

    [Fact]
    public async Task PinIsBoundToDeviceAndLockoutSurvivesRequestsWithoutResettingLoginTime()
    {
        Assert.Equal(HttpStatusCode.OK, await Configure(Personal));
        foreach (var invalid in new[] { null, "12345", "1234567890123", "00000a", "１２３４５６" })
            Assert.Equal(HttpStatusCode.BadRequest, await SendPin("pin", invalid));
        Assert.Equal(HttpStatusCode.NoContent, await SendPin("pin"));
        var prefs = await _db.SecurityPreferences.AsNoTracking().SingleAsync();
        Assert.NotNull(prefs.PinHash);
        Assert.NotEqual(Pin, prefs.PinHash);
        Assert.Equal(HttpStatusCode.Unauthorized, await SendPin("unlock"));
        _clock.Now = Start.AddMinutes(5);
        SetDeviceCookie(new string('B', 64));
        Assert.Equal(HttpStatusCode.Unauthorized, await SendPin("unlock"));
        SetDeviceCookie(Cookie);
        for (var i = 0; i < 4; i++)
            Assert.Equal(HttpStatusCode.BadRequest, await SendPin("unlock", "000000"));
        Assert.Equal(HttpStatusCode.TooManyRequests, await SendPin("unlock", "000000"));
        _clock.Now = Start.AddMinutes(20).AddSeconds(-1);
        Assert.Equal(HttpStatusCode.TooManyRequests, await SendPin("unlock"));
        Assert.Equal(Start, (await SessionAsync()).LastSeenAt);

        _clock.Now = Start.AddMinutes(20);
        Assert.Equal(HttpStatusCode.OK, await SendPin("unlock"));
        var unlocked = await SessionAsync();
        Assert.Equal(Start, unlocked.StartedAt);
        Assert.Equal(_clock.Now, unlocked.LastSeenAt);
        Assert.Equal(_clock.Now.AddMinutes(5), unlocked.LockedAt);
        Assert.Equal(HttpStatusCode.Forbidden, await SendPin("pin", ""));
        var history = await _db.SecurityEvents.AsNoTracking().ToListAsync();
        Assert.Single(history, item => item.Kind == "unlock");
        Assert.Single(history, item => item.Kind == "failed" && item.Alert);
        Assert.DoesNotContain(history, item => item.Detail?.Contains(Pin, StringComparison.Ordinal) == true);
    }

    [Theory]
    [InlineData(true, false, 7)]
    [InlineData(false, true, 1)]
    [InlineData(true, true, 1)]
    public async Task PinCannotExtendLocalMidnightOrEndOfAccessWindow(bool daily, bool restrict, int hours)
    {
        Assert.Equal(HttpStatusCode.OK, await Configure(Personal with { DailyReauth = daily, RestrictHours = restrict }));
        Assert.Equal(HttpStatusCode.NoContent, await SendPin("pin"));
        var boundary = Start.AddHours(hours);
        Assert.Equal(boundary, (await SessionAsync()).PinUntil);
        _clock.Now = boundary.AddSeconds(-1);
        Assert.Equal(HttpStatusCode.OK, await SendPin("unlock"));
        var before = await SessionAsync();
        Assert.Equal(boundary, before.LockedAt);
        Assert.Equal(boundary, before.PinUntil);
        _clock.Now = boundary;
        Assert.Equal(HttpStatusCode.Unauthorized, await SendPin("unlock"));
        _clock.Now = Start.AddDays(1);
        Assert.Equal(HttpStatusCode.Unauthorized, await SendPin("unlock"));
        Assert.Equal(before.LastSeenAt, (await SessionAsync()).LastSeenAt);
    }

    [Theory]
    [InlineData("revoked")]
    [InlineData("expired")]
    [InlineData("tokenVersion")]
    public async Task PinCannotReactivateInvalidatedSession(string reason)
    {
        Assert.Equal(HttpStatusCode.OK, await Configure(Personal));
        Assert.Equal(HttpStatusCode.NoContent, await SendPin("pin"));
        _clock.Now = Start.AddMinutes(6);
        if (reason == "revoked")
            await _db.SecuritySessions.ExecuteUpdateAsync(update => update.SetProperty(item => item.EndedAt, _clock.Now));
        else if (reason == "expired")
            await _db.SecuritySessions.ExecuteUpdateAsync(update => update.SetProperty(item => item.ExpiresAt, _clock.Now));
        else
            await _db.Users.ExecuteUpdateAsync(update => update.SetProperty(item => item.AuthTokenVersion, 4));

        Assert.Equal(HttpStatusCode.Unauthorized, await SendPin("unlock"));
        Assert.Equal(Start, (await SessionAsync()).LastSeenAt);
        Assert.False(await _db.SecurityEvents.AnyAsync(item => item.Kind == "unlock"));
    }

    [Fact]
    public async Task SensitiveChangesRequireFreshLoginAndTrustedUnblockedBrowser()
    {
        var trusted = Personal with { TrustedOnly = true, IdleMinutes = 60 };
        Assert.Equal(HttpStatusCode.BadRequest, await Configure(trusted));
        Assert.False(await _db.SecurityPreferences.AnyAsync());
        await _db.SecurityDevices.ExecuteUpdateAsync(update => update
            .SetProperty(item => item.Trusted, true).SetProperty(item => item.Blocked, true));
        Assert.Equal(HttpStatusCode.BadRequest, await Configure(trusted));
        await _db.SecurityDevices.ExecuteUpdateAsync(update => update.SetProperty(item => item.Blocked, false));
        SetDeviceCookie(new string('B', 64));
        Assert.Equal(HttpStatusCode.Forbidden, await Configure(trusted));
        Assert.Equal(HttpStatusCode.Forbidden, await SendPin("pin"));
        SetDeviceCookie(Cookie);
        _clock.Now = Start.AddMinutes(15).AddSeconds(-1);
        Assert.Equal(HttpStatusCode.OK, await Configure(trusted));
        Assert.Equal(HttpStatusCode.NoContent, await SendPin("pin"));
        Assert.Equal(HttpStatusCode.NoContent, await SendPin("pin", ""));
        _clock.Now = Start.AddMinutes(15);
        Assert.Equal(HttpStatusCode.Forbidden, await SendPin("pin"));
        Assert.Equal(HttpStatusCode.Forbidden, await Configure(trusted with { TrustedOnly = false }));
        Assert.Equal(HttpStatusCode.Forbidden, await Configure(trusted with { SingleSession = true }));
        var settings = await _db.SecurityPreferences.AsNoTracking().SingleAsync();
        Assert.True(settings.TrustedOnly);
        Assert.False(settings.SingleSession);
        Assert.Null(settings.PinHash);
    }

    [Fact]
    public async Task InvalidSettingsDoNotEndOtherSessionsButScheduleChangeRequiresNewSignInElsewhere()
    {
        _db.SecuritySessions.Add(new SecuritySession
        {
            Id = "other",
            UserId = Actor,
            DeviceId = "another-browser",
            StartedAt = Start,
            LastSeenAt = Start,
            TokenVersion = 3,
            ExpiresAt = Start.AddDays(1),
        });
        await _db.SaveChangesAsync();
        _db.ChangeTracker.Clear();
        Assert.Equal(HttpStatusCode.BadRequest, await Configure(Personal with { IdleMinutes = -1 }));
        Assert.Equal(HttpStatusCode.BadRequest, await Configure(Personal with { RestrictHours = true, AccessEnd = 17 }));
        Assert.False(await _db.SecurityPreferences.AnyAsync());
        Assert.False(await _db.SecuritySessions.AnyAsync(session => session.EndedAt != null));
        Assert.Equal(HttpStatusCode.OK, await Configure(Personal));
        Assert.Null((await SessionAsync()).EndedAt);
        var other = await _db.SecuritySessions.AsNoTracking().SingleAsync(item => item.Id == "other");
        Assert.Equal(Start, other.EndedAt);
        Assert.Equal("policy", other.Reason);
    }

    private sealed class Clock : TimeProvider
    {
        public DateTime Now { get; set; } = Start;
        public override DateTimeOffset GetUtcNow() => new(Now);
    }

    private sealed class ContextFactory(DbContextOptions<PaymentContext> options) : IDbContextFactory<PaymentContext>
    {
        public PaymentContext CreateDbContext() => new(options, useObjectAuditModel: false);
    }

    // Replace only JWT parsing. The real claims transformation must still enforce session validity
    // and the unlock-only exception after endpoint routing.
    private sealed class TestIdentity(IOptionsMonitor<AuthenticationSchemeOptions> options,
        ILoggerFactory logger, UrlEncoder encoder, CurrentUserClaimsTransformation claims)
        : AuthenticationHandler<AuthenticationSchemeOptions>(options, logger, encoder)
    {
        protected override async Task<AuthenticateResult> HandleAuthenticateAsync()
        {
            var principal = new ClaimsPrincipal(new ClaimsIdentity(
            [
                new Claim(ClaimTypes.NameIdentifier, Actor.ToString()),
                AuthSessionClaims.CreateTokenVersionClaim(3),
                new Claim(AuthSessionClaims.SessionIdClaimType, SessionId),
            ], Scheme.Name));
            var validated = await claims.TransformAsync(principal);
            return validated.Identity?.IsAuthenticated == true
                ? AuthenticateResult.Success(new AuthenticationTicket(validated, Scheme.Name))
                : AuthenticateResult.Fail("Inactive test session");
        }
    }
}
