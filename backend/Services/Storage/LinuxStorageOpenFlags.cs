using System.Runtime.InteropServices;

namespace PayPlanner.Api.Services.Storage;

internal static class LinuxStorageOpenFlags
{
    // Linux arm64 uses the AArch32 ABI values for O_DIRECTORY and O_NOFOLLOW.
    internal static readonly int DirectoryOnly = RuntimeInformation.ProcessArchitecture == Architecture.Arm64 ? 0x4000 : 0x10000;
    internal static readonly int NoFollow = RuntimeInformation.ProcessArchitecture == Architecture.Arm64 ? 0x8000 : 0x20000;
    internal const int CloseOnExec = 0x80000;
    internal const int NonBlocking = 0x800;
}
