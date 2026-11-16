using System.Net;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Http;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Storage;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed class YandexDiskServiceTests
{
    // Token fixtures and their services share this process; parallel workers must not share a disk key ring.
    private static readonly IDataProtectionProvider TestDataProtectionProvider = new EphemeralDataProtectionProvider();

    [Fact]
    public async Task ExistingFolderPickerDoesNotCreateMissingRootOrAcceptAnotherFolder()
    {
        await using var scope = await CreateDbScopeAsync();
        var requests = new List<HttpMethod>();
        var rootMissing = true;
        using var client = new HttpClient(new FakeYandexDiskHandler(request =>
        {
            requests.Add(request.Method);
            return rootMissing ? new HttpResponseMessage(HttpStatusCode.NotFound)
                : JsonResponse("""{"type":"dir","path":"disk:/Other"}""");
        }));
        var service = new YandexDiskService(scope.Db, client);
        var connection = await service.UpsertConnectionAsync(new UpsertYandexDiskConnectionRequest
        { Name = "Clients", OAuthToken = "owned-test-token", RootPath = "/Clients", IsEnabled = true });

        var browse = () => service.ListExistingFoldersPageAsync(connection.Id, "", 0, CancellationToken.None);
        Assert.Equal(404, (await Assert.ThrowsAsync<YandexDiskOperationException>(browse)).StatusCode);
        rootMissing = false;
        Assert.Equal(404, (await Assert.ThrowsAsync<YandexDiskOperationException>(browse)).StatusCode);
        Assert.Equal(new[] { HttpMethod.Get, HttpMethod.Get }, requests);
    }

    [Fact]
    public async Task BoundFolderRejectsReplacementAndUploadsWithoutCreatingParentsOrOverwriting()
    {
        await using var scope = await CreateDbScopeAsync();
        var resourceId = "original-folder";
        var requests = new List<(HttpMethod Method, string Url)>();
        using var client = new HttpClient(new FakeYandexDiskHandler(request =>
        {
            var url = request.RequestUri!.AbsoluteUri;
            requests.Add((request.Method, url));
            if (url.Contains("/resources/upload?", StringComparison.Ordinal))
                return JsonResponse("""{"href":"https://upload.local/case-file"}""");
            if (url == "https://upload.local/case-file") return new HttpResponseMessage(HttpStatusCode.Created);
            return JsonResponse(JsonSerializer.Serialize(new { type = "dir", path = "disk:/Clients/Case 42", resource_id = resourceId }));
        }));
        var service = new YandexDiskService(scope.Db, client);
        var connection = await service.UpsertConnectionAsync(new UpsertYandexDiskConnectionRequest
        { Name = "Clients", OAuthToken = "owned-test-token", RootPath = "/Clients", IsEnabled = true });
        var ct = CancellationToken.None;
        var folder = await service.GetExistingFolderIdentityAsync(connection.Id, "Case 42", ct);
        using var content = new MemoryStream([1, 2, 3]);

        Assert.True((await service.UploadToExistingFolderAsync(connection.Id, folder, "file.pdf", content, "application/pdf", ct)).Success);
        Assert.Contains(requests, row => row.Method == HttpMethod.Get && row.Url.Contains("Case%2042%2Ffile.pdf&overwrite=false", StringComparison.Ordinal));
        Assert.Single(requests, row => row.Method == HttpMethod.Put);

        requests.Clear();
        resourceId = "replacement-folder";
        var failure = await Assert.ThrowsAsync<YandexDiskOperationException>(
            () => service.UploadToExistingFolderAsync(connection.Id, folder, "file.pdf", content, "application/pdf", ct));
        Assert.Equal(409, failure.StatusCode);
        Assert.Single(requests);
    }

    [Theory]
    [InlineData(false, "unchanged")]
    [InlineData(false, "replaced")]
    [InlineData(false, "removed")]
    [InlineData(true, "unchanged")]
    [InlineData(true, "replaced")]
    [InlineData(true, "removed")]
    [InlineData(false, "subfolder replaced")]
    [InlineData(false, "subfolder removed")]
    [InlineData(true, "subfolder replaced")]
    [InlineData(true, "subfolder removed")]
    [InlineData(true, "subfolder replaced before download")]
    public async Task BoundFolderRechecksIdentityBeforeReturningListOrFile(bool download, string change)
    {
        await using var scope = await CreateDbScopeAsync();
        using var content = new MemoryStream([1, 2, 3]);
        var linkIssued = false;
        var targetRead = false;
        var rootChecks = 0;
        var subfolderChecks = 0;
        using var client = new HttpClient(new FakeYandexDiskHandler(request =>
        {
            var url = request.RequestUri!.AbsoluteUri;
            if (url.Contains("/resources/download?", StringComparison.Ordinal))
            {
                linkIssued = true;
                return JsonResponse("""{"href":"https://download.local/from-case"}""");
            }
            if (url == "https://download.local/from-case")
            {
                targetRead = true;
                var body = new StreamContent(content);
                body.Headers.ContentLength = content.Length;
                return new HttpResponseMessage(HttpStatusCode.OK) { Content = body };
            }
            if (url.Contains("&offset=", StringComparison.Ordinal))
            {
                targetRead = true;
                return JsonResponse("""
                    {"type":"dir","path":"disk:/Clients/Case 42/Decisions","_embedded":{"items":[
                      {"type":"file","name":"file.pdf","path":"disk:/Clients/Case 42/Decisions/file.pdf"}],"total":1}}
                    """);
            }

            if (url.Contains("Case%2042%2FDecisions&fields=", StringComparison.Ordinal))
            {
                subfolderChecks++;
                if (targetRead && change == "subfolder removed") return new HttpResponseMessage(HttpStatusCode.NotFound);
                var replaced = targetRead && change == "subfolder replaced" || linkIssued && change == "subfolder replaced before download";
                return JsonResponse(JsonSerializer.Serialize(new
                { type = "dir", path = "disk:/Clients/Case 42/Decisions", resource_id = replaced ? "new-child" : "child" }));
            }

            rootChecks++;
            if (targetRead && change == "removed") return new HttpResponseMessage(HttpStatusCode.NotFound);
            var resourceId = targetRead && change == "replaced" ? "other-folder" : "original-folder";
            return JsonResponse(JsonSerializer.Serialize(new { type = "dir", path = "disk:/Clients/Case 42", resource_id = resourceId }));
        }));
        var service = new YandexDiskService(scope.Db, client);
        var connection = await service.UpsertConnectionAsync(new UpsertYandexDiskConnectionRequest
        { Name = "Clients", OAuthToken = "owned-test-token", RootPath = "/Clients", IsEnabled = true });
        var ct = CancellationToken.None;
        var folder = await service.GetExistingFolderIdentityAsync(connection.Id, "Case 42", ct);
        var changedBeforeDownload = change == "subfolder replaced before download";
        var failureStatus = change == "subfolder removed" ? 404
            : change.StartsWith("subfolder", StringComparison.Ordinal) ? 409 : 412;
        if (download)
        {
            var open = () => service.OpenBoundFileAsync(connection.Id, folder, "Decisions/file.pdf", ct);
            if (change == "unchanged")
            {
                await using var file = await open();
                Assert.Equal(1, file.File.Content.ReadByte());
            }
            else
            {
                Assert.Equal(failureStatus, (await Assert.ThrowsAsync<YandexDiskOperationException>(open)).StatusCode);
                Assert.Equal(changedBeforeDownload, content.CanRead);
            }
        }
        else
        {
            var list = () => service.ListBoundFolderAsync(connection.Id, folder, "Decisions", 0, ct);
            if (change == "unchanged")
                Assert.Equal("file.pdf", Assert.Single((await list()).Page.Items).Name);
            else
                Assert.Equal(failureStatus, (await Assert.ThrowsAsync<YandexDiskOperationException>(list)).StatusCode);
        }

        Assert.Equal(!changedBeforeDownload, targetRead);
        Assert.Equal(download && !changedBeforeDownload ? 4 : 3, rootChecks);
        var rejectedAtRoot = change is "removed" or "replaced";
        Assert.Equal(download ? rejectedAtRoot || changedBeforeDownload ? 2 : 3 : rejectedAtRoot ? 1 : 2, subfolderChecks);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task BoundSubfolderMustExistBeforeUploading(bool subfolderExists)
    {
        await using var scope = await CreateDbScopeAsync();
        var requests = new List<(HttpMethod Method, string Url)>();
        using var client = new HttpClient(new FakeYandexDiskHandler(request =>
        {
            var url = request.RequestUri!.AbsoluteUri;
            requests.Add((request.Method, url));
            if (url == "https://upload.local/case-file") return new HttpResponseMessage(HttpStatusCode.Created);
            if (url.Contains("/resources/upload?", StringComparison.Ordinal))
                return JsonResponse("""{"href":"https://upload.local/case-file"}""");
            if (url.Contains("Case%2042%2FDecisions&", StringComparison.Ordinal))
                return subfolderExists
                    ? JsonResponse("""{"type":"dir","path":"disk:/Clients/Case 42/Decisions","resource_id":"child"}""")
                    : new HttpResponseMessage(HttpStatusCode.NotFound);
            return JsonResponse("""{"type":"dir","path":"disk:/Clients/Case 42","resource_id":"case"}""");
        }));
        var service = new YandexDiskService(scope.Db, client);
        var connection = await service.UpsertConnectionAsync(new UpsertYandexDiskConnectionRequest
        { Name = "Clients", OAuthToken = "owned-test-token", RootPath = "/Clients", IsEnabled = true });
        var ct = CancellationToken.None;
        var folder = await service.GetExistingFolderIdentityAsync(connection.Id, "Case 42", ct);
        using var content = new MemoryStream([1, 2, 3]);
        var copy = () => service.UploadToExistingFolderAsync(connection.Id, folder, "Decisions/file.pdf", content, "application/pdf", ct);

        if (!subfolderExists)
        {
            Assert.Equal(404, (await Assert.ThrowsAsync<YandexDiskOperationException>(copy)).StatusCode);
            Assert.DoesNotContain(requests, row => row.Url.Contains("/resources/upload?", StringComparison.Ordinal) || row.Method != HttpMethod.Get);
            return;
        }

        Assert.True((await copy()).Success);
        Assert.Contains(requests, row => row.Url.Contains("Case%2042%2FDecisions%2Ffile.pdf&overwrite=false", StringComparison.Ordinal));
        Assert.Single(requests, row => row.Method == HttpMethod.Put);
    }

    [Theory]
    [InlineData("unchanged")]
    [InlineData("replaced")]
    [InlineData("removed")]
    [InlineData("different path")]
    [InlineData("root")]
    public async Task BoundListingCopyAndDownloadCheckTheFolderSelectedInThePicker(string change)
    {
        await using var scope = await CreateDbScopeAsync();
        var resourceId = "original-subfolder";
        var folderMissing = false;
        var continuedListings = 0;
        var transfers = new List<string>();
        using var client = new HttpClient(new FakeYandexDiskHandler(request =>
        {
            var url = request.RequestUri!.AbsoluteUri;
            if (url.Contains("&offset=100", StringComparison.Ordinal)) continuedListings++;
            if (url.Contains("/resources/upload?", StringComparison.Ordinal))
            {
                transfers.Add("upload link");
                return JsonResponse("""{"href":"https://upload.local/case-file"}""");
            }
            if (url == "https://upload.local/case-file")
            {
                transfers.Add("put");
                return new HttpResponseMessage(HttpStatusCode.Created);
            }
            if (url.Contains("/resources/download?", StringComparison.Ordinal))
            {
                transfers.Add("download link");
                return JsonResponse("""{"href":"https://download.local/case-file"}""");
            }
            if (url == "https://download.local/case-file")
            {
                transfers.Add("download");
                return new HttpResponseMessage(HttpStatusCode.OK) { Content = new ByteArrayContent([1, 2, 3]) };
            }
            var path = "disk:/Clients/Case 42";
            var id = "case-folder";
            if (url.Contains("%2FDecisions&", StringComparison.Ordinal))
            {
                if (folderMissing) return new HttpResponseMessage(HttpStatusCode.NotFound);
                path += "/Decisions";
                id = resourceId;
            }
            if (url.Contains("%2FContracts&", StringComparison.Ordinal))
            {
                path += "/Contracts";
                id = resourceId;
            }
            return JsonResponse(JsonSerializer.Serialize(new { type = "dir", path, resource_id = id }));
        }));
        var service = new YandexDiskService(scope.Db, client);
        var connection = await service.UpsertConnectionAsync(new UpsertYandexDiskConnectionRequest
        { Name = "Clients", OAuthToken = "owned-test-token", RootPath = "/Clients", IsEnabled = true });
        var ct = CancellationToken.None;
        var folder = await service.GetExistingFolderIdentityAsync(connection.Id, "Case 42", ct);
        var listed = await service.ListBoundFolderAsync(connection.Id, folder, "Decisions", 0, ct);
        var version = Assert.IsType<string>(listed.FolderVersion);
        Assert.Matches("^[A-F0-9]{64}$", version);
        Assert.Equal(version, (await service.ListBoundFolderAsync(connection.Id, folder, "Decisions", 100, ct, version)).FolderVersion);
        Assert.Equal(1, continuedListings);
        if (change == "replaced") resourceId = "new-subfolder";
        if (change == "removed") folderMissing = true;
        var file = change == "different path" ? "Contracts/file.pdf" : change == "root" ? "file.pdf" : "Decisions/file.pdf";
        if (change != "unchanged")
        {
            var pageFolder = change == "different path" ? "Contracts" : change == "root" ? "" : "Decisions";
            var failedListing = await Assert.ThrowsAsync<YandexDiskOperationException>(
                () => service.ListBoundFolderAsync(connection.Id, folder, pageFolder, 100, ct, version));
            Assert.Equal(409, failedListing.StatusCode);
            Assert.True(failedListing.FolderSelectionChanged);
            Assert.Equal(1, continuedListings);
        }
        using var content = new MemoryStream([1, 2, 3]);
        var copy = () => service.UploadToExistingFolderAsync(connection.Id, folder, file, content, "application/pdf", ct, version);

        if (change == "unchanged")
        {
            Assert.True((await copy()).Success);
            Assert.Equal(new[] { "upload link", "put" }, transfers);
            await using var download = await service.OpenBoundFileAsync(connection.Id, folder, file, ct, version);
            Assert.Equal(1, download.File.Content.ReadByte());
            Assert.Equal(new[] { "upload link", "put", "download link", "download" }, transfers);
            using var different = new MemoryStream([1, 9, 3]);
            var mismatch = await Assert.ThrowsAsync<YandexDiskOperationException>(
                () => service.OpenMatchingBoundFileAsync(connection.Id, folder, file, different, ct, version));
            Assert.Equal(409, mismatch.StatusCode);
            Assert.True(mismatch.FileContentChanged);
            content.Position = 0;
            await using var verified = await service.OpenMatchingBoundFileAsync(connection.Id, folder, file, content, ct, version);
            Assert.Equal(3, verified.File.SizeBytes);
            using var buffered = new MemoryStream();
            await verified.File.Content.CopyToAsync(buffered, ct);
            Assert.Equal(new byte[] { 1, 2, 3 }, buffered.ToArray());
            Assert.Equal(3, transfers.Count(kind => kind == "download"));
            resourceId = "new-subfolder";
            var replaced = await Assert.ThrowsAsync<YandexDiskOperationException>(() => download.ConfirmFolderAsync(ct));
            Assert.Equal(409, replaced.StatusCode);
            Assert.True(replaced.FolderSelectionChanged);
            Assert.True((await Assert.ThrowsAsync<YandexDiskOperationException>(() => verified.ConfirmFolderAsync(ct))).FolderSelectionChanged);
            return;
        }

        var failure = await Assert.ThrowsAsync<YandexDiskOperationException>(copy);
        Assert.Equal(409, failure.StatusCode);
        Assert.True(failure.FolderSelectionChanged);
        Assert.False(failure.OutcomeUnknown);
        var verification = await Assert.ThrowsAsync<YandexDiskOperationException>(
            () => service.VerifyBoundFileAsync(connection.Id, folder, file, content, ct, version));
        Assert.True(verification.FolderSelectionChanged);
        var failedDownload = await Assert.ThrowsAsync<YandexDiskOperationException>(
            () => service.OpenBoundFileAsync(connection.Id, folder, file, ct, version));
        Assert.Equal(409, failedDownload.StatusCode);
        Assert.True(failedDownload.FolderSelectionChanged);
        Assert.Empty(transfers);
    }

    [Theory]
    [InlineData("same", BoundDiskFileVerification.Match)]
    [InlineData("different", BoundDiskFileVerification.Different)]
    [InlineData("different-size", BoundDiskFileVerification.Different)]
    [InlineData("missing", BoundDiskFileVerification.Unconfirmed)]
    [InlineData("folder-replaced", BoundDiskFileVerification.Unconfirmed)]
    [InlineData("different-folder-replaced", BoundDiskFileVerification.Unconfirmed)]
    public async Task VerifyBoundFileOnlyReadsAndChecksTheContentsAndDestination(string scenario, BoundDiskFileVerification expected)
    {
        await using var scope = await CreateDbScopeAsync();
        var responseRead = false;
        var downloadLinks = 0;
        using var client = new HttpClient(new FakeYandexDiskHandler(request =>
        {
            Assert.Equal(HttpMethod.Get, request.Method);
            var url = request.RequestUri!.AbsoluteUri;
            Assert.DoesNotContain("/resources/upload?", url, StringComparison.Ordinal);
            if (url.Contains("/resources/download?", StringComparison.Ordinal))
            {
                downloadLinks++;
                return scenario == "missing" ? new HttpResponseMessage(HttpStatusCode.NotFound)
                    : JsonResponse("""{"href":"https://download.local/case-file"}""");
            }
            if (url == "https://download.local/case-file")
            {
                responseRead = true;
                return new HttpResponseMessage(HttpStatusCode.OK)
                {
                    Content = new ByteArrayContent(scenario switch
                    {
                        "different" or "different-folder-replaced" => [1, 2, 4],
                        "different-size" => [1, 2],
                        _ => [1, 2, 3],
                    }),
                };
            }
            var child = url.Contains("Case%2042%2FDecisions&", StringComparison.Ordinal);
            var path = child ? "disk:/Clients/Case 42/Decisions" : "disk:/Clients/Case 42";
            var replaced = responseRead && (scenario is "folder-replaced" or "different-folder-replaced");
            var resourceId = child ? replaced ? "replacement" : "child" : "case";
            return JsonResponse(JsonSerializer.Serialize(new { type = "dir", path, resource_id = resourceId }));
        }));
        var service = new YandexDiskService(scope.Db, client);
        var connection = await service.UpsertConnectionAsync(new UpsertYandexDiskConnectionRequest
        { Name = "Clients", OAuthToken = "owned-test-token", RootPath = "/Clients", IsEnabled = true });
        var folder = await service.GetExistingFolderIdentityAsync(connection.Id, "Case 42", default);
        using var original = new MemoryStream([1, 2, 3]);
        Assert.Equal(expected, await service.VerifyBoundFileAsync(connection.Id, folder, "Decisions/file.pdf", original, default));
        Assert.Equal(1, downloadLinks);
    }

    [Theory]
    [InlineData(false, "unchanged", 0, 1)]
    [InlineData(true, "unchanged", 0, 1)]
    [InlineData(false, "after-link", 412, 0)]
    [InlineData(true, "after-link", 409, 0)]
    [InlineData(false, "after-upload", 502, 1)]
    [InlineData(true, "after-upload", 502, 1)]
    [InlineData(true, "metadata-unavailable", 502, 1)]
    public async Task BoundUploadChecksTheDestinationBeforeSendingBytesAndBeforeConfirming(bool useSubfolder,
        string change, int expectedStatus, int expectedUploads)
    {
        await using var scope = await CreateDbScopeAsync();
        var linkIssued = false;
        var uploads = 0;
        using var client = new HttpClient(new FakeYandexDiskHandler(request =>
        {
            var url = request.RequestUri!.AbsoluteUri;
            if (url.Contains("/resources/upload?", StringComparison.Ordinal))
            {
                linkIssued = true;
                return JsonResponse("""{"href":"https://upload.local/bound-copy"}""");
            }
            if (url == "https://upload.local/bound-copy")
            {
                Assert.Equal(HttpMethod.Put, request.Method);
                uploads++;
                return new HttpResponseMessage(HttpStatusCode.Created);
            }

            var isSubfolder = url.Contains("Case%2042%2FDecisions&", StringComparison.Ordinal);
            var isDestination = isSubfolder == useSubfolder;
            if (isDestination && uploads > 0 && change == "metadata-unavailable")
                return new HttpResponseMessage(HttpStatusCode.ServiceUnavailable);

            var changed = isDestination && (linkIssued && change == "after-link" || uploads > 0 && change == "after-upload");
            var resourceId = changed ? "replacement" : isSubfolder ? "subfolder" : "case";
            var path = isSubfolder ? "disk:/Clients/Case 42/Decisions" : "disk:/Clients/Case 42";
            return JsonResponse(JsonSerializer.Serialize(new { type = "dir", path, resource_id = resourceId }));
        }));
        var service = new YandexDiskService(scope.Db, client);
        var connection = await service.UpsertConnectionAsync(new UpsertYandexDiskConnectionRequest
        { Name = "Clients", OAuthToken = "owned-test-token", RootPath = "/Clients", IsEnabled = true });
        var ct = CancellationToken.None;
        var folder = await service.GetExistingFolderIdentityAsync(connection.Id, "Case 42", ct);
        using var content = new MemoryStream([1, 2, 3]);
        var file = useSubfolder ? "Decisions/file.pdf" : "file.pdf";
        var copy = () => service.UploadToExistingFolderAsync(connection.Id, folder, file, content, "application/pdf", ct);

        if (expectedStatus == 0)
        {
            var result = await copy();
            Assert.True(result.Success);
            Assert.Equal("/Case 42/" + file, result.Path);
        }
        else
        {
            var error = await Assert.ThrowsAsync<YandexDiskOperationException>(copy);
            Assert.Equal(expectedStatus, error.StatusCode);
            Assert.Equal(expectedUploads > 0, error.OutcomeUnknown);
        }
        Assert.True(linkIssued);
        Assert.Equal(expectedUploads, uploads);
        Assert.True(content.CanRead);
    }

    [Theory]
    [InlineData(false, true, false)]
    [InlineData(false, false, false)]
    [InlineData(true, true, false)]
    [InlineData(true, false, false)]
    [InlineData(true, true, true)]
    [InlineData(true, true, false, true)]
    [InlineData(true, true, true, true)]
    public async Task BoundUploadConfirmsIdenticalContentAfterConflictOrLostResponse(bool lostResponse, bool identical,
        bool replaceFolder, bool useSubfolder = false)
    {
        await using var scope = await CreateDbScopeAsync();
        var uploads = 0;
        var downloads = 0;
        using var client = new HttpClient(new AsyncFakeYandexDiskHandler(async request =>
        {
            var url = request.RequestUri!.AbsoluteUri;
            if (url.Contains("/resources/upload?", StringComparison.Ordinal))
            {
                Assert.EndsWith("&overwrite=false", url, StringComparison.Ordinal);
                return lostResponse ? JsonResponse("""{"href":"https://upload.local/case-file"}""")
                    : new HttpResponseMessage(HttpStatusCode.Conflict);
            }
            if (url == "https://upload.local/case-file")
            {
                uploads++;
                Assert.Equal(new byte[] { 1, 2, 3 }, await request.Content!.ReadAsByteArrayAsync());
                throw new HttpRequestException("Response lost after PUT.");
            }
            if (url.Contains("/resources/download?", StringComparison.Ordinal))
                return JsonResponse("""{"href":"https://download.local/case-file"}""");
            if (url == "https://download.local/case-file")
            {
                downloads++;
                var bytes = new byte[] { 1, 2, identical ? (byte)3 : (byte)4 };
                var body = new ByteArrayContent(bytes);
                body.Headers.ContentLength = bytes.Length;
                return new HttpResponseMessage(HttpStatusCode.OK) { Content = body };
            }
            var isSubfolder = url.Contains("Case%2042%2FDecisions&", StringComparison.Ordinal);
            var folderId = replaceFolder && isSubfolder == useSubfolder && downloads > 0
                ? "replacement-folder" : isSubfolder ? "subfolder" : "original-folder";
            var path = isSubfolder ? "disk:/Clients/Case 42/Decisions" : "disk:/Clients/Case 42";
            return JsonResponse(JsonSerializer.Serialize(new { type = "dir", path, resource_id = folderId }));
        }));
        var service = new YandexDiskService(scope.Db, client);
        var connection = await service.UpsertConnectionAsync(new UpsertYandexDiskConnectionRequest
        { Name = "Clients", OAuthToken = "owned-test-token", RootPath = "/Clients", IsEnabled = true });
        var ct = CancellationToken.None;
        var folder = await service.GetExistingFolderIdentityAsync(connection.Id, "Case 42", ct);
        using var content = new MemoryStream([99, 1, 2, 3]);
        content.Position = 1;

        var file = useSubfolder ? "Decisions/file.pdf" : "file.pdf";
        var copy = () => service.UploadToExistingFolderAsync(connection.Id, folder, file, content, "application/pdf", ct);
        if (identical && !replaceFolder)
        {
            Assert.True((await copy()).Success);
        }
        else
        {
            var error = await Assert.ThrowsAsync<YandexDiskOperationException>(copy);
            Assert.Equal(lostResponse ? 502 : 409, error.StatusCode);
            Assert.Equal(lostResponse, error.OutcomeUnknown);
        }

        Assert.Equal(lostResponse ? 1 : 0, uploads);
        Assert.Equal(1, downloads);
        Assert.True(content.CanRead);
    }

    [Theory]
    [InlineData(1000L, 200L, 800L)]
    [InlineData(1000L, 1000L, 0L)]
    [InlineData(1000L, 1200L, 0L)]
    [InlineData(long.MaxValue, 0L, long.MaxValue)]
    public async Task CapacityUsesLiveAccountQuotaAndGroupsConnectionAliases(long total, long used, long available)
    {
        await using var scope = await CreateDbScopeAsync();
        var requests = 0;
        using var client = new HttpClient(new FakeYandexDiskHandler(request =>
        {
            requests++;
            Assert.Equal(HttpMethod.Get, request.Method);
            Assert.Equal("https://cloud-api.yandex.net/v1/disk?fields=total_space,used_space,user.uid", request.RequestUri!.AbsoluteUri);
            Assert.Equal("OAuth", request.Headers.Authorization!.Scheme);
            Assert.Equal("owned-capacity-token", request.Headers.Authorization.Parameter);
            return JsonResponse(JsonSerializer.Serialize(new
            {
                total_space = total,
                used_space = used,
                trash_size = 100,
                user = new { uid = "128280859" }
            }));
        }));
        var service = new YandexDiskService(scope.Db, client);
        var connectionIds = new List<string>();
        foreach (var name in new[] { "first", "second" })
            connectionIds.Add((await service.UpsertConnectionAsync(new UpsertYandexDiskConnectionRequest
            { Name = name, OAuthToken = "owned-capacity-token", RootPath = "/" + name, IsEnabled = true })).Id);
        var provider = new YandexDiskStorageProvider(service);
        var before = DateTimeOffset.UtcNow;
        var first = await provider.ObserveCapacityAsync("first-resource", connectionIds[0], 50, CancellationToken.None);
        var second = await provider.ObserveCapacityAsync("second-resource", connectionIds[1], 60, CancellationToken.None);
        Assert.Equal(available, first.AvailableBytes);
        Assert.Equal("first-resource", first.Key);
        Assert.Equal(50, first.MinimumFreeBytes);
        Assert.InRange(first.ObservedAt, before, DateTimeOffset.UtcNow);
        Assert.Equal("yandex-disk-account:128280859", first.GroupId);
        Assert.Equal(first.GroupId, second.GroupId);
        Assert.Equal(2, requests); // Fresh observations, no stale quota cache.
        var budget = StorageCapacityBudget.Evaluate([first, second], [],
            [new("first-resource", 500, "first-write"), new("second-resource", 500, "second-write")],
            DateTimeOffset.UtcNow, TimeSpan.FromMinutes(1));
        Assert.Single(budget.Groups);
        Assert.Equal(1000, budget.Groups[0].AdditionalBytes);
        if (available == 800) Assert.False(budget.CanSchedule);
    }

    [Theory]
    [InlineData("{}")]
    [InlineData("null")]
    [InlineData("[]")]
    [InlineData("not-json")]
    [InlineData("{\"total_space\":1000,\"used_space\":0,\"user\":{\"uid\":\"\"}}")]
    [InlineData("{\"total_space\":1000,\"used_space\":0,\"user\":{\"uid\":\"wrong/account\"}}")]
    [InlineData("{\"total_space\":-1,\"used_space\":0,\"user\":{\"uid\":\"1\"}}")]
    [InlineData("{\"total_space\":1000,\"used_space\":-1,\"user\":{\"uid\":\"1\"}}")]
    [InlineData("{\"total_space\":1000,\"user\":{\"uid\":\"1\"}}")]
    [InlineData("{\"total_space\":1000,\"used_space\":0.5,\"user\":{\"uid\":\"1\"}}")]
    [InlineData("{\"total_space\":9223372036854775808,\"used_space\":0,\"user\":{\"uid\":\"1\"}}")]
    public async Task CapacityMalformedResponseRemainsUnknown(string json)
    {
        await using var scope = await CreateDbScopeAsync();
        using var client = new HttpClient(new FakeYandexDiskHandler(_ => JsonResponse(json)));
        var service = new YandexDiskService(scope.Db, client);
        await service.UpdateSettingsAsync(new() { OAuthToken = "owned-capacity-token" });
        var observation = await new YandexDiskStorageProvider(service).ObserveCapacityAsync("resource", "default", 50, CancellationToken.None);
        Assert.Null(observation.AvailableBytes);
        Assert.Empty(observation.GroupId);
        Assert.False(StorageCapacityBudget.Evaluate([observation], [], [new("resource", 1, "write")],
            DateTimeOffset.UtcNow, TimeSpan.FromMinutes(1)).CanSchedule);
    }

    [Theory]
    [InlineData(401)]
    [InlineData(403)]
    [InlineData(429)]
    [InlineData(503)]
    public async Task CapacityHttpErrorsRemainUnknown(int status)
    {
        await using var scope = await CreateDbScopeAsync();
        using var client = new HttpClient(new FakeYandexDiskHandler(_ => new((HttpStatusCode)status)
        { Content = new StringContent("{\"message\":\"owned unavailable\"}") }));
        var service = new YandexDiskService(scope.Db, client);
        await service.UpdateSettingsAsync(new() { OAuthToken = "owned-capacity-token" });
        Assert.Null((await new YandexDiskStorageProvider(service).ObserveCapacityAsync("resource", "default", 50, CancellationToken.None)).AvailableBytes);
    }

    [Fact]
    public async Task CapacityDisabledMissingConnectionAndCallerCancellationDoNotContactCloud()
    {
        await using var scope = await CreateDbScopeAsync();
        var requests = 0;
        using var client = new HttpClient(new FakeYandexDiskHandler(_ => { requests++; return JsonResponse("{}"); }));
        var service = new YandexDiskService(scope.Db, client);
        var disabled = await service.UpsertConnectionAsync(new() { Name = "disabled", OAuthToken = "owned-capacity-token", IsEnabled = false });
        var provider = new YandexDiskStorageProvider(service);
        foreach (var id in new string?[] { null, "missing", disabled.Id })
            Assert.Null((await provider.ObserveCapacityAsync("resource", id, 50, CancellationToken.None)).AvailableBytes);
        using var cts = new CancellationTokenSource(); cts.Cancel();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => provider.ObserveCapacityAsync("resource", disabled.Id, 50, cts.Token));
        Assert.Equal(0, requests);
    }

    [Fact]
    public async Task UpdateSettings_NormalizesRootPathAndDoesNotReturnToken()
    {
        await using var scope = await CreateDbScopeAsync();
        var service = new YandexDiskService(scope.Db, new HttpClient(new FakeYandexDiskHandler(_ => JsonResponse("{}"))));

        var settings = await service.UpdateSettingsAsync(new UpdateYandexDiskSettingsRequest
        {
            OAuthToken = "secret-token-123456",
            RootPath = "/PayPlanner/Test/",
        }, CancellationToken.None);

        Assert.True(settings.IsConfigured);
        Assert.Equal("disk:/PayPlanner/Test", settings.RootPath);
        Assert.Equal("secr...3456", settings.TokenPreview);
        Assert.DoesNotContain("secret-token", settings.TokenPreview);

        var storedToken = await scope.Db.SystemSettings.SingleAsync(item => item.Key == "integrations.yandexDisk.oauthToken");
        Assert.StartsWith("protected:v1:", storedToken.Value);
        Assert.DoesNotContain("secret-token-123456", storedToken.Value);
    }

    [Fact]
    public async Task OAuthFlow_UsesSharedYandexApplicationAndStoresProtectedDiskToken()
    {
        await using var scope = await CreateDbScopeAsync();
        var now = DateTime.UtcNow;
        scope.Db.SystemSettings.AddRange(
            new SystemSetting { Key = "auth.yandex.enabled", Value = "true", CreatedAt = now, UpdatedAt = now },
            new SystemSetting { Key = "auth.yandex.clientId", Value = "shared-client", CreatedAt = now, UpdatedAt = now },
            new SystemSetting { Key = "auth.yandex.clientSecret", Value = "shared-secret", CreatedAt = now, UpdatedAt = now });
        await scope.Db.SaveChangesAsync();

        var externalRequestCount = 0;
        var service = new YandexDiskService(
            scope.Db,
            new HttpClient(new FakeYandexDiskHandler(request =>
            {
                externalRequestCount++;
                if (request.RequestUri?.AbsoluteUri.StartsWith("https://oauth.yandex.ru/token", StringComparison.Ordinal) == true)
                {
                    return JsonResponse("""{"access_token":"oauth-disk-token","token_type":"bearer"}""");
                }

                Assert.Equal("OAuth", request.Headers.Authorization?.Scheme);
                Assert.Equal("oauth-disk-token", request.Headers.Authorization?.Parameter);
                return JsonResponse("""{"user":{"login":"company"}}""");
            })),
            new ConfigurationBuilder().Build(),
            TestDataProtectionProvider);
        var httpContext = new DefaultHttpContext();
        httpContext.Request.Scheme = "https";
        httpContext.Request.Host = new HostString("crm.elitpravo.com");

        var started = await service.StartOAuthAsync(7, new StartYandexDiskAuthRequest
        {
            Name = "Рабочий диск",
            RootPath = "disk:/PayPlanner",
            ReturnUrl = "/?ppTab=settings&settingsSection=yandex-disk",
        }, httpContext.Request, CancellationToken.None);

        Assert.Contains("client_id=shared-client", started.AuthUrl);
        Assert.Contains("cloud_api%3Adisk.read", started.AuthUrl);
        Assert.Contains(Uri.EscapeDataString("https://crm.elitpravo.com/api/yandex-disk/auth/callback"), started.AuthUrl);
        var oauthQuery = Microsoft.AspNetCore.WebUtilities.QueryHelpers.ParseQuery(new Uri(started.AuthUrl).Query);
        var deviceId = Assert.Single(oauthQuery["device_id"]);
        Assert.NotNull(deviceId);
        Assert.StartsWith("pp-yd-", deviceId);
        Assert.InRange(deviceId.Length, 6, 50);

        var html = await service.HandleOAuthCallbackAsync(started.State, "confirmation-code", null, null, httpContext.Request, CancellationToken.None);
        Assert.Contains("Яндекс.Диск подключён", html);

        var status = await service.GetOAuthStatusAsync(7, started.State, CancellationToken.None);
        Assert.True(status.Completed);
        Assert.Equal("completed", status.Status);
        Assert.False(string.IsNullOrWhiteSpace(status.ConnectionId));

        var completedRequestCount = externalRequestCount;
        var repeatedHtml = await service.HandleOAuthCallbackAsync(started.State, "confirmation-code", null, null, httpContext.Request, CancellationToken.None);
        Assert.Contains("уже подключён", repeatedHtml);
        Assert.Equal(completedRequestCount, externalRequestCount);

        var overview = await service.GetConnectionsOverviewAsync(CancellationToken.None);
        var connection = Assert.Single(overview.Connections);
        Assert.True(connection.IsConfigured);
        Assert.Equal("Рабочий диск", connection.Name);

        var storedConnections = await scope.Db.SystemSettings.SingleAsync(item => item.Key == "integrations.yandexDisk.connections");
        Assert.Contains("protected:v1:", storedConnections.Value);
        Assert.DoesNotContain("oauth-disk-token", storedConnections.Value);
    }

    [Fact]
    public async Task ListAsync_UsesOAuthHeaderAndMapsRelativePaths()
    {
        await using var scope = await CreateDbScopeAsync();
        scope.Db.SystemSettings.Add(new SystemSetting { Key = "integrations.yandexDisk.oauthToken", Value = "ya-token", CreatedAt = DateTime.UtcNow, UpdatedAt = DateTime.UtcNow });
        scope.Db.SystemSettings.Add(new SystemSetting { Key = "integrations.yandexDisk.rootPath", Value = "disk:/PayPlanner", CreatedAt = DateTime.UtcNow, UpdatedAt = DateTime.UtcNow });
        await scope.Db.SaveChangesAsync();

        HttpRequestMessage? captured = null;
        var service = new YandexDiskService(scope.Db, new HttpClient(new FakeYandexDiskHandler(request =>
        {
            captured = request;
            return JsonResponse("""
            {
              "name": "Docs",
              "path": "disk:/PayPlanner/Docs",
              "type": "dir",
              "_embedded": {
                "limit": 100,
                "offset": 0,
                "total": 1,
                "items": [
                  {
                    "name": "contract.txt",
                    "path": "disk:/PayPlanner/Docs/contract.txt",
                    "type": "file",
                    "mime_type": "text/plain",
                    "size": 12,
                    "modified": "2026-06-01T03:00:00Z"
                  }
                ]
              }
            }
            """);
        })));

        var result = await service.ListAsync("/Docs", 100, 0, CancellationToken.None);

        Assert.Equal("/Docs", result.Current.Path);
        var item = Assert.Single(result.Items);
        Assert.Equal("/Docs/contract.txt", item.Path);
        Assert.Equal("text/plain", item.MimeType);
        Assert.Equal("OAuth", captured?.Headers.Authorization?.Scheme);
        Assert.Equal("ya-token", captured?.Headers.Authorization?.Parameter);
        Assert.Contains("path=disk%3A%2FPayPlanner%2FDocs", captured?.RequestUri?.Query);
    }

    [Fact]
    public async Task ListAsync_CreatesMissingRootFolderAndRetries()
    {
        await using var scope = await CreateDbScopeAsync();
        scope.Db.SystemSettings.Add(new SystemSetting { Key = "integrations.yandexDisk.oauthToken", Value = "ya-token", CreatedAt = DateTime.UtcNow, UpdatedAt = DateTime.UtcNow });
        scope.Db.SystemSettings.Add(new SystemSetting { Key = "integrations.yandexDisk.rootPath", Value = "disk:/PayPlanner", CreatedAt = DateTime.UtcNow, UpdatedAt = DateTime.UtcNow });
        await scope.Db.SaveChangesAsync();

        var requests = new List<string>();
        var rootReads = 0;
        var service = new YandexDiskService(scope.Db, new HttpClient(new FakeYandexDiskHandler(request =>
        {
            requests.Add($"{request.Method} {request.RequestUri}");
            if (request.Method == HttpMethod.Get && ++rootReads == 1)
            {
                return new HttpResponseMessage(HttpStatusCode.NotFound)
                {
                    Content = new StringContent("""{"message":"Not Found","error":"DiskNotFoundError"}""", Encoding.UTF8, "application/json"),
                };
            }

            if (request.Method == HttpMethod.Put)
            {
                return new HttpResponseMessage(HttpStatusCode.Created);
            }

            return JsonResponse("""{ "name": "PayPlanner", "path": "disk:/PayPlanner", "type": "dir", "_embedded": { "limit": 100, "offset": 0, "total": 0, "items": [] } }""");
        })));

        var result = await service.ListAsync(null, 100, 0, CancellationToken.None);

        Assert.Empty(result.Items);
        Assert.Equal(2, rootReads);
        Assert.Contains(requests, item => item.StartsWith("PUT https://cloud-api.yandex.net/v1/disk/resources?path=disk%3A%2FPayPlanner", StringComparison.Ordinal));
    }

    [Fact]
    public async Task ConnectionEndpoints_SaveSeveralYandexDiskAccountsAndUseSelectedOneForFiles()
    {
        await using var scope = await CreateDbScopeAsync();
        HttpRequestMessage? captured = null;
        var service = new YandexDiskService(scope.Db, new HttpClient(new FakeYandexDiskHandler(request =>
        {
            captured = request;
            return JsonResponse("""
            {
              "name": "Reports",
              "path": "disk:/Archive/Reports",
              "type": "dir",
              "_embedded": {
                "limit": 100,
                "offset": 0,
                "total": 0,
                "items": []
              }
            }
            """);
        })));

        var main = await service.UpsertConnectionAsync(new UpsertYandexDiskConnectionRequest
        {
            Name = "Я.Диск основной",
            OAuthToken = "main-token",
            RootPath = "disk:/PayPlanner",
            IsEnabled = true,
        }, CancellationToken.None);
        var archive = await service.UpsertConnectionAsync(new UpsertYandexDiskConnectionRequest
        {
            Name = "Я.Диск архив",
            OAuthToken = "archive-token",
            RootPath = "/Archive",
            IsEnabled = true,
        }, CancellationToken.None);

        var overview = await service.GetConnectionsOverviewAsync(CancellationToken.None);
        Assert.Equal(2, overview.Connections.Count);
        Assert.Contains(overview.Connections, item => item.Id == main.Id && item.TokenPreview == "main...oken");
        Assert.Contains(overview.Connections, item => item.Id == archive.Id && item.RootPath == "disk:/Archive");

        var result = await service.ListAsync(archive.Id, "/Reports", 100, 0, CancellationToken.None);

        Assert.Equal("/Reports", result.Current.Path);
        Assert.Equal("OAuth", captured?.Headers.Authorization?.Scheme);
        Assert.Equal("archive-token", captured?.Headers.Authorization?.Parameter);
        Assert.Contains("path=disk%3A%2FArchive%2FReports", captured?.RequestUri?.Query);
        Assert.NotNull(await scope.Db.SystemSettings.SingleOrDefaultAsync(item => item.Key == "integrations.yandexDisk.connections"));
        var legacyToken = (await scope.Db.SystemSettings.SingleAsync(item => item.Key == "integrations.yandexDisk.oauthToken")).Value;
        Assert.StartsWith("protected:v1:", legacyToken);
        Assert.DoesNotContain("main-token", legacyToken);
    }

    [Fact]
    public async Task ProtectedTokenFromAnotherKeyRing_KeepsSettingsReadableAndRequiresReconnectWithoutLosingToken()
    {
        await using var scope = await CreateDbScopeAsync();
        var httpClient = new HttpClient(new FakeYandexDiskHandler(_ => JsonResponse("{}")));
        var writer = new YandexDiskService(
            scope.Db,
            httpClient,
            new ConfigurationBuilder().Build(),
            new EphemeralDataProtectionProvider());
        var created = await writer.UpsertConnectionAsync(new UpsertYandexDiskConnectionRequest
        {
            Name = "Архивный диск",
            OAuthToken = "production-only-token",
            RootPath = "disk:/Archive",
            IsEnabled = true,
        }, CancellationToken.None);
        var storedSetting = await scope.Db.SystemSettings.SingleAsync(item => item.Key == "integrations.yandexDisk.connections");
        var originalProtectedToken = ReadFirstConnectionToken(storedSetting.Value);

        var reader = new YandexDiskService(
            scope.Db,
            httpClient,
            new ConfigurationBuilder().Build(),
            new EphemeralDataProtectionProvider());

        var overview = await reader.GetConnectionsOverviewAsync(CancellationToken.None);
        var connection = Assert.Single(overview.Connections);
        Assert.Equal(created.Id, connection.Id);
        Assert.Equal("disk:/Archive", connection.RootPath);
        Assert.False(connection.IsConfigured);
        Assert.True(connection.RequiresReconnect);
        Assert.Null(connection.TokenPreview);

        var settings = await reader.GetSettingsAsync(CancellationToken.None);
        Assert.False(settings.IsConfigured);
        Assert.True(settings.RequiresReconnect);
        Assert.Equal("disk:/Archive", settings.RootPath);

        var preview = await reader.PreviewCrmSyncAsync(CancellationToken.None);
        Assert.Equal("disk:/Archive", preview.RootPath);
        Assert.NotEmpty(preview.Items);

        var operationError = await Assert.ThrowsAsync<YandexDiskOperationException>(() =>
            reader.ListAsync(created.Id, null, 100, 0, CancellationToken.None));
        Assert.Equal(StatusCodes.Status409Conflict, operationError.StatusCode);
        Assert.Contains("Переподключите", operationError.Message);

        await reader.UpsertConnectionAsync(new UpsertYandexDiskConnectionRequest
        {
            Id = created.Id,
            Name = "Архивный диск (нужно переподключить)",
            RootPath = "disk:/Archive",
            IsEnabled = true,
        }, CancellationToken.None);

        await scope.Db.Entry(storedSetting).ReloadAsync();
        Assert.Equal(originalProtectedToken, ReadFirstConnectionToken(storedSetting.Value));
        Assert.DoesNotContain("production-only-token", storedSetting.Value);
    }

    [Fact]
    public async Task TestConnectionAsync_CreatesUploadsReadsAndDeletesMarkerFile()
    {
        await using var scope = await CreateDbScopeAsync();
        scope.Db.SystemSettings.Add(new SystemSetting { Key = "integrations.yandexDisk.oauthToken", Value = "ya-token", CreatedAt = DateTime.UtcNow, UpdatedAt = DateTime.UtcNow });
        scope.Db.SystemSettings.Add(new SystemSetting { Key = "integrations.yandexDisk.rootPath", Value = "disk:/PayPlanner", CreatedAt = DateTime.UtcNow, UpdatedAt = DateTime.UtcNow });
        await scope.Db.SaveChangesAsync();

        var requests = new List<string>();
        string? uploadedText = null;
        var service = new YandexDiskService(scope.Db, new HttpClient(new FakeYandexDiskHandler(request =>
        {
            requests.Add($"{request.Method} {request.RequestUri}");
            if (request.RequestUri?.Host == "upload.local")
            {
                uploadedText = request.Content?.ReadAsStringAsync().GetAwaiter().GetResult();
                return new HttpResponseMessage(HttpStatusCode.Created);
            }

            if (request.RequestUri?.Host == "download.local")
            {
                return new HttpResponseMessage(HttpStatusCode.OK)
                {
                    Content = new StringContent(uploadedText ?? string.Empty, Encoding.UTF8, "text/plain"),
                };
            }

            if (request.RequestUri?.AbsolutePath.EndsWith("/resources/upload", StringComparison.OrdinalIgnoreCase) == true)
            {
                return JsonResponse("""{ "href": "https://upload.local/marker.txt" }""");
            }

            if (request.RequestUri?.AbsolutePath.EndsWith("/resources/download", StringComparison.OrdinalIgnoreCase) == true)
            {
                return JsonResponse("""{ "href": "https://download.local/marker.txt" }""");
            }

            if (request.Method == HttpMethod.Delete)
            {
                return JsonResponse("{}");
            }

            if (request.Method == HttpMethod.Put)
            {
                return JsonResponse("{}");
            }

            return JsonResponse("""{ "name": "PayPlanner", "path": "disk:/PayPlanner", "type": "dir" }""");
        })));

        var result = await service.TestConnectionAsync(new TestYandexDiskConnectionRequest
        {
            TestFolderPath = "/Acceptance",
        }, CancellationToken.None);

        Assert.True(result.Success);
        Assert.Equal("disk:/PayPlanner", result.RootPath);
        Assert.Equal("/Acceptance", result.TestFolderPath);
        Assert.Equal(5, result.Steps.Count);
        Assert.All(result.Steps, step => Assert.True(step.Success));
        Assert.Contains(requests, item => item.StartsWith("GET https://cloud-api.yandex.net/v1/disk/resources?path=disk%3A%2FPayPlanner", StringComparison.Ordinal));
        Assert.Contains(requests, item => item.StartsWith("PUT https://cloud-api.yandex.net/v1/disk/resources?path=disk%3A%2FPayPlanner%2FAcceptance", StringComparison.Ordinal));
        Assert.Contains(requests, item => item.Contains("/resources/upload", StringComparison.Ordinal));
        Assert.Contains(requests, item => item.StartsWith("PUT https://upload.local/marker.txt", StringComparison.Ordinal));
        Assert.Contains(requests, item => item.Contains("/resources/download", StringComparison.Ordinal));
        Assert.Contains(requests, item => item.StartsWith("GET https://download.local/marker.txt", StringComparison.Ordinal));
        Assert.Contains(requests, item => item.StartsWith("DELETE https://cloud-api.yandex.net/v1/disk/resources?", StringComparison.Ordinal));
    }

    [Fact]
    public async Task TestConnectionAsync_UsesDefaultFolderWhenRequestHasNoPath()
    {
        await using var scope = await CreateDbScopeAsync();
        scope.Db.SystemSettings.Add(new SystemSetting { Key = "integrations.yandexDisk.oauthToken", Value = "ya-token", CreatedAt = DateTime.UtcNow, UpdatedAt = DateTime.UtcNow });
        scope.Db.SystemSettings.Add(new SystemSetting { Key = "integrations.yandexDisk.rootPath", Value = "disk:/PayPlanner", CreatedAt = DateTime.UtcNow, UpdatedAt = DateTime.UtcNow });
        await scope.Db.SaveChangesAsync();

        var requests = new List<string>();
        string? uploadedText = null;
        var service = new YandexDiskService(scope.Db, new HttpClient(new FakeYandexDiskHandler(request =>
        {
            requests.Add($"{request.Method} {request.RequestUri}");
            if (request.RequestUri?.Host == "upload.local")
            {
                uploadedText = request.Content?.ReadAsStringAsync().GetAwaiter().GetResult();
                return new HttpResponseMessage(HttpStatusCode.Created);
            }

            if (request.RequestUri?.Host == "download.local")
            {
                return new HttpResponseMessage(HttpStatusCode.OK)
                {
                    Content = new StringContent(uploadedText ?? string.Empty, Encoding.UTF8, "text/plain"),
                };
            }

            if (request.RequestUri?.AbsolutePath.EndsWith("/resources/upload", StringComparison.OrdinalIgnoreCase) == true)
            {
                return JsonResponse("""{ "href": "https://upload.local/marker.txt" }""");
            }

            if (request.RequestUri?.AbsolutePath.EndsWith("/resources/download", StringComparison.OrdinalIgnoreCase) == true)
            {
                return JsonResponse("""{ "href": "https://download.local/marker.txt" }""");
            }

            if (request.Method == HttpMethod.Delete)
            {
                return JsonResponse("{}");
            }

            if (request.Method == HttpMethod.Put)
            {
                return JsonResponse("{}");
            }

            return JsonResponse("""{ "name": "PayPlanner", "path": "disk:/PayPlanner", "type": "dir" }""");
        })));

        var result = await service.TestConnectionAsync(new TestYandexDiskConnectionRequest(), CancellationToken.None);

        Assert.True(result.Success);
        Assert.Equal("/_payplanner-test", result.TestFolderPath);
        Assert.Equal(5, result.Steps.Count);
        Assert.All(result.Steps, step => Assert.True(step.Success));
        Assert.Contains(requests, item => item.StartsWith("PUT https://cloud-api.yandex.net/v1/disk/resources?path=disk%3A%2FPayPlanner%2F_payplanner-test", StringComparison.Ordinal));
        Assert.Contains(requests, item => item.Contains("/resources/upload", StringComparison.Ordinal) && item.Contains("%2F_payplanner-test%2F", StringComparison.Ordinal));
        Assert.Contains(requests, item => item.StartsWith("DELETE https://cloud-api.yandex.net/v1/disk/resources?", StringComparison.Ordinal) && item.Contains("%2F_payplanner-test%2F", StringComparison.Ordinal));
    }

    [Fact]
    public async Task TestConnectionAsync_PreservesReadFailureWhenCleanupAlsoFails()
    {
        await using var scope = await CreateDbScopeAsync();
        scope.Db.SystemSettings.Add(new SystemSetting { Key = "integrations.yandexDisk.oauthToken", Value = "ya-token", CreatedAt = DateTime.UtcNow, UpdatedAt = DateTime.UtcNow });
        scope.Db.SystemSettings.Add(new SystemSetting { Key = "integrations.yandexDisk.rootPath", Value = "disk:/PayPlanner", CreatedAt = DateTime.UtcNow, UpdatedAt = DateTime.UtcNow });
        await scope.Db.SaveChangesAsync();

        var requests = new List<string>();
        var service = new YandexDiskService(scope.Db, new HttpClient(new FakeYandexDiskHandler(request =>
        {
            requests.Add($"{request.Method} {request.RequestUri}");
            if (request.RequestUri?.Host == "upload.local")
            {
                return new HttpResponseMessage(HttpStatusCode.Created);
            }

            if (request.RequestUri?.Host == "download.local")
            {
                return new HttpResponseMessage(HttpStatusCode.OK)
                {
                    Content = new StringContent("unexpected marker", Encoding.UTF8, "text/plain"),
                };
            }

            if (request.RequestUri?.AbsolutePath.EndsWith("/resources/upload", StringComparison.OrdinalIgnoreCase) == true)
            {
                return JsonResponse("""{ "href": "https://upload.local/marker.txt" }""");
            }

            if (request.RequestUri?.AbsolutePath.EndsWith("/resources/download", StringComparison.OrdinalIgnoreCase) == true)
            {
                return JsonResponse("""{ "href": "https://download.local/marker.txt" }""");
            }

            if (request.Method == HttpMethod.Delete)
            {
                return new HttpResponseMessage(HttpStatusCode.ServiceUnavailable)
                {
                    Content = new StringContent("""{"message":"cleanup failed"}""", Encoding.UTF8, "application/json"),
                };
            }

            return JsonResponse("""{ "name": "PayPlanner", "path": "disk:/PayPlanner", "type": "dir" }""");
        })));

        var error = await Assert.ThrowsAsync<YandexDiskOperationException>(() =>
            service.TestConnectionAsync(new TestYandexDiskConnectionRequest { TestFolderPath = "/Acceptance" }, CancellationToken.None));

        Assert.Equal(502, error.StatusCode);
        Assert.Contains(requests, item => item.StartsWith("DELETE https://cloud-api.yandex.net/v1/disk/resources?", StringComparison.Ordinal));
    }

    [Fact]
    public async Task TestConnectionAsync_FailsWhenCleanupAfterSuccessfulReadFails()
    {
        await using var scope = await CreateDbScopeAsync();
        scope.Db.SystemSettings.Add(new SystemSetting { Key = "integrations.yandexDisk.oauthToken", Value = "ya-token", CreatedAt = DateTime.UtcNow, UpdatedAt = DateTime.UtcNow });
        scope.Db.SystemSettings.Add(new SystemSetting { Key = "integrations.yandexDisk.rootPath", Value = "disk:/PayPlanner", CreatedAt = DateTime.UtcNow, UpdatedAt = DateTime.UtcNow });
        await scope.Db.SaveChangesAsync();

        var requests = new List<string>();
        string? uploadedText = null;
        var service = new YandexDiskService(scope.Db, new HttpClient(new FakeYandexDiskHandler(request =>
        {
            requests.Add($"{request.Method} {request.RequestUri}");
            if (request.RequestUri?.Host == "upload.local")
            {
                uploadedText = request.Content?.ReadAsStringAsync().GetAwaiter().GetResult();
                return new HttpResponseMessage(HttpStatusCode.Created);
            }

            if (request.RequestUri?.Host == "download.local")
            {
                return new HttpResponseMessage(HttpStatusCode.OK)
                {
                    Content = new StringContent(uploadedText ?? string.Empty, Encoding.UTF8, "text/plain"),
                };
            }

            if (request.RequestUri?.AbsolutePath.EndsWith("/resources/upload", StringComparison.OrdinalIgnoreCase) == true)
            {
                return JsonResponse("""{ "href": "https://upload.local/marker.txt" }""");
            }

            if (request.RequestUri?.AbsolutePath.EndsWith("/resources/download", StringComparison.OrdinalIgnoreCase) == true)
            {
                return JsonResponse("""{ "href": "https://download.local/marker.txt" }""");
            }

            if (request.Method == HttpMethod.Delete)
            {
                return new HttpResponseMessage(HttpStatusCode.Forbidden)
                {
                    Content = new StringContent("""{"message":"delete forbidden"}""", Encoding.UTF8, "application/json"),
                };
            }

            return JsonResponse("""{ "name": "PayPlanner", "path": "disk:/PayPlanner", "type": "dir" }""");
        })));

        var error = await Assert.ThrowsAsync<YandexDiskOperationException>(() =>
            service.TestConnectionAsync(new TestYandexDiskConnectionRequest { TestFolderPath = "/Acceptance" }, CancellationToken.None));

        Assert.Equal(403, error.StatusCode);
        Assert.Contains("delete forbidden", error.Message);
        Assert.Contains(requests, item => item.StartsWith("DELETE https://cloud-api.yandex.net/v1/disk/resources?", StringComparison.Ordinal));
    }

    [Fact]
    public async Task CreateFolder_RejectsParentTraversal()
    {
        await using var scope = await CreateDbScopeAsync();
        scope.Db.SystemSettings.Add(new SystemSetting { Key = "integrations.yandexDisk.oauthToken", Value = "ya-token", CreatedAt = DateTime.UtcNow, UpdatedAt = DateTime.UtcNow });
        await scope.Db.SaveChangesAsync();
        var service = new YandexDiskService(scope.Db, new HttpClient(new FakeYandexDiskHandler(_ => JsonResponse("{}"))));

        var error = await Assert.ThrowsAsync<YandexDiskOperationException>(() =>
            service.CreateFolderAsync("../Other", CancellationToken.None));

        Assert.Equal(400, error.StatusCode);
    }

    [Fact]
    public async Task CreateFolder_DisposesSuccessfulResponse()
    {
        await using var scope = await CreateDbScopeAsync();
        scope.Db.SystemSettings.Add(new SystemSetting { Key = "integrations.yandexDisk.oauthToken", Value = "ya-token", CreatedAt = DateTime.UtcNow, UpdatedAt = DateTime.UtcNow });
        scope.Db.SystemSettings.Add(new SystemSetting { Key = "integrations.yandexDisk.rootPath", Value = "disk:/PayPlanner", CreatedAt = DateTime.UtcNow, UpdatedAt = DateTime.UtcNow });
        await scope.Db.SaveChangesAsync();

        var responseContent = new TrackingHttpContent("{}");
        var service = new YandexDiskService(scope.Db, new HttpClient(new FakeYandexDiskHandler(_ => new HttpResponseMessage(HttpStatusCode.Created)
        {
            Content = responseContent,
        })));

        var result = await service.CreateFolderAsync("/Documents", CancellationToken.None);

        Assert.True(result.Success);
        Assert.True(responseContent.IsDisposed);
    }

    [Theory]
    [InlineData("delete", "../Other")]
    [InlineData("download", "../Other.txt")]
    [InlineData("upload", "../Other.txt")]
    [InlineData("saveText", "../Other.txt")]
    [InlineData("copySource", "../Source.txt")]
    [InlineData("copyTarget", "../Target.txt")]
    [InlineData("moveSource", "../Source.txt")]
    [InlineData("moveTarget", "../Target.txt")]
    public async Task FileOperations_RejectParentTraversalBeforeNetworkCall(string operation, string path)
    {
        await using var scope = await CreateDbScopeAsync();
        scope.Db.SystemSettings.Add(new SystemSetting { Key = "integrations.yandexDisk.oauthToken", Value = "ya-token", CreatedAt = DateTime.UtcNow, UpdatedAt = DateTime.UtcNow });
        await scope.Db.SaveChangesAsync();
        var requestCount = 0;
        var service = new YandexDiskService(scope.Db, new HttpClient(new FakeYandexDiskHandler(_ =>
        {
            requestCount++;
            return JsonResponse("{}");
        })));

        async Task ActAsync()
        {
            switch (operation)
            {
                case "delete":
                    await service.DeleteAsync(path, permanently: true, CancellationToken.None);
                    break;
                case "download":
                    await service.DownloadAsync(path, CancellationToken.None);
                    break;
                case "upload":
                    using (var stream = new MemoryStream(Encoding.UTF8.GetBytes("file")))
                    {
                        await service.UploadAsync(path, stream, "text/plain", overwrite: false, CancellationToken.None);
                    }
                    break;
                case "saveText":
                    await service.SaveTextFileAsync(new UpdateYandexDiskTextFileRequest { Path = path, Content = "text" }, CancellationToken.None);
                    break;
                case "copySource":
                    await service.CopyAsync(path, "/Target.txt", overwrite: false, CancellationToken.None);
                    break;
                case "copyTarget":
                    await service.CopyAsync("/Source.txt", path, overwrite: false, CancellationToken.None);
                    break;
                case "moveSource":
                    await service.MoveAsync(path, "/Target.txt", overwrite: false, CancellationToken.None);
                    break;
                case "moveTarget":
                    await service.MoveAsync("/Source.txt", path, overwrite: false, CancellationToken.None);
                    break;
                default:
                    throw new InvalidOperationException($"Unknown operation {operation}.");
            }
        }

        var error = await Assert.ThrowsAsync<YandexDiskOperationException>(ActAsync);

        Assert.Equal(400, error.StatusCode);
        Assert.Contains("Путь не должен содержать переходы", error.Message);
        Assert.Equal(0, requestCount);
    }

    [Theory]
    [InlineData(401, """{"message":"Unauthorized"}""", "OAuth-токен")]
    [InlineData(403, """{"message":"Forbidden"}""", "нет прав")]
    [InlineData(404, """{"message":"Not found"}""", "Not found")]
    [InlineData(429, """{"message":"Too many requests"}""", "Too many requests")]
    [InlineData(500, """{"message":"Internal server error"}""", "Internal server error")]
    [InlineData(507, """{"message":"Insufficient Storage"}""", "не хватает свободного места")]
    [InlineData(503, """{"message":"Service unavailable"}""", "временно недоступен")]
    public async Task ListAsync_ReturnsHelpfulMessageForCommonYandexDiskErrors(int statusCode, string responseBody, string expectedMessagePart)
    {
        await using var scope = await CreateDbScopeAsync();
        scope.Db.SystemSettings.Add(new SystemSetting { Key = "integrations.yandexDisk.oauthToken", Value = "ya-token", CreatedAt = DateTime.UtcNow, UpdatedAt = DateTime.UtcNow });
        await scope.Db.SaveChangesAsync();
        var service = new YandexDiskService(scope.Db, new HttpClient(new FakeYandexDiskHandler(_ =>
            new HttpResponseMessage((HttpStatusCode)statusCode)
            {
                Content = new StringContent(responseBody, Encoding.UTF8, "application/json"),
            })));

        var error = await Assert.ThrowsAsync<YandexDiskOperationException>(() =>
            service.ListAsync("/", 100, 0, CancellationToken.None));

        Assert.Equal(statusCode, error.StatusCode);
        Assert.Contains(expectedMessagePart, error.Message);
    }

    [Fact]
    public async Task ListAsync_ReturnsGatewayTimeoutForExternalTimeout()
    {
        await using var scope = await CreateDbScopeAsync();
        scope.Db.SystemSettings.Add(new SystemSetting { Key = "integrations.yandexDisk.oauthToken", Value = "ya-token", CreatedAt = DateTime.UtcNow, UpdatedAt = DateTime.UtcNow });
        await scope.Db.SaveChangesAsync();
        var service = new YandexDiskService(scope.Db, new HttpClient(new FakeYandexDiskHandler(_ =>
            throw new TaskCanceledException("Yandex Disk timeout."))));

        var error = await Assert.ThrowsAsync<YandexDiskOperationException>(() =>
            service.ListAsync("/", 100, 0, CancellationToken.None));

        Assert.Equal(504, error.StatusCode);
        Assert.Contains("не ответил", error.Message, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public async Task DownloadAsync_RequestsDownloadLinkAndLoadsFile()
    {
        await using var scope = await CreateDbScopeAsync();
        scope.Db.SystemSettings.Add(new SystemSetting { Key = "integrations.yandexDisk.oauthToken", Value = "ya-token", CreatedAt = DateTime.UtcNow, UpdatedAt = DateTime.UtcNow });
        await scope.Db.SaveChangesAsync();

        var service = new YandexDiskService(scope.Db, new HttpClient(new FakeYandexDiskHandler(request =>
        {
            if (request.RequestUri?.Host == "download.local")
            {
                return new HttpResponseMessage(HttpStatusCode.OK)
                {
                    Content = new StringContent("hello", Encoding.UTF8, "text/plain"),
                };
            }

            return JsonResponse("""{ "href": "https://download.local/file.txt" }""");
        })));

        var file = await service.DownloadAsync("/file.txt", CancellationToken.None);

        Assert.Equal("file.txt", file.FileName);
        Assert.Equal("hello", Encoding.UTF8.GetString(file.Content));
        Assert.StartsWith("text/plain", file.ContentType);
    }

    [Fact]
    public async Task UpdateCrmSyncSettings_NormalizesTemplatesAndPersists()
    {
        await using var scope = await CreateDbScopeAsync();
        var service = new YandexDiskService(scope.Db, new HttpClient(new FakeYandexDiskHandler(_ => JsonResponse("{}"))));

        var settings = await service.UpdateCrmSyncSettingsAsync(new UpdateYandexDiskCrmSyncSettingsRequest
        {
            Enabled = true,
            SyncInvoices = true,
            SyncActs = false,
            SyncContracts = true,
            SyncCaseDocuments = true,
            SyncTaskFiles = true,
            OverwriteExisting = true,
            ConflictResolutionMode = "manualConfirmation",
            FolderTemplate = "/CRM/../{clientName}/{caseNumber}/",
            FileNameTemplate = " ../{documentDate}-{documentTitle} ",
        }, CancellationToken.None);

        Assert.True(settings.Enabled);
        Assert.False(settings.SyncActs);
        Assert.True(settings.SyncTaskFiles);
        Assert.False(settings.OverwriteExisting);
        Assert.Equal("manualConfirmation", settings.ConflictResolutionMode);
        Assert.Equal("Ручное подтверждение", settings.ConflictResolutionModeText);
        Assert.Equal("CRM/{clientName}/{caseNumber}", settings.FolderTemplate);
        Assert.Equal("{documentDate}-{documentTitle}", settings.FileNameTemplate);
        Assert.Contains("clientName", settings.AvailableTokens);

        var stored = await scope.Db.SystemSettings.SingleAsync(item => item.Key == "integrations.yandexDisk.crmSync.settings");
        Assert.Contains("CRM/{clientName}/{caseNumber}", stored.Value);
        Assert.DoesNotContain("..", stored.Value);
    }

    [Fact]
    public async Task UploadCrmDocumentAsync_BuildsPathFromSettingsAndCreatesFolders()
    {
        await using var scope = await CreateDbScopeAsync();
        scope.Db.SystemSettings.Add(new SystemSetting { Key = "integrations.yandexDisk.oauthToken", Value = "ya-token", CreatedAt = DateTime.UtcNow, UpdatedAt = DateTime.UtcNow });
        scope.Db.SystemSettings.Add(new SystemSetting { Key = "integrations.yandexDisk.rootPath", Value = "disk:/PayPlanner", CreatedAt = DateTime.UtcNow, UpdatedAt = DateTime.UtcNow });
        await scope.Db.SaveChangesAsync();

        var requests = new List<string>();
        var service = new YandexDiskService(scope.Db, new HttpClient(new FakeYandexDiskHandler(request =>
        {
            requests.Add($"{request.Method} {request.RequestUri}");
            if (request.RequestUri?.Host == "upload.local")
            {
                return new HttpResponseMessage(HttpStatusCode.Created);
            }

            if (request.RequestUri?.AbsolutePath.EndsWith("/resources/upload", StringComparison.OrdinalIgnoreCase) == true)
            {
                return JsonResponse("""{ "href": "https://upload.local/file" }""");
            }

            return JsonResponse("{}");
        })));

        await service.UpdateCrmSyncSettingsAsync(new UpdateYandexDiskCrmSyncSettingsRequest
        {
            Enabled = true,
            SyncInvoices = false,
            SyncActs = false,
            SyncContracts = false,
            SyncCaseDocuments = true,
            SyncTaskFiles = false,
            OverwriteExisting = true,
            ConflictResolutionMode = "crmMaster",
            FolderTemplate = "CRM/{clientName}/{caseNumber}/{documentType}",
            FileNameTemplate = "{documentDate}-{documentTitle}",
        }, CancellationToken.None);

        await using var stream = new MemoryStream(Encoding.UTF8.GetBytes("document"));
        var result = await service.UploadCrmDocumentAsync(new YandexDiskCrmDocumentUpload(
            stream,
            "text/plain",
            "source.txt",
            "caseDocument",
            "Заявление",
            "claim",
            new DateTime(2026, 6, 1),
            "Иск к должнику",
            "Иванов",
            null,
            "CASE-7",
            "Банкротство"),
            CancellationToken.None);

        Assert.Equal("/CRM/Иванов/CASE-7/Заявление/2026-06-01-Иск к должнику.txt", result.Path);
        Assert.Contains(requests, item => item.Contains("/resources?path=disk%3A%2FPayPlanner%2FCRM", StringComparison.Ordinal));
        Assert.Contains(requests, item => item.Contains("/resources/upload", StringComparison.Ordinal) && item.Contains("overwrite=true", StringComparison.Ordinal));
        Assert.Contains(requests, item => item.StartsWith("PUT https://upload.local/file", StringComparison.Ordinal));
    }

    [Theory]
    [InlineData(0, false)]
    [InlineData(65536, false)]
    [InlineData(0, true)]
    [InlineData(65536, true)]
    public async Task UploadKeepsCallerStreamOpenForBackupIntegrityVerification(int size, bool fail)
    {
        await using var scope = await CreateDbScopeAsync();
        scope.Db.SystemSettings.Add(new SystemSetting { Key = "integrations.yandexDisk.oauthToken", Value = "synthetic-upload-token" });
        await scope.Db.SaveChangesAsync();
        var bytes = Enumerable.Range(0, size).Select(i => (byte)(i % 251)).ToArray();
        var uploads = 0;
        using var http = new HttpClient(new AsyncFakeYandexDiskHandler(async request =>
        {
            if (request.RequestUri?.Host == "upload.local")
            {
                uploads++;
                Assert.Equal(bytes, await request.Content!.ReadAsByteArrayAsync());
                return new HttpResponseMessage(fail ? HttpStatusCode.ServiceUnavailable : HttpStatusCode.Created);
            }
            if (request.RequestUri?.AbsolutePath.EndsWith("/resources/upload", StringComparison.Ordinal) == true)
                return JsonResponse("""{ "href": "https://upload.local/backup" }""");
            return JsonResponse("{}");
        }));
        var service = new YandexDiskService(scope.Db, http);
        using var content = new MemoryStream(bytes);
        var upload = service.UploadAsync("backup.bin", content, "application/octet-stream", true, CancellationToken.None);
        if (fail)
        {
            var error = await Assert.ThrowsAsync<YandexDiskOperationException>(() => upload);
            Assert.True(error.OutcomeUnknown);
        }
        else await upload;

        Assert.True(content.CanRead, "The backup service owns the source and verifies it after upload.");
        content.Position = 0;
        Assert.Equal(System.Security.Cryptography.SHA256.HashData(bytes),
            await System.Security.Cryptography.SHA256.HashDataAsync(content));
        Assert.Equal(1, uploads);
    }

    [Fact]
    public async Task UploadAsync_CreatesNestedParentFoldersBeforeUploadingBackup()
    {
        await using var scope = await CreateDbScopeAsync();
        scope.Db.SystemSettings.Add(new SystemSetting { Key = "integrations.yandexDisk.oauthToken", Value = "ya-token", CreatedAt = DateTime.UtcNow, UpdatedAt = DateTime.UtcNow });
        scope.Db.SystemSettings.Add(new SystemSetting { Key = "integrations.yandexDisk.rootPath", Value = "disk:/PayPlanner", CreatedAt = DateTime.UtcNow, UpdatedAt = DateTime.UtcNow });
        await scope.Db.SaveChangesAsync();

        var requests = new List<string>();
        var service = new YandexDiskService(scope.Db, new HttpClient(new FakeYandexDiskHandler(request =>
        {
            requests.Add($"{request.Method} {request.RequestUri}");
            if (request.RequestUri?.Host == "upload.local")
            {
                return new HttpResponseMessage(HttpStatusCode.Created);
            }

            if (request.RequestUri?.AbsolutePath.EndsWith("/resources/upload", StringComparison.OrdinalIgnoreCase) == true)
            {
                return JsonResponse("""{ "href": "https://upload.local/backup" }""");
            }

            return JsonResponse("{}");
        })));

        await using var stream = new MemoryStream(Encoding.UTF8.GetBytes("backup"));
        var result = await service.UploadAsync("backups/database/2026/07/payplanner.backup", stream, "application/octet-stream", true, CancellationToken.None);

        Assert.Equal("/backups/database/2026/07/payplanner.backup", result.Path);
        Assert.Contains(requests, item => item.Contains("/resources?path=disk%3A%2FPayPlanner%2Fbackups", StringComparison.Ordinal));
        Assert.Contains(requests, item => item.Contains("/resources?path=disk%3A%2FPayPlanner%2Fbackups%2Fdatabase%2F2026%2F07", StringComparison.Ordinal));
        Assert.Contains(requests, item => item.Contains("/resources/upload", StringComparison.Ordinal) && item.Contains("payplanner.backup", StringComparison.Ordinal));
        Assert.Contains(requests, item => item.StartsWith("PUT https://upload.local/backup", StringComparison.Ordinal));
    }

    [Fact]
    public async Task PreviewCrmSyncAsync_BuildsDryRunPathsWithoutNetworkCalls()
    {
        await using var scope = await CreateDbScopeAsync();
        scope.Db.SystemSettings.Add(new SystemSetting { Key = "integrations.yandexDisk.rootPath", Value = "disk:/PayPlanner", CreatedAt = DateTime.UtcNow, UpdatedAt = DateTime.UtcNow });
        await scope.Db.SaveChangesAsync();
        var requestCount = 0;
        var service = new YandexDiskService(scope.Db, new HttpClient(new FakeYandexDiskHandler(_ =>
        {
            requestCount++;
            return JsonResponse("{}");
        })));

        await service.UpdateCrmSyncSettingsAsync(new UpdateYandexDiskCrmSyncSettingsRequest
        {
            Enabled = true,
            SyncInvoices = true,
            SyncActs = false,
            SyncContracts = true,
            SyncCaseDocuments = true,
            SyncTaskFiles = false,
            OverwriteExisting = true,
            ConflictResolutionMode = "crmMaster",
            FolderTemplate = "CRM/{clientName}/{caseNumber}/{documentType}",
            FileNameTemplate = "{documentDate}-{documentNumber}-{documentTitle}",
        }, CancellationToken.None);

        var preview = await service.PreviewCrmSyncAsync(CancellationToken.None);

        Assert.Equal(0, requestCount);
        Assert.True(preview.SyncEnabled);
        Assert.True(preview.OverwriteExisting);
        Assert.Equal("crmMaster", preview.ConflictResolutionMode);
        Assert.Equal("disk:/PayPlanner", preview.RootPath);
        Assert.Equal(5, preview.Items.Count);
        var invoice = Assert.Single(preview.Items, item => item.DocumentKind == "invoice");
        Assert.True(invoice.Enabled);
        Assert.Equal("create-or-update", invoice.Operation);
        Assert.Contains("/CRM/ООО Клиент/А40-12345/2026/Счет/", invoice.TargetPath);
        var taskFile = Assert.Single(preview.Items, item => item.DocumentKind == "taskFile");
        Assert.False(taskFile.Enabled);
    }

    [Fact]
    public async Task UploadCrmDocumentAsync_UsesConflictRuleWhenFileAlreadyExists()
    {
        await using var scope = await CreateDbScopeAsync();
        scope.Db.SystemSettings.Add(new SystemSetting { Key = "integrations.yandexDisk.oauthToken", Value = "ya-token", CreatedAt = DateTime.UtcNow, UpdatedAt = DateTime.UtcNow });
        scope.Db.SystemSettings.Add(new SystemSetting { Key = "integrations.yandexDisk.rootPath", Value = "disk:/PayPlanner", CreatedAt = DateTime.UtcNow, UpdatedAt = DateTime.UtcNow });
        await scope.Db.SaveChangesAsync();

        var uploadLinkQueries = new List<string>();
        var service = new YandexDiskService(scope.Db, new HttpClient(new FakeYandexDiskHandler(request =>
        {
            if (request.RequestUri?.AbsolutePath.EndsWith("/resources/upload", StringComparison.OrdinalIgnoreCase) == true)
            {
                uploadLinkQueries.Add(request.RequestUri.Query);
                return new HttpResponseMessage(HttpStatusCode.Conflict)
                {
                    Content = new StringContent("""{"message":"already exists"}""", Encoding.UTF8, "application/json"),
                };
            }

            return JsonResponse("{}");
        })));

        await service.UpdateCrmSyncSettingsAsync(new UpdateYandexDiskCrmSyncSettingsRequest
        {
            Enabled = true,
            SyncInvoices = true,
            SyncActs = false,
            SyncContracts = false,
            SyncCaseDocuments = false,
            SyncTaskFiles = false,
            OverwriteExisting = false,
            ConflictResolutionMode = "yandexDiskMaster",
            FolderTemplate = "CRM/{documentType}",
            FileNameTemplate = "{documentNumber}",
        }, CancellationToken.None);

        await using var stream = new MemoryStream(Encoding.UTF8.GetBytes("invoice"));
        var error = await Assert.ThrowsAsync<YandexDiskOperationException>(() => service.UploadCrmDocumentAsync(new YandexDiskCrmDocumentUpload(
            stream,
            "application/pdf",
            "invoice.pdf",
            "invoice",
            "Счет",
            "INV-1",
            new DateTime(2026, 6, 1),
            "Счет",
            "Клиент",
            null,
            null,
            null),
            CancellationToken.None));

        Assert.Equal(409, error.StatusCode);
        Assert.Contains("Яндекс.Диск главный", error.Message);
        Assert.Contains(uploadLinkQueries, query => query.Contains("overwrite=false", StringComparison.Ordinal));
    }

    private static HttpResponseMessage JsonResponse(string json)
        => new(HttpStatusCode.OK)
        {
            Content = new StringContent(json, Encoding.UTF8, "application/json"),
        };

    private static string ReadFirstConnectionToken(string json)
    {
        using var document = JsonDocument.Parse(json);
        return document.RootElement[0].GetProperty("oAuthToken").GetString()!;
    }

    private static async Task<TestDbScope> CreateDbScopeAsync()
    {
        var connection = new SqliteConnection("Data Source=:memory:");
        await connection.OpenAsync();

        var options = new DbContextOptionsBuilder<PaymentContext>()
            .UseSqlite(connection)
            .Options;
        var db = new PaymentContext(options, useObjectAuditModel: false);
        await db.Database.EnsureCreatedAsync();

        return new TestDbScope(connection, db);
    }

    private sealed class FakeYandexDiskHandler(Func<HttpRequestMessage, HttpResponseMessage> handler) : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
            => Task.FromResult(handler(request));
    }

    private sealed class AsyncFakeYandexDiskHandler(Func<HttpRequestMessage, Task<HttpResponseMessage>> handler) : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
            => handler(request);
    }

    private sealed class TrackingHttpContent(string content) : StringContent(content, Encoding.UTF8, "application/json")
    {
        public bool IsDisposed { get; private set; }

        protected override void Dispose(bool disposing)
        {
            IsDisposed = true;
            base.Dispose(disposing);
        }
    }

    private sealed class TestDbScope(SqliteConnection connection, PaymentContext db) : IAsyncDisposable
    {
        public PaymentContext Db { get; } = db;

        public async ValueTask DisposeAsync()
        {
            await Db.DisposeAsync();
            await connection.DisposeAsync();
        }
    }
}
