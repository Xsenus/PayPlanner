using System.Buffers;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using Microsoft.Win32.SafeHandles;

namespace PayPlanner.Api.Services.Storage;

// A read-only handoff of the exact CreateNew file. Never arm path-based
// DeleteOnClose on a file which has not passed identity AND byte verification.
internal sealed class VerifiedOriginalReadFile : FileStream
{
    private readonly string _path;
    private readonly string _identity;
    private readonly long _size;
    private readonly string _sha256;
    private readonly Action _retained;
    private bool _cleanup;
    private int _disposed;

    private VerifiedOriginalReadFile(SafeFileHandle handle, string path, string identity, long size,
        string sha256, Action retained) : base(handle, FileAccess.Read, 81920, isAsync: OperatingSystem.IsWindows())
        => (_path, _identity, _size, _sha256, _retained) = (path, identity, size, sha256, retained);

    public override string Name => _path;

    internal static async Task<FileStream?> OpenVerifiedAsync(string path, string? identity, long size,
        string sha256, Action retained, CancellationToken ct, bool deleteOnDispose = true, bool allowSharedRead = false)
    {
        if (identity is null) return null;
        if (deleteOnDispose && allowSharedRead) throw new ArgumentException("A shared read cannot delete the source.", nameof(allowSharedRead));
        var handle = Open(path, allowSharedRead);
        if (handle is null) return null;
        VerifiedOriginalReadFile? file = null;
        var handedOff = false;
        try
        {
            file = new(handle, path, identity, size, sha256, retained);
            if (!await MatchesAsync(file, identity, size, sha256, ct).ConfigureAwait(false)) return null;
            if (deleteOnDispose && OperatingSystem.IsWindows())
            {
                // DELETE access was acquired without DeleteOnClose. Only NOW
                // mark this protected, proven file object for deletion.
                if (!file.TryMarkForDeletion()) return null;
            }
            else if (deleteOnDispose) file._cleanup = true;
            var result = file;
            file = null;
            handedOff = true;
            return result;
        }
        finally
        {
            if (file is not null) await file.DisposeAsync().ConfigureAwait(false);
            else if (!handedOff) handle.Dispose();
        }
    }

    internal static FileStream? OpenReadOnly(string path)
    {
        var handle = Open(path, allowSharedRead: true);
        if (handle is null) return null;
        // A subsequent verification must see current bytes rather than a previous read's buffer.
        try { return new FileStream(handle, FileAccess.Read, bufferSize: 1, isAsync: OperatingSystem.IsWindows()); }
        catch { handle.Dispose(); throw; }
    }

    internal static bool HasSamePathIdentity(string path, string identity)
    {
        using var current = Open(path, allowSharedRead: true);
        return StorageStageFileIdentity.Observe(current) == identity;
    }

    internal bool TryMarkForDeletion()
    {
        var disposition = new Disposition { Delete = 1 };
        return SetDisposition(SafeFileHandle, 4, ref disposition, 1);
    }

