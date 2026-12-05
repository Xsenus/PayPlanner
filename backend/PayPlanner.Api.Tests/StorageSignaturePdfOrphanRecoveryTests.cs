using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using PayPlanner.Api.Services.Storage;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed partial class StorageStageCapacityServiceTests
{
    [Theory]
    [InlineData(false, "owned")]
    [InlineData(true, "owned")]
    [InlineData(false, "active")]
    [InlineData(true, "active")]
    [InlineData(false, "substituted")]
    [InlineData(true, "substituted")]
    [InlineData(false, "registered")]
    [InlineData(true, "registered")]
    [InlineData(false, "foreign-stage")]
    [InlineData(true, "foreign-stage")]
    public async Task AbandonedSignaturePdfRecoveryRequiresExactUnregisteredStageAndStoppedWriter(bool postgres, string state)
    {
        await using var fixture = await CreateWriterFixtureAsync(postgres);
        var root = Path.Combine(fixture.Root, "objects");
        Directory.CreateDirectory(root);
        var environment = new TestEnvironment(fixture.Root);
        var configuration = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
        {
            ["ElectronicSignature:StorageRoot"] = root,
            ["Email:Enabled"] = "false",
            ["BackgroundServices:Enabled"] = "false"
        }).Build();
        var registry = new StorageProviderRegistry([new LegacyLocalStorageProvider(environment, configuration)]);
        var options = new StaticOptions(new() { Enabled = true, UploadCapacityChecksEnabled = true, UploadMinimumFreeBytes = 0 });
        var stages = new StorageStageCapacityService(fixture.Db, registry, options, environment, configuration);
        var bytes = "%PDF-1.7 abandoned owned original"u8.ToArray();
        var path = Path.Combine(root, $".{Guid.NewGuid():N}.tmp");
        var uploadIdentity = (state == "foreign-stage" ? "other-writer:" : "esign-pdf:") + Path.GetFileName(path);
        var ticket = Assert.IsType<StorageStageCapacityTicket>((await stages.ReserveCompatibilityAsync(
            uploadIdentity, path, bytes.Length, "esign-current", default)).Ticket);
        var marker = MarkerPath(fixture.Root, ticket);
        var minimumAge = TimeSpan.FromMinutes(10);
        try
        {
            var receipt = await stages.WriteCheckpointedFileAsync(ticket,
                (output, _, token) => output.WriteAsync(bytes.AsMemory(), token).AsTask(), default);
            ticket = await stages.ConfirmPhysicalSizeAsync(ticket, bytes.Length, default);
            await stages.SettlePhysicalAsync(ticket, default);
            if (state == "registered")
            {
                var directory = Path.Combine(root, ticket.ObjectId.ToString("N"));
                Directory.CreateDirectory(directory);
                var directoryIdentity = Assert.IsType<string>(StorageStageRootIdentity.Observe(directory));
                var attemptHash = new string('a', 64);
                var registration = JsonSerializer.Serialize(new
                {
                    Version = 2,
                    receipt.UpperBound,
                    ActualBytes = receipt.PlannedBytes,
                    InitialBindingHash = receipt.AdmissionBindingHash,
                    SignatureSnapshot = new { AttemptHash = attemptHash, DirectoryIdentity = directoryIdentity }
                });
                await fixture.Db.StorageCapacityReservations.Where(row => row.IdempotencyKey == ticket.Key)
                    .ExecuteUpdateAsync(setters => setters
                        .SetProperty(row => row.ProductContextJson, registration)
                        .SetProperty(row => row.SignatureSnapshotAttemptHash, attemptHash));
            }

            var old = DateTime.UtcNow.AddHours(-1);
            await fixture.Db.StorageCapacityReservations.ExecuteUpdateAsync(setters => setters
                .SetProperty(row => row.ReleasedAt, old).SetProperty(row => row.UpdatedAt, old));
            if (state != "active") await ticket.CloseWriterAsync();
            if (state == "substituted")
            {
                File.Move(path, path + ".held");
                await File.WriteAllBytesAsync(path, bytes);
            }

            var before = JsonSerializer.Serialize(await fixture.Db.StorageCapacityReservations.AsNoTracking().ToArrayAsync());
            var epoch = await fixture.Db.StorageCapacityEpochs.Select(row => row.Version).SingleAsync();
            var preview = await stages.ReconcileAbandonedSignaturePdfStagesAsync(false, 10, minimumAge, default);
            Assert.Equal(state == "registered" ? 0 : 1, preview.Inspected);
            Assert.Equal(state == "owned" ? 1 : 0, preview.Eligible);
            Assert.Equal(0, preview.Removed);
            Assert.True(File.Exists(path));
            Assert.Equal(state != "foreign-stage", File.Exists(marker));
            var expected = state switch
            {
                "owned" => "eligibleAbandonedSignaturePdf",
                "active" => "writerNotProvenStopped",
                "substituted" => "unavailableSignaturePdf",
                "foreign-stage" => "invalidAuthority",
                _ => null
            };
            if (expected is not null) Assert.Equal(expected, Assert.Single(preview.Items).Status);

            if (state is "owned" or "substituted")
            {
                var housekeeping = await stages.ReconcileReleasedWriterMarkersAsync(true, 10, minimumAge, default);
                Assert.Equal(0, housekeeping.Removed);
                Assert.Equal("signaturePdfStageRetained", Assert.Single(housekeeping.Items).Status);
            }

            var result = await stages.ReconcileAbandonedSignaturePdfStagesAsync(true, 10, minimumAge, default);
            Assert.Equal(state == "owned" ? 1 : 0, result.Removed);
            if (state == "owned")
            {
                Assert.Equal("abandonedSignaturePdfRemoved", Assert.Single(result.Items).Status);
                Assert.False(File.Exists(path));
                Assert.Equal(0, (await stages.ReconcileAbandonedSignaturePdfStagesAsync(true, 10, minimumAge, default)).Removed);
                Assert.Equal(1, (await stages.ReconcileReleasedWriterMarkersAsync(true, 10, minimumAge, default)).Removed);
                Assert.False(File.Exists(marker));
            }
            else
            {
                Assert.Equal(bytes, await File.ReadAllBytesAsync(path));
                Assert.Equal(state != "foreign-stage", File.Exists(marker));
                if (state == "substituted") Assert.Equal(bytes, await File.ReadAllBytesAsync(path + ".held"));
            }
            Assert.Equal(before, JsonSerializer.Serialize(await fixture.Db.StorageCapacityReservations.AsNoTracking().ToArrayAsync()));
            Assert.Equal(epoch, await fixture.Db.StorageCapacityEpochs.Select(row => row.Version).SingleAsync());
        }
        finally { await ticket.CloseWriterAsync(); }
    }
}
