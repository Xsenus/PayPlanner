using PayPlanner.Api.Services.Storage;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed class ExclusiveUploadFileWriterTests
{
    [Fact]
    public async Task ExistingFileIsNeverOpenedOrDeleted()
    {
        var path = OwnedPath();
        try
        {
            await File.WriteAllBytesAsync(path, [1, 2, 3]);
            var called = false;
            await Assert.ThrowsAsync<IOException>(() => ExclusiveUploadFileWriter.WriteNewAsync(path,
                (_, _) => { called = true; return Task.CompletedTask; }, CancellationToken.None));
            Assert.False(called);
            Assert.Equal(new byte[] { 1, 2, 3 }, await File.ReadAllBytesAsync(path));
        }
        finally { File.Delete(path); }
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task FailedOrCancelledCopyRemovesOnlyItsPartialFile(bool cancelled)
    {
        var path = OwnedPath();
        try
        {
            async Task WriteAsync(Stream destination, CancellationToken token)
            {
                await destination.WriteAsync(new byte[] { 4, 5 }, token);
                if (cancelled) throw new OperationCanceledException(token);
                throw new IOException("Owned synthetic copy failure.");
            }
            if (cancelled)
                await Assert.ThrowsAnyAsync<OperationCanceledException>(() => ExclusiveUploadFileWriter.WriteNewAsync(
                    path, WriteAsync, CancellationToken.None));
            else
                await Assert.ThrowsAsync<IOException>(() => ExclusiveUploadFileWriter.WriteNewAsync(
                    path, WriteAsync, CancellationToken.None));
            Assert.False(File.Exists(path));
        }
        finally { File.Delete(path); }
    }

    [Fact]
    public async Task CompletedFileContainsExactBytes()
    {
        var path = OwnedPath();
        try
        {
            await ExclusiveUploadFileWriter.WriteNewAsync(path,
                (destination, token) => destination.WriteAsync(new byte[] { 6, 7, 8 }, token).AsTask(),
                CancellationToken.None);
            Assert.Equal(new byte[] { 6, 7, 8 }, await File.ReadAllBytesAsync(path));
        }
        finally { File.Delete(path); }
    }

    [Theory]
    [InlineData(2, true)]
    [InlineData(3, false)]
    [InlineData(4, true)]
    [InlineData(3, true)]
    public async Task VerifiedCopyPublishesOnlyMatchingBytes(int expectedSize, bool matchingChecksum)
    {
        var destination = OwnedPath();
        var temporary = destination + ".tmp";
        var bytes = new byte[] { 1, 2, 3 };
        var checksum = Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(
            matchingChecksum ? bytes : new byte[] { 4, 5, 6 }));
        using var source = new MemoryStream(bytes, writable: false);

        try
        {
            var copy = ExclusiveUploadFileWriter.PublishVerifiedCopyAsync(source, temporary, destination,
                expectedSize, checksum, CancellationToken.None);
            if (matchingChecksum && expectedSize == bytes.Length)
            {
                await copy;
                Assert.Equal(bytes, await File.ReadAllBytesAsync(destination));
                source.Position = 0;
                await Assert.ThrowsAsync<IOException>(() => ExclusiveUploadFileWriter.PublishVerifiedCopyAsync(
                    source, temporary, destination, expectedSize, checksum, CancellationToken.None));
                Assert.Equal(bytes, await File.ReadAllBytesAsync(destination));
            }
            else
            {
                await Assert.ThrowsAsync<InvalidDataException>(() => copy);
                Assert.False(File.Exists(destination));
            }
            Assert.False(File.Exists(temporary));
        }
        finally
        {
            File.Delete(destination);
            File.Delete(temporary);
        }
    }

    private static string OwnedPath() => Path.Combine(Path.GetTempPath(),
        "pp_exclusive_upload_" + Guid.NewGuid().ToString("N") + ".bin");
}
