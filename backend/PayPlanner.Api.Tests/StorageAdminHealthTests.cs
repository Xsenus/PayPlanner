using System.Text.Json;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using PayPlanner.Api.Controllers;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services.Storage;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed class StorageAdminHealthTests
{
    [Fact]
    public async Task CaseDocumentS3Coverage_CountsVersionsInBoundedPages()
    {
        await using var connection = new SqliteConnection("Data Source=:memory:");
        await connection.OpenAsync();
        await using var db = new PaymentContext(new DbContextOptionsBuilder<PaymentContext>().UseSqlite(connection).Options);
        await db.Database.EnsureCreatedAsync();
        var clientCase = new ClientCase { CaseNumber = "S3-test" };
        db.ClientCaseDocuments.AddRange(Enumerable.Range(1, 201).Select(version => new ClientCaseDocument
        {
            Id = version, ClientCase = clientCase, DocumentKey = "same-file", Version = version,
            OriginalFileName = "document.pdf", ContentType = "application/pdf", SizeBytes = 50,
        }));
        var anotherCase = new ClientCase { CaseNumber = "S3-other-test" };
        db.ClientCaseDocuments.Add(new ClientCaseDocument
        {
            Id = 202, ClientCase = anotherCase, DocumentKey = "other-file",
            OriginalFileName = "document.pdf", ContentType = "application/pdf", SizeBytes = 50,
        });
        await db.SaveChangesAsync();

        Guid AddCopyOperation(int documentId, string status, long generationNumber = 1, bool bound = false, string? error = null,
            DateTime? leaseExpiresAt = null)
        {
            const string source = LegacyStorageSources.CaseDocuments;
            var storage = new StorageObject
            {
                Id = bound ? Guid.NewGuid() : LegacyStorageSources.GetObjectId(source, documentId),
                DataClass = "case-document", OwnerType = "case-document", OwnerId = documentId.ToString(), CurrentGeneration = 1,
            };
            var generation = new StorageObjectGeneration { StorageObject = storage, Generation = generationNumber };
            var operation = new StorageOperation
            {
                StorageObject = storage, StorageObjectGeneration = generation, ProviderKey = "s3",
                OperationType = StorageOperationTypes.Replicate, Status = status, IdempotencyKey = Guid.NewGuid().ToString("N"),
                LastError = error, LeaseExpiresAt = leaseExpiresAt,
            };
            db.StorageOperations.Add(operation);
            if (bound) db.StorageProductBindings.Add(new StorageProductBinding { Source = source, SourceId = documentId, StorageObject = storage });
            return operation.Id;
        }

        AddCopyOperation(2, StorageOperationStatuses.Pending, bound: true);
        var stoppedId = AddCopyOperation(3, StorageOperationStatuses.DeadLetter, bound: true, error: "Source provider or locator is unavailable.");
        var staleId = AddCopyOperation(4, StorageOperationStatuses.DeadLetter, generationNumber: 2);
        var otherId = AddCopyOperation(5, StorageOperationStatuses.DeadLetter, error: "Stored S3 replica does not match the expected size or checksum.");
        var leasedId = AddCopyOperation(6, StorageOperationStatuses.DeadLetter, error: "Synthetic private locator: example-private-locator",
            leaseExpiresAt: DateTime.UtcNow.AddHours(1));
        await db.SaveChangesAsync();

        var settings = new StorageOrchestrationOptions { Enabled = true, WorkerEnabled = true, ProductReadEnabledClasses = ["case-document"] };
        var options = new SyntheticFixedOptions<StorageOrchestrationOptions>(settings);
        var controller = new StorageAdminController(null!, null!, null!, null!, null!, null!, null!, db, null!, options, new CoverageReader());
        var first = Assert.IsType<OkObjectResult>((await controller.GetCaseDocumentS3Coverage()).Result);
        using var body = JsonDocument.Parse(JsonSerializer.Serialize(first.Value));
        Assert.Equal(200, body.RootElement.GetProperty("inspected").GetInt32());
        Assert.Equal(1, body.RootElement.GetProperty("verified").GetInt32());
        Assert.Equal(199, body.RootElement.GetProperty("unconfirmed").GetInt32());
        var versions = body.RootElement.GetProperty("unconfirmedVersions");
        Assert.Equal(199, versions.GetArrayLength());
        Assert.Equal(2, versions[0].GetProperty("Id").GetInt32());
        Assert.Equal(2, versions[0].GetProperty("Version").GetInt32());
        Assert.Equal(clientCase.Id, versions[0].GetProperty("ClientCaseId").GetInt32());
        Assert.False(versions[0].TryGetProperty("OriginalFileName", out _));
        Assert.Equal("pending", versions[0].GetProperty("queueState").GetString());
        Assert.Equal("stopped", versions[1].GetProperty("queueState").GetString());
        Assert.Equal("notQueued", versions[2].GetProperty("queueState").GetString());
        Assert.Equal(JsonValueKind.Null, versions[0].GetProperty("stopReason").ValueKind);
        Assert.Equal("sourceUnavailable", versions[1].GetProperty("stopReason").GetString());
        Assert.Equal(JsonValueKind.Null, versions[2].GetProperty("stopReason").ValueKind);
        Assert.Equal("copyMismatch", versions[3].GetProperty("stopReason").GetString());
        Assert.Equal("requiresReview", versions[4].GetProperty("stopReason").GetString());
        Assert.DoesNotContain("example-private-locator", body.RootElement.GetRawText());
        Assert.Equal(stoppedId, versions[1].GetProperty("retryOperationId").GetGuid());
        Assert.Equal(JsonValueKind.Null, versions[2].GetProperty("retryOperationId").ValueKind);
        Assert.Equal(JsonValueKind.Null, versions[4].GetProperty("retryOperationId").ValueKind);
        Assert.IsType<ConflictObjectResult>(await controller.RetryCaseDocumentS3Copy(3, otherId, default));
        Assert.IsType<ConflictObjectResult>(await controller.RetryCaseDocumentS3Copy(4, staleId, default));
        Assert.IsType<ConflictObjectResult>(await controller.RetryCaseDocumentS3Copy(6, leasedId, default));
        Assert.IsType<AcceptedResult>(await controller.RetryCaseDocumentS3Copy(3, stoppedId, default));
        Assert.IsType<ConflictObjectResult>(await controller.RetryCaseDocumentS3Copy(3, stoppedId, default));
        var retried = await db.StorageOperations.AsNoTracking().SingleAsync(item => item.Id == stoppedId);
        Assert.Equal(StorageOperationStatuses.Pending, retried.Status);
        Assert.Null(retried.LastError);

        var upperId = body.RootElement.GetProperty("throughId").GetInt32();
        Assert.Equal(202, upperId);
        db.ClientCaseDocuments.Add(new ClientCaseDocument
        {
            Id = 203, ClientCase = clientCase, DocumentKey = "added-file",
            OriginalFileName = "document.pdf", ContentType = "application/pdf", SizeBytes = 50,
        });
        await db.SaveChangesAsync();
        var last = Assert.IsType<OkObjectResult>((await controller.GetCaseDocumentS3Coverage(
            body.RootElement.GetProperty("nextAfterId").GetInt32(), throughId: upperId)).Result);
        using var final = JsonDocument.Parse(JsonSerializer.Serialize(last.Value));
        Assert.Equal(2, final.RootElement.GetProperty("inspected").GetInt32());
        Assert.Equal(0, final.RootElement.GetProperty("verified").GetInt32());
        Assert.Equal(201, final.RootElement.GetProperty("unconfirmedVersions")[0].GetProperty("Id").GetInt32());
        Assert.Equal(JsonValueKind.Null, final.RootElement.GetProperty("nextAfterId").ValueKind);
        Assert.Equal(202, final.RootElement.GetProperty("throughId").GetInt32());
        var restarted = Assert.IsType<OkObjectResult>((await controller.GetCaseDocumentS3Coverage()).Result);
        using var restartedBody = JsonDocument.Parse(JsonSerializer.Serialize(restarted.Value));
        Assert.Equal(203, restartedBody.RootElement.GetProperty("throughId").GetInt32());
        var scoped = Assert.IsType<OkObjectResult>((await controller.GetCaseDocumentS3Coverage(caseId: anotherCase.Id)).Result);
        using var scopedBody = JsonDocument.Parse(JsonSerializer.Serialize(scoped.Value));
        Assert.Equal(1, scopedBody.RootElement.GetProperty("inspected").GetInt32());
        Assert.Equal(202, scopedBody.RootElement.GetProperty("unconfirmedVersions")[0].GetProperty("Id").GetInt32());
        Assert.IsType<BadRequestResult>((await controller.GetCaseDocumentS3Coverage(caseId: 0)).Result);
        Assert.IsType<BadRequestResult>((await controller.GetCaseDocumentS3Coverage(200, throughId: 199)).Result);
        Assert.IsType<BadRequestResult>((await controller.GetCaseDocumentS3Coverage(-1)).Result);
        settings.ProductReadEnabledClasses.Clear();
        Assert.IsType<ConflictObjectResult>((await controller.GetCaseDocumentS3Coverage()).Result);
    }

    private sealed class CoverageReader : IProductStorageReader
    {
        public Task<ProductStorageReadResult> OpenReadAsync(string source, long fileId, string logicalName,
            string contentType, CancellationToken cancellationToken) => throw new InvalidOperationException();

        public Task<IReadOnlyDictionary<int, DateTime>> GetVerifiedS3CopiesAsync(
            IReadOnlyCollection<ClientCaseDocument> documents, CancellationToken ct)
        {
            Assert.InRange(documents.Count, 1, 200);
            Assert.All(documents, document => Assert.Equal("document.pdf", document.OriginalFileName));
            return Task.FromResult<IReadOnlyDictionary<int, DateTime>>(documents.Where(document => document.Id == 1)
                .ToDictionary(document => document.Id, _ => DateTime.UnixEpoch));
        }
    }

    [Theory]
    [InlineData(true, true, true, 2, false, "s3Selected", "connectionMissing")]
    [InlineData(true, true, true, 2, true, "s3Selected", "capacityUnsupported")]
    [InlineData(false, true, true, 2, true, "managedWritesDisabled", null)]
    [InlineData(true, true, false, 1, true, "s3NotSelected", null)]
    [InlineData(true, true, true, 3, true, "invalidPolicy", null)]
    [InlineData(true, false, true, 2, true, "capacityChecksDisabled", null)]
    public async Task HealthReportsCaseDocumentS3AdmissionIssueWithoutProbingStorage(
        bool caseWritesEnabled, bool capacityChecksEnabled, bool writesS3, int requiredCopies,
        bool connectionConfigured, string expectedPolicy, string? expectedIssue)
    {
        await using var connection = new SqliteConnection("Data Source=:memory:");
        await connection.OpenAsync();
        await using var db = new PaymentContext(new DbContextOptionsBuilder<PaymentContext>().UseSqlite(connection).Options);
        await db.Database.EnsureCreatedAsync();
        var registry = new StorageProviderRegistry([new UnusedProvider(), new S3StorageProvider(null!)]);
        var settings = new StorageOrchestrationOptions
        {
            Enabled = true,
            UploadCapacityChecksEnabled = capacityChecksEnabled,
            ProductWriteEnabledClasses = caseWritesEnabled ? ["case-document"] : [],
            Policies = new()
            {
                ["case-document"] = new() { RequiredCopies = requiredCopies, WriteProviders = writesS3 ? ["local", "s3"] : ["local"] },
            },
        };
        if (connectionConfigured) settings.ProviderConnections["s3"] = "owned-fixture";
        var options = new SyntheticFixedOptions<StorageOrchestrationOptions>(settings);
        var controller = new StorageAdminController(new StoragePolicyService(options, registry), registry,
            new HealthSnapshot("healthy"), null!, null!, null!, null!, db, null!, options);
        var response = Assert.IsType<OkObjectResult>((await controller.GetHealth(default)).Result);
        using var body = JsonDocument.Parse(JsonSerializer.Serialize(response.Value));
        Assert.Equal(expectedPolicy, body.RootElement.GetProperty("caseDocumentS3Policy").GetString());
        Assert.Equal(expectedIssue, body.RootElement.GetProperty("caseDocumentS3AdmissionIssue").GetString());
        Assert.Equal(expectedIssue is null ? "healthy" : "degraded", body.RootElement.GetProperty("status").GetString());
    }

    [Fact]
    public async Task HealthCountsOnlyCurrentCaseDocumentS3CopyOperations()
    {
        await using var connection = new SqliteConnection("Data Source=:memory:");
        await connection.OpenAsync();
        await using var db = new PaymentContext(new DbContextOptionsBuilder<PaymentContext>().UseSqlite(connection).Options);
        await db.Database.EnsureCreatedAsync();
        var now = new DateTime(2026, 11, 14, 12, 0, 0, DateTimeKind.Utc);

        void Add(string status, DateTime createdAt, string provider = "s3", string kind = StorageOperationTypes.Replicate,
            string dataClass = "case-document", bool deleted = false, long generationNumber = 1)
        {
            var document = new StorageObject
            {
                DataClass = dataClass, OwnerType = dataClass, OwnerId = Guid.NewGuid().ToString("N"),
                CurrentGeneration = 1, IsDeleted = deleted
            };
            var generation = new StorageObjectGeneration { StorageObject = document, Generation = generationNumber, SizeBytes = 1, Sha256 = new string('a', 64) };
            db.StorageOperations.Add(new()
            {
                StorageObject = document, StorageObjectGeneration = generation, ProviderKey = provider,
                OperationType = kind, Status = status, CreatedAt = createdAt, IdempotencyKey = Guid.NewGuid().ToString("N")
            });
        }

        Add(StorageOperationStatuses.Running, now);
        Add(StorageOperationStatuses.Unknown, now.AddMinutes(-10), kind: StorageOperationTypes.Repair);
        Add(StorageOperationStatuses.DeadLetter, now.AddHours(-1));
        Add(StorageOperationStatuses.Succeeded, now.AddDays(-1));
        Add(StorageOperationStatuses.Pending, now.AddDays(-1), provider: "local");
        Add(StorageOperationStatuses.Pending, now.AddDays(-1), kind: StorageOperationTypes.Delete);
        Add(StorageOperationStatuses.Pending, now.AddDays(-1), dataClass: "task-file");
        Add(StorageOperationStatuses.Pending, now.AddDays(-1), deleted: true);
        Add(StorageOperationStatuses.Pending, now.AddDays(-1), generationNumber: 2);
        await db.SaveChangesAsync();

        var options = new SyntheticFixedOptions<StorageOrchestrationOptions>(new() { Enabled = true });
        var controller = new StorageAdminController(null!, new StorageProviderRegistry([new UnusedProvider()]),
            new HealthSnapshot("healthy"), null!, null!, null!, null!, db, null!, options);
        var result = Assert.IsType<OkObjectResult>((await controller.GetHealth(default)).Result);
        using var body = JsonDocument.Parse(JsonSerializer.Serialize(result.Value, new JsonSerializerOptions(JsonSerializerDefaults.Web)));
        var queue = body.RootElement.GetProperty("caseDocumentS3Queue");
        Assert.Equal(2, queue.GetProperty("pending").GetInt64());
        Assert.Equal(1, queue.GetProperty("deadLetter").GetInt64());
        Assert.False(queue.GetProperty("workerEnabled").GetBoolean());
        Assert.Equal(now.AddMinutes(-10), queue.GetProperty("oldestPendingAt").GetDateTime());
    }

    [Theory]
    [InlineData(StorageOperationStatuses.Pending, StorageReplicaStatuses.Available, "healthy", "degraded")]
    [InlineData(StorageOperationStatuses.Running, StorageReplicaStatuses.Available, "healthy", "degraded")]
    [InlineData(StorageOperationStatuses.Failed, StorageReplicaStatuses.Available, "healthy", "degraded")]
    [InlineData(StorageOperationStatuses.Unknown, StorageReplicaStatuses.Available, "healthy", "degraded")]
    [InlineData(StorageOperationStatuses.DeadLetter, StorageReplicaStatuses.Available, "healthy", "degraded")]
    [InlineData(StorageOperationStatuses.Succeeded, StorageReplicaStatuses.Pending, "healthy", "degraded")]
    [InlineData(StorageOperationStatuses.Succeeded, StorageReplicaStatuses.Missing, "healthy", "degraded")]
    [InlineData(StorageOperationStatuses.Succeeded, StorageReplicaStatuses.Suspect, "healthy", "degraded")]
    [InlineData(StorageOperationStatuses.Succeeded, StorageReplicaStatuses.Corrupt, "healthy", "degraded")]
    [InlineData(StorageOperationStatuses.Succeeded, StorageReplicaStatuses.RepairPending, "healthy", "degraded")]
    [InlineData(StorageOperationStatuses.Succeeded, StorageReplicaStatuses.DeletePending, "healthy", "degraded")]
    [InlineData(StorageOperationStatuses.Succeeded, StorageReplicaStatuses.RetainedCorrupt, "healthy", "degraded")]
    [InlineData(StorageOperationStatuses.Succeeded, StorageReplicaStatuses.Available, "open", "degraded")]
    [InlineData(StorageOperationStatuses.Succeeded, StorageReplicaStatuses.Available, "halfOpen", "degraded")]
    [InlineData("unexpected", StorageReplicaStatuses.Available, "healthy", "degraded")]
    [InlineData(StorageOperationStatuses.Succeeded, "unexpected", "healthy", "degraded")]
    [InlineData(StorageOperationStatuses.Succeeded, StorageReplicaStatuses.Available, "unexpected", "degraded")]
    [InlineData(StorageOperationStatuses.Succeeded, StorageReplicaStatuses.Available, "healthy", "healthy")]
    [InlineData(StorageOperationStatuses.Succeeded, StorageReplicaStatuses.Deleted, "healthy", "healthy")]
    public async Task HealthDoesNotHideOutstandingWorkOrUnhealthyProviders(
        string operationStatus, string replicaStatus, string providerState, string expected)
    {
        await using var connection = new SqliteConnection("Data Source=:memory:");
        await connection.OpenAsync();
        var commandCount = 0;
        await using var db = new PaymentContext(new DbContextOptionsBuilder<PaymentContext>().UseSqlite(connection)
            .LogTo(_ => commandCount++, [RelationalEventId.CommandExecuted]).Options);
        await db.Database.EnsureCreatedAsync();
        var entry = new StorageObject
        {
            DataClass = "task-file",
            OwnerType = "task-file",
            OwnerId = "42",
            CurrentGeneration = 1,
            IsDeleted = replicaStatus == StorageReplicaStatuses.Deleted
        };
        var generation = new StorageObjectGeneration { StorageObject = entry, Generation = 1, SizeBytes = 1, Sha256 = new string('a', 64) };
        entry.Generations.Add(generation);
        generation.Replicas.Add(new()
        {
            ProviderKey = "local",
            Locator = "owned-health-probe",
            Status = replicaStatus,
            SizeBytes = 1,
            Sha256 = generation.Sha256
        });
        db.StorageObjects.Add(entry);
        db.StorageOperations.Add(new()
        {
            StorageObject = entry,
            StorageObjectGeneration = generation,
            OperationType = StorageOperationTypes.Replicate,
            ProviderKey = "local",
            IdempotencyKey = Guid.NewGuid().ToString("N"),
            Status = operationStatus
        });
        await db.SaveChangesAsync();
        commandCount = 0;
        var controller = new StorageAdminController(null!, new StorageProviderRegistry([new UnusedProvider()]),
            new HealthSnapshot(providerState), null!, null!, null!, null!, db, null!);
        var response = Assert.IsType<OkObjectResult>((await controller.GetHealth(CancellationToken.None)).Result);
        using var body = JsonDocument.Parse(JsonSerializer.Serialize(response.Value));
        Assert.Equal(expected, body.RootElement.GetProperty("status").GetString());
        Assert.Equal(1, body.RootElement.GetProperty("operationCounts").GetProperty(operationStatus).GetInt32());
        Assert.Equal(1, body.RootElement.GetProperty("replicaCounts").GetProperty(replicaStatus).GetInt32());
        Assert.Equal(0, body.RootElement.GetProperty("pendingCapacityReservations").GetInt32());
        Assert.Equal(0, body.RootElement.GetProperty("pendingStageCapacityReservations").GetInt32());
        Assert.Equal(4, commandCount);
    }

    [Fact]
    public async Task HealthFlagsOldPendingCapacityReservationButNotRecentUpload()
    {
        await using var connection = new SqliteConnection("Data Source=:memory:");
        await connection.OpenAsync();
        await using var db = new PaymentContext(new DbContextOptionsBuilder<PaymentContext>().UseSqlite(connection).Options);
        await db.Database.EnsureCreatedAsync();
        var now = DateTime.UtcNow;
        var reservation = new StorageCapacityReservation
        {
            IdempotencyKey = "stage:" + new string('a', 64),
            ResourceKey = "[\"local\",null]",
            GroupId = "local-test",
            BindingHash = new string('b', 64),
            Bytes = 4,
            ObjectId = Guid.NewGuid(),
            LocalLocator = ".task-uploads/recent.tmp",
            CreatedAt = now,
            UpdatedAt = now
        };
        db.StorageCapacityReservations.Add(reservation);
        await db.SaveChangesAsync();
        var controller = new StorageAdminController(null!, new StorageProviderRegistry([new UnusedProvider()]),
            new HealthSnapshot("healthy"), null!, null!, null!, null!, db, null!);
        async Task<JsonDocument> ReadAsync()
        {
            var response = Assert.IsType<OkObjectResult>((await controller.GetHealth(CancellationToken.None)).Result);
            return JsonDocument.Parse(JsonSerializer.Serialize(response.Value));
        }
        using (var recent = await ReadAsync())
        {
            Assert.Equal("healthy", recent.RootElement.GetProperty("status").GetString());
            Assert.Equal(1, recent.RootElement.GetProperty("pendingCapacityReservations").GetInt32());
            Assert.Equal(1, recent.RootElement.GetProperty("pendingStageCapacityReservations").GetInt32());
        }
        db.StorageCapacityReservations.Add(new StorageCapacityReservation
        {
            IdempotencyKey = "upload:" + new string('c', 64),
            ResourceKey = "[\"local\",null]",
            GroupId = "local-test",
            BindingHash = new string('d', 64),
            Bytes = 8,
            ObjectId = Guid.NewGuid(),
            LocalLocator = "ordinary.tmp",
            CreatedAt = now,
            UpdatedAt = now
        });
        await db.SaveChangesAsync();
        using (var mixed = await ReadAsync())
        {
            Assert.Equal(2, mixed.RootElement.GetProperty("pendingCapacityReservations").GetInt32());
            Assert.Equal(1, mixed.RootElement.GetProperty("pendingStageCapacityReservations").GetInt32());
        }
        var old = now.AddHours(-1);
        reservation.CreatedAt = old;
        reservation.UpdatedAt = old;
        await db.SaveChangesAsync();
        using var stale = await ReadAsync();
        Assert.Equal("degraded", stale.RootElement.GetProperty("status").GetString());
        Assert.Equal(2, stale.RootElement.GetProperty("pendingCapacityReservations").GetInt32());
        Assert.Equal(1, stale.RootElement.GetProperty("pendingStageCapacityReservations").GetInt32());
        Assert.Equal(old, stale.RootElement.GetProperty("oldestStageCapacityReservationAt").GetDateTime());
    }

    [Fact]
    public async Task StageRecoveryEndpointDefaultsToPreviewAndRejectsUnsafeBatchLimits()
    {
        var stages = new RecoveryStub();
        var controller = new StorageAdminController(null!, new StorageProviderRegistry([new UnusedProvider()]),
            new HealthSnapshot("healthy"), null!, null!, null!, stages, null!, null!);
        Assert.IsType<BadRequestObjectResult>((await controller.ReconcileStages(true, 0, 10)).Result);
        Assert.IsType<BadRequestObjectResult>((await controller.ReconcileStages(true, 100, 9)).Result);
        Assert.Equal(0, stages.Calls);
        var preview = Assert.IsType<OkObjectResult>((await controller.ReconcileStages()).Result);
        Assert.IsType<StorageStageRecoveryReport>(preview.Value);
        Assert.False(stages.Apply);
        Assert.Equal(100, stages.Limit);
        Assert.Equal(TimeSpan.FromMinutes(10), stages.MinimumAge);
        Assert.Equal(1, stages.Calls);
    }

    [Fact]
    public void HealthEndpointRemainsAdministratorOnly()
    {
        var authorization = Assert.Single(typeof(StorageAdminController).GetCustomAttributes(typeof(AuthorizeAttribute), true)
            .Cast<AuthorizeAttribute>());
        Assert.Equal("Admin", authorization.Policy);
    }

    private sealed class HealthSnapshot(string state) : IStorageProviderHealthTracker
    {
        public bool CanAttempt(string providerKey) => throw new NotSupportedException();
        public void Record(string providerKey, StorageOperationStatus status, string? error = null) => throw new NotSupportedException();
        public IReadOnlyList<StorageProviderHealthSnapshot> Snapshot(IEnumerable<string> providerKeys)
        {
            Assert.Equal("local", Assert.Single(providerKeys));
            return [new("local", state, state == "healthy" ? 0 : 3, null, null, null, null)];
        }
    }

    private sealed class RecoveryStub : IStorageStageCapacityService
    {
        public Task<StorageStageCapacityTicket> ConfirmPhysicalSizeAsync(StorageStageCapacityTicket ticket, long actualSizeBytes, CancellationToken ct)
            => throw new NotSupportedException("Written-size confirmation is outside this fixture scope.");

        public int Calls { get; private set; }
        public bool Apply { get; private set; }
        public int Limit { get; private set; }
        public TimeSpan MinimumAge { get; private set; }
        public Task<StorageStageRecoveryReport> ReconcilePendingAsync(bool apply, int limit,
            TimeSpan minimumAge, CancellationToken ct, string? afterKey = null)
        {
            Calls++;
            Apply = apply;
            Limit = limit;
            MinimumAge = minimumAge;
            return Task.FromResult(new StorageStageRecoveryReport(0, 0, 0, 0, false, []));
        }
        public Task<(StorageStageCapacityTicket? Ticket, string? Error)> ReserveAsync(
            string uploadIdentity, string absolutePath, long sizeBytes, CancellationToken ct)
            => throw new NotSupportedException();
        public Task<(StorageStageCapacityTicket? Ticket, string? Error)> ReserveCompatibilityAsync(
            string uploadIdentity, string absolutePath, long sizeBytes, string rootAlias, CancellationToken ct)
            => throw new NotSupportedException();
        public Task SettlePhysicalAsync(StorageStageCapacityTicket ticket, CancellationToken ct)
            => throw new NotSupportedException();
        public Task ReleaseAsync(StorageStageCapacityTicket ticket, CancellationToken ct)
            => throw new NotSupportedException();
    }

    private sealed class UnusedProvider : IStorageProvider
    {
        public string Key => "local";
        public StorageProviderCapabilities Capabilities { get; } = new(true, true, true, true, false, false, false, false, false);
        public Task<StorageObjectMetadata> HeadAsync(string locator, CancellationToken cancellationToken) => throw new NotSupportedException();
        public Task<StorageReadResult> OpenReadAsync(string locator, CancellationToken cancellationToken) => throw new NotSupportedException();
        public Task<StorageWriteResult> PutAsync(StorageWriteRequest request, CancellationToken cancellationToken) => throw new NotSupportedException();
        public Task<StorageDeleteResult> DeleteAsync(string locator, CancellationToken cancellationToken) => throw new NotSupportedException();
    }
}
