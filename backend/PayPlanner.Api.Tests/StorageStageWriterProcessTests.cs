using System.Diagnostics;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.Configuration;
using Npgsql;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services.Storage;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed partial class StorageStageCapacityServiceTests : IClassFixture<PostgreSqlMigratedTemplate>, IClassFixture<CurrentModelDatabaseTemplates>
{
    private readonly PostgreSqlMigratedTemplate writerPostgresTemplate;
    private readonly SqliteMigratedTemplate writerSqliteModelTemplate;

    public StorageStageCapacityServiceTests(PostgreSqlMigratedTemplate writerPostgresTemplate, CurrentModelDatabaseTemplates currentModel)
        => (this.writerPostgresTemplate, writerSqliteModelTemplate) = (writerPostgresTemplate, currentModel.Sqlite);

    private Task<WriterProcessFixture> CreateWriterFixtureAsync(bool postgres, params IInterceptor[] interceptors)
        => WriterProcessFixture.CreateFromTemplateAsync(writerPostgresTemplate, writerSqliteModelTemplate, postgres, interceptors);

    [Fact]
    public async Task SqliteWriterTemplateMatchesFreshSchemaAndKeepsFixturesIndependent()
    {
        await using var fresh = await WriterProcessFixture.CreateAsync(false);
        await using var first = await CreateWriterFixtureAsync(false);
        await using var second = await CreateWriterFixtureAsync(false);
        Assert.NotEqual(fresh.Root, first.Root);
        Assert.NotEqual(first.Root, second.Root);

        static async Task<string[]> SchemaAsync(PaymentContext db)
        {
            await using var command = db.Database.GetDbConnection().CreateCommand();
            command.CommandText = "SELECT type, name, coalesce(sql, '') FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name";
            await using var reader = await command.ExecuteReaderAsync();
            var rows = new List<string>();
            while (await reader.ReadAsync()) rows.Add($"{reader.GetString(0)}|{reader.GetString(1)}|{reader.GetString(2)}");
            return rows.ToArray();
        }

        static async Task<string> PragmaAsync(PaymentContext db, string name)
        {
            await using var command = db.Database.GetDbConnection().CreateCommand();
            command.CommandText = $"PRAGMA {name}";
            return Convert.ToString(await command.ExecuteScalarAsync())!;
        }

        var expectedSchema = await SchemaAsync(fresh.Db);
        Assert.Equal(expectedSchema, await SchemaAsync(first.Db));
        Assert.Equal(expectedSchema, await SchemaAsync(second.Db));
        foreach (var name in new[] { "foreign_keys", "recursive_triggers", "defer_foreign_keys", "journal_mode", "query_only" })
        {
            var expected = await PragmaAsync(fresh.Db, name);
            Assert.Equal(expected, await PragmaAsync(first.Db, name));
            Assert.Equal(expected, await PragmaAsync(second.Db, name));
        }
        first.Db.SystemSettings.Add(new() { Key = "synthetic.sqlite.template.isolation", Value = "first" });
        await first.Db.SaveChangesAsync();
        Assert.False(await fresh.Db.SystemSettings.AnyAsync(s => s.Key == "synthetic.sqlite.template.isolation"));
        Assert.False(await second.Db.SystemSettings.AnyAsync(s => s.Key == "synthetic.sqlite.template.isolation"));
        await using var independentReader = second.NewContext();
        Assert.False(await independentReader.SystemSettings.AnyAsync(s => s.Key == "synthetic.sqlite.template.isolation"));
    }

    [Theory]
    [InlineData(false, "live")]
    [InlineData(true, "live")]
    [InlineData(false, "missing")]
    [InlineData(true, "missing")]
    [InlineData(false, "partial")]
    [InlineData(true, "partial")]
    [InlineData(false, "complete")]
    [InlineData(true, "complete")]
    [InlineData(false, "missing-marker")]
    [InlineData(true, "missing-marker")]
    [InlineData(false, "changed-proof")]
    [InlineData(true, "changed-proof")]
    public async Task IndependentWriterFenceSurvivesAgeAndAllowsOnlyProvenRecovery(bool postgres, string scenario)
    {
        await using var fixture = await CreateWriterFixtureAsync(postgres);
        var assembly = Path.Combine(AppContext.BaseDirectory, "PayPlanner.StorageStageWriterProbe.dll");
        Assert.True(File.Exists(assembly), "The process probe must be built with the test project.");
        var start = new ProcessStartInfo("dotnet")
        {
            UseShellExecute = false,
            CreateNoWindow = true,
            WindowStyle = ProcessWindowStyle.Hidden,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            WorkingDirectory = fixture.Root
        };
        start.Environment.Clear();
        foreach (var key in new[] { "PATH", "WINDIR", "SystemRoot", "TEMP", "TMP", "LOCALAPPDATA", "DOTNET_ROOT", "DOTNET_ROOT_X64" })
            if (Environment.GetEnvironmentVariable(key) is { } value) start.Environment[key] = value;
        start.Environment["Email__Enabled"] = "false";
        start.Environment["BackgroundServices__Enabled"] = "false";
        if (postgres) start.Environment["PAYPLANNER_TEST_POSTGRES"] = fixture.AdminConnectionString!;
        start.ArgumentList.Add(assembly);
        start.ArgumentList.Add(postgres ? "postgres" : "sqlite");
        start.ArgumentList.Add(fixture.Root);
        start.ArgumentList.Add(scenario is "partial" or "complete" ? scenario : "missing");
        using var writer = Process.Start(start) ?? throw new InvalidOperationException("Owned writer did not start.");
        var processIdentity = OwnedProcessIdentity.Capture(writer);
        var output = writer.StandardOutput.ReadToEndAsync();
        var errors = writer.StandardError.ReadToEndAsync();
        try
        {
            var readyPath = Path.Combine(fixture.Root, "writer-ready.json");
            var deadline = DateTime.UtcNow.AddSeconds(20);
            while (!File.Exists(readyPath) && !writer.HasExited && DateTime.UtcNow < deadline) await Task.Delay(50);
            Assert.True(File.Exists(readyPath), writer.HasExited ? await errors : "Writer readiness timed out.");
            using var ready = JsonDocument.Parse(await File.ReadAllTextAsync(readyPath));
            Assert.Equal(writer.Id, ready.RootElement.GetProperty("ProcessId").GetInt32());
            Assert.Equal(processIdentity, ready.RootElement.GetProperty("ProcessIdentity").GetString());
            var ticket = ready.RootElement.GetProperty("Ticket").Deserialize<StorageStageCapacityTicket>()!;
            Assert.StartsWith("stage:writer-v1:", ticket.Key);
            var marker = Path.Combine(fixture.Root, "objects", ".stage-writer-fences-v1", ticket.ObjectId.ToString("N") + ".lock");
            Assert.True(File.Exists(marker));
            var old = DateTime.UtcNow.AddHours(-12);
            await fixture.Db.StorageCapacityReservations.Where(row => row.IdempotencyKey == ticket.Key)
                .ExecuteUpdateAsync(setters => setters.SetProperty(row => row.CreatedAt, old).SetProperty(row => row.UpdatedAt, old));
            // The independent child has received a durable ticket. Twelve hours
            // of apparent age must not allow recovery to bypass its live fence.
            foreach (var apply in new[] { false, true })
            {
                var live = await fixture.Stages.ReconcilePendingAsync(apply, 10, TimeSpan.FromMinutes(10), default);
                Assert.Equal("writerNotProvenStopped", Assert.Single(live.Items).Status);
                Assert.Equal(0, live.Settled);
                Assert.Equal(StorageCapacityReservationStatuses.Pending, await fixture.StatusAsync(ticket.Key));
            }
            if (scenario == "live") return;
            await StopOwnedWriterAsync();
            {
                // Process exit and kernel handle rundown are separate events.
                // Recover or prepare tampering only after the SAME marker can be opened
                // exclusively; do not weaken either live-writer assertion.
                var quiescentDeadline = DateTime.UtcNow.AddSeconds(5);
                while (true)
                {
                    try
                    {
                        await using var exclusive = new FileStream(marker, FileMode.Open, FileAccess.ReadWrite, FileShare.None);
                        break;
                    }
                    catch (IOException) when (DateTime.UtcNow < quiescentDeadline) { await Task.Delay(20); }
                }
            }
            if (scenario == "missing-marker") File.Delete(marker);
            if (scenario == "changed-proof") await File.WriteAllTextAsync(marker, new string('0', 64));
            var recoverable = scenario is "missing" or "complete";
            var preview = await fixture.Stages.ReconcilePendingAsync(false, 10, TimeSpan.FromMinutes(10), default);
            var expected = scenario switch
            {
                "missing" => "eligibleMissingStage",
                "complete" => "eligible",
                "partial" => "incompleteFile",
                _ => "writerNotProvenStopped"
            };
            Assert.Equal(expected, Assert.Single(preview.Items).Status);
            Assert.Equal(recoverable ? 1 : 0, preview.Eligible);
            Assert.Equal(0, preview.Settled);
            Assert.Equal(StorageCapacityReservationStatuses.Pending, await fixture.StatusAsync(ticket.Key));
            var applied = await fixture.Stages.ReconcilePendingAsync(true, 10, TimeSpan.FromMinutes(10), default);
            Assert.Equal(recoverable ? 1 : 0, applied.Settled);
            Assert.Equal(recoverable ? StorageCapacityReservationStatuses.Released : StorageCapacityReservationStatuses.Pending,
                await fixture.StatusAsync(ticket.Key));
            if (scenario == "missing")
            {
                Assert.Equal("releasedMissingStage", Assert.Single(applied.Items).Status);
                Assert.False(File.Exists(ticket.AbsolutePath));
                Assert.False(File.Exists(marker));
            }
            if (scenario == "missing-marker") Assert.False(File.Exists(marker));
            if (scenario is "partial" or "complete")
                Assert.Equal(scenario == "complete" ? new byte[] { 1, 2, 3, 4 } : new byte[] { 1, 2 },
                    await File.ReadAllBytesAsync(ticket.AbsolutePath));
            Assert.Equal(1, await fixture.Db.StorageCapacityReservations.CountAsync());
            Assert.Equal(0, await fixture.Db.StorageObjects.CountAsync());
        }
        finally
        {
            await StopOwnedWriterAsync();
            await output;
            await errors;
        }

        async Task StopOwnedWriterAsync()
        {
            if (writer.HasExited) return;
            using var observed = Process.GetProcessById(writer.Id);
            Assert.Equal(processIdentity, OwnedProcessIdentity.Capture(observed));
            writer.Kill();
            await writer.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(10));
        }
    }

    [Theory]
    [InlineData(false, false)]
    [InlineData(true, false)]
    [InlineData(false, true)]
    [InlineData(true, true)]
    public async Task StoppedCompatibilityWriterReleasesOnlyItsReservation(bool postgres, bool published)
    {
        if (!OperatingSystem.IsLinux()) return;
        await using var fixture = await CreateWriterFixtureAsync(postgres);
        var assembly = Path.Combine(AppContext.BaseDirectory, "PayPlanner.StorageStageWriterProbe.dll");
        Assert.True(File.Exists(assembly));
        var start = new ProcessStartInfo("dotnet")
        {
            UseShellExecute = false,
            RedirectStandardError = true,
            WorkingDirectory = fixture.Root
        };
        start.Environment.Clear();
        foreach (var key in new[] { "PATH", "DOTNET_ROOT", "DOTNET_ROOT_X64" })
            if (Environment.GetEnvironmentVariable(key) is { } value) start.Environment[key] = value;
        start.Environment["Email__Enabled"] = "false";
        start.Environment["BackgroundServices__Enabled"] = "false";
        if (postgres) start.Environment["PAYPLANNER_TEST_POSTGRES"] = fixture.AdminConnectionString!;
        start.ArgumentList.Add(assembly);
        start.ArgumentList.Add(postgres ? "postgres" : "sqlite");
        start.ArgumentList.Add(fixture.Root);
        start.ArgumentList.Add(published ? "compatibility-published" : "compatibility-writing");
        using var writer = Process.Start(start) ?? throw new InvalidOperationException("Owned compatibility writer did not start.");
        var identity = OwnedProcessIdentity.Capture(writer);
        var errors = writer.StandardError.ReadToEndAsync();

        try
        {
            var readyPath = Path.Combine(fixture.Root, "writer-ready.json");
            var deadline = DateTime.UtcNow.AddSeconds(25);
            while (!File.Exists(readyPath) && !writer.HasExited && DateTime.UtcNow < deadline) await Task.Delay(25);
            Assert.True(File.Exists(readyPath), writer.HasExited ? await errors : "Compatibility writer readiness timed out.");
            using var ready = JsonDocument.Parse(await File.ReadAllTextAsync(readyPath));
            Assert.Equal(writer.Id, ready.RootElement.GetProperty("ProcessId").GetInt32());
            Assert.Equal(identity, ready.RootElement.GetProperty("ProcessIdentity").GetString());
            var ticket = Assert.IsType<StorageStageCapacityTicket>(
                ready.RootElement.GetProperty("Ticket").Deserialize<StorageStageCapacityTicket>());
            var root = Path.Combine(fixture.Root, "App_Data");
            Assert.Equal(StorageCapacityAdmission.ResourceKey("legacy-local", "files"), ticket.ResourceKey);
            Assert.Equal(Path.Combine(root, "case-documents", "1", "compatibility.tmp"), ticket.AbsolutePath);
            var directory = Path.GetDirectoryName(ticket.AbsolutePath)!;
            var destination = Path.Combine(directory, "compatibility.pdf");
            var neighbor = Path.Combine(directory, "neighbor.pdf");
            var marker = Path.Combine(root, ".stage-writer-fences-v1", ticket.ObjectId.ToString("N") + ".lock");
            var bytes = new byte[81921];
            Array.Fill(bytes, (byte)0x5a);
            await File.WriteAllBytesAsync(neighbor, bytes);
            Assert.True(File.Exists(marker));
            Assert.False(File.Exists(ticket.AbsolutePath));
            Assert.Equal(published, File.Exists(destination));

            var old = DateTime.UtcNow.AddHours(-12);
            Assert.Equal(1, await fixture.Db.StorageCapacityReservations.Where(r => r.IdempotencyKey == ticket.Key)
                .ExecuteUpdateAsync(s => s.SetProperty(r => r.CreatedAt, old).SetProperty(r => r.UpdatedAt, old)));
            var epoch = await EpochAsync();
            foreach (var apply in new[] { false, true })
            {
                var live = await ReconcileAsync(apply);
                Assert.Equal("writerNotProvenStopped", Assert.Single(live.Items).Status);
                Assert.Equal(0, live.Settled);
                Assert.Equal(StorageCapacityReservationStatuses.Pending, await fixture.StatusAsync(ticket.Key));
                Assert.Equal(epoch, await EpochAsync());
            }

            await StopWriterAsync();
            var preview = await ReconcileAsync(false);
            Assert.Equal("eligibleMissingStage", Assert.Single(preview.Items).Status);
            Assert.Equal(1, preview.Eligible);
            Assert.Equal(0, preview.Settled);
            Assert.True(File.Exists(marker));
            Assert.Equal(epoch, await EpochAsync());
            var applied = await ReconcileAsync(true);
            Assert.Equal("releasedMissingStage", Assert.Single(applied.Items).Status);
            Assert.Equal(1, applied.Settled);
            Assert.Equal(StorageCapacityReservationStatuses.Released, await fixture.StatusAsync(ticket.Key));
            Assert.False(File.Exists(marker));
            Assert.False(File.Exists(ticket.AbsolutePath));
            Assert.Equal(epoch + 1, await EpochAsync());

            if (published) Assert.Equal(bytes, await File.ReadAllBytesAsync(destination));
            else Assert.False(File.Exists(destination));
            Assert.Equal(bytes, await File.ReadAllBytesAsync(neighbor));
            Assert.Empty((await ReconcileAsync(true)).Items);
            Assert.Equal(epoch + 1, await EpochAsync());
            Assert.Equal(1, await fixture.Db.StorageCapacityReservations.CountAsync());
            Assert.Equal(0, await fixture.Db.StorageObjects.CountAsync());
        }
        finally
        {
            await StopWriterAsync();
            await errors;
        }

        Task<StorageStageRecoveryReport> ReconcileAsync(bool apply) =>
            fixture.Stages.ReconcilePendingAsync(apply, 10, TimeSpan.FromMinutes(10), default);

        Task<long> EpochAsync() => fixture.Db.StorageCapacityEpochs.Select(e => e.Version).SingleAsync();

        async Task StopWriterAsync()
        {
            if (writer.HasExited) return;
            Assert.Equal(identity, OwnedProcessIdentity.Capture(writer));
            writer.Kill();
            await writer.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(10));
        }
    }

    private sealed class WriterProcessFixture : IAsyncDisposable
    {
        private const string Prefix = "pp_stage_fence_";
        private readonly string _name;
        private readonly NpgsqlConnection? _admin;
        private readonly PostgreSqlMigratedTemplate.DatabaseLease? _databaseLease;
        private readonly string? _probeConnectionString;
        public string Root { get; }
        public PaymentContext Db { get; }
        public StorageStageCapacityService Stages { get; }
        public string? AdminConnectionString => _probeConnectionString;

        private WriterProcessFixture(string name, string root, PaymentContext db, NpgsqlConnection? admin, string? probeConnectionString,
            PostgreSqlMigratedTemplate.DatabaseLease? databaseLease)
        {
            (_name, Root, Db, _admin) = (name, root, db, admin);
            _probeConnectionString = probeConnectionString;
            _databaseLease = databaseLease;
            Stages = CreateStages(db);
        }

        public StorageStageCapacityService CreateStages(PaymentContext context)
        {
            var configuration = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
            {
                [LocalStoragePaths.RootConfigurationKey] = Path.Combine(Root, "objects"),
                ["Email:Enabled"] = "false",
                ["BackgroundServices:Enabled"] = "false"
            }).Build();
            var environment = new TestEnvironment(Root);
            return new(context, new StorageProviderRegistry([new LocalStorageProvider(environment, configuration)]),
                new StaticOptions(new() { Enabled = true, UploadCapacityChecksEnabled = true, UploadMinimumFreeBytes = 0 }),
                environment, configuration);
        }

        public PaymentContext NewContext(params IInterceptor[] interceptors) => Db.Database.IsNpgsql()
            ? new PostgreSqlPaymentContext(new DbContextOptionsBuilder<PostgreSqlPaymentContext>()
                .UseNpgsql(Db.Database.GetConnectionString()).AddInterceptors(interceptors)
                .Options, useObjectAuditModel: false)
            : new PaymentContext(new DbContextOptionsBuilder<PaymentContext>()
                .UseSqlite(Db.Database.GetConnectionString()).AddInterceptors(interceptors).Options);

        // Explicit migration tests retain their fresh, uncached database path.
        public static Task<WriterProcessFixture> CreateAsync(bool postgres, params IInterceptor[] interceptors)
            => CreateCoreAsync(null, null, postgres, interceptors);

        public static Task<WriterProcessFixture> CreateFromTemplateAsync(PostgreSqlMigratedTemplate template,
            SqliteMigratedTemplate sqliteTemplate, bool postgres, params IInterceptor[] interceptors)
            => CreateCoreAsync(template, sqliteTemplate, postgres, interceptors);

        private static async Task<WriterProcessFixture> CreateCoreAsync(PostgreSqlMigratedTemplate? template,
            SqliteMigratedTemplate? sqliteTemplate, bool postgres, IInterceptor[] interceptors)
        {
            PaymentContext? db = null;
            NpgsqlConnection? admin = null;
            PostgreSqlMigratedTemplate.DatabaseLease? databaseLease = null;
            string? probeConnectionString = null;
            try
            {
                if (postgres && template is not null)
                    databaseLease = await template.CreateDatabaseAsync(Prefix);
                // The independent process derives its database name from this owned root.
                var name = databaseLease?.Name ?? Prefix + Guid.NewGuid().ToString("N");
                var root = Path.Combine(Path.GetTempPath(), name);
                Directory.CreateDirectory(root);
                if (databaseLease is not null)
                {
                    probeConnectionString = databaseLease.ConnectionString;
                    db = new PostgreSqlPaymentContext(new DbContextOptionsBuilder<PostgreSqlPaymentContext>()
                        .UseNpgsql(probeConnectionString).AddInterceptors(interceptors).Options,
                        useObjectAuditModel: false);
                }
                else if (postgres)
                {
                    Assert.False(string.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable("PAYPLANNER_TEST_POSTGRES")));
                    var settings = new NpgsqlConnectionStringBuilder(Environment.GetEnvironmentVariable("PAYPLANNER_TEST_POSTGRES"))
                    { Database = "postgres", Pooling = false };
                    Assert.True(settings.Host is "127.0.0.1" or "::1");
                    admin = new(settings.ConnectionString);
                    await admin.OpenAsync();
                    await using var create = admin.CreateCommand();
                    create.CommandText = $"CREATE DATABASE \"{name}\"";
                    await create.ExecuteNonQueryAsync();
                    Console.WriteLine($"Owned stage fence database: {name}");
                    settings.Database = name;
                    probeConnectionString = settings.ConnectionString;
                    // Migrations use the complete snapshot model; runtime fault injection stays scoped.
                    await using (var migrationDb = new PostgreSqlPaymentContext(
                        new DbContextOptionsBuilder<PostgreSqlPaymentContext>().UseNpgsql(settings.ConnectionString).Options))
                    {
                        await migrationDb.Database.MigrateAsync();
                        Assert.False(migrationDb.Database.HasPendingModelChanges());
                    }
                    db = new PostgreSqlPaymentContext(new DbContextOptionsBuilder<PostgreSqlPaymentContext>()
                        .UseNpgsql(settings.ConnectionString).AddInterceptors(interceptors).Options,
                        useObjectAuditModel: false);
                }
                else
                {
                    var sqlitePath = Path.Combine(root, "fixture.sqlite");
                    if (sqliteTemplate is not null)
                    {
                        await using var clone = await sqliteTemplate.CreateFileDatabaseAsync(sqlitePath);
                    }
                    db = new PaymentContext(new DbContextOptionsBuilder<PaymentContext>()
                        .UseSqlite($"Data Source={sqlitePath};Pooling=False").AddInterceptors(interceptors).Options);
                    if (sqliteTemplate is null) await db.Database.EnsureCreatedAsync();
                    // Keep this fixture's unpooled connection alive while independent readers and the child writer run.
                    // Disposing Db closes only this owned connection before strict directory cleanup.
                    await db.Database.OpenConnectionAsync();
                    if (sqliteTemplate is not null)
                    {
                        // EnsureCreated enables WAL for file databases. Preserve that behaviour
                        // for independent readers and child writers after copying the schema.
                        await using var journal = db.Database.GetDbConnection().CreateCommand();
                        journal.CommandText = "PRAGMA journal_mode=WAL";
                        Assert.Equal("wal", Convert.ToString(await journal.ExecuteScalarAsync()));
                    }
                }
                var emailSetting = await db.SystemSettings.SingleOrDefaultAsync(row => row.Key == "notifications.email.enabled");
                if (emailSetting is null) db.SystemSettings.Add(new() { Key = "notifications.email.enabled", Value = "false" });
                else emailSetting.Value = "false";
                await db.SaveChangesAsync();
                return new(name, root, db, admin, probeConnectionString, databaseLease);
            }
            catch (Exception error)
            {
                try
                {
                    if (db is not null) await db.DisposeAsync();
                    if (databaseLease is not null) await databaseLease.DisposeAsync();
                }
                catch (Exception cleanup) { throw new AggregateException(error, cleanup); }
                finally { if (admin is not null) await admin.DisposeAsync(); }
                // Keep failed file/uncached database provisions available for diagnosis.
                throw;
            }
        }

        public Task<string> StatusAsync(string key) => Db.StorageCapacityReservations.AsNoTracking()
            .Where(row => row.IdempotencyKey == key).Select(row => row.Status).SingleAsync();

        public async ValueTask DisposeAsync()
        {
            await Db.DisposeAsync();
            if (_databaseLease is not null) await _databaseLease.DisposeAsync();
            if (_admin is not null)
            {
                Assert.StartsWith(Prefix, _name);
                Assert.True(Guid.TryParseExact(_name[Prefix.Length..], "N", out _));
                await using var command = _admin.CreateCommand();
                command.CommandText = "SELECT count(*) FROM pg_stat_activity WHERE datname = @name";
                command.Parameters.AddWithValue("name", _name);
                for (var attempt = 0; attempt < 50 && Convert.ToInt64(await command.ExecuteScalarAsync()) != 0; attempt++) await Task.Delay(100);
                Assert.Equal(0, Convert.ToInt64(await command.ExecuteScalarAsync()));
                command.Parameters.Clear();
                command.CommandText = $"DROP DATABASE \"{_name}\"";
                await command.ExecuteNonQueryAsync();
                await _admin.DisposeAsync();
            }
            Assert.Equal(Path.GetFullPath(Path.GetTempPath()).TrimEnd(Path.DirectorySeparatorChar), Path.GetDirectoryName(Path.GetFullPath(Root)));
            Assert.Equal(_name, Path.GetFileName(Root));
            try
            {
                Directory.Delete(Root, recursive: true);
            }
            catch (Exception failure) when (failure is IOException or UnauthorizedAccessException)
            {
                Console.WriteLine("PP_OWN_SQLITE_CLEANUP_FAILURE " + JsonSerializer.Serialize(new
                {
                    OwnedRoot = Path.GetFileName(Root),
                    ExceptionType = failure.GetType().FullName,
                    failure.HResult
                }));
                throw;
            }
        }
    }
}
