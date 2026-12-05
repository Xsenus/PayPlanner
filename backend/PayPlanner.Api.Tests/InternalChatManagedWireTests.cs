using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Security.Cryptography;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Controllers;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services.Storage;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed class InternalChatManagedWireTests(PostgreSqlMigratedTemplate postgresTemplate)
    : IClassFixture<PostgreSqlMigratedTemplate>
{
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task RealBrowserChatYandexCopiesKeepChangedDraftAcrossReloadAndExplicitResume(bool lostAcknowledgement)
    {
        await using var endpoint = await LoopbackYandexDiskEndpoint.StartAsync();
        await using var runtime = await SyntheticWritableBackendProcess.StartAsync(workerEnabled: true,
            uploadCapacityChecks: true, yandexCopy: endpoint, chatAttachments: true);
        using var login = await runtime.Client.PostAsJsonAsync("/api/auth/login", new { email = runtime.Email, password = runtime.Password });
        Assert.Equal(HttpStatusCode.OK, login.StatusCode);
        var authentication = (await login.Content.ReadFromJsonAsync<LoginResponse>())!;
        runtime.Client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", authentication.Token);
        using var channel = await runtime.Client.PostAsJsonAsync("/api/internal-chat/channels", new { name = "Owned browser chat" });
        Assert.Equal(HttpStatusCode.Created, channel.StatusCode);
        var thread = (await channel.Content.ReadFromJsonAsync<InternalChatThreadDto>())!;
        await runtime.CheckCaseRetirementBrowserAsync(thread.Id, Guid.NewGuid(), lostAcknowledgement, "chat-pending", chatAttachments: true,
            applyBoundary: async () =>
            {
                await using (var pending = runtime.OpenDatabase())
                {
                    Assert.NotNull(Assert.Single(await pending.InternalChatSendAttempts.ToArrayAsync()).AcceptedAt);
                    Assert.Empty(await pending.InternalChatMessages.ToArrayAsync());
                    Assert.Empty(await pending.InternalChatAttachments.ToArrayAsync());
                    Assert.Empty(await pending.StorageProductBindings.ToArrayAsync());
                    Assert.Equal(2, await pending.StorageObjects.CountAsync());
                    Assert.Equal(0, endpoint.PutAttempts);
                    var now = DateTime.UtcNow.AddSeconds(-1);
                    await pending.StorageOperations.Where(item => item.Status == StorageOperationStatuses.Pending)
                        .ExecuteUpdateAsync(set => set.SetProperty(item => item.NextAttemptAt, now));
                }
                Assert.Equal(0, (await runtime.RunOwnedYandexWorkerAsync()).DeadLettered);
                await using var ready = runtime.OpenDatabase();
                Assert.Equal(4, await ready.StorageReplicas.CountAsync(item => item.Status == StorageReplicaStatuses.Available));
                Assert.Empty(await ready.InternalChatMessages.ToArrayAsync());
            });
        await using var proof = runtime.OpenDatabase();
        var message = Assert.Single(await proof.InternalChatMessages.ToArrayAsync());
        Assert.Equal(message.Id, Assert.Single(await proof.InternalChatSendAttempts.ToArrayAsync()).PublishedMessageId);
        Assert.Equal("Frozen browser chat message", message.Text);
        Assert.Equal(2, await proof.InternalChatAttachments.CountAsync());
        Assert.Equal(2, await proof.StorageProductBindings.CountAsync());
        Assert.Equal(2, endpoint.PutCount);
        Assert.Equal("false", await proof.SystemSettings.Where(item => item.Key == "notifications.email.enabled").Select(item => item.Value).SingleAsync());
        runtime.AssertNoServerErrors();
    }

    [Theory]
    [InlineData("normal")]
    [InlineData("lost-ack")]
    [InlineData("low-quota")]
    [InlineData("unknown-quota")]
    public Task RealHttpChatYandexCopiesResumeFrozenAggregateAcrossRestart(string failure)
        => VerifyFrozenAggregateAcrossRestartAsync(failure, checkStaffAccess: false);

    [Fact]
    public Task RealHttpChatWorkerCrashAfterReplicaCommitRecoversWithoutRepeatingUpload()
        => VerifyFrozenAggregateAcrossRestartAsync("normal", checkStaffAccess: false, crashAfterRemoteCommit: true);

    [Fact]
    public Task RealHttpChatAfterRestartKeepsSharedAttachmentsAndPrivateSendStatusScopedToStaff()
        => VerifyFrozenAggregateAcrossRestartAsync("normal", checkStaffAccess: true);

    [Theory]
    [InlineData("normal")]
    [InlineData("lost-ack")]
    public Task RealPostgreSqlHttpChatYandexCopiesResumeFrozenAggregateAcrossRestart(string failure)
        => VerifyFrozenAggregateAcrossRestartAsync(failure, checkStaffAccess: false, postgres: postgresTemplate);

    [Fact]
    public Task RealPostgreSqlHttpChatAfterRestartKeepsSharedAttachmentsAndPrivateSendStatusScopedToStaff()
        => VerifyFrozenAggregateAcrossRestartAsync("normal", checkStaffAccess: true, postgres: postgresTemplate);

    [Fact]
    public async Task RealHttpManagedChatEnforcesFileSizeLimitAndDownloadsExactBytes()
    {
        const int maximumSize = 20 * 1024 * 1024;
        var payload = new byte[maximumSize + 1];
        new Random(42).NextBytes(payload);
        var expectedHash = SHA256.HashData(payload.AsSpan(0, maximumSize));

        await using var runtime = await SyntheticWritableBackendProcess.StartAsync(workerEnabled: true,
            uploadCapacityChecks: true, chatAttachments: true);
        using var login = await runtime.Client.PostAsJsonAsync("/api/auth/login", new { email = runtime.Email, password = runtime.Password });
        Assert.Equal(HttpStatusCode.OK, login.StatusCode);
        var authentication = Assert.IsType<LoginResponse>(await login.Content.ReadFromJsonAsync<LoginResponse>());
        runtime.Client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", authentication.Token);
        using var channel = await runtime.Client.PostAsJsonAsync("/api/internal-chat/channels", new { name = "Owned chat file size" });
        Assert.Equal(HttpStatusCode.Created, channel.StatusCode);
        var thread = Assert.IsType<InternalChatThreadDto>(await channel.Content.ReadFromJsonAsync<InternalChatThreadDto>());

        using (var oversized = await SendAsync(Guid.NewGuid(), maximumSize + 1))
        {
            Assert.Equal(HttpStatusCode.BadRequest, oversized.StatusCode);
        }
        await using (var rejected = runtime.OpenDatabase())
        {
            Assert.False(await rejected.InternalChatSendAttempts.AnyAsync());
            Assert.False(await rejected.InternalChatMessages.AnyAsync());
            Assert.False(await rejected.InternalChatAttachments.AnyAsync());
            Assert.False(await rejected.StorageObjects.AnyAsync());
            Assert.False(await rejected.StorageProductBindings.AnyAsync());
            Assert.False(await rejected.StorageCapacityReservations.AnyAsync());
        }

        var acceptedKey = Guid.NewGuid();
        using var sent = await SendAsync(acceptedKey, maximumSize);
        Assert.Equal(HttpStatusCode.Created, sent.StatusCode);
        var message = Assert.IsType<InternalChatMessageDto>(await sent.Content.ReadFromJsonAsync<InternalChatMessageDto>());
        var attachment = Assert.Single(message.Attachments);
        Assert.Equal((long)maximumSize, attachment.Size);

        using var downloaded = await runtime.Client.GetAsync($"/api/internal-chat/attachments/{attachment.Id}",
            HttpCompletionOption.ResponseHeadersRead);
        Assert.Equal(HttpStatusCode.OK, downloaded.StatusCode);
        Assert.Equal("application/octet-stream", downloaded.Content.Headers.ContentType?.MediaType);
        await using var content = await downloaded.Content.ReadAsStreamAsync();
        using var digest = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        var buffer = new byte[81920];
        long received = 0;
        int read;
        while ((read = await content.ReadAsync(buffer.AsMemory())) > 0)
        {
            received += read;
            digest.AppendData(buffer.AsSpan(0, read));
        }
        Assert.Equal((long)maximumSize, received);
        Assert.Equal(expectedHash, digest.GetHashAndReset());

        await using var published = runtime.OpenDatabase();
        var attempt = Assert.Single(await published.InternalChatSendAttempts.ToArrayAsync());
        Assert.Equal(acceptedKey, attempt.ClientRequestId);
        Assert.Equal(message.Id, attempt.PublishedMessageId);
        Assert.Equal(message.Id, Assert.Single(await published.InternalChatMessages.ToArrayAsync()).Id);
        Assert.Equal(attachment.Id, Assert.Single(await published.InternalChatAttachments.ToArrayAsync()).Id);
        var binding = Assert.Single(await published.StorageProductBindings.ToArrayAsync());
        Assert.Equal(LegacyStorageSources.InternalChat, binding.Source);
        Assert.Equal((long)attachment.Id, binding.SourceId);
        var generation = Assert.Single(await published.StorageObjectGenerations.ToArrayAsync());
        Assert.Equal(binding.StorageObjectId, generation.StorageObjectId);
        Assert.Equal((long)maximumSize, generation.SizeBytes);
        Assert.Equal(Convert.ToHexString(expectedHash).ToLowerInvariant(), generation.Sha256);
        var replica = Assert.Single(await published.StorageReplicas.ToArrayAsync());
        Assert.Equal("local", replica.ProviderKey);
        Assert.Equal(StorageReplicaStatuses.Available, replica.Status);
        runtime.AssertNoServerErrors();

        async Task<HttpResponseMessage> SendAsync(Guid key, int length)
        {
            using var body = new MultipartFormDataContent();
            body.Add(new StringContent(key.ToString()), "clientRequestId");
            var file = new StreamContent(new MemoryStream(payload, 0, length, writable: false));
            file.Headers.ContentType = new MediaTypeHeaderValue("application/octet-stream");
            body.Add(file, "files", "size-boundary.bin");
            return await runtime.Client.PostAsync($"/api/internal-chat/threads/{thread.Id}/messages", body);
        }
    }

    private static async Task VerifyFrozenAggregateAcrossRestartAsync(string failure, bool checkStaffAccess,
        bool crashAfterRemoteCommit = false, PostgreSqlMigratedTemplate? postgres = null)
    {
        await using var endpoint = await LoopbackYandexDiskEndpoint.StartAsync();
        await using var runtime = await SyntheticWritableBackendProcess.StartAsync(workerEnabled: true,
            uploadCapacityChecks: true, yandexCopy: endpoint, chatAttachments: true, postgresTemplate: postgres);
        await using (var db = runtime.OpenDatabase())
            Assert.Equal(postgres is not null, db.Database.IsNpgsql());
        User? author = null;
        User? reader = null;
        using var readerClient = checkStaffAccess
            ? new HttpClient(new HttpClientHandler { AllowAutoRedirect = false })
            {
                BaseAddress = runtime.Client.BaseAddress,
                Timeout = runtime.Client.Timeout,
            }
            : null;
        if (readerClient is not null)
        {
            await using var db = runtime.OpenDatabase();
            var role = await db.Roles.SingleOrDefaultAsync(item => item.Name == "Юрист") ?? new Role { Name = "Юрист" };
            author = CreateStaffUser("native-chat-author@payplanner.local", "Автор", role, runtime.Password);
            reader = CreateStaffUser("native-chat-reader@payplanner.local", "Участник", role, runtime.Password);
            db.Users.AddRange(author, reader);
            await db.SaveChangesAsync();
            Assert.Equal(reader.Id, await LoginAsync(readerClient, reader.Email));
        }

        var authorId = await LoginAsync(runtime.Client, author?.Email ?? runtime.Email);
        if (author is not null) Assert.Equal(author.Id, authorId);
        using var channel = await runtime.Client.PostAsJsonAsync("/api/internal-chat/channels", new CreateInternalChatChannelRequest
        {
            Name = "Owned native chat",
            MemberUserIds = reader is null ? [] : [reader.Id],
        });
        Assert.Equal(HttpStatusCode.Created, channel.StatusCode);
        var thread = (await channel.Content.ReadFromJsonAsync<InternalChatThreadDto>())!;
        var key = Guid.NewGuid();
        byte[][] originals = [[1, 2, 3], [4, 5, 6]];
        var prefix = $"/api/internal-chat/threads/{thread.Id}";
        if (failure == "low-quota") endpoint.TotalCapacityBytes = 1;
        if (failure == "unknown-quota") endpoint.FailCapacity = true;
        using (var sent = await SendAsync())
        {
            Assert.Equal(HttpStatusCode.Accepted, sent.StatusCode);
            Assert.True(sent.Headers.CacheControl!.NoStore);
            var state = (await sent.Content.ReadFromJsonAsync<InternalChatSendStateDto>())!;
            Assert.Equal(key, state.ClientRequestId);
            Assert.Equal(failure is "low-quota" or "unknown-quota" ? "needsInput" : "paused", state.Status);
            Assert.Null(state.Message);
        }
        await using (var db = runtime.OpenDatabase())
        {
            Assert.Single(await db.InternalChatSendAttempts.ToArrayAsync());
            Assert.Empty(await db.InternalChatMessages.ToArrayAsync());
            Assert.Empty(await db.InternalChatAttachments.ToArrayAsync());
            Assert.Empty(await db.StorageProductBindings.ToArrayAsync());
            Assert.Equal("false", await db.SystemSettings.Where(item => item.Key == "notifications.email.enabled").Select(item => item.Value).SingleAsync());
            if (failure is "low-quota" or "unknown-quota") Assert.Empty(await db.StorageObjects.ToArrayAsync());
        }
        Assert.Equal(0, endpoint.PutAttempts);
        if (crashAfterRemoteCommit) await VerifyReplicaCrashRecoveryAsync();
        else await runtime.RestartAsync(TimeSpan.Zero);
        endpoint.TotalCapacityBytes = 10 * 1024 * 1024;
        endpoint.FailCapacity = false;
        if (failure is "low-quota" or "unknown-quota")
        {
            using var exact = await SendAsync();
            Assert.Equal(HttpStatusCode.Accepted, exact.StatusCode);
        }
        using (var discovery = await runtime.Client.GetAsync(prefix + "/sends?limit=1"))
        {
            Assert.Equal(HttpStatusCode.OK, discovery.StatusCode);
            Assert.True(discovery.Headers.CacheControl!.NoStore);
            var page = (await discovery.Content.ReadFromJsonAsync<InternalChatSendDiscoveryResult>())!;
            Assert.Equal(key, Assert.Single(page.Items).ClientRequestId);
        }
        if (readerClient is not null)
        {
            await AssertReaderCannotSeeSendStatusAsync(readerClient);
            using var discovery = await readerClient.GetAsync(prefix + "/sends?limit=1");
            Assert.Equal(HttpStatusCode.OK, discovery.StatusCode);
            Assert.True(discovery.Headers.CacheControl!.NoStore);
            var page = Assert.IsType<InternalChatSendDiscoveryResult>(
                await discovery.Content.ReadFromJsonAsync<InternalChatSendDiscoveryResult>());
            Assert.Empty(page.Items);
            Assert.Null(page.NextAfterAttemptId);
        }
        if (!crashAfterRemoteCommit)
        {
            endpoint.FailNextPutAfterCommit = failure == "lost-ack";
            for (var retry = 0; retry < 5; retry++)
            {
                await using (var due = runtime.OpenDatabase())
                {
                    var now = DateTime.UtcNow.AddSeconds(-1);
                    await due.StorageOperations.Where(item => item.Status != StorageOperationStatuses.Succeeded && item.Status != StorageOperationStatuses.DeadLetter)
                        .ExecuteUpdateAsync(set => set.SetProperty(item => item.NextAttemptAt, now));
                }
                Assert.Equal(0, (await runtime.RunOwnedYandexWorkerAsync()).DeadLettered);
                await using var proof = runtime.OpenDatabase();
                if (await proof.StorageReplicas.CountAsync(item => item.Status == StorageReplicaStatuses.Available) == 4) break;
            }
        }
        InternalChatMessageDto message;
        using (var resumed = await runtime.Client.PostAsync(prefix + $"/sends/{key}/resume", null))
        {
            Assert.Equal(HttpStatusCode.OK, resumed.StatusCode);
            var state = (await resumed.Content.ReadFromJsonAsync<InternalChatSendStateDto>())!;
            Assert.Equal("published", state.Status);
            message = Assert.IsType<InternalChatMessageDto>(state.Message);
            Assert.Equal(2, message.Attachments.Count);
        }
        if (crashAfterRemoteCommit)
            Assert.Equal(new[] { "first.txt", "second.txt" }, message.Attachments.Select(item => item.FileName).Order());
        await AssertAttachmentsDownloadAsync(runtime.Client, message);
        await runtime.RestartAsync(TimeSpan.Zero);
        var puts = endpoint.PutAttempts;
        await AssertAttachmentsDownloadAsync(runtime.Client, message);
        if (readerClient is not null)
        {
            using var status = await runtime.Client.GetAsync(prefix + $"/sends/{key}");
            Assert.Equal(HttpStatusCode.OK, status.StatusCode);
            Assert.True(status.Headers.CacheControl!.NoStore);
            var published = Assert.IsType<InternalChatSendStateDto>(await status.Content.ReadFromJsonAsync<InternalChatSendStateDto>());
            Assert.Equal("published", published.Status);
            Assert.Equal(key, published.ClientRequestId);
            Assert.Equal(message.Id, Assert.IsType<InternalChatMessageDto>(published.Message).Id);
            using var history = await readerClient.GetAsync(prefix + "/messages");
            Assert.Equal(HttpStatusCode.OK, history.StatusCode);
            var page = Assert.IsType<InternalChatMessagePageDto>(await history.Content.ReadFromJsonAsync<InternalChatMessagePageDto>());
            var shared = Assert.Single(page.Items);
            Assert.Equal(message.Id, shared.Id);
            Assert.Equal(message.Attachments.Select(item => item.Id).Order(), shared.Attachments.Select(item => item.Id).Order());
            await AssertAttachmentsDownloadAsync(readerClient, shared);
            await AssertReaderCannotSeeSendStatusAsync(readerClient);
        }
        using (var exact = await SendAsync())
        {
            Assert.Equal(HttpStatusCode.Created, exact.StatusCode);
            Assert.Equal(message.Id, (await exact.Content.ReadFromJsonAsync<InternalChatMessageDto>())!.Id);
        }
        using (var changed = await SendAsync(true)) Assert.Equal(HttpStatusCode.Conflict, changed.StatusCode);
        if (readerClient is not null)
        {
            using var removed = await runtime.Client.PutAsJsonAsync(prefix + "/members", new UpdateInternalChatMembersRequest());
            Assert.Equal(HttpStatusCode.NoContent, removed.StatusCode);
            foreach (var attachment in message.Attachments)
            {
                using var forbidden = await readerClient.GetAsync($"/api/internal-chat/attachments/{attachment.Id}");
                Assert.Equal(HttpStatusCode.Forbidden, forbidden.StatusCode);
            }
            using var revokedDiscovery = await readerClient.GetAsync(prefix + "/sends?limit=1");
            Assert.Equal(HttpStatusCode.Forbidden, revokedDiscovery.StatusCode);
            await AssertAttachmentsDownloadAsync(runtime.Client, message);
        }
        Assert.Equal(puts, endpoint.PutAttempts);
        Assert.Equal(2, endpoint.PutCount);
        await using (var db = runtime.OpenDatabase())
        {
            Assert.Equal(message.Id, Assert.Single(await db.InternalChatMessages.ToArrayAsync()).Id);
            Assert.Equal(message.Id, Assert.Single(await db.InternalChatSendAttempts.ToArrayAsync()).PublishedMessageId);
            Assert.Equal(2, await db.InternalChatAttachments.CountAsync());
            Assert.Equal(2, await db.StorageObjects.CountAsync());
            Assert.Equal(2, await db.StorageProductBindings.CountAsync());
            Assert.Equal(4, await db.StorageReplicas.CountAsync(item => item.Status == StorageReplicaStatuses.Available));
            if (reader is null)
            {
                var revoked = await db.InternalChatMembers
                    .Where(member => member.ThreadId == thread.Id && member.UserId == message.AuthorUserId && member.IsActive)
                    .ExecuteUpdateAsync(set => set.SetProperty(member => member.IsActive, false));
                Assert.Equal(1, revoked);
            }
            else
            {
                Assert.Equal(authorId, message.AuthorUserId);
                Assert.Equal(authorId, Assert.Single(await db.InternalChatMembers.Where(member => member.ThreadId == thread.Id && member.IsActive)
                    .Select(member => member.UserId).ToArrayAsync()));
            }
        }
        if (readerClient is null)
        {
            using var forbidden = await runtime.Client.GetAsync($"/api/internal-chat/attachments/{message.Attachments[0].Id}");
            Assert.Equal(HttpStatusCode.Forbidden, forbidden.StatusCode);
        }
        runtime.AssertNoServerErrors();

        async Task VerifyReplicaCrashRecoveryAsync()
        {
            StorageOperation interrupted;
            string committedPath;
            byte[] committedBytes;
            endpoint.BlockPutAcknowledgement = true;
            var worker = runtime.RunOwnedYandexWorkerAsync();
            try
            {
                await endpoint.PutCommitted.Task.WaitAsync(TimeSpan.FromSeconds(10));
                Assert.Equal(1, endpoint.PutCount);
                Assert.Equal(1, endpoint.PutAttempts);
                await using (var before = runtime.OpenDatabase())
                {
                    var operations = await before.StorageOperations.AsNoTracking()
                        .Where(item => item.OperationType == StorageOperationTypes.Replicate && item.ProviderKey == "yandex-disk").ToArrayAsync();
                    Assert.Equal(2, operations.Length);
                    interrupted = Assert.Single(operations, item => item.Status == StorageOperationStatuses.Running);
                    Assert.Single(operations, item => item.Status == StorageOperationStatuses.Pending);
                    Assert.False(string.IsNullOrWhiteSpace(interrupted.LeaseOwner));
                    Assert.True(interrupted.LeaseExpiresAt > DateTime.UtcNow);
                    Assert.Null(interrupted.CompletedAt);
                    var replica = await before.StorageReplicas.AsNoTracking().SingleAsync(item =>
                        item.StorageObjectGenerationId == interrupted.StorageObjectGenerationId && item.ProviderKey == "yandex-disk");
                    Assert.Equal(StorageReplicaStatuses.Pending, replica.Status);
                    committedPath = RelativeYandexPath(replica);
                    committedBytes = endpoint.GetBytes(committedPath);
                    Assert.Equal(replica.Sha256, Convert.ToHexString(SHA256.HashData(committedBytes)).ToLowerInvariant());
                    Assert.Empty(await before.InternalChatMessages.ToArrayAsync());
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

            // The other attachment can finish while the interrupted lease remains active.
            Assert.Equal(new StorageOperationBatchResult(1, 1, 0, 0, 0), await runtime.RunOwnedYandexWorkerAsync());
            Assert.Equal(2, endpoint.PutCount);
            Assert.Equal(2, endpoint.PutAttempts);
            await using (var due = runtime.OpenDatabase())
            {
                var row = due.StorageOperations.Where(item => item.Id == interrupted.Id);
                var retained = await row.AsNoTracking().SingleAsync();
                Assert.Equal(StorageOperationStatuses.Running, retained.Status);
                Assert.Equal(interrupted.LeaseOwner, retained.LeaseOwner);
                Assert.Equal(interrupted.LeaseExpiresAt, retained.LeaseExpiresAt);
                Assert.Equal(interrupted.PayloadJson, retained.PayloadJson);
                Assert.True(retained.LeaseExpiresAt > DateTime.UtcNow);
                Assert.Null(retained.CompletedAt);
                Assert.Empty(await due.InternalChatMessages.ToArrayAsync());
                Assert.Empty(await due.InternalChatAttachments.ToArrayAsync());
                Assert.Empty(await due.StorageProductBindings.ToArrayAsync());
                var expired = DateTime.UtcNow.AddSeconds(-1);
                Assert.Equal(1, await row.Where(item => item.Status == StorageOperationStatuses.Running && item.LeaseOwner == retained.LeaseOwner)
                    .ExecuteUpdateAsync(set => set.SetProperty(item => item.LeaseExpiresAt, expired)));
            }

            // Recovery has to verify the committed copy even when a new upload link is unavailable.
            endpoint.FailUploadLink = true;
            try
            {
                Assert.Equal(new StorageOperationBatchResult(1, 1, 0, 0, 0), await runtime.RunOwnedYandexWorkerAsync());
            }
            finally { endpoint.FailUploadLink = false; }
            Assert.Equal(2, endpoint.PutCount);
            Assert.Equal(2, endpoint.PutAttempts);
            Assert.Equal(committedBytes, endpoint.GetBytes(committedPath));
            await using var recovered = runtime.OpenDatabase();
            var completed = await recovered.StorageOperations.AsNoTracking().SingleAsync(item => item.Id == interrupted.Id);
            Assert.Equal(StorageOperationStatuses.Succeeded, completed.Status);
            Assert.Equal(interrupted.PayloadJson, completed.PayloadJson);
            Assert.Null(completed.LeaseOwner);
            Assert.Null(completed.LeaseExpiresAt);
            Assert.NotNull(completed.CompletedAt);
            var remoteCopies = await recovered.StorageReplicas.AsNoTracking().Where(item => item.ProviderKey == "yandex-disk").ToArrayAsync();
            Assert.Equal(2, remoteCopies.Length);
            Assert.All(remoteCopies, item => Assert.Equal(StorageReplicaStatuses.Available, item.Status));
            var stored = remoteCopies.Select(item => endpoint.GetBytes(RelativeYandexPath(item))).ToArray();
            Assert.All(originals, original => Assert.Single(stored, bytes => bytes.SequenceEqual(original)));
            Assert.Empty(await recovered.InternalChatMessages.ToArrayAsync());

            static string RelativeYandexPath(StorageReplica replica)
            {
                const string connection = "default/";
                Assert.StartsWith(connection, replica.Locator, StringComparison.Ordinal);
                return replica.Locator[connection.Length..];
            }
        }

        async Task<int> LoginAsync(HttpClient client, string email)
        {
            using var login = await client.PostAsJsonAsync("/api/auth/login", new { email, password = runtime.Password });
            Assert.Equal(HttpStatusCode.OK, login.StatusCode);
            var authentication = Assert.IsType<LoginResponse>(await login.Content.ReadFromJsonAsync<LoginResponse>());
            client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", authentication.Token);
            return authentication.User.Id;
        }

        async Task AssertReaderCannotSeeSendStatusAsync(HttpClient client)
        {
            using var status = await client.GetAsync(prefix + $"/sends/{key}");
            Assert.Equal(HttpStatusCode.NotFound, status.StatusCode);
            Assert.True(status.Headers.CacheControl!.NoStore);
        }

        async Task AssertAttachmentsDownloadAsync(HttpClient client, InternalChatMessageDto published)
        {
            foreach (var attachment in published.Attachments)
            {
                var index = attachment.FileName == "first.txt" ? 0 : 1;
                using var downloaded = await client.GetAsync($"/api/internal-chat/attachments/{attachment.Id}");
                Assert.Equal(HttpStatusCode.OK, downloaded.StatusCode);
                Assert.Equal("text/plain", downloaded.Content.Headers.ContentType?.MediaType);
                Assert.Equal(originals[index], await downloaded.Content.ReadAsByteArrayAsync());
            }
        }

        async Task<HttpResponseMessage> SendAsync(bool changed = false)
        {
            using var body = new MultipartFormDataContent();
            body.Add(new StringContent(key.ToString()), "clientRequestId");
            body.Add(new StringContent("Frozen native chat message"), "text");
            for (var index = 0; index < 2; index++)
            {
                var file = new ByteArrayContent(changed && index == 1 ? [6, 5, 4] : originals[index]);
                file.Headers.ContentType = new MediaTypeHeaderValue("text/plain");
                body.Add(file, "files", index == 0 ? "first.txt" : "second.txt");
            }
            return await runtime.Client.PostAsync(prefix + "/messages", body);
        }
    }

    private static User CreateStaffUser(string email, string name, Role role, string password)
    {
        var user = new User { Email = email, FullName = name, Role = role, IsActive = true, IsApproved = true, IsEmployee = true };
        user.PasswordHash = new PasswordHasher<User>().HashPassword(user, password);
        return user;
    }
}
