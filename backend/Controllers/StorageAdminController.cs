using System.Globalization;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using PayPlanner.Api.Data;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Storage;

namespace PayPlanner.Api.Controllers;

[ApiController]
[Route("api/storage")]
[Authorize(Policy = "Admin")]
public sealed class StorageAdminController(
    IStoragePolicyService policies,
    IStorageProviderRegistry providers,
    IStorageProviderHealthTracker providerHealth,
    IStorageObjectService storageObjects,
    IStorageReconciliationService reconciliation,
    ILegacyStorageCatalogBackfillService legacyBackfill,
    IStorageStageCapacityService stageCapacity,
    PaymentContext db,
    IStorageStageWriterMarkerRecoveryService markerRecovery,
    IOptionsMonitor<StorageOrchestrationOptions>? storageOptions = null,
    IProductStorageReader? productReader = null) : ControllerBase
{
    [HttpGet("objects")]
    public async Task<ActionResult<object>> GetObjects(
        [FromQuery] string? dataClass,
        [FromQuery] int page = 1,
        [FromQuery] int pageSize = 50,
        CancellationToken cancellationToken = default)
    {
        page = Math.Max(1, page);
        pageSize = Math.Clamp(pageSize, 1, 200);
        var query = db.StorageObjects.AsNoTracking();
        if (!string.IsNullOrWhiteSpace(dataClass))
        {
            var normalized = dataClass.Trim();
            query = query.Where(item => item.DataClass == normalized);
        }
        var total = await query.CountAsync(cancellationToken);
        var items = await query.OrderByDescending(item => item.UpdatedAt)
            .Skip((page - 1) * pageSize).Take(pageSize)
            .Select(item => new
            {
                item.Id,
                item.DataClass,
                item.OwnerType,
                item.OwnerId,
                item.LogicalName,
                item.ContentType,
                item.CurrentGeneration,
                item.IsDeleted,
                item.CreatedAt,
                item.UpdatedAt,
                availableCopies = item.Generations
                    .Where(generation => generation.Generation == item.CurrentGeneration)
                    .SelectMany(generation => generation.Replicas)
                    .Count(replica => replica.Status == StorageReplicaStatuses.Available),
            }).ToListAsync(cancellationToken);
        return Ok(new { page, pageSize, total, items });
    }

    [HttpGet("objects/{id:guid}/content")]
    public async Task<IActionResult> DownloadObject(Guid id, CancellationToken cancellationToken)
    {
        var result = await storageObjects.OpenReadAsync(id, cancellationToken);
        if (result is null) return NotFound();
        return new FileStreamResult(result.Content, result.ContentType)
        {
            FileDownloadName = result.LogicalName,
            EnableRangeProcessing = true,
        };
    }

    [HttpDelete("objects/{id:guid}")]
    public async Task<IActionResult> DeleteObject(Guid id, [FromQuery] string? reason, CancellationToken cancellationToken)
        => await storageObjects.DeleteAsync(id, User.GetUserId(), reason, cancellationToken)
            ? Accepted()
            : NotFound();

    [HttpGet("policy/explain")]
    public ActionResult<StoragePolicyEvaluation> ExplainPolicy([FromQuery] string? dataClass)
        => Ok(policies.Evaluate(dataClass ?? "default"));

    [HttpGet("providers")]
    public ActionResult<object> GetProviders()
        => Ok(providers.Providers
            .OrderBy(provider => provider.Key, StringComparer.OrdinalIgnoreCase)
            .Select(provider => new { provider.Key, provider.Capabilities }));

    [HttpGet("operations")]
    public async Task<ActionResult<object>> GetOperations(
        [FromQuery] string? status,
        [FromQuery] int limit = 100,
        CancellationToken cancellationToken = default)
    {
        var query = db.StorageOperations.AsNoTracking();
        if (!string.IsNullOrWhiteSpace(status))
        {
            var normalized = status.Trim();
            query = query.Where(item => item.Status == normalized);
        }

        var items = await query
            .OrderByDescending(item => item.UpdatedAt)
            .Take(Math.Clamp(limit, 1, 500))
            .Select(item => new
            {
                item.Id,
                item.StorageObjectId,
                item.StorageObjectGenerationId,
                item.OperationType,
                item.Status,
                item.ProviderKey,
                item.ConnectionId,
                item.AttemptCount,
                item.NextAttemptAt,
                item.LeaseOwner,
                item.LeaseExpiresAt,
                item.LastError,
                item.CreatedAt,
                item.UpdatedAt,
                item.CompletedAt,
            })
            .ToListAsync(cancellationToken);
        return Ok(new { count = items.Count, items });
    }

    [HttpPost("operations/{id:guid}/retry")]
    public async Task<ActionResult> RetryOperation(Guid id, CancellationToken cancellationToken)
    {
        var now = DateTime.UtcNow;
        // The worker claims operations with a conditional UPDATE. Retry must use
        // the same atomic pattern, otherwise a stale read can reset a live lease.
        var candidates = db.StorageOperations
            .Where(item => item.Id == id
                && (item.Status == StorageOperationStatuses.Pending
                    || item.Status == StorageOperationStatuses.Failed
                    || item.Status == StorageOperationStatuses.Unknown
                    || item.Status == StorageOperationStatuses.DeadLetter)
                && ((item.LeaseOwner == null && item.LeaseExpiresAt == null)
                    || (item.LeaseExpiresAt != null && item.LeaseExpiresAt <= now))
                && (item.OperationType != StorageOperationTypes.PublishCaseDocument
                    || !db.CaseDocumentUploadRetirements.Any(retired => retired.StorageObjectId == item.StorageObjectId)));
        var updated = await ResetStorageOperationsAsync(candidates, now, cancellationToken);
        if (updated == 1) return Accepted(new { id, status = StorageOperationStatuses.Pending });
        if (!await db.StorageOperations.AsNoTracking().AnyAsync(item => item.Id == id, cancellationToken)) return NotFound();
        return Conflict(new { message = "Завершённую или выполняющуюся операцию нельзя поставить в очередь повторно." });
    }

    private static Task<int> ResetStorageOperationsAsync(IQueryable<StorageOperation> candidates, DateTime now, CancellationToken ct)
        => candidates.ExecuteUpdateAsync(setters => setters
            .SetProperty(item => item.Status, StorageOperationStatuses.Pending)
            .SetProperty(item => item.AttemptCount, 0)
            .SetProperty(item => item.NextAttemptAt, now)
            .SetProperty(item => item.LeaseOwner, (string?)null)
            .SetProperty(item => item.LeaseExpiresAt, (DateTime?)null)
            .SetProperty(item => item.LastError, (string?)null)
            .SetProperty(item => item.CompletedAt, (DateTime?)null)
            .SetProperty(item => item.UpdatedAt, now), ct);

    [HttpPost("case-documents/{documentId:int}/s3-retry/{operationId:guid}")]
    public async Task<ActionResult> RetryCaseDocumentS3Copy(int documentId, Guid operationId, CancellationToken ct)
    {
        if (documentId <= 0 || operationId == Guid.Empty) return BadRequest();
        var settings = storageOptions?.CurrentValue;
        if (settings?.Enabled != true || !settings.WorkerEnabled
            || !settings.ProductReadEnabledClasses.Contains("case-document", StringComparer.Ordinal))
            return Conflict(new { message = "Повтор копирования документов дела в S3 отключён." });

        const string source = LegacyStorageSources.CaseDocuments;
        var legacyId = LegacyStorageSources.GetObjectId(source, documentId);
        var ownerId = documentId.ToString(CultureInfo.InvariantCulture);
        var operations = CurrentCaseDocumentS3Operations().Where(item => item.StorageObject.OwnerId == ownerId
            && item.StorageObjectId == (db.StorageProductBindings.Where(binding => binding.Source == source && binding.SourceId == documentId)
                .Select(binding => (Guid?)binding.StorageObjectId).FirstOrDefault() ?? legacyId)
            && db.ClientCaseDocuments.Any(document => document.Id == documentId)
            && !db.CaseDocumentUploadRetirements.Any(retired => retired.StorageObjectId == item.StorageObjectId));
        var now = DateTime.UtcNow;
        var stopped = operations.Where(item => item.Id == operationId && item.Status == StorageOperationStatuses.DeadLetter
            && ((item.LeaseOwner == null && item.LeaseExpiresAt == null) || item.LeaseExpiresAt <= now)
            && operations.Count() == 1);
        var updated = await ResetStorageOperationsAsync(stopped, now, ct);
        if (updated == 1) return Accepted(new { documentId, operationId, status = StorageOperationStatuses.Pending });
        return Conflict(new { message = "Не удалось найти единственную остановленную операцию для текущей копии. Перепроверьте отчёт." });
    }

    [HttpGet("operations/case-documents")]
    public async Task<ActionResult<StorageCasePublicationPage>> GetCasePublicationOperations(
        [FromQuery] string? status = null, [FromQuery] string? after = null,
        [FromQuery] int limit = 50, CancellationToken cancellationToken = default)
    {
        Response.Headers.CacheControl = "no-store";
        try
        {
            return Ok(await new StorageCasePublicationQueueReader(db).ReadAsync(status, after, limit, cancellationToken));
        }
        catch (ArgumentException exception) when (exception.ParamName is "status" or "after" or "limit")
        {
            return BadRequest(new { message = "Проверьте состояние, размер страницы и курсор очереди." });
        }
    }

    [HttpPost("reconcile")]
    public async Task<ActionResult<StorageReconciliationReport>> Reconcile(
        [FromQuery] bool apply = false,
        CancellationToken cancellationToken = default)
        => Ok(await reconciliation.RunAsync(apply, cancellationToken));

    [HttpPost("capacity/stages/reconcile")]
    public async Task<ActionResult<StorageStageRecoveryReport>> ReconcileStages(
        [FromQuery] bool apply = false,
        [FromQuery] int limit = 100,
        [FromQuery] int minimumAgeMinutes = 10,
        [FromQuery] string? afterKey = null,
        CancellationToken cancellationToken = default)
    {
        if (limit is < 1 or > 200 || minimumAgeMinutes is < 10 or > 10080)
            return BadRequest(new { message = "Укажите от 1 до 200 записей и возраст от 10 минут до 7 суток." });
        try
        {
            return Ok(await stageCapacity.ReconcilePendingAsync(apply, limit,
                TimeSpan.FromMinutes(minimumAgeMinutes), cancellationToken, afterKey));
        }
        catch (ArgumentException exception) when (exception.ParamName == "afterKey")
        {
            return BadRequest(new { message = "Неверный курсор страницы." });
        }
    }

    [HttpPost("capacity/stages/markers/reconcile")]
    public async Task<ActionResult<StorageStageWriterMarkerRecoveryReport>> ReconcileStageMarkers(
        [FromQuery] bool apply = false,
        [FromQuery] int limit = 50,
        [FromQuery] int minimumAgeMinutes = 10,
        [FromQuery] string? afterKey = null,
        CancellationToken cancellationToken = default)
    {
        Response.Headers.CacheControl = "no-store";
        if (limit is < 1 or > 200 || minimumAgeMinutes is < 10 or > 10080)
            return BadRequest(new { message = "Укажите от 1 до 200 записей и возраст от 10 минут до 7 суток." });
        try
        {
            return Ok(await markerRecovery.ReconcileReleasedWriterMarkersAsync(apply, limit,
                TimeSpan.FromMinutes(minimumAgeMinutes), cancellationToken, afterKey));
        }
        catch (ArgumentException exception) when (exception.ParamName == "afterKey")
        {
            return BadRequest(new { message = "Неверный курсор страницы." });
        }
    }

    [HttpPost("legacy-backfill")]
    public async Task<ActionResult<LegacyStorageBackfillReport>> BackfillLegacyStorage(
        [FromBody] LegacyStorageBackfillRequest request,
        CancellationToken cancellationToken)
    {
        try
        {
            return Ok(await legacyBackfill.RunAsync(request, cancellationToken));
        }
        catch (ArgumentException exception)
        {
            return BadRequest(new { message = exception.Message });
        }
    }

    [HttpGet("health")]
    public async Task<ActionResult<object>> GetHealth(CancellationToken cancellationToken)
    {
        var operationCounts = await db.StorageOperations.AsNoTracking()
            .GroupBy(item => item.Status)
            .Select(group => new { status = group.Key, count = group.Count() })
            .ToDictionaryAsync(item => item.status, item => item.count, cancellationToken);
        var replicaCounts = await db.StorageReplicas.AsNoTracking()
            .GroupBy(item => item.Status)
            .Select(group => new { status = group.Key, count = group.Count() })
            .ToDictionaryAsync(item => item.status, item => item.count, cancellationToken);
        var oldestPending = await db.StorageOperations.AsNoTracking()
            .Where(item => item.Status == StorageOperationStatuses.Pending
                           || item.Status == StorageOperationStatuses.Failed
                           || item.Status == StorageOperationStatuses.Unknown)
            .MinAsync(item => (DateTime?)item.CreatedAt, cancellationToken);
        var capacityDebt = await db.StorageCapacityReservations.AsNoTracking()
            .Where(item => item.Status == StorageCapacityReservationStatuses.Pending)
            .GroupBy(_ => 1)
            .Select(group => new
            {
                count = group.Count(),
                oldest = group.Min(item => item.CreatedAt),
                stageCount = group.Count(item => item.IdempotencyKey.StartsWith("stage:")),
                oldestStage = group.Where(item => item.IdempotencyKey.StartsWith("stage:"))
                    .Min(item => (DateTime?)item.UpdatedAt)
            })
            .SingleOrDefaultAsync(cancellationToken);
        var providerSnapshots = providerHealth.Snapshot(providers.Providers.Select(item => item.Key));
        var settings = storageOptions?.CurrentValue;
        var (caseDocumentS3Policy, caseDocumentS3AdmissionIssue) = ReadCaseDocumentS3Policy(settings);
        var caseDocumentS3Queue = settings?.Enabled == true
            ? await ReadCaseDocumentS3QueueAsync(settings.WorkerEnabled, cancellationToken)
            : null;
        // Healthy means no outstanding work or unverified/damaged copies, not
        // merely the absence of dead-letter operations and confirmed corruption.
        var degraded = operationCounts.Any(item => item.Value > 0 && item.Key != StorageOperationStatuses.Succeeded)
            || replicaCounts.Any(item => item.Value > 0
                && item.Key != StorageReplicaStatuses.Available && item.Key != StorageReplicaStatuses.Deleted)
            || capacityDebt is not null && capacityDebt.oldest <= DateTime.UtcNow.AddMinutes(-10)
            || providerSnapshots.Any(item => item.State != "healthy")
            || caseDocumentS3AdmissionIssue is not null;
        return Ok(new
        {
            status = degraded ? "degraded" : "healthy",
            operationCounts,
            replicaCounts,
            oldestPendingAt = oldestPending,
            pendingCapacityReservations = capacityDebt?.count ?? 0,
            oldestCapacityReservationAt = capacityDebt?.oldest,
            pendingStageCapacityReservations = capacityDebt?.stageCount ?? 0,
            oldestStageCapacityReservationAt = capacityDebt?.oldestStage,
            providers = providerSnapshots,
            caseDocumentS3Policy,
            caseDocumentS3AdmissionIssue,
            caseDocumentS3Queue,
        });
    }

    [HttpGet("case-documents/s3-coverage")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<ActionResult<object>> GetCaseDocumentS3Coverage([FromQuery] int afterId = 0, [FromQuery] int? caseId = null,
        [FromQuery] int? throughId = null, CancellationToken cancellationToken = default)
    {
        if (afterId < 0 || caseId is <= 0 || throughId < afterId) return BadRequest();
        var settings = storageOptions?.CurrentValue;
        if (productReader is null || settings?.Enabled != true
            || !settings.ProductReadEnabledClasses.Contains("case-document", StringComparer.Ordinal))
            return Conflict(new { message = "Проверка копий документов дела в S3 отключена." });

        const int limit = 200;
        var query = db.ClientCaseDocuments.AsNoTracking();
        if (caseId is int id) query = query.Where(document => document.ClientCaseId == id);
        var upperId = throughId ?? await query.Where(document => document.Id > afterId)
            .MaxAsync(document => (int?)document.Id, cancellationToken) ?? afterId;
        var documents = await query.Where(document => document.Id > afterId && document.Id <= upperId)
            .OrderBy(document => document.Id).Take(limit + 1)
            .Select(document => new ClientCaseDocument
            {
                Id = document.Id,
                ClientCaseId = document.ClientCaseId,
                Version = document.Version,
                OriginalFileName = document.OriginalFileName,
                ContentType = document.ContentType,
                SizeBytes = document.SizeBytes,
            }).ToListAsync(cancellationToken);
        var hasMore = documents.Count > limit;
        if (hasMore) documents.RemoveAt(limit);
        var verified = await productReader.GetVerifiedS3CopiesAsync(documents, cancellationToken);
        var unconfirmed = documents.Where(document => !verified.ContainsKey(document.Id)).ToArray();
        var queueStates = await ReadS3QueueStatesAsync(unconfirmed, cancellationToken);
        if (!ReferenceEquals(settings, storageOptions!.CurrentValue))
            return Conflict(new { message = "Настройки хранилища изменились. Повторите проверку." });

        var unconfirmedVersions = unconfirmed.Select(document => new
        {
            document.Id, document.ClientCaseId, document.Version,
            queueState = queueStates[document.Id].State,
            stopReason = queueStates[document.Id].StopReason,
            retryOperationId = settings.WorkerEnabled ? queueStates[document.Id].RetryOperationId : null,
        }).ToArray();
        return Ok(new
        {
            inspected = documents.Count,
            verified = documents.Count - unconfirmedVersions.Length,
            unconfirmed = unconfirmedVersions.Length,
            unconfirmedVersions,
            canPlanLegacyS3Copy = settings.WorkerEnabled && policies is not null
                && policies.Evaluate("case-document") is { IsValid: true } policy
                && policy.WriteProviders.Contains("s3", StringComparer.OrdinalIgnoreCase),
            throughId = upperId,
            nextAfterId = hasMore ? (int?)documents[^1].Id : null,
        });
    }

    private sealed record CaseDocumentS3Queue(long Pending, long DeadLetter, DateTime? OldestPendingAt, bool WorkerEnabled);
    private sealed record CaseDocumentS3QueueState(string State, string? StopReason = null, Guid? RetryOperationId = null);

    private async Task<Dictionary<int, CaseDocumentS3QueueState>> ReadS3QueueStatesAsync(ClientCaseDocument[] documents, CancellationToken ct)
    {
        if (documents.Length == 0) return [];
        const string source = LegacyStorageSources.CaseDocuments;
        var ids = documents.Select(document => (long)document.Id).ToArray();
        var bindings = await db.StorageProductBindings.AsNoTracking()
            .Where(binding => binding.Source == source && ids.Contains(binding.SourceId))
            .ToDictionaryAsync(binding => binding.SourceId, binding => binding.StorageObjectId, ct);
        var objectIds = documents.ToDictionary(document => document.Id, document =>
            bindings.TryGetValue(document.Id, out var id) ? id : LegacyStorageSources.GetObjectId(source, document.Id));
        var objects = objectIds.Values.Distinct().ToArray();
        var now = DateTime.UtcNow;
        var operations = await CurrentCaseDocumentS3Operations().Where(operation => objects.Contains(operation.StorageObjectId))
            .GroupBy(operation => new { operation.StorageObjectId, operation.StorageObject.OwnerId })
            .Select(group => new
            {
                group.Key.StorageObjectId, group.Key.OwnerId,
                Active = group.Count(operation => operation.Status != StorageOperationStatuses.DeadLetter),
                Total = group.Count(),
                SourceUnavailable = group.Count(operation => operation.LastError == StorageOperationProcessor.SourceProviderUnavailable
                    || operation.LastError == StorageOperationProcessor.SourceObjectUnreadable),
                CopyMismatch = group.Count(operation => operation.LastError == StorageOperationProcessor.S3ReplicaMismatch
                    || operation.LastError == StorageOperationProcessor.ReplicaMismatch),
                RetryOperationId = group.Min(operation =>
                    ((operation.LeaseOwner == null && operation.LeaseExpiresAt == null) || operation.LeaseExpiresAt <= now)
                    && !db.CaseDocumentUploadRetirements.Any(retired => retired.StorageObjectId == operation.StorageObjectId)
                        ? operation.Id.ToString()
                        : null),
            }).ToListAsync(ct);
        var states = operations.ToDictionary(operation => (operation.StorageObjectId, operation.OwnerId),
            operation => operation.Active > 0 ? new CaseDocumentS3QueueState("pending")
                : new CaseDocumentS3QueueState("stopped", operation.SourceUnavailable == operation.Total ? "sourceUnavailable"
                    : operation.CopyMismatch == operation.Total ? "copyMismatch" : "requiresReview",
                    operation.Total == 1 && Guid.TryParse(operation.RetryOperationId, out var id) ? id : null));
        return documents.ToDictionary(document => document.Id, document => states.GetValueOrDefault(
            (objectIds[document.Id], document.Id.ToString(CultureInfo.InvariantCulture)), new CaseDocumentS3QueueState("notQueued")));
    }

    private IQueryable<StorageOperation> CurrentCaseDocumentS3Operations() => db.StorageOperations.AsNoTracking()
        .Where(operation => operation.ProviderKey == "s3"
            && (operation.OperationType == StorageOperationTypes.Replicate || operation.OperationType == StorageOperationTypes.Repair)
            && operation.Status != StorageOperationStatuses.Succeeded
            && operation.StorageObject.DataClass == "case-document" && !operation.StorageObject.IsDeleted
            && !operation.StorageObject.Tombstones.Any()
            && operation.StorageObjectGeneration != null
            && operation.StorageObjectGeneration.StorageObjectId == operation.StorageObjectId
            && operation.StorageObjectGeneration.Generation == operation.StorageObject.CurrentGeneration);

    private async Task<CaseDocumentS3Queue> ReadCaseDocumentS3QueueAsync(bool workerEnabled, CancellationToken ct)
    {
        var counts = await CurrentCaseDocumentS3Operations()
            .GroupBy(operation => operation.Status == StorageOperationStatuses.DeadLetter)
            .Select(group => new { DeadLetter = group.Key, Count = group.LongCount(), Oldest = group.Min(operation => operation.CreatedAt) })
            .ToListAsync(ct);
        var pending = counts.SingleOrDefault(group => !group.DeadLetter);
        var stopped = counts.SingleOrDefault(group => group.DeadLetter);
        return new(pending?.Count ?? 0, stopped?.Count ?? 0,
            pending is null ? null : CalendarTimeZoneHelper.NormalizeUtcInstant(pending.Oldest), workerEnabled);
    }

    private (string? Policy, string? AdmissionIssue) ReadCaseDocumentS3Policy(StorageOrchestrationOptions? settings)
    {
        if (settings is null) return (null, null);
        if (!settings.Enabled || !settings.ProductWriteEnabledClasses.Contains("case-document", StringComparer.Ordinal))
            return ("managedWritesDisabled", null);

        var policy = policies.Evaluate("case-document");
        if (!policy.IsValid) return ("invalidPolicy", null);
        if (!policy.WriteProviders.Contains("s3", StringComparer.OrdinalIgnoreCase)) return ("s3NotSelected", null);
        if (!settings.UploadCapacityChecksEnabled) return ("capacityChecksDisabled", null);
        if (string.IsNullOrWhiteSpace(settings.ProviderConnections.GetValueOrDefault("s3")))
            return ("s3Selected", "connectionMissing");
        return providers.TryGet("s3", out var provider) && provider is IStorageCapacityProvider
            ? ("s3Selected", null) : ("s3Selected", "capacityUnsupported");
    }
}
