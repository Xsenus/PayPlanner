using System.Data.Common;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.Configuration;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed class ClientPassportBlindIndexDatabaseTests(PostgreSqlModelTemplate modelTemplate)
    : IClassFixture<PostgreSqlModelTemplate>
{
    private const string Series = "4510";
    private const string Number = "123456";
    private const string SeriesContext = "ClientPassport:Series";
    private const string NumberContext = "ClientPassport:Number";

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task StoredPassportIndexesLookupAnExactScopedPairWithoutSelectingPlaintext(bool postgres)
    {
        await using var lease = postgres ? await modelTemplate.CreateDatabaseAsync() : null;
        await using var sqlite = postgres ? null : new SqliteConnection("Data Source=:memory:");
        var commands = new LookupCommandRecorder();
        await using PaymentContext db = postgres
            ? new PostgreSqlPaymentContext(new DbContextOptionsBuilder<PostgreSqlPaymentContext>()
                .UseNpgsql(lease!.ConnectionString).AddInterceptors(commands).Options)
            : new PaymentContext(new DbContextOptionsBuilder<PaymentContext>()
                .UseSqlite(sqlite!).AddInterceptors(commands).Options);
        if (sqlite is not null)
        {
            await sqlite.OpenAsync();
            await db.Database.EnsureCreatedAsync();
        }

        var ownClient = new Client { Name = "Тестовый клиент", Email = "blind-own@example.test" };
        var otherClient = new Client { Name = "Другой клиент", Email = "blind-other@example.test" };
        var historical = new ClientPassport { Client = ownClient, Series = Series, Number = Number };
        var current = new ClientPassport { Client = ownClient, Series = Series, Number = Number };
        var other = new ClientPassport { Client = otherClient, Series = Series, Number = Number };
        var otherNumber = new ClientPassport { Client = ownClient, Series = Series, Number = "123457" };
        var legacy = new ClientPassport { Client = ownClient, Series = Series, Number = Number };
        db.ClientPassports.AddRange(historical, current, other, otherNumber, legacy);
        await db.SaveChangesAsync();

        var settings = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
        {
            ["FieldEncryption:Enabled"] = "true",
            ["FieldEncryption:ClientPassportDualWriteEnabled"] = "true",
        }).Build();
        var keys = new SyntheticKeys();
        var encryptor = new AeadFieldEncryptor(keys);
        var writer = new ClientPassportEncryptionDualWriteService(encryptor, settings);
        await writer.ProtectAsync(historical, null, default);
        await writer.ProtectAsync(other, null, default);
        keys.ActiveKeyId = "current";
        await writer.ProtectAsync(current, null, default);
        await writer.ProtectAsync(otherNumber, null, default);
        await db.SaveChangesAsync();

        var indexes = postgres
            ? await db.Database.SqlQueryRaw<string>(
                """
                SELECT indexname AS "Value" FROM pg_indexes
                WHERE schemaname = current_schema() AND tablename = 'ClientPassports'
                """).ToArrayAsync()
            : await db.Database.SqlQueryRaw<string>(
                """SELECT name AS "Value" FROM pragma_index_list('ClientPassports')""").ToArrayAsync();
        Assert.Contains("IX_ClientPassports_ClientId_SeriesBlind_NumberBlind", indexes);

        // Historic key selection is known to this fixture from its seeded envelope.
        // There is no application endpoint or lookup across unapproved key versions.
        var historicalSeries = await encryptor.ComputeBlindIndexForCiphertextAsync(
            historical.SeriesEncrypted!, "　４５１０　", SeriesContext, default);
        var historicalNumber = await encryptor.ComputeBlindIndexForCiphertextAsync(
            historical.NumberEncrypted!, Number, NumberContext, default);
        var currentSeries = await encryptor.ComputeBlindIndexAsync("　４５１０　", SeriesContext, default);
        var currentNumber = await encryptor.ComputeBlindIndexAsync(Number, NumberContext, default);
        Assert.NotEqual(historicalSeries, currentSeries);
        Assert.NotEqual(historicalNumber, currentNumber);

        commands.Start();
        Assert.Equal(new[] { historical.Id }, await FindMatchingIdsAsync(ownClient.Id, historicalSeries, historicalNumber));
        var equalityCommand = Assert.Single(commands.Stop());
        Assert.Contains(nameof(ClientPassport.ClientId), equalityCommand.Sql, StringComparison.Ordinal);
        Assert.Contains(nameof(ClientPassport.SeriesBlindIndex), equalityCommand.Sql, StringComparison.Ordinal);
        Assert.Contains(nameof(ClientPassport.NumberBlindIndex), equalityCommand.Sql, StringComparison.Ordinal);
        Assert.DoesNotContain("\"Series\"", equalityCommand.Sql, StringComparison.Ordinal);
        Assert.DoesNotContain("\"Number\"", equalityCommand.Sql, StringComparison.Ordinal);
        Assert.DoesNotContain(nameof(ClientPassport.SeriesEncrypted), equalityCommand.Sql, StringComparison.Ordinal);
        Assert.DoesNotContain(nameof(ClientPassport.NumberEncrypted), equalityCommand.Sql, StringComparison.Ordinal);
        Assert.DoesNotContain(Series, equalityCommand.Sql, StringComparison.Ordinal);
        Assert.DoesNotContain(Number, equalityCommand.Sql, StringComparison.Ordinal);
        Assert.Equal(new[] { historicalNumber, historicalSeries }.Order().ToArray(),
            equalityCommand.StringParameters.Order().ToArray());
        Assert.Contains(ownClient.Id, equalityCommand.ClientIdParameters);

        Assert.Equal(new[] { current.Id }, await FindMatchingIdsAsync(ownClient.Id, currentSeries, currentNumber));
        Assert.Equal(new[] { other.Id }, await FindMatchingIdsAsync(otherClient.Id, historicalSeries, historicalNumber));
        Assert.Empty(await FindMatchingIdsAsync(otherClient.Id, currentSeries, currentNumber));
        Assert.Empty(await FindMatchingIdsAsync(ownClient.Id, historicalSeries, currentNumber));
        Assert.Empty(await FindMatchingIdsAsync(ownClient.Id,
            await encryptor.ComputeBlindIndexAsync("451", SeriesContext, default), currentNumber));
        Assert.Empty(await FindMatchingIdsAsync(ownClient.Id,
            await encryptor.ComputeBlindIndexAsync(Series, NumberContext, default), currentNumber));
        Assert.Null(legacy.SeriesBlindIndex);
        Assert.Null(legacy.NumberBlindIndex);

        Task<int[]> FindMatchingIdsAsync(int clientId, string seriesIndex, string numberIndex)
            => db.ClientPassports.AsNoTracking()
                .Where(passport => passport.ClientId == clientId && passport.SeriesBlindIndex == seriesIndex
                    && passport.NumberBlindIndex == numberIndex)
                .Select(passport => passport.Id).ToArrayAsync();
    }

    private sealed record RecordedLookup(string Sql, string[] StringParameters, int[] ClientIdParameters);

    private sealed class LookupCommandRecorder : DbCommandInterceptor
    {
        private readonly List<RecordedLookup> _commands = [];
        private bool _record;

        public void Start() => _record = true;

        public IReadOnlyList<RecordedLookup> Stop()
        {
            _record = false;
            return _commands;
        }

        public override ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(
            DbCommand command, CommandEventData eventData, InterceptionResult<DbDataReader> result,
            CancellationToken cancellationToken = default)
        {
            if (_record)
            {
                var values = command.Parameters.Cast<DbParameter>().Select(parameter => parameter.Value).ToArray();
                _commands.Add(new RecordedLookup(command.CommandText, values.OfType<string>().ToArray(),
                    values.OfType<int>().ToArray()));
            }
            return ValueTask.FromResult(result);
        }
    }

    private sealed class SyntheticKeys : IFieldEncryptionKeyStore
    {
        public string ActiveKeyId { get; set; } = "historical";

        public ValueTask<FieldEncryptionKeyMaterial> GetActiveKeyAsync(CancellationToken ct) => GetKeyAsync(ActiveKeyId, ct);

        public ValueTask<FieldEncryptionKeyMaterial> GetKeyAsync(string keyId, CancellationToken ct)
        {
            ct.ThrowIfCancellationRequested();
            var seed = keyId switch
            {
                "historical" => (byte)17,
                "current" => (byte)29,
                _ => throw new InvalidOperationException("Неизвестный синтетический ключ."),
            };
            return ValueTask.FromResult(new FieldEncryptionKeyMaterial(keyId,
                Enumerable.Repeat(seed, 32).ToArray(), Enumerable.Repeat((byte)(seed + 11), 32).ToArray()));
        }
    }
}
