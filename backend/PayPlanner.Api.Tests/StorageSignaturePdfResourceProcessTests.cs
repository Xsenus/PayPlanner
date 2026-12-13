using System.Diagnostics;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Storage;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed partial class StorageStageCapacityServiceTests
{
    private static async Task<FileStream> OpenStoppedSnapshotAsync(string path)
    {
        // The producer has exited, but Windows may still own the moved PDF handle.
        // Retry only ERROR_SHARING_VIOLATION. Keep this handle for all assertions.
        const int sharingViolation = unchecked((int)0x80070020);
        var elapsed = Stopwatch.StartNew();
        while (true)
        {
            try { return File.OpenRead(path); }
            catch (IOException error) when (OperatingSystem.IsWindows() && error.HResult == sharingViolation
                && elapsed.Elapsed < TimeSpan.FromSeconds(5))
            {
                await Task.Delay(20);
            }
        }
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public Task IndependentSignaturePdfMeasuresSuccessfulProducerResources(bool postgres)
        => RunIndependentSignaturePdfProbeAsync(postgres, "pdf-metrics");

    [Theory]
    [InlineData(false, "pdf-before-move")]
    [InlineData(true, "pdf-before-move")]
    [InlineData(false, "pdf-before-registration")]
    [InlineData(true, "pdf-before-registration")]
    [InlineData(false, "candidate")]
    [InlineData(true, "candidate")]
    [InlineData(false, "quota")]
    [InlineData(true, "quota")]
    public Task IndependentSignaturePdfReopensNativeSnapshotAfterProducerKillBeforeRegistration(bool postgres, string boundary)
        => RunIndependentSignaturePdfProbeAsync(postgres, boundary);

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public Task IndependentSignaturePdfCleanupRequiresProducerExitAfterSettlement(bool postgres)
        => RunIndependentSignaturePdfProbeAsync(postgres, "pdf-after-settlement");

    private async Task RunIndependentSignaturePdfProbeAsync(bool postgres, string boundary)
    {
        var beforeRegistration = boundary != "pdf-metrics";
        var afterSettlement = boundary == "pdf-after-settlement";
        var beforeMove = boundary == "pdf-before-move";
        var phase = boundary is "candidate" or "quota" ? "pdf-before-registration" : boundary;
        var size = beforeRegistration ? 64 : StorageStageFileReceipt.MaximumBlockBytes * 4 + 4;
        await using var f = await CreateWriterFixtureAsync(postgres);
        var source = RandomNumberGenerator.GetBytes(size);
        "%PDF-1.7"u8.CopyTo(source);
        var sourceSha = Convert.ToHexString(SHA256.HashData(source)).ToLowerInvariant();
        await File.WriteAllBytesAsync(Path.Combine(f.Root, "pdf-owned-source.pdf"), source);
        var assembly = Path.Combine(AppContext.BaseDirectory, "PayPlanner.StorageStageWriterProbe.dll");
        Assert.True(File.Exists(assembly));
        var start = new ProcessStartInfo("dotnet")
        {
            UseShellExecute = false,
            CreateNoWindow = true,
            WindowStyle = ProcessWindowStyle.Hidden,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            WorkingDirectory = f.Root
        };
        start.Environment.Clear();
        foreach (var key in new[] { "PATH", "WINDIR", "SystemRoot", "TEMP", "TMP", "LOCALAPPDATA", "DOTNET_ROOT", "DOTNET_ROOT_X64" })
            if (Environment.GetEnvironmentVariable(key) is { } value) start.Environment[key] = value;
        start.Environment["Email__Enabled"] = "false";
        start.Environment["BackgroundServices__Enabled"] = "false";
        if (postgres) start.Environment["PAYPLANNER_TEST_POSTGRES"] = f.AdminConnectionString!;
        start.ArgumentList.Add(assembly);
        start.ArgumentList.Add(postgres ? "postgres" : "sqlite");
        start.ArgumentList.Add(f.Root);
        start.ArgumentList.Add(phase);
        using var writer = Process.Start(start) ?? throw new InvalidOperationException("Owned checkpoint writer did not start.");
        var processIdentity = OwnedProcessIdentity.Capture(writer);
        var output = writer.StandardOutput.ReadToEndAsync();
        var errors = writer.StandardError.ReadToEndAsync();
        try
        {
            var readyPath = Path.Combine(f.Root, "writer-ready.json");
            var deadline = DateTime.UtcNow.AddSeconds(60);
            while (!File.Exists(readyPath) && !writer.HasExited && DateTime.UtcNow < deadline) await Task.Delay(50);
            Assert.True(File.Exists(readyPath), writer.HasExited ? await errors : "Checkpoint writer readiness timed out.");
            using var ready = JsonDocument.Parse(await File.ReadAllTextAsync(readyPath));
            Assert.Equal(writer.Id, ready.RootElement.GetProperty("ProcessId").GetInt32());
            Assert.Equal(processIdentity, ready.RootElement.GetProperty("ProcessIdentity").GetString());
            var ticket = ready.RootElement.GetProperty("Ticket").Deserialize<StorageStageCapacityTicket>()!;
            var storageRoot = Path.GetFullPath(Path.Combine(f.Root, "objects"));
            if (beforeRegistration)
            {
                Assert.Equal(storageRoot, Path.GetDirectoryName(Path.GetFullPath(ticket.AbsolutePath)));
                Assert.Equal(beforeMove || afterSettlement, File.Exists(ticket.AbsolutePath));

                StorageCapacityReservation beforeKill;
                await using (var observer = f.NewContext())
                {
                    beforeKill = Assert.Single(await observer.StorageCapacityReservations.AsNoTracking().ToArrayAsync());
                    Assert.Equal(StorageCapacityReservationStatuses.Released, beforeKill.Status);
                    Assert.NotNull(beforeKill.ReleasedAt);
                    Assert.Equal(ticket.Key, beforeKill.IdempotencyKey);
                    Assert.NotEqual(Guid.Empty, beforeKill.ObjectId);
                    Assert.Equal(ticket.ObjectId, beforeKill.ObjectId);
                    Assert.Equal(ticket.RelativePath, beforeKill.LocalLocator);
                    Assert.Equal(ticket.ResourceKey, beforeKill.ResourceKey);
                    Assert.Equal(ticket.RootIdentity, beforeKill.StageRootIdentity);
                    Assert.Equal(ticket.WriterMarkerIdentity, beforeKill.StageWriterMarkerIdentity);
                    Assert.False(beforeKill.StageWriterAdmissionPending);
                    Assert.Equal(source.LongLength, beforeKill.Bytes);
                    Assert.NotNull(beforeKill.ProductContextJson);
                    Assert.Empty(await observer.ElectronicSignatureEnvelopes.AsNoTracking().ToArrayAsync());
                }
                var snapshotDirectory = Path.Combine(storageRoot, beforeKill.ObjectId.ToString("N"));
                var snapshotPath = Path.Combine(snapshotDirectory, "original.pdf");
                Assert.Equal(!beforeMove && !afterSettlement, File.Exists(snapshotPath));

                using var physicalSize = JsonDocument.Parse(beforeKill.ProductContextJson!);
                Assert.Equal(afterSettlement ? 1 : 2, physicalSize.RootElement.GetProperty("Version").GetInt32());
                var initialBinding = physicalSize.RootElement.GetProperty("InitialBindingHash").GetString()!;
                Assert.Equal(ticket.SizeBytes, physicalSize.RootElement.GetProperty("UpperBound").GetInt64());
                Assert.Equal(source.LongLength, physicalSize.RootElement.GetProperty("ActualBytes").GetInt64());
                var confirmedBinding = FormattableString.Invariant($"{initialBinding}\nphysical-size:{source.LongLength}");
                var confirmedHash = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(confirmedBinding))).ToLowerInvariant();
                Assert.Equal(confirmedHash, beforeKill.BindingHash);
                Assert.Equal(afterSettlement ? confirmedHash : initialBinding, ticket.BindingHash);

                Assert.True(StorageStageFileReceipt.TryParse(beforeKill.StageFileReceiptJson, out var completed));
                Assert.Equal(initialBinding, completed!.AdmissionBindingHash);
                Assert.Equal(source.LongLength, completed.PlannedBytes);
                Assert.Equal(sourceSha, completed.PlannedSha256);
                Assert.False(writer.HasExited);
                if (afterSettlement)
                {
                    Assert.Null(beforeKill.SignatureSnapshotAttemptHash);
                    Assert.False(physicalSize.RootElement.TryGetProperty("SignatureSnapshot", out _));
                    Assert.False(Directory.Exists(snapshotDirectory));
                    await CheckAbandonedSignatureCleanupAsync(f, ticket, completed, source, StopOwnedAsync);
                    Assert.True(writer.HasExited);
                    return;
                }

                var registration = physicalSize.RootElement.GetProperty("SignatureSnapshot");
                Assert.Matches("^[0-9a-f]{64}$", beforeKill.SignatureSnapshotAttemptHash!);
                Assert.Equal(beforeKill.SignatureSnapshotAttemptHash, registration.GetProperty("AttemptHash").GetString());
                Assert.Equal(StorageStageRootIdentity.Observe(snapshotDirectory),
                    registration.GetProperty("DirectoryIdentity").GetString());
                await StopOwnedAsync();

                await using var fresh = f.NewContext();
                var preserved = Assert.Single(await fresh.StorageCapacityReservations.AsNoTracking().ToArrayAsync());
                Assert.Equal(beforeKill.IdempotencyKey, preserved.IdempotencyKey);
                Assert.Equal(beforeKill.ResourceKey, preserved.ResourceKey);
                Assert.Equal(beforeKill.ObjectId, preserved.ObjectId);
                Assert.Equal(beforeKill.BindingHash, preserved.BindingHash);
                Assert.Equal(beforeKill.Status, preserved.Status);
                Assert.Equal(beforeKill.ReleasedAt, preserved.ReleasedAt);
                Assert.Equal(beforeKill.Bytes, preserved.Bytes);
                Assert.Equal(beforeKill.StageFileReceiptJson, preserved.StageFileReceiptJson);
                Assert.Equal(beforeKill.ProductContextJson, preserved.ProductContextJson);
                Assert.Empty(await fresh.ElectronicSignatureEnvelopes.AsNoTracking().ToArrayAsync());
                Assert.Empty(await fresh.ElectronicSignatureSigners.AsNoTracking().ToArrayAsync());
                Assert.Empty(await fresh.ElectronicSignatureEvents.AsNoTracking().ToArrayAsync());
                Assert.Empty(await fresh.StorageObjects.AsNoTracking().ToArrayAsync());
                Assert.Empty(await fresh.StorageProductBindings.AsNoTracking().ToArrayAsync());
                Assert.Equal(beforeMove, File.Exists(ticket.AbsolutePath));
                var preservedPath = beforeMove ? ticket.AbsolutePath : snapshotPath;
                if (boundary == "candidate" && OperatingSystem.IsLinux())
                {
                    // Recreate the intermediate namespace of the two-rename handoff.
                    preservedPath = Path.Combine(snapshotDirectory, "candidate");
                    File.Move(snapshotPath, preservedPath);
                }
                await using (var reopened = await OpenStoppedSnapshotAsync(preservedPath))
                {
                    Assert.Equal(completed.FileIdentity, StorageStageFileIdentity.Observe(reopened.SafeFileHandle));
                    Assert.Equal(source.LongLength, reopened.Length);
                    var reopenedBytes = new byte[source.Length];
                    await reopened.ReadExactlyAsync(reopenedBytes);
                    Assert.Equal(source, reopenedBytes);
                }

                var environment = new TestEnvironment(f.Root);
                var configuration = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
                {
                    [LocalStoragePaths.RootConfigurationKey] = storageRoot,
                    ["ElectronicSignature:StorageRoot"] = storageRoot,
                    ["Email:Enabled"] = "false",
                    ["BackgroundServices:Enabled"] = "false"
                }).Build();
                var options = new StaticOptions(new() { Enabled = true, UploadCapacityChecksEnabled = true, UploadMinimumFreeBytes = 0 });
                if (boundary == "quota") options.CurrentValue.UploadMinimumFreeBytes = long.MaxValue;
                var providers = new StorageProviderRegistry([new LegacyLocalStorageProvider(environment, configuration)]);
                var recovery = new ElectronicSignatureService(fresh, configuration,
                    DataProtectionProvider.Create(new DirectoryInfo(Path.Combine(f.Root, "keys"))), environment,
                    storageOptions: options, stageCapacity: new StorageStageCapacityService(fresh, providers, options, environment, configuration));
                var user = await fresh.Users.AsNoTracking().SingleAsync(item => item.Email == "owned-probe@example.test");
                var request = new ElectronicSignaturePreparation("invoice", 101, 1, null, ElectronicSignatureTypes.Qualified,
                    ElectronicSignatureSigningOrders.Sequential, "KonturDiadoc", 10, false, user.Id,
                    [new ElectronicSignatureSignerDraft("Owned signer", "owned-signer@example.test")]);
                async Task<ElectronicSignatureEnvelope> RetryAsync(ElectronicSignaturePreparation attempt)
                {
                    using var pdf = new MemoryStream(source);
                    return await recovery.PrepareAsync(attempt, pdf, "owned.pdf", default);
                }

                if (boundary == "quota")
                {
                    var error = await Assert.ThrowsAsync<InvalidOperationException>(() => RetryAsync(request with { DocumentVersion = 2 }));
                    Assert.Contains("Недостаточно подтверждённого места", error.Message);
                    Assert.Empty(await fresh.ElectronicSignatureEnvelopes.AsNoTracking().ToArrayAsync());
                    Assert.Single(await fresh.StorageCapacityReservations.AsNoTracking().ToArrayAsync());
                    Assert.False(File.Exists(ticket.AbsolutePath));
                }

                var heldOriginal = preservedPath + ".preserved";
                File.Move(preservedPath, heldOriginal);
                await File.WriteAllBytesAsync(preservedPath, source);
                await Assert.ThrowsAsync<InvalidOperationException>(() => RetryAsync(request));
                Assert.Empty(await fresh.ElectronicSignatureEnvelopes.AsNoTracking().ToArrayAsync());
                Assert.Equal(source, await File.ReadAllBytesAsync(preservedPath));
                File.Move(preservedPath, preservedPath + ".replacement");
                File.Move(heldOriginal, preservedPath);

                var resumed = await RetryAsync(request);
                Assert.Equal(ticket.ObjectId, resumed.PublicId);
                Assert.Equal(snapshotPath, resumed.SnapshotPath);
                Assert.Equal(source, await File.ReadAllBytesAsync(snapshotPath));
                Assert.Equal(resumed.Id, (await RetryAsync(request)).Id);
                Assert.Single(Directory.EnumerateFiles(storageRoot, "original.pdf", SearchOption.AllDirectories));
                Assert.Single(await fresh.ElectronicSignatureEnvelopes.AsNoTracking().ToArrayAsync());
                Assert.Single(await fresh.ElectronicSignatureSigners.AsNoTracking().ToArrayAsync());
                Assert.Single(await fresh.ElectronicSignatureEvents.AsNoTracking().ToArrayAsync());
                Assert.False(File.Exists(ticket.AbsolutePath));
                if (boundary == "quota")
                {
                    Assert.Single(await fresh.StorageCapacityReservations.AsNoTracking().ToArrayAsync());
                    Assert.Empty(Directory.EnumerateFiles(storageRoot, "*.tmp", SearchOption.AllDirectories));
                }
                return;
            }

            var metrics = ready.RootElement.GetProperty("Metrics");
            Assert.Equal(size, metrics.GetProperty("SourceBytes").GetInt64());
            Assert.Equal((size - 5 + 81919) / 81920 + 2, metrics.GetProperty("SourceReads").GetInt32());
            Assert.Equal(10, metrics.GetProperty("ReservationGroups").GetInt32());
            Assert.Equal(10, metrics.GetProperty("CopyGroups").GetInt32());
            // Five block checkpoints, size confirmation, settlement and domain registration.
            // Final release sees an already released reservation and adds no commit.
            Assert.Equal(8, metrics.GetProperty("Commits").GetInt32());
            Assert.Equal(1, metrics.GetProperty("SourceOpens").GetInt32());
            Assert.True(metrics.GetProperty("SourceClosed").GetBoolean());
            Assert.True(metrics.GetProperty("TotalSqlCommands").GetInt32() > 20);
            Assert.True(metrics.GetProperty("AllocatedBytes").GetInt64() >= 0);
            Assert.True(metrics.GetProperty("ManagedHeapBytes").GetInt64() > 0);
            Assert.True(metrics.GetProperty("WorkingSetBytes").GetInt64() > 0);
            Assert.True(metrics.GetProperty("PeakWorkingSetBytes").GetInt64() > 0);
            Assert.True(metrics.GetProperty("ElapsedMs").GetInt64() >= 0);
            if (OperatingSystem.IsWindows())
            {
                Assert.True(metrics.GetProperty("ProcessReadOperations").GetUInt64() > 0);
                Assert.True(metrics.GetProperty("ProcessWriteOperations").GetUInt64() > 0);
                Assert.True(metrics.GetProperty("ProcessReadBytes").GetUInt64() > 0);
                Assert.True(metrics.GetProperty("ProcessWriteBytes").GetUInt64() >= (ulong)size);
            }
            var row = await f.Db.StorageCapacityReservations.AsNoTracking().SingleAsync();
            Assert.Equal(StorageCapacityReservationStatuses.Released, row.Status);
            Assert.NotEqual(Guid.Empty, row.ObjectId);
            Assert.Equal(ticket.ObjectId, row.ObjectId);
            Assert.Equal(ticket.RootIdentity, row.StageRootIdentity);
            Assert.True(StorageStageFileReceipt.TryParse(row.StageFileReceiptJson, out var receipt));
            Assert.Equal(5, receipt!.Sequence);
            Assert.Equal(metrics.GetProperty("HandoffSize").GetInt64(), receipt.PlannedBytes);
            Assert.InRange(receipt.PlannedBytes, (long)size, ticket.SizeBytes);
            Assert.Equal(ticket.SizeBytes, receipt.UpperBound);
            Assert.Equal(receipt.PlannedBytes, row.Bytes);
            Assert.NotNull(row.ProductContextJson);
            var expectedSha = metrics.GetProperty("HandoffSha256").GetString();
            Assert.Equal(expectedSha, receipt.PlannedSha256);
            Assert.NotNull(expectedSha);
            Assert.Equal(64, expectedSha.Length);
            var snapshot = metrics.GetProperty("SnapshotPath").GetString()!;
            Assert.Equal(Path.Combine(storageRoot, row.ObjectId.ToString("N"), "original.pdf"), Path.GetFullPath(snapshot));
            Assert.Equal(sourceSha, expectedSha);
            Assert.Equal(source, await File.ReadAllBytesAsync(snapshot));

            Assert.Equal(1, await f.Db.StorageCapacityReservations.CountAsync());
            Assert.Equal(0, await f.Db.StorageObjects.CountAsync());
            Console.WriteLine($"Owned signature PDF resource metrics: database={(postgres ? "PostgreSQL" : "SQLite")}; metrics={metrics.GetRawText()}");
            await StopOwnedAsync();
            Assert.Equal(source, await File.ReadAllBytesAsync(snapshot));
            var published = Assert.Single(await f.Db.ElectronicSignatureEnvelopes.AsNoTracking().ToArrayAsync());
            Assert.Equal(row.ObjectId, published.PublicId);
            Assert.Equal(snapshot, published.SnapshotPath);
            Assert.False(File.Exists(ticket.AbsolutePath));
        }
        finally { await StopOwnedAsync(); await output; await errors; }

        async Task StopOwnedAsync()
        {
            if (writer.HasExited) return;
            using var observed = Process.GetProcessById(writer.Id);
            Assert.Equal(processIdentity, OwnedProcessIdentity.Capture(observed));
            writer.Kill();
            await writer.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(10));
        }
    }

    private static async Task CheckAbandonedSignatureCleanupAsync(WriterProcessFixture fixture,
        StorageStageCapacityTicket ticket, StorageStageFileReceipt receipt, byte[] source, Func<Task> stopWriter)
    {
        var marker = MarkerPath(fixture.Root, ticket);
        var root = Path.GetDirectoryName(ticket.AbsolutePath)!;
        var other = Path.Combine(root, $".{Guid.NewGuid():N}.tmp");
        await File.WriteAllBytesAsync(other, source);
        var environment = new TestEnvironment(fixture.Root);
        var configuration = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
        {
            ["ElectronicSignature:StorageRoot"] = root,
            ["Email:Enabled"] = "false",
            ["BackgroundServices:Enabled"] = "false"
        }).Build();
        var registry = new StorageProviderRegistry([new LegacyLocalStorageProvider(environment, configuration)]);
        var options = new StaticOptions(new() { Enabled = true, UploadCapacityChecksEnabled = true, UploadMinimumFreeBytes = 0 });
        StorageStageCapacityService Stages(PaymentContext db) => new(db, registry, options, environment, configuration);
        var age = TimeSpan.FromMinutes(10);
        string settledReceipt;
        long epoch;
        await using (var live = fixture.NewContext())
        {
            var stages = Stages(live);
            Assert.Equal(0, (await stages.ReconcileAbandonedSignaturePdfStagesAsync(false, 10, age, default)).Inspected);
            var old = DateTime.UtcNow.AddHours(-1);
            Assert.Equal(1, await live.StorageCapacityReservations.Where(row => row.IdempotencyKey == ticket.Key)
                .ExecuteUpdateAsync(setters => setters.SetProperty(row => row.ReleasedAt, old).SetProperty(row => row.UpdatedAt, old)));
            var active = await stages.ReconcileAbandonedSignaturePdfStagesAsync(true, 10, age, default);
            Assert.Equal(0, active.Removed);
            Assert.Equal("writerNotProvenStopped", Assert.Single(active.Items).Status);
            Assert.True(File.Exists(marker));
            Assert.Equal(source, await File.ReadAllBytesAsync(ticket.AbsolutePath));
            settledReceipt = JsonSerializer.Serialize(await live.StorageCapacityReservations.AsNoTracking().SingleAsync());
            epoch = await live.StorageCapacityEpochs.Select(row => row.Version).SingleAsync();
        }

        await stopWriter();
        await using var restarted = fixture.NewContext();
        var recovery = Stages(restarted);
        var preview = await recovery.ReconcileAbandonedSignaturePdfStagesAsync(false, 10, age, default);
        Assert.Equal(1, preview.Eligible);
        Assert.Equal("eligibleAbandonedSignaturePdf", Assert.Single(preview.Items).Status);
        Assert.Equal(0, preview.Removed);
        await using (var original = File.OpenRead(ticket.AbsolutePath))
            Assert.Equal(receipt.FileIdentity, StorageStageFileIdentity.Observe(original.SafeFileHandle));
        Assert.True(File.Exists(marker));
        Assert.Equal(1, (await recovery.ReconcileAbandonedSignaturePdfStagesAsync(true, 10, age, default)).Removed);
        Assert.False(File.Exists(ticket.AbsolutePath));
        Assert.Equal(0, (await recovery.ReconcileAbandonedSignaturePdfStagesAsync(true, 10, age, default)).Removed);
        Assert.Equal(1, (await recovery.ReconcileReleasedWriterMarkersAsync(true, 10, age, default)).Removed);
        Assert.False(File.Exists(marker));
        Assert.Equal(source, await File.ReadAllBytesAsync(other));
        Assert.Equal(settledReceipt, JsonSerializer.Serialize(await restarted.StorageCapacityReservations.AsNoTracking().SingleAsync()));
        Assert.Equal(epoch, await restarted.StorageCapacityEpochs.Select(row => row.Version).SingleAsync());
        Assert.Empty(await restarted.ElectronicSignatureEnvelopes.AsNoTracking().ToArrayAsync());
    }
}
