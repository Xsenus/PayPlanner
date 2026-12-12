using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Models;

namespace PayPlanner.Api.Services.Storage;

public sealed record StorageGeneratedCaseStageRecoveryReport(int Inspected, int Eligible, int Removed,
    bool HasMore, IReadOnlyList<StorageStageRecoveryItem> Items)
{
    public string? NextAfterKey { get; init; }
}

public sealed partial class StorageStageCapacityService
{
    internal const string GeneratedCaseStageDirectory = ".generated-case-staging-v1";
    private const string GeneratedCaseStagePrefix = GeneratedCaseStageDirectory + "/";

    private static bool IsGeneratedCaseStage(string resource, string locator)
        => resource == StorageCapacityAdmission.ResourceKey("local", null)
            && locator.StartsWith(GeneratedCaseStagePrefix, StringComparison.Ordinal)
            && locator.Length == GeneratedCaseStagePrefix.Length + 36
            && locator.EndsWith(".tmp", StringComparison.Ordinal)
            && Guid.TryParseExact(locator.AsSpan(GeneratedCaseStagePrefix.Length, 32), "N", out var fileId)
            && fileId != Guid.Empty;

    public async Task<StorageGeneratedCaseStageRecoveryReport> ReconcileAbandonedGeneratedCaseStagesAsync(
        bool apply, int limit, TimeSpan minimumAge, CancellationToken ct, string? afterKey = null)
    {
        if (limit is < 1 or > 200 || minimumAge < TimeSpan.FromMinutes(10))
            throw new ArgumentOutOfRangeException(nameof(limit), "Generated case stage recovery requires 1–200 rows and at least ten minutes of age.");
        if (afterKey is not null && (!IsStageKey(afterKey) || !afterKey.StartsWith(FencedStagePrefix, StringComparison.Ordinal)))
            throw new ArgumentException("Generated case stage recovery cursor is invalid.", nameof(afterKey));
        if (db.ChangeTracker.HasChanges() || db.Database.CurrentTransaction is not null
            || System.Transactions.Transaction.Current is not null)
            throw new InvalidOperationException("Generated case stage recovery requires a clean database unit of work.");

        var cutoff = DateTime.UtcNow - minimumAge;
        var resource = StorageCapacityAdmission.ResourceKey("local", null);
        var query = db.StorageCapacityReservations.AsNoTracking().Where(row =>
            row.ResourceKey == resource && row.UpdatedAt <= cutoff
            && ((row.Status == StorageCapacityReservationStatuses.Released && row.ReleasedAt <= cutoff)
                || (row.Status == StorageCapacityReservationStatuses.Pending && row.ReleasedAt == null))
            && row.LocalLocator.StartsWith(GeneratedCaseStagePrefix) && row.IdempotencyKey.StartsWith(FencedStagePrefix)
            && !row.StageWriterAdmissionPending && row.StageFileReceiptJson != null);
        if (afterKey is not null) query = query.Where(row => string.Compare(row.IdempotencyKey, afterKey) > 0);
        var rows = await query.OrderBy(row => row.IdempotencyKey).Take(limit + 1).ToArrayAsync(ct);
        var items = new List<StorageStageRecoveryItem>(Math.Min(rows.Length, limit));
        var eligible = 0;
        var removed = 0;
        foreach (var row in rows.Take(limit))
        {
            ct.ThrowIfCancellationRequested();
            var status = await ReconcileAbandonedGeneratedCaseStageAsync(row, apply, ct);
            if (status is "eligibleAbandonedGeneratedStage" or "abandonedGeneratedStageRemoved" or "abandonedGeneratedStageRetained"
                or "eligibleMissingGeneratedStage" or "releasedMissingGeneratedStage")
                eligible++;
            if (status == "abandonedGeneratedStageRemoved") removed++;
            items.Add(ToRecoveryItem(row, status));
        }
        return new(items.Count, eligible, removed, rows.Length > limit, items)
        {
            NextAfterKey = rows.Length > limit ? rows[limit - 1].IdempotencyKey : null
        };
    }

