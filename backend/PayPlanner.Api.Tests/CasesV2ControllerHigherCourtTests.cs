using System.Net;
using System.Security.Claims;
using System.Text;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using PayPlanner.Api.Controllers.V2;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Cases;
using PayPlanner.Api.Services.LegalIntegrations;
using PayPlanner.Api.Services.Notifications;
using Xunit;

namespace PayPlanner.Api.Tests;

public partial class CasesV2ControllerTests
{
    private const string HigherUid = "54RS0001-01-2026-000001-01";
    private const string HigherSource = "https://district.example.sudrf.ru/modules.php?name=sud_delo&name_op=case&case_id=10";
    private const string HigherTarget = "https://region.example.sudrf.ru/modules.php?name=sud_delo&name_op=case&case_id=20";

    private static string HigherHtml(string number, string rows = "", string uid = HigherUid) => $"""
        <title>Синтетический суд</title><table class="cont1">
        <tr><th>Номер дела</th><td>{number}</td></tr>
        <tr><th>Уникальный идентификатор дела</th><td>{uid}</td></tr></table>
        <div id="cont12"><h2>Обжалование</h2><table>{rows}</table></div>
        """;

    private static string ComplaintRows(string href = HigherTarget, string complaint = "Апелляционная жалоба") => $"""
        <tr><th>Вид жалобы</th><th>Дата поступления</th><th>Вышестоящий суд</th></tr>
        <tr><td>{complaint}</td><td>01.12.2026</td><td><a href="{href}">Областной суд</a></td></tr>
        """;

    private static string LinkedHearing(string number = "33-12/2026") => HigherHtml(number, """
        <tr><th>Наименование события</th><th>Дата события</th><th>Время</th></tr>
        <tr><td>Судебное заседание</td><td>01.12.2099</td><td>11:00</td></tr>
        """);

    [Theory]
    [InlineData("2-12/2026", "Апелляционная жалоба", "appeal")]
    [InlineData("33а-55/2026", "Кассационная жалоба", "cassation")]
    public void HigherCourt_RecognizesDatedComplaintUnderAnotherTab(string number, string complaint, string expected)
    {
        var data = SudrfCourtSyncService.ParseCaseHtml(HigherHtml(number, ComplaintRows(complaint: complaint)), new Uri(HigherSource));
        Assert.True(data.HasExplicitUid);
        Assert.NotNull(data.HigherCourt);
        Assert.Equal(expected, data.HigherCourt.Instance);
        Assert.Equal(HigherTarget, Assert.Single(data.HigherCourt.Links));
        Assert.Empty(data.MovementEvents);
        Assert.Empty(data.CourtActs);
        Assert.Null(data.NextHearingAt);
    }

    [Theory]
    [InlineData("Срок подачи апелляционной жалобы")]
    [InlineData("Жалоба не поступила")]
    [InlineData("Не направлено в вышестоящую инстанцию")]
    [InlineData("Возвращено из вышестоящей инстанции")]
    public void HigherCourt_UnconfirmedComplaintIsNotATransfer(string complaint)
    {
        var data = SudrfCourtSyncService.ParseCaseHtml(HigherHtml("2-11/2026", ComplaintRows(complaint: complaint)), new Uri(HigherSource));
        Assert.Null(data.HigherCourt);
    }

    [Theory]
    [InlineData("https://evil.test/modules.php?name=sud_delo&name_op=case&case_id=2")]
    [InlineData("https://example.sudrf.ru.evil.test/modules.php?name=sud_delo&name_op=case&case_id=2")]
    [InlineData("https://name@example.sudrf.ru/modules.php?name=sud_delo&name_op=case&case_id=2")]
    [InlineData("https://example.sudrf.ru:8443/modules.php?name=sud_delo&name_op=case&case_id=2")]
    [InlineData("http://example.sudrf.ru/modules.php?name=sud_delo&name_op=case&case_id=2")]
    [InlineData("https://example.sudrf.ru/modules.php?name=sud_delo&name_op=case&case_id=2&name_op=other")]
    public void HigherCourt_DisallowsUnsafeLinks(string link)
    {
        var data = SudrfCourtSyncService.ParseCaseHtml(HigherHtml("2-11/2026", ComplaintRows(link)), new Uri(HigherSource));
        Assert.Empty(data.HigherCourt!.Links);
        Assert.False(SudrfCourtSyncService.CanSyncRelated(HigherSource, HigherUid, "appeal", link, HigherUid, "33-12/2026"));
    }

