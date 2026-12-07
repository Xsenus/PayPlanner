using System.Globalization;
using System.Net;
using System.Security.Claims;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Controllers;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed partial class YandexDiskControllerTests
{
    [Fact]
    public async Task CaseFolder_ExistingBindingStaysReadableWhenConnectionBecomesAnArchive()
    {
        await using var scope = await CreateDbScopeAsync();
        var user = await SeedCaseFolderUserAsync(scope.Db, canEditCases: true, canEditDisk: true);
        var item = await SeedFolderCaseAsync(scope.Db, user);
        var wire = new CaseFolderWire();
        using var client = new HttpClient(wire);
        var disk = new YandexDiskService(scope.Db, client);
        var connection = await SeedCaseFolderConnectionAsync(disk);
        var controller = CreateCaseFolderController(scope.Db, disk, CreateUserPrincipal(user.Id));
        var request = new BindCaseYandexDiskFolderRequest
        {
            ConnectionId = connection.Id,
            FolderPath = "Cases/First",
        };
        var binding = Assert.IsType<CaseYandexDiskBindingDto>(Assert.IsType<OkObjectResult>(
            (await controller.BindCaseFolder(item.Id, request, CancellationToken.None)).Result).Value);

        await disk.UpsertConnectionAsync(new UpsertYandexDiskConnectionRequest
        {
            Id = connection.Id,
            IsReadOnly = true,
        });

        var listing = Assert.IsType<CaseYandexDiskListingDto>(Assert.IsType<OkObjectResult>(
            (await controller.ListCaseFolder(item.Id, null)).Result).Value);
        Assert.Equal(binding.Version, listing.BindingVersion);
        Assert.True(listing.Page.IsReadOnly);
        Assert.Empty(await disk.ListCaseFolderConnectionsAsync(CancellationToken.None));

        request.ExpectedVersion = binding.Version;
        wire.Requests.Clear();
        var rejected = await controller.BindCaseFolder(item.Id, request, CancellationToken.None);
        Assert.Equal(StatusCodes.Status403Forbidden, Assert.IsType<ObjectResult>(rejected.Result).StatusCode);
        Assert.Empty(wire.Requests);
        Assert.Equal(binding.Version, (await scope.Db.CaseYandexFolderBindings.AsNoTracking().SingleAsync()).Version);
    }

    [Fact]
    public async Task CaseFolder_BindingOptionsRequireBothPermissionsAndReadLegacyMetadataWithoutWrites()
    {
        await using var scope = await CreateDbScopeAsync();
        var binder = await SeedCaseFolderUserAsync(scope.Db, canEditCases: true, canEditDisk: true);
        var caseEditor = await SeedCaseFolderUserAsync(scope.Db, canEditCases: true, seesAll: true);
        var diskEditor = await SeedCaseFolderUserAsync(scope.Db, canEditDisk: true, seesAll: true);
        var ownCase = await SeedFolderCaseAsync(scope.Db, binder);
        var foreignCase = await SeedFolderCaseAsync(scope.Db, caseEditor);
        const string tokenKey = "integrations.yandexDisk.oauthToken";
        const string rootKey = "integrations.yandexDisk.rootPath";
        const string legacyToken = "synthetic-metadata-token";
        scope.Db.SystemSettings.AddRange(
            new SystemSetting { Key = tokenKey, Value = legacyToken },
            new SystemSetting { Key = rootKey, Value = "disk:/Existing" });
        await scope.Db.SaveChangesAsync();

        var wire = new CaseFolderWire();
        using var client = new HttpClient(wire);
        var service = new YandexDiskService(scope.Db, client);
        var editor = CreateCaseFolderController(scope.Db, service, CreateUserPrincipal(binder.Id));
        foreach (var user in new[] { caseEditor, diskEditor })
        {
            var denied = CreateCaseFolderController(scope.Db, service, CreateUserPrincipal(user.Id));
            Assert.IsType<ForbidResult>((await denied.GetCaseFolderBindingOptions(ownCase.Id, default)).Result);
        }
        Assert.IsType<NotFoundResult>((await editor.GetCaseFolderBindingOptions(foreignCase.Id, default)).Result);

        var initial = await ReadOptionsAsync();
        Assert.Null(initial.Version);
        Assert.Equal(new CaseYandexDiskConnectionOptionDto("default", "Яндекс.Диск", "disk:/Existing"),
            Assert.Single(initial.Connections));
        var json = JsonSerializer.Serialize(initial, new JsonSerializerOptions(JsonSerializerDefaults.Web)
        {
            DefaultIgnoreCondition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull,
        });
        Assert.Contains("\"version\":null", json, StringComparison.Ordinal);
        Assert.DoesNotContain("token", json, StringComparison.OrdinalIgnoreCase);
        Assert.Equal("no-store", editor.Response.Headers.CacheControl.ToString());

        var version = Guid.NewGuid();
        scope.Db.CaseYandexFolderBindings.Add(new CaseYandexFolderBinding
        {
            ClientCaseId = ownCase.Id,
            ConnectionId = "default",
            AccountUid = wire.AccountUid,
            FolderPath = "disk:/Existing/Case",
            Version = version,
        });
        await scope.Db.SaveChangesAsync();
        Assert.Equal<Guid?>(version, (await ReadOptionsAsync()).Version);
        Assert.Empty(wire.Requests);
        var settings = await scope.Db.SystemSettings.AsNoTracking()
            .Where(item => item.Key.StartsWith("integrations.yandexDisk.")).OrderBy(item => item.Key).ToListAsync();
        Assert.Equal(new[] { tokenKey, rootKey }, settings.Select(item => item.Key));
        Assert.Equal(legacyToken, settings[0].Value);
        Assert.Equal("disk:/Existing", settings[1].Value);

        async Task<CaseYandexDiskBindingOptionsDto> ReadOptionsAsync() => Assert.IsType<CaseYandexDiskBindingOptionsDto>(
            Assert.IsType<OkObjectResult>((await editor.GetCaseFolderBindingOptions(ownCase.Id, default)).Result).Value);
    }

    [Fact]
    public async Task CaseFolder_PersistsOneBindingAndListsOnlyCaseRelativePages()
    {
        await using var scope = await CreateDbScopeAsync();
        var reader = await SeedCaseFolderUserAsync(scope.Db);
        var binder = await SeedCaseFolderUserAsync(scope.Db, canEditCases: true, canEditDisk: true, seesAll: true);
        var caseEditor = await SeedCaseFolderUserAsync(scope.Db, canEditCases: true, seesAll: true);
        var diskEditor = await SeedCaseFolderUserAsync(scope.Db, canEditDisk: true, seesAll: true);
        var first = await SeedFolderCaseAsync(scope.Db, reader);
        var second = await SeedFolderCaseAsync(scope.Db, binder);
        var wire = new CaseFolderWire();
        using var client = new HttpClient(wire);
        var service = new YandexDiskService(scope.Db, client);
        var connection = await SeedCaseFolderConnectionAsync(service);
        var editor = CreateCaseFolderController(scope.Db, service, CreateUserPrincipal(binder.Id));
        var viewer = CreateCaseFolderController(scope.Db, service, CreateUserPrincipal(reader.Id));

        Assert.IsType<NotFoundResult>((await viewer.GetCaseFolderBinding(first.Id, default)).Result);
        var request = new BindCaseYandexDiskFolderRequest { ConnectionId = connection.Id, FolderPath = "Cases/First" };
        Assert.IsType<ForbidResult>((await viewer.BindCaseFolder(first.Id, request, default)).Result);
        Assert.IsType<ForbidResult>((await CreateCaseFolderController(scope.Db, service, CreateUserPrincipal(caseEditor.Id))
            .BindCaseFolder(first.Id, request, default)).Result);
        Assert.IsType<ForbidResult>((await CreateCaseFolderController(scope.Db, service, CreateUserPrincipal(diskEditor.Id))
            .BindCaseFolder(first.Id, request, default)).Result);
        Assert.Empty(wire.Requests);
        var binding = Assert.IsType<CaseYandexDiskBindingDto>(
            Assert.IsType<OkObjectResult>((await editor.BindCaseFolder(first.Id, request, default)).Result).Value);

        Assert.IsType<ConflictObjectResult>((await editor.BindCaseFolder(first.Id, request, default)).Result);
        Assert.IsType<NotFoundResult>((await viewer.ListCaseFolder(second.Id, null)).Result);
        Assert.Equal(2, wire.Requests.Count);
        var beforeListing = DateTimeOffset.UtcNow;
        var response = await viewer.ListCaseFolder(first.Id, "letters", 100, 100);
        var listing = Assert.IsType<CaseYandexDiskListingDto>(Assert.IsType<OkObjectResult>(response.Result).Value);
        Assert.Equal(binding.Version, listing.BindingVersion);
        Assert.InRange(listing.CheckedAt, beforeListing, DateTimeOffset.UtcNow);
        Assert.Equal("letters", listing.Page.Path);
        Assert.Equal(100, listing.Page.Offset);
        Assert.Equal("letters/document.pdf", Assert.Single(listing.Page.Items).Path);
        Assert.Equal(4, wire.Requests.Count);
        Assert.Contains("path=disk%3A%2FPayPlanner%2FCases%2FFirst%2Fletters&limit=100&offset=100", wire.Requests[^1].Url);
        Assert.All(wire.Requests, request => Assert.Equal("synthetic-case-folder-token", request.Token));
        var json = JsonSerializer.Serialize(listing);
        Assert.DoesNotContain("disk:", json, StringComparison.Ordinal);
        Assert.DoesNotContain(wire.AccountUid, json, StringComparison.Ordinal);

        var stored = await scope.Db.CaseYandexFolderBindings.AsNoTracking().SingleAsync();
        Assert.Equal((first.Id, connection.Id, wire.AccountUid, "disk:/PayPlanner/Cases/First", binding.Version),
            (stored.ClientCaseId, stored.ConnectionId, stored.AccountUid, stored.FolderPath, stored.Version));
    }

    [Fact]
    public async Task CaseFolder_PreservesWhitespaceInTheBindingAndQueryPath()
    {
        await using var scope = await CreateDbScopeAsync();
        var binder = await SeedCaseFolderUserAsync(scope.Db, canEditCases: true, canEditDisk: true);
        var clientCase = await SeedFolderCaseAsync(scope.Db, binder);
        var wire = new CaseFolderWire();
        using var client = new HttpClient(wire);
        var service = new YandexDiskService(scope.Db, client);
        var connection = await SeedCaseFolderConnectionAsync(service);
        var controller = CreateCaseFolderController(scope.Db, service, CreateUserPrincipal(binder.Id));
        var request = new BindCaseYandexDiskFolderRequest { ConnectionId = connection.Id, FolderPath = "   " };

        Assert.IsType<OkObjectResult>((await controller.BindCaseFolder(clientCase.Id, request, default)).Result);
        Assert.Contains("path=disk%3A%2FPayPlanner%2F%20%20%20&limit=1&offset=0", wire.Requests[^1].Url, StringComparison.Ordinal);
        var binding = await scope.Db.CaseYandexFolderBindings.AsNoTracking().SingleAsync();
        Assert.Equal("disk:/PayPlanner/   ", binding.FolderPath);

        controller.Request.QueryString = new QueryString("?path=%20");
        var response = await controller.ListCaseFolder(clientCase.Id, path: null);
        var listing = Assert.IsType<CaseYandexDiskListingDto>(Assert.IsType<OkObjectResult>(response.Result).Value);
        Assert.Equal(" ", listing.Page.Path);
        Assert.Equal(" /document.pdf", Assert.Single(listing.Page.Items).Path);
        Assert.Contains("path=disk%3A%2FPayPlanner%2F%20%20%20%2F%20&limit=100&offset=0", wire.Requests[^1].Url, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("../Other")]
    [InlineData("/Cases/Other")]
    [InlineData("disk:/Cases/Other")]
    public async Task CaseFolder_RejectsUnsafePathsWithoutRequestingTheDisk(string path)
    {
        await using var scope = await CreateDbScopeAsync();
        var binder = await SeedCaseFolderUserAsync(scope.Db, canEditCases: true, canEditDisk: true);
        var clientCase = await SeedFolderCaseAsync(scope.Db, binder);
        var wire = new CaseFolderWire();
        using var client = new HttpClient(wire);
        var service = new YandexDiskService(scope.Db, client);
        var connection = await SeedCaseFolderConnectionAsync(service);
        var controller = CreateCaseFolderController(scope.Db, service, CreateUserPrincipal(binder.Id));
        var request = new BindCaseYandexDiskFolderRequest { ConnectionId = connection.Id, FolderPath = path };
        Assert.IsType<BadRequestObjectResult>((await controller.BindCaseFolder(clientCase.Id, request, default)).Result);
        Assert.Empty(wire.Requests);

        request.FolderPath = "Cases/First";
        Assert.IsType<OkObjectResult>((await controller.BindCaseFolder(clientCase.Id, request, default)).Result);
        wire.Requests.Clear();
        Assert.IsType<BadRequestObjectResult>((await controller.ListCaseFolder(clientCase.Id, path)).Result);
        Assert.IsType<BadRequestObjectResult>((await controller.ListCaseFolder(clientCase.Id, null, limit: 101)).Result);
        Assert.Empty(wire.Requests);
    }

    [Fact]
    public async Task CaseFolder_MissingRootAndWrongOwnerNeverTriggerFolderCreationOrListing()
    {
        await using var scope = await CreateDbScopeAsync();
        var binder = await SeedCaseFolderUserAsync(scope.Db, canEditCases: true, canEditDisk: true);
        var clientCase = await SeedFolderCaseAsync(scope.Db, binder);
        var wire = new CaseFolderWire { MissingFolder = true };
        using var client = new HttpClient(wire);
        var service = new YandexDiskService(scope.Db, client);
        scope.Db.SystemSettings.Add(new SystemSetting
        {
            Key = "integrations.yandexDisk.oauthToken",
            Value = "synthetic-case-folder-token",
            CreatedAt = DateTime.UtcNow,
            UpdatedAt = DateTime.UtcNow,
        });
        await scope.Db.SaveChangesAsync();
        var controller = CreateCaseFolderController(scope.Db, service, CreateUserPrincipal(binder.Id));
        var request = new BindCaseYandexDiskFolderRequest { ConnectionId = "default", FolderPath = "" };

        Assert.IsType<NotFoundObjectResult>((await controller.BindCaseFolder(clientCase.Id, request, default)).Result);
        Assert.Equal(2, wire.Requests.Count);
        Assert.Empty(await scope.Db.CaseYandexFolderBindings.AsNoTracking().ToListAsync());

        wire.MissingFolder = false;
        var bound = Assert.IsType<CaseYandexDiskBindingDto>(
            Assert.IsType<OkObjectResult>((await controller.BindCaseFolder(clientCase.Id, request, default)).Result).Value);
        wire.Requests.Clear();
        wire.AccountUid = "938475610";
        Assert.IsType<ConflictObjectResult>((await controller.ListCaseFolder(clientCase.Id, null)).Result);
        Assert.EndsWith("?fields=user.uid", Assert.Single(wire.Requests).Url, StringComparison.Ordinal);
        var saved = Assert.IsType<CaseYandexDiskBindingDto>(
            Assert.IsType<OkObjectResult>((await controller.GetCaseFolderBinding(clientCase.Id, default)).Result).Value);
        Assert.Equal(bound.Version, saved.Version);
        request.ExpectedVersion = saved.Version;
        var rebound = Assert.IsType<CaseYandexDiskBindingDto>(
            Assert.IsType<OkObjectResult>((await controller.BindCaseFolder(clientCase.Id, request, default)).Result).Value);
        Assert.NotEqual(bound.Version, rebound.Version);
        Assert.Equal(wire.AccountUid, (await scope.Db.CaseYandexFolderBindings.AsNoTracking().SingleAsync()).AccountUid);
        Assert.False(await scope.Db.SystemSettings.AnyAsync(item => item.Key == "integrations.yandexDisk.connections"));
    }

    [Theory]
    [InlineData("permission")]
    [InlineData("approval")]
    [InlineData("binding")]
    public async Task CaseFolder_DiscardsResponseWhenLiveAccessOrBindingChanges(string changed)
    {
        await using var scope = await CreateDbScopeAsync();
        var binder = await SeedCaseFolderUserAsync(scope.Db, canEditCases: true, canEditDisk: true);
        var clientCase = await SeedFolderCaseAsync(scope.Db, binder);
        var wire = new CaseFolderWire();
        using var client = new HttpClient(wire);
        var service = new YandexDiskService(scope.Db, client);
        var connection = await SeedCaseFolderConnectionAsync(service);
        var controller = CreateCaseFolderController(scope.Db, service, CreateUserPrincipal(binder.Id));
        var request = new BindCaseYandexDiskFolderRequest { ConnectionId = connection.Id, FolderPath = "Cases/First" };
        Assert.IsType<OkObjectResult>((await controller.BindCaseFolder(clientCase.Id, request, default)).Result);

        var nextVersion = Guid.NewGuid();
        wire.BeforeList = changed switch
        {
            "binding" => () => scope.Db.CaseYandexFolderBindings.Where(item => item.ClientCaseId == clientCase.Id)
                .ExecuteUpdateAsync(set => set.SetProperty(item => item.Version, nextVersion)),
            "permission" => () => scope.Db.RolePermissions.Where(item => item.RoleId == binder.RoleId && item.Section == RolePermissionCatalog.Cases)
                .ExecuteUpdateAsync(set => set.SetProperty(item => item.CanView, false)),
            "approval" => () => scope.Db.Users.Where(item => item.Id == binder.Id)
                .ExecuteUpdateAsync(set => set.SetProperty(item => item.IsApproved, false)),
            _ => throw new ArgumentOutOfRangeException(nameof(changed)),
        };
        var response = await controller.ListCaseFolder(clientCase.Id, null);

        if (changed == "binding") Assert.IsType<ConflictObjectResult>(response.Result);
        else Assert.IsType<ForbidResult>(response.Result);
    }

    [Fact]
    public async Task CaseFolder_RejectsProviderItemsOutsideTheBoundDirectory()
    {
        await using var scope = await CreateDbScopeAsync();
        var binder = await SeedCaseFolderUserAsync(scope.Db, canEditCases: true, canEditDisk: true);
        var clientCase = await SeedFolderCaseAsync(scope.Db, binder);
        var wire = new CaseFolderWire();
        using var client = new HttpClient(wire);
        var service = new YandexDiskService(scope.Db, client);
        var connection = await SeedCaseFolderConnectionAsync(service);
        var controller = CreateCaseFolderController(scope.Db, service, CreateUserPrincipal(binder.Id));
        var request = new BindCaseYandexDiskFolderRequest { ConnectionId = connection.Id, FolderPath = "Cases/First" };
        Assert.IsType<OkObjectResult>((await controller.BindCaseFolder(clientCase.Id, request, default)).Result);

        wire.ListedPath = "disk:/PayPlanner/Cases/First-other/document.pdf";
        var failure = Assert.IsType<ObjectResult>((await controller.ListCaseFolder(clientCase.Id, null)).Result);
        Assert.Equal(502, failure.StatusCode);
        Assert.DoesNotContain("First-other", JsonSerializer.Serialize(failure.Value), StringComparison.Ordinal);
    }

    [Fact]
    public async Task CaseFolder_UsesOneSnapshotAndRejectsConnectionChangedDuringTheAccountCheck()
    {
        await using var scope = await CreateDbScopeAsync();
        var binder = await SeedCaseFolderUserAsync(scope.Db, canEditCases: true, canEditDisk: true);
        var clientCase = await SeedFolderCaseAsync(scope.Db, binder);
        var wire = new CaseFolderWire();
        using var client = new HttpClient(wire);
        var service = new YandexDiskService(scope.Db, client);
        var connection = await SeedCaseFolderConnectionAsync(service);
        var controller = CreateCaseFolderController(scope.Db, service, CreateUserPrincipal(binder.Id));
        wire.BeforeAccount = () => service.UpsertConnectionAsync(new()
        {
            Id = connection.Id,
            RootPath = "disk:/DifferentRoot",
            OAuthToken = "synthetic-replacement-token",
            IsEnabled = true,
        });

        var request = new BindCaseYandexDiskFolderRequest { ConnectionId = connection.Id, FolderPath = "Cases/First" };
        Assert.IsType<ConflictObjectResult>((await controller.BindCaseFolder(clientCase.Id, request, default)).Result);
        Assert.Equal(2, wire.Requests.Count);
        Assert.All(wire.Requests, entry => Assert.Equal("synthetic-case-folder-token", entry.Token));
        Assert.Contains("path=disk%3A%2FPayPlanner%2FCases%2FFirst", wire.Requests[^1].Url);
        Assert.False(await scope.Db.CaseYandexFolderBindings.AnyAsync());
    }

    [Fact]
    public async Task CaseFolder_DownloadStreamsOnlyTheExpectedFileForACaseReader()
    {
        await using var scope = await CreateDbScopeAsync();
        var viewer = await SeedCaseFolderUserAsync(scope.Db);
        var editor = await SeedCaseFolderUserAsync(scope.Db, canEditCases: true, canEditDisk: true, seesAll: true);
        var ownCase = await SeedFolderCaseAsync(scope.Db, viewer);
        var otherCase = await SeedFolderCaseAsync(scope.Db, editor);
        var wire = new CaseFolderWire();
        using var http = new HttpClient(wire);
        var service = new YandexDiskService(scope.Db, http);
        var connection = await SeedCaseFolderConnectionAsync(service);
        var binder = CreateCaseFolderController(scope.Db, service, CreateUserPrincipal(editor.Id));
        var controller = CreateCaseFolderController(scope.Db, service, CreateUserPrincipal(viewer.Id));

        async Task<Guid> BindAsync(int id, string path) => Assert.IsType<CaseYandexDiskBindingDto>(
            Assert.IsType<OkObjectResult>((await binder.BindCaseFolder(id,
                new() { ConnectionId = connection.Id, FolderPath = path }, default)).Result).Value).Version;

        var version = await BindAsync(ownCase.Id, "Cases/First");
        var otherVersion = await BindAsync(otherCase.Id, "Cases/Second");
        wire.Requests.Clear();
        Assert.IsType<NotFoundResult>(await controller.DownloadCaseFolderFile(otherCase.Id, otherVersion, "file.pdf", default));
        Assert.IsType<ConflictObjectResult>(await controller.DownloadCaseFolderFile(ownCase.Id, otherVersion, "file.pdf", default));
        Assert.IsType<BadRequestObjectResult>(await controller.DownloadCaseFolderFile(ownCase.Id, version, "../Second/file.pdf", default));
        Assert.Empty(wire.Requests);

        const string name = "عقد #1.pdf";
        var file = Assert.IsType<FileStreamResult>(await controller.DownloadCaseFolderFile(ownCase.Id, version, $"Документы/{name}", default));
        Assert.Equal(name, file.FileDownloadName);
        Assert.Equal("application/octet-stream", file.ContentType);
        Assert.Equal("no-store", controller.Response.Headers.CacheControl.ToString());
        Assert.Equal("nosniff", controller.Response.Headers["X-Content-Type-Options"].ToString());
        Assert.Equal(CaseFolderWire.DownloadBytes.LongLength, controller.Response.ContentLength);
        using var copied = new MemoryStream();
        await file.FileStream.CopyToAsync(copied);
        Assert.Equal(CaseFolderWire.DownloadBytes, copied.ToArray());
        await file.FileStream.DisposeAsync();
        Assert.True(wire.LastDownload?.Disposed);
        var filePath = Uri.EscapeDataString($"disk:/PayPlanner/Cases/First/Документы/{name}");
        Assert.Equal(new[]
        {
            "/v1/disk?fields=user.uid",
            $"/v1/disk/resources?path={filePath}&fields=path,type,size",
            $"/v1/disk/resources/download?path={filePath}",
            "/case-folder-download",
            "/v1/disk?fields=user.uid",
        }, wire.Requests.Select(item => item.Url));
    }

    [Theory]
    [InlineData("permission")]
    [InlineData("approval")]
    [InlineData("binding")]
    [InlineData("account")]
    public async Task CaseFolder_DownloadDisposesTheProviderStreamWhenAuthorityChanges(string changed)
    {
        await using var scope = await CreateDbScopeAsync();
        var editor = await SeedCaseFolderUserAsync(scope.Db, canEditCases: true, canEditDisk: true);
        var clientCase = await SeedFolderCaseAsync(scope.Db, editor);
        var wire = new CaseFolderWire();
        using var http = new HttpClient(wire);
        var service = new YandexDiskService(scope.Db, http);
        var connection = await SeedCaseFolderConnectionAsync(service);
        var controller = CreateCaseFolderController(scope.Db, service, CreateUserPrincipal(editor.Id));
        var bound = await controller.BindCaseFolder(clientCase.Id, new() { ConnectionId = connection.Id, FolderPath = "Cases/First" }, default);
        var version = Assert.IsType<CaseYandexDiskBindingDto>(Assert.IsType<OkObjectResult>(bound.Result).Value).Version;
        var replacementVersion = Guid.NewGuid();
        wire.BeforeDownload = changed switch
        {
            "permission" => () => scope.Db.RolePermissions.Where(item => item.RoleId == editor.RoleId && item.Section == RolePermissionCatalog.Cases)
                .ExecuteUpdateAsync(update => update.SetProperty(item => item.CanView, false)),
            "approval" => () => scope.Db.Users.Where(item => item.Id == editor.Id)
                .ExecuteUpdateAsync(update => update.SetProperty(item => item.IsApproved, false)),
            "binding" => () => scope.Db.CaseYandexFolderBindings.Where(item => item.ClientCaseId == clientCase.Id)
                .ExecuteUpdateAsync(update => update.SetProperty(item => item.Version, replacementVersion)),
            "account" => () =>
            {
                wire.AccountUid = "938475610";
                return Task.CompletedTask;
            }
            ,
            _ => throw new ArgumentOutOfRangeException(nameof(changed)),
        };

        var response = await controller.DownloadCaseFolderFile(clientCase.Id, version, "file.pdf", default);
        if (changed is "binding" or "account") Assert.IsType<ConflictObjectResult>(response);
        else Assert.IsType<ForbidResult>(response);
        Assert.True(wire.LastDownload?.Disposed);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task CaseFolder_DownloadRejectsUnconfirmedProviderMetadata(bool wrongSize)
    {
        await using var scope = await CreateDbScopeAsync();
        var editor = await SeedCaseFolderUserAsync(scope.Db, canEditCases: true, canEditDisk: true);
        var clientCase = await SeedFolderCaseAsync(scope.Db, editor);
        var wire = new CaseFolderWire();
        using var http = new HttpClient(wire);
        var service = new YandexDiskService(scope.Db, http);
        var connection = await SeedCaseFolderConnectionAsync(service);
        var controller = CreateCaseFolderController(scope.Db, service, CreateUserPrincipal(editor.Id));
        var bound = await controller.BindCaseFolder(clientCase.Id, new() { ConnectionId = connection.Id, FolderPath = "Cases/First" }, default);
        var version = Assert.IsType<CaseYandexDiskBindingDto>(Assert.IsType<OkObjectResult>(bound.Result).Value).Version;
        if (wrongSize) wire.ReportedFileSize++;
        else wire.ReportedFilePath = "disk:/PayPlanner/Cases/Second/file.pdf";

        var failure = Assert.IsType<ObjectResult>(await controller.DownloadCaseFolderFile(clientCase.Id, version, "file.pdf", default));
        Assert.Equal(502, failure.StatusCode);
        if (wrongSize) Assert.True(wire.LastDownload?.Disposed);
        else Assert.Null(wire.LastDownload);
    }

    private static CaseYandexFolderController CreateCaseFolderController(
        PaymentContext db, IYandexDiskService service, ClaimsPrincipal user)
        => new(service, db)
        {
            ControllerContext = new ControllerContext { HttpContext = new DefaultHttpContext { User = user } },
        };

    private static async Task<User> SeedCaseFolderUserAsync(PaymentContext db,
        bool canEditCases = false, bool canEditDisk = false, bool seesAll = false)
    {
        var user = await SeedUserAsync(db, permission => permission with { CanView = canEditDisk, CanEdit = canEditDisk },
            (section, permission) => section == RolePermissionCatalog.Cases ? permission with
            {
                CanView = true,
                CanEdit = canEditCases,
                ViewScope = seesAll ? DataVisibilityScope.All : DataVisibilityScope.Own,
            } : permission);
        user.IsApproved = true;
        await db.SaveChangesAsync();
        return user;
    }

    private static async Task<ClientCase> SeedFolderCaseAsync(PaymentContext db, User owner)
    {
        var item = new ClientCase
        {
            Client = new Client { Name = "Синтетический клиент", IsActive = true, ResponsibleUserId = owner.Id },
            Title = "Синтетическое дело",
            ResponsibleUserId = owner.Id,
        };
        db.ClientCases.Add(item);
        await db.SaveChangesAsync();
        return item;
    }

    internal static Task<YandexDiskConnectionDto> SeedCaseFolderConnectionAsync(YandexDiskService service)
        => service.UpsertConnectionAsync(new()
        {
            Name = "Синтетическое подключение",
            OAuthToken = "synthetic-case-folder-token",
            RootPath = "disk:/PayPlanner",
            IsEnabled = true,
        });

    private sealed class CaseFolderWire : HttpMessageHandler
    {
        public static readonly byte[] DownloadBytes = "%PDF-1.7 test"u8.ToArray();
        public string AccountUid { get; set; } = "128280859";
        public bool MissingFolder { get; set; }
        public string? ListedPath { get; set; }
        public Func<Task>? BeforeAccount { get; set; }
        public Func<Task>? BeforeList { get; set; }
        public Func<Task>? BeforeDownload { get; set; }
        public string? ReportedFilePath { get; set; }
        public int ReportedFileSize { get; set; } = DownloadBytes.Length;
        public TrackedDownloadContent? LastDownload { get; private set; }
        public List<(string Url, string? Token)> Requests { get; } = [];

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            Assert.Equal(HttpMethod.Get, request.Method);
            var uri = Assert.IsType<Uri>(request.RequestUri);
            Requests.Add((uri.PathAndQuery, request.Headers.Authorization?.Parameter));
            if (uri.AbsolutePath == "/case-folder-download")
            {
                Assert.Equal("downloader.disk.yandex.ru", uri.Host);
                Assert.Null(request.Headers.Authorization);
                if (BeforeDownload is not null) await BeforeDownload();
                LastDownload = new TrackedDownloadContent(DownloadBytes);
                LastDownload.Headers.ContentLength = DownloadBytes.Length;
                return new(HttpStatusCode.OK) { Content = LastDownload };
            }

            Assert.Equal("OAuth", request.Headers.Authorization?.Scheme);
            if (uri.AbsolutePath == "/v1/disk")
            {
                if (BeforeAccount is not null) await BeforeAccount();
                return Json(new { user = new { uid = AccountUid } });
            }

            if (uri.AbsolutePath == "/v1/disk/resources/download")
                return Json(new { href = "https://downloader.disk.yandex.ru/case-folder-download" });
            Assert.Equal("/v1/disk/resources", uri.AbsolutePath);
            if (BeforeList is not null) await BeforeList();
            if (MissingFolder) return new(HttpStatusCode.NotFound);

            var query = QueryHelpers.ParseQuery(uri.Query);
            var path = query["path"].ToString();
            if (query.TryGetValue("fields", out var fields) && fields == "path,type,size")
                return Json(new { path = ReportedFilePath ?? path, type = "file", size = ReportedFileSize });
            var limit = int.Parse(query["limit"].ToString(), CultureInfo.InvariantCulture);
            var offset = int.Parse(query["offset"].ToString(), CultureInfo.InvariantCulture);
            return Json(new
            {
                path,
                type = "dir",
                _embedded = new
                {
                    limit,
                    offset,
                    total = offset + 1,
                    items = new[] { new { path = ListedPath ?? $"{path}/document.pdf", type = "file", public_url = "https://example.test/public" } },
                },
            });
        }

        private static HttpResponseMessage Json(object value)
            => new(HttpStatusCode.OK) { Content = new StringContent(JsonSerializer.Serialize(value), Encoding.UTF8, "application/json") };
    }

    private sealed class TrackedDownloadContent(byte[] bytes) : ByteArrayContent(bytes)
    {
        public bool Disposed { get; private set; }

        protected override void Dispose(bool disposing)
        {
            Disposed = disposing;
            base.Dispose(disposing);
        }
    }
}
