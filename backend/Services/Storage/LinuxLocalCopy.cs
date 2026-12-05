using System.ComponentModel;
using System.Globalization;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

namespace PayPlanner.Api.Services.Storage;

// The filesystem reclaims an unpublished inode when the last descriptor closes,
// including when the worker process stops before the file has a name.
internal sealed class LinuxLocalCopy(SafeFileHandle directory, string directoryPath, string directoryIdentity,
    FileStream output) : IAsyncDisposable
{
    // Linux arm64 uses the AArch32 ABI values for these two flags.
    private static readonly int OpenDirectory = RuntimeInformation.ProcessArchitecture == Architecture.Arm64 ? 0x4000 : 0x10000;
    private static readonly int NoFollow = RuntimeInformation.ProcessArchitecture == Architecture.Arm64 ? 0x8000 : 0x20000;
    private const int CloseOnExec = 0x80000;
    private const int AnonymousFile = 0x400000;
    private const int ReadWrite = 2;
    private const int Exclusive = 0x80;
    private const int PrivateMode = 0x180; // 0600
    private const int KeepSize = 1;
    private const int AtCurrentDirectory = -100;
    private const int FollowSourceLink = 0x400;
    private const int AlreadyExists = 17;

    internal FileStream Output => output;

    internal static FileStream? TryOpenPrivateSpool(string directoryPath)
    {
        if (!SupportsAnonymousFiles()) return null;
        using var directory = new SafeFileHandle((IntPtr)Open(directoryPath, OpenDirectory | CloseOnExec), ownsHandle: true);
        // With O_TMPFILE, O_EXCL prevents giving this inode a name later.
        var file = TryOpenAnonymousFile(directory, Exclusive, PrivateMode);
        if (file is null) return null;
        try { return new FileStream(file, FileAccess.ReadWrite, 81920, isAsync: false); }
        catch { file.Dispose(); throw; }
    }

    internal static LinuxLocalCopy? TryOpen(string directoryPath, long expectedBytes)
    {
        if (!SupportsAnonymousFiles() || !Directory.Exists("/proc/self/fd")) return null;

        var directory = new SafeFileHandle((IntPtr)Open(directoryPath, OpenDirectory | NoFollow | CloseOnExec), ownsHandle: true);
        SafeFileHandle? file = null;
        var handedOff = false;
        try
        {
            var identity = StorageStageRootIdentity.ObserveDescriptor(directory);
            if (identity is null || StorageStageRootIdentity.Observe(directoryPath) != identity) return null;
            file = TryOpenAnonymousFile(directory, 0, 0x1b6); // 0666, subject to umask
            if (file is null) return null;
            if (expectedBytes > 0 && Allocate(file, KeepSize, 0, expectedBytes) != 0)
            {
                var error = Marshal.GetLastPInvokeError();
                // Match FileStream preallocation: unsupported filesystems may write without a reservation.
                if (error is not (22 or 38 or 95)) throw Failure("Could not preallocate the unpublished local copy", error);
            }
            var result = new LinuxLocalCopy(directory, directoryPath, identity,
                new FileStream(file, FileAccess.ReadWrite, 81920, isAsync: false));
            handedOff = true;
            return result;
        }
        finally
        {
            if (!handedOff)
            {
                file?.Dispose();
                directory.Dispose();
            }
        }
    }

    private static bool SupportsAnonymousFiles()
        => OperatingSystem.IsLinux() && RuntimeInformation.ProcessArchitecture is Architecture.X64 or Architecture.Arm64;

    private static SafeFileHandle? TryOpenAnonymousFile(SafeFileHandle directory, int additionalFlags, uint mode)
    {
        if (directory.IsInvalid)
            throw Failure("Could not open the temporary file directory", Marshal.GetLastPInvokeError());
        var descriptor = OpenAt(directory, ".", AnonymousFile | OpenDirectory | ReadWrite | CloseOnExec | additionalFlags, mode);
        if (descriptor >= 0) return new SafeFileHandle((IntPtr)descriptor, ownsHandle: true);
        var error = Marshal.GetLastPInvokeError();
        if (error is 21 or 22 or 38 or 95) return null; // filesystem or kernel does not implement O_TMPFILE
        throw Failure("Could not create an unnamed temporary file", error);
    }

    internal bool? TryPublish(string fileName)
    {
        if (StorageStageRootIdentity.Observe(directoryPath) != directoryIdentity)
            throw new IOException("The local copy destination directory changed before publication.");
        // AT_EMPTY_PATH needs a capability ordinary application users do not have.
        // Following our own descriptor via procfs links the same inode without that capability.
        var source = "/proc/self/fd/" + output.SafeFileHandle.DangerousGetHandle().ToInt64().ToString(CultureInfo.InvariantCulture);
        var result = LinkAt(AtCurrentDirectory, source, directory, fileName, FollowSourceLink);
        var error = Marshal.GetLastPInvokeError();
        GC.KeepAlive(output);
        if (result == 0) return true;
        if (error == AlreadyExists) return false;
        if (error is 2 or 38 or 95) return null; // procfs or linking is unavailable
        throw Failure("Could not publish the local copy", error);
    }

    public async ValueTask DisposeAsync()
    {
        try { await output.DisposeAsync().ConfigureAwait(false); }
        finally { directory.Dispose(); }
    }

    private static IOException Failure(string message, int error) => new(message, new Win32Exception(error));

    [DllImport("libc", EntryPoint = "open", ExactSpelling = true, SetLastError = true)]
    private static extern int Open([MarshalAs(UnmanagedType.LPUTF8Str)] string path, int flags);

    [DllImport("libc", EntryPoint = "openat", ExactSpelling = true, SetLastError = true)]
    private static extern int OpenAt(SafeFileHandle directory, [MarshalAs(UnmanagedType.LPUTF8Str)] string path, int flags, uint mode);

    [DllImport("libc", EntryPoint = "fallocate", ExactSpelling = true, SetLastError = true)]
    private static extern int Allocate(SafeFileHandle file, int mode, long offset, long length);

    [DllImport("libc", EntryPoint = "linkat", ExactSpelling = true, SetLastError = true)]
    private static extern int LinkAt(int sourceDirectory, [MarshalAs(UnmanagedType.LPUTF8Str)] string source,
        SafeFileHandle destinationDirectory, [MarshalAs(UnmanagedType.LPUTF8Str)] string destination, int flags);
}
