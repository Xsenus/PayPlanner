using System.Buffers.Binary;
using System.Data.Common;
using System.Globalization;
using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services.Security;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed class SecurityTotpTests : IAsyncLifetime
{
    private const int Owner = 42;
    private const int Other = 43;
    private readonly SqliteConnection _connection = new("Data Source=:memory:");
    private readonly EphemeralDataProtectionProvider _keys = new();
    private readonly Clock _clock = new();

    public async Task InitializeAsync()
    {
        await _connection.OpenAsync();
        await using var db = Context();
        await db.Database.EnsureCreatedAsync();
        var role = new Role { Name = "test" };
        foreach (var id in new[] { Owner, Other })
            db.Users.Add(new User
            {
                Id = id,
                Role = role,
                Email = $"totp-{id}@example.test",
                FullName = "Тест",
                PasswordHash = "test",
                IsActive = true,
                IsApproved = true,
            });
        await db.SaveChangesAsync();
    }

    public Task DisposeAsync() => _connection.DisposeAsync().AsTask();

    private PaymentContext Context(DbCommandInterceptor? interceptor = null)
    {
        var options = new DbContextOptionsBuilder<PaymentContext>().UseSqlite(_connection);
        if (interceptor is not null) options.AddInterceptors(interceptor);
        return new PaymentContext(options.Options, useObjectAuditModel: false);
    }

    private TotpService Service(PaymentContext db) => new(db, _keys, _clock);

    [Fact]
    public async Task PendingEnrollmentExpiresAndCannotBeUsedToAuthenticate()
    {
        await using var db = Context();
        var service = Service(db);
        await Assert.ThrowsAsync<InvalidOperationException>(() => service.BeginAsync(404, default));
        var key = await service.BeginAsync(Owner, default);
        Assert.Matches("^[A-Z2-7]{32}$", key);
        var pending = await db.Set<SecurityTotp>().AsNoTracking().SingleAsync();
        Assert.DoesNotContain(key, pending.ProtectedSecret);
        Assert.Empty(pending.RecoveryHashes);
        Assert.False(await service.IsEnabledAsync(Owner, default));
        Assert.False(await service.VerifyAsync(Owner, Code(key), default));
        Assert.False(await service.DisableAsync(Owner, Code(key), default));
        Assert.Null(await service.EnableAsync(Owner, "ABCDEF", default));
        _clock.Now = _clock.Now.AddMinutes(10);
        await Assert.ThrowsAsync<InvalidOperationException>(() => service.EnableAsync(Owner, Code(key), default));
        var replacement = await service.BeginAsync(Owner, default);
        Assert.NotEqual(key, replacement);
        Assert.False(await service.IsEnabledAsync(Owner, default));
        Assert.NotNull(await service.EnableAsync(Owner, Code(replacement), default));
        Assert.True(await service.IsEnabledAsync(Owner, default));
        await Assert.ThrowsAsync<InvalidOperationException>(() => service.BeginAsync(Owner, default));
        await Assert.ThrowsAsync<InvalidOperationException>(() => service.EnableAsync(Owner, Code(replacement), default));
    }

    [Fact]
    public async Task EnrollmentConsumesStepAndRecoveryCodesAreHashedSingleUseAndBoundToOwner()
    {
        await using var db = Context();
        var service = Service(db);
        var key = await service.BeginAsync(Owner, default);
        var codes = Assert.IsType<string[]>(await service.EnableAsync(Owner, Code(key), default));
        Assert.Equal(10, codes.Distinct().Count());
        var row = await db.Set<SecurityTotp>().AsNoTracking().SingleAsync();
        Assert.Null(row.SetupExpiresAt);
        Assert.DoesNotContain(row.ProtectedSecret, JsonSerializer.Serialize(row));
        Assert.DoesNotContain(row.RecoveryHashes, JsonSerializer.Serialize(row));
        Assert.All(codes, code =>
        {
            Assert.Matches("^([A-F0-9]{4}-){7}[A-F0-9]{4}$", code);
            Assert.DoesNotContain(code.Replace("-", ""), row.RecoveryHashes);
        });
        Assert.False(await service.VerifyAsync(Owner, Code(key), default));
        db.Set<SecurityTotp>().Add(new SecurityTotp
        {
            UserId = Other,
            ProtectedSecret = row.ProtectedSecret,
            RecoveryHashes = row.RecoveryHashes,
            EnabledAt = row.EnabledAt,
            Version = Guid.NewGuid(),
        });
        await db.SaveChangesAsync();
        _clock.Now = _clock.Now.AddMinutes(1);
        Assert.False(await service.VerifyAsync(Other, Code(key), default));
        Assert.False(await service.VerifyAsync(Other, codes[0], default));
        Assert.True(await service.VerifyAsync(Owner, Code(key), default));
        Assert.False(await service.VerifyAsync(Owner, Code(key), default));

        await using var nextDb = Context();
        var next = Service(nextDb);
        Assert.True(await next.VerifyAsync(Owner, codes[0].ToLowerInvariant().Replace("-", ""), default));
        Assert.False(await next.DisableAsync(Owner, codes[0], default));
        Assert.False(await next.VerifyAsync(Owner, Code(key), default));
        Assert.True(await next.DisableAsync(Owner, codes[1], default));
        Assert.False(await next.IsEnabledAsync(Owner, default));
        Assert.False(await next.VerifyAsync(Owner, codes[2], default));
        Assert.False(await nextDb.Set<SecurityTotp>().AnyAsync(item => item.UserId == Owner));
    }

    [Fact]
    public async Task Rfc6238Sha1VectorsUseSixDigitsAndRejectReplayedOrOlderSteps()
    {
        await using var db = Context();
        await SeedRfcKeyAsync(db);
        var service = Service(db);
        // Last six digits of the eight-digit RFC 6238 appendix B results.
        (long Timestamp, string Code)[] vectors =
        [
            (59, "287082"), (1111111109, "081804"), (1111111111, "050471"),
            (1234567890, "005924"), (2000000000, "279037"), (20000000000, "353130"),
        ];
        foreach (var (timestamp, code) in vectors)
        {
            _clock.Now = DateTimeOffset.FromUnixTimeSeconds(timestamp);
            Assert.True(await service.VerifyAsync(Owner, code, default));
            Assert.False(await service.VerifyAsync(Owner, code, default));
        }
        _clock.Now = DateTimeOffset.FromUnixTimeSeconds(59);
        Assert.False(await service.VerifyAsync(Owner, "287082", default));
    }

    [Fact]
    public async Task SingleStepSkewIsAllowedButOlderCounterCannotDisableAfterFutureCode()
    {
        await using var db = Context();
        await SeedRfcKeyAsync(db);
        var service = Service(db);
        _clock.Now = DateTimeOffset.FromUnixTimeSeconds(1111111109);
        Assert.True(await service.VerifyAsync(Owner, "050471", default));
        Assert.False(await service.DisableAsync(Owner, "081804", default));
        _clock.Now = DateTimeOffset.FromUnixTimeSeconds(1234567890 + 60);
        Assert.False(await service.DisableAsync(Owner, "005924", default));
        _clock.Now = _clock.Now.AddSeconds(-30);
        Assert.True(await service.DisableAsync(Owner, "005924", default));
        Assert.False(await service.IsEnabledAsync(Owner, default));
    }

    [Fact]
    public async Task LockoutSurvivesSetupRestartsAndBlocksBothRecoveryAndDisableAcrossContexts()
    {
        await using var db = Context();
        var service = Service(db);
        await service.BeginAsync(Owner, default);
        for (var i = 0; i < 4; i++)
            Assert.Null(await service.EnableAsync(Owner, "invalid", default));
        var restarted = await service.BeginAsync(Owner, default);
        Assert.Null(await service.EnableAsync(Owner, "invalid", default));
        Assert.Null(await service.EnableAsync(Owner, Code(restarted), default));
        await Assert.ThrowsAsync<InvalidOperationException>(() => service.BeginAsync(Owner, default));
        _clock.Now = _clock.Now.AddMinutes(15);
        var key = await service.BeginAsync(Owner, default);
        var codes = Assert.IsType<string[]>(await service.EnableAsync(Owner, Code(key), default));

        for (var i = 0; i < 4; i++)
            Assert.False(await service.VerifyAsync(Owner, "invalid", default));
        Assert.False(await service.DisableAsync(Owner, "invalid", default));
        await using var nextDb = Context();
        var next = Service(nextDb);
        _clock.Now = _clock.Now.AddMinutes(15).AddSeconds(-1);
        Assert.False(await next.VerifyAsync(Owner, Code(key), default));
        Assert.False(await next.DisableAsync(Owner, codes[0], default));
        Assert.True(await next.IsEnabledAsync(Owner, default));
        _clock.Now = _clock.Now.AddSeconds(1);
        Assert.True(await next.VerifyAsync(Owner, codes[0], default));
        var row = await nextDb.Set<SecurityTotp>().AsNoTracking().SingleAsync();
        Assert.Equal(0, row.FailedAttempts);
        Assert.Null(row.LockedUntil);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ConcurrentUseOnlyAcceptsOneRequestEvenWhenSecondAttemptsDisable(bool recovery)
    {
        await using var db = Context();
        var service = Service(db);
        var key = await service.BeginAsync(Owner, default);
        var codes = Assert.IsType<string[]>(await service.EnableAsync(Owner, Code(key), default));
        _clock.Now = _clock.Now.AddMinutes(1);
        var code = recovery ? codes[0] : Code(key);

        // Interleave after both requests have read the same version, without relying on thread scheduling.
        var race = new BeforeMutation(async () => Assert.True(await service.VerifyAsync(Owner, code, default)));
        await using var stale = Context(race);
        var accepted = recovery
            ? await Service(stale).DisableAsync(Owner, code, default)
            : await Service(stale).VerifyAsync(Owner, code, default);
        Assert.True(race.Ran);
        Assert.False(accepted);
        Assert.True(await service.IsEnabledAsync(Owner, default));
        Assert.False(await service.VerifyAsync(Owner, code, default));
    }

    private async Task SeedRfcKeyAsync(PaymentContext db)
    {
        var protector = _keys.CreateProtector("PayPlanner.Security.Totp.v1", Owner.ToString(CultureInfo.InvariantCulture));
        db.Set<SecurityTotp>().Add(new SecurityTotp
        {
            UserId = Owner,
            EnabledAt = DateTime.UnixEpoch,
            Version = Guid.NewGuid(),
            ProtectedSecret = Convert.ToBase64String(protector.Protect("12345678901234567890"u8.ToArray())),
        });
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
    }

    private string Code(string base32)
    {
        var bits = string.Concat(base32.Select(c =>
            Convert.ToString("ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".IndexOf(c), 2).PadLeft(5, '0')));
        var key = Enumerable.Range(0, 20).Select(i => Convert.ToByte(bits.Substring(8 * i, 8), 2)).ToArray();
        var counter = new byte[8];
        BinaryPrimitives.WriteInt64BigEndian(counter, _clock.Now.ToUnixTimeSeconds() / 30);
        using var hmac = new HMACSHA1(key);
        var digest = hmac.ComputeHash(counter);
        var value = BinaryPrimitives.ReadInt32BigEndian(digest.AsSpan(digest[^1] & 15)) & int.MaxValue;
        return (value % 1_000_000).ToString("D6", CultureInfo.InvariantCulture);
    }

    private sealed class Clock : TimeProvider
    {
        public DateTimeOffset Now { get; set; } = DateTimeOffset.FromUnixTimeSeconds(1234567890);
        public override DateTimeOffset GetUtcNow() => Now;
    }

    private sealed class BeforeMutation(Func<Task> compete) : DbCommandInterceptor
    {
        public bool Ran { get; private set; }

        public override async ValueTask<InterceptionResult<int>> NonQueryExecutingAsync(
            DbCommand command, CommandEventData eventData, InterceptionResult<int> result, CancellationToken ct = default)
        {
            if (!Ran && command.CommandText.Contains("SecurityTotps", StringComparison.Ordinal))
            {
                Ran = true;
                await compete();
            }
            return result;
        }
    }
}
