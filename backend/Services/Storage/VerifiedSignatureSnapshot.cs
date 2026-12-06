using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;

namespace PayPlanner.Api.Services.Storage;

// Own the verified file and both directory objects throughout domain registration.
// Never close a successful byte proof and then rename a newly resolved source path.
internal sealed class VerifiedSignatureSnapshot : IAsyncDisposable
{
    private readonly SafeFileHandle _root, _directory;
    private readonly string _rootPath, _rootIdentity, _directoryPath, _directoryIdentity, _fileIdentity, _sha256;
    private readonly long _size;
    private int _disposed;
    internal FileStream Content { get; }
    internal string FullPath { get; }

    private VerifiedSignatureSnapshot(SafeFileHandle root, SafeFileHandle directory, FileStream content,
        string rootPath, string rootIdentity, string directoryPath, string directoryIdentity,
        string fileIdentity, long size, string sha256)
    {
        (_root, _directory, Content, _rootPath, _rootIdentity, _directoryPath, _directoryIdentity,
            _fileIdentity, _size, _sha256) = (root, directory, content, rootPath,
            rootIdentity, directoryPath, directoryIdentity, fileIdentity, size, sha256);
        FullPath = Path.Combine(directoryPath, OriginalName);
    }

    internal static async Task<VerifiedSignatureSnapshot?> MoveAsync(string temporaryPath, string rootPath,
        string? rootIdentity, string? fileIdentity, long size, string? sha256, string directoryName, CancellationToken ct,
        Func<string, CancellationToken, Task>? registerBeforeMove = null)
    {
        if (rootIdentity is null || fileIdentity is null || sha256 is null || size <= 0
            || !Guid.TryParseExact(directoryName, "N", out _) || !Path.IsPathFullyQualified(rootPath)
            || !string.Equals(Path.GetDirectoryName(Path.GetFullPath(temporaryPath)), Path.GetFullPath(rootPath),
                OperatingSystem.IsWindows() ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal)) return null;
        SafeFileHandle? root = null, directory = null;
        FileStream? content = null;
        var handedOff = false;
        try
        {
            ct.ThrowIfCancellationRequested();
            if (StorageStageRootIdentity.Observe(rootPath) != rootIdentity) return null;
            root = OpenDirectory(rootPath);
            if (root is null || StorageStageRootIdentity.ObserveDescriptor(root) != rootIdentity) return null;
            content = await VerifiedOriginalReadFile.OpenVerifiedAsync(temporaryPath, fileIdentity, size, sha256,
                () => { }, ct, deleteOnDispose: false).ConfigureAwait(false);
            if (content is null || StorageStageRootIdentity.Observe(rootPath) != rootIdentity) return null;
            var directoryPath = Path.Combine(rootPath, directoryName);
            if (OperatingSystem.IsWindows())
            {
                if (!CreateDirectoryWindows(WindowsStoragePath.ForNativeCall(directoryPath), IntPtr.Zero)) return null; // exclusive creation
                directory = OpenDirectory(directoryPath);
            }
            else if (OperatingSystem.IsLinux())
            {
                if (MkdirAt(root.DangerousGetHandle().ToInt32(), directoryName, 0x1c0) != 0) return null; // 0700
                var fd = OpenAt(root.DangerousGetHandle().ToInt32(), directoryName, DirectoryFlags);
                if (fd >= 0) directory = new SafeFileHandle(new IntPtr(fd), ownsHandle: true);
            }
            else return null;
            var directoryIdentity = StorageStageRootIdentity.ObserveDescriptor(directory);
            if (directory is null || directoryIdentity is null || StorageStageRootIdentity.Observe(rootPath) != rootIdentity
                || StorageStageRootIdentity.Observe(directoryPath) != directoryIdentity) return null;
            if (registerBeforeMove is not null)
            {
                await registerBeforeMove(directoryIdentity, ct).ConfigureAwait(false);
                if (StorageStageRootIdentity.Observe(rootPath) != rootIdentity
                    || StorageStageRootIdentity.Observe(directoryPath) != directoryIdentity) return null;
            }
            ct.ThrowIfCancellationRequested();
            if (OperatingSystem.IsWindows())
            {
                if (!RenameWindows(content.SafeFileHandle, directory, Path.Combine(directoryPath, OriginalName))) return null;
            }
            else
            {
                if (!await RenameLinuxCandidateAsync(root, directory, content, Path.GetFileName(temporaryPath),
                    fileIdentity, size, sha256, ct).ConfigureAwait(false)) return null;
            }
            var result = new VerifiedSignatureSnapshot(root, directory, content, rootPath, rootIdentity,
                directoryPath, directoryIdentity, fileIdentity, size, sha256);
            if (!await result.VerifyAsync(ct).ConfigureAwait(false)) return null;
            handedOff = true;
            return result;
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or DllNotFoundException
            or EntryPointNotFoundException or PlatformNotSupportedException)
        { return null; }
        finally
        {
            if (!handedOff)
            {
                if (content is not null) await content.DisposeAsync().ConfigureAwait(false);
                directory?.Dispose();
                root?.Dispose();
            }
        }
    }