    internal static async Task<bool> TryDeleteAsync(string path, string? identity, long size, string sha256)
    {
        if (identity is null) return false;
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(5));
        try
        {
            if (OperatingSystem.IsWindows())
            {
                await using var file = await OpenVerifiedAsync(path, identity, size, sha256, () => { }, deadline.Token).ConfigureAwait(false);
                return file is not null; // OS deletes the same object on disposal.
            }
            if (!OperatingSystem.IsLinux()) return false;
            // Same-parent, private namespace: no product writer creates a file
            // here. mkdir must prove this invocation created the directory.
            // Unknown or interrupted candidates stay intact, never age-deleted.
            var quarantine = path + DeletionDirectorySuffix + Guid.NewGuid().ToString("N");
            if (Mkdir(quarantine, 0x1c0) != 0) return false; // 0700
            var candidate = Path.Combine(quarantine, DeletionCandidateName);
            try
            {
                File.Move(path, candidate, overwrite: false);
                using var handle = Open(candidate);
                var matches = false;
                if (handle is not null)
                {
                    await using var file = new FileStream(handle, FileAccess.Read, 81920, isAsync: false);
                    try { matches = await MatchesAsync(file, identity, size, sha256, deadline.Token).ConfigureAwait(false); }
                    catch (OperationCanceledException) { }
                    if (matches) File.Delete(candidate); // unlink private name while fd is held
                }
                if (!matches)
                {
                    // Close before restoring; never replace a newly created
                    // original path. A failed restore retains BOTH candidates.
                    try { File.Move(candidate, path, overwrite: false); }
                    catch (IOException) { }
                    return false;
                }
                return true;
            }
            finally
            {
                try { Directory.Delete(quarantine, recursive: false); }
                catch (IOException) { } // retain a nonempty interrupted candidate
            }
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException
            or DllNotFoundException or EntryPointNotFoundException or OperationCanceledException)
        { return false; }
    }

    internal const string DeletionDirectorySuffix = ".delete-";
    internal const string DeletionCandidateName = "candidate";

    internal static async Task<StorageLocalCopyFile> InspectCopyAsync(string path, long size, string sha256, CancellationToken ct)
    {
        var name = Path.GetFileName(path);
        try
        {
            if ((File.GetAttributes(path) & (FileAttributes.Directory | FileAttributes.ReparsePoint)) != 0)
                return new(name, "unavailable");
            using var handle = Open(path, allowSharedRead: OperatingSystem.IsWindows());
            var identity = StorageStageFileIdentity.Observe(handle);
            if (handle is null || identity is null) return new(name, "unavailable");
            await using var file = new FileStream(handle, FileAccess.Read, 81920, isAsync: OperatingSystem.IsWindows());
            var observed = file.Length;
            if (observed != size) return new(name, "differentLength", observed);
            var matches = await MatchesAsync(file, identity, size, sha256, ct).ConfigureAwait(false);
            using var current = Open(path, allowSharedRead: true);
            return StorageStageFileIdentity.Observe(current) != identity || file.Length != observed
                ? new(name, "unavailable")
                : new(name, matches ? "matchingBytes" : "differentChecksum", observed);
        }
        catch (Exception error) when (error is FileNotFoundException or DirectoryNotFoundException)
        { return new(name, "absent"); }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        { return new(name, "unavailable"); }
    }

    internal static async Task<bool> TryDeleteMovedCandidateAsync(string candidate, string identity, long size, string sha256, CancellationToken ct)
    {
        if (!OperatingSystem.IsLinux()) return false;
        var directoryPath = Path.GetDirectoryName(candidate)!;
        var directoryFlags = LinuxStorageOpenFlags.DirectoryOnly | LinuxStorageOpenFlags.NoFollow | LinuxStorageOpenFlags.CloseOnExec;
        using var directory = new SafeFileHandle(new IntPtr(OpenLinux(directoryPath, directoryFlags)), ownsHandle: true);
        var directoryIdentity = StorageStageRootIdentity.ObserveDescriptor(directory);
        if (directoryIdentity is null || !MatchesDirectory()) return false;
        var fd = directory.DangerousGetHandle().ToInt32();
        using var handle = new SafeFileHandle(new IntPtr(OpenAt(fd, DeletionCandidateName, LinuxObservationFlags)), ownsHandle: true);
        if (handle.IsInvalid || Flock(handle.DangerousGetHandle().ToInt32(), 6) != 0
            || StorageStageFileIdentity.Observe(handle) != identity) return false;
        await using var file = new FileStream(handle, FileAccess.Read, 81920, isAsync: false);
        if (!await MatchesAsync(file, identity, size, sha256, ct).ConfigureAwait(false)) return false;
        using var current = new SafeFileHandle(new IntPtr(OpenAt(fd, DeletionCandidateName, LinuxObservationFlags)), ownsHandle: true);
        if (StorageStageFileIdentity.Observe(current) != identity || !MatchesDirectory()) return false;
        return UnlinkAt(fd, DeletionCandidateName, 0) == 0;

        bool MatchesDirectory() => StorageStageRootIdentity.Observe(directoryPath) == directoryIdentity;
    }

    protected override void Dispose(bool disposing)
    {
        base.Dispose(disposing);
        if (disposing && _cleanup && Interlocked.Exchange(ref _disposed, 1) == 0)
        {
            if (!TryDeleteAsync(_path, _identity, _size, _sha256).GetAwaiter().GetResult()) _retained();
        }
    }

    private static readonly int LinuxObservationFlags =
        LinuxStorageOpenFlags.CloseOnExec | LinuxStorageOpenFlags.NoFollow | LinuxStorageOpenFlags.NonBlocking;

    private static SafeFileHandle? Open(string path, bool allowSharedRead = false)
    {
        if (!OperatingSystem.IsWindows())
        {
            if (!OperatingSystem.IsLinux() || RuntimeInformation.ProcessArchitecture is not (Architecture.X64 or Architecture.Arm64)) return null;
            // Reject final symlinks and avoid blocking on a substituted FIFO before statx.
            var unixHandle = new SafeFileHandle(new IntPtr(OpenLinux(path, LinuxObservationFlags)), ownsHandle: true);
            if (!unixHandle.IsInvalid && (allowSharedRead || Flock(unixHandle.DangerousGetHandle().ToInt32(), 6) == 0))
                return unixHandle; // LOCK_EX|LOCK_NB for exclusive operations
            unixHandle.Dispose();
            return null;
        }
        var full = WindowsStoragePath.ForNativeCall(path);
        var handle = OpenWindows(full, allowSharedRead ? 0x80000000 : 0x80010000,
            allowSharedRead ? 1u | 4u : 1u, IntPtr.Zero, 3, 0x40200000, IntPtr.Zero);
        if (!handle.IsInvalid) return handle;
        handle.Dispose();
        return null;
    }

    internal static async Task<bool> MatchesAsync(FileStream file, string identity, long size, string sha256, CancellationToken ct)
    {
        if (size < 0 || StorageStageFileIdentity.Observe(file.SafeFileHandle) != identity || file.Length != size) return false;
        var buffer = ArrayPool<byte>.Shared.Rent(65536);
        try
        {
            file.Position = 0;
            using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
            long count = 0;
            while (true)
            {
                var remaining = size - count;
                var limit = remaining >= 65536 ? 65536 : (int)remaining + 1;
                var read = await file.ReadAsync(buffer.AsMemory(0, limit), ct).ConfigureAwait(false);
                if (read == 0) break;
                if (read > remaining) return false;
                hash.AppendData(buffer, 0, read);
                count += read;
            }
            file.Position = 0;
            return count == size && file.Length == size && StorageStageFileIdentity.Observe(file.SafeFileHandle) == identity
                && string.Equals(Convert.ToHexString(hash.GetHashAndReset()), sha256, StringComparison.OrdinalIgnoreCase);
        }
        finally { ArrayPool<byte>.Shared.Return(buffer, clearArray: true); }
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct Disposition { public byte Delete; }
    [DllImport("kernel32.dll", EntryPoint = "CreateFileW", CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern SafeFileHandle OpenWindows(string path, uint access, uint share, IntPtr security,
        uint mode, uint flags, IntPtr template);
    [DllImport("kernel32.dll", EntryPoint = "SetFileInformationByHandle", ExactSpelling = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool SetDisposition(SafeFileHandle handle, int kind, ref Disposition info, uint size);
    [DllImport("libc", EntryPoint = "mkdir", ExactSpelling = true)]
    private static extern int Mkdir([MarshalAs(UnmanagedType.LPUTF8Str)] string path, uint mode);
    [DllImport("libc", EntryPoint = "open", ExactSpelling = true)]
    private static extern int OpenLinux([MarshalAs(UnmanagedType.LPUTF8Str)] string path, int flags);
    [DllImport("libc", EntryPoint = "openat", ExactSpelling = true)]
    private static extern int OpenAt(int directory, [MarshalAs(UnmanagedType.LPUTF8Str)] string name, int flags);
    [DllImport("libc", EntryPoint = "unlinkat", ExactSpelling = true)]
    private static extern int UnlinkAt(int directory, [MarshalAs(UnmanagedType.LPUTF8Str)] string name, int flags);
    [DllImport("libc", EntryPoint = "flock", ExactSpelling = true)]
    private static extern int Flock(int descriptor, int operation);
}
