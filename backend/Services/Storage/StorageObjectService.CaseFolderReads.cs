using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Models;

namespace PayPlanner.Api.Services.Storage;

public sealed partial class StorageObjectService
{
    internal async Task<StorageObjectReadResult?> OpenVerifiedCaseFolderReadAsync(Guid objectId, long objectVersion,
        int caseId, int documentId, string name, string contentType, CancellationToken ct)
    {
        bool CanReadYandex()
        {
            var policy = policies.Evaluate("case-document");
            return policy.RoutingEnabled && policy.IsValid && policy.ReadProviders.Contains("yandex-disk", StringComparer.OrdinalIgnoreCase)
                && options.CurrentValue.ProductReadEnabledClasses.Contains("case-document", StringComparer.Ordinal)
                && providerHealth?.CanAttempt("yandex-disk") != false;
        }

        if (!CanReadYandex() || !providers.TryGet("yandex-disk", out var provider) || provider is not YandexDiskStorageProvider yandex)
            return null;
        var generations = db.StorageObjectGenerations.AsNoTracking().Where(g => g.StorageObjectId == objectId
            && g.Generation == g.StorageObject.CurrentGeneration && g.StorageObject.Version == objectVersion
            && !g.StorageObject.IsDeleted && !db.StorageTombstones.Any(t => t.StorageObjectId == objectId));
        var generation = await generations.SingleOrDefaultAsync(ct);
        if (generation is null) return null;

        var commits = db.StorageOperations.AsNoTracking().Where(o => o.StorageObjectId == objectId
            && o.StorageObjectGenerationId == generation.Id && o.OperationType == "commit" && o.Status == StorageOperationStatuses.Succeeded);
        var candidates = await commits.Select(o => new { o.Id, o.IdempotencyKey, o.PayloadJson }).Take(2).ToArrayAsync(ct);
        if (candidates.Length != 1) return null;
        var commit = candidates[0];
        var intent = ManagedCaseDocumentUploadService.ParseIntent(commit.PayloadJson);
        if (intent is not { CaseFolder: { } destination } || !ManagedCaseDocumentUploadService.IsValidResumeIntent(intent)
            || intent.CaseId != caseId || intent.DocumentId != documentId || intent.ActorId != generation.CreatedByUserId
            || intent.SizeBytes != generation.SizeBytes || intent.Sha256 != generation.Sha256 || intent.FileName != name || intent.ContentType != contentType
            || commit.IdempotencyKey != GetCommitOperationKey($"case-document:{caseId}:{intent.ActorId}:{intent.UploadKey:N}"))
            return null;

        var document = db.ClientCaseDocuments.AsNoTracking().Where(d => d.Id == documentId && d.ClientCaseId == caseId
            && d.DocumentKey == intent.DocumentKey && d.Version == intent.Version
            && d.SizeBytes == intent.SizeBytes && d.OriginalFileName == name && d.ContentType == contentType);
        var binding = destination.CurrentBinding(db, caseId).AsNoTracking();
        bool IsConfiguredConnection() => options.CurrentValue.ProviderConnections.GetValueOrDefault("yandex-disk")?.Trim()
            == destination.Location.ConnectionId;
        if (!IsConfiguredConnection() || !await binding.AnyAsync(ct) || !await document.AnyAsync(ct)) return null;
        var receipt = await CaseFolderReplicaPlan.FindVerifiedAsync(db, objectId, generation.Generation, intent, destination, ct);
        if (receipt is null) return null;

        FileStream? verified = null;
        try
        {
            verified = await yandex.StageCaseFolderReplicaReadAsync(destination.Location,
                CaseFolderReplicaPlan.FileName(receipt.OperationId), generation.SizeBytes,
                (stream, token) => StageVerifiedReadAsync(objectId, stream, generation, token), ct);
            if (verified is null || !CanReadYandex() || !IsConfiguredConnection() || !await binding.AnyAsync(ct) || !await document.AnyAsync(ct)
                || !await generations.AnyAsync(g => g.Id == generation.Id && g.SizeBytes == generation.SizeBytes
                    && g.Sha256 == generation.Sha256 && g.CreatedByUserId == generation.CreatedByUserId, ct)
                || !await commits.AnyAsync(o => o.Id == commit.Id && o.IdempotencyKey == commit.IdempotencyKey && o.PayloadJson == commit.PayloadJson, ct)
                || await CaseFolderReplicaPlan.FindVerifiedAsync(db, objectId, generation.Generation, intent, destination, ct) != receipt)
                return null;
            var result = new StorageObjectReadResult(objectId, generation.Generation, contentType, name,
                generation.SizeBytes, verified, "yandex-disk", generation.Sha256);
            verified = null;
            return result;
        }
        catch (Exception ex) when (ex is YandexDiskOperationException or IOException or HttpRequestException or System.Text.Json.JsonException
            or VerifiedReadStagingException || ex is OperationCanceledException && !ct.IsCancellationRequested)
        {
            return null;
        }
        finally
        {
            if (verified is not null) await verified.DisposeAsync();
        }
    }
}