    private async Task<string> ReconcileAbandonedGeneratedCaseStageAsync(StorageCapacityReservation row, bool apply, CancellationToken ct)
    {
        if (!IsStageKey(row.IdempotencyKey) || !IsGeneratedCaseStage(row.ResourceKey, row.LocalLocator)
            || row.ProductContextJson is not null || row.SignatureSnapshotAttemptHash is not null
            || string.IsNullOrEmpty(row.StageWriterMarkerIdentity)
            || row.Bytes is <= 0 or > ManagedCaseDocumentUploadService.MaxSize
            || !TryResolvePendingPath(row, out var path, out var root)
            || !StorageStageFileReceipt.TryParse(row.StageFileReceiptJson, out var file) || file is null
            || file.ObjectId != row.ObjectId || file.AdmissionBindingHash != row.BindingHash
            || file.UpperBound != row.Bytes)
            return "invalidAuthority";

        var volume = LocalStorageCapacityProbe.Observe(root, row.ResourceKey, 0);
        if (volume.GroupId != row.GroupId || volume.AvailableBytes is null) return "changedVolume";
        var ticket = new StorageStageCapacityTicket(row.IdempotencyKey, row.BindingHash, row.ResourceKey,
            row.GroupId, row.LocalLocator, path, row.Bytes, row.ObjectId)
        { WriterMarkerIdentity = row.StageWriterMarkerIdentity, RootIdentity = row.StageRootIdentity };
        try
        {
            await using var fence = await StorageStageWriterFence.OpenForRecoveryAsync(root, ticket, ct);
            var pending = row.Status == StorageCapacityReservationStatuses.Pending;
            var hasOriginal = HasTemporaryStageCandidate(path);
            var (moved, ambiguous) = FindMovedGeneratedStage(path);
            if (ambiguous || (hasOriginal && moved is not null)) return "unavailableGeneratedStage";
            if (!hasOriginal && moved is null)
            {
                if (!pending) return "stageAlreadyAbsent";
                if (!await ConfirmStageSnapshotAsync(row, ct)) return "changedAuthority";
                if (!apply) return "eligibleMissingGeneratedStage";
                if (!TryResolvePendingPath(row, out _, out _) || HasGeneratedStageArtifact(path)) return "changedAuthority";
                await ReleaseGeneratedStageAsync();
                return "releasedMissingGeneratedStage";
            }

            if (!pending && file.PlannedBytes != row.Bytes) return "unconfirmedGeneratedStageBytes";
            var candidate = moved ?? path;
            var attributes = File.GetAttributes(candidate);
            if ((attributes & (FileAttributes.Directory | FileAttributes.ReparsePoint)) != 0)
                return "unavailableGeneratedStage";
            var observedBytes = new FileInfo(candidate).Length;
            string sha256;
            if (observedBytes == file.PlannedBytes) sha256 = file.PlannedSha256;
            else if (pending && observedBytes == file.PreviousBytes) sha256 = file.PreviousSha256;
            else return "unconfirmedGeneratedStageBytes";

            await using (var content = await VerifiedOriginalReadFile.OpenVerifiedAsync(candidate, file.FileIdentity,
                observedBytes, sha256, () => { }, ct, deleteOnDispose: false))
            {
                if (content is null) return "unavailableGeneratedStage";
            }

            if (!await ConfirmStageSnapshotAsync(row, ct)) return "changedAuthority";
            if (!apply) return "eligibleAbandonedGeneratedStage";
            ct.ThrowIfCancellationRequested();
            if (!TryResolvePendingPath(row, out _, out _)) return "changedAuthority";
            var removed = moved is null
                ? await VerifiedOriginalReadFile.TryDeleteAsync(path, file.FileIdentity, observedBytes, sha256)
                : !HasTemporaryStageCandidate(path) && await VerifiedOriginalReadFile.TryDeleteMovedCandidateAsync(
                    moved, file.FileIdentity, observedBytes, sha256, ct);
            if (!removed || HasGeneratedStageArtifact(path))
                return "abandonedGeneratedStageRetained";

            // Keep the debt until the file is gone. If this update is
            // interrupted, the next apply can release the missing stage.
            if (pending) await ReleaseGeneratedStageAsync();
            return "abandonedGeneratedStageRemoved";

            async Task ReleaseGeneratedStageAsync()
            {
                await MarkReleasedAsync(ticket, ct, new(row.StageFileReceiptJson, null, false));
                await fence.RetireAndConfirmAbsenceAsync();
            }
        }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
        {
            return "writerNotProvenStopped";
        }
        catch (InvalidOperationException)
        {
            return "changedAuthority";
        }
    }

    private static bool HasGeneratedStageArtifact(string path)
    {
        if (HasTemporaryStageCandidate(path)) return true;
        var (candidate, ambiguous) = FindMovedGeneratedStage(path);
        return candidate is not null || ambiguous;
    }

    private static (string? Candidate, bool Ambiguous) FindMovedGeneratedStage(string path)
    {
        if (!OperatingSystem.IsLinux()) return (null, false);
        var prefix = Path.GetFileName(path) + VerifiedOriginalReadFile.DeletionDirectorySuffix;
        var parent = Path.GetDirectoryName(path)!;
        var locations = Directory.EnumerateFileSystemEntries(parent, prefix + "*").Take(9).ToArray();
        if (locations.Length > 8) return (null, true);
        string? candidate = null;
        foreach (var location in locations)
        {
            var name = Path.GetFileName(location);
            if (!name.StartsWith(prefix, StringComparison.Ordinal)
                || !Guid.TryParseExact(name.AsSpan(prefix.Length), "N", out _)) continue;
            var attributes = File.GetAttributes(location);
            if ((attributes & (FileAttributes.Directory | FileAttributes.ReparsePoint)) != FileAttributes.Directory
                || (File.GetUnixFileMode(location) & ~(UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute)) != 0)
                return (null, true);
            var occupants = Directory.EnumerateFileSystemEntries(location).Take(2).ToArray();
            if (occupants.Length == 0) continue;
            var expected = Path.Combine(location, VerifiedOriginalReadFile.DeletionCandidateName);
            if (candidate is not null || occupants.Length != 1 || occupants[0] != expected) return (null, true);
            candidate = expected;
        }
        return (candidate, false);
    }
}
