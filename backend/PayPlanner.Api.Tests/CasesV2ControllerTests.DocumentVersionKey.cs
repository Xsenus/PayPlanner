using System.Reflection;
using System.Security.Claims;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Infrastructure;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Controllers.V2;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Storage;
using Xunit;

namespace PayPlanner.Api.Tests;

public partial class CasesV2ControllerTests
{
    [Theory]
    [InlineData(" claim ", false, true)]
    [InlineData(" claim ", true, true)]
    [InlineData("claim ", false, true)]
    [InlineData(" claim", true, true)]
    [InlineData("", false, true)]
    [InlineData("   ", true, true)]
    [InlineData("claim.1", false, true)]
    [InlineData("claim.1", true, true)]
    [InlineData(" claim ", false, false)]
    public async Task UploadDocumentVersionById_RejectsInvalidStoredKeyBeforeWriting(
        string storedKey, bool managed, bool visible)
    {
        await using var db = await CreateContextAsync();
        var owner = await CreateUserAsync(db, "owner@example.test", "Владелец");
        var actor = visible ? owner : await CreateUserAsync(db, "other@example.test", "Другой сотрудник");
        const string history = "До загрузки";
        var clientCase = new ClientCase
        {
            Client = new Client { Name = "Клиент", IsActive = true, ResponsibleUserId = owner.Id },
            ResponsibleUserId = owner.Id,
            Title = "Дело",
            Status = ClientCaseStatus.Open,
            EventHistory = history,
        };
        ClientCaseDocument Document(string key, int version, string fileName) => new()
        {
            ClientCase = clientCase,
            DocumentKey = key,
            Version = version,
            DocumentType = "Иск",
            Status = "Подготовлен",
            OriginalFileName = fileName,
            StoredFileName = fileName,
            StoragePath = "synthetic/" + fileName,
            ContentType = "application/pdf",
            SizeBytes = 128,
            UploadedByName = owner.FullName,
        };

        var target = Document(storedKey, 1, "target.pdf");
        db.ClientCaseDocuments.AddRange(target,
            Document("claim", 1, "claim-v1.pdf"), Document("claim", 2, "claim-v2.pdf"));
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        var documents = db.ClientCaseDocuments.AsNoTracking().OrderBy(row => row.Id)
            .Select(row => new
            {
                row.Id,
                row.ClientCaseId,
                row.DocumentKey,
                row.Version,
                row.DocumentType,
                row.Status,
                row.OriginalFileName,
                row.StoredFileName,
                row.StoragePath,
                row.SizeBytes,
                row.UploadedAt,
            });
        var before = await documents.ToArrayAsync();
        var audits = await db.ObjectAuditEvents.CountAsync();

        var storage = DispatchProxy.Create<ICaseDocumentStorage, VersionStorageProbe>();
        var uploads = managed ? DispatchProxy.Create<IManagedCaseDocumentUploadService, VersionStorageProbe>() : null;
        var notifications = NewCourtCoreNotifications(db);
        var realtime = new RecordingRealtimeNotificationPublisher();
        var controller = new CasesV2Controller(db, caseDocumentStorage: storage, managedCaseUploads: uploads,
            notificationService: notifications, realtimePublisher: realtime)
        {
            ControllerContext = new ControllerContext
            {
                HttpContext = new DefaultHttpContext
                {
                    User = new ClaimsPrincipal(new ClaimsIdentity(BuildUserClaims(actor, false), "TestAuth")),
                },
            },
        };
        if (managed) controller.Request.Headers["X-Upload-Key"] = Guid.NewGuid().ToString("D");

        var result = await controller.UploadDocumentVersionById(target.Id,
            CreateFormFile("new version", "updated.pdf", "application/pdf"),
            documentType: "Уточнение", status: "Подписан", ct: CancellationToken.None);

        Assert.Equal(visible ? StatusCodes.Status409Conflict : StatusCodes.Status404NotFound,
            Assert.IsAssignableFrom<IStatusCodeActionResult>(result.Result).StatusCode);
        Assert.Equal(0, ((VersionStorageProbe)(object)storage).Calls);
        if (uploads is not null) Assert.Equal(0, ((VersionStorageProbe)(object)uploads).Calls);
        Assert.False(db.ChangeTracker.HasChanges());
        Assert.Equal(before, await documents.ToArrayAsync());
        Assert.Equal(history, (await db.ClientCases.AsNoTracking().SingleAsync()).EventHistory);
        Assert.Equal(audits, await db.ObjectAuditEvents.CountAsync());
        Assert.Empty(await db.StorageOperations.ToArrayAsync());
        Assert.Empty(await db.CaseDocumentNotificationDispatches.ToArrayAsync());
        Assert.Equal(0, ((CourtCoreNotifications)(object)notifications).Calls);
        Assert.Equal(0, realtime.TaskJournalChangedCount);
    }

    public class VersionStorageProbe : DispatchProxy
    {
        public int Calls { get; private set; }

        protected override object? Invoke(MethodInfo? method, object?[]? args)
        {
            if (method?.Name == "get_Enabled") return true;
            Calls++;
            throw new InvalidOperationException($"Unexpected document storage call: {method?.Name}");
        }
    }
}
