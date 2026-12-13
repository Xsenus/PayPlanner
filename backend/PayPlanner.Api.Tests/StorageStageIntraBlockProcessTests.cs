using System.Diagnostics;
using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services.Storage;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed partial class StorageStageCapacityServiceTests
{
    private static async Task<FileStream> OpenStoppedStageFileAsync(string marker, string path)
    {
        var elapsed = Stopwatch.StartNew();
        var limit = TimeSpan.FromSeconds(5);
        while (true)
        {
            try
            {
                await using var exclusive = new FileStream(marker, FileMode.Open, FileAccess.ReadWrite, FileShare.None);
                break;
            }
            catch (IOException) when (elapsed.Elapsed < limit) { await Task.Delay(20); }
        }

        // Windows can release the writer's marker before its data handle. Use the
        // remaining budget only for a sharing violation and keep the opened handle.
        const int sharingViolation = unchecked((int)0x80070020);
        while (true)
        {
            try { return new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read); }
            catch (IOException error) when (OperatingSystem.IsWindows() && error.HResult == sharingViolation && elapsed.Elapsed < limit)
            {
                await Task.Delay(20);
            }
        }
    }

    [Theory]
    [InlineData(false, false, false)]
    [InlineData(true, false, false)]
    [InlineData(false, true, false)]
    [InlineData(true, true, false)]
    [InlineData(false, true, true)]
    [InlineData(true, true, true)]
    public async Task IndependentPartialCheckpointFaultRetainsBytesAndDebtAcrossKill(bool postgres, bool afterFirst, bool generated)
    {
        var phase = generated ? "generated-partial-next" : afterFirst ? "checkpoint-partial-next" : "checkpoint-partial-first";
        const int blockSize = StorageStageFileReceipt.MaximumBlockBytes;
        var first = new byte[blockSize]; Array.Fill(first, (byte)0x31);
        var planned = afterFirst ? first.Concat(Enumerable.Repeat((byte)0x52, blockSize)).ToArray() : first;
        var physical = planned.AsSpan(0, (afterFirst ? blockSize : 0) + blockSize / 2).ToArray();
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
        // Apply the test lane's runtime limits to its owned writer as well.
        foreach (var key in new[]
        {
            "PATH", "WINDIR", "SystemRoot", "TEMP", "TMP", "LOCALAPPDATA", "DOTNET_ROOT", "DOTNET_ROOT_X64",
            "DOTNET_PROCESSOR_COUNT", "DOTNET_GCHeapHardLimit", "DOTNET_gcServer", "DOTNET_GCConserveMemory"
        })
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
        var readiness = Stopwatch.StartNew();
        try
        {
            var readyPath = Path.Combine(f.Root, "writer-ready.json");
            while (!File.Exists(readyPath) && !writer.HasExited && readiness.Elapsed < TimeSpan.FromSeconds(20))
                await Task.Delay(50);
            if (!File.Exists(readyPath))
            {
                var exited = writer.HasExited;
                var resources = "unavailable";
                if (!exited)
                {
                    try
                    {
                        resources = $"cpuMs={writer.TotalProcessorTime.TotalMilliseconds:F0}, workingSetBytes={writer.WorkingSet64}";
                    }
                    catch (Exception error) when (error is InvalidOperationException or System.ComponentModel.Win32Exception) { }
                }

                await StopOwnedAsync();
                var trace = (await output).Split('\n', StringSplitOptions.TrimEntries)
                    .Where(line => line.StartsWith("PP_CHECKPOINT_PROBE ", StringComparison.Ordinal)).Take(10);
                var diagnostic = $"{phase}, postgres={postgres}, elapsedMs={readiness.ElapsedMilliseconds}, {resources}; {string.Join("; ", trace)}";
                Assert.Fail(exited ? $"Checkpoint writer exited. {diagnostic}\n{await errors}" : $"Checkpoint writer readiness timed out. {diagnostic}");
            }
            using var ready = JsonDocument.Parse(await File.ReadAllTextAsync(readyPath));
            Assert.Equal(writer.Id, ready.RootElement.GetProperty("ProcessId").GetInt32());
            Assert.Equal(processIdentity, ready.RootElement.GetProperty("ProcessIdentity").GetString());
            var ticket = ready.RootElement.GetProperty("Ticket").Deserialize<StorageStageCapacityTicket>()!;
            var row = await f.Db.StorageCapacityReservations.AsNoTracking().SingleAsync();
            var json = row.StageFileReceiptJson;
            Assert.True(StorageStageFileReceipt.TryParse(json, out var proof));
            Assert.Equal(ticket.ObjectId, proof!.ObjectId);
            Assert.Equal(ticket.BindingHash, proof.AdmissionBindingHash);
            Assert.Equal(ticket.RootIdentity, row.StageRootIdentity);
            Assert.Equal(ticket.WriterMarkerIdentity, row.StageWriterMarkerIdentity);
            Assert.Equal(planned.LongLength, proof.UpperBound);
            Assert.Equal(afterFirst ? 2 : 1, proof.Sequence);
            Assert.Equal(afterFirst ? blockSize : 0, proof.PreviousBytes);
            Assert.Equal(afterFirst ? Convert.ToHexString(SHA256.HashData(first)).ToLowerInvariant()
                : StorageStageFileReceipt.EmptySha256, proof.PreviousSha256);
            Assert.Equal(planned.LongLength, proof.PlannedBytes);
            Assert.Equal(Convert.ToHexString(SHA256.HashData(planned)).ToLowerInvariant(), proof.PlannedSha256);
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
            }
            await StopOwnedAsync();
            Console.WriteLine(string.Join('\n', (await output).Split('\n', StringSplitOptions.TrimEntries)
                .Where(line => line.StartsWith("PP_CHECKPOINT_PROBE ", StringComparison.Ordinal)).Take(10)));
            var marker = Path.Combine(f.Root, "objects", ".stage-writer-fences-v1", ticket.ObjectId.ToString("N") + ".lock");
            await using (var file = await OpenStoppedStageFileAsync(marker, ticket.AbsolutePath))
                Assert.Equal(proof.FileIdentity, StorageStageFileIdentity.Observe(file.SafeFileHandle));
            var preview = await recovery.ReconcilePendingAsync(false, 10, TimeSpan.FromMinutes(10), default);
            Assert.Equal("incompleteFile", Assert.Single(preview.Items).Status);
            Assert.Equal(0, preview.Eligible);
            var applied = await recovery.ReconcilePendingAsync(true, 10, TimeSpan.FromMinutes(10), default);
            Assert.Equal(0, applied.Settled);
            Assert.Equal(StorageCapacityReservationStatuses.Pending,
                await f.StatusAsync(ticket.Key));
            Assert.Equal(physical, await File.ReadAllBytesAsync(ticket.AbsolutePath));
            Assert.Equal(planned.LongLength, (await f.Db.StorageCapacityReservations.AsNoTracking().SingleAsync()).Bytes);
            Assert.Equal(64, new FileInfo(marker).Length);
            Assert.Equal(json, await f.Db.StorageCapacityReservations.AsNoTracking().Select(r => r.StageFileReceiptJson).SingleAsync());
            Assert.Equal(1, await f.Db.StorageCapacityReservations.CountAsync());
            Assert.Equal(0, await f.Db.StorageObjects.CountAsync());
            if (generated)
            {
                var age = TimeSpan.FromMinutes(10);
                var retained = await recovery.ReconcileAbandonedGeneratedCaseStagesAsync(true, 10, age, default);
                Assert.Equal("unconfirmedGeneratedStageBytes", Assert.Single(retained.Items).Status);
                Assert.Equal(0, retained.Removed);
                Assert.Equal(physical, await File.ReadAllBytesAsync(ticket.AbsolutePath));
                Assert.Equal(StorageCapacityReservationStatuses.Pending, await f.StatusAsync(ticket.Key));
            }
        }
        catch (SqliteException failure) when (!postgres)
        {
            // Keep the original failure; expose only bounded synthetic diagnostics.
            Console.WriteLine("PP_OWN_SQLITE_FAILURE " + JsonSerializer.Serialize(new
            {
                Phase = afterFirst ? "partial-after-first" : "partial-first",
                OwnedRoot = Path.GetFileName(f.Root),
                Code = failure.SqliteErrorCode,
                ExtendedCode = failure.SqliteExtendedErrorCode
            }));
            throw;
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