    [Theory]
    [InlineData("/modules.php?name=sud_delo&name_op=case&case_id=21", true)]
    [InlineData("https://region.example.sudrf.ru/modules.php?name=sud_delo&name_op=case&case_id=21", true)]
    [InlineData("https://other.example.sudrf.ru/modules.php?name=sud_delo&name_op=case&case_id=21", false)]
    [InlineData("https://region.example.sudrf.ru.evil.test/", false)]
    [InlineData("http://region.example.sudrf.ru/", false)]
    [InlineData("https://region.example.sudrf.ru:8443/", false)]
    [InlineData("https://user@region.example.sudrf.ru/", false)]
    public async Task HigherCourt_RedirectsStayAtApprovedHttpsCourt(string location, bool allowed)
    {
        var handler = new HigherRedirectHandler(location);
        using var http = new HttpClient(handler);
        var service = new SudrfCourtSyncService(http, NullLogger<SudrfCourtSyncService>.Instance);
        if (allowed)
            Assert.Single(await service.FindHigherCourtAsync(HigherTarget, HigherUid, "appeal", default));
        else
            await Assert.ThrowsAsync<SudrfCourtSyncException>(() => service.FindHigherCourtAsync(HigherTarget, HigherUid, "appeal", default));
        Assert.Equal(allowed ? 2 : 1, handler.CallCount);
    }

