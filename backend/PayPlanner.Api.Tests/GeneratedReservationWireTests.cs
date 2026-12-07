using System.Net;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Controllers.V2;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services.LegalIntegrations.Models;
using PayPlanner.Api.Services.Storage;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed partial class ManagedCaseDocumentWireTests
{
    private const string BeforeCommitReadOnlyLongPath = "before-commit-readonly-long-path";

    private static bool StopsDuringGeneratedPublication(string failure)
        => failure is "before-commit" or "after-commit" or BeforeCommitReadOnlyLongPath;

    [Theory]
    [InlineData("template", false, false)]
    [InlineData("work-order", false, false)]
    [InlineData("court", false, false)]
    [InlineData("template", true, false)]
    [InlineData("work-order", true, false)]
    [InlineData("court", true, false)]
    [InlineData("template", true, true)]
    [InlineData("work-order", true, true)]
    [InlineData("court", true, true)]
    public async Task RealHttpGeneratedReservationLostLocalAckRecoversFrozenBytesWithYandexGateAcrossRestart(
        string kind, bool stopBeforeAck, bool postgres)
    {
        SudrfCourtCaseData Court(string summary) => new()
        {
            SourceUrl = SyntheticYandexHostingStartup.CourtUrl,
            Instance = "appeal",
            CourtName = "Синтетический суд",
            CaseNumber = "OWNED-42",
            CourtActs = [new SudrfCourtAct { Title = "Апелляционное определение",
                ActDate = new DateTime(2026, 10, 1), SourceUrl = SyntheticYandexHostingStartup.CourtUrl, Summary = summary }]
        };
        await using var endpoint = await LoopbackYandexDiskEndpoint.StartAsync();
        await using var runtime = await SyntheticWritableBackendProcess.StartAsync(
            template: postgres ? null : sqliteTemplate, postgresTemplate: postgres ? postgresTemplate : null,
            workerEnabled: true, uploadCapacityChecks: true, yandexCopy: endpoint,
            courtSource: kind == "court" ? Court("Original court summary") : null, localAckFault: true);
        var caseId = await LoginAndCreateCaseAsync(runtime);
        await using (var seed = runtime.OpenDatabase())
        {
            var clientCase = await seed.ClientCases.SingleAsync(c => c.Id == caseId);
            clientCase.CaseType = "Гражданское";
            if (kind == "court") clientCase.CourtUrl = SyntheticYandexHostingStartup.CourtUrl;
            if (kind == "work-order") seed.ClientCaseWorkOrders.Add(new ClientCaseWorkOrder
            { ClientCaseId = caseId, Title = "Original reserved work order", Status = "approved" });
            if (kind == "template") seed.SystemSettings.Add(new SystemSetting
            {
                Key = "cases.documentTemplates",
                Value = "{\"templates\":[{\"key\":\"custom\",\"label\":\"Original reserved template\",\"caseTypes\":[\"Гражданское\"]}]}"
            });
            await seed.SaveChangesAsync();
        }
        await File.WriteAllTextAsync(Path.Combine(runtime.Root, SyntheticYandexHostingStartup.LocalFaultFile),
            stopBeforeAck ? "pause-before-ack" : "owned");
        var key = Guid.NewGuid();
        using (var request = new HttpRequestMessage(HttpMethod.Post, $"/api/v2/cases/{caseId}/" + (kind switch
        { "court" => "court-sync/run", "work-order" => "work-order/generate-document", _ => "documents/generate-template" })))
        {
            request.Headers.Add("X-Upload-Key", key.ToString("D"));
            if (kind == "template") request.Content = JsonContent.Create(new { templateKey = "custom", documentType = "Иск", status = "Подготовлен" });
            var generation = runtime.Client.SendAsync(request);
            if (stopBeforeAck)
            {
                var ready = Path.Combine(runtime.Root, SyntheticYandexHostingStartup.LocalPutPausedFile);
                using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(15));
                while (!File.Exists(ready) && !generation.IsCompleted) await Task.Delay(50, timeout.Token);
                Assert.True(File.Exists(ready), "The child did not pause after writing the original.");
                Assert.False(generation.IsCompleted);
                var (stageKey, stagePath, stageBytes) = await ReadAndAgeTemporaryStageAsync(runtime);
                var neighbor = Path.Combine(Path.GetDirectoryName(stagePath)!, $"{Guid.NewGuid():N}.tmp");
                await File.WriteAllBytesAsync(neighbor, stageBytes);
                var active = await ReconcileGeneratedStagesAsync(runtime, apply: true);
                Assert.Equal(0, active.Removed);
                Assert.Equal("writerNotProvenStopped", Assert.Single(active.Items, item => item.Key == stageKey).Status);
                Assert.Equal(stageBytes, await File.ReadAllBytesAsync(stagePath));

                await runtime.RestartAsync(TimeSpan.Zero);
                await Assert.ThrowsAnyAsync<HttpRequestException>(async () =>
                {
                    using var unexpected = await generation;
                });

                var stopped = await ReconcileGeneratedStagesAsync(runtime);
                Assert.Equal(1, stopped.Eligible);
                Assert.Equal("eligibleAbandonedGeneratedStage", Assert.Single(stopped.Items, item => item.Key == stageKey).Status);
                Assert.Equal(stageBytes, await File.ReadAllBytesAsync(stagePath));
                var markers = await runtime.Client.PostAsync("/api/storage/capacity/stages/markers/reconcile?apply=true", null);
                using (markers)
                {
                    markers.EnsureSuccessStatusCode();
                    var report = Assert.IsType<StorageStageWriterMarkerRecoveryReport>(
                        await markers.Content.ReadFromJsonAsync<StorageStageWriterMarkerRecoveryReport>());
                    Assert.Equal("generatedCaseStageRetained", Assert.Single(report.Items, item => item.Key == stageKey).Status);
                }

                File.Move(stagePath, stagePath + ".held");
                await File.WriteAllBytesAsync(stagePath, stageBytes);
                var replaced = await ReconcileGeneratedStagesAsync(runtime, apply: true);
                Assert.Equal(0, replaced.Removed);
                Assert.Equal("unavailableGeneratedStage", Assert.Single(replaced.Items, item => item.Key == stageKey).Status);
                Assert.Equal(stageBytes, await File.ReadAllBytesAsync(stagePath));
                File.Delete(stagePath);
                File.Move(stagePath + ".held", stagePath);

                var cleanup = await ReconcileGeneratedStagesAsync(runtime, apply: true);
                Assert.Equal(1, cleanup.Removed);
                Assert.Equal("abandonedGeneratedStageRemoved", Assert.Single(cleanup.Items, item => item.Key == stageKey).Status);
                Assert.False(File.Exists(stagePath));
                Assert.Equal(0, (await ReconcileGeneratedStagesAsync(runtime, apply: true)).Removed);
                Assert.Equal(stageBytes, await File.ReadAllBytesAsync(neighbor));
            }
            else
            {
                using var response = await generation;
                Assert.Equal(kind == "court" ? HttpStatusCode.OK : HttpStatusCode.ServiceUnavailable, response.StatusCode);
                if (kind == "court")
                {
                    var report = (await response.Content.ReadFromJsonAsync<CasesV2Controller.ClientCaseCourtSyncRunDto>())!;
                    Assert.True(report.SyncedFromExternalSource); Assert.Equal(1, report.CreatedProceduralDeadlines);
                    Assert.Equal(0, report.CreatedCourtActDocuments);
                }
            }
        }
        Guid originalId; byte[] originalBytes; string originalJson;
        var local = System.Text.Json.JsonSerializer.Serialize(new string?[] { "local", null });
        await using (var db = runtime.OpenDatabase())
        {
            Assert.Empty(await db.StorageObjects.ToArrayAsync()); Assert.Empty(await db.ClientCaseDocuments.ToArrayAsync());
            Assert.Empty(await db.StorageProductBindings.ToArrayAsync());
            var row = await db.StorageCapacityReservations.SingleAsync(r => r.ResourceKey == local && r.ProductContextJson != null);
            Assert.Equal(StorageCapacityReservationStatuses.Pending, row.Status); originalId = row.ObjectId; originalJson = row.ProductContextJson!;
            var root = Path.GetFullPath(runtime.Configuration["StorageOrchestration:LocalRoot"]!);
            var path = Path.GetFullPath(Path.Combine(root, row.LocalLocator));
            Assert.StartsWith(root + Path.DirectorySeparatorChar, path, StringComparison.OrdinalIgnoreCase);
            originalBytes = await File.ReadAllBytesAsync(path); Assert.Equal(row.Bytes, originalBytes.LongLength);
            var clientCase = await db.ClientCases.SingleAsync(c => c.Id == caseId); clientCase.Title = "REPLACEMENT AFTER LOCAL ACK";
            if (kind == "work-order") (await db.ClientCaseWorkOrders.SingleAsync()).Title = "REPLACEMENT AFTER LOCAL ACK";
            if (kind == "court") Assert.Null((await db.ClientCaseProceduralDeadlines.SingleAsync()).ClientCaseDocumentId);
            await db.SaveChangesAsync();
        }
        Assert.False(File.Exists(Path.Combine(runtime.Root, SyntheticYandexHostingStartup.LocalFaultFile)));
        Assert.Single(await File.ReadAllLinesAsync(Path.Combine(runtime.Root, SyntheticYandexHostingStartup.LocalPutFile)));
        Assert.Equal(0, endpoint.PutAttempts);
        if (kind == "court") await runtime.SetCourtSourceAsync(Court("REPLACEMENT AFTER LOCAL ACK"));
        endpoint.FailUploadLink = true;
        if (!stopBeforeAck) await runtime.RestartAsync(TimeSpan.Zero);
        Assert.Equal(0, (await runtime.RunOwnedYandexWorkerAsync()).DeadLettered);
        await using (var db = runtime.OpenDatabase())
        {
            Assert.Empty(await db.ClientCaseDocuments.ToArrayAsync()); Assert.Empty(await db.StorageProductBindings.ToArrayAsync());
            Assert.Empty(await db.ObjectAuditEvents.Where(a => a.ObjectType == "client-case-document").ToArrayAsync());
            Assert.Equal(originalId, Assert.Single(await db.StorageObjects.ToArrayAsync()).Id);
            var reservation = await db.StorageCapacityReservations.SingleAsync(r => r.ResourceKey == local && r.ProductContextJson != null);
            Assert.Equal(originalJson, reservation.ProductContextJson); Assert.Equal(1, reservation.GeneratedRecoveryAttemptCount);
            Assert.Equal(StorageCapacityReservationStatuses.Released, reservation.Status);
            if (kind == "court") Assert.Null((await db.ClientCaseProceduralDeadlines.SingleAsync()).ClientCaseDocumentId);
        }
        endpoint.FailUploadLink = false;
        await runtime.RestartAsync(TimeSpan.Zero);
        for (var attempt = 0; attempt < 5; attempt++)
        {
            var due = DateTime.UtcNow.AddSeconds(-1);
            await using (var db = runtime.OpenDatabase())
                await db.StorageOperations.Where(o => o.Status != StorageOperationStatuses.Succeeded && o.Status != StorageOperationStatuses.DeadLetter)
                    .ExecuteUpdateAsync(s => s.SetProperty(o => o.NextAttemptAt, due));
            Assert.Equal(0, (await runtime.RunOwnedYandexWorkerAsync()).DeadLettered);
            await using var proof = runtime.OpenDatabase(); if (await proof.ClientCaseDocuments.AnyAsync()) break;
        }
        await using (var db = runtime.OpenDatabase())
        {
            var document = Assert.Single(await db.ClientCaseDocuments.ToArrayAsync());
            var binding = Assert.Single(await db.StorageProductBindings.ToArrayAsync()); Assert.Equal(originalId, binding.StorageObjectId);
            Assert.Equal((long)document.Id, binding.SourceId);
            var bytes = await runtime.Client.GetByteArrayAsync($"/api/v2/cases/{caseId}/documents/{document.Id}/download");
            Assert.Equal(originalBytes, bytes); Assert.DoesNotContain("REPLACEMENT AFTER LOCAL ACK", Encoding.UTF8.GetString(bytes));
            var replicas = await db.StorageReplicas.Where(r => r.StorageObjectGeneration.StorageObjectId == originalId).ToArrayAsync();
            Assert.Equal(2, replicas.Length); Assert.All(replicas, r => Assert.Equal(StorageReplicaStatuses.Available, r.Status));
            var cloud = Assert.Single(replicas, r => r.ProviderKey == "yandex-disk");
            Assert.Equal(bytes, endpoint.GetBytes(cloud.Locator[(cloud.Locator.IndexOf('/') + 1)..]));
            var audits = await db.ObjectAuditEvents.Where(a => a.ObjectType == "client-case-document").ToArrayAsync();
            Assert.Equal(2, audits.Length);
            var audit = Assert.Single(audits, a => a.Action == (kind == "court" ? "Created" : "Generated"));
            Assert.Equal(document.Id, audit.ObjectId);
            Assert.Equal(document.Id, Assert.Single(audits, a => a.Action == "Downloaded").ObjectId);
            Assert.Equal(0, await db.Payments.CountAsync() + await db.Invoices.CountAsync() + await db.Acts.CountAsync() + await db.Contracts.CountAsync());
            if (kind == "court")
            {
                Assert.Equal(document.Id, (await db.ClientCaseProceduralDeadlines.SingleAsync()).ClientCaseDocumentId);
                Assert.Single(await db.TaskJournalItems.Where(t => t.ClientCaseId == caseId).ToArrayAsync());
            }
            Assert.Equal("false", await db.SystemSettings.Where(s => s.Key == "notifications.email.enabled").Select(s => s.Value).SingleAsync());
        }
        Assert.Single(await File.ReadAllLinesAsync(Path.Combine(runtime.Root, SyntheticYandexHostingStartup.LocalPutFile)));
        Assert.Equal(1, endpoint.PutCount); Assert.Equal(1, endpoint.PutAttempts);
        Assert.Equal(0, (await runtime.RunOwnedYandexWorkerAsync()).Claimed);
        runtime.AssertNoServerErrors();
    }

    private static async Task RestartAfterGeneratedSecondCopyCommitAsync(
        SyntheticWritableBackendProcess runtime, LoopbackYandexDiskEndpoint endpoint)
    {
        StorageOperation interrupted;
        string cloudPath;
        byte[] committedBytes;
        endpoint.BlockPutAcknowledgement = true;
        var worker = runtime.RunOwnedYandexWorkerAsync();
        try
        {
            await endpoint.PutCommitted.Task.WaitAsync(TimeSpan.FromSeconds(10));
            Assert.Equal(1, endpoint.PutAttempts);
            await using (var db = runtime.OpenDatabase())
            {
                interrupted = await db.StorageOperations.AsNoTracking().SingleAsync(o =>
                    o.OperationType == StorageOperationTypes.Replicate && o.ProviderKey == "yandex-disk");
                Assert.Equal(StorageOperationStatuses.Running, interrupted.Status);
                Assert.False(string.IsNullOrWhiteSpace(interrupted.LeaseOwner));
                Assert.True(interrupted.LeaseExpiresAt > DateTime.UtcNow);
                Assert.Null(interrupted.CompletedAt);
                var replica = await db.StorageReplicas.AsNoTracking().SingleAsync(r =>
                    r.StorageObjectGenerationId == interrupted.StorageObjectGenerationId && r.ProviderKey == "yandex-disk");
                Assert.Equal(StorageReplicaStatuses.Pending, replica.Status);
                cloudPath = replica.Locator[(replica.Locator.IndexOf('/') + 1)..];
                committedBytes = endpoint.GetBytes(cloudPath);
                Assert.Equal(replica.SizeBytes, committedBytes.LongLength);
                Assert.Equal(replica.Sha256, Convert.ToHexString(SHA256.HashData(committedBytes)).ToLowerInvariant());
                Assert.False(await db.ClientCaseDocuments.AnyAsync());
                Assert.False(await db.StorageProductBindings.AnyAsync());
            }

            Assert.False(worker.IsCompleted);
            await runtime.RestartAsync(TimeSpan.Zero);
            await Assert.ThrowsAsync<HttpRequestException>(() => worker);
        }
        finally
        {
            endpoint.BlockPutAcknowledgement = false;
            endpoint.ReleasePutAcknowledgement.TrySetResult(true);
        }

        Assert.Equal(0, (await runtime.RunOwnedYandexWorkerAsync()).DeadLettered);
        await using (var db = runtime.OpenDatabase())
        {
            var original = db.StorageOperations.Where(o => o.Id == interrupted.Id);
            var retained = await original.AsNoTracking().SingleAsync();
            Assert.Equal(StorageOperationStatuses.Running, retained.Status);
            Assert.Equal(interrupted.LeaseOwner, retained.LeaseOwner);
            Assert.Equal(interrupted.LeaseExpiresAt, retained.LeaseExpiresAt);
            Assert.True(retained.LeaseExpiresAt > DateTime.UtcNow);
            Assert.Equal(interrupted.PayloadJson, retained.PayloadJson);
            Assert.False(await db.ClientCaseDocuments.AnyAsync());
            Assert.False(await db.StorageProductBindings.AnyAsync());
            var expired = DateTime.UtcNow.AddSeconds(-1);
            Assert.Equal(1, await original.Where(o => o.Status == StorageOperationStatuses.Running
                && o.LeaseOwner == retained.LeaseOwner).ExecuteUpdateAsync(s => s.SetProperty(o => o.LeaseExpiresAt, expired)));
        }

        endpoint.FailUploadLink = true;
        try
        {
            Assert.Equal(0, (await runtime.RunOwnedYandexWorkerAsync()).DeadLettered);
            await using var db = runtime.OpenDatabase();
            var completed = await db.StorageOperations.AsNoTracking().SingleAsync(o => o.Id == interrupted.Id);
            Assert.Equal(StorageOperationStatuses.Succeeded, completed.Status);
            Assert.Equal(interrupted.PayloadJson, completed.PayloadJson);
            Assert.Null(completed.LeaseOwner);
            Assert.Equal(committedBytes, endpoint.GetBytes(cloudPath));
            Assert.Equal(1, endpoint.PutCount);
            Assert.Equal(1, endpoint.PutAttempts);
        }
        finally { endpoint.FailUploadLink = false; }
    }

    private static async Task RestartDuringGeneratedPublicationAsync(
        SyntheticWritableBackendProcess runtime, LoopbackYandexDiskEndpoint endpoint, string failure, int caseId)
    {
        var readOnlyLongPath = failure == BeforeCommitReadOnlyLongPath;
        var boundary = readOnlyLongPath ? "before-commit" : failure;
        var committed = boundary == "after-commit";
        using var anonymousSpoolProbe = LinuxLocalCopy.TryOpenPrivateSpool(Path.GetTempPath());
        var fault = Path.Combine(runtime.Root, SyntheticYandexHostingStartup.PublicationCommitFaultFile);
        var paused = Path.Combine(runtime.Root, SyntheticYandexHostingStartup.PublicationCommitPausedFile);
        await File.WriteAllTextAsync(fault, boundary);
        await using (var db = runtime.OpenDatabase())
        {
            // Exercise the case publication consumer. Financial recovery also scans unfinished attempts.
            var later = DateTime.SpecifyKind(DateTime.UtcNow.AddHours(1), DateTimeKind.Unspecified);
            await db.GeneratedFinancialDocumentAttempts.Where(a => a.PublishedDocumentId == null)
                .ExecuteUpdateAsync(s => s.SetProperty(a => a.RecoveryNextAttemptAt, later));
        }

        StorageOperation? interrupted = null;
        int? durableDocumentId = null;
        for (var attempt = 0; attempt < 5 && interrupted is null; attempt++)
        {
            var due = DateTime.UtcNow.AddSeconds(-1);
            await using (var db = runtime.OpenDatabase())
                await db.StorageOperations.Where(o => o.Status == StorageOperationStatuses.Pending
                    || o.Status == StorageOperationStatuses.Failed || o.Status == StorageOperationStatuses.Unknown)
                    .ExecuteUpdateAsync(s => s.SetProperty(o => o.NextAttemptAt, due));
            var worker = runtime.RunOwnedYandexWorkerAsync();
            using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(15));
            while (!File.Exists(paused) && !worker.IsCompleted)
                await Task.Delay(25, timeout.Token);
            if (!File.Exists(paused))
            {
                Assert.Equal(0, (await worker).DeadLettered);
                continue;
            }
            Assert.False(worker.IsCompleted);
            await using (var db = runtime.OpenDatabase())
            {
                interrupted = await db.StorageOperations.AsNoTracking().SingleAsync(o =>
                    o.OperationType == StorageOperationTypes.PublishCaseDocument);
                Assert.Equal(StorageOperationStatuses.Running, interrupted.Status);
                Assert.NotNull(interrupted.LeaseOwner);
                Assert.True(interrupted.LeaseExpiresAt > DateTime.UtcNow);
                Assert.Null(interrupted.CompletedAt);
                var copies = await db.StorageReplicas.AsNoTracking()
                    .Where(r => r.StorageObjectGenerationId == interrupted.StorageObjectGenerationId).ToArrayAsync();
                Assert.Equal(2, copies.Length);
                Assert.All(copies, r => Assert.Equal(StorageReplicaStatuses.Available, r.Status));
                var cloud = Assert.Single(copies, r => r.ProviderKey == "yandex-disk");
                var bytes = endpoint.GetBytes(cloud.Locator[(cloud.Locator.IndexOf('/') + 1)..]);
                Assert.Equal(cloud.Sha256, Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant());

                if (committed)
                {
                    durableDocumentId = (await db.ClientCaseDocuments.SingleAsync()).Id;
                    var binding = await db.StorageProductBindings.SingleAsync();
                    Assert.Equal((long)durableDocumentId.Value, binding.SourceId);
                    Assert.Equal(interrupted.StorageObjectId, binding.StorageObjectId);
                }
                else
                {
                    Assert.False(await db.ClientCaseDocuments.AnyAsync());
                    Assert.False(await db.StorageProductBindings.AnyAsync());
                }
            }
            await runtime.RestartAsync(TimeSpan.Zero);
            await Assert.ThrowsAnyAsync<HttpRequestException>(async () => { await worker; });

            if (anonymousSpoolProbe is not null)
            {
                // The process was killed while its verified original was still open.
                var spools = Directory.EnumerateFiles(Path.GetTempPath(), $"pp_verified_read_{interrupted.StorageObjectId:N}_*.tmp");
                Assert.Empty(spools);
            }
        }

        Assert.NotNull(interrupted);
        Assert.Equal(1, endpoint.PutAttempts);
        Assert.Equal(1, endpoint.PutCount);
        Assert.False(File.Exists(fault));
        Assert.Equal(boundary, await File.ReadAllTextAsync(paused));
        await using (var db = runtime.OpenDatabase())
        {
            var retained = await db.StorageOperations.AsNoTracking().SingleAsync(o => o.Id == interrupted.Id);
            Assert.Equal(interrupted.LeaseOwner, retained.LeaseOwner);
            Assert.Equal(interrupted.LeaseExpiresAt, retained.LeaseExpiresAt);
            Assert.Equal(StorageOperationStatuses.Running, retained.Status);
            Assert.Equal(durableDocumentId, await db.ClientCaseDocuments.Select(d => (int?)d.Id).SingleOrDefaultAsync());
        }
        Assert.Equal(0, (await runtime.RunOwnedYandexWorkerAsync()).Claimed);
        await using (var db = runtime.OpenDatabase())
        {
            var expired = DateTime.UtcNow.AddSeconds(-1);
            Assert.Equal(1, await db.StorageOperations.Where(o => o.Id == interrupted.Id
                    && o.Status == StorageOperationStatuses.Running && o.LeaseOwner == interrupted.LeaseOwner)
                .ExecuteUpdateAsync(s => s.SetProperty(o => o.LeaseExpiresAt, expired)));
        }
        var resumed = readOnlyLongPath
            ? await ResumeWithReadOnlyCompatibilityCopyAsync(runtime,
                Path.Combine(runtime.Configuration["FileStorage:RootPath"]!, "case-documents", caseId.ToString()))
            : await runtime.RunOwnedYandexWorkerAsync();
        Assert.Equal(1, resumed.Succeeded);
        Assert.Equal(0, resumed.DeadLettered);
        await using (var db = runtime.OpenDatabase())
        {
            var settled = await db.StorageOperations.AsNoTracking().SingleAsync(o => o.Id == interrupted.Id);
            Assert.Equal(StorageOperationStatuses.Succeeded, settled.Status);
            Assert.Null(settled.LeaseOwner);
            var document = await db.ClientCaseDocuments.SingleAsync();
            if (durableDocumentId.HasValue) Assert.Equal(durableDocumentId.Value, document.Id);
            Assert.Equal((long)document.Id, (await db.StorageProductBindings.SingleAsync()).SourceId);
        }
        Assert.Equal(1, endpoint.PutAttempts);
    }

    private static async Task<StorageOperationBatchResult> ResumeWithReadOnlyCompatibilityCopyAsync(
        SyntheticWritableBackendProcess runtime, string caseDirectory)
    {
        var path = Assert.Single(Directory.GetFiles(caseDirectory, "*.html"));
        Assert.True(Path.GetFullPath(path).Length > 260);
        var originalAttributes = File.GetAttributes(path);
        var originalBytes = await File.ReadAllBytesAsync(path);
        string? ReadIdentity()
        {
            using var handle = File.OpenHandle(path, FileMode.Open, FileAccess.Read, FileShare.Read);
            return StorageStageFileIdentity.Observe(handle);
        }
        var identity = Assert.IsType<string>(ReadIdentity());
        File.SetAttributes(path, originalAttributes | FileAttributes.ReadOnly);
        try
        {
            Assert.True(File.GetAttributes(path).HasFlag(FileAttributes.ReadOnly));
            var result = await runtime.RunOwnedYandexWorkerAsync();
            Assert.Equal(path, Assert.Single(Directory.GetFiles(caseDirectory, "*.html")));
            Assert.Equal(identity, ReadIdentity());
            Assert.Equal(originalBytes, await File.ReadAllBytesAsync(path));
            Assert.True(File.GetAttributes(path).HasFlag(FileAttributes.ReadOnly));
            return result;
        }
        finally
        {
            if (File.Exists(path)) File.SetAttributes(path, originalAttributes);
        }
    }

    private static async Task<(string Key, string Path, byte[] Bytes)> ReadAndAgeTemporaryStageAsync(
        SyntheticWritableBackendProcess runtime)
    {
        await using var db = runtime.OpenDatabase();
        var stages = db.StorageCapacityReservations.Where(row =>
            row.LocalLocator.StartsWith(StorageStageCapacityService.GeneratedCaseStageDirectory + "/"));
        var stage = await stages.AsNoTracking().SingleAsync();
        Assert.Equal(StorageCapacityReservationStatuses.Released, stage.Status);
        Assert.True(StorageStageFileReceipt.TryParse(stage.StageFileReceiptJson, out var file));
        Assert.NotNull(file);
        var path = Path.Combine(runtime.Configuration["StorageOrchestration:LocalRoot"]!, stage.LocalLocator);
        var bytes = await File.ReadAllBytesAsync(path);
        Assert.Equal(bytes.LongLength, file.PlannedBytes);
        Assert.Equal(Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant(), file.PlannedSha256);
        var old = DateTime.UtcNow.AddMinutes(-20);
        Assert.Equal(1, await stages.ExecuteUpdateAsync(setters => setters
            .SetProperty(row => row.UpdatedAt, old).SetProperty(row => row.ReleasedAt, old)));
        return (stage.IdempotencyKey, path, bytes);
    }

    private static async Task<StorageGeneratedCaseStageRecoveryReport> ReconcileGeneratedStagesAsync(
        SyntheticWritableBackendProcess runtime, bool apply = false)
    {
        var query = apply ? "?apply=true" : string.Empty;
        using var response = await runtime.Client.PostAsync("/api/storage/capacity/stages/generated-case/reconcile" + query, null);
        response.EnsureSuccessStatusCode();
        return Assert.IsType<StorageGeneratedCaseStageRecoveryReport>(
            await response.Content.ReadFromJsonAsync<StorageGeneratedCaseStageRecoveryReport>());
    }
}
