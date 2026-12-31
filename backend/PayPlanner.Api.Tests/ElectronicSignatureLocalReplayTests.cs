using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services.Storage;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed partial class ElectronicSignatureServiceTests
{
    [Theory]
    [InlineData(false, "missing")]
    [InlineData(true, "missing")]
    [InlineData(false, "changed")]
    [InlineData(true, "changed")]
    [InlineData(false, "shorter")]
    [InlineData(true, "longer")]
    public async Task LocalPdfReplayRequiresTheSavedBytesAndRecoversWithoutReplacingTheVersion(bool capacity, string damage)
    {
        await using var fixture = await Fixture.CreateAsync();
        var runtime = CreateEvidenceAdmissionRuntime(fixture);
        runtime.Options.CurrentValue.UploadCapacityChecksEnabled = capacity;
        var bytes = "%PDF-1.7 local replay"u8.ToArray();
        var request = fixture.Request(version: 2);
        var original = await runtime.Service.PrepareAsync(request, new MemoryStream(bytes), "invoice.pdf", default);
        fixture.Db.ChangeTracker.Clear();
        byte[]? damaged = damage switch
        {
            "missing" => null,
            "changed" => "%PDF-1.7 local repla!"u8.ToArray(),
            "shorter" => bytes[..^1],
            "longer" => [.. bytes, 0],
            _ => throw new ArgumentOutOfRangeException(nameof(damage)),
        };
        if (damaged is null) File.Delete(original.SnapshotPath);
        else await File.WriteAllBytesAsync(original.SnapshotPath, damaged);

        var error = await Assert.ThrowsAsync<InvalidOperationException>(() =>
            runtime.Service.PrepareAsync(request, new MemoryStream(bytes), "invoice.pdf", default));
        Assert.Contains("сохранённую версию PDF", error.Message);
        Assert.DoesNotContain(fixture.Root, error.Message);
        if (damaged is null) Assert.False(File.Exists(original.SnapshotPath));
        else Assert.Equal(damaged, await File.ReadAllBytesAsync(original.SnapshotPath));
        Assert.Empty(Directory.EnumerateFiles(fixture.Root, "*.tmp", SearchOption.AllDirectories));

        // Only the fixture restores the lost bytes. Retrying preparation cannot repair the snapshot.
        await File.WriteAllBytesAsync(original.SnapshotPath, bytes);
        var replay = await runtime.Service.PrepareAsync(request, new MemoryStream(bytes), "invoice.pdf", default);
        Assert.Equal(original.PublicId, replay.PublicId);
        Assert.Equal(original.SnapshotPath, replay.SnapshotPath);
        var row = await fixture.Db.ElectronicSignatureEnvelopes.AsNoTracking().SingleAsync();
        Assert.Equal(original.Id, row.Id);
        Assert.Equal(2, row.DocumentVersion);
        Assert.Equal(original.ChecksumSha256, row.ChecksumSha256);
        Assert.Equal(ElectronicSignatureEnvelopeStatuses.Prepared, row.Status);
        Assert.Equal(request.Signers.Count, await fixture.Db.ElectronicSignatureSigners.CountAsync());
        Assert.Equal(1, await fixture.Db.ElectronicSignatureEvents.CountAsync());
        Assert.Empty(Directory.EnumerateFiles(fixture.Root, "*.tmp", SearchOption.AllDirectories));
        Assert.Equal(bytes, await File.ReadAllBytesAsync(original.SnapshotPath));
    }

    [Theory]
    [InlineData("valid")]
    [InlineData("unavailable")]
    [InlineData("bytes")]
    [InlineData("oversize")]
    [InlineData("cancel")]
    public async Task LocalPdfReplayHonorsTheArchiveReadBindingAndDisposesTheStream(string scenario)
    {
        var reader = new EvidenceReader(scenario) { Bytes = "%PDF-1.7 managed evidence"u8.ToArray() };
        await using var fixture = await Fixture.CreateAsync(productStorageReader: reader);
        var original = await fixture.Service.PrepareAsync(fixture.Request(), new MemoryStream(reader.Bytes), "invoice.pdf", default);
        if (scenario == "valid")
        {
            File.Delete(original.SnapshotPath);
            var existing = await fixture.Service.PrepareAsync(fixture.Request(), new MemoryStream(reader.Bytes), "invoice.pdf", default);
            Assert.Equal(original.PublicId, existing.PublicId);
        }
        else if (scenario == "cancel")
        {
            await Assert.ThrowsAnyAsync<OperationCanceledException>(() =>
                fixture.Service.PrepareAsync(fixture.Request(), new MemoryStream(reader.Bytes), "invoice.pdf", default));
        }
        else
        {
            // An intact local PDF cannot stand in for an unavailable or inconsistent mapped copy.
            await Assert.ThrowsAsync<InvalidOperationException>(() =>
                fixture.Service.PrepareAsync(fixture.Request(), new MemoryStream(reader.Bytes), "invoice.pdf", default));
            Assert.Equal(reader.Bytes, await File.ReadAllBytesAsync(original.SnapshotPath));
        }
        Assert.Equal((LegacyStorageSources.ElectronicSignatureOriginals, (long)original.Id, "invoice.pdf", "application/pdf"),
            Assert.Single(reader.Bindings));
        Assert.True(reader.Stream is null || reader.Stream.Disposed);
        if (scenario == "oversize") Assert.InRange(reader.Stream!.GeneratedBytesRead, 1L, 81920L);
        Assert.Empty(Directory.EnumerateFiles(fixture.Root, "*.tmp", SearchOption.AllDirectories));
        Assert.Equal(original.Id, (await fixture.Db.ElectronicSignatureEnvelopes.AsNoTracking().SingleAsync()).Id);
    }

    [Fact]
    public async Task LocalPdfReplayDoesNotRequireLegacyFileWhenManagedCopiesAreConfirmed()
    {
        await using var fixture = await Fixture.CreateAsync();
        var runtime = fixture.CreateManagedRuntime();
        var bytes = "%PDF-1.7 published original"u8.ToArray();
        var original = await runtime.Service.PrepareAsync(fixture.Request(), new MemoryStream(bytes), "invoice.pdf", default);
        File.Delete(original.SnapshotPath);
        var replay = await runtime.Service.PrepareAsync(fixture.Request(), new MemoryStream(bytes), "invoice.pdf", default);
        Assert.Equal(original.PublicId, replay.PublicId);
        Assert.Equal(1, runtime.Provider.PutCalls);
        Assert.False(File.Exists(original.SnapshotPath));
        Assert.Equal(1, await fixture.Db.ElectronicSignatureEvents.CountAsync());
    }
}
