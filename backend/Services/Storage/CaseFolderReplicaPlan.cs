using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;

namespace PayPlanner.Api.Services.Storage;

internal sealed record CaseFolderUploadTarget(Guid BindingVersion, YandexDiskCaseFolderLocation Location)
{
    private const int MaxWritableFolderLength = 2048 - 1 - CaseFolderReplicaPlan.FileNameLength;

    internal static bool IsValid(CaseFolderUploadTarget target)
        => target.BindingVersion != Guid.Empty && target.Location is
        { ConnectionId.Length: > 0 and <= 80, AccountUid.Length: > 0 and <= 128, FolderPath.Length: > 0 and <= MaxWritableFolderLength }
            && target.Location.ConnectionId.All(c => char.IsLetterOrDigit(c) || c is '-' or '_')
            && target.Location.AccountUid.All(c => c is >= '0' and <= '9')
            && target.Location.FolderPath.StartsWith("disk:/", StringComparison.Ordinal)
            && YandexDiskService.IsCaseFolderRelativePath(target.Location.FolderPath["disk:/".Length..]);

    internal IQueryable<CaseYandexFolderBinding> CurrentBinding(PaymentContext db, int caseId)
        => db.CaseYandexFolderBindings.Where(binding => binding.ClientCaseId == caseId && binding.Version == BindingVersion
            && binding.ConnectionId == Location.ConnectionId && binding.AccountUid == Location.AccountUid
            && binding.FolderPath == Location.FolderPath);
}

internal sealed record CaseFolderReplicaPlan(
    string TargetLocator, string SourceProviderKey, string SourceLocator,
    int CaseId, int ActorId, Guid UploadKey, Guid BindingVersion, YandexDiskCaseFolderLocation Location,
    long SizeBytes, string Sha256, bool MayHaveDispatched = false)
{
    internal const string LocatorPrefix = "case-folder-v1:";
    internal const int FileNameLength = 36;
    internal static string LocatorFor(string connectionId, Guid operationId) => $"{LocatorPrefix}{connectionId}:{operationId:N}";
    internal static bool IsScopedLocator(string? locator) => locator?.StartsWith(LocatorPrefix, StringComparison.Ordinal) == true;

    internal static string FileName(Guid operationId) => $"{operationId:N}.bin";

    internal CaseFolderUploadTarget GetTarget() => new(BindingVersion, Location);

    internal static Guid? ReadFileOperationId(string name)
        => name.Length == FileNameLength && Guid.TryParseExact(name.AsSpan(0, 32), "N", out var id)
            && id != Guid.Empty && string.Equals(name, FileName(id), StringComparison.Ordinal) ? id : null;

    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);

    internal static async Task<CaseFolderReplicaReceipt?> FindVerifiedAsync(PaymentContext db, Guid objectId, long generation,
        ManagedCaseDocumentUploadService.UploadIntent intent, CaseFolderUploadTarget destination, CancellationToken ct)
    {
        var key = StorageObjectService.BuildOperationKey($"case-document:{intent.CaseId}:{intent.ActorId}:{intent.UploadKey:N}", "yandex-disk");
        var operation = await db.StorageOperations.AsNoTracking().SingleOrDefaultAsync(o => o.IdempotencyKey == key
            && o.OperationType == StorageOperationTypes.ReplicateCaseFolder && o.Status == StorageOperationStatuses.Succeeded
            && o.StorageObjectId == objectId && o.CompletedAt != null && o.StorageObjectGeneration!.StorageObjectId == objectId
            && o.StorageObjectGeneration.Generation == generation, ct);
        if (operation is null || Parse(operation) is not { MayHaveDispatched: true } copy || copy.GetTarget() != destination
            || copy.CaseId != intent.CaseId || copy.ActorId != intent.ActorId || copy.UploadKey != intent.UploadKey
            || copy.SizeBytes != intent.SizeBytes || copy.Sha256 != intent.Sha256)
            return null;
        var replicaId = await db.StorageReplicas.AsNoTracking().Where(r => r.StorageObjectGenerationId == operation.StorageObjectGenerationId
            && r.ProviderKey == "yandex-disk" && r.ConnectionId == destination.Location.ConnectionId && r.Locator == copy.TargetLocator
            && r.Status == StorageReplicaStatuses.Available && r.LastVerifiedAt != null && r.SizeBytes == copy.SizeBytes && r.Sha256 == copy.Sha256)
            .Select(r => (long?)r.Id).SingleOrDefaultAsync(ct);
        return replicaId is { } id ? new(operation.Id, id, copy) : null;
    }

    internal static CaseFolderReplicaPlan? Parse(StorageOperation operation)
    {
        if (operation.ProviderKey != "yandex-disk" || operation.PayloadJson is not { Length: <= 65536 } json) return null;
        CaseFolderReplicaPlan? plan;
        try { plan = JsonSerializer.Deserialize<CaseFolderReplicaPlan>(json, JsonOptions); }
        catch (JsonException) { return null; }

        return plan is
        {
            SourceProviderKey: "local", SourceLocator.Length: > 0, CaseId: > 0, ActorId: > 0,
            SizeBytes: > 0, Sha256.Length: 64
        }
            && plan.UploadKey != Guid.Empty && CaseFolderUploadTarget.IsValid(plan.GetTarget())
            && plan.Sha256.All(Uri.IsHexDigit)
            && operation.ConnectionId == plan.Location.ConnectionId
            && plan.TargetLocator == CaseFolderReplicaPlan.LocatorFor(plan.Location.ConnectionId, operation.Id)
            && operation.IdempotencyKey == StorageObjectService.BuildOperationKey(
                $"case-document:{plan.CaseId}:{plan.ActorId}:{plan.UploadKey:N}", "yandex-disk")
            ? plan : null;
    }
}

internal sealed record CaseFolderReplicaReceipt(Guid OperationId, long ReplicaId, CaseFolderReplicaPlan Plan);
