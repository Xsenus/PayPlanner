using Microsoft.AspNetCore.DataProtection;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.Configuration;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Storage;
using Xunit;

namespace PayPlanner.Api.Tests;

// Native published-receipt coverage using the existing isolated race fixture helpers.
public sealed partial class ElectronicSignaturePreparationRaceTests
{
    [Theory]
    [InlineData("intact")]
    [InlineData("binding-version")]
    [InlineData("deleted")]
    [InlineData("owner")]
    [InlineData("generation")]
    [InlineData("checksum")]
    [InlineData("replica-pending")]
    [InlineData("commit-pending")]
    [InlineData("tombstone")]
    [InlineData("registration-unconfirmed")]
    [InlineData("registration-ack-lost")]
    public async Task NativeInitialManagedReplayRequiresCanonicalPublishedReceipt(string damage)
    {
        const string prefix = "pp_esign_receipt_";
        var name = prefix + Guid.NewGuid().ToString("N");
        var root = Path.Combine(Path.GetTempPath(), name);
        PostgreSqlMigratedTemplate.DatabaseLease? lease = null;
        try
        {
            lease = await postgresTemplate.CreateDatabaseAsync(prefix);
            Directory.CreateDirectory(root);
            var storageRoot = Path.Combine(root, "esign");
            var observer = new SignatureSnapshotRegistrationBoundary(damage switch
            {
                "registration-unconfirmed" => "unconfirmed",
                "registration-ack-lost" => "lost-ack",
                _ => "normal"
            })
            { StorageRoot = storageRoot };
            var dbOptions = new DbContextOptionsBuilder<PostgreSqlPaymentContext>().UseNpgsql(lease.ConnectionString)
                .AddInterceptors(observer)
                .ConfigureWarnings(w => w.Ignore(RelationalEventId.PendingModelChangesWarning)).Options;
            await using var db = new PostgreSqlPaymentContext(dbOptions, useObjectAuditModel: false);
            var user = new User
            {
                Email = "identity@example.test",
                FullName = "Тест повтора подписи",
                PasswordHash = "hash",
                Role = new Role { Name = "admin", Description = "Тест" },
                IsActive = true,
                IsApproved = true
            };
            var client = new Client { Name = "Синтетический клиент", IsActive = true };
            db.AddRange(user, client);
            await db.SaveChangesAsync();
            var configuration = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
            {
                ["FileStorage:RootPath"] = root,
                ["StorageOrchestration:LocalRoot"] = Path.Combine(root, "managed"),
                ["ElectronicSignature:PreparationEnabled"] = "true",
                ["ElectronicSignature:StorageRoot"] = Path.Combine(root, "esign"),
                ["Email:Enabled"] = "false",
                ["BackgroundServices:Enabled"] = "false"
            }).Build();
            var protection = DataProtectionProvider.Create(new DirectoryInfo(Path.Combine(root, "keys")));
            var environment = new RaceEnvironment(root);
            var provider = new ReplayProvider(new LocalStorageProvider(environment, configuration));
            var registry = new StorageProviderRegistry([provider, new LegacyLocalStorageProvider(environment, configuration)]);
            var options = new ReplayOptions(new()
            {
                Enabled = true,
                UploadCapacityChecksEnabled = true,
                ProductWriteEnabledClasses = ["esign-original"],
                ProductReadEnabledClasses = ["esign-original"],
                DefaultPolicy = new() { RequiredCopies = 1, WriteProviders = ["local"], ReadProviders = ["local"] }
            });
            var policy = new StoragePolicyService(options, registry);
            var storage = new StorageObjectService(db, policy, registry, options);
            var service = new ElectronicSignatureService(db, configuration, protection, environment,
                    new ProductStorageReader(db, storage, options), managedStorage: storage,
                    storagePublisher: new ProductStorageBindingService(db, policy), storageOptions: options,
                    stageCapacity: new StorageStageCapacityService(db, registry, options, environment, configuration));
            var bytes = "%PDF-1.7 native initial identity"u8.ToArray();
            var request = new ElectronicSignaturePreparation("invoice", 101, 1, client.Id,
                ElectronicSignatureTypes.Qualified, ElectronicSignatureSigningOrders.Sequential,
                "KonturDiadoc", 10, true, user.Id,
                [new("Клиент", "client@example.test"), new("Представитель", "representative@example.test", "representative",
                    RequiresMachineReadablePowerOfAttorney: true, PowerOfAttorneyReference: "МЧД-1")]);
            if (damage == "registration-unconfirmed")
            {
                await Assert.ThrowsAsync<InvalidOperationException>(() => service.PrepareAsync(request, new MemoryStream(bytes), "invoice.pdf", default));
                Assert.Equal(1, observer.Attempts);
                Assert.Equal(0, provider.PutCalls);
                Assert.Empty(await db.ElectronicSignatureEnvelopes.AsNoTracking().ToArrayAsync());
                Assert.Empty(Directory.EnumerateFiles(storageRoot, "original.pdf", SearchOption.AllDirectories));
                return;
            }
            var original = await service.PrepareAsync(request, new MemoryStream(bytes), "invoice.pdf", default);
            Assert.Equal(1, observer.Attempts);
            await SignatureSnapshotRegistrationBoundary.AssertPersistedAsync(db, original, bytes);
            if (damage == "registration-ack-lost") damage = "intact";
            db.ChangeTracker.Clear();
            var binding = await db.StorageProductBindings.SingleAsync();
            var storageObject = await db.StorageObjects.SingleAsync();
            var generation = await db.StorageObjectGenerations.SingleAsync();
            var replica = await db.StorageReplicas.SingleAsync();
            var commit = await db.StorageOperations.SingleAsync(row => row.OperationType == "commit");
            switch (damage)
            {
                case "intact": break;
                case "binding-version": binding.Version++; break;
                case "deleted": storageObject.IsDeleted = true; break;
                case "owner": storageObject.OwnerId = "foreign-owner"; break;
                case "generation": storageObject.CurrentGeneration++; break;
                case "checksum": generation.Sha256 = new string('a', 64); break;
                case "replica-pending": replica.Status = StorageReplicaStatuses.Pending; break;
                case "commit-pending": commit.Status = StorageOperationStatuses.Pending; break;
                case "tombstone":
                    db.StorageTombstones.Add(new StorageTombstone
                    { StorageObjectId = storageObject.Id, Generation = generation.Generation, Reason = "Synthetic receipt test" }); break;
                default: throw new ArgumentOutOfRangeException(nameof(damage));
            }
            await db.SaveChangesAsync();
            db.ChangeTracker.Clear();
            var paths = Directory.EnumerateFiles(root, "*.pdf", SearchOption.AllDirectories)
                .OrderBy(path => path, StringComparer.Ordinal).ToArray();
            Assert.Equal(2, paths.Length);
            var puts = provider.PutCalls;
            using var replayPdf = new MemoryStream(bytes);
            if (damage == "intact")
            {
                var replay = await service.PrepareAsync(request, replayPdf, "invoice.pdf", default);
                Assert.Equal(original.Id, replay.Id);
                Assert.Equal(original.PublicId, replay.PublicId);
            }
            else
            {
                await Assert.ThrowsAsync<InvalidOperationException>(() => service.PrepareAsync(
                    request, replayPdf, "invoice.pdf", default));
            }
            Assert.Equal((long)bytes.Length, replayPdf.Position);
            Assert.Equal(puts, provider.PutCalls);
            Assert.Equal(original.Id, (await db.ElectronicSignatureEnvelopes.AsNoTracking().SingleAsync()).Id);
            Assert.Equal(paths, Directory.EnumerateFiles(root, "*.pdf", SearchOption.AllDirectories)
                .OrderBy(path => path, StringComparer.Ordinal));
            foreach (var path in paths) Assert.Equal(bytes, await File.ReadAllBytesAsync(path));
            Assert.Empty(Directory.EnumerateFiles(root, "*.tmp", SearchOption.AllDirectories));
        }
        finally
        {
            if (lease is not null) await lease.DisposeAsync();
            Assert.Equal(Path.GetFullPath(Path.GetTempPath()).TrimEnd(Path.DirectorySeparatorChar),
                Path.GetDirectoryName(Path.GetFullPath(root)));
            Assert.Equal(name, Path.GetFileName(root));
            if (Directory.Exists(root)) Directory.Delete(root, recursive: true);
        }
    }
}