    internal async Task<bool> VerifyAsync(CancellationToken ct)
    {
        if (Volatile.Read(ref _disposed) != 0 || !MatchesNamespace()) return false;
        if (!await VerifiedOriginalReadFile.MatchesAsync(Content, _fileIdentity, _size, _sha256, ct).ConfigureAwait(false)) return false;
        return MatchesNamespace();
    }

    internal static async Task<VerifiedSignatureSnapshot?> ReopenAsync(string rootPath,
        StorageStageCapacityService.RegisteredSignatureSnapshot registration, CancellationToken ct, bool allowSharedRead = false)
    {
        var ticket = registration.Ticket;
        var rootIdentity = ticket.RootIdentity;
        var directoryIdentity = registration.DirectoryIdentity;
        var proof = registration.File;
        var directoryPath = Path.Combine(rootPath, ticket.ObjectId.ToString("N"));
        SafeFileHandle? root = null, directory = null;
        FileStream? content = null;
        var handedOff = false;
        try
        {
            ct.ThrowIfCancellationRequested();
            if (rootIdentity is null || StorageStageRootIdentity.Observe(rootPath) != rootIdentity) return null;
            root = OpenDirectory(rootPath);
            directory = OpenDirectory(directoryPath);
            if (root is null || directory is null || !MatchesDirectories(root, rootPath, rootIdentity,
                directory, directoryPath, directoryIdentity)) return null;

            var originalPath = Path.Combine(directoryPath, OriginalName);
            Task<FileStream?> OpenOwnedAsync(string path, bool shared = false) => VerifiedOriginalReadFile.OpenVerifiedAsync(path,
                proof.FileIdentity, proof.PlannedBytes, proof.PlannedSha256, () => { }, ct, deleteOnDispose: false, allowSharedRead: shared);
            content = await OpenOwnedAsync(originalPath, allowSharedRead).ConfigureAwait(false);
            if (content is null && OperatingSystem.IsLinux())
            {
                // A stopped producer may have completed the first native rename only.
                content = await OpenOwnedAsync(Path.Combine(directoryPath, CandidateName)).ConfigureAwait(false);
                if (content is not null)
                {
                    var fd = directory.DangerousGetHandle().ToInt32();
                    using var observed = OpenObservation(fd, CandidateName);
                    if (observed.IsInvalid || StorageStageFileIdentity.Observe(observed) != proof.FileIdentity
                        || !MatchesDirectories(root, rootPath, rootIdentity, directory, directoryPath, directoryIdentity)
                        || RenameAt2(fd, CandidateName, fd, OriginalName, RenameNoReplace) != 0) return null;
                }
            }
            if (content is null)
            {
                // The preregistration can also precede either rename. The original
                // stage name and private destination were already durably recorded.
                content = await OpenOwnedAsync(ticket.AbsolutePath).ConfigureAwait(false);
                if (content is null || !MatchesDirectories(root, rootPath, rootIdentity,
                    directory, directoryPath, directoryIdentity)) return null;
                ct.ThrowIfCancellationRequested();
                if (OperatingSystem.IsWindows())
                {
                    if (!RenameWindows(content.SafeFileHandle, directory, originalPath)) return null;
                }
                else if (!OperatingSystem.IsLinux() || !await RenameLinuxCandidateAsync(root, directory, content,
                    ticket.RelativePath, proof.FileIdentity, proof.PlannedBytes, proof.PlannedSha256, ct)
                    .ConfigureAwait(false)) return null;
            }

            var result = new VerifiedSignatureSnapshot(root, directory, content, rootPath, rootIdentity,
                directoryPath, directoryIdentity, proof.FileIdentity, proof.PlannedBytes, proof.PlannedSha256);
            if (!await result.VerifyAsync(ct).ConfigureAwait(false)) return null;
            handedOff = true;
            return result;
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or DllNotFoundException
            or EntryPointNotFoundException or PlatformNotSupportedException)
        { return null; }
        finally
        {
            if (!handedOff)
            {
                if (content is not null) await content.DisposeAsync().ConfigureAwait(false);
                directory?.Dispose();
                root?.Dispose();
            }
        }
    }

