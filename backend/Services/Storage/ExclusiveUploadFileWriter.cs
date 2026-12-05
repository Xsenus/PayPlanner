using System.Security.Cryptography;

namespace PayPlanner.Api.Services.Storage;

/// <summary>Publishes a new legacy upload without ever replacing another file.</summary>
public static class ExclusiveUploadFileWriter
{
    public static async Task WriteNewAsync(string path, Func<Stream, CancellationToken, Task> write,
        CancellationToken cancellationToken)
    {
        var created = false;
        try
        {
            await using (var destination = new FileStream(path, FileMode.CreateNew, FileAccess.Write,
                FileShare.None, 81920, FileOptions.Asynchronous))
            {
                created = true;
                await write(destination, cancellationToken);
                await destination.FlushAsync(cancellationToken);
            }
        }
        catch
        {
            if (created) File.Delete(path);
            throw;
        }
    }

    internal static async Task PublishVerifiedCopyAsync(Stream source, string temporary, string destination,
        long expectedBytes, string expectedSha256, CancellationToken ct)
    {
        ct.ThrowIfCancellationRequested();
        var start = source.Position;
        await using (var anonymous = LinuxLocalCopy.TryOpen(Path.GetDirectoryName(destination)!, expectedBytes))
        {
            if (anonymous is not null)
            {
                await CopyVerifiedAsync(anonymous.Output, ct);
                await anonymous.Output.FlushAsync(ct);
                ct.ThrowIfCancellationRequested();
                var published = anonymous.TryPublish(Path.GetFileName(destination));
                if (published == true) return;
                if (published == false) throw new IOException("The destination copy already exists.");
                source.Position = start;
            }
        }

        await WriteNewAsync(temporary, CopyVerifiedAsync, ct);
        try
        {
            ct.ThrowIfCancellationRequested();
            File.Move(temporary, destination, overwrite: false);
        }
        finally
        {
            if (File.Exists(temporary)) File.Delete(temporary);
        }

        async Task CopyVerifiedAsync(Stream output, CancellationToken token)
        {
            using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
            var buffer = new byte[81920];
            long copied = 0;
            int read;
            while ((read = await source.ReadAsync(buffer, token)) != 0)
            {
                if (read > expectedBytes - copied) throw new InvalidDataException("The staged copy exceeds its recorded size.");
                await output.WriteAsync(buffer.AsMemory(0, read), token);
                hash.AppendData(buffer.AsSpan(0, read));
                copied += read;
            }
            if (copied != expectedBytes || !Convert.ToHexString(hash.GetHashAndReset()).Equals(expectedSha256, StringComparison.OrdinalIgnoreCase))
                throw new InvalidDataException("The staged copy does not match its recorded bytes.");
        }
    }
}
