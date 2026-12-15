using System.Security.Cryptography;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services.Storage;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed partial class StorageStageCapacityServiceTests
{
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task OriginalReadEmptyCleanupRechecksIdentityAndContentAfterSharingConflict(bool changed)
    {
        if (!OperatingSystem.IsWindows()) return;
        await using var f = await CreateWriterFixtureAsync(false);
        var path = Path.Combine(f.Root, "reader-held.tmp");
        await File.WriteAllBytesAsync(path, Array.Empty<byte>());
        Task<bool> cleanup;
        using (var held = new FileStream(path, FileMode.Open, FileAccess.ReadWrite, FileShare.Read))
        {
            var identity = StorageStageFileIdentity.Observe(held.SafeFileHandle);
            Assert.NotNull(identity);
            cleanup = StorageOriginalReadStagingService.TryDeleteEmptyStageAsync(path, identity);
            Assert.False(cleanup.IsCompleted);
            if (changed) held.WriteByte(7);
        }
        Assert.Equal(!changed, await cleanup);
        Assert.Equal(changed, File.Exists(path));
        if (changed) Assert.Equal(new byte[] { 7 }, await File.ReadAllBytesAsync(path));
    }

    [Theory]
    [InlineData(false, false)]
    [InlineData(false, true)]
    [InlineData(true, false)]
    [InlineData(true, true)]
    public async Task OriginalReadProducerHonorsOtherPendingStageDebtAfterMinimumChanges(bool postgres, bool beforeCreate)
    {
        await using var f = await CreateWriterFixtureAsync(postgres);
        var root = Path.Combine(f.Root, "objects");
        Directory.CreateDirectory(root);
        var configuration = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
        {
            [LocalStoragePaths.RootConfigurationKey] = root,
            ["Email:Enabled"] = "false",
            ["BackgroundServices:Enabled"] = "false"
        }).Build();
        var environment = new TestEnvironment(f.Root);
        var policy = new StorageOrchestrationOptions { Enabled = true, UploadCapacityChecksEnabled = true, UploadMinimumFreeBytes = 0 };
        var monitor = new StaticOptions(policy);
        const long availableBound = 64L * 1024 * 1024;
        var local = new OriginalCopyBudgetNativeProvider(new LocalStorageProvider(environment, configuration), availableBound);
        var stages = new StorageStageCapacityService(f.Db,
            new StorageProviderRegistry([local]), monitor, environment, configuration);
        var cleanupLog = new OriginalReadCleanupLogger();
        var service = new StorageOriginalReadStagingService(stages, environment, configuration, monitor, cleanupLog);
        const long otherUpper = 8L * 1024 * 1024;
        var bytes = new byte[StorageStageFileReceipt.MaximumBlockBytes + 4];
        bytes[0] = 1; bytes[^1] = 2;
        var sha = Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant();
        Assert.True(LocalStorageCapacityProbe.Observe(root, "owned-observation", 0).AvailableBytes > availableBound);
        // A pending local copy makes the checkpoint reobserve the capped provider. Space
        // freed by other processes between opening the source and writing cannot lift the cap.
        const long copyBytes = 4;
        var copy = await AddOwnedCopyBudgetOperationAsync(f, copyBytes, StorageOperationStatuses.Pending, "local");
        var other = Assert.IsType<StorageStageCapacityTicket>((await stages.ReserveAsync(
            "shared-stage-other:" + Guid.NewGuid().ToString("N"), Path.Combine(root, "other-pending.tmp"), otherUpper, default)).Ticket);
        var raised = 0;
        Guid ownId = Guid.Empty;
        void RaiseMinimum()
        {
            raised++;
            Assert.True(LocalStorageCapacityProbe.Observe(root, "owned-observation", 0).AvailableBytes >= availableBound);
            var headroom = bytes.LongLength + otherUpper / 2;
            policy.UploadMinimumFreeBytes = availableBound - headroom;
            // The original, copy and spool all fit. Only the other stage tips the balance.
            Assert.True(headroom >= bytes.LongLength + 2 * copyBytes);
            Assert.True(headroom < bytes.LongLength + otherUpper);
        }
        try
        {
            async Task Run()
            {
                await using var result = await service.VerifyAsync("shared-stage-original:" + Guid.NewGuid().ToString("N"),
                    "owned-original", bytes.LongLength, sha, async ct =>
                    {
                        var own = await f.Db.StorageCapacityReservations.AsNoTracking().SingleAsync(r => r.ObjectId != other.ObjectId, ct);
                        ownId = own.ObjectId;
                        if (beforeCreate) RaiseMinimum();
                        Stream source = beforeCreate ? new MemoryStream(bytes, writable: false)
                            : new OriginalBoundarySource(bytes, RaiseMinimum);
                        return new StorageReadResult(StorageOperationStatus.Succeeded, "owned-original", source, bytes.LongLength);
                    }, default);
            }
            var error = await Assert.ThrowsAsync<InvalidOperationException>(Run);
            Assert.Equal("Stage pending copy, spool and reservation debt exceeds fresh physical headroom.", error.Message);
            Assert.Equal(1, raised);
            var own = await f.Db.StorageCapacityReservations.AsNoTracking().SingleAsync(r => r.ObjectId == ownId);
            Assert.Null(cleanupLog.Failure);
            Assert.Equal(StorageCapacityReservationStatuses.Released, own.Status);
            if (beforeCreate) Assert.Null(own.StageFileReceiptJson);
            else
            {
                Assert.True(StorageStageFileReceipt.TryParse(own.StageFileReceiptJson, out var proof));
                Assert.Equal(0, proof!.Sequence);
                Assert.Equal(0, proof.PlannedBytes);
            }
            Assert.Equal(StorageCapacityReservationStatuses.Pending, await f.StatusAsync(other.Key));
            Assert.False(File.Exists(other.AbsolutePath));
            Assert.Empty(Directory.EnumerateFiles(Path.Combine(root, ".original-read-staging"), "*.tmp"));
            Assert.Equal(copy.StorageObjectId, await f.Db.StorageObjects.Select(o => o.Id).SingleAsync());
            Assert.Equal(StorageOperationStatuses.Pending, await f.Db.StorageOperations
                .Where(o => o.Id == copy.Id).Select(o => o.Status).SingleAsync());
        }
        finally { await other.CloseWriterAsync(); }
    }

    private sealed class OriginalReadCleanupLogger : ILogger<StorageOriginalReadStagingService>
    {
        public Exception? Failure { get; private set; }

        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;

        public bool IsEnabled(LogLevel logLevel) => logLevel >= LogLevel.Warning;

        public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter)
        {
            if (IsEnabled(logLevel) && exception is not null)
                Failure = exception;
        }
    }
}
