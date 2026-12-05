using System.IO.Compression;
using System.Reflection;
using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Abstractions;
using Microsoft.AspNetCore.Mvc.Infrastructure;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using PayPlanner.Api.Controllers;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Storage;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed partial class ElectronicSignatureServiceTests
{
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task CompletedEvidenceHttpRejectsMissingOrUnverifiedArtifactsBeforeReading(bool includeUnverified)
    {
        var reader = new EvidenceReader("valid") { Bytes = "%PDF-1.7 evidence"u8.ToArray() };
        await using var fixture = await Fixture.CreateAsync(productStorageReader: reader);
        var envelope = await fixture.Service.PrepareAsync(
            fixture.Request(), new MemoryStream(reader.Bytes), "invoice.pdf", default);
        envelope.Status = ElectronicSignatureEnvelopeStatuses.Completed;
        if (includeUnverified)
        {
            var directory = Path.GetDirectoryName(envelope.SnapshotPath)!;
            fixture.Db.ElectronicSignatureArtifacts.AddRange(
                CreateEvidenceArtifact(envelope, Path.Combine(directory, "verified.sig"), reader.Bytes, "verified"),
                CreateEvidenceArtifact(envelope, Path.Combine(directory, "pending.sig"), reader.Bytes, "pending"));
        }
        await fixture.Db.SaveChangesAsync();

        var controller = new ElectronicSignaturesController(fixture.Db, fixture.Service, new ConfigurationBuilder().Build());
        var result = Assert.IsType<BadRequestObjectResult>(await controller.DownloadEvidencePackage(envelope.PublicId, default));

        Assert.Contains("проверенных криптографических артефактов",
            JsonSerializer.SerializeToElement(result.Value).GetProperty("message").GetString());
        Assert.Empty(reader.Bindings);
        Assert.Empty(Directory.EnumerateFiles(fixture.Root, "*.zip", SearchOption.AllDirectories));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task CompletedEvidenceHttpChecksVerifiedArtifactBytes(bool tampered)
    {
        await using var fixture = await Fixture.CreateAsync();
        var envelope = await fixture.Service.PrepareAsync(
            fixture.Request(), new MemoryStream("%PDF-1.7 evidence"u8.ToArray()), "invoice.pdf", default);
        var signature = "synthetic signature"u8.ToArray();
        var path = Path.Combine(Path.GetDirectoryName(envelope.SnapshotPath)!, "signature.sig");
        fixture.Db.ElectronicSignatureArtifacts.Add(CreateEvidenceArtifact(envelope, path, signature, "verified"));
        envelope.Status = ElectronicSignatureEnvelopeStatuses.Completed;
        await fixture.Db.SaveChangesAsync();
        await File.WriteAllBytesAsync(path, tampered ? "incorrect signature"u8.ToArray() : signature);

        var controller = new ElectronicSignaturesController(fixture.Db, fixture.Service, new ConfigurationBuilder().Build());
        var result = await controller.DownloadEvidencePackage(envelope.PublicId, default);
        if (tampered)
        {
            var error = Assert.IsType<BadRequestObjectResult>(result);
            Assert.Contains("Контрольная сумма файла artifacts/001-signature.sig",
                JsonSerializer.SerializeToElement(error.Value).GetProperty("message").GetString());
        }
        else
        {
            var file = Assert.IsType<FileStreamResult>(result);
            Assert.Equal("application/zip", file.ContentType);
            await using var stream = file.FileStream;
            using var archive = new ZipArchive(stream, ZipArchiveMode.Read, leaveOpen: true);
            var entry = Assert.Single(archive.Entries, item => item.FullName == "artifacts/001-signature.sig");
            await using var entryStream = entry.Open();
            using var copy = new MemoryStream();
            await entryStream.CopyToAsync(copy);
            Assert.Equal(signature, copy.ToArray());
        }

        Assert.Empty(Directory.EnumerateFiles(fixture.Root, "*.zip", SearchOption.AllDirectories));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task CompletedEvidenceHttpChecksArtifactSignerBelongsToEnvelope(bool foreignSigner)
    {
        var reader = new EvidenceReader("valid") { Bytes = "%PDF-1.7 owned evidence"u8.ToArray() };
        await using var fixture = await Fixture.CreateAsync(productStorageReader: reader);
        using var input = new MemoryStream(reader.Bytes);
        using var differentVersionInput = new MemoryStream(reader.Bytes);
        var envelope = await fixture.Service.PrepareAsync(fixture.Request(), input, "invoice.pdf", default);
        var differentVersion = await fixture.Service.PrepareAsync(fixture.Request(version: 2), differentVersionInput, "invoice.pdf", default);
        Assert.NotEqual(envelope.Id, differentVersion.Id);
        var artifact = CreateEvidenceArtifact(
            envelope, Path.Combine(Path.GetDirectoryName(envelope.SnapshotPath)!, "signature.sig"), reader.Bytes, "verified");
        var signerEnvelope = foreignSigner ? differentVersion : envelope;
        artifact.SignerId = Assert.Single(signerEnvelope.Signers, item => item.Order == 1).Id;
        fixture.Db.ElectronicSignatureArtifacts.Add(artifact);
        envelope.Status = ElectronicSignatureEnvelopeStatuses.Completed;
        await fixture.Db.SaveChangesAsync();

        var controller = new ElectronicSignaturesController(fixture.Db, fixture.Service, new ConfigurationBuilder().Build());
        var result = await controller.DownloadEvidencePackage(envelope.PublicId, default);
        if (foreignSigner)
        {
            var error = Assert.IsType<BadRequestObjectResult>(result);
            Assert.Contains("связь артефакта с подписантом этой версии",
                JsonSerializer.SerializeToElement(error.Value).GetProperty("message").GetString());
            Assert.Empty(reader.Bindings);
        }
        else
        {
            var package = Assert.IsType<FileStreamResult>(result);
            await using var stream = package.FileStream;
            using var archive = new ZipArchive(stream, ZipArchiveMode.Read, leaveOpen: true);
            var entry = Assert.Single(archive.Entries, item => item.FullName == "artifacts/001-signature.sig");
            await using var entryStream = entry.Open();
            using var written = new MemoryStream();
            await entryStream.CopyToAsync(written);
            Assert.Equal(reader.Bytes, written.ToArray());
            Assert.Equal(2, reader.Bindings.Count);
        }

        Assert.Empty(Directory.EnumerateFiles(fixture.Root, "*.zip", SearchOption.AllDirectories));
    }

    private static ElectronicSignatureArtifact CreateEvidenceArtifact(
        ElectronicSignatureEnvelope envelope, string path, byte[] bytes, string verificationStatus) => new()
        {
            EnvelopeId = envelope.Id,
            ArtifactType = "detached-signature",
            StoragePath = path,
            FileName = Path.GetFileName(path),
            SizeBytes = bytes.Length,
            ChecksumSha256 = Convert.ToHexString(SHA256.HashData(bytes)),
            VerificationStatus = verificationStatus
        };

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task EvidenceHttpRejectsOriginalFileMovedIntoReplacedRoot(bool capacityEnabled)
    {
        await using var fixture = await Fixture.CreateAsync();
        fixture.Db.SystemSettings.Add(new() { Key = "notifications.email.enabled", Value = "false" });
        await fixture.Db.SaveChangesAsync();
        var envelope = await fixture.Service.PrepareAsync(fixture.Request(), new MemoryStream("%PDF-1.7"u8.ToArray()), "invoice.pdf", default);
        var service = capacityEnabled ? CreateEvidenceAdmissionRuntime(fixture).Service : fixture.Service;
        var package = (await service.CreateEvidencePackageAsync(envelope.PublicId, default))!;
        var root = Path.Combine(fixture.Root, "storage");
        var heldRoot = Path.Combine(fixture.Root, "owned-original-storage");
        var relative = Path.GetRelativePath(root, package.FullPath);
        var bytes = await File.ReadAllBytesAsync(package.FullPath);
        string? identity;
        await using (var file = File.OpenRead(package.FullPath)) identity = StorageStageFileIdentity.Observe(file.SafeFileHandle);
        Assert.NotNull(identity);
        Directory.Move(root, heldRoot);
        Directory.CreateDirectory(Path.GetDirectoryName(package.FullPath)!);
        File.Move(Path.Combine(heldRoot, relative), package.FullPath);
        await using (var file = File.OpenRead(package.FullPath)) Assert.Equal(identity, StorageStageFileIdentity.Observe(file.SafeFileHandle));
        await Assert.ThrowsAsync<InvalidOperationException>(() => OpenEvidencePackageAsync(package, default));
        Assert.Equal(bytes, await File.ReadAllBytesAsync(package.FullPath));
        Assert.True(File.Exists(Path.Combine(heldRoot, Path.GetRelativePath(root, envelope.SnapshotPath))));
    }

    [Theory]
    [InlineData(false, false)]
    [InlineData(false, true)]
    [InlineData(true, false)]
    [InlineData(true, true)]
    public async Task EvidenceMvcExecutorDisposesOriginalStreamAfterResponseFailure(bool capacityEnabled, bool cancel)
    {
        await using var fixture = await Fixture.CreateAsync();
        fixture.Db.SystemSettings.Add(new() { Key = "notifications.email.enabled", Value = "false" });
        await fixture.Db.SaveChangesAsync();
        var envelope = await fixture.Service.PrepareAsync(fixture.Request(), new MemoryStream("%PDF-1.7"u8.ToArray()), "invoice.pdf", default);
        IElectronicSignatureService service = capacityEnabled ? CreateEvidenceAdmissionRuntime(fixture).Service : fixture.Service;
        using var cancellation = new CancellationTokenSource();
        using var body = new FailedEvidenceResponseStream(cancellation, cancel);
        var context = new DefaultHttpContext();
        context.RequestAborted = cancellation.Token;
        context.Response.Body = body;
        var controller = new ElectronicSignaturesController(fixture.Db, service, new ConfigurationBuilder().Build())
        {
            ControllerContext = new() { HttpContext = context }
        };
        var result = Assert.IsType<FileStreamResult>(await controller.DownloadEvidencePackage(envelope.PublicId, default));
        var executor = new FileStreamResultExecutor(NullLoggerFactory.Instance);
        var error = await Record.ExceptionAsync(() => executor.ExecuteAsync(
            new ActionContext(context, new RouteData(), new ActionDescriptor()), result));
        if (cancel) Assert.Null(error);
        else Assert.IsType<IOException>(error);
        Assert.True(body.Writes > 0);
        Assert.False(result.FileStream.CanRead);
        Assert.Empty(Directory.EnumerateFiles(fixture.Root, "*.zip", SearchOption.AllDirectories));
        Assert.True(File.Exists(envelope.SnapshotPath));
    }

    private sealed class FailedEvidenceResponseStream(CancellationTokenSource cancellation, bool cancel) : MemoryStream
    {
        internal int Writes;
        public override ValueTask WriteAsync(ReadOnlyMemory<byte> buffer, CancellationToken ct = default)
        {
            Writes++;
            if (!cancel) throw new IOException("Owned synthetic response write failure.");
            cancellation.Cancel();
            throw new OperationCanceledException(cancellation.Token);
        }

        public override Task WriteAsync(byte[] buffer, int offset, int count, CancellationToken ct)
            => WriteAsync(buffer.AsMemory(offset, count), ct).AsTask();
    }

    [Theory]
    [InlineData(false, false)]
    [InlineData(false, true)]
    [InlineData(true, false)]
    [InlineData(true, true)]
    public async Task EvidenceHttpRejectsReplacedPackageWithoutDeletingEitherFile(bool capacityEnabled, bool identicalBytes)
    {
        await using var fixture = await Fixture.CreateAsync();
        fixture.Db.SystemSettings.Add(new() { Key = "notifications.email.enabled", Value = "false" });
        await fixture.Db.SaveChangesAsync();
        var original = "%PDF-1.7"u8.ToArray();
        var envelope = await fixture.Service.PrepareAsync(fixture.Request(), new MemoryStream(original), "invoice.pdf", default);
        var service = capacityEnabled ? CreateEvidenceAdmissionRuntime(fixture).Service : fixture.Service;
        var package = (await service.CreateEvidencePackageAsync(envelope.PublicId, default))!;
        var bytes = await File.ReadAllBytesAsync(package.FullPath);
        var heldPath = package.FullPath + ".owned-original";
        File.Move(package.FullPath, heldPath);
        var replacement = identicalBytes ? bytes : "Owned unrelated replacement"u8.ToArray();
        await File.WriteAllBytesAsync(package.FullPath, replacement);
        await Assert.ThrowsAsync<InvalidOperationException>(() => OpenEvidencePackageAsync(package, default));
        Assert.Equal(replacement, await File.ReadAllBytesAsync(package.FullPath));
        Assert.Equal(bytes, await File.ReadAllBytesAsync(heldPath));
        Assert.Equal(original, await File.ReadAllBytesAsync(envelope.SnapshotPath));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task EvidenceHttpCancelledVerificationRetainsUnhandedPackage(bool capacityEnabled)
    {
        await using var fixture = await Fixture.CreateAsync();
        fixture.Db.SystemSettings.Add(new() { Key = "notifications.email.enabled", Value = "false" });
        await fixture.Db.SaveChangesAsync();
        var envelope = await fixture.Service.PrepareAsync(fixture.Request(), new MemoryStream("%PDF-1.7"u8.ToArray()), "invoice.pdf", default);
        var service = capacityEnabled ? CreateEvidenceAdmissionRuntime(fixture).Service : fixture.Service;
        var package = (await service.CreateEvidencePackageAsync(envelope.PublicId, default))!;
        var bytes = await File.ReadAllBytesAsync(package.FullPath);
        using var cancellation = new CancellationTokenSource();
        cancellation.Cancel();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => OpenEvidencePackageAsync(package, cancellation.Token));
        Assert.Equal(bytes, await File.ReadAllBytesAsync(package.FullPath));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task EvidenceHttpOwnsVerifiedReadonlyStreamUntilResponseDisposal(bool capacityEnabled)
    {
        await using var fixture = await Fixture.CreateAsync();
        fixture.Db.SystemSettings.Add(new() { Key = "notifications.email.enabled", Value = "false" });
        await fixture.Db.SaveChangesAsync();
        var original = "%PDF-1.7"u8.ToArray();
        var envelope = await fixture.Service.PrepareAsync(fixture.Request(), new MemoryStream(original), "invoice.pdf", default);
        IElectronicSignatureService service = capacityEnabled ? CreateEvidenceAdmissionRuntime(fixture).Service : fixture.Service;
        var controller = new ElectronicSignaturesController(fixture.Db, service, new ConfigurationBuilder().Build())
        {
            ControllerContext = new() { HttpContext = new DefaultHttpContext() }
        };
        var result = Assert.IsType<FileStreamResult>(await controller.DownloadEvidencePackage(envelope.PublicId, default));
        Assert.Equal("application/zip", result.ContentType);
        Assert.False(result.EnableRangeProcessing);
        Assert.False(result.FileStream.CanWrite);
        Assert.Contains("invoice-101-v1.zip", result.FileDownloadName);
        using (var zip = new ZipArchive(result.FileStream, ZipArchiveMode.Read, leaveOpen: true))
        {
            Assert.NotNull(zip.GetEntry("manifest.json"));
            using var source = zip.GetEntry("original/document.pdf")!.Open();
            using var copy = new MemoryStream();
            await source.CopyToAsync(copy);
            Assert.Equal(original, copy.ToArray());
        }
        await result.FileStream.DisposeAsync();
        Assert.Empty(Directory.EnumerateFiles(fixture.Root, "*.zip", SearchOption.AllDirectories));
        Assert.True(File.Exists(envelope.SnapshotPath));
    }

    private static Task<FileStream> OpenEvidencePackageAsync(ElectronicSignatureEvidencePackage package, CancellationToken ct)
        => (Task<FileStream>)typeof(ElectronicSignatureEvidencePackage)
            .GetMethod("OpenReadAsync", BindingFlags.Instance | BindingFlags.NonPublic)!
            .Invoke(package, [ct])!;
}
