using System.Security.Claims;
using System.Text.Json;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.Configuration;
using PayPlanner.Api.Controllers;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Storage;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed class YandexDiskControllerTests
{
    [Fact]
    public async Task CreateFolder_AllowsRolePermissionAndWritesAudit()
    {
        await using var scope = await CreateDbScopeAsync();
        var user = await SeedUserAsync(scope.Db, permission => permission with { CanView = true, CanCreate = true });
        var service = new FakeYandexDiskService
        {
            CreateFolderResult = new YandexDiskOperationResultDto { Success = true, Path = "/Docs" },
        };
        var controller = CreateController(scope.Db, service, CreateUserPrincipal(user.Id));

        var response = await controller.CreateFolder(new CreateYandexDiskFolderRequest { Path = "/Docs" }, CancellationToken.None);

        var result = Assert.IsType<YandexDiskOperationResultDto>(response.Value);
        Assert.Equal("/Docs", result.Path);
        var audit = Assert.Single(scope.Db.ObjectAuditEvents);
        Assert.Equal("yandex-disk", audit.ObjectType);
        Assert.Equal("FolderCreated", audit.Action);
        Assert.Equal(user.Id, audit.ActorUserId);
        Assert.Contains("/Docs", audit.MetadataJson);
    }

    [Fact]
    public async Task List_AllowsViewPermission()
    {
        await using var scope = await CreateDbScopeAsync();
        var user = await SeedUserAsync(scope.Db, permission => permission with { CanView = true });
        var service = new FakeYandexDiskService();
        var controller = CreateController(scope.Db, service, CreateUserPrincipal(user.Id));

        var response = await controller.List("/Docs", limit: 20, offset: 5, CancellationToken.None);

        var result = Assert.IsType<YandexDiskListResponseDto>(response.Value);
        Assert.Equal(20, result.Limit);
        Assert.Equal(5, result.Offset);
        Assert.True(service.ListCalled);
        Assert.Empty(scope.Db.ObjectAuditEvents);
    }

    [Fact]
    public async Task List_ForbidsUserWithoutViewPermission()
    {
        await using var scope = await CreateDbScopeAsync();
        var user = await SeedUserAsync(scope.Db, permission => permission with { CanView = false });
        var service = new FakeYandexDiskService();
        var controller = CreateController(scope.Db, service, CreateUserPrincipal(user.Id));

        var response = await controller.List("/Docs", limit: 20, offset: 5, CancellationToken.None);

        Assert.IsType<ForbidResult>(response.Result);
        Assert.False(service.ListCalled);
        Assert.Empty(scope.Db.ObjectAuditEvents);
    }

    [Fact]
    public async Task List_ForbidsAdminClaimWhenDatabaseRoleIsNotAdmin()
    {
        await using var scope = await CreateDbScopeAsync();
        var user = await SeedUserAsync(scope.Db, permission => permission with { CanView = false });
        var service = new FakeYandexDiskService();
        var controller = CreateController(scope.Db, service, CreateUserPrincipal(user.Id, isAdminClaim: true));

        var response = await controller.List("/Docs", limit: 20, offset: 5, CancellationToken.None);

        Assert.IsType<ForbidResult>(response.Result);
        Assert.False(service.ListCalled);
        Assert.Empty(scope.Db.ObjectAuditEvents);
    }

    [Fact]
    public async Task Delete_ForbidsUserWithoutDeletePermission()
    {
        await using var scope = await CreateDbScopeAsync();
        var user = await SeedUserAsync(scope.Db, permission => permission with { CanView = true, CanDelete = false });
        var service = new FakeYandexDiskService();
        var controller = CreateController(scope.Db, service, CreateUserPrincipal(user.Id));

        var response = await controller.Delete("/Docs", false, CancellationToken.None);

        Assert.IsType<ForbidResult>(response.Result);
        Assert.Empty(scope.Db.ObjectAuditEvents);
        Assert.False(service.DeleteCalled);
    }

    [Fact]
    public async Task Delete_AllowsDeletePermissionAndWritesAudit()
    {
        await using var scope = await CreateDbScopeAsync();
        var user = await SeedUserAsync(scope.Db, permission => permission with { CanView = true, CanDelete = true });
        var service = new FakeYandexDiskService();
        var controller = CreateController(scope.Db, service, CreateUserPrincipal(user.Id));

        var response = await controller.Delete("/Docs/old.txt", permanently: true, CancellationToken.None);

        var result = Assert.IsType<YandexDiskOperationResultDto>(response.Value);
        Assert.Equal("/Docs/old.txt", result.Path);
        Assert.True(service.DeleteCalled);
        var audit = Assert.Single(scope.Db.ObjectAuditEvents);
        Assert.Equal("Deleted", audit.Action);
        Assert.Equal(user.Id, audit.ActorUserId);
        Assert.Contains("/Docs/old.txt", audit.MetadataJson);
        Assert.Contains("permanently", audit.MetadataJson);
        Assert.Contains("true", audit.MetadataJson);
    }

    [Fact]
    public async Task Copy_AllowsCreatePermissionAndWritesAudit()
    {
        await using var scope = await CreateDbScopeAsync();
        var user = await SeedUserAsync(scope.Db, permission => permission with { CanView = true, CanCreate = true });
        var service = new FakeYandexDiskService();
        var controller = CreateController(scope.Db, service, CreateUserPrincipal(user.Id));

        var response = await controller.Copy(new YandexDiskResourceOperationRequest
        {
            FromPath = "/Docs/source.txt",
            ToPath = "/Docs/copy.txt",
            Overwrite = true,
        }, CancellationToken.None);

        var result = Assert.IsType<YandexDiskOperationResultDto>(response.Value);
        Assert.Equal("/Docs/copy.txt", result.Path);
        Assert.True(service.CopyCalled);
        var audit = Assert.Single(scope.Db.ObjectAuditEvents);
        Assert.Equal("Copied", audit.Action);
        Assert.Equal(user.Id, audit.ActorUserId);
        Assert.Contains("/Docs/source.txt", audit.MetadataJson);
        Assert.Contains("/Docs/copy.txt", audit.MetadataJson);
    }

    [Fact]
    public async Task Copy_ForbidsUserWithoutCreatePermission()
    {
        await using var scope = await CreateDbScopeAsync();
        var user = await SeedUserAsync(scope.Db, permission => permission with { CanView = true, CanCreate = false });
        var service = new FakeYandexDiskService();
        var controller = CreateController(scope.Db, service, CreateUserPrincipal(user.Id));

        var response = await controller.Copy(new YandexDiskResourceOperationRequest
        {
            FromPath = "/Docs/source.txt",
            ToPath = "/Docs/copy.txt",
        }, CancellationToken.None);

        Assert.IsType<ForbidResult>(response.Result);
        Assert.Empty(scope.Db.ObjectAuditEvents);
        Assert.False(service.CopyCalled);
    }

    [Fact]
    public async Task Move_AllowsEditPermissionAndWritesAudit()
    {
        await using var scope = await CreateDbScopeAsync();
        var user = await SeedUserAsync(scope.Db, permission => permission with { CanView = true, CanEdit = true });
        var service = new FakeYandexDiskService();
        var controller = CreateController(scope.Db, service, CreateUserPrincipal(user.Id));

        var response = await controller.Move(new YandexDiskResourceOperationRequest
        {
            FromPath = "/Docs/source.txt",
            ToPath = "/Archive/source.txt",
            Overwrite = false,
        }, CancellationToken.None);

        var result = Assert.IsType<YandexDiskOperationResultDto>(response.Value);
        Assert.Equal("/Archive/source.txt", result.Path);
        Assert.True(service.MoveCalled);
        var audit = Assert.Single(scope.Db.ObjectAuditEvents);
        Assert.Equal("Moved", audit.Action);
        Assert.Equal(user.Id, audit.ActorUserId);
        Assert.Contains("/Docs/source.txt", audit.MetadataJson);
        Assert.Contains("/Archive/source.txt", audit.MetadataJson);
    }

    [Fact]
    public async Task Move_ForbidsUserWithoutEditPermission()
    {
        await using var scope = await CreateDbScopeAsync();
        var user = await SeedUserAsync(scope.Db, permission => permission with { CanView = true, CanEdit = false });
        var service = new FakeYandexDiskService();
        var controller = CreateController(scope.Db, service, CreateUserPrincipal(user.Id));

        var response = await controller.Move(new YandexDiskResourceOperationRequest
        {
            FromPath = "/Docs/source.txt",
            ToPath = "/Archive/source.txt",
        }, CancellationToken.None);

        Assert.IsType<ForbidResult>(response.Result);
        Assert.Empty(scope.Db.ObjectAuditEvents);
        Assert.False(service.MoveCalled);
    }

    [Fact]
    public async Task Download_RequiresExportPermission()
    {
        await using var scope = await CreateDbScopeAsync();
        var user = await SeedUserAsync(scope.Db, permission => permission with { CanView = true, CanExport = false });
        var service = new FakeYandexDiskService();
        var controller = CreateController(scope.Db, service, CreateUserPrincipal(user.Id));

        var response = await controller.Download("/file.txt", CancellationToken.None);

        Assert.IsType<ForbidResult>(response);
        Assert.False(service.DownloadCalled);
    }

    [Fact]
    public async Task Download_AllowsExportPermissionAndWritesAudit()
    {
        await using var scope = await CreateDbScopeAsync();
        var user = await SeedUserAsync(scope.Db, permission => permission with { CanView = true, CanExport = true });
        var service = new FakeYandexDiskService();
        var controller = CreateController(scope.Db, service, CreateUserPrincipal(user.Id));

        var response = await controller.Download("/Docs/report.txt", CancellationToken.None);

        var file = Assert.IsType<FileStreamResult>(response);
        Assert.Equal("file.txt", file.FileDownloadName);
        Assert.Equal("text/plain", file.ContentType);
        using var content = new MemoryStream();
        await file.FileStream.CopyToAsync(content);
        Assert.Equal([1, 2, 3], content.ToArray());
        Assert.True(service.DownloadCalled);
        var audit = Assert.Single(scope.Db.ObjectAuditEvents);
        Assert.Equal("Downloaded", audit.Action);
        Assert.Equal(user.Id, audit.ActorUserId);
        Assert.Contains("/Docs/report.txt", audit.MetadataJson);
        Assert.Contains("file.txt", audit.MetadataJson);
    }

    [Fact]
    public async Task GetText_AllowsEditPermission()
    {
        await using var scope = await CreateDbScopeAsync();
        var user = await SeedUserAsync(scope.Db, permission => permission with { CanView = true, CanEdit = true });
        var service = new FakeYandexDiskService();
        var controller = CreateController(scope.Db, service, CreateUserPrincipal(user.Id));

        var response = await controller.GetText("/Docs/readme.txt", CancellationToken.None);

        var result = Assert.IsType<YandexDiskTextFileDto>(response.Value);
        Assert.Equal("/Docs/readme.txt", result.Path);
        Assert.Equal("text", result.Content);
        Assert.True(service.GetTextCalled);
        Assert.Empty(scope.Db.ObjectAuditEvents);
    }

    [Fact]
    public async Task GetText_ForbidsUserWithoutEditPermission()
    {
        await using var scope = await CreateDbScopeAsync();
        var user = await SeedUserAsync(scope.Db, permission => permission with { CanView = true, CanEdit = false });
        var service = new FakeYandexDiskService();
        var controller = CreateController(scope.Db, service, CreateUserPrincipal(user.Id));

        var response = await controller.GetText("/Docs/readme.txt", CancellationToken.None);

        Assert.IsType<ForbidResult>(response.Result);
        Assert.False(service.GetTextCalled);
        Assert.Empty(scope.Db.ObjectAuditEvents);
    }

    [Fact]
    public async Task Upload_AllowsCreatePermissionAndWritesAudit()
    {
        await using var scope = await CreateDbScopeAsync();
        var user = await SeedUserAsync(scope.Db, permission => permission with { CanView = true, CanCreate = true });
        var service = new FakeYandexDiskService();
        var controller = CreateController(scope.Db, service, CreateUserPrincipal(user.Id));
        using var stream = new MemoryStream([1, 2, 3]);
        var file = new FormFile(stream, 0, stream.Length, "file", "report.txt")
        {
            Headers = new HeaderDictionary(),
            ContentType = "text/plain",
        };

        var response = await controller.Upload(file, "/Docs/report.txt", overwrite: true, CancellationToken.None);

        var result = Assert.IsType<YandexDiskOperationResultDto>(response.Value);
        Assert.Equal("/Docs/report.txt", result.Path);
        Assert.True(service.UploadCalled);
        var audit = Assert.Single(scope.Db.ObjectAuditEvents);
        Assert.Equal("Uploaded", audit.Action);
        Assert.Equal(user.Id, audit.ActorUserId);
        Assert.Contains("/Docs/report.txt", audit.MetadataJson);
        Assert.Contains("report.txt", audit.MetadataJson);
    }

    [Fact]
    public async Task Upload_RejectsMissingFile()
    {
        await using var scope = await CreateDbScopeAsync();
        var user = await SeedUserAsync(scope.Db, permission => permission with { CanView = true, CanCreate = true });
        var service = new FakeYandexDiskService();
        var controller = CreateController(scope.Db, service, CreateUserPrincipal(user.Id));

        var response = await controller.Upload(null, "/Docs/report.txt", overwrite: true, CancellationToken.None);

        var badRequest = Assert.IsType<BadRequestObjectResult>(response.Result);
        Assert.Equal("Выберите файл для загрузки.", badRequest.Value);
        Assert.False(service.UploadCalled);
        Assert.Empty(scope.Db.ObjectAuditEvents);
    }

    [Fact]
    public async Task Upload_ForbidsUserWithoutCreatePermission()
    {
        await using var scope = await CreateDbScopeAsync();
        var user = await SeedUserAsync(scope.Db, permission => permission with { CanView = true, CanCreate = false });
        var service = new FakeYandexDiskService();
        var controller = CreateController(scope.Db, service, CreateUserPrincipal(user.Id));
        using var stream = new MemoryStream([1, 2, 3]);
        var file = new FormFile(stream, 0, stream.Length, "file", "report.txt");

        var response = await controller.Upload(file, "/Docs/report.txt", overwrite: true, CancellationToken.None);

        Assert.IsType<ForbidResult>(response.Result);
        Assert.Empty(scope.Db.ObjectAuditEvents);
        Assert.False(service.UploadCalled);
    }

    [Fact]
    public async Task UploadCaseDocument_ForbidsAdminClaimWhenCasesExportIsNotAllowed()
    {
        await using var scope = await CreateDbScopeAsync();
        var user = await SeedUserAsync(
            scope.Db,
            permission => permission with { CanView = true, CanCreate = true },
            (section, permission) => string.Equals(section, RolePermissionCatalog.Cases, StringComparison.OrdinalIgnoreCase)
                ? permission with { CanView = true, CanExport = false }
                : permission);
        var service = new FakeYandexDiskService();
        var controller = CreateController(scope.Db, service, CreateUserPrincipal(user.Id, isAdminClaim: true));

        var response = await controller.UploadCaseDocument(documentId: 123, overwrite: false, CancellationToken.None);

        Assert.IsType<ForbidResult>(response.Result);
        Assert.False(service.UploadCrmDocumentCalled);
        Assert.Empty(scope.Db.ObjectAuditEvents);
    }

    [Fact]
    public async Task UploadCaseDocument_AppliesCaseVisibilityScope()
    {
        await using var scope = await CreateDbScopeAsync();
        var user = await SeedUserAsync(
            scope.Db,
            permission => permission with { CanView = true, CanCreate = true },
            (section, permission) => string.Equals(section, RolePermissionCatalog.Cases, StringComparison.OrdinalIgnoreCase)
                ? permission with
                {
                    CanView = true,
                    CanExport = true,
                    ViewScope = DataVisibilityScope.Own,
                }
                : permission);
        var otherUser = await SeedUserAsync(scope.Db, permission => permission with { CanView = true });
        var hiddenClient = new Client
        {
            Name = "Скрытый клиент",
            IsActive = true,
            ResponsibleUserId = otherUser.Id,
        };
        scope.Db.Clients.Add(hiddenClient);
        await scope.Db.SaveChangesAsync();
        var hiddenCase = new ClientCase
        {
            ClientId = hiddenClient.Id,
            Title = "Скрытое дело",
            ResponsibleUserId = otherUser.Id,
            CaseNumber = "HIDDEN-CASE",
        };
        scope.Db.ClientCases.Add(hiddenCase);
        await scope.Db.SaveChangesAsync();
        var hiddenDocument = new ClientCaseDocument
        {
            ClientCaseId = hiddenCase.Id,
            DocumentKey = Guid.NewGuid().ToString("N"),
            DocumentType = "Документ",
            Status = "Загружен",
            OriginalFileName = "hidden.pdf",
            StoredFileName = "hidden.pdf",
            StoragePath = Path.Combine(hiddenCase.Id.ToString(), "hidden.pdf"),
            ContentType = "application/pdf",
            SizeBytes = 10,
            UploadedByUserId = otherUser.Id,
            UploadedByName = otherUser.FullName,
            UploadedAt = DateTime.UtcNow,
        };
        scope.Db.ClientCaseDocuments.Add(hiddenDocument);
        await scope.Db.SaveChangesAsync();

        var service = new FakeYandexDiskService();
        var controller = CreateController(scope.Db, service, CreateUserPrincipal(user.Id));

        var response = await controller.UploadCaseDocument(hiddenDocument.Id, overwrite: false, CancellationToken.None);

        Assert.IsType<NotFoundResult>(response.Result);
        Assert.False(service.UploadCrmDocumentCalled);
        Assert.Empty(scope.Db.ObjectAuditEvents);
    }

    [Theory]
    [InlineData("unchanged")]
    [InlineData("rights changed during audit")]
    [InlineData("binding removed during audit")]
    [InlineData("folder replaced after audit")]
    [InlineData("rights changed during provider check")]
    public async Task CaseDiskDownloadRechecksFolderAndAccessBeforeHandingOffBytes(string change)
    {
        var audit = new AfterCaseDiskDownloadAudit();
        await using var scope = await CreateDbScopeAsync(audit);
        var db = scope.Db;
        var admin = await SeedUserAsync(db, permission => permission);
        var adminRole = await db.Roles.FindAsync(admin.RoleId);
        adminRole!.Name = "admin";
        admin.IsApproved = true;
        var lawyer = await SeedUserAsync(db, permission => permission,
            (section, permission) => section == RolePermissionCatalog.Cases
                ? permission with { CanView = true, CanEdit = false, ViewScope = DataVisibilityScope.Own }
                : permission);
        lawyer.IsApproved = true;
        var client = new Client { Name = "Клиент", ResponsibleUserId = lawyer.Id, IsActive = true };
        var clientCase = new ClientCase { Title = "Дело", Client = client, ResponsibleUserId = lawyer.Id };
        db.ClientCases.Add(clientCase);
        await db.SaveChangesAsync();
        var service = new FakeYandexDiskService();
        var administrator = CreateController(db, service, CreateUserPrincipal(admin.Id));
        var employee = CreateController(db, service, CreateUserPrincipal(lawyer.Id));
        var ct = CancellationToken.None;
        var original = (await administrator.GetCaseFolder(clientCase.Id, ct)).Value!.Version;
        var bound = (await administrator.SetCaseFolder(clientCase.Id, new("test-disk", "Clients/Case", original), ct)).Value!;

        async Task RevokeCaseAccessAsync()
        {
            var affected = await db.RolePermissions
                .Where(item => item.RoleId == lawyer.RoleId && item.Section == RolePermissionCatalog.Cases)
                .ExecuteUpdateAsync(set => set.SetProperty(item => item.CanView, false), ct);
            Assert.Equal(1, affected);
        }

        audit.AfterSave = async () =>
        {
            if (change == "rights changed during audit") await RevokeCaseAccessAsync();
            if (change == "binding removed during audit")
            {
                var key = $"integrations.yandexDisk.caseFolder.{clientCase.Id}";
                Assert.Equal(1, await db.SystemSettings.Where(item => item.Key == key).ExecuteDeleteAsync(ct));
            }
        };
        service.BeforeBoundFolderConfirmation = async () =>
        {
            Assert.True(audit.Triggered);
            if (change == "folder replaced after audit")
                throw new YandexDiskOperationException(409, "Подпапка изменилась.") { FolderSelectionChanged = true };
            if (change == "rights changed during provider check") await RevokeCaseAccessAsync();
        };

        var result = await employee.DownloadCaseFolderFile(clientCase.Id, "Court/report.pdf", bound.Version, ct, "chosen-folder");

        Assert.True(audit.Triggered);
        Assert.Equal(1, service.BoundFolderConfirmationCount);
        Assert.Equal("no-store", employee.Response.Headers.CacheControl.ToString());
        if (change == "unchanged")
        {
            var file = Assert.IsType<FileStreamResult>(result);
            await using var stream = file.FileStream;
            Assert.Equal(1, stream.ReadByte());
        }
        else
        {
            if (change == "binding removed during audit") Assert.Equal(412, Assert.IsType<ObjectResult>(result).StatusCode);
            else if (change == "folder replaced after audit") Assert.IsType<ConflictObjectResult>(result);
            else Assert.IsType<NotFoundResult>(result);
            Assert.False(service.LastBoundFileStream!.CanRead);
        }
    }

    [Fact]
    public async Task CaseDiskFolderUsesCaseRightsAndNeverExposesConnectionOrAbsolutePathsToStaff()
    {
        await using var scope = await CreateDbScopeAsync();
        var db = scope.Db;
        var admin = await SeedUserAsync(db, permission => permission);
        var adminRole = await db.Roles.FindAsync(admin.RoleId);
        adminRole!.Name = "admin";
        admin.IsApproved = true;
        var lawyer = await SeedUserAsync(db, permission => permission with { CanView = false },
            (section, permission) => section == RolePermissionCatalog.Cases
                ? permission with { CanView = true, CanEdit = false, ViewScope = DataVisibilityScope.Own }
                : permission);
        lawyer.IsApproved = true;
        var client = new Client { Name = "Клиент", ResponsibleUserId = lawyer.Id, IsActive = true };
        var visible = new ClientCase { Title = "Дело", Client = client, ResponsibleUserId = lawyer.Id };
        var hidden = new ClientCase
        {
            Title = "Другое дело",
            Client = new Client { Name = "Закрытый клиент", ResponsibleUserId = admin.Id, IsActive = true },
            ResponsibleUserId = admin.Id,
        };
        db.ClientCases.AddRange(visible, hidden);
        await db.SaveChangesAsync();
        var service = new FakeYandexDiskService();
        var administrator = CreateController(db, service, CreateUserPrincipal(admin.Id));
        var employee = CreateController(db, service, CreateUserPrincipal(lawyer.Id, isAdminClaim: true));
        var ct = CancellationToken.None;

        Assert.IsType<ForbidResult>((await employee.ListCaseFolderChoices(visible.Id, "test-disk", "", 0, ct)).Result);
        Assert.IsType<BadRequestObjectResult>((await administrator.ListCaseFolderChoices(visible.Id, "test-disk", "../Other", 0, ct)).Result);
        var choices = (await administrator.ListCaseFolderChoices(visible.Id, "test-disk", "Clients", 0, ct)).Value!;
        Assert.Equal("Case", Assert.Single(choices.Folders));
        Assert.Equal(100, choices.NextOffset);
        Assert.Equal("no-store", administrator.Response.Headers.CacheControl.ToString());

        var originalVersion = (await administrator.GetCaseFolder(visible.Id, ct)).Value!.Version;
        var hiddenVersion = (await administrator.GetCaseFolder(hidden.Id, ct)).Value!.Version;
        Assert.IsType<ForbidResult>((await employee.SetCaseFolder(visible.Id, new("test-disk", "Clients/Case", originalVersion), ct)).Result);
        var bound = (await administrator.SetCaseFolder(visible.Id, new("test-disk", "Clients/Case", originalVersion), ct)).Value!;
        Assert.True(bound.Linked);
        Assert.Equal(412, Assert.IsType<ObjectResult>((await administrator.SetCaseFolder(visible.Id, new("test-disk", "Clients/Other", originalVersion), ct)).Result).StatusCode);
        Assert.Equal(412, Assert.IsType<ObjectResult>((await administrator.UnbindCaseFolder(visible.Id, originalVersion, ct)).Result).StatusCode);
        Assert.IsType<ConflictObjectResult>((await administrator.SetCaseFolder(hidden.Id, new("test-disk", "Clients", hiddenVersion), ct)).Result);
        var state = (await employee.GetCaseFolder(visible.Id, ct)).Value!;
        Assert.True(state.Linked);
        Assert.Null(state.ConnectionId);
        Assert.Null(state.Path);
        Assert.Equal(bound.Version, state.Version);
        Assert.IsType<NotFoundResult>((await employee.GetCaseFolder(hidden.Id, ct)).Result);
        Assert.IsType<NotFoundResult>((await employee.UploadBoundCaseDocument(visible.Id, 123, state.Version, ct)).Result);
        Assert.IsType<BadRequestObjectResult>((await employee.ListCaseFolder(visible.Id, "../Other", 0, state.Version, ct)).Result);
        Assert.Equal("report.pdf", Assert.Single((await employee.ListCaseFolder(visible.Id, null, 0, state.Version, ct)).Value!.Items).Name);
        Assert.IsType<BadRequestObjectResult>(await employee.DownloadCaseFolderFile(visible.Id, "/report.pdf", state.Version, ct));
        Assert.Equal(412, Assert.IsType<ObjectResult>(await employee.DownloadCaseFolderFile(visible.Id, "report.pdf", originalVersion, ct)).StatusCode);
        var file = Assert.IsType<FileStreamResult>(await employee.DownloadCaseFolderFile(visible.Id, "report.pdf", state.Version, ct));
        await using (file.FileStream)
        {
            Assert.Equal("report.pdf", file.FileDownloadName);
            Assert.Equal("application/octet-stream", file.ContentType);
            Assert.Equal(1, file.FileStream.ReadByte());
        }

        var subfolder = (await employee.ListCaseFolder(visible.Id, "Court", 0, bound.Version, ct)).Value!;
        var nextPage = await employee.ListCaseFolder(visible.Id, "Court", 100, bound.Version, ct, subfolder.FolderVersion);
        Assert.Equal("chosen-folder", nextPage.Value!.FolderVersion);
        Assert.Equal("chosen-folder", service.LastBoundListFolderVersion);
        var childFile = Assert.IsType<FileStreamResult>(await employee.DownloadCaseFolderFile(
            visible.Id, "Court/report.pdf", bound.Version, ct, subfolder.FolderVersion));
        await using (childFile.FileStream)
        {
            Assert.Equal("chosen-folder", service.LastBoundFileFolderVersion);
        }

        service.BeforeBoundFileReturned = async () =>
        {
            Assert.False((await administrator.UnbindCaseFolder(visible.Id, bound.Version, ct)).Value!.Linked);
        };
        var changedDuringDownload = await employee.DownloadCaseFolderFile(visible.Id, "report.pdf", bound.Version, ct);
        Assert.Equal(412, Assert.IsType<ObjectResult>(changedDuringDownload).StatusCode);
        Assert.False(service.LastBoundFileStream!.CanRead);
        var removedVersion = (await administrator.GetCaseFolder(visible.Id, ct)).Value!.Version;
        bound = (await administrator.SetCaseFolder(visible.Id, new("test-disk", "Clients/Case", removedVersion), ct)).Value!;
        Assert.True(bound.Linked);

        visible.Client = new Client { Name = "Другой клиент", ResponsibleUserId = lawyer.Id, IsActive = true };
        await db.SaveChangesAsync();
        Assert.False((await employee.GetCaseFolder(visible.Id, ct)).Value!.Linked);
        Assert.Equal(412, Assert.IsType<ObjectResult>((await employee.ListCaseFolder(visible.Id, null, 0, state.Version, ct)).Result).StatusCode);
        Assert.IsType<ForbidResult>((await employee.UnbindCaseFolder(visible.Id, bound.Version, ct)).Result);
        var unbound = (await administrator.UnbindCaseFolder(visible.Id, bound.Version, ct)).Value!;
        Assert.False(unbound.Linked);
        Assert.NotEqual(originalVersion, unbound.Version);
        Assert.Equal(unbound.Version, (await administrator.GetCaseFolder(visible.Id, ct)).Value!.Version);
        Assert.Equal(412, Assert.IsType<ObjectResult>((await administrator.SetCaseFolder(visible.Id, new("test-disk", "Clients/Case", originalVersion), ct)).Result).StatusCode);
        Assert.True((await administrator.SetCaseFolder(visible.Id, new("test-disk", "Clients/Case", unbound.Version), ct)).Value!.Linked);
    }

    [Fact]
    public async Task BoundDiskUploadUsesVerifiedReplicaAndRejectsUnavailableManagedDocument()
    {
        await using var scope = await CreateDbScopeAsync();
        var db = scope.Db;
        var admin = await SeedUserAsync(db, permission => permission);
        var role = await db.Roles.FindAsync(admin.RoleId);
        role!.Name = "admin";
        admin.IsApproved = true;
        var clientCase = new ClientCase
        {
            Title = "Дело с резервной копией",
            Client = new Client { Name = "Клиент", IsActive = true, ResponsibleUserId = admin.Id },
            ResponsibleUserId = admin.Id,
        };
        var document = new ClientCaseDocument
        {
            ClientCase = clientCase, DocumentKey = "report", DocumentType = "Отчёт", Status = "Готов",
            OriginalFileName = "report.pdf", StoredFileName = "report.pdf", StoragePath = "missing/report.pdf",
            ContentType = "application/pdf", SizeBytes = 3,
        };
        db.ClientCaseDocuments.Add(document);
        await db.SaveChangesAsync();
        var service = new FakeYandexDiskService();
        var reader = new BoundFolderProductReader(document.Id);
        var controller = CreateController(db, service, CreateUserPrincipal(admin.Id), reader);
        var ct = CancellationToken.None;
        var originalVersion = (await controller.GetCaseFolder(clientCase.Id, ct)).Value!.Version;
        var bound = (await controller.SetCaseFolder(clientCase.Id, new("test-disk", "Clients/Case", originalVersion), ct)).Value!;
        Assert.True(bound.Linked);

        var stale = await controller.UploadBoundCaseDocument(clientCase.Id, document.Id, originalVersion, ct);
        Assert.Equal(412, Assert.IsType<ObjectResult>(stale.Result).StatusCode);
        Assert.Null(service.BoundUploadContent);

        var unavailable = await controller.UploadBoundCaseDocument(clientCase.Id, document.Id, bound.Version, ct);
        Assert.Equal(503, Assert.IsType<ObjectResult>(unavailable.Result).StatusCode);
        Assert.Null(service.BoundUploadContent);

        reader.Status = ProductStorageReadStatus.Deleted;
        Assert.IsType<NotFoundResult>((await controller.UploadBoundCaseDocument(clientCase.Id, document.Id, bound.Version, ct)).Result);
        Assert.Null(service.BoundUploadContent);

        reader.Status = ProductStorageReadStatus.Available;
        document.SizeBytes = 4;
        await db.SaveChangesAsync();
        var wrongSize = await controller.UploadBoundCaseDocument(clientCase.Id, document.Id, bound.Version, ct);
        Assert.Equal(503, Assert.IsType<ObjectResult>(wrongSize.Result).StatusCode);
        Assert.False(reader.Stream!.CanRead);
        Assert.Null(service.BoundUploadContent);

        document.SizeBytes = 3;
        await db.SaveChangesAsync();
        reader.BeforeReadReturns = async () =>
        {
            document.SizeBytes = 4;
            await db.SaveChangesAsync();
        };
        Assert.IsType<NotFoundResult>((await controller.UploadBoundCaseDocument(clientCase.Id, document.Id, bound.Version, ct)).Result);
        Assert.False(reader.Stream!.CanRead);
        Assert.Null(service.BoundUploadContent);

        document.SizeBytes = 3;
        await db.SaveChangesAsync();
        reader.BeforeReadReturns = null;
        var copied = await controller.UploadBoundCaseDocument(clientCase.Id, document.Id, bound.Version, ct);
        Assert.True(copied.Value!.Success);
        Assert.Equal("report.pdf", copied.Value.Path);
        Assert.Equal(new byte[] { 1, 2, 3 }, service.BoundUploadContent);
        Assert.False(reader.Stream!.CanRead);

        Assert.IsType<NotFoundResult>(await controller.DownloadVerifiedCaseFolderFile(clientCase.Id, document.Id, "other.pdf", bound.Version, ct));
        Assert.IsType<BadRequestObjectResult>(await controller.DownloadVerifiedCaseFolderFile(clientCase.Id, document.Id, "Суд/report.pdf", bound.Version, ct));
        var verifiedDownload = Assert.IsType<FileStreamResult>(await controller.DownloadVerifiedCaseFolderFile(clientCase.Id, document.Id, "Суд/report.pdf",
            bound.Version, ct, "selected-subfolder"));
        Assert.False(reader.Stream!.CanRead);
        Assert.Equal("selected-subfolder", service.LastBoundFileFolderVersion);
        await using (var content = verifiedDownload.FileStream)
        {
            Assert.Equal(1, content.ReadByte());
        }
        service.MatchingCopyChanged = true;
        Assert.IsType<ConflictObjectResult>(await controller.DownloadVerifiedCaseFolderFile(clientCase.Id, document.Id, "report.pdf", bound.Version, ct));
        Assert.False(reader.Stream!.CanRead);
        service.MatchingCopyChanged = false;
        service.BeforeBoundFolderConfirmation = async () =>
        {
            document.StoragePath = "different/report.pdf";
            await db.SaveChangesAsync();
        };
        Assert.IsType<NotFoundResult>(await controller.DownloadVerifiedCaseFolderFile(clientCase.Id, document.Id, "report.pdf", bound.Version, ct));
        Assert.False(service.LastBoundFileStream!.CanRead);
        service.BeforeBoundFolderConfirmation = null;

        Assert.IsType<BadRequestObjectResult>((await controller.UploadBoundCaseDocumentToSubfolder(
            clientCase.Id, document.Id, bound.Version, "../Другое дело", ct)).Result);
        Assert.IsType<BadRequestObjectResult>((await controller.UploadBoundCaseDocumentToSubfolder(
            clientCase.Id, document.Id, bound.Version, null, ct)).Result);
        Assert.Equal(1, service.BoundUploadCount);
        var listed = await controller.ListCaseFolder(clientCase.Id, "Суд/Решения", 0, bound.Version, ct);
        var folderVersion = Assert.IsType<CaseDiskFolderPage>(listed.Value).FolderVersion;
        Assert.Equal("chosen-folder", folderVersion);
        var nested = await controller.UploadBoundCaseDocumentToSubfolder(clientCase.Id, document.Id, bound.Version, "Суд/Решения", ct, folderVersion);
        Assert.Equal(folderVersion, service.BoundUploadFolderVersion);
        Assert.Equal("Суд/Решения/report.pdf", nested.Value!.Path);
        Assert.Equal(nested.Value.Path, service.BoundUploadPath);

        service.BoundUploadFailure = new YandexDiskOperationException(409, "Папка изменилась.") { FolderSelectionChanged = true };
        var replaced = await controller.UploadBoundCaseDocumentToSubfolder(clientCase.Id, document.Id, bound.Version, "Суд/Решения", ct, folderVersion);
        var replacement = Assert.IsType<ConflictObjectResult>(replaced.Result);
        Assert.Equal("case-disk-folder-selection-changed", JsonSerializer.SerializeToElement(replacement.Value).GetProperty("code").GetString());
        Assert.Equal(2, service.BoundUploadCount);
        Assert.False(await db.ObjectAuditEvents.AnyAsync(item => item.Action == "CrmCaseFolderCopyUnconfirmed", ct));

        service.BoundUploadFailure = new YandexDiskOperationException(502, "Ответ провайдера потерян.") { OutcomeUnknown = true };
        var unknownWrite = await controller.UploadBoundCaseDocument(clientCase.Id, document.Id, bound.Version, ct);
        Assert.Equal(502, Assert.IsType<ObjectResult>(unknownWrite.Result).StatusCode);
        Assert.Null(unknownWrite.Value);
        service.BoundUploadFailure = null;

        var staleVerification = await controller.VerifyBoundCaseDocument(clientCase.Id, document.Id, originalVersion, null, ct);
        Assert.Equal(412, Assert.IsType<ObjectResult>(staleVerification.Result).StatusCode);
        Assert.Null(service.BoundVerifiedPath);
        var verified = await controller.VerifyBoundCaseDocument(clientCase.Id, document.Id, bound.Version, "Суд/Решения", ct, folderVersion);
        Assert.Equal(folderVersion, service.BoundVerifiedFolderVersion);
        Assert.True(verified.Value!.Success);
        Assert.Equal("Суд/Решения/report.pdf", verified.Value.Path);
        Assert.Equal(verified.Value.Path, service.BoundVerifiedPath);
        Assert.Equal(new byte[] { 1, 2, 3 }, service.BoundVerifiedContent);
        Assert.Null(verified.Value.VerificationStatus);
        service.BoundVerification = BoundDiskFileVerification.Different;
        var conflict = await controller.VerifyBoundCaseDocument(clientCase.Id, document.Id, bound.Version, "Суд/Решения", ct);
        Assert.False(conflict.Value!.Success);
        Assert.Empty(conflict.Value.Path);
        Assert.Equal("different", conflict.Value.VerificationStatus);
        service.BoundVerification = BoundDiskFileVerification.Unconfirmed;
        var unconfirmed = await controller.VerifyBoundCaseDocument(clientCase.Id, document.Id, bound.Version, "Суд/Решения", ct);
        Assert.False(unconfirmed.Value!.Success);
        Assert.Empty(unconfirmed.Value.Path);
        Assert.Null(unconfirmed.Value.VerificationStatus);
        Assert.Equal(2, service.BoundUploadCount);
        Assert.False(reader.Stream!.CanRead);

        reader.BeforeReadReturns = async () =>
        {
            Assert.False((await controller.UnbindCaseFolder(clientCase.Id, bound.Version, ct)).Value!.Linked);
        };
        var unboundDuringRead = await controller.UploadBoundCaseDocument(clientCase.Id, document.Id, bound.Version, ct);
        Assert.Equal(412, Assert.IsType<ObjectResult>(unboundDuringRead.Result).StatusCode);
        Assert.Equal(2, service.BoundUploadCount);
        Assert.False(reader.Stream!.CanRead);

        reader.BeforeReadReturns = null;
        var unbound = (await controller.GetCaseFolder(clientCase.Id, ct)).Value!;
        bound = (await controller.SetCaseFolder(clientCase.Id, new("test-disk", "Clients/Case", unbound.Version), ct)).Value!;
        var previousVersion = document.Version;
        service.BeforeBoundUploadReturns = async () =>
        {
            document.Version++;
            await db.SaveChangesAsync(ct);
        };
        var editedDuringUpload = await controller.UploadBoundCaseDocument(clientCase.Id, document.Id, bound.Version, ct);
        Assert.Equal(502, Assert.IsType<ObjectResult>(editedDuringUpload.Result).StatusCode);
        Assert.Null(editedDuringUpload.Value);
        Assert.Equal(3, service.BoundUploadCount);
        Assert.False(reader.Stream!.CanRead);
        document.Version = previousVersion;
        await db.SaveChangesAsync(ct);

        service.BeforeBoundUploadReturns = async () =>
        {
            Assert.False((await controller.UnbindCaseFolder(clientCase.Id, bound.Version, ct)).Value!.Linked);
        };
        var unboundDuringUpload = await controller.UploadBoundCaseDocument(clientCase.Id, document.Id, bound.Version, ct);
        Assert.Equal(502, Assert.IsType<ObjectResult>(unboundDuringUpload.Result).StatusCode);
        Assert.Null(unboundDuringUpload.Value);
        Assert.Equal(4, service.BoundUploadCount);
        Assert.False(reader.Stream!.CanRead);

        var confirmedLogs = await db.ObjectAuditEvents.Where(item => item.Action == "CrmDocumentUploadedToCaseFolder").ToListAsync(ct);
        Assert.Equal(2, confirmedLogs.Count);
        Assert.All(confirmedLogs, item => Assert.Equal("Яндекс.Диск подтвердил наличие копии документа.", item.Description));
        var unconfirmedLogs = await db.ObjectAuditEvents.Where(item => item.Action == "CrmCaseFolderCopyUnconfirmed").ToListAsync(ct);
        Assert.Equal(3, unconfirmedLogs.Count);
        Assert.All(unconfirmedLogs, item =>
        {
            using var metadata = JsonDocument.Parse(item.MetadataJson!);
            Assert.Equal(clientCase.Id, metadata.RootElement.GetProperty("caseId").GetInt32());
            Assert.Equal(document.Id, metadata.RootElement.GetProperty("documentId").GetInt32());
            Assert.False(metadata.RootElement.TryGetProperty("path", out _));
        });
    }

    [Fact]
    public async Task BoundTaskFileUploadRequiresCurrentTaskAccessLinkAndFolderVersion()
    {
        await using var scope = await CreateDbScopeAsync();
        var db = scope.Db;
        var admin = await SeedUserAsync(db, permission => permission);
        (await db.Roles.FindAsync(admin.RoleId))!.Name = "admin";
        admin.IsApproved = true;
        var lawyer = await SeedUserAsync(db, permission => permission with { CanCreate = false },
            (section, permission) => section switch
            {
                RolePermissionCatalog.Cases => permission with { CanView = true, CanEdit = true, ViewScope = DataVisibilityScope.Own },
                RolePermissionCatalog.Tasks => permission with { CanView = true, CanExport = true, ViewScope = DataVisibilityScope.Own },
                _ => permission,
            });
        lawyer.IsApproved = true;
        var clientCase = new ClientCase
        {
            Title = "Дело с вложениями",
            Client = new Client { Name = "Клиент", IsActive = true, ResponsibleUserId = lawyer.Id },
            ResponsibleUserId = lawyer.Id,
        };
        var document = new ClientCaseDocument
        {
            ClientCase = clientCase, DocumentKey = "report", DocumentType = "Отчёт", Status = "Готов",
            OriginalFileName = "report.pdf", StoredFileName = "report.pdf", StoragePath = "missing/report.pdf",
            ContentType = "application/pdf", SizeBytes = 3,
        };
        var task = new TaskJournalItem
        {
            Title = "Подготовить отчёт", ObjectName = clientCase.Title, ClientCase = clientCase,
            AuthorUserId = lawyer.Id, AuthorName = lawyer.FullName, DueAt = DateTime.UtcNow.AddHours(1),
        };
        var attachment = new TaskJournalFile
        {
            TaskJournalItem = task, ClientCaseDocument = document, DocumentKey = "report",
            OriginalFileName = "report.pdf", StoredFileName = "report.pdf", StoragePath = "task/report.pdf",
            ContentType = "application/pdf", SizeBytes = 3, UploadedByName = lawyer.FullName,
        };
        db.TaskJournalFiles.Add(attachment);
        await db.SaveChangesAsync();
        var service = new FakeYandexDiskService();
        var reader = new BoundFolderProductReader(document.Id) { Status = ProductStorageReadStatus.Available };
        var administrator = CreateController(db, service, CreateUserPrincipal(admin.Id));
        var employee = CreateController(db, service, CreateUserPrincipal(lawyer.Id, isAdminClaim: true), reader);
        var ct = CancellationToken.None;
        var originalVersion = (await administrator.GetCaseFolder(clientCase.Id, ct)).Value!.Version;
        var bound = (await administrator.SetCaseFolder(clientCase.Id, new("test-disk", "Clients/Case", originalVersion), ct)).Value!;
        var taskPermission = await db.RolePermissions.SingleAsync(item => item.RoleId == lawyer.RoleId && item.Section == RolePermissionCatalog.Tasks, ct);
        var casePermission = await db.RolePermissions.SingleAsync(item => item.RoleId == lawyer.RoleId && item.Section == RolePermissionCatalog.Cases, ct);

        Assert.Equal(412, Assert.IsType<ObjectResult>((await employee.UploadBoundTaskFile(
            clientCase.Id, task.Id, attachment.Id, originalVersion, ct)).Result).StatusCode);
        Assert.IsType<BadRequestObjectResult>((await employee.UploadBoundTaskFile(
            clientCase.Id, task.Id, attachment.Id, bound.Version, ct, "../Outside")).Result);
        Assert.IsType<NotFoundResult>((await employee.UploadBoundTaskFile(clientCase.Id, task.Id, attachment.Id + 1, bound.Version, ct)).Result);
        Assert.IsType<NotFoundResult>((await employee.UploadBoundTaskFile(clientCase.Id + 1, task.Id, attachment.Id, bound.Version, ct)).Result);
        taskPermission.CanExport = false;
        await db.SaveChangesAsync(ct);
        Assert.IsType<NotFoundResult>((await employee.UploadBoundTaskFile(clientCase.Id, task.Id, attachment.Id, bound.Version, ct, "Суд")).Result);
        taskPermission.CanExport = true;
        casePermission.CanEdit = false;
        await db.SaveChangesAsync(ct);
        Assert.IsType<NotFoundResult>((await employee.UploadBoundTaskFile(clientCase.Id, task.Id, attachment.Id, bound.Version, ct)).Result);
        casePermission.CanEdit = true;
        task.AuthorUserId = admin.Id;
        await db.SaveChangesAsync(ct);
        Assert.IsType<NotFoundResult>((await employee.UploadBoundTaskFile(clientCase.Id, task.Id, attachment.Id, bound.Version, ct)).Result);
        task.AuthorUserId = lawyer.Id;
        await db.SaveChangesAsync(ct);
        Assert.Equal(0, service.BoundUploadCount);

        reader.BeforeReadReturns = async () =>
        {
            attachment.ClientCaseDocument = null;
            attachment.ClientCaseDocumentId = null;
            await db.SaveChangesAsync(ct);
        };
        Assert.IsType<NotFoundResult>((await employee.UploadBoundTaskFile(clientCase.Id, task.Id, attachment.Id, bound.Version, ct)).Result);
        Assert.Equal(0, service.BoundUploadCount);
        Assert.False(reader.Stream!.CanRead);

        reader.BeforeReadReturns = null;
        attachment.ClientCaseDocument = document;
        await db.SaveChangesAsync(ct);
        var copied = await employee.UploadBoundTaskFile(clientCase.Id, task.Id, attachment.Id, bound.Version, ct, "Суд/Приложения", "linked-folder");
        Assert.Equal("linked-folder", service.BoundUploadFolderVersion);
        Assert.True(copied.Value!.Success);
        Assert.Equal("Суд/Приложения/report.pdf", copied.Value.Path);
        Assert.Equal(copied.Value.Path, service.BoundUploadPath);
        Assert.Equal(new byte[] { 1, 2, 3 }, service.BoundUploadContent);
        Assert.Equal(1, service.BoundUploadCount);

        var staleVerification = await employee.VerifyBoundTaskFile(clientCase.Id, task.Id, attachment.Id,
            originalVersion, "Суд/Приложения", ct);
        Assert.Equal(412, Assert.IsType<ObjectResult>(staleVerification.Result).StatusCode);
        Assert.Null(service.BoundVerifiedPath);
        var linkedVerification = (await employee.VerifyBoundTaskFile(clientCase.Id, task.Id, attachment.Id,
            bound.Version, "Суд/Приложения", ct, "linked-folder")).Value!;
        Assert.Equal("linked-folder", service.BoundVerifiedFolderVersion);
        Assert.True(linkedVerification.Success);
        Assert.Equal("Суд/Приложения/report.pdf", linkedVerification.Path);
        Assert.Equal(linkedVerification.Path, service.BoundVerifiedPath);
        Assert.Equal(new byte[] { 1, 2, 3 }, service.BoundVerifiedContent);
        Assert.Equal(1, service.BoundUploadCount);

        attachment.ClientCaseDocument = null;
        attachment.ClientCaseDocumentId = null;
        await db.SaveChangesAsync(ct);
        var taskReader = new BoundFolderProductReader(attachment.Id, LegacyStorageSources.TaskFiles);
        var storageRoot = Directory.CreateTempSubdirectory("payplanner-disk-task-");
        try
        {
            var filePath = Path.Combine(storageRoot.FullName, "task-files", attachment.StoragePath);
            Directory.CreateDirectory(Path.GetDirectoryName(filePath)!);
            await File.WriteAllBytesAsync(filePath, new byte[] { 4, 5, 6 }, ct);
            var configuration = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
            {
                [ApplicationFileStoragePaths.RootPathConfigurationKey] = storageRoot.FullName,
            }).Build();
            employee = CreateController(db, service, CreateUserPrincipal(lawyer.Id), taskReader, configuration);

            Assert.Equal(503, Assert.IsType<ObjectResult>((await employee.UploadBoundTaskFile(
                clientCase.Id, task.Id, attachment.Id, bound.Version, ct)).Result).StatusCode);
            taskReader.Status = ProductStorageReadStatus.Deleted;
            Assert.IsType<NotFoundResult>((await employee.UploadBoundTaskFile(clientCase.Id, task.Id, attachment.Id, bound.Version, ct)).Result);
            Assert.Equal(1, service.BoundUploadCount);

            taskReader.Status = ProductStorageReadStatus.Available;
            taskReader.BeforeReadReturns = async () =>
            {
                task.ClientCaseId = null;
                await db.SaveChangesAsync(ct);
            };
            Assert.IsType<NotFoundResult>((await employee.UploadBoundTaskFile(clientCase.Id, task.Id, attachment.Id, bound.Version, ct)).Result);
            Assert.False(taskReader.Stream!.CanRead);
            Assert.Equal(1, service.BoundUploadCount);
            task.ClientCaseId = clientCase.Id;
            await db.SaveChangesAsync(ct);
            taskReader.BeforeReadReturns = null;
            var managedCopy = (await employee.UploadBoundTaskFile(clientCase.Id, task.Id, attachment.Id, bound.Version, ct, "Суд", "attachment-folder")).Value!;
            Assert.Equal("attachment-folder", service.BoundUploadFolderVersion);
            Assert.True(managedCopy.Success);
            Assert.Equal("Суд/report.pdf", managedCopy.Path);
            Assert.Equal(managedCopy.Path, service.BoundUploadPath);
            Assert.Equal(new byte[] { 1, 2, 3 }, service.BoundUploadContent);

            var verified = (await employee.VerifyBoundTaskFile(clientCase.Id, task.Id, attachment.Id,
                bound.Version, "Суд", ct, "attachment-folder")).Value!;
            Assert.Equal("attachment-folder", service.BoundVerifiedFolderVersion);
            Assert.True(verified.Success);
            Assert.Equal("Суд/report.pdf", verified.Path);
            Assert.Equal(verified.Path, service.BoundVerifiedPath);
            Assert.Equal(new byte[] { 1, 2, 3 }, service.BoundVerifiedContent);

            service.BeforeBoundVerifyReturns = async () =>
            {
                task.ClientCaseId = null;
                await db.SaveChangesAsync(ct);
            };
            Assert.IsType<NotFoundResult>((await employee.VerifyBoundTaskFile(
                clientCase.Id, task.Id, attachment.Id, bound.Version, "Суд", ct)).Result);
            Assert.Equal(2, service.BoundUploadCount);
            task.ClientCaseId = clientCase.Id;
            await db.SaveChangesAsync(ct);
            service.BeforeBoundVerifyReturns = null;

            taskReader.Status = ProductStorageReadStatus.Legacy;
            Assert.True((await employee.UploadBoundTaskFile(clientCase.Id, task.Id, attachment.Id, bound.Version, ct)).Value!.Success);
            Assert.Equal(new byte[] { 4, 5, 6 }, service.BoundUploadContent);
            Assert.Equal(3, service.BoundUploadCount);
            File.Delete(filePath);
            Assert.IsType<NotFoundResult>((await employee.UploadBoundTaskFile(clientCase.Id, task.Id, attachment.Id, bound.Version, ct)).Result);
            Assert.Equal(3, service.BoundUploadCount);

            taskReader.Status = ProductStorageReadStatus.Available;
            service.BeforeBoundUploadReturns = async () =>
            {
                taskPermission.CanExport = false;
                await db.SaveChangesAsync(ct);
            };
            var revokedDuringUpload = await employee.UploadBoundTaskFile(clientCase.Id, task.Id, attachment.Id, bound.Version, ct);
            Assert.Equal(502, Assert.IsType<ObjectResult>(revokedDuringUpload.Result).StatusCode);
            Assert.Null(revokedDuringUpload.Value);
            Assert.Equal(4, service.BoundUploadCount);
            Assert.False(taskReader.Stream!.CanRead);
        }
        finally
        {
            storageRoot.Delete(recursive: true);
        }
    }

    [Fact]
    public async Task CrmDiskUploadUsesVerifiedReplicaAndRechecksDocumentAfterRead()
    {
        await using var scope = await CreateDbScopeAsync();
        var db = scope.Db;
        var admin = await SeedUserAsync(db, permission => permission);
        (await db.Roles.FindAsync(admin.RoleId))!.Name = "admin";
        admin.IsApproved = true;
        var clientCase = new ClientCase
        {
            Title = "Дело с резервной копией",
            Client = new Client { Name = "Клиент", IsActive = true, ResponsibleUserId = admin.Id },
            ResponsibleUserId = admin.Id,
        };
        var document = new ClientCaseDocument
        {
            ClientCase = clientCase, DocumentKey = "report", DocumentType = "Отчёт", Status = "Готов",
            OriginalFileName = "report.pdf", StoredFileName = "report.pdf", StoragePath = "missing/report.pdf",
            ContentType = "application/pdf", SizeBytes = 3,
        };
        db.ClientCaseDocuments.Add(document);
        await db.SaveChangesAsync();
        var service = new FakeYandexDiskService();
        var reader = new BoundFolderProductReader(document.Id);
        var controller = CreateController(db, service, CreateUserPrincipal(admin.Id), reader);

        var unavailable = await controller.UploadCaseDocument(document.Id, false, default);
        Assert.Equal(503, Assert.IsType<ObjectResult>(unavailable.Result).StatusCode);
        Assert.False(service.UploadCrmDocumentCalled);
        reader.Status = ProductStorageReadStatus.Deleted;
        Assert.IsType<NotFoundResult>((await controller.UploadCaseDocument(document.Id, false, default)).Result);
        Assert.False(service.UploadCrmDocumentCalled);

        reader.Status = ProductStorageReadStatus.Available;
        reader.BeforeReadReturns = async () =>
        {
            document.OriginalFileName = "renamed.pdf";
            await db.SaveChangesAsync();
        };
        Assert.IsType<NotFoundResult>((await controller.UploadCaseDocument(document.Id, false, default)).Result);
        Assert.False(service.UploadCrmDocumentCalled);
        Assert.False(reader.Stream!.CanRead);

        reader.BeforeReadReturns = null;
        document.SizeBytes = 4;
        await db.SaveChangesAsync();
        var wrongSize = await controller.UploadCaseDocument(document.Id, false, default);
        Assert.Equal(503, Assert.IsType<ObjectResult>(wrongSize.Result).StatusCode);
        Assert.False(reader.Stream!.CanRead);
        Assert.False(service.UploadCrmDocumentCalled);

        document.SizeBytes = 3;
        await db.SaveChangesAsync();
        var uploaded = await controller.UploadCaseDocument(document.Id, false, default);
        Assert.True(uploaded.Value!.Success);
        Assert.Equal(new byte[] { 1, 2, 3 }, service.CrmUploadContent);
        Assert.False(reader.Stream!.CanRead);
    }

    [Fact]
    public async Task CrmDiskUploadRejectsTruncatedLocalFile()
    {
        await using var scope = await CreateDbScopeAsync();
        var db = scope.Db;
        var admin = await SeedUserAsync(db, permission => permission);
        (await db.Roles.FindAsync(admin.RoleId))!.Name = "admin";
        admin.IsApproved = true;
        var document = new ClientCaseDocument
        {
            ClientCase = new ClientCase
            {
                Title = "Дело", ResponsibleUserId = admin.Id,
                Client = new Client { Name = "Клиент", IsActive = true, ResponsibleUserId = admin.Id },
            },
            DocumentKey = "report", DocumentType = "Отчёт", Status = "Готов",
            OriginalFileName = "report.pdf", StoredFileName = "report.pdf", StoragePath = "report.pdf",
            ContentType = "application/pdf", SizeBytes = 3,
        };
        db.ClientCaseDocuments.Add(document);
        await db.SaveChangesAsync();
        var root = Directory.CreateTempSubdirectory("payplanner-disk-case-");
        try
        {
            var configuration = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
            {
                [ApplicationFileStoragePaths.RootPathConfigurationKey] = root.FullName,
            }).Build();
            var path = new LocalCaseDocumentStorage(configuration: configuration).ResolvePath(document.StoragePath);
            Directory.CreateDirectory(Path.GetDirectoryName(path)!);
            await File.WriteAllBytesAsync(path, [1, 2]);

            var service = new FakeYandexDiskService();
            var controller = CreateController(db, service, CreateUserPrincipal(admin.Id), configuration: configuration);
            Assert.IsType<NotFoundResult>((await controller.UploadCaseDocument(document.Id, false, default)).Result);
            Assert.False(service.UploadCrmDocumentCalled);

            await File.WriteAllBytesAsync(path, [1, 2, 3]);
            Assert.True((await controller.UploadCaseDocument(document.Id, false, default)).Value!.Success);
            Assert.Equal(new byte[] { 1, 2, 3 }, service.CrmUploadContent);

            File.Delete(path);
            Assert.IsType<NotFoundResult>((await controller.UploadCaseDocument(document.Id, false, default)).Result);
        }
        finally { root.Delete(recursive: true); }
    }

    [Fact]
    public async Task UploadTaskFile_AppliesTaskVisibilityScope()
    {
        await using var scope = await CreateDbScopeAsync();
        var user = await SeedUserAsync(
            scope.Db,
            permission => permission with { CanView = true, CanCreate = true },
            (section, permission) => string.Equals(section, RolePermissionCatalog.Tasks, StringComparison.OrdinalIgnoreCase)
                ? permission with
                {
                    CanView = true,
                    CanExport = true,
                    ViewScope = DataVisibilityScope.Own,
                }
                : permission);
        var otherUser = await SeedUserAsync(scope.Db, permission => permission with { CanView = true });
        var hiddenTask = new TaskJournalItem
        {
            Title = "Скрытая задача",
            ObjectName = "Скрытый клиент",
            AuthorUserId = otherUser.Id,
            AuthorName = otherUser.FullName,
            AssigneeUserId = otherUser.Id,
            AssigneeName = otherUser.FullName,
            DueAt = DateTime.UtcNow.AddHours(1),
        };
        scope.Db.TaskJournalItems.Add(hiddenTask);
        await scope.Db.SaveChangesAsync();
        var hiddenFile = new TaskJournalFile
        {
            TaskJournalItemId = hiddenTask.Id,
            DocumentKey = Guid.NewGuid().ToString("N"),
            OriginalFileName = "hidden.txt",
            StoredFileName = "hidden.txt",
            StoragePath = Path.Combine(hiddenTask.Id.ToString(), "hidden.txt"),
            ContentType = "text/plain",
            SizeBytes = 10,
            UploadedByUserId = otherUser.Id,
            UploadedByName = otherUser.FullName,
            UploadedAt = DateTime.UtcNow,
        };
        scope.Db.TaskJournalFiles.Add(hiddenFile);
        await scope.Db.SaveChangesAsync();

        var service = new FakeYandexDiskService();
        var controller = CreateController(scope.Db, service, CreateUserPrincipal(user.Id));

        var response = await controller.UploadTaskFile(hiddenTask.Id, hiddenFile.Id, overwrite: false, CancellationToken.None);

        Assert.IsType<NotFoundResult>(response.Result);
        Assert.False(service.UploadCrmDocumentCalled);
        Assert.Empty(scope.Db.ObjectAuditEvents);
    }

    [Fact]
    public async Task SaveText_AllowsEditPermissionAndWritesAudit()
    {
        await using var scope = await CreateDbScopeAsync();
        var user = await SeedUserAsync(scope.Db, permission => permission with { CanView = true, CanEdit = true });
        var service = new FakeYandexDiskService();
        var controller = CreateController(scope.Db, service, CreateUserPrincipal(user.Id));

        var response = await controller.SaveText(new UpdateYandexDiskTextFileRequest
        {
            Path = "/Docs/readme.txt",
            Content = "updated",
            Overwrite = true,
        }, CancellationToken.None);

        var result = Assert.IsType<YandexDiskOperationResultDto>(response.Value);
        Assert.Equal("/Docs/readme.txt", result.Path);
        Assert.True(service.SaveTextCalled);
        var audit = Assert.Single(scope.Db.ObjectAuditEvents);
        Assert.Equal("TextUpdated", audit.Action);
        Assert.Equal(user.Id, audit.ActorUserId);
        Assert.Contains("/Docs/readme.txt", audit.MetadataJson);
        Assert.Contains("contentLength", audit.MetadataJson);
    }

    [Fact]
    public async Task SaveText_ForbidsUserWithoutEditPermission()
    {
        await using var scope = await CreateDbScopeAsync();
        var user = await SeedUserAsync(scope.Db, permission => permission with { CanView = true, CanEdit = false });
        var service = new FakeYandexDiskService();
        var controller = CreateController(scope.Db, service, CreateUserPrincipal(user.Id));

        var response = await controller.SaveText(new UpdateYandexDiskTextFileRequest
        {
            Path = "/Docs/readme.txt",
            Content = "updated",
        }, CancellationToken.None);

        Assert.IsType<ForbidResult>(response.Result);
        Assert.Empty(scope.Db.ObjectAuditEvents);
        Assert.False(service.SaveTextCalled);
    }

    [Fact]
    public async Task UpdateCrmSyncSettings_AllowsEditPermissionAndWritesAudit()
    {
        await using var scope = await CreateDbScopeAsync();
        var user = await SeedUserAsync(scope.Db, permission => permission with { CanView = true, CanEdit = true });
        var service = new FakeYandexDiskService();
        var controller = CreateController(scope.Db, service, CreateUserPrincipal(user.Id));

        var response = await controller.UpdateCrmSyncSettings(new UpdateYandexDiskCrmSyncSettingsRequest
        {
            Enabled = true,
            SyncInvoices = true,
            SyncActs = false,
            SyncContracts = true,
            SyncCaseDocuments = true,
            SyncTaskFiles = true,
            OverwriteExisting = false,
            ConflictResolutionMode = "manualConfirmation",
            FolderTemplate = "CRM/{clientName}",
            FileNameTemplate = "{documentDate}-{documentTitle}",
        }, CancellationToken.None);

        var result = Assert.IsType<YandexDiskCrmSyncSettingsDto>(response.Value);
        Assert.True(result.Enabled);
        Assert.Equal("manualConfirmation", result.ConflictResolutionMode);
        Assert.Equal("CRM/{clientName}", result.FolderTemplate);
        var audit = Assert.Single(scope.Db.ObjectAuditEvents);
        Assert.Equal("CrmSyncSettingsUpdated", audit.Action);
        Assert.Equal(user.Id, audit.ActorUserId);
        Assert.Contains("CRM/{clientName}", audit.MetadataJson);
    }

    [Fact]
    public async Task TestConnection_RequiresFullFilePermissions()
    {
        await using var scope = await CreateDbScopeAsync();
        var user = await SeedUserAsync(scope.Db, permission => permission with
        {
            CanView = true,
            CanCreate = true,
            CanEdit = true,
            CanDelete = false,
            CanExport = true,
        });
        var service = new FakeYandexDiskService();
        var controller = CreateController(scope.Db, service, CreateUserPrincipal(user.Id));

        var response = await controller.TestConnection(new TestYandexDiskConnectionRequest { TestFolderPath = "/Check" }, CancellationToken.None);

        Assert.IsType<ForbidResult>(response.Result);
        Assert.False(service.TestConnectionCalled);
        Assert.Empty(scope.Db.ObjectAuditEvents);
    }

    [Fact]
    public async Task TestConnection_AllowsFullFilePermissionsAndWritesAudit()
    {
        await using var scope = await CreateDbScopeAsync();
        var user = await SeedUserAsync(scope.Db, permission => permission with
        {
            CanView = true,
            CanCreate = true,
            CanEdit = true,
            CanDelete = true,
            CanExport = true,
        });
        var service = new FakeYandexDiskService();
        var controller = CreateController(scope.Db, service, CreateUserPrincipal(user.Id));

        var response = await controller.TestConnection(new TestYandexDiskConnectionRequest { TestFolderPath = "/Check" }, CancellationToken.None);

        var result = Assert.IsType<YandexDiskConnectionTestDto>(response.Value);
        Assert.True(result.Success);
        Assert.Equal("/Check", result.TestFolderPath);
        Assert.True(service.TestConnectionCalled);
        var audit = Assert.Single(scope.Db.ObjectAuditEvents);
        Assert.Equal("ConnectionTested", audit.Action);
        Assert.Equal(user.Id, audit.ActorUserId);
        Assert.Contains("/Check", audit.MetadataJson);
    }

    [Fact]
    public async Task TestConnection_UsesDefaultRequestWhenBodyIsEmpty()
    {
        await using var scope = await CreateDbScopeAsync();
        var user = await SeedUserAsync(scope.Db, permission => permission with
        {
            CanView = true,
            CanCreate = true,
            CanEdit = true,
            CanDelete = true,
            CanExport = true,
        });
        var service = new FakeYandexDiskService();
        var controller = CreateController(scope.Db, service, CreateUserPrincipal(user.Id));

        var response = await controller.TestConnection(null, CancellationToken.None);

        var result = Assert.IsType<YandexDiskConnectionTestDto>(response.Value);
        Assert.True(result.Success);
        Assert.Equal("/_payplanner-test", result.TestFolderPath);
        Assert.True(service.TestConnectionCalled);
    }

    [Fact]
    public async Task PreviewCrmSync_AllowsViewPermission()
    {
        await using var scope = await CreateDbScopeAsync();
        var user = await SeedUserAsync(scope.Db, permission => permission with { CanView = true });
        var service = new FakeYandexDiskService();
        var controller = CreateController(scope.Db, service, CreateUserPrincipal(user.Id));

        var response = await controller.PreviewCrmSync(CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(response.Result);
        var preview = Assert.IsType<YandexDiskCrmSyncPreviewDto>(ok.Value);
        var item = Assert.Single(preview.Items);
        Assert.Equal("invoice", item.DocumentKind);
        Assert.Equal("disk:/PayPlanner/CRM/Счет/example.pdf", item.FullPath);
    }

    [Fact]
    public async Task GetCrmSyncStatus_ReturnsCountsAndRecentItems()
    {
        await using var scope = await CreateDbScopeAsync();
        var now = DateTime.UtcNow;
        var user = await SeedUserAsync(scope.Db, permission => permission with { CanView = true });
        scope.Db.YandexDiskCrmSyncStates.AddRange(
            new YandexDiskCrmSyncState
            {
                DocumentKind = "contract",
                ObjectType = "contract",
                ObjectId = 1,
                FileName = "contract.pdf",
                YandexDiskPath = "/CRM/contract.pdf",
                Status = YandexDiskCrmSyncStatus.Success,
                AttemptCount = 1,
                LastSyncedAt = now.AddMinutes(-5),
                CreatedAt = now.AddMinutes(-10),
                UpdatedAt = now.AddMinutes(-5),
            },
            new YandexDiskCrmSyncState
            {
                DocumentKind = "invoice",
                ObjectType = "payment",
                ObjectId = 2,
                FileName = "invoice.pdf",
                Status = YandexDiskCrmSyncStatus.Failed,
                LastError = "Temporary error",
                AttemptCount = 2,
                CreatedAt = now.AddMinutes(-20),
                UpdatedAt = now.AddMinutes(-2),
            });
        await scope.Db.SaveChangesAsync();
        var controller = CreateController(scope.Db, new FakeYandexDiskService(), CreateUserPrincipal(user.Id));

        var response = await controller.GetCrmSyncStatus(CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(response.Result);
        var report = Assert.IsType<YandexDiskCrmSyncStatusReportDto>(ok.Value);
        Assert.Equal(1, report.SuccessCount);
        Assert.Equal(1, report.FailedCount);
        Assert.Equal(now.AddMinutes(-5), report.LastSuccessfulSyncAt);
        Assert.Equal(2, report.RecentItems.Count);
        Assert.Equal("Ошибка", report.RecentItems[0].StatusText);
    }

    private static YandexDiskController CreateController(PaymentContext db, IYandexDiskService service, ClaimsPrincipal user,
        IProductStorageReader? productStorageReader = null, IConfiguration? configuration = null)
        => new(service, db, configuration: configuration, productStorageReader: productStorageReader)
        {
            ControllerContext = new ControllerContext
            {
                HttpContext = new DefaultHttpContext { User = user },
            },
        };

    private static async Task<User> SeedUserAsync(
        PaymentContext db,
        Func<RolePermissionValues, RolePermissionValues> configure,
        Func<string, RolePermissionValues, RolePermissionValues>? configureSection = null)
    {
        var role = new Role { Name = $"role-{Guid.NewGuid():N}", Description = "Yandex Disk role" };
        db.Roles.Add(role);
        await db.SaveChangesAsync();

        var defaults = RolePermissionCatalog.BuildDefaults(allowRoleManagement: false);
        foreach (var pair in defaults)
        {
            var values = string.Equals(pair.Key, RolePermissionCatalog.YandexDisk, StringComparison.OrdinalIgnoreCase)
                ? configure(pair.Value)
                : pair.Value;
            if (configureSection is not null)
            {
                values = configureSection(pair.Key, values);
            }

            db.RolePermissions.Add(new RolePermission
            {
                RoleId = role.Id,
                Section = pair.Key,
                CanView = values.CanView,
                CanCreate = values.CanCreate,
                CanEdit = values.CanEdit,
                CanDelete = values.CanDelete,
                CanExport = values.CanExport,
                CanViewAnalytics = values.CanViewAnalytics,
                ViewScope = values.ViewScope,
            });
        }

        var user = new User
        {
            Email = $"user-{Guid.NewGuid():N}@example.com",
            PasswordHash = "hash",
            FullName = "Yandex Disk User",
            RoleId = role.Id,
            IsActive = true,
        };
        db.Users.Add(user);
        await db.SaveChangesAsync();
        return user;
    }

    private static ClaimsPrincipal CreateUserPrincipal(int userId, bool isAdminClaim = false)
    {
        var claims = new List<Claim>
        {
            new(ClaimTypes.NameIdentifier, userId.ToString()),
            new(ClaimTypes.Name, "Yandex Disk User"),
        };
        if (isAdminClaim)
        {
            claims.Add(new Claim(ClaimTypes.Role, "admin"));
        }

        return new ClaimsPrincipal(new ClaimsIdentity(claims, "test"));
    }

    private static async Task<TestDbScope> CreateDbScopeAsync(SaveChangesInterceptor? interceptor = null)
    {
        var connection = new SqliteConnection("Data Source=:memory:");
        await connection.OpenAsync();

        var options = new DbContextOptionsBuilder<PaymentContext>().UseSqlite(connection);
        if (interceptor is not null) options.AddInterceptors(interceptor);
        var db = new PaymentContext(options.Options, useObjectAuditModel: false);
        await db.Database.EnsureCreatedAsync();

        return new TestDbScope(connection, db);
    }

    private sealed class AfterCaseDiskDownloadAudit : SaveChangesInterceptor
    {
        public Func<Task>? AfterSave { get; set; }
        public bool Triggered { get; private set; }

        public override async ValueTask<int> SavedChangesAsync(SaveChangesCompletedEventData eventData, int result,
            CancellationToken cancellationToken = default)
        {
            if (AfterSave is not { } callback) return result;
            AfterSave = null;
            Assert.True(await eventData.Context!.Set<ObjectAuditEvent>()
                .AnyAsync(item => item.Action == "CrmCaseFolderFileDownloaded", cancellationToken));
            Triggered = true;
            await callback();
            return result;
        }
    }

    private sealed class BoundFolderProductReader(int documentId, string expectedSource = LegacyStorageSources.CaseDocuments) : IProductStorageReader
    {
        public ProductStorageReadStatus Status { get; set; } = ProductStorageReadStatus.Unavailable;
        public MemoryStream? Stream { get; private set; }
        public Func<Task>? BeforeReadReturns { get; set; }

        public async Task<ProductStorageReadResult> OpenReadAsync(string source, long fileId, string logicalName,
            string contentType, CancellationToken cancellationToken)
        {
            Assert.Equal(expectedSource, source);
            Assert.Equal((long)documentId, fileId);
            if (Status != ProductStorageReadStatus.Available) return new(Status);
            if (BeforeReadReturns is { } beforeReadReturns) await beforeReadReturns();
            var stream = new MemoryStream([1, 2, 3]);
            Stream = stream;
            return new(Status, new(Guid.NewGuid(), 1, contentType, logicalName, stream.Length, stream, "s3"));
        }
    }

    private sealed class FakeYandexDiskService : IYandexDiskService
    {
        public byte[]? BoundUploadContent { get; private set; }
        public string? BoundUploadPath { get; private set; }
        public int BoundUploadCount { get; private set; }
        public string? BoundVerifiedPath { get; private set; }
        public byte[]? BoundVerifiedContent { get; private set; }
        public YandexDiskOperationException? BoundUploadFailure { get; set; }
        public string? BoundUploadFolderVersion { get; private set; }
        public string? BoundVerifiedFolderVersion { get; private set; }
        public Func<Task>? BeforeBoundVerifyReturns { get; set; }
        public Func<Task>? BeforeBoundUploadReturns { get; set; }
        public BoundDiskFileVerification BoundVerification { get; set; } = BoundDiskFileVerification.Match;

        public async Task<BoundDiskFileVerification> VerifyBoundFileAsync(string connectionId, YandexDiskFolderIdentity folder,
            string fileName, Stream content, CancellationToken ct, string? folderVersion = null)
        {
            using var buffer = new MemoryStream();
            await content.CopyToAsync(buffer, ct);
            BoundVerifiedPath = fileName;
            BoundVerifiedFolderVersion = folderVersion;
            BoundVerifiedContent = buffer.ToArray();
            if (BeforeBoundVerifyReturns is not null) await BeforeBoundVerifyReturns();
            return BoundVerification;
        }

        public async Task<YandexDiskOperationResultDto> UploadToExistingFolderAsync(string connectionId, YandexDiskFolderIdentity folder,
            string fileName, Stream content, string? contentType, CancellationToken ct, string? folderVersion = null)
        {
            if (BoundUploadFailure is { } failure) throw failure;
            using var buffer = new MemoryStream();
            await content.CopyToAsync(buffer, ct);
            BoundUploadContent = buffer.ToArray();
            BoundUploadPath = fileName;
            BoundUploadFolderVersion = folderVersion;
            BoundUploadCount++;
            if (BeforeBoundUploadReturns is not null) await BeforeBoundUploadReturns();
            return new() { Success = true, Path = fileName };
        }

        public Task<YandexDiskFolderIdentity> GetExistingFolderIdentityAsync(string connectionId, string path, CancellationToken ct)
            => Task.FromResult(new YandexDiskFolderIdentity(path, $"disk:/{path}"));

        public Task<YandexDiskListResponseDto> ListExistingFoldersPageAsync(string connectionId, string path, int offset, CancellationToken ct)
            => Task.FromResult(new YandexDiskListResponseDto
            {
                Current = new() { Path = $"/{path}", FullPath = $"disk:/{path}", Type = "dir" },
                Items =
                [
                    new() { Name = "Case", Type = "dir", FullPath = $"disk:/{path}/Case" },
                    new() { Name = "report.pdf", Type = "file", FullPath = $"disk:/{path}/report.pdf" },
                    new() { Name = "Outside", Type = "dir", FullPath = "disk:/Outside" },
                ],
                Offset = offset,
                Limit = 100,
                Total = 102,
            });

        public string? LastBoundListFolderVersion { get; private set; }

        public Task<YandexDiskBoundFolderListing> ListBoundFolderAsync(string connectionId, YandexDiskFolderIdentity folder,
            string relative, int offset, CancellationToken ct, string? folderVersion = null)
        {
            LastBoundListFolderVersion = folderVersion;
            var path = relative.Length > 0 ? folder.FullPath + "/" + relative : folder.FullPath;
            return Task.FromResult(new YandexDiskBoundFolderListing(new YandexDiskListResponseDto
            {
                Current = new() { FullPath = path, Type = "dir" },
                Items =
                [
                    new() { Name = "report.pdf", Type = "file", FullPath = path + "/report.pdf" },
                    new() { Name = "foreign.pdf", Type = "file", FullPath = "disk:/Outside/foreign.pdf" },
                ],
            }, relative.Length > 0 ? "chosen-folder" : null));
        }

        public Func<Task>? BeforeBoundFileReturned { get; set; }
        public Func<Task>? BeforeBoundFolderConfirmation { get; set; }
        public bool MatchingCopyChanged { get; set; }
        public int BoundFolderConfirmationCount { get; private set; }
        public MemoryStream? LastBoundFileStream { get; private set; }
        public string? LastBoundFileFolderVersion { get; private set; }

        public async Task<YandexDiskBoundFileDownload> OpenBoundFileAsync(string connectionId, YandexDiskFolderIdentity folder,
            string relative, CancellationToken ct, string? folderVersion = null)
        {
            LastBoundFileFolderVersion = folderVersion;
            var stream = new MemoryStream([1, 2, 3]);
            LastBoundFileStream = stream;
            if (BeforeBoundFileReturned is { } beforeReturn) await beforeReturn();
            return new(new YandexDiskStreamDownload(relative, "application/pdf", stream, stream.Length, stream), async _ =>
            {
                BoundFolderConfirmationCount++;
                if (BeforeBoundFolderConfirmation is { } confirm) await confirm();
            });
        }

        public async Task<YandexDiskBoundFileDownload> OpenMatchingBoundFileAsync(string connectionId, YandexDiskFolderIdentity folder,
            string relative, Stream original, CancellationToken ct, string? folderVersion = null)
        {
            using var buffer = new MemoryStream();
            await original.CopyToAsync(buffer, ct);
            Assert.Equal(new byte[] { 1, 2, 3 }, buffer.ToArray());
            if (MatchingCopyChanged)
                throw new YandexDiskOperationException(409, "Копия отличается от исходника.") { FileContentChanged = true };
            return await OpenBoundFileAsync(connectionId, folder, relative, ct, folderVersion);
        }

        public YandexDiskOperationResultDto CreateFolderResult { get; set; } = new() { Success = true, Path = "/" };
        public bool ListCalled { get; private set; }
        public bool CopyCalled { get; private set; }
        public bool MoveCalled { get; private set; }
        public bool DeleteCalled { get; private set; }
        public bool UploadCalled { get; private set; }
        public bool DownloadCalled { get; private set; }
        public bool GetTextCalled { get; private set; }
        public bool SaveTextCalled { get; private set; }
        public bool TestConnectionCalled { get; private set; }
        public bool UploadCrmDocumentCalled { get; private set; }

        public Task<YandexDiskSettingsDto> GetSettingsAsync(CancellationToken cancellationToken = default)
            => Task.FromResult(new YandexDiskSettingsDto { IsConfigured = true, RootPath = "disk:/PayPlanner" });

        public Task<YandexDiskSettingsDto> UpdateSettingsAsync(UpdateYandexDiskSettingsRequest request, CancellationToken cancellationToken = default)
            => Task.FromResult(new YandexDiskSettingsDto { IsConfigured = true, RootPath = request.RootPath ?? "disk:/PayPlanner" });

        public Task<YandexDiskConnectionTestDto> TestConnectionAsync(TestYandexDiskConnectionRequest request, CancellationToken cancellationToken = default)
        {
            TestConnectionCalled = true;
            return Task.FromResult(new YandexDiskConnectionTestDto
            {
                Success = true,
                RootPath = "disk:/PayPlanner",
                TestFolderPath = request.TestFolderPath ?? "/_payplanner-test",
                TestFilePath = "/_payplanner-test/payplanner-connection-test.txt",
                CheckedAt = DateTime.UtcNow,
                Steps =
                [
                    new YandexDiskConnectionTestStepDto
                    {
                        Key = "root",
                        Name = "Проверка корневой папки",
                        Success = true,
                        Message = "Корневая папка доступна.",
                    },
                ],
            });
        }

        public Task<YandexDiskListResponseDto> ListAsync(string? path, int limit, int offset, CancellationToken cancellationToken = default)
        {
            ListCalled = true;
            return Task.FromResult(new YandexDiskListResponseDto { Limit = limit, Offset = offset });
        }

        public Task<YandexDiskOperationResultDto> CreateFolderAsync(string? path, CancellationToken cancellationToken = default)
            => Task.FromResult(CreateFolderResult);

        public Task<YandexDiskOperationResultDto> CopyAsync(string? fromPath, string? toPath, bool overwrite, CancellationToken cancellationToken = default)
        {
            CopyCalled = true;
            return Task.FromResult(new YandexDiskOperationResultDto { Success = true, Path = toPath ?? "/" });
        }

        public Task<YandexDiskOperationResultDto> MoveAsync(string? fromPath, string? toPath, bool overwrite, CancellationToken cancellationToken = default)
        {
            MoveCalled = true;
            return Task.FromResult(new YandexDiskOperationResultDto { Success = true, Path = toPath ?? "/" });
        }

        public Task<YandexDiskOperationResultDto> DeleteAsync(string? path, bool permanently, CancellationToken cancellationToken = default)
        {
            DeleteCalled = true;
            return Task.FromResult(new YandexDiskOperationResultDto { Success = true, Path = path ?? "/" });
        }

        public Task<YandexDiskOperationResultDto> UploadAsync(string? path, Stream content, string? contentType, bool overwrite, CancellationToken cancellationToken = default)
        {
            UploadCalled = true;
            return Task.FromResult(new YandexDiskOperationResultDto { Success = true, Path = path ?? "/" });
        }

        public Task<YandexDiskDownload> DownloadAsync(string? path, CancellationToken cancellationToken = default)
        {
            DownloadCalled = true;
            return Task.FromResult(new YandexDiskDownload("file.txt", "text/plain", [1, 2, 3]));
        }

        public Task<YandexDiskTextFileDto> GetTextFileAsync(string? path, CancellationToken cancellationToken = default)
        {
            GetTextCalled = true;
            return Task.FromResult(new YandexDiskTextFileDto { Path = path ?? "/", Content = "text" });
        }

        public Task<YandexDiskOperationResultDto> SaveTextFileAsync(UpdateYandexDiskTextFileRequest request, CancellationToken cancellationToken = default)
        {
            SaveTextCalled = true;
            return Task.FromResult(new YandexDiskOperationResultDto { Success = true, Path = request.Path ?? "/" });
        }

        public Task<YandexDiskCrmSyncSettingsDto> GetCrmSyncSettingsAsync(CancellationToken cancellationToken = default)
            => Task.FromResult(new YandexDiskCrmSyncSettingsDto
            {
                Enabled = false,
                SyncInvoices = true,
                SyncActs = true,
                SyncContracts = true,
                SyncCaseDocuments = true,
                SyncTaskFiles = false,
                OverwriteExisting = false,
                ConflictResolutionMode = "yandexDiskMaster",
                ConflictResolutionModeText = "Яндекс.Диск главный",
                FolderTemplate = "CRM/{clientName}/{caseNumber}/{documentType}",
                FileNameTemplate = "{documentDate}-{documentNumber}-{documentTitle}",
                AvailableTokens = ["clientName", "documentTitle"],
            });

        public Task<YandexDiskCrmSyncSettingsDto> UpdateCrmSyncSettingsAsync(UpdateYandexDiskCrmSyncSettingsRequest request, CancellationToken cancellationToken = default)
            => Task.FromResult(new YandexDiskCrmSyncSettingsDto
            {
                Enabled = request.Enabled,
                SyncInvoices = request.SyncInvoices,
                SyncActs = request.SyncActs,
                SyncContracts = request.SyncContracts,
                SyncCaseDocuments = request.SyncCaseDocuments,
                SyncTaskFiles = request.SyncTaskFiles,
                OverwriteExisting = request.OverwriteExisting,
                ConflictResolutionMode = request.ConflictResolutionMode ?? "yandexDiskMaster",
                ConflictResolutionModeText = request.ConflictResolutionMode == "manualConfirmation" ? "Ручное подтверждение" : "Яндекс.Диск главный",
                FolderTemplate = request.FolderTemplate ?? string.Empty,
                FileNameTemplate = request.FileNameTemplate ?? string.Empty,
                AvailableTokens = ["clientName", "documentTitle"],
            });

        public Task<YandexDiskCrmSyncPreviewDto> PreviewCrmSyncAsync(CancellationToken cancellationToken = default)
            => Task.FromResult(new YandexDiskCrmSyncPreviewDto
            {
                SyncEnabled = false,
                ConflictResolutionMode = "yandexDiskMaster",
                ConflictResolutionModeText = "Яндекс.Диск главный",
                RootPath = "disk:/PayPlanner",
                Items =
                [
                    new YandexDiskCrmSyncPreviewItemDto
                    {
                        DocumentKind = "invoice",
                        DocumentType = "Счет",
                        Enabled = true,
                        TargetPath = "/CRM/Счет/example.pdf",
                        FullPath = "disk:/PayPlanner/CRM/Счет/example.pdf",
                        Operation = "create",
                        OperationText = "Создать новый файл",
                    },
                ],
            });

        public byte[]? CrmUploadContent { get; private set; }

        public async Task<YandexDiskOperationResultDto> UploadCrmDocumentAsync(YandexDiskCrmDocumentUpload upload, CancellationToken cancellationToken = default)
        {
            UploadCrmDocumentCalled = true;
            using var buffer = new MemoryStream();
            await upload.Content.CopyToAsync(buffer, cancellationToken);
            CrmUploadContent = buffer.ToArray();
            return new YandexDiskOperationResultDto { Success = true, Path = $"/CRM/{upload.OriginalFileName}" };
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
