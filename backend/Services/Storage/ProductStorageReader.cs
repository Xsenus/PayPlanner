using System.Globalization;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;

namespace PayPlanner.Api.Services.Storage;

public enum ProductStorageReadStatus { Legacy, Available, Unavailable, Deleted }

public sealed record ProductStorageReadResult(ProductStorageReadStatus Status, StorageObjectReadResult? File = null);

// Call only after authorizing the original product row. Catalog ids do not grant access.
public interface IProductStorageReader
{
    Task<ProductStorageReadResult> OpenReadAsync(string source, long fileId, string logicalName,
        string contentType, CancellationToken cancellationToken);

    Task<ProductStorageReadResult> OpenVerifiedS3ReadAsync(ClientCaseDocument document, CancellationToken ct)
        => Task.FromResult(new ProductStorageReadResult(ProductStorageReadStatus.Unavailable));

    Task<IReadOnlyDictionary<int, DateTime>> GetVerifiedS3CopiesAsync(
        IReadOnlyCollection<ClientCaseDocument> documents, CancellationToken ct)
        => Task.FromResult<IReadOnlyDictionary<int, DateTime>>(new Dictionary<int, DateTime>());
}

public sealed class ProductStorageReader(
    PaymentContext db,
    IStorageObjectService storage,
    IOptionsMonitor<StorageOrchestrationOptions> options) : IProductStorageReader
{
    public async Task<IReadOnlyDictionary<int, DateTime>> GetVerifiedS3CopiesAsync(
        IReadOnlyCollection<ClientCaseDocument> documents, CancellationToken ct)
    {
        const string source = LegacyStorageSources.CaseDocuments;
        var dataClass = LegacyStorageSources.GetDataClass(source);
        var result = new Dictionary<int, DateTime>();
        var settings = options.CurrentValue;
        if (!settings.Enabled || !settings.ProductReadEnabledClasses.Contains(dataClass, StringComparer.Ordinal))
            return result;

        foreach (var batch in documents.Chunk(200))
        {
            var documentIds = batch.Select(document => (long)document.Id).ToArray();
            var bindings = await db.StorageProductBindings.AsNoTracking()
                .Where(binding => binding.Source == source && documentIds.Contains(binding.SourceId))
                .ToDictionaryAsync(binding => binding.SourceId, binding => new { binding.StorageObjectId, binding.Version }, ct);
            var expectedIds = batch.ToDictionary(document => document.Id, document =>
                bindings.GetValueOrDefault(document.Id)?.StorageObjectId ?? LegacyStorageSources.GetObjectId(source, document.Id));
            var objectIds = expectedIds.Values.Distinct().ToArray();
            var copies = await db.StorageReplicas.AsNoTracking()
                .Where(replica => objectIds.Contains(replica.StorageObjectGeneration.StorageObjectId)
                    && replica.ProviderKey == "s3" && replica.Status == StorageReplicaStatuses.Available
                    && replica.LastVerifiedAt.HasValue
                    && replica.SizeBytes == replica.StorageObjectGeneration.SizeBytes
                    && replica.SizeBytes >= 0
                    && replica.Sha256 == replica.StorageObjectGeneration.Sha256
                    && replica.StorageObjectGeneration.Sha256.Length == 64
                    && replica.StorageObjectGeneration.Generation == replica.StorageObjectGeneration.StorageObject.CurrentGeneration
                    && !replica.StorageObjectGeneration.StorageObject.IsDeleted
                    && !replica.StorageObjectGeneration.StorageObject.Tombstones.Any()
                    && replica.StorageObjectGeneration.StorageObject.DataClass == dataClass
                    && replica.StorageObjectGeneration.StorageObject.OwnerType == dataClass)
                .Select(replica => new
                {
                    replica.StorageObjectGeneration.StorageObjectId,
                    replica.StorageObjectGeneration.StorageObject.OwnerId,
                    replica.StorageObjectGeneration.StorageObject.LogicalName,
                    replica.StorageObjectGeneration.StorageObject.ContentType,
                    replica.SizeBytes,
                    replica.StorageObjectGeneration.Sha256,
                    replica.Locator,
                    VerifiedAt = replica.LastVerifiedAt!.Value,
                }).ToListAsync(ct);
            var copiesByObject = copies.Where(copy => copy.Sha256.All(Uri.IsHexDigit) && !string.IsNullOrWhiteSpace(copy.Locator))
                .ToLookup(copy => copy.StorageObjectId);
            if (copiesByObject.Count == 0) continue;
            var currentBindings = await db.StorageProductBindings.AsNoTracking()
                .Where(binding => binding.Source == source && documentIds.Contains(binding.SourceId))
                .ToDictionaryAsync(binding => binding.SourceId, binding => new { binding.StorageObjectId, binding.Version }, ct);
            foreach (var document in batch)
            {
                if (!Equals(bindings.GetValueOrDefault(document.Id), currentBindings.GetValueOrDefault(document.Id))) continue;
                var ownerId = document.Id.ToString(CultureInfo.InvariantCulture);
                var fileName = Path.GetFileName(document.OriginalFileName);
                var contentType = string.IsNullOrWhiteSpace(document.ContentType) ? "application/octet-stream" : document.ContentType;
                var verifiedAt = copiesByObject[expectedIds[document.Id]]
                    .Where(copy => copy.OwnerId == ownerId && copy.LogicalName == fileName
                        && copy.ContentType == contentType && copy.SizeBytes == document.SizeBytes)
                    .Max(copy => (DateTime?)copy.VerifiedAt);
                if (verifiedAt.HasValue) result[document.Id] = CalendarTimeZoneHelper.NormalizeUtcInstant(verifiedAt.Value);
            }
        }
        return result;
    }

    public Task<ProductStorageReadResult> OpenReadAsync(string source, long fileId, string logicalName,
        string contentType, CancellationToken cancellationToken)
        => OpenProductReadAsync(source, fileId, logicalName, contentType, null, cancellationToken);

    public Task<ProductStorageReadResult> OpenVerifiedS3ReadAsync(ClientCaseDocument document, CancellationToken ct)
        => OpenProductReadAsync(LegacyStorageSources.CaseDocuments, document.Id, document.OriginalFileName,
            document.ContentType, document.SizeBytes, ct);

    private async Task<ProductStorageReadResult> OpenProductReadAsync(string source, long fileId, string logicalName,
        string contentType, long? expectedS3Size, CancellationToken cancellationToken)
    {
        var dataClass = LegacyStorageSources.GetDataClass(source);
        if (fileId <= 0)
            throw new ArgumentException("Unknown storage source or invalid file id.");
        var settings = options.CurrentValue;
        if (!settings.Enabled || !settings.ProductReadEnabledClasses.Contains(dataClass, StringComparer.Ordinal))
            return new(ProductStorageReadStatus.Legacy);

        var binding = await db.StorageProductBindings.AsNoTracking()
            .Where(item => item.Source == source && item.SourceId == fileId)
            .Select(item => new { item.StorageObjectId, item.Version }).SingleOrDefaultAsync(cancellationToken);
        var boundObjectId = binding?.StorageObjectId;
        var objectId = boundObjectId ?? LegacyStorageSources.GetObjectId(source, fileId);
        var entry = await db.StorageObjects.AsNoTracking().Where(item => item.Id == objectId)
            .Select(item => new { item.DataClass, item.OwnerType, item.OwnerId, item.LogicalName, item.ContentType, item.IsDeleted, item.Version })
            .SingleOrDefaultAsync(cancellationToken);
        // Unregistered legacy rows keep their old resolver. A registered row must never bypass verification.
        if (entry is null) return new(boundObjectId.HasValue ? ProductStorageReadStatus.Unavailable : ProductStorageReadStatus.Legacy);
        if (entry.IsDeleted) return new(ProductStorageReadStatus.Deleted);
        var expectedName = Path.GetFileName(logicalName);
        var expectedContentType = string.IsNullOrWhiteSpace(contentType) ? "application/octet-stream" : contentType;
        var expectedOwnerId = fileId.ToString(CultureInfo.InvariantCulture);
        if (entry.DataClass != dataClass || entry.OwnerType != dataClass
            || entry.OwnerId != expectedOwnerId
            || entry.LogicalName != expectedName || entry.ContentType != expectedContentType)
            return new(ProductStorageReadStatus.Unavailable);

        var file = expectedS3Size.HasValue
            ? await storage.OpenVerifiedS3ReadAsync(objectId, cancellationToken)
            : await storage.OpenReadAsync(objectId, cancellationToken);
        if (file is null) return new(ProductStorageReadStatus.Unavailable);
        var handedOff = false;
        try
        {
            if (file.ObjectId != objectId || file.LogicalName != expectedName || file.ContentType != expectedContentType)
                return new(ProductStorageReadStatus.Unavailable);
            if (expectedS3Size.HasValue && (file.ProviderKey != "s3" || file.SizeBytes != expectedS3Size.Value))
                return new(ProductStorageReadStatus.Unavailable);

            // Reading may take long enough for a product replacement or catalog change.
            // Revalidate the current pointer and identity together, without trusting tracked rows.
            var current = db.StorageObjects.AsNoTracking().Where(item => item.Id == objectId
                && !item.IsDeleted && item.Version == entry.Version && item.CurrentGeneration == file.Generation
                && item.DataClass == dataClass && item.OwnerType == dataClass && item.OwnerId == expectedOwnerId
                && item.LogicalName == expectedName && item.ContentType == expectedContentType
                && !db.StorageTombstones.Any(tombstone => tombstone.StorageObjectId == objectId));
            if (binding is null)
                current = current.Where(item => !db.StorageProductBindings.Any(pointer => pointer.Source == source && pointer.SourceId == fileId));
            else
            {
                var expectedBindingVersion = binding.Version;
                current = current.Where(item => db.StorageProductBindings.Any(pointer => pointer.Source == source
                    && pointer.SourceId == fileId && pointer.StorageObjectId == objectId && pointer.Version == expectedBindingVersion));
            }
            if (!await current.AnyAsync(cancellationToken))
                return new(ProductStorageReadStatus.Unavailable);
            handedOff = true;
            return new(ProductStorageReadStatus.Available, file);
        }
        finally
        {
            if (!handedOff) await file.DisposeAsync();
        }
    }
}
