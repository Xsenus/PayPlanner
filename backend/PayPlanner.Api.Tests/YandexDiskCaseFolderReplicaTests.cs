using System.Data;
using System.Net;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Storage;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed partial class YandexDiskControllerTests
{
    [Theory]
    [InlineData("bound account")]
    [InlineData("connection alias")]
    [InlineData("wrong account")]
    [InlineData("wrong folder")]
    [InlineData("undispatched")]
    [InlineData("damaged receipt")]
    [InlineData("sealed during download")]
    [InlineData("untracked")]
    public async Task CaseFolder_UsesRecordedReplicaScopeForListingAndDownload(string scenario)
    {
        await using var scope = await CreateDbScopeAsync();
        var db = scope.Db;
        var user = await SeedCaseFolderUserAsync(db, canEditCases: true, canEditDisk: true);
        var item = await SeedFolderCaseAsync(db, user);
        var wire = new CaseFolderWire();
        using var http = new HttpClient(wire);
        var disk = new YandexDiskService(db, http);
        var connection = await SeedCaseFolderConnectionAsync(disk);
        var controller = CreateCaseFolderController(db, disk, CreateUserPrincipal(user.Id));
        var bound = await controller.BindCaseFolder(item.Id,
            new() { ConnectionId = connection.Id, FolderPath = "Cases/First" }, default);
        var version = Assert.IsType<CaseYandexDiskBindingDto>(Assert.IsType<OkObjectResult>(bound.Result).Value).Version;
        const string folder = "disk:/PayPlanner/Cases/First";
        var id = Guid.NewGuid();
        var key = Guid.NewGuid();
        var name = CaseFolderReplicaPlan.FileName(id);
        var copyConnection = scenario == "connection alias" ? "old-alias" : connection.Id;
        var account = scenario == "wrong account" ? "938475610" : wire.AccountUid;
        var destination = scenario == "wrong folder" ? "disk:/PayPlanner/Cases/Other" : folder;
        var plan = new CaseFolderReplicaPlan(CaseFolderReplicaPlan.LocatorFor(copyConnection, id), "local", "synthetic-original",
            item.Id, user.Id, key, version, new(copyConnection, account, destination), 8, new string('a', 64),
            MayHaveDispatched: scenario is not ("undispatched" or "sealed during download"));
        var jsonOptions = new JsonSerializerOptions(JsonSerializerDefaults.Web);
        if (scenario != "untracked")
        {
            db.StorageOperations.Add(new StorageOperation
            {
                Id = id,
                StorageObject = new() { DataClass = "case-document", LogicalName = "synthetic" },
                OperationType = StorageOperationTypes.ReplicateCaseFolder,
                ProviderKey = "yandex-disk",
                ConnectionId = copyConnection,
                IdempotencyKey = StorageObjectService.BuildOperationKey($"case-document:{item.Id}:{user.Id}:{key:N}", "yandex-disk"),
                PayloadJson = scenario == "damaged receipt" ? "{" : JsonSerializer.Serialize(plan, jsonOptions),
            });
            await db.SaveChangesAsync();
        }

        wire.ListedPath = $"{folder}/{name}";
        var response = await controller.ListCaseFolder(item.Id, null);
        var page = Assert.IsType<CaseYandexDiskListingDto>(Assert.IsType<OkObjectResult>(response.Result).Value).Page;
        var hidden = scenario is "bound account" or "connection alias" or "damaged receipt";
        if (hidden) Assert.Empty(page.Items);
        else Assert.Equal(name, Assert.Single(page.Items).Name);
        Assert.Equal(1, page.Total);

        if (scenario == "sealed during download")
        {
            var newJson = JsonSerializer.Serialize(plan with { MayHaveDispatched = true }, jsonOptions);
            wire.BeforeDownload = () => db.StorageOperations.Where(operation => operation.Id == id)
                .ExecuteUpdateAsync(update => update.SetProperty(operation => operation.PayloadJson, newJson));
        }

        wire.Requests.Clear();
        var download = await controller.DownloadCaseFolderFile(item.Id, version, name, default);
        if (hidden)
        {
            Assert.IsType<NotFoundObjectResult>(download);
            Assert.Equal("/v1/disk?fields=user.uid", Assert.Single(wire.Requests).Url);
        }
        else if (scenario == "sealed during download")
        {
            Assert.IsType<NotFoundObjectResult>(download);
            Assert.True(wire.LastDownload?.Disposed);
        }
        else
        {
            var file = Assert.IsType<FileStreamResult>(download);
            Assert.Equal(name, file.FileDownloadName);
            await file.FileStream.DisposeAsync();
        }
    }

    [Theory]
    [InlineData("delayed visibility")]
    [InlineData("different account")]
    [InlineData("rebound before retry")]
    [InlineData("rebound during read")]
    [InlineData("edit revoked during read")]
    [InlineData("invalid retained plan")]
    [InlineData("changed capacity receipt")]
    public async Task CaseFolderReplica_RecoversOnlyTheSameConfirmedCopy(string scenario)
    {
        const string invalidPlan = "{";
        await using var scope = await CreateDbScopeAsync();
        var db = scope.Db;
        var user = await SeedCaseFolderUserAsync(db, canEditCases: true, canEditDisk: true);
        var item = await SeedFolderCaseAsync(db, user);
        var wire = new CaseFolderReplicaWire();
        using var http = new HttpClient(wire);
        var disk = new YandexDiskService(db, http);
        var connection = await SeedCaseFolderConnectionAsync(disk);
        var now = new CaseFolderReplicaClock();
        var bytes = "Owned case document"u8.ToArray();
        var sha = Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant();
        var key = Guid.NewGuid();
        var uploadKey = $"case-document:{item.Id}:{user.Id}:{key:N}";
        var binding = new CaseYandexFolderBinding
        {
            ClientCaseId = item.Id,
            ConnectionId = connection.Id,
            AccountUid = wire.AccountUid,
            FolderPath = CaseFolderReplicaWire.FolderPath,
            Version = Guid.NewGuid()
        };
        db.CaseYandexFolderBindings.Add(binding);
        var storageObject = new StorageObject
        {
            DataClass = "case-document",
            OwnerType = "case-document",
            OwnerId = $"upload:case:{item.Id}:{user.Id}:{key:N}",
            LogicalName = "owned.txt",
            ContentType = "text/plain",
            CurrentGeneration = 1,
            Version = 1
        };
        var generation = new StorageObjectGeneration
        {
            StorageObject = storageObject,
            Generation = 1,
            SizeBytes = bytes.Length,
            Sha256 = sha,
            CreatedByUserId = user.Id
        };
        var copy = new StorageOperation
        {
            StorageObject = storageObject,
            StorageObjectGeneration = generation,
            OperationType = StorageOperationTypes.ReplicateCaseFolder,
            ProviderKey = "yandex-disk",
            ConnectionId = connection.Id,
            IdempotencyKey = StorageObjectService.BuildOperationKey(uploadKey, "yandex-disk")
        };
        var targetLocator = CaseFolderReplicaPlan.LocatorFor(connection.Id, copy.Id);
        var original = $"case-document/{storageObject.Id:N}/1/owned.txt";
        var plan = new CaseFolderReplicaPlan(targetLocator, "local", original, item.Id, user.Id, key, binding.Version,
            new(connection.Id, binding.AccountUid, binding.FolderPath), bytes.Length, sha);
        copy.PayloadJson = JsonSerializer.Serialize(plan, new JsonSerializerOptions(JsonSerializerDefaults.Web));
        wire.FilePath = $"{binding.FolderPath}/{copy.Id:N}.bin";
        generation.Replicas.Add(new StorageReplica
        {
            ProviderKey = "local",
            Locator = original,
            Status = StorageReplicaStatuses.Available,
            SizeBytes = bytes.Length,
            Sha256 = sha
        });
        generation.Replicas.Add(new StorageReplica
        {
            ProviderKey = "yandex-disk",
            ConnectionId = connection.Id,
            Locator = targetLocator,
            SizeBytes = bytes.Length,
            Sha256 = sha
        });
        var intent = new ManagedCaseDocumentUploadService.UploadIntent(item.Id, user.Id, user.FullName, key, null,
            Guid.NewGuid().ToString("N"), 1, "owned.txt", "text/plain", "Документ", "Подготовлен", bytes.Length, sha,
            now.GetUtcNow().UtcDateTime, CaseFolder: plan.GetTarget());
        db.StorageOperations.AddRange(copy, new StorageOperation
        {
            StorageObject = storageObject,
            StorageObjectGeneration = generation,
            OperationType = "commit",
            Status = StorageOperationStatuses.Succeeded,
            IdempotencyKey = StorageObjectService.GetCommitOperationKey(uploadKey),
            PayloadJson = JsonSerializer.Serialize(intent, new JsonSerializerOptions(JsonSerializerDefaults.Web))
        });
        var resourceKey = StorageCapacityAdmission.ResourceKey("yandex-disk", connection.Id);
        var capacityReceipt = new StorageCapacityReservation
        {
            IdempotencyKey = StorageObjectService.GetCapacityReservationKey(uploadKey),
            ResourceKey = resourceKey,
            GroupId = YandexDiskStorageProvider.CapacityGroupId(wire.AccountUid),
            BindingHash = sha,
            Status = StorageCapacityReservationStatuses.Released,
            Bytes = bytes.Length,
            ObjectId = storageObject.Id,
            LocalLocator = original,
            ReleasedAt = now.GetUtcNow().UtcDateTime
        };
        db.StorageCapacityReservations.Add(capacityReceipt);
        await db.SaveChangesAsync();

        var config = new SyntheticFixedOptions<StorageOrchestrationOptions>(new()
        {
            WorkerMaxAttempts = 1,
            ProviderConnections = new() { ["yandex-disk"] = connection.Id }
        });
        var local = new CaseFolderOriginalProvider(original, bytes);
        var providers = new StorageProviderRegistry([local, new YandexDiskStorageProvider(disk)]);
        var processor = new StorageOperationProcessor(db, providers, config, now, NullLogger<StorageOperationProcessor>.Instance);
        var epoch = await db.StorageCapacityEpochs.AsNoTracking().Select(e => e.Version).SingleAsync();

        Assert.Equal(1, (await processor.ProcessBatchAsync("initial", default)).Unknown);
        Assert.Equal(1, wire.PutCalls);
        Assert.Equal(bytes, wire.SavedBytes);
        await AssertWaitingAsync();
        await AssertQuotaDebtAsync(reject: false);

        if (scenario == "different account") wire.AccountUid = "8888";
        if (scenario == "rebound before retry") await RebindAsync();
        if (scenario == "rebound during read") wire.BeforeRead = RebindAsync;
        if (scenario == "edit revoked during read") wire.BeforeRead = () => db.RolePermissions
            .Where(permission => permission.RoleId == user.RoleId && permission.Section == RolePermissionCatalog.Cases)
            .ExecuteUpdateAsync(set => set.SetProperty(permission => permission.CanEdit, false));
        if (scenario == "invalid retained plan")
            Assert.Equal(1, await db.StorageOperations.Where(o => o.Id == copy.Id)
                .ExecuteUpdateAsync(set => set.SetProperty(o => o.PayloadJson, invalidPlan)));
        if (scenario == "changed capacity receipt")
            Assert.Equal(1, await db.StorageCapacityReservations.Where(r =>
                    r.IdempotencyKey == capacityReceipt.IdempotencyKey && r.ResourceKey == resourceKey)
                .ExecuteUpdateAsync(set => set.SetProperty(r => r.GroupId, YandexDiskStorageProvider.CapacityGroupId("8888"))));
        wire.HideFile = scenario == "delayed visibility";
        var accountChecks = wire.AccountChecks;
        now.Advance();
        Assert.Equal(1, (await processor.ProcessBatchAsync("retry", default)).Unknown);
        Assert.Equal(1, wire.PutCalls);
        await AssertWaitingAsync(scenario == "invalid retained plan");
        Assert.Equal(scenario is "rebound during read" or "edit revoked during read" ? 1 : 0, wire.FileReads);
        if (scenario == "different account")
        {
            Assert.Equal(accountChecks + 1, wire.AccountChecks);
            Assert.Equal(0, wire.DownloadLinks);
        }
        if (scenario is "rebound before retry" or "invalid retained plan" or "changed capacity receipt")
            Assert.Equal(accountChecks, wire.AccountChecks);
        await AssertQuotaDebtAsync(reject: scenario is "different account" or "changed capacity receipt");

        if (scenario == "delayed visibility")
        {
            wire.HideFile = false;
            now.Advance();
            Assert.Equal(1, (await processor.ProcessBatchAsync("confirmed", default)).Succeeded);
            Assert.Equal(1, wire.PutCalls);
            Assert.Equal(1, wire.FileReads);
            var replica = await db.StorageReplicas.AsNoTracking().SingleAsync(r => r.Locator == targetLocator);
            Assert.Equal(StorageReplicaStatuses.Available, replica.Status);
            Assert.Equal(sha, replica.Sha256);
            Assert.NotNull(replica.LastVerifiedAt);
            Assert.Equal(epoch + 1, await db.StorageCapacityEpochs.AsNoTracking().Select(e => e.Version).SingleAsync());
            Assert.Empty(await StorageCapacityAdmission.ReadPendingCopyGroupsAsync(db, default));
            await AssertQuotaDebtAsync(reject: false, settled: true);
        }

        Assert.Equal(1, local.Reads);
        Assert.Equal(bytes, wire.SavedBytes);
        Assert.Equal(StorageReplicaStatuses.Available,
            (await db.StorageReplicas.AsNoTracking().SingleAsync(r => r.Locator == original)).Status);
        Assert.False(await db.ClientCaseDocuments.AnyAsync());

        Task RebindAsync()
        {
            var version = Guid.NewGuid();
            return db.CaseYandexFolderBindings.Where(b => b.ClientCaseId == item.Id)
                .ExecuteUpdateAsync(set => set.SetProperty(b => b.Version, version));
        }

        async Task AssertWaitingAsync(bool invalidReceipt = false)
        {
            var operation = await db.StorageOperations.AsNoTracking().SingleAsync(o => o.Id == copy.Id);
            Assert.Equal(StorageOperationStatuses.Unknown, operation.Status);
            if (invalidReceipt) Assert.Equal(invalidPlan, operation.PayloadJson);
            else
            {
                var payload = JsonSerializer.Deserialize<CaseFolderReplicaPlan>(operation.PayloadJson!, new JsonSerializerOptions(JsonSerializerDefaults.Web));
                Assert.Equal(plan with { MayHaveDispatched = true }, payload);
            }
            var replica = await db.StorageReplicas.AsNoTracking().SingleAsync(r => r.Locator == targetLocator);
            Assert.Equal(StorageReplicaStatuses.Pending, replica.Status);
            Assert.Null(replica.LastVerifiedAt);
            Assert.Equal(epoch, await db.StorageCapacityEpochs.AsNoTracking().Select(e => e.Version).SingleAsync());
            var debt = Assert.Single(await StorageCapacityAdmission.ReadPendingCopyGroupsAsync(db, default));
            Assert.Equal("yandex-disk", debt.ProviderKey);
            Assert.Equal(connection.Id, debt.ConnectionId);
            Assert.Equal(0L, debt.Invalid);
            Assert.Equal((decimal?)bytes.Length, debt.Bytes);
            Assert.True(debt.HasBoundCaseFolderCopy);
        }

        async Task AssertQuotaDebtAsync(bool reject, bool settled = false)
        {
            var observed = await StorageCapacityAdmission.ObserveAsync(db, providers, [("yandex-disk", connection.Id)], 0, default);
            Assert.Null(observed.Error);
            Assert.Equal(YandexDiskStorageProvider.CapacityGroupId(wire.AccountUid), observed.Resources[resourceKey].GroupId);
            await using var transaction = await db.Database.BeginTransactionAsync(IsolationLevel.Serializable);
            var debt = await StorageCapacityAdmission.ReadDebtAsync(db, observed, default);
            Assert.Equal(reject ? "Pending case folder copy has invalid or changed capacity authority." : null, debt.Error);
            if (reject || settled)
            {
                Assert.Empty(debt.Demands);
                return;
            }
            Assert.Collection(debt.Demands,
                demand => { Assert.Equal(resourceKey, demand.ResourceKey); Assert.Equal((long)bytes.Length, demand.Bytes); },
                demand => { Assert.Equal(StorageCapacityAdmission.SpoolResourceKey, demand.ResourceKey); Assert.Equal((long)bytes.Length, demand.Bytes); });
        }
    }

    internal sealed class CaseFolderReplicaClock : TimeProvider
    {
        private DateTimeOffset now = DateTimeOffset.UtcNow;
        public override DateTimeOffset GetUtcNow() => now;
        public void Advance() => now = now.AddHours(2);
    }

    private sealed class CaseFolderOriginalProvider(string locator, byte[] bytes) : IStorageProvider
    {
        public string Key => "local";
        public int Reads { get; private set; }
        public StorageProviderCapabilities Capabilities { get; } = new(true, false, false, false, false, false, false, false, false);

        public Task<StorageReadResult> OpenReadAsync(string requested, CancellationToken ct)
        {
            Assert.Equal(locator, requested);
            Reads++;
            return Task.FromResult(new StorageReadResult(StorageOperationStatus.Succeeded, requested, new MemoryStream(bytes, writable: false), bytes.Length));
        }

        public Task<StorageWriteResult> PutAsync(StorageWriteRequest request, CancellationToken ct) => throw new InvalidOperationException();
        public Task<StorageObjectMetadata> HeadAsync(string requested, CancellationToken ct) => throw new InvalidOperationException();
        public Task<StorageDeleteResult> DeleteAsync(string requested, CancellationToken ct) => throw new InvalidOperationException();
    }

    internal sealed class CaseFolderReplicaWire : HttpMessageHandler
    {
        public const string FolderPath = "disk:/PayPlanner/Существующая папка/  ";
        public string AccountUid { get; set; } = "128280859";
        public string FilePath { get; set; } = "";
        public bool HideFile { get; set; }
        public Func<Task>? BeforeRead { get; set; }
        public byte[]? ReadBytes { get; set; }
        public byte[]? SavedBytes { get; private set; }
        public int PutCalls { get; private set; }
        public int DownloadLinks { get; private set; }
        public int FileReads { get; private set; }
        public int AccountChecks { get; private set; }

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            var uri = Assert.IsType<Uri>(request.RequestUri);
            var query = QueryHelpers.ParseQuery(uri.Query);
            if (uri.Host == "cloud-api.yandex.net")
            {
                Assert.Equal(HttpMethod.Get, request.Method);
                Assert.Equal("OAuth", request.Headers.Authorization?.Scheme);
                switch (uri.AbsolutePath)
                {
                    case "/v1/disk":
                        AccountChecks++;
                        return Json(new { user = new { uid = AccountUid }, total_space = 1024 * 1024, used_space = 0 });
                    case "/v1/disk/resources":
                        Assert.Equal(FolderPath, query["path"].ToString());
                        return Json(new { path = FolderPath, type = "dir", _embedded = new { limit = 1, offset = 0, total = 0, items = Array.Empty<object>() } });
                    case "/v1/disk/resources/upload":
                        Assert.Equal(FilePath, query["path"].ToString());
                        Assert.Equal("false", query["overwrite"].ToString());
                        return Json(new { href = "https://owned.example.test/put" });
                    case "/v1/disk/resources/download":
                        Assert.Equal(FilePath, query["path"].ToString());
                        DownloadLinks++;
                        return HideFile ? new(HttpStatusCode.NotFound) : Json(new { href = "https://owned.example.test/read" });
                }
            }
            Assert.Equal("owned.example.test", uri.Host);
            if (uri.AbsolutePath == "/put")
            {
                Assert.Equal(HttpMethod.Put, request.Method);
                PutCalls++;
                SavedBytes = await request.Content!.ReadAsByteArrayAsync(ct);
                throw new HttpRequestException("Owned PUT acknowledgement lost after saving bytes.");
            }
            Assert.Equal("/read", uri.AbsolutePath);
            Assert.Equal(HttpMethod.Get, request.Method);
            FileReads++;
            if (BeforeRead is not null) await BeforeRead();
            var bytes = ReadBytes ?? Assert.IsType<byte[]>(SavedBytes);
            var content = new ByteArrayContent(bytes);
            content.Headers.ContentLength = bytes.Length;
            return new(HttpStatusCode.OK) { Content = content };
        }

        private static HttpResponseMessage Json(object value) => new(HttpStatusCode.OK) { Content = JsonContent.Create(value) };
    }
}
