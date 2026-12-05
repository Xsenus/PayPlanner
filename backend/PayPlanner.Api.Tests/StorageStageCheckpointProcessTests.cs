using System.Diagnostics;
using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services.Storage;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed partial class StorageStageCapacityServiceTests
{
    [Theory]
    [InlineData(false, false, "exact")]
    [InlineData(true, false, "exact")]
    [InlineData(false, true, "exact")]
    [InlineData(true, true, "exact")]
    [InlineData(false, false, "replacement")]
    [InlineData(true, false, "replacement")]
    [InlineData(false, true, "neighbor")]
    [InlineData(true, true, "neighbor")]
    public async Task GeneratedStageCleanupRecoversInterruptedMoveWithoutDroppingProof(bool postgres, bool settled, string state)
    {
        if (!OperatingSystem.IsLinux()) return;
        await using var fixture = await CreateWriterFixtureAsync(postgres);
        var directory = Path.Combine(fixture.Root, "objects", StorageStageCapacityService.GeneratedCaseStageDirectory);
        Directory.CreateDirectory(directory);
        var path = Path.Combine(directory, $"{Guid.NewGuid():N}.tmp");
        var ticket = Assert.IsType<StorageStageCapacityTicket>(
            (await fixture.Stages.ReserveAsync("generated-stage-interrupted-move", path, 4, default)).Ticket);
        var bytes = new byte[] { 1, 2, 3, 4 };
        var quarantine = path + VerifiedOriginalReadFile.DeletionDirectorySuffix + Guid.NewGuid().ToString("N");
        Directory.CreateDirectory(quarantine, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        var candidate = Path.Combine(quarantine, VerifiedOriginalReadFile.DeletionCandidateName);
        var neighbor = Path.Combine(quarantine, "unrelated");
        try
        {
            await fixture.Stages.WriteCheckpointedFileAsync(ticket,
                (output, _, ct) => output.WriteAsync(bytes, ct).AsTask(), default);
            if (settled) await fixture.Stages.SettlePhysicalAsync(ticket, default);
            // Recreate the on-disk state after the native move but before unlink.
            if (state == "replacement")
            {
                await File.WriteAllBytesAsync(candidate, bytes);
                File.Delete(path);
            }
            else File.Move(path, candidate);
            if (state == "neighbor") await File.WriteAllBytesAsync(neighbor, [9]);
        }
        finally { await ticket.CloseWriterAsync(); }

        var old = DateTime.UtcNow.AddMinutes(-30);
        await fixture.Db.StorageCapacityReservations.ExecuteUpdateAsync(setters => setters.SetProperty(row => row.UpdatedAt, old));
        if (settled)
            await fixture.Db.StorageCapacityReservations.ExecuteUpdateAsync(setters => setters.SetProperty(row => row.ReleasedAt, old));
        var age = TimeSpan.FromMinutes(10);
        var marker = MarkerPath(fixture.Root, ticket);
        var expectedStatus = settled ? StorageCapacityReservationStatuses.Released : StorageCapacityReservationStatuses.Pending;
        if (settled)
        {
            var markerRepair = await fixture.Stages.ReconcileReleasedWriterMarkersAsync(true, 10, age, default);
            Assert.Equal("generatedCaseStageRetained", Assert.Single(markerRepair.Items).Status);
            Assert.Equal(0, markerRepair.Removed);
        }
        else
        {
            var generic = await fixture.Stages.ReconcilePendingAsync(true, 10, age, default);
            Assert.Equal("generatedCaseStageRetained", Assert.Single(generic.Items).Status);
            Assert.Equal(0, generic.Settled);
        }
        Assert.True(File.Exists(marker));
        var preview = await fixture.Stages.ReconcileAbandonedGeneratedCaseStagesAsync(false, 10, age, default);
        var exact = state == "exact";
        Assert.Equal(exact ? "eligibleAbandonedGeneratedStage" : "unavailableGeneratedStage", Assert.Single(preview.Items).Status);
        Assert.Equal(bytes, await File.ReadAllBytesAsync(candidate));
        Assert.Equal(expectedStatus, await fixture.StatusAsync(ticket.Key));

        var result = await fixture.Stages.ReconcileAbandonedGeneratedCaseStagesAsync(true, 10, age, default);
        Assert.Equal(exact ? 1 : 0, result.Removed);
        Assert.False(File.Exists(path));
        Assert.Equal(exact ? StorageCapacityReservationStatuses.Released : expectedStatus, await fixture.StatusAsync(ticket.Key));
        Assert.Equal(!exact, File.Exists(candidate));
        if (!exact) Assert.Equal(bytes, await File.ReadAllBytesAsync(candidate));
        if (state == "neighbor") Assert.Equal(new byte[] { 9 }, await File.ReadAllBytesAsync(neighbor));
        Assert.Equal(0, (await fixture.Stages.ReconcileAbandonedGeneratedCaseStagesAsync(true, 10, age, default)).Removed);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task GeneratedStageCleanupReleasesMissingFileAfterInterruptedCommit(bool postgres)
    {
        await using var fixture = await CreateWriterFixtureAsync(postgres);
        var directory = Path.Combine(fixture.Root, "objects", StorageStageCapacityService.GeneratedCaseStageDirectory);
        Directory.CreateDirectory(directory);
        var path = Path.Combine(directory, $"{Guid.NewGuid():N}.tmp");
        var ticket = Assert.IsType<StorageStageCapacityTicket>(
            (await fixture.Stages.ReserveAsync("generated-stage-release-retry", path, 8, default)).Ticket);
        var bytes = new byte[] { 1, 2, 3, 4 };
        try
        {
            await fixture.Stages.WriteCheckpointedFileAsync(ticket,
                (output, _, ct) => output.WriteAsync(bytes, ct).AsTask(), default);
        }
        finally { await ticket.CloseWriterAsync(); }

        var old = DateTime.UtcNow.AddMinutes(-30);
        await fixture.Db.StorageCapacityReservations.ExecuteUpdateAsync(setters => setters.SetProperty(row => row.UpdatedAt, old));
        var age = TimeSpan.FromMinutes(10);
        var marker = MarkerPath(fixture.Root, ticket);
        var fault = new StageReleaseCommitFault(rejectBeforeCommit: true) { Armed = true };
        await using (var interrupted = fixture.NewContext(fault))
            await fixture.CreateStages(interrupted).ReconcileAbandonedGeneratedCaseStagesAsync(true, 10, age, default);

        Assert.False(fault.Armed);
        Assert.False(File.Exists(path));
        Assert.True(File.Exists(marker));
        Assert.Equal(StorageCapacityReservationStatuses.Pending, await fixture.StatusAsync(ticket.Key));
        var preview = await fixture.Stages.ReconcileAbandonedGeneratedCaseStagesAsync(false, 10, age, default);
        Assert.Equal("eligibleMissingGeneratedStage", Assert.Single(preview.Items).Status);
        Assert.Equal(StorageCapacityReservationStatuses.Pending, await fixture.StatusAsync(ticket.Key));

        var retried = await fixture.Stages.ReconcileAbandonedGeneratedCaseStagesAsync(true, 10, age, default);
        Assert.Equal("releasedMissingGeneratedStage", Assert.Single(retried.Items).Status);
        Assert.Equal(0, retried.Removed);
        Assert.Equal(StorageCapacityReservationStatuses.Released, await fixture.StatusAsync(ticket.Key));
        Assert.False(File.Exists(marker));
    }

    [Theory]
    [InlineData(false, "checkpoint-empty")]
    [InlineData(true, "checkpoint-empty")]
    [InlineData(false, "checkpoint-planned")]
    [InlineData(true, "checkpoint-planned")]
    [InlineData(false, "checkpoint-complete")]
    [InlineData(true, "checkpoint-complete")]
    [InlineData(false, "generated-planned")]
    [InlineData(true, "generated-planned")]
    public async Task IndependentCheckpointWriterRetainsExactBoundaryAcrossKill(bool postgres, string phase)
    {
        await using var f = await CreateWriterFixtureAsync(postgres);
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
            var deadline = DateTime.UtcNow.AddSeconds(20);
            while (!File.Exists(readyPath) && !writer.HasExited && DateTime.UtcNow < deadline) await Task.Delay(50);
            Assert.True(File.Exists(readyPath), writer.HasExited ? await errors : "Checkpoint writer readiness timed out.");
            using var ready = JsonDocument.Parse(await File.ReadAllTextAsync(readyPath));
            Assert.Equal(writer.Id, ready.RootElement.GetProperty("ProcessId").GetInt32());
            Assert.Equal(processIdentity, ready.RootElement.GetProperty("ProcessIdentity").GetString());
            var ticket = ready.RootElement.GetProperty("Ticket").Deserialize<StorageStageCapacityTicket>()!;
            var row = await f.Db.StorageCapacityReservations.AsNoTracking().SingleAsync();
            var json = row.StageFileReceiptJson;
            Assert.True(StorageStageFileReceipt.TryParse(json, out var proof));
            Assert.Equal(ticket.ObjectId, proof!.ObjectId);
            Assert.Equal(ticket.BindingHash, proof.AdmissionBindingHash);
            Assert.Equal(4, proof.UpperBound);
            Assert.Equal(phase == "checkpoint-empty" ? 0 : 1, proof.Sequence);
            Assert.Equal(0, proof.PreviousBytes);
            Assert.Equal(StorageStageFileReceipt.EmptySha256, proof.PreviousSha256);
            Assert.Equal(phase == "checkpoint-empty" ? 0 : 4, proof.PlannedBytes);
            Assert.Equal(phase == "checkpoint-empty" ? StorageStageFileReceipt.EmptySha256
                : Convert.ToHexString(SHA256.HashData(new byte[] { 1, 2, 3, 4 })).ToLowerInvariant(), proof.PlannedSha256);
            var old = DateTime.UtcNow.AddMinutes(-30);
            await f.Db.StorageCapacityReservations.ExecuteUpdateAsync(s => s.SetProperty(r => r.UpdatedAt, old));
            await using var fresh = f.NewContext();
            var recovery = f.CreateStages(fresh);
            foreach (var apply in new[] { false, true })
            {
                var live = await recovery.ReconcilePendingAsync(apply, 10, TimeSpan.FromMinutes(10), default);
                Assert.Equal("writerNotProvenStopped", Assert.Single(live.Items).Status);
                Assert.Equal(0, live.Settled);
                Assert.Equal(StorageCapacityReservationStatuses.Pending, await f.StatusAsync(ticket.Key));
                if (phase == "generated-planned")
                {
                    var liveCleanup = await recovery.ReconcileAbandonedGeneratedCaseStagesAsync(apply, 10, TimeSpan.FromMinutes(10), default);
                    Assert.Equal("writerNotProvenStopped", Assert.Single(liveCleanup.Items).Status);
                    Assert.Equal(0, liveCleanup.Removed);
                }
            }
            await StopOwnedAsync();
            var marker = Path.Combine(f.Root, "objects", ".stage-writer-fences-v1", ticket.ObjectId.ToString("N") + ".lock");
            await WaitForStoppedStageHandlesAsync(marker, ticket.AbsolutePath, proof.FileIdentity);
            if (phase == "generated-planned")
            {
                var age = TimeSpan.FromMinutes(10);
                var previewCleanup = await recovery.ReconcileAbandonedGeneratedCaseStagesAsync(false, 10, age, default);
                Assert.Equal("eligibleAbandonedGeneratedStage", Assert.Single(previewCleanup.Items).Status);
                Assert.Empty(await File.ReadAllBytesAsync(ticket.AbsolutePath));
                Assert.Equal(StorageCapacityReservationStatuses.Pending, await f.StatusAsync(ticket.Key));
                Assert.Equal(1, (await recovery.ReconcileAbandonedGeneratedCaseStagesAsync(true, 10, age, default)).Removed);
                Assert.False(File.Exists(ticket.AbsolutePath));
                Assert.Equal(StorageCapacityReservationStatuses.Released, await f.StatusAsync(ticket.Key));
                Assert.Equal(0, (await recovery.ReconcileAbandonedGeneratedCaseStagesAsync(true, 10, age, default)).Removed);
                Assert.Equal(json, await f.Db.StorageCapacityReservations.AsNoTracking().Select(r => r.StageFileReceiptJson).SingleAsync());
                Assert.Equal(0, await f.Db.StorageObjects.CountAsync());
                return;
            }
            var complete = phase == "checkpoint-complete";
            var preview = await recovery.ReconcilePendingAsync(false, 10, TimeSpan.FromMinutes(10), default);
            Assert.Equal(complete ? "eligible" : "incompleteFile", Assert.Single(preview.Items).Status);
            Assert.Equal(complete ? 1 : 0, preview.Eligible);
            var applied = await recovery.ReconcilePendingAsync(true, 10, TimeSpan.FromMinutes(10), default);
            Assert.Equal(complete ? 1 : 0, applied.Settled);
            Assert.Equal(complete ? StorageCapacityReservationStatuses.Released : StorageCapacityReservationStatuses.Pending,
                await f.StatusAsync(ticket.Key));
            Assert.Equal(complete ? new byte[] { 1, 2, 3, 4 } : Array.Empty<byte>(), await File.ReadAllBytesAsync(ticket.AbsolutePath));
            Assert.Equal(json, await f.Db.StorageCapacityReservations.AsNoTracking().Select(r => r.StageFileReceiptJson).SingleAsync());
            Assert.Equal(1, await f.Db.StorageCapacityReservations.CountAsync());
            Assert.Equal(0, await f.Db.StorageObjects.CountAsync());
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
}