    internal async Task<bool> TryDiscardAfterRollbackAsync()
    {
        using var cleanup = new CancellationTokenSource(TimeSpan.FromSeconds(5));
        try
        {
            if (OperatingSystem.IsWindows())
                return await VerifyAsync(cleanup.Token).ConfigureAwait(false)
                    && Content is VerifiedOriginalReadFile original && original.TryMarkForDeletion();
            if (!OperatingSystem.IsLinux() || Volatile.Read(ref _disposed) != 0 || !MatchesNamespace()) return false;

            // Stay inside the original private directory. A path that was
            // exchanged after verification cannot redirect rollback cleanup.
            var directoryFd = _directory.DangerousGetHandle().ToInt32();
            var candidateName = "rollback-" + Guid.NewGuid().ToString("N");
            if (RenameAt2(directoryFd, OriginalName, directoryFd, candidateName, RenameNoReplace) != 0) return false;
            var discarded = false;
            try
            {
                using var candidate = OpenObservation(directoryFd, candidateName);
                if (!MatchesFile(candidate) || !MatchesDirectories()
                    || !await VerifiedOriginalReadFile.MatchesAsync(Content, _fileIdentity, _size, _sha256, cleanup.Token).ConfigureAwait(false))
                    return false;
                using var current = OpenObservation(directoryFd, candidateName);
                if (!MatchesDirectories() || !MatchesFile(current)) return false;
                discarded = UnlinkAt(directoryFd, candidateName, 0) == 0;
                return discarded;
            }
            finally
            {
                // An unknown candidate, or one displaced by a new original,
                // stays preserved even when its original name cannot be restored.
                if (!discarded) RenameAt2(directoryFd, candidateName, directoryFd, OriginalName, RenameNoReplace);
            }
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or OperationCanceledException
            or DllNotFoundException or EntryPointNotFoundException or PlatformNotSupportedException)
        { return false; }
    }

    private bool MatchesNamespace()
    {
        if (!MatchesDirectories()) return false;
        using var file = OpenObservation(FullPath);
        return MatchesFile(file);
    }

    private bool MatchesDirectories()
        => MatchesDirectories(_root, _rootPath, _rootIdentity, _directory, _directoryPath, _directoryIdentity);

    private static bool MatchesDirectories(SafeFileHandle root, string rootPath, string rootIdentity,
        SafeFileHandle directory, string directoryPath, string directoryIdentity)
        => StorageStageRootIdentity.ObserveDescriptor(root) == rootIdentity
            && StorageStageRootIdentity.ObserveDescriptor(directory) == directoryIdentity
            && StorageStageRootIdentity.Observe(rootPath) == rootIdentity
            && StorageStageRootIdentity.Observe(directoryPath) == directoryIdentity;

