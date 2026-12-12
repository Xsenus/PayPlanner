using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Models;

namespace PayPlanner.Api.Services.Storage;

public sealed record StorageSignatureStageRecoveryReport(int Inspected, int Eligible, int Removed,
    bool HasMore, IReadOnlyList<StorageStageRecoveryItem> Items)
{
    public string? NextAfterKey { get; init; }
}

public sealed partial class StorageStageCapacityService
{
    private static bool IsSignatureTemporaryLocator(string locator)
        => locator.Length == 37 && locator[0] == '.' && locator.EndsWith(".tmp", StringComparison.Ordinal)
            && Guid.TryParseExact(locator.AsSpan(1, 32), "N", out _);

    private static bool IsUnregisteredSignatureTemporaryStage(StorageCapacityReservation row)
        => row.SignatureSnapshotAttemptHash is null
            && IsSignatureTemporaryStage(row.IdempotencyKey, row.ResourceKey, row.LocalLocator);

    private static bool IsSignatureTemporaryStage(string key, string resourceKey, string locator)
        => resourceKey == StorageCapacityAdmission.ResourceKey("legacy-local", "esign-current")
            && IsSignatureTemporaryLocator(locator)
            && key == BuildFencedStageKey("esign-pdf:" + locator, "legacy-local", "esign-current", locator);

    public async Task<StorageSignatureStageRecoveryReport> ReconcileAbandonedSignaturePdfStagesAsync(
        bool apply, int limit, TimeSpan minimumAge, CancellationToken ct, string? afterKey = null)
    {
        if (limit is < 1 or > 200 || minimumAge < TimeSpan.FromMinutes(10))
            throw new ArgumentOutOfRangeException(nameof(limit), "Signature PDF recovery requires 1–200 rows and at least ten minutes of age.");
        if (afterKey is not null && (!IsStageKey(afterKey) || !afterKey.StartsWith(FencedStagePrefix, StringComparison.Ordinal)))
            throw new ArgumentException("Signature PDF recovery cursor is invalid.", nameof(afterKey));
        if (db.ChangeTracker.HasChanges() || db.Database.CurrentTransaction is not null
            || System.Transactions.Transaction.Current is not null)
            throw new InvalidOperationException("Signature PDF recovery requires a clean database unit of work.");

        var resource = StorageCapacityAdmission.ResourceKey("legacy-local", "esign-current");
        var cutoff = DateTime.UtcNow - minimumAge;
        var query = db.StorageCapacityReservations.AsNoTracking().Where(row =>
            row.ResourceKey == resource && row.Status == StorageCapacityReservationStatuses.Released
            && row.ReleasedAt <= cutoff && row.UpdatedAt <= cutoff
            && row.IdempotencyKey.StartsWith(FencedStagePrefix) && row.LocalLocator.EndsWith(".tmp")
            && row.SignatureSnapshotAttemptHash == null);
        if (afterKey is not null) query = query.Where(row => string.Compare(row.IdempotencyKey, afterKey) > 0);
        var rows = await query.OrderBy(row => row.IdempotencyKey).Take(limit + 1).ToArrayAsync(ct);
        var items = new List<StorageStageRecoveryItem>(Math.Min(rows.Length, limit));
        var eligible = 0;
        var removed = 0;
        foreach (var row in rows.Take(limit))
        {
            ct.ThrowIfCancellationRequested();
            var status = await ReconcileAbandonedSignaturePdfStageAsync(row, apply, ct);
            if (status is "eligibleAbandonedSignaturePdf" or "abandonedSignaturePdfRemoved" or "abandonedSignaturePdfRetained")
                eligible++;
            if (status == "abandonedSignaturePdfRemoved") removed++;
            items.Add(ToRecoveryItem(row, status));
        }
        return new(items.Count, eligible, removed, rows.Length > limit, items)
        {
            NextAfterKey = rows.Length > limit ? rows[limit - 1].IdempotencyKey : null
        };
    }

    private async Task<string> ReconcileAbandonedSignaturePdfStageAsync(StorageCapacityReservation row, bool apply, CancellationToken ct)
    {
        if (!IsStageKey(row.IdempotencyKey) || !IsUnregisteredSignatureTemporaryStage(row)
            || row.StageWriterAdmissionPending || string.IsNullOrEmpty(row.StageWriterMarkerIdentity)
            || !TryResolvePendingPath(row, out var path, out var root)
            || !TryReadPhysicalSizeReceipt(row, out var size) || size is not { Version: 1 }
            || !StorageStageFileReceipt.TryParse(row.StageFileReceiptJson, out var file) || file is null
            || file.AdmissionBindingHash != size.InitialBindingHash || file.UpperBound != size.UpperBound
            || file.ObjectId != row.ObjectId || file.PlannedBytes != size.ActualBytes)
            return "invalidAuthority";

        var volume = LocalStorageCapacityProbe.Observe(root, row.ResourceKey, 0);
        if (volume.GroupId != row.GroupId || volume.AvailableBytes is null) return "changedVolume";
        var ticket = new StorageStageCapacityTicket(row.IdempotencyKey, row.BindingHash, row.ResourceKey,
            row.GroupId, row.LocalLocator, path, row.Bytes, row.ObjectId)
        { WriterMarkerIdentity = row.StageWriterMarkerIdentity, RootIdentity = row.StageRootIdentity };
        try
        {
            await using var fence = await StorageStageWriterFence.OpenForRecoveryAsync(root, ticket, ct);
            await using (var content = await VerifiedOriginalReadFile.OpenVerifiedAsync(path, file.FileIdentity,
                file.PlannedBytes, file.PlannedSha256, () => { }, ct, deleteOnDispose: false))
            {
                if (content is null) return "unavailableSignaturePdf";
            }

            if (!await SignatureStage(db, ticket, file.Serialize()).AsNoTracking().AnyAsync(current =>
                    current.ProductContextJson == row.ProductContextJson && current.SignatureSnapshotAttemptHash == null
                    && current.UpdatedAt == row.UpdatedAt && current.ReleasedAt == row.ReleasedAt
                    && !db.ElectronicSignatureEnvelopes.Any(envelope => envelope.PublicId == row.ObjectId), ct))
                return "changedAuthority";
            if (!apply) return "eligibleAbandonedSignaturePdf";
            ct.ThrowIfCancellationRequested();
            return StorageStageRootIdentity.Observe(root) == ticket.RootIdentity
                && await VerifiedOriginalReadFile.TryDeleteAsync(path, file.FileIdentity, file.PlannedBytes, file.PlannedSha256)
                ? "abandonedSignaturePdfRemoved" : "abandonedSignaturePdfRetained";
        }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
        {
            return "writerNotProvenStopped";
        }
    }
}
