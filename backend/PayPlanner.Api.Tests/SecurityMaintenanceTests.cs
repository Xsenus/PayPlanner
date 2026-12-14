using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services.Security;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed class SecurityMaintenanceTests : IAsyncLifetime
{
    private const int Owner = 42, Admin = 43, Disabled = 44, Pending = 45, Other = 46;
    private static readonly DateTime Now = new(2026, 12, 14, 6, 59, 0, DateTimeKind.Utc);
    private readonly SqliteConnection _connection = new("Data Source=:memory:");
    private PaymentContext _db = null!;

    public async Task InitializeAsync()
    {
        await _connection.OpenAsync();
        _db = new PaymentContext(new DbContextOptionsBuilder<PaymentContext>().UseSqlite(_connection).Options,
            useObjectAuditModel: false);
        await _db.Database.EnsureCreatedAsync();
        var admin = new Role { Name = "admin" };
        var user = new Role { Name = "employee" };
        foreach (var id in new[] { Owner, Admin, Disabled, Pending, Other })
            _db.Users.Add(new User
            {
                Id = id,
                Email = $"security-worker-{id}@example.test",
                FullName = $"Employee {id}",
                PasswordHash = "test",
                Role = id is Owner or Other ? user : admin,
                IsActive = id != Disabled,
                IsApproved = id != Pending,
            });
        await _db.SaveChangesAsync();
    }

    public async Task DisposeAsync()
    {
        await _db.DisposeAsync();
        await _connection.DisposeAsync();
    }

    [Theory]
    [InlineData(null, 180)]
    [InlineData(30, 30)]
    public async Task RetentionUsesTerminalTimeAndKeepsActiveFactorsLocksDevicesAndUnrelatedAudit(int? configured, int days)
    {
        if (configured.HasValue) _db.SecurityPolicies.Add(new SecurityPolicy { RetentionDays = configured.Value });
        var cutoff = Now.AddDays(-days);
        var old = cutoff.AddSeconds(-1);
        _db.SecurityEvents.AddRange(new SecurityEvent { Kind = "login", At = old },
            new SecurityEvent { Kind = "failed", At = cutoff });
        _db.SecuritySessions.AddRange(
            Session("ended", old, Now.AddDays(1), old), Session("expired", old.AddDays(-1), old),
            Session("recent", old, Now.AddDays(1), cutoff), Session("valid", old, Now.AddDays(1)));
        _db.SecurityChallenges.AddRange(
            new SecurityChallenge { Digest = "expired", UserId = Owner, ExpiresAt = Now },
            new SecurityChallenge { Digest = "valid", UserId = Owner, ExpiresAt = Now.AddSeconds(1) });
        _db.SecurityTotps.AddRange(
            new SecurityTotp { UserId = Owner, SetupExpiresAt = Now },
            new SecurityTotp { UserId = Other, SetupExpiresAt = Now.AddMinutes(1) },
            new SecurityTotp { UserId = Admin, SetupExpiresAt = old, EnabledAt = old },
            new SecurityTotp { UserId = Disabled, SetupExpiresAt = old, LockedUntil = Now.AddMinutes(1) });
        _db.SecurityDevices.Add(new SecurityDevice { UserId = Owner, DeviceId = "browser", LastSeenAt = old });
        _db.ObjectAuditEvents.Add(new ObjectAuditEvent { ObjectType = "client", ObjectId = 1, Action = "Updated", CreatedAt = old });
        await _db.SaveChangesAsync();
        _db.ChangeTracker.Clear();

        await SecurityMaintenance.RunOnceAsync(_db, Now, default);

        Assert.Equal("failed", (await _db.SecurityEvents.SingleAsync()).Kind);
        Assert.Equal(new[] { "recent", "valid" }, await _db.SecuritySessions.OrderBy(item => item.Id).Select(item => item.Id).ToArrayAsync());
        Assert.Equal("valid", (await _db.SecurityChallenges.SingleAsync()).Digest);
        Assert.Equal(new[] { Admin, Disabled, Other }, await _db.SecurityTotps.OrderBy(item => item.UserId).Select(item => item.UserId).ToArrayAsync());
        Assert.Equal(1, await _db.SecurityDevices.CountAsync());
        Assert.Equal(1, await _db.ObjectAuditEvents.CountAsync());
    }

    [Fact]
    public async Task ExpiryUsesAbsoluteDeadlineOnceAndNeverTurnsIdleOrPinLockIntoLogout()
    {
        var locked = Session("locked", Now.AddDays(-1), Now.AddDays(1));
        locked.LockedAt = Now.AddHours(-1);
        locked.PinUntil = Now.AddMinutes(1);
        var deadline = Now.AddMinutes(-3);
        _db.SecuritySessions.AddRange(locked, Session("expired", Now.AddDays(-1), deadline),
            Session("logout", Now.AddDays(-1), deadline, Now.AddHours(-1)));
        await _db.SaveChangesAsync();
        _db.ChangeTracker.Clear();

        await SecurityMaintenance.RunOnceAsync(_db, Now, default);
        await SecurityMaintenance.RunOnceAsync(_db, Now.AddMinutes(5), default);

        var sessions = await _db.SecuritySessions.ToDictionaryAsync(item => item.Id);
        Assert.Null(sessions["locked"].EndedAt);
        Assert.Equal(Now.AddHours(-1), sessions["logout"].EndedAt);
        Assert.Equal(deadline, sessions["expired"].EndedAt);
        Assert.Equal("expired", sessions["expired"].Reason);
        var entry = await _db.SecurityEvents.SingleAsync();
        Assert.Equal("expired", entry.Kind);
        Assert.Equal("expired", entry.SessionId);
        Assert.Equal(deadline, entry.At);
    }

    [Fact]
    public async Task AlertsAreInboxOnlyRedactedDeduplicatedPerRecipientAndDoNotSaveOtherPendingChanges()
    {
        var prefs = new SecurityPreference { UserId = Owner };
        var policy = new SecurityPolicy { AlertAdmins = true };
        var item = Alert(Owner);
        _db.SecurityEvents.Add(item);
        await SecurityAlerts.QueueAsync(_db, item, prefs, policy, default);
        await SecurityAlerts.QueueAsync(_db, item, prefs, policy, default);
        Assert.False(await _db.SecurityEvents.AnyAsync());
        Assert.False(await _db.UserNotifications.AnyAsync());
        Assert.Equal(new[] { Owner, Admin }, _db.UserNotifications.Local.Select(row => row.RecipientUserId).Order().ToArray());
        foreach (var notice in _db.UserNotifications.Local)
        {
            Assert.DoesNotContain("private", notice.EventKey + notice.Title + notice.BodyPreview + notice.MetadataJson);
            Assert.Null(notice.ObjectId);
            Assert.Null(notice.TaskJournalItemId);
        }
        await _db.SaveChangesAsync();
        _db.ChangeTracker.Clear();

        var again = Alert(Owner);
        again.At = Now.AddMinutes(15).AddSeconds(-1);
        await SecurityAlerts.QueueAsync(_db, again, prefs, policy, default);
        Assert.Empty(_db.UserNotifications.Local);
        again.At = Now.AddMinutes(15);
        await SecurityAlerts.QueueAsync(_db, again, prefs, policy, default);
        Assert.Equal(2, _db.UserNotifications.Local.Count);
        await _db.SaveChangesAsync();
        Assert.Equal(4, await _db.UserNotifications.CountAsync());
        Assert.False(await _db.MaxOutboxMessages.AnyAsync());
        Assert.False(await _db.NotificationDeliveries.AnyAsync());
    }

    [Fact]
    public async Task MuteIsScopedToUserDeviceAndKindAndPersonalPreferencesAreIndependentOfAdminPolicy()
    {
        var muted = Alert(Owner);
        muted.Muted = true;
        _db.SecurityEvents.Add(muted);
        await _db.SaveChangesAsync();
        _db.ChangeTracker.Clear();
        var prefs = new SecurityPreference { UserId = Owner };
        var policy = new SecurityPolicy { AlertAdmins = true };
        await SecurityAlerts.QueueAsync(_db, Alert(Owner), prefs, policy, default);
        Assert.Empty(_db.UserNotifications.Local);

        policy.AlertAdmins = false;
        var differentDevice = Alert(Owner);
        differentDevice.DeviceId = "different";
        await SecurityAlerts.QueueAsync(_db, differentDevice, prefs, policy, default);
        await SecurityAlerts.QueueAsync(_db, Alert(Other), new SecurityPreference { UserId = Other }, policy, default);
        var switched = Alert(Owner);
        switched.Kind = "switch";
        prefs.NotifySwitch = false;
        await SecurityAlerts.QueueAsync(_db, switched, prefs, policy, default);
        Assert.Equal(new[] { Owner, Other }, _db.UserNotifications.Local.Select(row => row.RecipientUserId).Order().ToArray());
        prefs.NotifySwitch = true;
        await SecurityAlerts.QueueAsync(_db, switched, prefs, policy, default);
        Assert.Equal(2, _db.UserNotifications.Local.Count(row => row.RecipientUserId == Owner));

        var failed = Alert(null);
        failed.Kind = "failed";
        policy.AlertAdmins = true;
        failed.Alert = false;
        await SecurityAlerts.QueueAsync(_db, failed, prefs, policy, default);
        Assert.DoesNotContain(_db.UserNotifications.Local, row => row.RecipientUserId == Admin);
        failed.Alert = true;
        await SecurityAlerts.QueueAsync(_db, failed, prefs, policy, default);
        Assert.Single(_db.UserNotifications.Local, row => row.RecipientUserId == Admin);
    }

    private static SecurityEvent Alert(int? userId) => new()
    {
        Kind = "newDevice",
        At = Now,
        UserId = userId,
        DeviceId = "private-device",
        SessionId = "private-session",
        Ip = "private-address",
        Browser = "private-browser",
        Detail = "private-detail",
        Comment = "private-review",
        Alert = true,
    };

    private static SecuritySession Session(string id, DateTime start, DateTime expires, DateTime? ended = null) => new()
    {
        Id = id,
        UserId = Owner,
        DeviceId = "browser",
        StartedAt = start,
        LastSeenAt = start,
        ExpiresAt = expires,
        EndedAt = ended,
    };
}
