using System.Buffers.Binary;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using NpgsqlTypes;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;

namespace PayPlanner.Api.Services.Security;

public sealed class TotpService(PaymentContext db, IDataProtectionProvider protection, TimeProvider? clock = null)
{
    private const int AttemptsBeforeLock = 5;
    private const int StepSeconds = 30;
    private const int SecretBytes = 20;
    private const int RecoveryCount = 10;
    private readonly TimeProvider _clock = clock ?? TimeProvider.System;

    public Task<bool> IsEnabledAsync(int userId, CancellationToken ct)
        => db.Set<SecurityTotp>().AnyAsync(item => item.UserId == userId && item.EnabledAt != null, ct);

    public async Task<string> BeginAsync(int userId, CancellationToken ct)
    {
        var row = await FindAsync(userId, ct);
        var now = _clock.GetUtcNow().UtcDateTime;
        if (row?.EnabledAt is not null || row?.LockedUntil > now
            || !await db.Users.AnyAsync(user => user.Id == userId && user.IsActive && user.IsApproved, ct))
            throw new InvalidOperationException("Настройка двухфакторной аутентификации недоступна.");

        var key = RandomNumberGenerator.GetBytes(SecretBytes);
        try
        {
            var encrypted = Convert.ToBase64String(Protector(userId).Protect(key));
            var version = Guid.NewGuid();
            var expires = now.AddMinutes(10);
            // Raw inserts skip PaymentContext's UTC-to-timestamp-without-time-zone converter.
            object insertExpiry = db.Database.IsNpgsql()
                ? new NpgsqlParameter("expires", NpgsqlDbType.Timestamp)
                { Value = DateTime.SpecifyKind(expires, DateTimeKind.Unspecified) }
                : expires;
            // PostgreSQL and SQLite both arbitrate first enrollment by the primary key.
            // Restarting a pending setup must not grant a fresh attempt budget.
            var changed = row is null
                ? await db.Database.ExecuteSqlInterpolatedAsync($"""
                    INSERT INTO "SecurityTotps"
                        ("UserId", "ProtectedSecret", "RecoveryHashes", "SetupExpiresAt", "FailedAttempts", "Version")
                    VALUES ({userId}, {encrypted}, '', {insertExpiry}, 0, {version})
                    ON CONFLICT ("UserId") DO NOTHING
                    """, ct)
                : await Current(row).ExecuteUpdateAsync(change => change
                    .SetProperty(item => item.ProtectedSecret, encrypted)
                    .SetProperty(item => item.SetupExpiresAt, expires)
                    .SetProperty(item => item.Version, version), ct);
            if (changed != 1)
                throw new InvalidOperationException("Состояние двухфакторной аутентификации изменилось.");
            return Base32(key);
        }
        finally
        {
            CryptographicOperations.ZeroMemory(key);
        }
    }

    public async Task<string[]?> EnableAsync(int userId, string code, CancellationToken ct)
    {
        var row = await FindAsync(userId, ct);
        var now = _clock.GetUtcNow();
        if (row?.LockedUntil > now.UtcDateTime) return null;
        if (row is null || row.EnabledAt is not null || row.SetupExpiresAt is null || row.SetupExpiresAt <= now.UtcDateTime)
            throw new InvalidOperationException("Начните настройку двухфакторной аутентификации заново.");

        var step = MatchStep(row, code, now);
        if (step is null)
        {
            await FailAsync(row, now.UtcDateTime, ct);
            return null;
        }

        var codes = new string[RecoveryCount];
        var hashes = new string[RecoveryCount];
        for (var index = 0; index < RecoveryCount; index++)
        {
            var hex = RandomNumberGenerator.GetHexString(32);
            codes[index] = string.Join("-", Enumerable.Range(0, 8).Select(group => hex.Substring(group * 4, 4)));
            hashes[index] = RecoveryHash(userId, hex);
        }
        var encoded = string.Join('.', hashes);
        var version = Guid.NewGuid();
        var changed = await Current(row).ExecuteUpdateAsync(change => change
            .SetProperty(item => item.EnabledAt, now.UtcDateTime)
            .SetProperty(item => item.SetupExpiresAt, (DateTime?)null)
            .SetProperty(item => item.LastAcceptedStep, step)
            .SetProperty(item => item.RecoveryHashes, encoded)
            .SetProperty(item => item.FailedAttempts, 0)
            .SetProperty(item => item.LockedUntil, (DateTime?)null)
            .SetProperty(item => item.Version, version), ct);
        return changed == 1 ? codes : null;
    }

    public Task<bool> VerifyAsync(int userId, string code, CancellationToken ct)
        => ConsumeAsync(userId, code, disable: false, ct);

    public Task<bool> DisableAsync(int userId, string code, CancellationToken ct)
        => ConsumeAsync(userId, code, disable: true, ct);

