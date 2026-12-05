using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Models;

namespace PayPlanner.Api.Services.Storage;

public sealed record StorageLocalCopyFile(string Name, string Status, long? ObservedBytes = null);

public sealed record StorageLocalCopyReview(Guid ObjectId, string ReservationStatus, string Status, long ExpectedBytes,
    StorageLocalCopyFile? Destination, IReadOnlyList<StorageLocalCopyFile> TemporaryFiles, bool HasMoreTemporaryFiles);

public sealed partial class StorageStageCapacityService
{
    private const int LocalCopyReviewLimit = 8;

    public async Task<StorageLocalCopyReview?> ReviewGeneratedLocalCopiesAsync(Guid objectId, CancellationToken ct)
    {
        if (objectId == Guid.Empty) return null;
        var resource = StorageCapacityAdmission.ResourceKey("local", null);
        var rows = await db.StorageCapacityReservations.AsNoTracking()
            .Where(r => r.ObjectId == objectId && r.ResourceKey == resource && r.ProductContextJson != null
                && r.IdempotencyKey.StartsWith("write:case-document:")).Take(2).ToArrayAsync(ct);
        if (rows.Length != 1) return null;
        var row = rows[0];
        var intent = ManagedCaseDocumentUploadService.ParseIntent(row.ProductContextJson);
        if (!ManagedCaseDocumentUploadService.IsValidResumeIntent(intent) || intent!.Generation is null
            || intent.DocumentId.HasValue || row.Bytes != intent.SizeBytes
            || row.IdempotencyKey != StorageObjectService.GetCapacityReservationKey($"case-document:{intent.CaseId}:{intent.ActorId}:{intent.UploadKey:N}")
            || row.LocalLocator != StorageObjectService.GetInitialLocalLocator("case-document", objectId, intent.FileName))
            return null;

        var root = LocalStoragePaths.ResolveRoot(environment, configuration);
        var path = Path.Combine(root, row.LocalLocator.Replace('/', Path.DirectorySeparatorChar));
        if (Path.GetRelativePath(root, path).Replace('\\', '/') != row.LocalLocator
            || row.LocalLocator.Contains('\\') || row.LocalLocator.Any(char.IsControl)) return null;

        StorageLocalCopyReview Empty(string status) => new(objectId, row.Status, status, row.Bytes, null, [], false);
        var volume = LocalStorageCapacityProbe.Observe(root, resource, 0);
        if (volume.AvailableBytes is null || volume.GroupId != row.GroupId) return Empty("volumeUnavailable");
        var directory = Path.GetDirectoryName(path)!;
        var name = Path.GetFileName(path);
        var prefix = LocalStorageProvider.TemporaryFilePrefix(name);
        var legacyPrefix = "." + name + ".";
        var rootIdentity = StorageStageRootIdentity.Observe(root);
        var directoryIdentity = StorageStageRootIdentity.Observe(directory);
        if (rootIdentity is null) return Empty("directoryUnavailable");
        if (directoryIdentity is null)
            return Empty(Directory.Exists(directory) ? "directoryUnavailable" : "directoryNotObserved");
        try
        {
            // Results are observations. Old writes did not persist the identity of their temporary file.
            var paths = Directory.EnumerateFileSystemEntries(directory).Take(257).ToArray();
            var candidates = paths.Take(256).Where(entry =>
            {
                var fileName = Path.GetFileName(entry);
                return IsNamedTemporaryCopy(fileName, prefix) || IsNamedTemporaryCopy(fileName, legacyPrefix);
            })
                .OrderBy(entry => entry, StringComparer.Ordinal).Take(LocalCopyReviewLimit + 1).ToArray();
            var destination = await VerifiedOriginalReadFile.InspectCopyAsync(path, row.Bytes, intent.Sha256, ct);
            var temporary = new List<StorageLocalCopyFile>(Math.Min(candidates.Length, LocalCopyReviewLimit));
            foreach (var candidate in candidates.Take(LocalCopyReviewLimit))
            {
                ct.ThrowIfCancellationRequested();
                temporary.Add(await VerifiedOriginalReadFile.InspectCopyAsync(candidate, row.Bytes, intent.Sha256, ct));
            }
            if (StorageStageRootIdentity.Observe(root) != rootIdentity || StorageStageRootIdentity.Observe(directory) != directoryIdentity
                || !await ConfirmStageSnapshotAsync(row, ct)) return Empty("changedDuringReview");
            return new(objectId, row.Status, "observed", row.Bytes, destination, temporary,
                paths.Length > 256 || candidates.Length > LocalCopyReviewLimit);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        { return Empty("directoryUnavailable"); }
    }

    private static bool IsNamedTemporaryCopy(string name, string prefix)
        => name.Length == prefix.Length + 36
            && name.StartsWith(prefix, OperatingSystem.IsWindows() ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal)
            && name.EndsWith(".tmp", StringComparison.Ordinal)
            && Guid.TryParseExact(name.AsSpan(prefix.Length, 32), "N", out var suffix) && suffix != Guid.Empty;
}
