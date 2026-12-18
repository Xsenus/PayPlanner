using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Controllers.V2;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using Xunit;

namespace PayPlanner.Api.Tests;

public partial class CasesV2ControllerTests
{
    private const string CourtDetachUrl = "https://court.test/card?id=CaseA";

    [Fact]
    public async Task DetachCourtSyncCase_ClosedCaseRetainsHistoryRecordsAndFilesWithoutFurtherFetch()
    {
        await using var db = await CreateContextAsync();
        var (user, item) = await SeedCourtSearchAsync(db);
        var provider = new CourtBindingProvider(() => Task.CompletedTask);
        var storage = new CourtCoreStorage();
        var controller = CourtCoreController(db, user, provider, storage, NewCourtBindingNotifications(db), new CourtCoreRealtime(db));
        var bound = await controller.BindCourtSyncCase(item.Id, CourtBindingRequest(), default);
        Assert.IsType<OkObjectResult>(bound.Result);
        var instance = await db.ClientCaseCourtInstances.AsNoTracking().SingleAsync();
        var document = await db.ClientCaseDocuments.AsNoTracking().SingleAsync();
        Assert.True(storage.Exists(document.StoragePath));
        Assert.True(await db.ClientCaseCourtEvents.AnyAsync());
        Assert.True(await db.ClientCaseProceduralDeadlines.AnyAsync());
        Assert.True(await db.TaskJournalItems.AnyAsync());
        db.ClientCaseCourtComplaints.Add(new ClientCaseCourtComplaint
        {
            ClientCaseId = item.Id,
            CourtInstanceId = instance.Id,
            ClientCaseDocumentId = document.Id,
            Title = "Жалоба"
        });
        await db.SaveChangesAsync();
        await db.ClientCases.ExecuteUpdateAsync(set => set.SetProperty(row => row.Status, ClientCaseStatus.Closed));
        var before = await db.ClientCases.AsNoTracking().SingleAsync();
        var records = await CourtDetachRecordsAsync(db);

        var response = await controller.DetachCourtSyncCase(item.Id, new()
        {
            ExpectedCaseUrl = $"  {before.CourtUrl} ",
            InstanceId = instance.Id,
            InstanceType = instance.Instance,
            ExpectedInstanceUrl = $" {instance.CourtUrl}  "
        }, default);
        var dto = Assert.IsType<CasesV2Controller.ClientCaseCourtSyncDetachResultDto>(Assert.IsType<OkObjectResult>(response.Result).Value);
        Assert.Equal(item.Id, dto.CaseId);
        Assert.Equal(instance.Id, dto.InstanceId);
        Assert.True(dto.CaseDetached);
        Assert.True(dto.InstanceDetached);
        Assert.False(dto.MonitoringEnabled);

        var after = await db.ClientCases.AsNoTracking().SingleAsync();
        Assert.Equal(ClientCaseStatus.Closed, after.Status);
        Assert.Empty(after.CourtUrl);
        Assert.False(after.CourtSyncMonitoringEnabled);
        Assert.NotNull(before.CourtSyncLastSuccessAt);
        Assert.Null(after.CourtSyncLastAttemptAt);
        Assert.Null(after.CourtSyncLastSuccessAt);
        Assert.Equal((before.CourtName, before.CourtCaseNumber, before.JudicialUid, before.JudgeName, before.CourtClaimAmount),
            (after.CourtName, after.CourtCaseNumber, after.JudicialUid, after.JudgeName, after.CourtClaimAmount));
        Assert.Equal((before.NextHearingAt, before.CourtDecisionAt, before.AppealDeadlineAt),
            (after.NextHearingAt, after.CourtDecisionAt, after.AppealDeadlineAt));
        Assert.Contains(before.EventHistory, after.EventHistory);
        var remaining = await db.ClientCaseCourtInstances.AsNoTracking().SingleAsync();
        Assert.Empty(remaining.CourtUrl);
        Assert.Equal((instance.Id, instance.CourtName, instance.CourtCaseNumber, instance.JudicialUid),
            (remaining.Id, remaining.CourtName, remaining.CourtCaseNumber, remaining.JudicialUid));
        Assert.Equal(user.Id, remaining.UpdatedByUserId);
        var journal = await controller.GetCourtSyncLogs(item.Id, default);
        var logs = Assert.IsAssignableFrom<IReadOnlyList<CasesV2Controller.ClientCaseCourtSyncLogDto>>(Assert.IsType<OkObjectResult>(journal.Result).Value);
        Assert.Contains(logs, entry => entry.ActorName == user.FullName && entry.Message.Contains("откреп", StringComparison.OrdinalIgnoreCase));

        var check = await controller.RunCourtSync(item.Id, null, default);
        var run = Assert.IsType<CasesV2Controller.ClientCaseCourtSyncRunDto>(Assert.IsType<OkObjectResult>(check.Result).Value);
        Assert.False(run.SyncedFromExternalSource);
        Assert.Equal(1, provider.Calls);
        Assert.Equal(records, await CourtDetachRecordsAsync(db));
        Assert.True(storage.Exists(document.StoragePath));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task DetachCourtSyncCase_CaseOnlyNeverCreatesOrClearsAnInstance(bool storedInstance)
    {
        await using var db = await CreateContextAsync();
        var (user, item) = await SeedCourtSearchAsync(db);
        if (storedInstance)
        {
            db.ClientCaseCourtInstances.Add(new ClientCaseCourtInstance { ClientCaseId = item.Id, CourtUrl = item.CourtUrl });
            await db.SaveChangesAsync();
        }
        var originalUrl = item.CourtUrl;
        var response = await CreateController(db, user).DetachCourtSyncCase(item.Id, new() { ExpectedCaseUrl = originalUrl }, default);
        var dto = Assert.IsType<CasesV2Controller.ClientCaseCourtSyncDetachResultDto>(Assert.IsType<OkObjectResult>(response.Result).Value);
        Assert.True(dto.CaseDetached);
        Assert.False(dto.InstanceDetached);
        Assert.False(dto.MonitoringEnabled);
        var json = JsonSerializer.SerializeToElement(dto, new JsonSerializerOptions(JsonSerializerDefaults.Web)
        {
            DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull
        });
        Assert.Equal(JsonValueKind.Null, json.GetProperty("instanceId").ValueKind);
        var saved = await db.ClientCases.AsNoTracking().SingleAsync();
        Assert.Empty(saved.CourtUrl);
        Assert.False(saved.CourtSyncMonitoringEnabled);
        var instances = await db.ClientCaseCourtInstances.AsNoTracking().ToListAsync();
        if (storedInstance) Assert.Equal(originalUrl, Assert.Single(instances).CourtUrl);
        else Assert.Empty(instances);
    }

    [Theory]
    [InlineData("https://court.test/card?id=caseA", true)]
    [InlineData("https://court.test/appeal", false)]
    [InlineData("", true)]
    public async Task DetachCourtSyncCase_InstanceOnlyPreservesOtherSourceAndMonitoring(string caseUrl, bool monitoring)
    {
        await using var db = await CreateContextAsync();
        var (user, item, instance) = await SeedCourtDetachAsync(db);
        item.CourtUrl = caseUrl;
        item.CourtSyncMonitoringEnabled = monitoring;
        item.CourtSyncFailureStartedAt = DateTime.UnixEpoch;
        item.CourtSyncLastError = "Сбой другого источника";
        var appeal = new ClientCaseCourtInstance { ClientCaseId = item.Id, Instance = "appeal", CourtUrl = caseUrl };
        db.ClientCaseCourtInstances.Add(appeal);
        await db.SaveChangesAsync();

        var response = await CreateController(db, user).DetachCourtSyncCase(item.Id, new()
        {
            ExpectedCaseUrl = caseUrl,
            InstanceId = instance.Id,
            InstanceType = "first",
            ExpectedInstanceUrl = CourtDetachUrl
        }, default);
        var dto = Assert.IsType<CasesV2Controller.ClientCaseCourtSyncDetachResultDto>(Assert.IsType<OkObjectResult>(response.Result).Value);
        Assert.False(dto.CaseDetached);
        Assert.True(dto.InstanceDetached);
        Assert.Equal(monitoring, dto.MonitoringEnabled);
        var saved = await db.ClientCases.AsNoTracking().SingleAsync();
        Assert.Equal(caseUrl, saved.CourtUrl);
        Assert.Equal(monitoring, saved.CourtSyncMonitoringEnabled);
        Assert.Equal(DateTime.UnixEpoch, saved.CourtSyncFailureStartedAt);
        Assert.Equal("Сбой другого источника", saved.CourtSyncLastError);
        Assert.Empty((await db.ClientCaseCourtInstances.AsNoTracking().SingleAsync(row => row.Id == instance.Id)).CourtUrl);
        Assert.Equal(caseUrl, (await db.ClientCaseCourtInstances.AsNoTracking().SingleAsync(row => row.Id == appeal.Id)).CourtUrl);
    }

    [Theory]
    [InlineData(null, 1, "first", CourtDetachUrl)]
    [InlineData("", null, null, null)]
    [InlineData(CourtDetachUrl, null, "first", CourtDetachUrl)]
    [InlineData(CourtDetachUrl, 0, "first", CourtDetachUrl)]
    [InlineData(CourtDetachUrl, 1, null, CourtDetachUrl)]
    [InlineData(CourtDetachUrl, 1, "unknown", CourtDetachUrl)]
    [InlineData(CourtDetachUrl, 1, "first", null)]
    [InlineData(CourtDetachUrl, 1, "first", " ")]
    public async Task DetachCourtSyncCase_InvalidTargetCannotFallBackToCaseOrFirstInstance(
        string? caseUrl, int? instanceId, string? instanceType, string? instanceUrl)
    {
        await using var db = await CreateContextAsync();
        var (user, item, _) = await SeedCourtDetachAsync(db);
        var before = await CourtBindingStateAsync(db);
        var response = await CreateController(db, user).DetachCourtSyncCase(item.Id, new()
        {
            ExpectedCaseUrl = caseUrl,
            InstanceId = instanceId,
            InstanceType = instanceType,
            ExpectedInstanceUrl = instanceUrl
        }, default);
        Assert.IsType<BadRequestObjectResult>(response.Result);
        Assert.Equal(before, await CourtBindingStateAsync(db));
        Assert.True((await db.ClientCases.AsNoTracking().SingleAsync()).CourtSyncMonitoringEnabled);
    }

    [Theory]
    [InlineData("case")]
    [InlineData("instance")]
    [InlineData("foreign")]
    [InlineData("wrong-key")]
    public async Task DetachCourtSyncCase_StaleOrForeignTargetConflictsWithoutPartialChanges(string mode)
    {
        await using var db = await CreateContextAsync();
        var (user, item, instance) = await SeedCourtDetachAsync(db);
        var foreign = new ClientCaseCourtInstance
        {
            ClientCase = new ClientCase { ClientId = item.ClientId, Title = "Другое дело" },
            CourtUrl = CourtDetachUrl
        };
        db.ClientCaseCourtInstances.Add(foreign);
        await db.SaveChangesAsync();
        var before = await CourtBindingStateAsync(db);
        var response = await CreateController(db, user).DetachCourtSyncCase(item.Id, new()
        {
            ExpectedCaseUrl = mode == "case" ? CourtDetachUrl.ToLowerInvariant() : CourtDetachUrl,
            InstanceId = mode == "foreign" ? foreign.Id : instance.Id,
            InstanceType = mode == "wrong-key" ? "appeal" : "first",
            ExpectedInstanceUrl = mode == "instance" ? CourtDetachUrl.ToLowerInvariant() : CourtDetachUrl
        }, default);
        Assert.IsType<ConflictObjectResult>(response.Result);
        Assert.Equal(before, await CourtBindingStateAsync(db));
        Assert.True(await db.ClientCases.AllAsync(row => row.CourtSyncMonitoringEnabled));
    }

    [Theory]
    [InlineData("inactive", typeof(UnauthorizedResult))]
    [InlineData("unapproved", typeof(UnauthorizedResult))]
    [InlineData("session", typeof(UnauthorizedResult))]
    [InlineData("permission", typeof(ForbidResult))]
    [InlineData("view", typeof(ForbidResult))]
    [InlineData("hidden", typeof(NotFoundResult))]
    [InlineData("owner", typeof(NotFoundResult))]
    public async Task DetachCourtSyncCase_RechecksCurrentActorEditPermissionAndVisibility(string mode, Type denial)
    {
        await using var db = await CreateContextAsync();
        var (user, item, instance) = await SeedCourtDetachAsync(db);
        var controller = CreateController(db, user);
        await ChangeCourtSearchAccessAsync(db, user, item.Id, mode);
        var before = await CourtBindingStateAsync(db);
        var response = await controller.DetachCourtSyncCase(item.Id, CourtDetachTarget(instance.Id), default);
        Assert.IsType(denial, response.Result);
        Assert.Equal(before, await CourtBindingStateAsync(db));
        Assert.True((await db.ClientCases.AsNoTracking().SingleAsync()).CourtSyncMonitoringEnabled);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task DetachCourtSyncCase_RejectsLateProviderResultAfterDetach(bool failure)
    {
        await using var db = await CreateContextAsync();
        var (user, item, instance) = await SeedCourtDetachAsync(db);
        string? detached = null;
        var provider = new CourtBindingProvider(async () =>
        {
            var response = await CreateController(db, user).DetachCourtSyncCase(item.Id, CourtDetachTarget(instance.Id), default);
            Assert.IsType<OkObjectResult>(response.Result);
            detached = await CourtBindingStateAsync(db);
        }, failure);
        var storage = new CourtCoreStorage();
        var controller = CourtCoreController(db, user, provider, storage, NewCourtBindingNotifications(db), new CourtCoreRealtime(db));
        var check = await controller.RunCourtSync(item.Id, null, default);
        Assert.IsType<ConflictObjectResult>(check.Result);
        Assert.Equal(1, provider.Calls);
        Assert.Equal(0, storage.Saves);
        Assert.Equal(detached, await CourtBindingStateAsync(db));
        Assert.False((await db.ClientCases.AsNoTracking().SingleAsync()).CourtSyncMonitoringEnabled);
    }

    [Fact]
    public async Task DetachCourtSyncCase_StaleEditorAndDirectoryCannotRestoreDetachedUrl()
    {
        await using var db = await CreateContextAsync();
        var (user, item, instance) = await SeedCourtDetachAsync(db);
        instance.Court = new ClientCaseCourt { Name = "Исходный суд", Url = "https://court.test/directory" };
        await db.SaveChangesAsync();
        var controller = CreateController(db, user);
        var response = await controller.DetachCourtSyncCase(item.Id, CourtDetachTarget(instance.Id), default);
        Assert.IsType<OkObjectResult>(response.Result);
        var detached = await CourtBindingStateAsync(db);
        var stale = await controller.UpsertCourtInstance(item.Id, "first", new()
        {
            CourtId = instance.CourtId,
            ExpectedInstanceId = instance.Id,
            ExpectedCourtUrl = CourtDetachUrl,
            CourtUrl = CourtDetachUrl,
            Notes = "Устаревшая правка"
        }, default);
        Assert.IsType<ConflictObjectResult>(stale.Result);
        Assert.Equal(detached, await CourtBindingStateAsync(db));

        var legacy = await controller.UpsertCourtInstance(item.Id, "first", new()
        {
            CourtId = instance.CourtId,
            CourtUrl = CourtDetachUrl
        }, default);
        Assert.IsType<ConflictObjectResult>(legacy.Result);
        Assert.Equal(detached, await CourtBindingStateAsync(db));

        var current = await controller.UpsertCourtInstance(item.Id, "first", new()
        {
            CourtId = instance.CourtId,
            ExpectedInstanceId = instance.Id,
            ExpectedCourtUrl = "",
            CourtUrl = "",
            Notes = "Только заметка"
        }, default);
        Assert.IsType<OkObjectResult>(current.Result);
        var saved = await db.ClientCaseCourtInstances.AsNoTracking().SingleAsync();
        Assert.Equal("Только заметка", saved.Notes);
        Assert.Equal((await db.ClientCaseCourts.AsNoTracking().SingleAsync()).Id, saved.CourtId);
        Assert.Empty(saved.CourtUrl);
        var savedCase = await db.ClientCases.AsNoTracking().SingleAsync();
        Assert.Empty(savedCase.CourtUrl);
        Assert.False(savedCase.CourtSyncMonitoringEnabled);
    }

    private static async Task<(User, ClientCase, ClientCaseCourtInstance)> SeedCourtDetachAsync(PaymentContext db)
    {
        var (user, item) = await SeedCourtSearchAsync(db);
        item.CourtUrl = CourtDetachUrl;
        var instance = new ClientCaseCourtInstance { ClientCaseId = item.Id, CourtUrl = CourtDetachUrl, Notes = "Исходная заметка" };
        db.ClientCaseCourtInstances.Add(instance);
        await db.SaveChangesAsync();
        return (user, item, instance);
    }

    private static CasesV2Controller.ClientCaseCourtSyncDetachRequest CourtDetachTarget(int instanceId) => new()
    {
        ExpectedCaseUrl = CourtDetachUrl,
        InstanceId = instanceId,
        InstanceType = "first",
        ExpectedInstanceUrl = CourtDetachUrl
    };

    private static async Task<string> CourtDetachRecordsAsync(PaymentContext db) => JsonSerializer.Serialize(new
    {
        Complaints = await db.ClientCaseCourtComplaints.AsNoTracking().Select(row => new { row.Id, row.CourtInstanceId, row.ClientCaseDocumentId, row.Title, row.IsArchived }).ToArrayAsync(),
        Documents = await db.ClientCaseDocuments.AsNoTracking().Select(row => new { row.Id, row.DocumentKey, row.SourceUrl, row.StoragePath }).ToArrayAsync(),
        Events = await db.ClientCaseCourtEvents.AsNoTracking().OrderBy(row => row.Id).Select(row => new { row.Id, row.SourceUrl, row.Title, row.ScheduledAt }).ToArrayAsync(),
        EventHistory = await db.ClientCaseCourtEventHistory.AsNoTracking().OrderBy(row => row.Id).Select(row => new { row.Id, row.ClientCaseCourtEventId, row.Summary }).ToArrayAsync(),
        Parties = await db.ClientCaseCourtParties.AsNoTracking().OrderBy(row => row.Id).Select(row => new { row.Id, row.SourceUrl, row.DisplayName }).ToArrayAsync(),
        Deadlines = await db.ClientCaseProceduralDeadlines.AsNoTracking().OrderBy(row => row.Id).Select(row => new { row.Id, row.SourceUrl, row.DueAt, row.TaskJournalItemId }).ToArrayAsync(),
        Tasks = await db.TaskJournalItems.AsNoTracking().OrderBy(row => row.Id).Select(row => new { row.Id, row.Title, row.Status }).ToArrayAsync(),
    });
}