    private async Task<bool> ConsumeAsync(int userId, string code, bool disable, CancellationToken ct)
    {
        var row = await FindAsync(userId, ct);
        var now = _clock.GetUtcNow();
        if (row?.EnabledAt is null || row.LockedUntil > now.UtcDateTime) return false;

        var step = MatchStep(row, code, now);
        var remaining = row.RecoveryHashes;
        if (step is null && !TryConsumeRecovery(row, code, out remaining))
        {
            await FailAsync(row, now.UtcDateTime, ct);
            return false;
        }

        if (disable)
            return await Current(row).ExecuteDeleteAsync(ct) == 1;

        var version = Guid.NewGuid();
        var lastStep = step ?? row.LastAcceptedStep;
        return await Current(row).ExecuteUpdateAsync(change => change
            .SetProperty(item => item.LastAcceptedStep, lastStep)
            .SetProperty(item => item.RecoveryHashes, remaining)
            .SetProperty(item => item.FailedAttempts, 0)
            .SetProperty(item => item.LockedUntil, (DateTime?)null)
            .SetProperty(item => item.Version, version), ct) == 1;
    }

    private Task<SecurityTotp?> FindAsync(int userId, CancellationToken ct)
        => db.Set<SecurityTotp>().AsNoTracking().SingleOrDefaultAsync(item => item.UserId == userId, ct);

    // Verify and disable race on the same version, including across app instances.
    // A stale verification cannot grant access, remove the factor or restore a spent code.
    private IQueryable<SecurityTotp> Current(SecurityTotp row)
        => db.Set<SecurityTotp>().Where(item => item.UserId == row.UserId && item.Version == row.Version);

    private Task FailAsync(SecurityTotp row, DateTime now, CancellationToken ct)
    {
        var attempts = row.LockedUntil.HasValue ? 1 : row.FailedAttempts + 1;
        DateTime? lockedUntil = attempts >= AttemptsBeforeLock ? now.AddMinutes(15) : null;
        var version = Guid.NewGuid();
        return Current(row).ExecuteUpdateAsync(change => change
            .SetProperty(item => item.FailedAttempts, attempts)
            .SetProperty(item => item.LockedUntil, lockedUntil)
            .SetProperty(item => item.Version, version), ct);
    }

    private IDataProtector Protector(int userId)
        => protection.CreateProtector("PayPlanner.Security.Totp.v1", userId.ToString(CultureInfo.InvariantCulture));

    private long? MatchStep(SecurityTotp row, string code, DateTimeOffset now)
    {
        if (code is not { Length: 6 } || !code.All(char.IsAsciiDigit)) return null;
        byte[] key;
        try
        {
            key = Protector(row.UserId).Unprotect(Convert.FromBase64String(row.ProtectedSecret));
        }
        catch (Exception error) when (error is CryptographicException or FormatException)
        {
            // Never fall back to password-only authentication on missing keys or damaged data.
            return null;
        }

        try
        {
            if (key.Length != SecretBytes) return null;
            var current = now.ToUnixTimeSeconds() / StepSeconds;
            long? matched = null;
            Span<byte> counter = stackalloc byte[8];
            Span<byte> digest = stackalloc byte[20];
            Span<char> digits = stackalloc char[6];
            // RFC 6238 with the RFC 4226 dynamic truncation and a single step of clock skew.
            for (var step = current - 1; step <= current + 1; step++)
            {
                BinaryPrimitives.WriteInt64BigEndian(counter, step);
                HMACSHA1.HashData(key, counter, digest);
                var offset = digest[^1] & 0x0f;
                var value = (BinaryPrimitives.ReadUInt32BigEndian(digest[offset..]) & 0x7fffffff) % 1_000_000;
                value.TryFormat(digits, out _, "D6", CultureInfo.InvariantCulture);
                if (CryptographicOperations.FixedTimeEquals(MemoryMarshal.AsBytes(digits), MemoryMarshal.AsBytes(code.AsSpan()))
                    && step > (row.LastAcceptedStep ?? -1))
                    matched = step;
            }
            return matched;
        }
        finally
        {
            CryptographicOperations.ZeroMemory(key);
        }
    }

    private static string Base32(byte[] key)
    {
        const string alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
        Span<char> output = stackalloc char[SecretBytes * 8 / 5];
        var buffer = 0;
        var bits = 0;
        var index = 0;
        foreach (var part in key)
        {
            buffer = (buffer << 8) | part;
            bits += 8;
            while (bits >= 5)
            {
                bits -= 5;
                output[index++] = alphabet[(buffer >> bits) & 31];
            }
        }
        return new string(output);
    }

    // Each code has 128 random bits. Hash the binary value with its owner, never persist the formatted code.
    private static string RecoveryHash(int userId, string hex)
    {
        Span<byte> input = stackalloc byte[sizeof(int) + 16];
        BinaryPrimitives.WriteInt32BigEndian(input, userId);
        Convert.FromHexString(hex, input[sizeof(int)..], out _, out _);
        return Convert.ToHexString(SHA256.HashData(input));
    }

    private static bool TryConsumeRecovery(SecurityTotp row, string code, out string remaining)
    {
        remaining = row.RecoveryHashes;
        if (code is not { Length: >= 32 and <= 64 }) return false;
        var hex = code.Trim().Replace("-", "");
        if (hex.Length != 32 || !hex.All(char.IsAsciiHexDigit)) return false;
        var candidate = RecoveryHash(row.UserId, hex);
        var hashes = row.RecoveryHashes.Split('.', StringSplitOptions.RemoveEmptyEntries);
        var unused = hashes.Where(hash => !CryptographicOperations.FixedTimeEquals(
            MemoryMarshal.AsBytes(hash.AsSpan()), MemoryMarshal.AsBytes(candidate.AsSpan()))).ToArray();
        if (unused.Length == hashes.Length) return false;
        remaining = string.Join('.', unused);
        return true;
    }
}