    private bool MatchesFile(SafeFileHandle? file)
        => file is { IsInvalid: false } && StorageStageFileIdentity.Observe(file) == _fileIdentity
            && RandomAccess.GetLength(file) == _size;

    public async ValueTask DisposeAsync()
    {
        if (Interlocked.Exchange(ref _disposed, 1) != 0) return;
        try { await Content.DisposeAsync().ConfigureAwait(false); }
        finally { _directory.Dispose(); _root.Dispose(); }
    }

    private const string OriginalName = "original.pdf";
    private const string CandidateName = "candidate";
    private const uint RenameNoReplace = 1;
    private static readonly int ObservationFlags =
        LinuxStorageOpenFlags.NoFollow | LinuxStorageOpenFlags.CloseOnExec | LinuxStorageOpenFlags.NonBlocking;
    private static readonly int DirectoryFlags = LinuxStorageOpenFlags.DirectoryOnly | ObservationFlags;

    private static async Task<bool> RenameLinuxCandidateAsync(SafeFileHandle root, SafeFileHandle directory,
        FileStream content, string sourceName, string identity, long size, string sha256, CancellationToken ct)
    {
        // Retain one link: native identity deliberately rejects hard links.
        // Isolate the name in this invocation's exclusive 0700 directory and
        // prove that candidate is the original held fd BEFORE publication.
        var rootFd = root.DangerousGetHandle().ToInt32();
        var directoryFd = directory.DangerousGetHandle().ToInt32();
        if (RenameAt2(rootFd, sourceName, directoryFd, CandidateName, RenameNoReplace) != 0) return false;
        var restore = true;
        try
        {
            using var candidate = OpenObservation(directoryFd, CandidateName);
            if (candidate.IsInvalid || StorageStageFileIdentity.Observe(candidate) != identity
                || RandomAccess.GetLength(candidate) != size
                || !await VerifiedOriginalReadFile.MatchesAsync(content, identity, size, sha256, ct).ConfigureAwait(false)) return false;
            ct.ThrowIfCancellationRequested();
            if (RenameAt2(directoryFd, CandidateName, directoryFd, OriginalName, RenameNoReplace) != 0) return false;
            restore = false;
            return true;
        }
        finally
        {
            // Never overwrite a new original name. A failed restoration keeps
            // the candidate and competing file; an unknown candidate is not deleted.
            if (restore) RenameAt2(directoryFd, CandidateName, rootFd, sourceName, RenameNoReplace);
            GC.KeepAlive(root);
            GC.KeepAlive(directory);
        }
    }

    private static SafeFileHandle? OpenDirectory(string path)
    {
        SafeFileHandle? handle = null;
        if (OperatingSystem.IsWindows())
            handle = OpenWindows(WindowsStoragePath.ForNativeCall(path), 0xa7, 1 | 2, IntPtr.Zero, 3, 0x02000000 | 0x00200000, IntPtr.Zero);
        else if (OperatingSystem.IsLinux())
        {
            var fd = OpenLinux(path, DirectoryFlags);
            if (fd >= 0) handle = new SafeFileHandle(new IntPtr(fd), ownsHandle: true);
        }
        if (handle is not null && !handle.IsInvalid && StorageStageRootIdentity.ObserveDescriptor(handle) is not null) return handle;
        handle?.Dispose();
        return null;
    }

    private static SafeFileHandle OpenObservation(int directory, string name)
        => new(new IntPtr(OpenAt(directory, name, ObservationFlags)), ownsHandle: true);

