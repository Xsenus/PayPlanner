using System.Data.Common;
using System.Globalization;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.Configuration;
using Npgsql;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed class ClientPassportEncryptionBackfillServiceTests(PostgreSqlModelTemplate modelTemplate)
    : IClassFixture<PostgreSqlModelTemplate>
{
    [Fact]
    public async Task BackfillPreservesOldCiphertextAndIndexAfterActiveKeyRotation()
    {
        await using var connection = new SqliteConnection("Data Source=:memory:");
        await connection.OpenAsync();
        await using var db = CreateContext(connection);
        await db.Database.EnsureCreatedAsync();
        var passport = await AddPassportAsync(db);
        var keys = new RotatingKeys();
        var encryptor = new AeadFieldEncryptor(keys);
        passport.SeriesEncrypted = await encryptor.EncryptAsync(passport.Series!, $"ClientPassport:Series:{passport.Id}", CancellationToken.None);
        passport.SeriesBlindIndex = await encryptor.ComputeBlindIndexAsync(passport.Series!, "ClientPassport:Series", CancellationToken.None);
        await db.SaveChangesAsync();
        var originalCiphertext = passport.SeriesEncrypted;
        var originalIndex = passport.SeriesBlindIndex;
        keys.Active = "new";
        var service = new ClientPassportEncryptionBackfillService(db, encryptor, Configuration(enabled: true, backfillEnabled: true));
        var result = await service.RunBatchAsync(CancellationToken.None);
        Assert.Equal(1, result.Updated);
        var stored = await db.ClientPassports.AsNoTracking().SingleAsync();
        Assert.Equal(originalCiphertext, stored.SeriesEncrypted);
        Assert.Equal(originalIndex, stored.SeriesBlindIndex);
        Assert.Equal(passport.Series, await encryptor.DecryptAsync(stored.SeriesEncrypted!, $"ClientPassport:Series:{passport.Id}", CancellationToken.None));
    }

    [Fact]
    public async Task DisabledBackfillDoesNotTouchDatabaseOrEncryptor()
    {
        await using var connection = new SqliteConnection("Data Source=:memory:");
        await connection.OpenAsync();
        await using var db = CreateContext(connection);
        var service = new ClientPassportEncryptionBackfillService(
            db,
            new ThrowingEncryptor(),
            Configuration(enabled: false, backfillEnabled: true));

        var result = await service.RunBatchAsync(CancellationToken.None);

        Assert.False(result.Enabled);
        Assert.Equal(0, result.Scanned);
    }

    [Fact]
    public async Task EnabledBackfillEncryptsVerifiesAndPersistsCheckpoint()
    {
        await using var connection = new SqliteConnection("Data Source=:memory:");
        await connection.OpenAsync();
        await using var db = CreateContext(connection);
        await db.Database.EnsureCreatedAsync();
        var passport = await AddPassportAsync(db);
        var encryptor = new AeadFieldEncryptor(new MemoryKeyStore());
        var service = new ClientPassportEncryptionBackfillService(
            db,
            encryptor,
            Configuration(enabled: true, backfillEnabled: true));

        var result = await service.RunBatchAsync(CancellationToken.None);

        Assert.True(result.Enabled);
        Assert.Equal(1, result.Scanned);
        Assert.Equal(1, result.Updated);
        Assert.Equal(passport.Id, result.LastProcessedId);
        var stored = await db.ClientPassports.AsNoTracking().SingleAsync();
        Assert.Equal("4510", stored.Series);
        Assert.Equal("123456", stored.Number);
        Assert.StartsWith("ppenc:v1:", stored.SeriesEncrypted);
        Assert.Equal("4510", await encryptor.DecryptAsync(
            stored.SeriesEncrypted!, $"ClientPassport:Series:{stored.Id}", CancellationToken.None));
        Assert.Equal(await encryptor.ComputeBlindIndexAsync(
            stored.Series!, "ClientPassport:Series", CancellationToken.None), stored.SeriesBlindIndex);
        Assert.Equal(passport.Id.ToString(), await db.SystemSettings
            .Where(item => item.Key == "field-encryption.client-passport.backfill.checkpoint")
            .Select(item => item.Value)
            .SingleAsync());

        var completion = await service.RunBatchAsync(CancellationToken.None);
        Assert.True(completion.CycleCompleted);
        Assert.Equal("0", await db.SystemSettings
            .Where(item => item.Key == "field-encryption.client-passport.backfill.checkpoint")
            .Select(item => item.Value)
            .SingleAsync());
    }

    [Fact]
    public async Task MismatchedCiphertextRollsBackWithoutCheckpoint()
    {
        await using var connection = new SqliteConnection("Data Source=:memory:");
        await connection.OpenAsync();
        await using var db = CreateContext(connection);
        await db.Database.EnsureCreatedAsync();
        var passport = await AddPassportAsync(db);
        var encryptor = new AeadFieldEncryptor(new MemoryKeyStore());
        passport.SeriesEncrypted = await encryptor.EncryptAsync(
            "9999", $"ClientPassport:Series:{passport.Id}", CancellationToken.None);
        await db.SaveChangesAsync();
        var service = new ClientPassportEncryptionBackfillService(
            db,
            encryptor,
            Configuration(enabled: true, backfillEnabled: true));

        await Assert.ThrowsAsync<InvalidOperationException>(() =>
            service.RunBatchAsync(CancellationToken.None));

        Assert.False(await db.SystemSettings.AnyAsync(item =>
            item.Key == "field-encryption.client-passport.backfill.checkpoint"));
        Assert.Null((await db.ClientPassports.AsNoTracking().SingleAsync()).NumberEncrypted);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task CachedPassportCannotOverwriteACompletedDualWriteEdit(bool postgres)
    {
        await using var store = await BatchStore.CreateAsync(postgres ? modelTemplate : null);
        await using var stale = store.Context();
        var original = await AddPassportAsync(stale);
        var encryptor = new AeadFieldEncryptor(new MemoryKeyStore());
        var settings = Configuration(enabled: true, backfillEnabled: true, dualWrite: true);
        var dualWrite = new ClientPassportEncryptionDualWriteService(encryptor, settings);
        await using var editor = store.Context(dualWrite: dualWrite);
        var edited = await editor.ClientPassports.SingleAsync(item => item.Id == original.Id);
        edited.Series = "4511";
        await editor.SaveChangesAsync();
        Assert.NotNull(edited.SeriesEncrypted);
        Assert.Null(original.SeriesEncrypted);

        var result = await new ClientPassportEncryptionBackfillService(stale, encryptor, settings).RunBatchAsync(default);

        Assert.Equal(original.Id, result.LastProcessedId);
        var stored = await stale.ClientPassports.AsNoTracking().SingleAsync(item => item.Id == original.Id);
        Assert.Equal("4511", stored.Series);
        Assert.Equal(edited.SeriesEncrypted, stored.SeriesEncrypted);
        Assert.Equal("4511", await encryptor.DecryptAsync(stored.SeriesEncrypted!, $"ClientPassport:Series:{stored.Id}", default));
        Assert.Equal(await encryptor.ComputeBlindIndexAsync("4511", "ClientPassport:Series", default), stored.SeriesBlindIndex);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ActiveBackfillPreventsAnOverlappingDualWriteUntilTheBatchCommits(bool postgres)
    {
        await using var store = await BatchStore.CreateAsync(postgres ? modelTemplate : null);
        await using var backfillDb = store.Context();
        var original = await AddPassportAsync(backfillDb);
        var encryptor = new AeadFieldEncryptor(new MemoryKeyStore());
        var settings = Configuration(enabled: true, backfillEnabled: true, dualWrite: true);
        var dualWrite = new ClientPassportEncryptionDualWriteService(encryptor, settings);
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(30));
        var ct = deadline.Token;

        await using var editor = store.Context(dualWrite: dualWrite);
        var edited = await editor.ClientPassports.SingleAsync(item => item.Id == original.Id, ct);
        await editor.Database.OpenConnectionAsync(ct);
        if (postgres)
            await editor.Database.ExecuteSqlRawAsync("SET lock_timeout = '300ms'", ct);
        else
            ((SqliteConnection)editor.Database.GetDbConnection()).DefaultTimeout = 1;

        var pause = new ControlledEncryptor(encryptor, pauseFirst: true);
        var service = new ClientPassportEncryptionBackfillService(backfillDb, pause, settings);
        var backfill = service.RunBatchAsync(ct);
        Exception? editError;
        ClientPassportEncryptionBackfillResult result;
        try
        {
            await pause.Reached.Task.WaitAsync(ct);
            edited.Series = "4511";
            editError = await Record.ExceptionAsync(() => editor.SaveChangesAsync(ct));
        }
        finally
        {
            pause.Release.TrySetResult();
            result = await backfill;
        }

        Assert.NotNull(editError);
        if (postgres)
            Assert.Equal(PostgresErrorCodes.LockNotAvailable, Assert.IsType<PostgresException>(editError.GetBaseException()).SqlState);
        else
            Assert.Contains(Assert.IsType<SqliteException>(editError.GetBaseException()).SqliteErrorCode, new[] { 5, 6 });
        Assert.Equal(original.Id, result.LastProcessedId);
        var backfilled = await backfillDb.ClientPassports.AsNoTracking().SingleAsync(ct);
        Assert.Equal("4510", backfilled.Series);
        var associatedData = $"ClientPassport:Series:{original.Id}";
        Assert.Equal("4510", await encryptor.DecryptAsync(backfilled.SeriesEncrypted!, associatedData, ct));

        await using var retry = store.Context(dualWrite: dualWrite);
        var current = await retry.ClientPassports.SingleAsync(item => item.Id == original.Id, ct);
        current.Series = "4511";
        await retry.SaveChangesAsync(ct);
        var stored = await backfillDb.ClientPassports.AsNoTracking().SingleAsync(ct);
        Assert.Equal("4511", stored.Series);
        Assert.Equal("4511", await encryptor.DecryptAsync(stored.SeriesEncrypted!, associatedData, ct));
        Assert.Equal(await encryptor.ComputeBlindIndexAsync("4511", "ClientPassport:Series", ct), stored.SeriesBlindIndex);
        Assert.Equal(original.Id.ToString(CultureInfo.InvariantCulture), await backfillDb.SystemSettings.AsNoTracking()
            .Where(item => item.Key == "field-encryption.client-passport.backfill.checkpoint")
            .Select(item => item.Value).SingleAsync(ct));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ConcurrentBatchesAdvanceThroughDifferentRowsFromAnAbsentCheckpoint(bool postgres)
    {
        await using var store = await BatchStore.CreateAsync(postgres ? modelTemplate : null);
        await using var firstDb = store.Context();
        var firstPassport = await AddPassportAsync(firstDb);
        var secondPassport = await AddPassportAsync(firstDb);
        var aboutToBegin = new ObserveTransactionStart();
        await using var secondDb = store.Context(interceptor: aboutToBegin);
        var settings = Configuration(enabled: true, backfillEnabled: true, batchSize: 1);
        var encryptor = new AeadFieldEncryptor(new MemoryKeyStore());
        var pause = new ControlledEncryptor(encryptor, pauseFirst: true);
        var firstService = new ClientPassportEncryptionBackfillService(firstDb, pause, settings);
        var secondService = new ClientPassportEncryptionBackfillService(secondDb, encryptor, settings);
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(30));
        var first = firstService.RunBatchAsync(deadline.Token);
        if (await Task.WhenAny(first, pause.Reached.Task).WaitAsync(deadline.Token) == first)
        {
            await first;
            Assert.Fail("The first batch finished before reaching its first encryption.");
        }
        var second = Task.Run(() => secondService.RunBatchAsync(deadline.Token), deadline.Token);
        try
        {
            await aboutToBegin.Reached.Task.WaitAsync(deadline.Token);
        }
        finally
        {
            pause.Release.TrySetResult();
        }

        var results = await Task.WhenAll(first, second);
        Assert.Equal(firstPassport.Id, results[0].LastProcessedId);
        Assert.Equal(secondPassport.Id, results[1].LastProcessedId);
        Assert.All(results, item => Assert.Equal(1, item.Updated));
        Assert.Equal(secondPassport.Id.ToString(CultureInfo.InvariantCulture), await secondDb.SystemSettings.AsNoTracking()
            .Where(item => item.Key == "field-encryption.client-passport.backfill.checkpoint")
            .Select(item => item.Value).SingleAsync());
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task KeyFailureAfterTheFirstFieldLeavesCleanContextAndCanRetry(bool postgres)
    {
        await using var store = await BatchStore.CreateAsync(postgres ? modelTemplate : null);
        await using var db = store.Context();
        var passport = await AddPassportAsync(db);
        var trackedClient = passport.Client;
        var encryptor = new ControlledEncryptor(new AeadFieldEncryptor(new MemoryKeyStore())) { FailOnSecond = true };
        var service = new ClientPassportEncryptionBackfillService(db, encryptor,
            Configuration(enabled: true, backfillEnabled: true));
        await Assert.ThrowsAsync<InvalidOperationException>(() => service.RunBatchAsync(default));

        Assert.False(db.ChangeTracker.HasChanges());
        Assert.Same(trackedClient, db.Clients.Local.Single());
        var withoutCipher = await db.ClientPassports.AsNoTracking().SingleAsync();
        Assert.Null(withoutCipher.SeriesEncrypted);
        Assert.Null(withoutCipher.SeriesBlindIndex);
        Assert.False(await db.SystemSettings.AnyAsync(item => item.Key == "field-encryption.client-passport.backfill.checkpoint"));

        encryptor.FailOnSecond = false;
        var retried = await service.RunBatchAsync(default);
        Assert.Equal(passport.Id, retried.LastProcessedId);
        Assert.Equal(1, retried.Updated);
    }

    private static PaymentContext CreateContext(SqliteConnection connection)
    {
        var options = new DbContextOptionsBuilder<PaymentContext>()
            .UseSqlite(connection)
            .Options;
        return new PaymentContext(options, useObjectAuditModel: false);
    }

    private static async Task<ClientPassport> AddPassportAsync(PaymentContext db)
    {
        var client = new Client
        {
            Name = "Тестовый клиент",
            Email = $"passport-backfill-{Guid.NewGuid():N}@example.test",
            CreatedAt = DateTime.UtcNow,
        };
        var passport = new ClientPassport
        {
            Client = client,
            Series = "4510",
            Number = "123456",
            IssuedBy = "ОВД Тестового района",
            IssuedAt = new DateTime(2020, 1, 2, 0, 0, 0, DateTimeKind.Utc),
            DepartmentCode = "540-001",
            BirthPlacePassport = "г. Новосибирск",
            BirthPlaceFias = "Новосибирск",
            IsPrimary = true,
        };
        db.ClientPassports.Add(passport);
        await db.SaveChangesAsync();
        return passport;
    }

    private static IConfiguration Configuration(bool enabled, bool backfillEnabled, int batchSize = 10, bool dualWrite = false)
        => new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
        {
            ["FieldEncryption:Enabled"] = enabled.ToString(),
            ["FieldEncryption:ClientPassportBackfillEnabled"] = backfillEnabled.ToString(),
            ["FieldEncryption:ClientPassportBackfillBatchSize"] = batchSize.ToString(CultureInfo.InvariantCulture),
            ["FieldEncryption:ClientPassportDualWriteEnabled"] = dualWrite.ToString(),
        }).Build();

    private sealed class BatchStore(SqliteConnection? keeper, PostgreSqlModelTemplate.DatabaseLease? lease) : IAsyncDisposable
    {
        public static async Task<BatchStore> CreateAsync(PostgreSqlModelTemplate? template)
        {
            if (template is not null) return new BatchStore(null, await template.CreateDatabaseAsync());
            var connection = new SqliteConnection($"Data Source=pp_backfill_{Guid.NewGuid():N};Mode=Memory;Cache=Shared;Pooling=False");
            await connection.OpenAsync();
            var store = new BatchStore(connection, null);
            try
            {
                await using var setup = store.Context();
                await setup.Database.EnsureCreatedAsync();
                return store;
            }
            catch
            {
                await store.DisposeAsync();
                throw;
            }
        }

        public PaymentContext Context(IInterceptor? interceptor = null, IClientPassportEncryptionDualWriteService? dualWrite = null)
        {
            if (lease is not null)
            {
                var options = new DbContextOptionsBuilder<PostgreSqlPaymentContext>().UseNpgsql(lease.ConnectionString);
                if (interceptor is not null) options.AddInterceptors(interceptor);
                return new PostgreSqlPaymentContext(options.Options, clientPassportEncryption: dualWrite);
            }
            var sqlite = new DbContextOptionsBuilder<PaymentContext>().UseSqlite(keeper!.ConnectionString);
            if (interceptor is not null) sqlite.AddInterceptors(interceptor);
            return new PaymentContext(sqlite.Options, useObjectAuditModel: false, clientPassportEncryption: dualWrite);
        }

        public async ValueTask DisposeAsync()
        {
            if (keeper is not null) await keeper.DisposeAsync();
            if (lease is not null) await lease.DisposeAsync();
        }
    }

    private sealed class ObserveTransactionStart : DbTransactionInterceptor
    {
        public TaskCompletionSource Reached { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public override ValueTask<InterceptionResult<DbTransaction>> TransactionStartingAsync(
            DbConnection connection, TransactionStartingEventData eventData,
            InterceptionResult<DbTransaction> result, CancellationToken cancellationToken = default)
        {
            Reached.TrySetResult();
            return ValueTask.FromResult(result);
        }
    }

    private sealed class ControlledEncryptor(IFieldEncryptor inner, bool pauseFirst = false) : IFieldEncryptor
    {
        private int _attempts;
        public bool FailOnSecond { get; set; }
        public TaskCompletionSource Reached { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public TaskCompletionSource Release { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public async Task<string> EncryptAsync(string plaintext, string authenticatedContext, CancellationToken ct)
        {
            var attempt = Interlocked.Increment(ref _attempts);
            if (pauseFirst && attempt == 1)
            {
                Reached.TrySetResult();
                await Release.Task.WaitAsync(ct);
            }
            if (FailOnSecond && attempt == 2)
                throw new InvalidOperationException("Синтетический отказ получения ключа.");
            return await inner.EncryptAsync(plaintext, authenticatedContext, ct);
        }

        public Task<string> DecryptAsync(string ciphertext, string authenticatedContext, CancellationToken ct)
            => inner.DecryptAsync(ciphertext, authenticatedContext, ct);

        public Task<string> ComputeBlindIndexAsync(string exactValue, string fieldContext, CancellationToken ct)
            => inner.ComputeBlindIndexAsync(exactValue, fieldContext, ct);

        public Task<string> ComputeBlindIndexForCiphertextAsync(string ciphertext, string exactValue, string fieldContext, CancellationToken ct)
            => inner.ComputeBlindIndexForCiphertextAsync(ciphertext, exactValue, fieldContext, ct);
    }

    private sealed class MemoryKeyStore : IFieldEncryptionKeyStore
    {
        public ValueTask<FieldEncryptionKeyMaterial> GetActiveKeyAsync(CancellationToken ct)
            => GetKeyAsync("test-key", ct);

        public ValueTask<FieldEncryptionKeyMaterial> GetKeyAsync(string keyId, CancellationToken ct)
        {
            ct.ThrowIfCancellationRequested();
            if (keyId != "test-key") throw new InvalidOperationException("Ключ не найден.");
            return ValueTask.FromResult(new FieldEncryptionKeyMaterial(
                keyId,
                Enumerable.Repeat((byte)17, 32).ToArray(),
                Enumerable.Repeat((byte)29, 32).ToArray()));
        }
    }

    private sealed class RotatingKeys : IFieldEncryptionKeyStore
    {
        public string Active = "old";
        public ValueTask<FieldEncryptionKeyMaterial> GetActiveKeyAsync(CancellationToken ct) => GetKeyAsync(Active, ct);
        public ValueTask<FieldEncryptionKeyMaterial> GetKeyAsync(string keyId, CancellationToken ct)
        {
            ct.ThrowIfCancellationRequested();
            var seed = keyId switch { "old" => (byte)17, "new" => (byte)37, _ => throw new InvalidOperationException() };
            return ValueTask.FromResult(new FieldEncryptionKeyMaterial(keyId,
                Enumerable.Repeat(seed, 32).ToArray(), Enumerable.Repeat((byte)(seed + 1), 32).ToArray()));
        }
    }

    private sealed class ThrowingEncryptor : IFieldEncryptor
    {
        public Task<string> EncryptAsync(string plaintext, string authenticatedContext, CancellationToken ct)
            => throw new InvalidOperationException("Encryptor не должен вызываться.");

        public Task<string> DecryptAsync(string ciphertext, string authenticatedContext, CancellationToken ct)
            => throw new InvalidOperationException("Encryptor не должен вызываться.");

        public Task<string> ComputeBlindIndexAsync(string exactValue, string fieldContext, CancellationToken ct)
            => throw new InvalidOperationException("Encryptor не должен вызываться.");
    }
}