    [Theory]
    [InlineData("88-123/2026", true)]
    [InlineData("88а-123/2026", true)]
    [InlineData("33-123/2026", false)]
    [InlineData("2-123/2026", false)]
    [InlineData("Другое дело", false)]
    public async Task HigherCourt_CassationRequiresIndependentCaseNumberAndUid(string number, bool accepted)
    {
        using var http = new HttpClient(new HigherCourtHandler(_ => Task.FromResult(HigherHtml(number))));
        var service = new SudrfCourtSyncService(http, NullLogger<SudrfCourtSyncService>.Instance);
        var cards = await service.FindHigherCourtAsync(HigherTarget, HigherUid, "cassation", default);
        if (accepted) Assert.Equal("cassation", Assert.Single(cards).Instance);
        else Assert.Empty(cards);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task HigherCourt_BackgroundFailureNotifiesVisibleResponsibleOncePerInstance(bool readError)
    {
        await using var db = await CreateContextAsync();
        var (user, item) = await SeedHigherCourtAsync(db);
        var restricted = await CreateUserAsync(db, "restricted@synthetic.local", "Нет доступа к делам");
        await ChangeCourtSearchAccessAsync(db, restricted, item.Id, "view");
        user.Role!.Name = "admin";
        item.Client!.ResponsibleUserId = restricted.Id;
        item.CourtSyncLastAttemptAt = item.CourtSyncLastSuccessAt = new DateTime(2026, 5, 1, 10, 0, 0);
        await SeedLinkedChecksAsync(db, item.Id);
        var reader = new HigherCourtHandler(_ =>
        {
            Assert.Null(db.Database.CurrentTransaction);
            if (readError) throw new HttpRequestException("synthetic-provider-details");
            return Task.FromResult(HigherHtml("2-999/2026"));
        });
        using var http = new HttpClient(reader);
        var controller = HigherController(db, user, http, CreateNotificationService(db));
        controller.HttpContext.User = new ClaimsPrincipal(new ClaimsIdentity(controller.User.Claims, "CourtSyncScheduler"));
        foreach (var instance in new[] { "appeal", "cassation", "cassation" })
        {
            var result = await controller.RunCourtSync(item.Id, new() { Instance = instance }, default);
            Assert.IsType<ConflictObjectResult>(result.Result);
        }

        var notices = await db.UserNotifications.AsNoTracking().ToListAsync();
        Assert.Equal(2, notices.Count);
        Assert.All(notices, notice =>
        {
            Assert.Equal(UserNotificationTypes.CourtSyncFailed, notice.Type);
            Assert.Equal(user.Id, notice.RecipientUserId);
            Assert.Equal(item.Id, notice.ObjectId);
            Assert.DoesNotContain(item.CourtCaseNumber, notice.BodyPreview);
            Assert.DoesNotContain(item.CourtName, notice.BodyPreview);
            Assert.DoesNotContain("synthetic-provider-details", notice.BodyPreview);
            Assert.Contains(readError ? "Не удалось прочитать" : "Суд не подтвердил", notice.BodyPreview);
        });
        Assert.Contains(notices, row => row.BodyPreview.Contains("Апелляция") && row.BodyPreview.Contains("33-12/2026"));
        Assert.Contains(notices, row => row.BodyPreview.Contains("Кассация") && row.BodyPreview.Contains("88-123/2026"));
        var response = Assert.IsType<OkObjectResult>((await controller.GetCourtSyncLogs(item.Id, default)).Result);
        var logs = Assert.IsAssignableFrom<IReadOnlyList<CasesV2Controller.ClientCaseCourtSyncLogDto>>(response.Value);
        Assert.Contains(logs, row => row.Status == "external-sync-error" && row.Message.Contains("Кассация"));
        Assert.Contains(logs, row => row.Status == "external-sync-error" && row.Message.Contains("Апелляция"));
        var saved = await db.ClientCases.AsNoTracking().SingleAsync();
        Assert.Equal(HigherSource, saved.CourtUrl);
        Assert.Equal("2-11/2026", saved.CourtCaseNumber);
        Assert.Equal("Исходный суд", saved.CourtName);
        Assert.Equal(item.CourtSyncLastAttemptAt, saved.CourtSyncLastAttemptAt);
        Assert.Equal(item.CourtSyncLastSuccessAt, saved.CourtSyncLastSuccessAt);
        Assert.Null(saved.CourtSyncFailureStartedAt);
        Assert.Empty(saved.CourtSyncLastError);
        Assert.Empty(await db.ClientCaseCourtEvents.ToListAsync());
    }

    [Theory]
    [InlineData("manual")]
    [InlineData("revoked")]
    [InlineData("changed")]
    [InlineData("disabled")]
    [InlineData("monitoring-off")]
    public async Task HigherCourt_ManualOrStaleChecksDoNotCreateBackgroundFailures(string scenario)
    {
        await using var db = await CreateContextAsync();
        var (user, item) = await SeedHigherCourtAsync(db);
        await SeedLinkedChecksAsync(db, item.Id);
        var reader = new HigherCourtHandler(async _ =>
        {
            Assert.Null(db.Database.CurrentTransaction);
            if (scenario == "revoked") await ChangeCourtSearchAccessAsync(db, user, item.Id, "permission");
            if (scenario == "changed")
                await db.ClientCaseCourtInstances.Where(row => row.Instance == "cassation")
                    .ExecuteUpdateAsync(set => set.SetProperty(row => row.CourtCaseNumber, "88-124/2026"));
            if (scenario == "disabled")
                await db.SystemSettings.Where(row => row.Key == CourtTaskSettings.Key)
                    .ExecuteUpdateAsync(set => set.SetProperty(row => row.Value, new CourtTaskSettings().Serialize()));
            if (scenario == "monitoring-off")
                await db.ClientCases.Where(row => row.Id == item.Id)
                    .ExecuteUpdateAsync(set => set.SetProperty(row => row.CourtSyncMonitoringEnabled, false));
            return HigherHtml("2-999/2026");
        });
        using var http = new HttpClient(reader);
        var controller = HigherController(db, user, http, CreateNotificationService(db));
        if (scenario != "manual")
            controller.HttpContext.User = new ClaimsPrincipal(new ClaimsIdentity(controller.User.Claims, "CourtSyncScheduler"));
        var result = await controller.RunCourtSync(item.Id, new() { Instance = "cassation" }, default);
        if (scenario == "revoked") Assert.IsType<ForbidResult>(result.Result);
        else Assert.IsType<ConflictObjectResult>(result.Result);
        Assert.Single(reader.Calls);
        Assert.Empty(await db.UserNotifications.ToListAsync());
        Assert.Empty((await db.ClientCases.AsNoTracking().SingleAsync()).EventHistory);
    }

    private static async Task SeedLinkedChecksAsync(PaymentContext db, int caseId)
    {
        db.Add(new SystemSetting { Key = CourtTaskSettings.Key, Value = new CourtTaskSettings { SyncLinkedInstances = true }.Serialize() });
        db.ClientCaseCourtInstances.AddRange(
            new ClientCaseCourtInstance
            {
                ClientCaseId = caseId,
                Instance = "appeal",
                CourtName = "Областной суд",
                CourtCaseNumber = "33-12/2026",
                CourtUrl = HigherTarget,
                JudicialUid = HigherUid,
            },
            new ClientCaseCourtInstance
            {
                ClientCaseId = caseId,
                Instance = "cassation",
                CourtName = "Кассационный суд",
                CourtCaseNumber = "88-123/2026",
                CourtUrl = HigherTarget.Replace("case_id=20", "case_id=30"),
                JudicialUid = HigherUid,
            });
        await db.SaveChangesAsync();
    }

    [Theory]
    [InlineData("no-uid")]
    [InlineData("other-uid")]
    [InlineData("wrong-number")]
    [InlineData("lower-number")]
    [InlineData("unavailable")]
    [InlineData("stale-source")]
    [InlineData("revoked")]
    [InlineData("existing")]
    [InlineData("unconfirmed")]
    public async Task HigherCourt_ConfirmationRejectsStaleOrUnprovenLink(string scenario)
    {
        await using var db = await CreateContextAsync();
        var (user, item) = await SeedHigherCourtAsync(db);
        var reader = new HigherCourtHandler(async _ =>
        {
            Assert.Null(db.Database.CurrentTransaction);
            if (scenario == "stale-source")
                await db.ClientCases.Where(row => row.Id == item.Id).ExecuteUpdateAsync(set => set.SetProperty(row => row.CourtUrl, "changed"));
            if (scenario == "revoked")
                await db.Users.Where(row => row.Id == user.Id).ExecuteUpdateAsync(set => set.SetProperty(row => row.IsApproved, false));
            return scenario switch
            {
                "no-uid" => HigherHtml("33-12/2026", uid: "") + $"<a href='?judicial_uid={HigherUid}'>УИД</a>",
                "other-uid" => HigherHtml("33-12/2026", uid: "54RS0001-01-2026-000001-02"),
                "wrong-number" => LinkedHearing("33-13/2026"),
                "lower-number" => HigherHtml("33-12/2026", "<tr><td>Номер дела в первой инстанции</td><td>2-99/2026</td></tr>"),
                "unavailable" => throw new HttpRequestException("unavailable"),
                _ => LinkedHearing(),
            };
        });
        if (scenario == "existing")
        {
            db.ClientCaseCourtInstances.Add(new ClientCaseCourtInstance { ClientCaseId = item.Id, Instance = "appeal", CourtUrl = "manual" });
            await db.SaveChangesAsync();
        }
        using var http = new HttpClient(reader);
        var bind = HigherBind();
        bind.ConfirmDifferences = scenario != "unconfirmed";
        var result = await HigherController(db, user, http).BindCourtSyncCase(item.Id, bind, default);
        if (scenario == "revoked") Assert.IsType<UnauthorizedResult>(result.Result);
        else Assert.IsType<ConflictObjectResult>(result.Result);
        Assert.Equal(scenario is "unconfirmed" or "existing" ? 0 : 1, reader.Calls.Count);
        Assert.Empty(await db.ClientCaseCourtEvents.ToListAsync());
        Assert.Empty(await db.ClientCaseCourtInstances.Where(row => row.CourtUrl != "manual").ToListAsync());
        await AssertCourtSearchDidNotWriteAsync(db);
    }

    [Theory]
    [InlineData(true, false)]
    [InlineData(false, false)]
    [InlineData(true, true)]
    public async Task HigherCourt_SavedFirstCardShowsVerifiedPreviewOnlyWhenEnabled(bool enabled, bool useDirectory)
    {
        await using var db = await CreateContextAsync();
        var (user, item) = await SeedHigherCourtAsync(db);
        db.SystemSettings.Add(new SystemSetting
        {
            Key = CourtTaskSettings.Key,
            Value = new CourtTaskSettings { SuggestHigherCourt = enabled }.Serialize()
        });
        if (useDirectory)
            db.ClientCaseCourts.Add(new ClientCaseCourt { Name = "Областной суд", Instance = "appeal", Url = "https://region.example.sudrf.ru/" });
        await db.SaveChangesAsync();
        var reader = new HigherCourtHandler(uri =>
        {
            Assert.Null(db.Database.CurrentTransaction);
            if (uri.AbsoluteUri == HigherSource) return Task.FromResult(HigherHtml("2-11/2026", ComplaintRows(useDirectory ? "" : HigherTarget)));
            if (uri.AbsoluteUri == HigherTarget) return Task.FromResult(LinkedHearing());
            Assert.Contains("name_op=r_juid", uri.Query);
            Assert.Contains(HigherUid, uri.Query);
            Assert.Equal("region.example.sudrf.ru", uri.IdnHost);
            return Task.FromResult($"<tr><td><a href='{HigherTarget}'>{HigherUid}</a></td></tr>");
        });
        using var http = new HttpClient(reader);
        var result = await HigherController(db, user, http).SearchCourtSyncCases(item.Id,
            new() { SourceUrl = HigherSource, JudicialUid = HigherUid, Instance = "first" }, default);
        var previews = Assert.IsAssignableFrom<IReadOnlyList<CasesV2Controller.ClientCaseCourtSyncSearchResultDto>>(
            Assert.IsType<OkObjectResult>(result.Result).Value);
        Assert.Equal(enabled ? 2 : 1, previews.Count);
        Assert.Equal(enabled ? useDirectory ? 3 : 2 : 1, reader.Calls.Count);
        if (enabled)
        {
            Assert.Equal("appeal", previews[1].Instance);
            Assert.Equal(HigherSource, previews[1].RelatedSourceUrl);
            Assert.Equal(HigherTarget, previews[1].SourceUrl);
            Assert.All(previews[1].Differences, field => Assert.Equal("fill", field.Kind));
        }
        Assert.Empty(await db.ClientCaseCourtInstances.ToListAsync());
        await AssertCourtSearchDidNotWriteAsync(db);
    }

    [Fact]
    public async Task HigherCourt_ConfirmAndRecheckPreservePrimaryAndDoNotDuplicateHearings()
    {
        await using var db = await CreateContextAsync();
        var (user, item) = await SeedHigherCourtAsync(db);
        var calls = 0;
        var reader = new HigherCourtHandler(uri =>
        {
            Assert.Null(db.Database.CurrentTransaction);
            Assert.Equal(HigherTarget, uri.AbsoluteUri);
            return Task.FromResult(++calls == 3 ? HigherHtml("33-12/2026") : LinkedHearing());
        });
        using var http = new HttpClient(reader);
        var controller = HigherController(db, user, http);
        var binding = await controller.BindCourtSyncCase(item.Id, HigherBind(), default);
        var dto = Assert.IsType<CasesV2Controller.ClientCaseCourtSyncBindingDto>(Assert.IsType<OkObjectResult>(binding.Result).Value);
        Assert.Equal("appeal", dto.CourtInstance.Instance);
        Assert.Equal(HigherTarget, dto.CourtInstance.CourtUrl);
        Assert.Equal(HigherSource, dto.CourtUrl);
        Assert.Equal(1, dto.CreatedCourtEvents);
        var ordinaryBind = HigherBind();
        ordinaryBind.RelatedSourceUrl = null;
        Assert.IsType<ConflictObjectResult>((await controller.BindCourtSyncCase(item.Id, ordinaryBind, default)).Result);
        Assert.Single(reader.Calls);
        var taskCount = await db.TaskJournalItems.CountAsync();
        Assert.True(taskCount > 0);
        for (var i = 0; i < 2; i++)
        {
            var run = await controller.RunCourtSync(item.Id, new() { Instance = "appeal" }, default);
            Assert.IsType<OkObjectResult>(run.Result);
        }
        Assert.Equal(taskCount, await db.TaskJournalItems.CountAsync());
        var hearing = Assert.Single(await db.ClientCaseCourtEvents.AsNoTracking().ToArrayAsync());
        Assert.Equal("appeal", hearing.CourtInstance);
        Assert.Equal("scheduled", hearing.MovementStatus);
        var current = await db.ClientCases.AsNoTracking().SingleAsync();
        Assert.Equal(HigherSource, current.CourtUrl);
        Assert.Equal("2-11/2026", current.CourtCaseNumber);
        Assert.Equal("Первая инстанция", current.Stage);
        Assert.Equal("Исходный судья", current.JudgeName);
        Assert.Null(current.NextHearingAt);
        Assert.Null(current.CourtDecisionAt);
        Assert.Equal(HigherSource, (await db.ClientCaseCourtInstances.AsNoTracking().SingleAsync(row => row.Instance == "first")).CourtUrl);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task HigherCourt_CheckAcceptsConcurrentPrimaryRefreshWithoutRebinding(bool addPrimaryEvent)
    {
        await using var db = await CreateContextAsync();
        var (user, item) = await SeedHigherCourtAsync(db);
        using var initial = new HttpClient(new HigherCourtHandler(_ => Task.FromResult(HigherHtml("33-12/2026"))));
        var binding = await HigherController(db, user, initial).BindCourtSyncCase(item.Id, HigherBind(), default);
        Assert.IsType<OkObjectResult>(binding.Result);
        Assert.False(await db.ClientCaseCourtEvents.AnyAsync());

        var attemptAt = new DateTime(2026, 9, 2, 8, 0, 0, DateTimeKind.Utc);
        var successAt = attemptAt.AddSeconds(5);
        var firstHearingAt = new DateTime(2099, 11, 10, 9, 0, 0, DateTimeKind.Utc);
        var reader = new HigherCourtHandler(async uri =>
        {
            Assert.Equal(HigherTarget, uri.AbsoluteUri);
            Assert.Null(db.Database.CurrentTransaction);
            await using var primary = new CourtSearchContextFactory(db).CreateDbContext();
            var current = await primary.ClientCases.SingleAsync();
            current.CourtSyncLastAttemptAt = attemptAt;
            current.CourtSyncLastSuccessAt = successAt;
            if (addPrimaryEvent)
            {
                primary.ClientCaseCourtEvents.Add(new()
                {
                    ClientCaseId = item.Id,
                    CourtInstance = "first",
                    CourtCaseNumber = current.CourtCaseNumber,
                    Title = "Судебное заседание",
                    ScheduledAt = firstHearingAt,
                    SourceType = "sudrf",
                    SourceUrl = HigherSource,
                    SourceCheckedAt = successAt,
                    ExternalKey = "primary-hearing-during-appeal-check"
                });
            }
            await primary.SaveChangesAsync();
            return LinkedHearing();
        });
        using var http = new HttpClient(reader);
        var run = await HigherController(db, user, http).RunCourtSync(item.Id, new() { Instance = "appeal" }, default);

        Assert.Single(reader.Calls);
        var dto = Assert.IsType<CasesV2Controller.ClientCaseCourtSyncRunDto>(Assert.IsType<OkObjectResult>(run.Result).Value);
        Assert.True(dto.SyncedFromExternalSource);
        Assert.Equal(HigherTarget, dto.CourtUrl);
        Assert.Equal(1, dto.CreatedCourtEvents);
        var saved = await db.ClientCases.AsNoTracking().SingleAsync();
        Assert.Equal(HigherSource, saved.CourtUrl);
        Assert.Equal(HigherUid, saved.JudicialUid);
        Assert.Equal("2-11/2026", saved.CourtCaseNumber);
        Assert.Equal(attemptAt, saved.CourtSyncLastAttemptAt);
        Assert.Equal(successAt, saved.CourtSyncLastSuccessAt);
        var events = await db.ClientCaseCourtEvents.AsNoTracking().ToArrayAsync();
        Assert.Equal(addPrimaryEvent ? 2 : 1, events.Length);
        var appeal = Assert.Single(events, e => e.CourtInstance == "appeal");
        Assert.Equal(HigherTarget, appeal.SourceUrl);
        Assert.Equal("scheduled", appeal.MovementStatus);
        if (addPrimaryEvent)
        {
            var first = Assert.Single(events, e => e.CourtInstance == "first");
            Assert.Equal("primary-hearing-during-appeal-check", first.ExternalKey);
            Assert.Equal(HigherSource, first.SourceUrl);
            Assert.Equal(firstHearingAt, first.ScheduledAt);
            Assert.Equal(successAt, first.SourceCheckedAt);
            Assert.Equal("scheduled", first.MovementStatus);
        }
    }

    [Fact]
    public async Task HigherCourt_StaleCheckConflictsAfterAnotherContextCancelsLinkedHearing()
    {
        await using var db = await CreateContextAsync();
        var (user, item) = await SeedHigherCourtAsync(db);
        using var initial = new HttpClient(new HigherCourtHandler(_ => Task.FromResult(LinkedHearing())));
        var binding = await HigherController(db, user, initial).BindCourtSyncCase(item.Id, HigherBind(), default);
        Assert.IsType<OkObjectResult>(binding.Result);
        var originalBinding = await CourtBindingStateAsync(db);
        var taskIds = await db.TaskJournalItems.Where(row => row.Status == "new").OrderBy(row => row.Id)
            .Select(row => row.Id).ToArrayAsync();
        Assert.NotEmpty(taskIds);

        string? afterCancellation = null;
        var staleReader = new HigherCourtHandler(async uri =>
        {
            Assert.Equal(HigherTarget, uri.AbsoluteUri);
            Assert.Null(db.Database.CurrentTransaction);
            // B commits while A is waiting for its response. No case or instance field changes.
            await using var newer = new CourtSearchContextFactory(db).CreateDbContext();
            var hearing = await newer.ClientCaseCourtEvents.SingleAsync();
            Assert.Equal("appeal", hearing.CourtInstance);
            Assert.Equal(HigherTarget, hearing.SourceUrl);
            Assert.Equal("scheduled", hearing.MovementStatus);
            var checkedAt = (hearing.SourceCheckedAt ?? hearing.CreatedAt).AddSeconds(1);
            hearing.MovementStatus = "cancelled";
            hearing.ResultSummary = "Заседание отменено судом";
            hearing.SourceCheckedAt = hearing.UpdatedAt = checkedAt;
            newer.ClientCaseCourtEventHistory.Add(new()
            {
                ClientCaseId = item.Id,
                ClientCaseCourtEventId = hearing.Id,
                Action = "updated",
                Summary = hearing.ResultSummary,
                OccurredAt = checkedAt,
                ActorUserId = user.Id,
                ActorUserName = user.FullName
            });
            await newer.SaveChangesAsync();
            Assert.True(await ClientCaseDeadlineTaskSyncService.SyncInstanceHearingsAsync(
                newer, item.Id, "appeal", HigherTarget, user.Id, user.FullName, default));
            Assert.Equal(taskIds, await newer.TaskJournalItems.Where(row => row.Status == "cancelled")
                .OrderBy(row => row.Id).Select(row => row.Id).ToArrayAsync());
            Assert.Equal(originalBinding, await CourtBindingStateAsync(newer));
            afterCancellation = await LinkedStateAsync(newer);
            return LinkedHearing();
        });
        using var http = new HttpClient(staleReader);
        var attemptedWrite = false;
        db.SavingChanges += (_, _) => attemptedWrite |= db.ChangeTracker.HasChanges();
        var run = await HigherController(db, user, http).RunCourtSync(item.Id, new() { Instance = "appeal" }, default);

        Assert.Single(staleReader.Calls);
        Assert.NotNull(afterCancellation);
        Assert.IsType<ConflictObjectResult>(run.Result);
        Assert.False(attemptedWrite);
        Assert.Equal(originalBinding, await CourtBindingStateAsync(db));
        Assert.Equal(afterCancellation, await LinkedStateAsync(db));

        static async Task<string> LinkedStateAsync(PaymentContext context) => System.Text.Json.JsonSerializer.Serialize(new
        {
            Events = await context.ClientCaseCourtEvents.AsNoTracking().OrderBy(e => e.Id)
                .Select(e => new { e.Id, e.ExternalKey, e.MovementStatus, e.ResultSummary, e.ScheduledAt, e.UpdatedAt, e.SourceCheckedAt }).ToArrayAsync(),
            History = await context.ClientCaseCourtEventHistory.AsNoTracking().OrderBy(h => h.Id)
                .Select(h => new { h.Id, h.ClientCaseCourtEventId, h.Action, h.Summary, h.OccurredAt, h.ActorUserId }).ToArrayAsync(),
            Tasks = await context.TaskJournalItems.AsNoTracking().OrderBy(t => t.Id)
                .Select(t => new { t.Id, t.Status, t.Result, t.DueAt, t.UpdatedAt, t.StatusTransitionToken }).ToArrayAsync(),
            Comments = await context.TaskJournalComments.AsNoTracking().OrderBy(c => c.Id)
                .Select(c => new { c.Id, c.TaskJournalItemId, c.Text, c.MetadataJson, c.CreatedAt }).ToArrayAsync()
        });
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task HigherCourt_ManualAppealPreservesDraftAndStoredFields(bool saved)
    {
        await using var db = await CreateContextAsync();
        var (user, item) = await SeedHigherCourtAsync(db);
        var first = new ClientCaseCourtInstance
        {
            ClientCaseId = item.Id,
            Instance = "first",
            CourtCaseNumber = item.CourtCaseNumber,
            CourtUrl = HigherSource,
            JudicialUid = HigherUid,
            Notes = "Первая инстанция",
        };
        var appeal = new ClientCaseCourtInstance
        {
            ClientCaseId = item.Id,
            Instance = "appeal",
            Courtroom = "Кабинет 305",
            SecretaryName = "Секретарь суда",
            Notes = "Вход со двора",
        };
        db.ClientCaseCourtInstances.Add(first);
        if (saved) db.ClientCaseCourtInstances.Add(appeal);
        await db.SaveChangesAsync();
        var reader = new HigherCourtHandler(uri =>
        {
            Assert.Equal(HigherTarget, uri.AbsoluteUri);
            return Task.FromResult(LinkedHearing());
        });
        using var http = new HttpClient(reader);
        var controller = HigherController(db, user, http);
        var search = await controller.SearchCourtSyncCases(item.Id,
            new() { Instance = "appeal", JudicialUid = HigherUid, SourceUrl = HigherTarget }, default);
        var preview = Assert.Single(Assert.IsAssignableFrom<IReadOnlyList<CasesV2Controller.ClientCaseCourtSyncSearchResultDto>>(
            Assert.IsType<OkObjectResult>(search.Result).Value));
        Assert.Equal(HigherSource, preview.RelatedSourceUrl);
        var ordinary = HigherBind();
        ordinary.RelatedSourceUrl = null;
        Assert.IsType<ConflictObjectResult>((await controller.BindCourtSyncCase(item.Id, ordinary, default)).Result);

        var request = HigherBind();
        if (saved) request.ExpectedRelatedInstanceId = appeal.Id;
        else request.RelatedDraft = new(appeal.Courtroom, appeal.SecretaryName, appeal.Notes);
        var response = await controller.BindCourtSyncCase(item.Id, request, default);
        var dto = Assert.IsType<CasesV2Controller.ClientCaseCourtSyncBindingDto>(Assert.IsType<OkObjectResult>(response.Result).Value);
        Assert.Equal(appeal.Notes, dto.CourtInstance.Notes);
        Assert.Equal(HigherSource, dto.CourtUrl);
        var rows = await db.ClientCaseCourtInstances.AsNoTracking().ToListAsync();
        Assert.Equal("Первая инстанция", Assert.Single(rows, row => row.Instance == "first").Notes);
        var stored = Assert.Single(rows, row => row.Instance == "appeal");
        if (saved) Assert.Equal(appeal.Id, stored.Id);
        Assert.Equal("Кабинет 305", stored.Courtroom);
        Assert.Equal("Секретарь суда", stored.SecretaryName);
        Assert.Equal("Вход со двора", stored.Notes);
        Assert.Equal(HigherTarget, stored.CourtUrl);
        Assert.Equal(HigherSource, (await db.ClientCases.AsNoTracking().SingleAsync()).CourtUrl);
        Assert.Equal(2, reader.Calls.Count);
    }

    [Fact]
    public async Task HigherCourt_DraftCannotOverwriteStoredDetailsOrBeSilentlyTruncated()
    {
        await using var db = await CreateContextAsync();
        var (user, item) = await SeedHigherCourtAsync(db);
        var reader = new HigherCourtHandler(_ => Task.FromResult(LinkedHearing()));
        using var http = new HttpClient(reader);
        var controller = HigherController(db, user, http);
        var request = HigherBind();
        request.RelatedDraft = new(new string('А', 121), null, null);
        Assert.IsType<BadRequestObjectResult>((await controller.BindCourtSyncCase(item.Id, request, default)).Result);
        var appeal = new ClientCaseCourtInstance { ClientCaseId = item.Id, Instance = "appeal", Notes = "Сохранено коллегой" };
        db.ClientCaseCourtInstances.Add(new ClientCaseCourtInstance
        {
            ClientCaseId = item.Id,
            Instance = "first",
            CourtUrl = HigherSource,
            JudicialUid = HigherUid,
        });
        db.ClientCaseCourtInstances.Add(appeal);
        await db.SaveChangesAsync();
        request.RelatedDraft = new(null, null, "Заменить");
        Assert.IsType<ConflictObjectResult>((await controller.BindCourtSyncCase(item.Id, request, default)).Result);
        request.ExpectedRelatedInstanceId = appeal.Id;
        Assert.IsType<ConflictObjectResult>((await controller.BindCourtSyncCase(item.Id, request, default)).Result);
        var stored = await db.ClientCaseCourtInstances.AsNoTracking().SingleAsync(row => row.Instance == "appeal");
        Assert.Equal("Сохранено коллегой", stored.Notes);
        Assert.Empty(stored.CourtUrl);
        Assert.Empty(reader.Calls);
        await AssertCourtSearchDidNotWriteAsync(db);
    }

    private static CasesV2Controller.ClientCaseCourtSyncBindRequest HigherBind() => new()
    {
        Instance = "appeal",
        ProviderKey = "sudrf",
        SourceType = "sudrf",
        ConfirmDifferences = true,
        RelatedSourceUrl = HigherSource,
        SourceUrl = HigherTarget,
        JudicialUid = HigherUid,
        CourtCaseNumber = "33-12/2026",
        CourtName = "Синтетический суд",
    };

    private static async Task<(User User, ClientCase Item)> SeedHigherCourtAsync(PaymentContext db)
    {
        var (user, item) = await SeedCourtSearchAsync(db);
        item.JudicialUid = HigherUid;
        item.CourtCaseNumber = "2-11/2026";
        item.CourtUrl = HigherSource;
        item.Stage = "Первая инстанция";
        await db.SaveChangesAsync();
        return (user, item);
    }

    private static CasesV2Controller HigherController(PaymentContext db, User user, HttpClient http,
        INotificationService? notificationService = null)
    {
        var controller = CreateController(db, user, sudrfCourtSyncService: new SudrfCourtSyncService(http,
            NullLogger<SudrfCourtSyncService>.Instance,
            new SudrfCourtRequestPolicy(new SudrfCourtRequestPolicyOptions { MinimumRequestIntervalMilliseconds = 0, MaxRetries = 0 })),
            notificationService: notificationService);
        ((ClaimsIdentity)controller.User.Identity!).AddClaim(AuthSessionClaims.CreateTokenVersionClaim(user.AuthTokenVersion));
        return controller;
    }

    private sealed class HigherCourtHandler(Func<Uri, Task<string>> respond) : HttpMessageHandler
    {
        public List<Uri> Calls { get; } = [];
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            Assert.Equal(HttpMethod.Get, request.Method);
            Calls.Add(request.RequestUri!);
            return new(HttpStatusCode.OK) { Content = new StringContent(await respond(request.RequestUri!), Encoding.UTF8, "text/html") };
        }
    }

    private sealed class HigherRedirectHandler(string location) : HttpMessageHandler
    {
        public int CallCount { get; private set; }
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            CallCount++;
            if (CallCount == 1)
                return Task.FromResult(new HttpResponseMessage(HttpStatusCode.Found)
                {
                    Headers = { Location = new Uri(location, UriKind.RelativeOrAbsolute) },
                });
            Assert.Equal("region.example.sudrf.ru", request.RequestUri!.IdnHost);
            return Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = new StringContent(LinkedHearing(), Encoding.UTF8, "text/html"),
            });
        }
    }
}