    private static SafeFileHandle? OpenObservation(string path)
    {
        SafeFileHandle? handle = null;
        if (OperatingSystem.IsWindows())
            handle = OpenWindows(WindowsStoragePath.ForNativeCall(path), 0x80, 1 | 2 | 4, IntPtr.Zero, 3, 0x00200000, IntPtr.Zero);
        else if (OperatingSystem.IsLinux())
        {
            var fd = OpenLinux(path, ObservationFlags);
            if (fd >= 0) handle = new SafeFileHandle(new IntPtr(fd), ownsHandle: true);
        }
        if (handle is not null && !handle.IsInvalid) return handle;
        handle?.Dispose();
        return null;
    }

    private static bool RenameWindows(SafeFileHandle source, SafeFileHandle directory, string name)
    {
        var bytes = Encoding.Unicode.GetBytes(WindowsStoragePath.ForNativeCall(name));
        var rootOffset = Marshal.OffsetOf<RenameInfo>(nameof(RenameInfo.RootDirectory)).ToInt32();
        var lengthOffset = Marshal.OffsetOf<RenameInfo>(nameof(RenameInfo.FileNameLength)).ToInt32();
        var nameOffset = Marshal.OffsetOf<RenameInfo>(nameof(RenameInfo.FileName)).ToInt32();
        var length = checked(nameOffset + bytes.Length + 2);
        var buffer = Marshal.AllocHGlobal(length);
        try
        {
            for (var i = 0; i < length; i++) Marshal.WriteByte(buffer, i, 0); // ReplaceIfExists = false
            // SetFileInformationByHandle rejects this relative RootDirectory
            // form on Windows (ERROR_INVALID_PARAMETER). Both original directory
            // objects remain pinned without delete sharing while resolving the
            // absolute destination; the source is still this exact retained fd.
            Marshal.WriteIntPtr(buffer, rootOffset, IntPtr.Zero);
            Marshal.WriteInt32(buffer, lengthOffset, bytes.Length);
            Marshal.Copy(bytes, 0, IntPtr.Add(buffer, nameOffset), bytes.Length);
            var renamed = SetRename(source, 3, buffer, checked((uint)length));
            GC.KeepAlive(directory);
            return renamed;
        }
        finally { Marshal.FreeHGlobal(buffer); }
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct RenameInfo { public uint Flags; public IntPtr RootDirectory; public uint FileNameLength; public ushort FileName; }
    [DllImport("kernel32.dll", EntryPoint = "CreateFileW", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
    private static extern SafeFileHandle OpenWindows(string path, uint access, uint share, IntPtr security, uint creation, uint flags, IntPtr template);
    [DllImport("kernel32.dll", EntryPoint = "CreateDirectoryW", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool CreateDirectoryWindows(string path, IntPtr security);
    [DllImport("kernel32.dll", EntryPoint = "SetFileInformationByHandle", ExactSpelling = true, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool SetRename(SafeFileHandle source, int kind, IntPtr information, uint length);
    [DllImport("libc", EntryPoint = "open", ExactSpelling = true, SetLastError = true)]
    private static extern int OpenLinux([MarshalAs(UnmanagedType.LPUTF8Str)] string path, int flags);
    [DllImport("libc", EntryPoint = "openat", ExactSpelling = true, SetLastError = true)]
    private static extern int OpenAt(int directory, [MarshalAs(UnmanagedType.LPUTF8Str)] string name, int flags);
    [DllImport("libc", EntryPoint = "mkdirat", ExactSpelling = true, SetLastError = true)]
    private static extern int MkdirAt(int directory, [MarshalAs(UnmanagedType.LPUTF8Str)] string name, uint mode);
    [DllImport("libc", EntryPoint = "unlinkat", ExactSpelling = true, SetLastError = true)]
    private static extern int UnlinkAt(int directory, [MarshalAs(UnmanagedType.LPUTF8Str)] string name, int flags);
    [DllImport("libc", EntryPoint = "renameat2", ExactSpelling = true, SetLastError = true)]
    private static extern int RenameAt2(int sourceDirectory, [MarshalAs(UnmanagedType.LPUTF8Str)] string source,
        int destinationDirectory, [MarshalAs(UnmanagedType.LPUTF8Str)] string destination, uint flags);
}
