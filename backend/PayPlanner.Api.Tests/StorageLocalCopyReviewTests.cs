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
    [InlineData(false, false)]
    [InlineData(true, false)]
    [InlineData(false, true)]
    [InlineData(true, true)]
    public async Task GeneratedLocalCopyReviewReportsEvidenceWithoutChangingFilesOrReservation(bool postgres, bool released)
    {
        await using var fixture = await CreateWriterFixtureAsync(postgres);
        var root = Path.Combine(fixture.Root, "objects");
        var objectId = Guid.NewGuid();
        var key = Guid.NewGuid();
        const string name = "a-generated.html";
        var locator = StorageObjectService.GetInitialLocalLocator("case-document", objectId, name);
        var destination = Path.Combine(root, locator);
        var directory = Path.GetDirectoryName(destination)!;
        Directory.CreateDirectory(directory);
        var bytes = new byte[] { 1, 2, 3, 4 };
        var sha = Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant();
        var intent = new ManagedCaseDocumentUploadService.UploadIntent(1, 2, "Owned actor", key, null,
            Guid.NewGuid().ToString("N"), 1, name, "text/html", "Иск", "Подготовлен", bytes.Length, sha,
            DateTime.UtcNow, Generation: new("template", sha, "{}"));
        var resource = StorageCapacityAdmission.ResourceKey("local", null);
        var row = new StorageCapacityReservation
        {
            IdempotencyKey = StorageObjectService.GetCapacityReservationKey($"case-document:1:2:{key:N}"),
            ObjectId = objectId,
            ResourceKey = resource,
            GroupId = LocalStorageCapacityProbe.Observe(root, resource, 0).GroupId,
            LocalLocator = locator,
            Bytes = bytes.Length,
            BindingHash = sha,
            ProductContextJson = JsonSerializer.Serialize(intent, new JsonSerializerOptions(JsonSerializerDefaults.Web)),
            Status = released ? StorageCapacityReservationStatuses.Released : StorageCapacityReservationStatuses.Pending,
            ReleasedAt = released ? DateTime.UtcNow : null
        };
        fixture.Db.Add(row);
        await fixture.Db.SaveChangesAsync();
        var prefix = LocalStorageProvider.TemporaryFilePrefix(name);
        string TemporaryName(int index) => (index == 1 ? "." + name + "." : prefix)
            + index.ToString("x32", System.Globalization.CultureInfo.InvariantCulture) + ".tmp";
        if (released) await File.WriteAllBytesAsync(destination, bytes);
        await File.WriteAllBytesAsync(Path.Combine(directory, TemporaryName(1)), bytes);
        await File.WriteAllBytesAsync(Path.Combine(directory, TemporaryName(2)), [9, 8, 7, 6]);
        await File.WriteAllBytesAsync(Path.Combine(directory, TemporaryName(3)), [1, 2]);
        await File.WriteAllBytesAsync(Path.Combine(directory, TemporaryName(4)), bytes);
        await using var active = new FileStream(Path.Combine(directory, TemporaryName(4)), FileMode.Open, FileAccess.ReadWrite, FileShare.None);
        await File.WriteAllBytesAsync(Path.Combine(directory, prefix + "foreign.tmp"), bytes);
        if (released)
            for (var index = 5; index <= 9; index++)
                await File.WriteAllBytesAsync(Path.Combine(directory, TemporaryName(index)), bytes);
        var before = Directory.GetFileSystemEntries(directory).Order().ToArray();
        var epoch = await fixture.Db.StorageCapacityEpochs.Select(e => e.Version).SingleAsync();
        var snapshot = JsonSerializer.Serialize(await fixture.Db.StorageCapacityReservations.AsNoTracking().SingleAsync());
        var report = Assert.IsType<StorageLocalCopyReview>(await fixture.Stages.ReviewGeneratedLocalCopiesAsync(objectId, default));
        Assert.Equal("observed", report.Status);
        Assert.Equal(row.Status, report.ReservationStatus);
        Assert.Equal(released ? "matchingBytes" : "absent", report.Destination?.Status);
        Assert.Equal("matchingBytes", Assert.Single(report.TemporaryFiles, f => f.Name == TemporaryName(1)).Status);
        Assert.Equal("differentChecksum", Assert.Single(report.TemporaryFiles, f => f.Name == TemporaryName(2)).Status);
        Assert.Equal(new StorageLocalCopyFile(TemporaryName(3), "differentLength", 2),
            Assert.Single(report.TemporaryFiles, f => f.Name == TemporaryName(3)));
        Assert.Equal("unavailable", Assert.Single(report.TemporaryFiles, f => f.Name == TemporaryName(4)).Status);
        Assert.Equal(released ? 8 : 4, report.TemporaryFiles.Count);
        Assert.Equal(released, report.HasMoreTemporaryFiles);
        Assert.Equal(before, Directory.GetFileSystemEntries(directory).Order().ToArray());
        Assert.Equal(snapshot, JsonSerializer.Serialize(await fixture.Db.StorageCapacityReservations.AsNoTracking().SingleAsync()));
        Assert.Equal(epoch, await fixture.Db.StorageCapacityEpochs.Select(e => e.Version).SingleAsync());
        Assert.Null(await fixture.Stages.ReviewGeneratedLocalCopiesAsync(Guid.NewGuid(), default));
        await fixture.Db.StorageCapacityReservations.ExecuteUpdateAsync(s => s.SetProperty(r => r.LocalLocator, "case-document/../elsewhere"));
        Assert.Null(await fixture.Stages.ReviewGeneratedLocalCopiesAsync(objectId, default));
    }
}
