using System.Net;
using System.Text;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services.LegalIntegrations;
using Xunit;

namespace PayPlanner.Api.Tests;

public class SudrfCourtSyncServiceTests
{
    [Fact]
    public void ParseCaseHtml_PreviewsOnlyExplicitDatesWithoutTreatingIssuanceAsReceiptOrHearing()
    {
        const string html = """
            <table class="cont1"><tr><td>Номер дела</td><td>2-100/2026</td></tr></table>
            <table class="cont5">
            <tr><th>Событие</th><th>Дата размещения</th><th>Дата</th></tr>
            <tr><td>Регистрация жалобы (представления) в суде</td><td>02.12.2026</td><td>01.12.2026</td></tr>
            <tr><td>Направлено в вышестоящую инстанцию</td><td>05.12.2026</td><td>04.12.2026</td></tr>
            <tr><td>Возвращено из вышестоящей инстанции</td><td>07.12.2026</td><td></td></tr>
            <tr><td>Не направлено в вышестоящую инстанцию</td><td>08.12.2026</td><td>07.12.2026</td></tr>
            </table>
            <table class="cont6">
            <tr><th>Дата выдачи</th><th>Статус</th><th>Номер электронного ИД</th><th>Кому выдан / направлен</th></tr>
            <tr><td>12.12.2026</td><td>Выдан</td><td>test-1</td><td>Получатель</td></tr>
            <tr><td>12.12.2026</td><td>Выдан</td><td>test-1</td><td>Получатель</td></tr>
            <tr><td>13.12.2026</td><td>Аннулирован</td><td>test-2</td><td></td></tr>
            <tr><td></td><td>Выдан</td><td>test-3</td><td>14.12.2026</td></tr>
            </table><table class="cont7">
            <tr><th>Дата выдачи</th><th>Статус</th></tr>
            <tr><td>15.12.2026</td><td>Выдан</td></tr></table>
            """;
        var data = SudrfCourtSyncService.ParseCaseHtml(html, new Uri("https://test--sam.sudrf.ru/"));
        Assert.Equal("first", data.Instance);
        Assert.Null(data.DecisionAt);
        Assert.Null(data.NextHearingAt);
        Assert.Empty(data.CourtActs);
        Assert.DoesNotContain(data.MovementEvents, item => item.Title.Contains("лист", StringComparison.Ordinal));
        Assert.Equal(new[] { 12, 4, 1 }, data.PreviewMilestones.Select(item => item.Date.Day));
        Assert.Equal("Суд выдал исполнительный лист", data.PreviewMilestones[0].Title);
        Assert.Equal("Направлено в вышестоящую инстанцию", data.PreviewMilestones[1].Title);
        Assert.Equal("Зарегистрирована жалоба или представление", data.PreviewMilestones[2].Title);
    }

    [Fact]
    public void ParseCaseHtml_ExtractsCaseCardFieldsAndHearing()
    {
        var data = SudrfCourtSyncService.ParseCaseHtml(
            BuildCourtHtml(),
            new Uri("https://kraevoy--hbr.sudrf.ru/modules.php?name=sud_delo&srv_num=1&name_op=case&case_id=43326936&case_uid=30d46dc6-6d6c-4514-8aa6-591c3bc63a1a&delo_id=42"),
            new DateTime(2026, 5, 1, 0, 0, 0, DateTimeKind.Utc));

        Assert.Equal("Хабаровский краевой суд", data.CourtName);
        Assert.Equal("33а-3390/2026", data.CaseNumber);
        Assert.Equal("appeal", data.Instance);
        Assert.Equal("Казарикова Оксана Витальевна", data.JudgeName);
        Assert.Equal(new DateTime(2026, 4, 16), data.ReceivedAt);
        Assert.Equal(new DateTime(2026, 5, 27, 15, 0, 0), data.NextHearingAt);
        Assert.Equal("зал 12", data.NextHearingPlace);
        Assert.Contains(data.CourtActs, item => item.Title == "Решение суда" && item.ActDate == new DateTime(2026, 6, 1));
        Assert.Contains(data.MovementEvents, item => item.Title == "Судебное заседание" && item.ScheduledAt == new DateTime(2026, 5, 27, 15, 0, 0));
        Assert.Contains(data.Participants, item => item.Role == "АДМИНИСТРАТИВНЫЙ ИСТЕЦ" && item.Name == "Шафорост Антон Евгеньевич");
    }

    [Theory]
    [InlineData("2-438/2026", "first")]
    [InlineData("33-10176/2026", "appeal")]
    public void ParseCaseHtml_DistinguishesCaseNumberFromReferencesToAppeal(string number, string instance)
    {
        var html = $$"""
            <html><body><table class="cont1">
            <tr><th>Номер дела</th><td>{{number}}</td></tr>
            <tr><th>Уникальный идентификатор дела</th><td>63RS0018-01-2025-000001-01</td></tr>
            </table>
            <table class="cont2">
            <tr><th>Дата размещения</th><th>Событие</th><th>Дата события</th></tr>
            <tr><td>15.11.2026</td><td>Поступила апелляционная жалоба</td><td>12.11.2026</td></tr>
            <tr><td>16.11.2026</td><td>Событие без даты</td><td></td></tr>
            </table></body></html>
            """;

        var data = SudrfCourtSyncService.ParseCaseHtml(html, new Uri(
            "https://test--sam.sudrf.ru/modules.php?name=sud_delo&name_op=case&_deloId=1540005&judicial_uid=63RS0018-01-2025-000002-02"));

        Assert.Equal(instance, data.Instance);
        Assert.Equal("63RS0018-01-2025-000001-01", data.JudicialUid);
        var movement = Assert.Single(data.MovementEvents, item => item.ScheduledAt.HasValue);
        Assert.Equal(new DateTime(2026, 11, 12), movement.ScheduledAt);
        Assert.Equal(new DateTime(2026, 11, 15), movement.PostedAt);
    }

    [Fact]
    public void ParseCaseHtml_ResolvesNextHearingFromProvidedUtcDate()
    {
        var html = BuildCourtHtml().Replace(
            "<tr><td>Судебное заседание</td><td>27.05.2026</td><td>15:00</td><td>зал 12</td><td></td><td></td><td>21.04.2026</td></tr>",
            """
               <tr><td>Судебное заседание</td><td>27.05.2026</td><td>15:00</td><td>зал 12</td><td></td><td></td><td>21.04.2026</td></tr>
               <tr><td>Судебное заседание</td><td>28.05.2026</td><td>09:30</td><td>зал 9</td><td></td><td></td><td>21.04.2026</td></tr>
            """);

        var data = SudrfCourtSyncService.ParseCaseHtml(
            html,
            new Uri("https://kraevoy--hbr.sudrf.ru/modules.php?name=sud_delo&srv_num=1&name_op=case&case_id=43326936&case_uid=30d46dc6-6d6c-4514-8aa6-591c3bc63a1a&delo_id=42"),
            new DateTime(2026, 5, 27, 23, 30, 0, DateTimeKind.Utc));

        Assert.Equal(new DateTime(2026, 5, 27, 15, 0, 0), data.NextHearingAt);
        Assert.Equal("зал 12", data.NextHearingPlace);
    }

    [Fact]
    public void ParseCaseHtml_DoesNotTreatAppealReferenceAsCourtDecision()
    {
        var html = BuildCourtHtml().Replace(
            "<tr><td>Вынесено решение</td><td>01.06.2026</td><td></td><td></td><td>Решение удовлетворено частично</td><td></td><td>02.06.2026</td></tr>",
            "<tr><td>Направлена апелляционная жалоба на решение суда</td><td>01.06.2026</td><td></td><td></td><td></td><td></td><td>02.06.2026</td></tr>");

        var data = SudrfCourtSyncService.ParseCaseHtml(
            html,
            new Uri("https://kraevoy--hbr.sudrf.ru/modules.php?name=sud_delo&srv_num=1&name_op=case&case_id=43326936&delo_id=42"),
            new DateTime(2026, 5, 1, 0, 0, 0, DateTimeKind.Utc));

        Assert.Null(data.DecisionAt);
        Assert.DoesNotContain(data.CourtActs, item => item.Title == "Решение суда");
        Assert.Contains(data.MovementEvents, item => item.Title.StartsWith("Направлена апелляционная жалоба", StringComparison.Ordinal));
    }

    [Fact]
    public void ParseCaseHtml_DoesNotTurnScheduledDecisionIntoActOrDecisionDate()
    {
        var html = BuildCourtHtml()
            .Replace(
                "<tr><td>Вынесено решение</td><td>01.06.2026</td><td></td><td></td><td>Решение удовлетворено частично</td><td></td><td>02.06.2026</td></tr>",
                "<tr><td>Назначено вынесение решения суда</td><td>01.06.2026</td><td></td><td></td><td></td><td></td><td>02.05.2026</td></tr>")
            .Replace(
                "<tr><th>Судья</th><td>Казарикова Оксана Витальевна</td></tr>",
                "<tr><th>Судья</th><td>Казарикова Оксана Витальевна</td></tr><tr><th>Дата рассмотрения</th><td>01.06.2026</td></tr>");

        var data = SudrfCourtSyncService.ParseCaseHtml(
            html,
            new Uri("https://kraevoy--hbr.sudrf.ru/modules.php?name=sud_delo&name_op=case&delo_id=42"),
            new DateTime(2026, 5, 3, 0, 0, 0, DateTimeKind.Utc));

        Assert.Null(data.DecisionAt);
        Assert.DoesNotContain(data.CourtActs, item => item.Title == "Решение суда");
        Assert.Contains(data.MovementEvents, item => item.Title == "Назначено вынесение решения суда");
    }

    [Fact]
    public void ParseCaseHtml_DoesNotTurnScheduledAppealActIntoDocument()
    {
        var html = BuildCourtHtml().Replace(
            "<tr><td>Вынесено решение</td><td>01.06.2026</td><td></td><td></td><td>Решение удовлетворено частично</td><td></td><td>02.06.2026</td></tr>",
            "<tr><td>Апелляционное определение назначено</td><td>01.06.2026</td><td></td><td></td><td></td><td></td><td>02.05.2026</td></tr>");

        var data = SudrfCourtSyncService.ParseCaseHtml(
            html,
            new Uri("https://kraevoy--hbr.sudrf.ru/modules.php?name=sud_delo&name_op=case&delo_id=42"),
            new DateTime(2026, 5, 3, 0, 0, 0, DateTimeKind.Utc));

        Assert.Null(data.DecisionAt);
        Assert.Empty(data.CourtActs);
    }

    [Fact]
    public void ParseCaseHtml_ExtractsLiveSudrfIdBlocks()
    {
        var data = SudrfCourtSyncService.ParseCaseHtml(
            BuildLiveStyleCourtHtml(),
            new Uri("https://kraevoy--hbr.sudrf.ru/modules.php?name=sud_delo&srv_num=1&name_op=case&case_id=43326936&case_uid=30d46dc6-6d6c-4514-8aa6-591c3bc63a1a&delo_id=42"),
            new DateTime(2026, 5, 1, 0, 0, 0, DateTimeKind.Utc));

        Assert.Equal("Хабаровский краевой суд", data.CourtName);
        Assert.Equal("33а-3390/2026", data.CaseNumber);
        Assert.Equal("Казарикова Оксана Витальевна", data.JudgeName);
        Assert.Equal(new DateTime(2026, 4, 16), data.ReceivedAt);
        Assert.Equal("Краснофлотский районный суд г. Хабаровска", data.LowerCourtName);
        Assert.Equal("2а-311/2026 (2а-2448/2025;) ~ М-1858/2025", data.LowerCourtCaseNumber);
        Assert.Equal(new DateTime(2026, 5, 27, 15, 0, 0), data.NextHearingAt);
        Assert.Equal(2, data.MovementEvents.Count);
        Assert.Equal(6, data.Participants.Count);
        Assert.Contains(data.Participants, item => item.Role == "АДМИНИСТРАТИВНЫЙ ОТВЕТЧИК" && item.Name.StartsWith("ОСП по Краснофлотскому району", StringComparison.Ordinal));
    }

    [Fact]
    public async Task FetchCaseAsync_DecodesWindows1251Response()
    {
        Encoding.RegisterProvider(CodePagesEncodingProvider.Instance);
        var bytes = Encoding.GetEncoding("windows-1251").GetBytes(BuildCourtHtml());
        using var httpClient = new HttpClient(new FixedResponseHandler(_ => bytes))
        {
            BaseAddress = new Uri("https://kraevoy--hbr.sudrf.ru"),
        };
        var service = new SudrfCourtSyncService(httpClient, NullLogger<SudrfCourtSyncService>.Instance);

        var data = await service.FetchCaseAsync("https://kraevoy--hbr.sudrf.ru/modules.php?name=sud_delo&name_op=case&delo_id=42", CancellationToken.None);

        Assert.Equal("Хабаровский краевой суд", data.CourtName);
        Assert.Equal("33а-3390/2026", data.CaseNumber);
        Assert.Equal("Шафорост Виктория Васильевна", data.Participants.Single(item => item.Role == "ЗАИНТЕРЕСОВАННОЕ ЛИЦО").Name);
    }

    [Fact]
    public async Task FetchCaseAsync_ReusesSameCardReadWithinProviderScope()
    {
        Encoding.RegisterProvider(CodePagesEncodingProvider.Instance);
        var bytes = Encoding.GetEncoding("windows-1251").GetBytes(BuildCourtHtml());
        using var handler = new FixedResponseHandler(_ => bytes);
        using var httpClient = new HttpClient(handler);
        var metrics = new CourtSyncMetrics();
        var service = new SudrfCourtSyncService(
            httpClient,
            NullLogger<SudrfCourtSyncService>.Instance,
            metrics: metrics);
        const string sourceUrl = "https://kraevoy--hbr.sudrf.ru/modules.php?name=sud_delo&name_op=case&delo_id=42";

        var first = service.FetchCaseAsync(sourceUrl, CancellationToken.None, "33а-3390/2026");
        var second = service.FetchCaseAsync(sourceUrl, CancellationToken.None, "33а-3390/2026");
        var results = await Task.WhenAll(first, second);

        Assert.Equal("33а-3390/2026", results[0].CaseNumber);
        Assert.Same(results[0], results[1]);
        Assert.Equal(1, handler.RequestCount);
        Assert.Equal(1, metrics.GetSnapshot().DuplicateSkipCount);
    }

    [Fact]
    public async Task FetchCaseAsync_LoadPassOf500Cases_DoesNotRepeatRequestsForSameCard()
    {
        Encoding.RegisterProvider(CodePagesEncodingProvider.Instance);
        var bytes = Encoding.GetEncoding("windows-1251").GetBytes(BuildCourtHtml());
        using var handler = new FixedResponseHandler(_ => bytes);
        using var httpClient = new HttpClient(handler);
        var metrics = new CourtSyncMetrics();
        var requestPolicy = new SudrfCourtRequestPolicy(
            new SudrfCourtRequestPolicyOptions
            {
                TimeoutSeconds = 10,
                MaxRetries = 0,
                RetryBaseDelayMilliseconds = 0,
                MaxConcurrency = 20,
                MinimumRequestIntervalMilliseconds = 0,
            },
            metrics);
        var service = new SudrfCourtSyncService(
            httpClient,
            NullLogger<SudrfCourtSyncService>.Instance,
            requestPolicy,
            metrics);
        var simulatedCases = Enumerable.Range(0, 500)
            .Select(index => new
            {
                CaseId = index + 1,
                SourceUrl = $"https://kraevoy--hbr.sudrf.ru/modules.php?name=sud_delo&name_op=case&delo_id={index % 100}",
            })
            .ToArray();

        var results = await Task.WhenAll(simulatedCases.Select(item =>
            service.FetchCaseAsync(item.SourceUrl, CancellationToken.None, "33а-3390/2026")));
        var snapshot = metrics.GetSnapshot();

        Assert.Equal(500, results.Length);
        Assert.All(results, result => Assert.Equal("33а-3390/2026", result.CaseNumber));
        Assert.Equal(100, handler.RequestCount);
        Assert.Equal(100, snapshot.RequestCount);
        Assert.Equal(400, snapshot.DuplicateSkipCount);
        Assert.Equal(0, snapshot.FailedRequestCount);
    }

    [Fact]
    public async Task FetchCaseAsync_ReusesDiscoveredCardEndpointWithinProviderScope()
    {
        Encoding.RegisterProvider(CodePagesEncodingProvider.Instance);
        using var handler = new RecordingResponseHandler(request =>
            request.Method == HttpMethod.Post
                ? BuildSearchResultHtml()
                : request.RequestUri?.Query.Contains("name_op=case", StringComparison.OrdinalIgnoreCase) == true
                    ? BuildCourtHtml()
                    : BuildSearchPageHtml());
        using var httpClient = new HttpClient(handler);
        var service = new SudrfCourtSyncService(httpClient, NullLogger<SudrfCourtSyncService>.Instance);

        var first = await service.FetchCaseAsync(
            "https://kraevoy--hbr.sudrf.ru/modules.php?name=sud_delo&srv_num=1&name_op=sf&delo_id=42&view=first",
            CancellationToken.None,
            "33а-3390/2026");
        var second = await service.FetchCaseAsync(
            "https://kraevoy--hbr.sudrf.ru/modules.php?name=sud_delo&srv_num=1&name_op=sf&delo_id=42&view=second",
            CancellationToken.None,
            "33а-3390/2026");

        Assert.Equal("33а-3390/2026", first.CaseNumber);
        Assert.Equal("33а-3390/2026", second.CaseNumber);
        Assert.Single(handler.Requests, item => item.Method == HttpMethod.Post);
    }

    [Fact]
    public async Task SudrfProvider_SearchCasesAsync_MapsFetchedCaseToNeutralResult()
    {
        Encoding.RegisterProvider(CodePagesEncodingProvider.Instance);
        var bytes = Encoding.GetEncoding("windows-1251").GetBytes(BuildCourtHtml());
        using var httpClient = new HttpClient(new FixedResponseHandler(_ => bytes))
        {
            BaseAddress = new Uri("https://kraevoy--hbr.sudrf.ru"),
        };
        var service = new SudrfCourtSyncService(httpClient, NullLogger<SudrfCourtSyncService>.Instance);
        var provider = new SudrfCourtSyncProvider(service);

        var results = await provider.SearchCasesAsync(
            new CourtSyncCaseSearchRequest(
                SourceUrl: "https://kraevoy--hbr.sudrf.ru/modules.php?name=sud_delo&name_op=case&delo_id=42",
                CourtCaseNumber: "33а-3390/2026"),
            CancellationToken.None);

        var result = Assert.Single(results);
        Assert.Equal("sudrf", result.ProviderKey);
        Assert.Equal("sudrf", result.SourceType);
        Assert.True(result.CanFetch);
        Assert.Equal("Хабаровский краевой суд", result.CourtName);
        Assert.Equal("33а-3390/2026", result.CaseNumber);
        Assert.Equal("appeal", result.Instance);
        Assert.Contains("Хабаровский краевой суд", result.Title);
        Assert.Contains("Судья: Казарикова Оксана Витальевна", result.Summary);
    }

    [Theory]
    [InlineData("first", "63RS0018-01-2025-000001-01", "другой инстанции")]
    [InlineData("appeal", "63RS0018-01-2025-000002-02", "не подтверждает указанный УИД")]
    public async Task SudrfProvider_SearchRejectsWrongInstanceOrUid(string instance, string uid, string message)
    {
        var html = """
            <table class="cont1"><tr><th>Номер дела</th><td>33-10176/2026</td></tr>
            <tr><th>Уникальный идентификатор дела</th><td>63RS0018-01-2025-000001-01</td></tr></table>
            """;
        using var client = new HttpClient(new FixedResponseHandler(_ => Encoding.GetEncoding(1251).GetBytes(html)));
        var provider = new SudrfCourtSyncProvider(new SudrfCourtSyncService(client, NullLogger<SudrfCourtSyncService>.Instance));
        var error = await Assert.ThrowsAsync<SudrfCourtSyncException>(() => provider.SearchCasesAsync(
            new CourtSyncCaseSearchRequest("https://test--sam.sudrf.ru/modules.php?name=sud_delo&name_op=case&_deloId=1540005",
                JudicialUid: uid, Instance: instance), CancellationToken.None));

        Assert.Contains(message, error.Message);
    }

    [Theory]
    [InlineData("<h1>ДЕЛО № 33-7/2030</h1>")]
    [InlineData("<div align=center class=casenumber>Дело № 33-7/2030</div>")]
    public void SudrfCard_UsesOnlyTheMainHeadingBeforeHistory(string heading)
    {
        var data = SudrfCourtSyncService.ParseCaseHtml(heading
            + "<div id='cont1'></div><div id='cont2'><h1>Дело №88-4/2030</h1></div>", new Uri("https://test--sam.sudrf.ru/"));
        Assert.Equal("33-7/2030", data.CaseNumber);
        Assert.Equal("appeal", data.Instance);
    }

    [Theory]
    [InlineData("", "", "", true)]
    [InlineData("<h1>Дело №2-1/2026</h1>", "", "2-1/2026", false)]
    [InlineData("", "2-2/2026", "2-2/2026", false)]
    public async Task SudrfProvider_IgnoresPreviousProceedingNumber(string header, string primary, string expected, bool confirm)
    {
        const string uid = "99TS0001-01-2026-000001-01";
        const string url = "https://test--sam.sudrf.ru/modules.php?name=sud_delo&name_op=case&case_id=12";
        var html = $$"""
            {{header}}
            <div id="cont1"><table><tr><th>Номер дела</th><td>{{primary}}</td></tr>
            <tr><th>Уникальный идентификатор дела</th><td>{{uid}}</td></tr></table></div>
            <div id="cont2"><table><caption>Предыдущее производство</caption>
            <tr><th>Номер дела</th><td>33-17/2026</td></tr></table></div>
            """;
        var parsed = SudrfCourtSyncService.ParseCaseHtml(html, new Uri(url));
        Assert.Equal(expected, parsed.CaseNumber);
        Assert.Equal(confirm ? "unknown" : "first", parsed.Instance);
        if (confirm)
        {
            // A UID without a number or movement is not a usable case card.
            using var emptyClient = new HttpClient(new FixedResponseHandler(_ => Encoding.GetEncoding(1251).GetBytes(html)));
            var empty = new SudrfCourtSyncService(emptyClient, NullLogger<SudrfCourtSyncService>.Instance);
            await Assert.ThrowsAsync<SudrfCourtSyncException>(() => empty.FetchCaseAsync(url, default));
        }
        html += """
            <div id="cont3"><table><tr><th>Дата размещения</th><th>Событие</th><th>Дата события</th></tr>
            <tr><td>15.11.2026</td><td>Судебное заседание</td><td>12.11.2026</td></tr></table></div>
            """;
        using var client = new HttpClient(new FixedResponseHandler(_ => Encoding.GetEncoding(1251).GetBytes(html)));
        var service = new SudrfCourtSyncService(client, NullLogger<SudrfCourtSyncService>.Instance);
        var provider = new SudrfCourtSyncProvider(service);
        var request = new CourtSyncCaseSearchRequest(url, JudicialUid: uid, Instance: "first");
        var card = await service.FetchCaseAsync(url, default, uid);
        Assert.Equal(expected, card.CaseNumber);
        Assert.Equal(confirm ? "unknown" : "first", card.Instance);
        Assert.Equal(confirm, Assert.Single(await provider.SearchCasesAsync(request, default)).RequiresInstanceConfirmation);
    }

    [Theory]
    [InlineData("", false, true)]
    [InlineData("", true, true)]
    [InlineData("", true, true, "first", ", предыдущее дело №33-17/2026")]
    [InlineData("", false, true, "first", ", дело №88-12/2026")]
    [InlineData("", true, true, "first", "<h3>Дело №33-17/2026</h3>")]
    [InlineData("", false, true, "first", "<div class=casenumber>Дело №88-7/2030</div>")]
    [InlineData("Т-1/2026", false, true)]
    [InlineData("Т-1/2026", true, true)]
    [InlineData("2-1/2026", true, false, "first")]
    [InlineData("33-1/2026", false, false, "appeal")]
    [InlineData("88-1/2026", true, false, "cassation")]
    public async Task SudrfProvider_DoesNotInferInstanceFromMovement(string number, bool complaint, bool requiresChoice,
        string instance = "first", string history = "")
    {
        const string uid = "99TS0001-01-2026-000001-01";
        const string url = "https://test--sam.sudrf.ru/modules.php?name=sud_delo&name_op=case&case_id=12";
        var html = $$"""
            <table class="cont1"><tr><th>Номер дела</th><td>{{number}}</td></tr>
            <tr><th>Уникальный идентификатор дела</th><td>{{uid}}</td></tr></table>
            <table class="cont2"><tr><th>Дата размещения</th><th>Событие</th><th>Дата события</th></tr>
            <tr><td>15.11.2026</td><td>{{(complaint ? "Поступила апелляционная жалоба" : "Судебное заседание")}}{{history}}</td><td>12.11.2026</td></tr></table>
            """;
        using var client = new HttpClient(new FixedResponseHandler(_ => Encoding.GetEncoding(1251).GetBytes(html)));
        var service = new SudrfCourtSyncService(client, NullLogger<SudrfCourtSyncService>.Instance);
        var provider = new SudrfCourtSyncProvider(service);
        var request = new CourtSyncCaseSearchRequest(url, JudicialUid: uid, Instance: instance);
        var result = Assert.Single(await provider.SearchCasesAsync(request, default));
        Assert.Equal(instance, result.Instance);
        Assert.Equal(requiresChoice, result.RequiresInstanceConfirmation);
        var supreme = request with { Instance = "supreme" };
        if (!requiresChoice)
        {
            await Assert.ThrowsAsync<SudrfCourtSyncException>(() => provider.SearchCasesAsync(supreme, default));
            return;
        }
        Assert.True(Assert.Single(await provider.SearchCasesAsync(supreme, default)).RequiresInstanceConfirmation);
        Assert.Null(result.HigherCourt);
        var card = await service.FetchCaseAsync(url, default, uid);
        Assert.Equal("unknown", card.Instance);
        Assert.Equal(number, card.CaseNumber);
        Assert.True(Assert.Single(await provider.SearchCasesAsync(request with { Instance = "appeal" }, default)).RequiresInstanceConfirmation);
        await Assert.ThrowsAsync<SudrfCourtSyncException>(() => provider.SearchCasesAsync(request with { Instance = null }, default));
    }

    [Fact]
    public async Task SudrfProvider_ExposesOnlyImplementedOperationContracts()
    {
        Encoding.RegisterProvider(CodePagesEncodingProvider.Instance);
        var bytes = Encoding.GetEncoding("windows-1251").GetBytes(BuildCourtHtml());
        using var httpClient = new HttpClient(new FixedResponseHandler(_ => bytes));
        var service = new SudrfCourtSyncService(httpClient, NullLogger<SudrfCourtSyncService>.Instance);
        var provider = new SudrfCourtSyncProvider(service);

        Assert.IsAssignableFrom<ICourtSyncCaseSearchProvider>(provider);
        var reader = Assert.IsAssignableFrom<ICourtSyncCaseReader>(provider);
        Assert.IsNotAssignableFrom<ICourtSyncDocumentProvider>(provider);
        Assert.IsNotAssignableFrom<ICourtSyncChangeDetector>(provider);

        var data = await reader.ReadCaseAsync(
            new CourtSyncCaseBinding("https://kraevoy--hbr.sudrf.ru/modules.php?name=sud_delo&name_op=case&delo_id=42"),
            CancellationToken.None);

        Assert.Equal("33а-3390/2026", data.CaseNumber);
    }

    [Fact]
    public void CourtSyncProviderRegistry_ReusesProviderDirectoryWithinScope()
    {
        var registry = new CourtSyncProviderRegistry(
            [],
            new FixedOptionsSnapshot<AppFeatureFlagsOptions>(new AppFeatureFlagsOptions()));

        var first = registry.GetProviders();
        var second = registry.GetProviders();

        Assert.Same(first, second);
        Assert.Equal(3, first.Count);
    }

    [Fact]
    public void CourtSyncProviderRegistry_ExposesApprovedProvidersInSafeDisabledState()
    {
        var options = new AppFeatureFlagsOptions
        {
            Legal = new LegalFeatureFlagsOptions
            {
                ExternalCourtSync = true,
                KadArbitrCourtSync = true,
                MosGorSudCourtSync = true,
            },
        };
        var registry = new CourtSyncProviderRegistry(
            [new KadArbitrCourtSyncProvider(), new MosGorSudCourtSyncProvider()],
            new FixedOptionsSnapshot<AppFeatureFlagsOptions>(options));

        var providers = registry.GetProviders();

        Assert.Equal(3, providers.Count);
        var kad = Assert.Single(providers, provider => provider.Key == "kadArbitr");
        Assert.Equal("approved-disabled", kad.Status);
        Assert.False(kad.IsAvailable);
        Assert.True(kad.FeatureFlagEnabled);
        Assert.Empty(kad.Capabilities);
        Assert.False(kad.SupportsManualRun);
        Assert.False(kad.SupportsBackgroundSync);
        Assert.Contains("captcha", kad.Message, StringComparison.OrdinalIgnoreCase);

        var mosGorSud = Assert.Single(providers, provider => provider.Key == "mosGorSud");
        Assert.Equal("approved-disabled", mosGorSud.Status);
        Assert.False(mosGorSud.IsAvailable);
        Assert.True(mosGorSud.FeatureFlagEnabled);
        Assert.Empty(mosGorSud.Capabilities);
        Assert.Contains("mos-gorsud.ru", mosGorSud.SupportedHosts);
    }

    [Theory]
    [InlineData("https://kad.arbitr.ru/Card/00000000-0000-0000-0000-000000000000")]
    [InlineData("https://mos-gorsud.ru/rs/example/cases")]
    public void ApprovedCourtProviders_DoNotResolveBeforeAdapterVerification(string sourceUrl)
    {
        var registry = new CourtSyncProviderRegistry(
            [new KadArbitrCourtSyncProvider(), new MosGorSudCourtSyncProvider()],
            new FixedOptionsSnapshot<AppFeatureFlagsOptions>(new AppFeatureFlagsOptions
            {
                Legal = new LegalFeatureFlagsOptions
                {
                    ExternalCourtSync = true,
                    KadArbitrCourtSync = true,
                    MosGorSudCourtSync = true,
                },
            }));

        Assert.Null(registry.Resolve(sourceUrl));
    }

    [Fact]
    public async Task SudrfProvider_SearchCasesAsync_ReturnsEmptyForUnsupportedSource()
    {
        using var httpClient = new HttpClient(new FixedResponseHandler(_ => []));
        var service = new SudrfCourtSyncService(httpClient, NullLogger<SudrfCourtSyncService>.Instance);
        var provider = new SudrfCourtSyncProvider(service);

        var results = await provider.SearchCasesAsync(
            new CourtSyncCaseSearchRequest(
                SourceUrl: "https://kad.arbitr.ru/card/123",
                CourtCaseNumber: "А55-12345/2026"),
            CancellationToken.None);

        Assert.Empty(results);
    }

    [Theory]
    [InlineData(HttpStatusCode.Unauthorized, "401")]
    [InlineData(HttpStatusCode.Forbidden, "403")]
    [InlineData(HttpStatusCode.NotFound, "404")]
    [InlineData(HttpStatusCode.TooManyRequests, "429")]
    [InlineData(HttpStatusCode.InternalServerError, "500")]
    [InlineData(HttpStatusCode.ServiceUnavailable, "503")]
    public async Task FetchCaseAsync_MapsExternalHttpErrorsToSudrfException(HttpStatusCode statusCode, string expectedMessagePart)
    {
        using var httpClient = new HttpClient(new StatusCodeResponseHandler(statusCode));
        var service = new SudrfCourtSyncService(httpClient, NullLogger<SudrfCourtSyncService>.Instance);

        var error = await Assert.ThrowsAsync<SudrfCourtSyncException>(() =>
            service.FetchCaseAsync("https://kraevoy--hbr.sudrf.ru/modules.php?name=sud_delo&name_op=case&delo_id=42", CancellationToken.None));

        Assert.Contains(expectedMessagePart, error.Message);
    }

    [Fact]
    public async Task FetchCaseAsync_MapsExternalTimeoutToSudrfException()
    {
        using var httpClient = new HttpClient(new ThrowingResponseHandler(_ => throw new TaskCanceledException("SUDRF timeout.")));
        var service = new SudrfCourtSyncService(httpClient, NullLogger<SudrfCourtSyncService>.Instance);

        var error = await Assert.ThrowsAsync<SudrfCourtSyncException>(() =>
            service.FetchCaseAsync("https://kraevoy--hbr.sudrf.ru/modules.php?name=sud_delo&name_op=case&delo_id=42", CancellationToken.None));

        Assert.Contains("не ответил", error.Message, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public async Task FetchCaseAsync_ExplainsEmptySudrfResult()
    {
        using var httpClient = new HttpClient(new RecordingResponseHandler(_ => "<html><body>Дело не найдено</body></html>"));
        var service = new SudrfCourtSyncService(httpClient, NullLogger<SudrfCourtSyncService>.Instance);

        var error = await Assert.ThrowsAsync<SudrfCourtSyncException>(() =>
            service.FetchCaseAsync(
                "https://kraevoy--hbr.sudrf.ru/modules.php?name=sud_delo&name_op=case&delo_id=42",
                CancellationToken.None));

        Assert.Contains("не удалось найти номер дела или движение дела", error.Message, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public async Task FetchCaseAsync_ExplainsCaptchaChallengeWithoutParsingItAsCase()
    {
        const string captchaHtml =
            """<html><body><div class="g-recaptcha"></div><p>Подтвердите, что вы не робот</p></body></html>""";
        using var httpClient = new HttpClient(new RecordingResponseHandler(_ => captchaHtml));
        var service = new SudrfCourtSyncService(httpClient, NullLogger<SudrfCourtSyncService>.Instance);

        var error = await Assert.ThrowsAsync<SudrfCourtSyncException>(() =>
            service.FetchCaseAsync(
                "https://kraevoy--hbr.sudrf.ru/modules.php?name=sud_delo&name_op=case&delo_id=42",
                CancellationToken.None));

        Assert.Contains("captcha", error.Message, StringComparison.OrdinalIgnoreCase);
        Assert.Contains("вручную", error.Message, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public async Task FetchCaseAsync_ExplainsRateLimitAfterBoundedRetry()
    {
        using var handler = new StatusCodeResponseHandler(HttpStatusCode.TooManyRequests);
        using var httpClient = new HttpClient(handler);
        var policy = new SudrfCourtRequestPolicy(new SudrfCourtRequestPolicyOptions
        {
            TimeoutSeconds = 2,
            MaxRetries = 1,
            RetryBaseDelayMilliseconds = 1,
            MinimumRequestIntervalMilliseconds = 0,
            MaxConcurrency = 1,
            CircuitFailureThreshold = 5,
            CircuitBreakSeconds = 30,
        });
        var service = new SudrfCourtSyncService(
            httpClient,
            NullLogger<SudrfCourtSyncService>.Instance,
            policy);

        var error = await Assert.ThrowsAsync<SudrfCourtSyncException>(() =>
            service.FetchCaseAsync(
                "https://kraevoy--hbr.sudrf.ru/modules.php?name=sud_delo&name_op=case&delo_id=42",
                CancellationToken.None));

        Assert.Equal(2, handler.RequestCount);
        Assert.Contains("ограничил частоту запросов", error.Message, StringComparison.OrdinalIgnoreCase);
        Assert.Contains("429", error.Message, StringComparison.Ordinal);
    }

    [Fact]
    public async Task FetchCaseAsync_DoesNotWriteCaseIdentifiersOrExceptionContentToLogs()
    {
        const string sensitiveCaseNumber = "33а-3390/2026";
        const string sensitiveDocumentText = "Паспорт 1234 567890";
        const string sourceUrl =
            "https://kraevoy--hbr.sudrf.ru/modules.php?name=sud_delo&name_op=case&case_id=43326936&judicial_uid=27RS0005-01-2025-002659-56";
        var logger = new RecordingLogger<SudrfCourtSyncService>();
        using var httpClient = new HttpClient(new ThrowingResponseHandler(_ =>
            new InvalidOperationException($"{sensitiveCaseNumber}; {sensitiveDocumentText}; {sourceUrl}")));
        var service = new SudrfCourtSyncService(httpClient, logger);

        await Assert.ThrowsAsync<SudrfCourtSyncException>(() =>
            service.FetchCaseAsync(sourceUrl, CancellationToken.None, sensitiveCaseNumber));

        var record = Assert.Single(logger.Records);
        Assert.Equal(LogLevel.Warning, record.Level);
        Assert.Null(record.Exception);
        Assert.Equal("kraevoy--hbr.sudrf.ru", record.Properties["CourtHost"]);
        Assert.Equal(nameof(InvalidOperationException), record.Properties["ErrorType"]);
        Assert.DoesNotContain(sensitiveCaseNumber, record.Message, StringComparison.Ordinal);
        Assert.DoesNotContain(sensitiveDocumentText, record.Message, StringComparison.Ordinal);
        Assert.DoesNotContain("case_id", record.Message, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("judicial_uid", record.Message, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public async Task FetchCaseAsync_PreservesCallerCancellation()
    {
        using var httpClient = new HttpClient(new ThrowingResponseHandler(_ => throw new TaskCanceledException("Caller cancelled.")));
        var service = new SudrfCourtSyncService(httpClient, NullLogger<SudrfCourtSyncService>.Instance);
        using var cts = new CancellationTokenSource();
        await cts.CancelAsync();

        await Assert.ThrowsAsync<TaskCanceledException>(() =>
            service.FetchCaseAsync("https://kraevoy--hbr.sudrf.ru/modules.php?name=sud_delo&name_op=case&delo_id=42", cts.Token));
    }

    [Fact]
    public async Task FetchCaseAsync_SearchesCardByCaseNumberWhenSourceIsSearchPage()
    {
        Encoding.RegisterProvider(CodePagesEncodingProvider.Instance);
        var handler = new RecordingResponseHandler(request =>
        {
            if (request.Method == HttpMethod.Post)
            {
                return BuildSearchResultHtml();
            }

            return request.RequestUri?.Query.Contains("name_op=case", StringComparison.OrdinalIgnoreCase) == true
                ? BuildCourtHtml()
                : BuildSearchPageHtml();
        });
        using var httpClient = new HttpClient(handler);
        var service = new SudrfCourtSyncService(httpClient, NullLogger<SudrfCourtSyncService>.Instance);

        var data = await service.FetchCaseAsync(
            "https://kraevoy--hbr.sudrf.ru/modules.php?name=sud_delo&srv_num=1&name_op=sf&delo_id=42",
            CancellationToken.None,
            "33а-3390/2026");

        Assert.Equal("33а-3390/2026", data.CaseNumber);
        Assert.Equal(new Uri("https://kraevoy--hbr.sudrf.ru/modules.php?name=sud_delo&srv_num=1&name_op=case&case_id=43326936&case_uid=30d46dc6-6d6c-4514-8aa6-591c3bc63a1a&delo_id=42"), handler.Requests.Last().RequestUri);
        var searchRequest = Assert.Single(handler.Requests, item => item.Method == HttpMethod.Post);
        Assert.Contains("p2_case__CASE_NUMBERSS=33", searchRequest.Body, StringComparison.Ordinal);
        Assert.Contains("%D0%B0-3390%2F2026", searchRequest.Body, StringComparison.Ordinal);
    }

    [Fact]
    public async Task FetchCaseAsync_OpensCaseLinkFromJudicialUidResultWithoutCaseNumber()
    {
        Encoding.RegisterProvider(CodePagesEncodingProvider.Instance);
        var handler = new RecordingResponseHandler(request =>
            request.RequestUri?.Query.Contains("name_op=case", StringComparison.OrdinalIgnoreCase) == true
                ? BuildCourtHtml()
                : BuildJudicialUidResultHtml());
        using var httpClient = new HttpClient(handler);
        var service = new SudrfCourtSyncService(httpClient, NullLogger<SudrfCourtSyncService>.Instance);

        var data = await service.FetchCaseAsync(
            "https://kraevoy--hbr.sudrf.ru/modules.php?name=sud_delo&name_op=r_juid&judicial_uid=27RS0005-01-2025-002659-56&delo_id=42",
            CancellationToken.None);

        Assert.Equal("33а-3390/2026", data.CaseNumber);
        Assert.DoesNotContain(handler.Requests, item => item.Method == HttpMethod.Post);
        Assert.Equal(new Uri("https://kraevoy--hbr.sudrf.ru/modules.php?name=sud_delo&srv_num=1&name_op=case&case_id=43326936&case_uid=30d46dc6-6d6c-4514-8aa6-591c3bc63a1a&delo_id=42"), handler.Requests.Last().RequestUri);
    }

    [Theory]
    [InlineData("case_id=102&amp;name_op=case")]
    [InlineData("_id=102&amp;_deloId=1540005&amp;name_op=case")]
    [InlineData("name_op=case&amp;case_id=102")]
    public async Task FetchCaseAsync_FollowsOnlyTheMatchingFullUidOnTheSelectedCourt(string query)
    {
        Encoding.RegisterProvider(CodePagesEncodingProvider.Instance);
        var handler = new RecordingResponseHandler(request =>
            request.RequestUri?.Query.Contains("name_op=case", StringComparison.OrdinalIgnoreCase) == true
                ? BuildCourtHtml()
                : $"""
                  <table>
                    <tr><td>99RS1234-01-2025-002659-56</td><td><a href="/modules.php?name_op=case&amp;case_id=101">Другое дело</a></td></tr>
                    <tr><td>27RS0005-01-2025-002659-56</td><td><a href="https://foreign.example.test/modules.php?name_op=case&amp;case_id=999">Копия</a></td></tr>
                    <tr><td>27RS0005-01-2025-002659-56</td><td><a href="/modules.php?{query}">Нужное дело</a></td></tr>
                  </table>
                  """);
        using var client = new HttpClient(handler);
        var service = new SudrfCourtSyncService(client, NullLogger<SudrfCourtSyncService>.Instance);
        var data = await service.FetchCaseAsync("https://test--sam.sudrf.ru/modules.php?name=sud_delo",
            CancellationToken.None, "27RS0005-01-2025-002659-56");

        Assert.Equal("33а-3390/2026", data.CaseNumber);
        Assert.Equal(2, handler.Requests.Count);
        Assert.Equal(new Uri("https://test--sam.sudrf.ru/modules.php?" + WebUtility.HtmlDecode(query)), handler.Requests.Last().RequestUri);
    }

    [Fact]
    public async Task FetchCaseAsync_SearchesByJudicialUidWhenCourtNumberContainsUid()
    {
        Encoding.RegisterProvider(CodePagesEncodingProvider.Instance);
        var handler = new RecordingResponseHandler(request =>
        {
            if (request.RequestUri?.Query.Contains("name_op=case", StringComparison.OrdinalIgnoreCase) == true)
            {
                return BuildCourtHtml();
            }

            if (request.RequestUri?.Query.Contains("name_op=r_juid", StringComparison.OrdinalIgnoreCase) == true)
            {
                return BuildJudicialUidResultHtml();
            }

            return BuildSearchPageHtml();
        });
        using var httpClient = new HttpClient(handler);
        var service = new SudrfCourtSyncService(httpClient, NullLogger<SudrfCourtSyncService>.Instance);

        var data = await service.FetchCaseAsync(
            "https://kraevoy--hbr.sudrf.ru/modules.php?name=sud_delo&srv_num=1&name_op=sf",
            CancellationToken.None,
            "27RS0005-01-2025-002659-56");

        Assert.Equal("33а-3390/2026", data.CaseNumber);
        Assert.DoesNotContain(handler.Requests, item => item.Method == HttpMethod.Post);
        Assert.Contains(handler.Requests, item =>
            item.RequestUri?.Query.Contains("name_op=r_juid", StringComparison.OrdinalIgnoreCase) == true
            && item.RequestUri.Query.Contains("judicial_uid=27RS0005-01-2025-002659-56", StringComparison.Ordinal));
        Assert.Equal(new Uri("https://kraevoy--hbr.sudrf.ru/modules.php?name=sud_delo&srv_num=1&name_op=case&case_id=43326936&case_uid=30d46dc6-6d6c-4514-8aa6-591c3bc63a1a&delo_id=42"), handler.Requests.Last().RequestUri);
    }

    [Theory]
    [InlineData("https://kraevoy--hbr.sudrf.ru/modules.php?name=sud_delo")]
    [InlineData("http://example.sudrf.ru/modules.php?name=sud_delo")]
    public void CanHandle_AcceptsSudrfHosts(string sourceUrl)
    {
        using var httpClient = new HttpClient(new FixedResponseHandler(_ => []));
        var service = new SudrfCourtSyncService(httpClient, NullLogger<SudrfCourtSyncService>.Instance);

        Assert.True(service.CanHandle(sourceUrl));
    }

    [Theory]
    [InlineData("https://kad.arbitr.ru/card/123")]
    [InlineData("file:///tmp/case.html")]
    [InlineData("")]
    public void CanHandle_RejectsUnsupportedSources(string sourceUrl)
    {
        using var httpClient = new HttpClient(new FixedResponseHandler(_ => []));
        var service = new SudrfCourtSyncService(httpClient, NullLogger<SudrfCourtSyncService>.Instance);

        Assert.False(service.CanHandle(sourceUrl));
    }

    private static string BuildCourtHtml()
        => """
           <html>
           <head>
             <meta http-equiv="Content-Type" content="text/html; charset=windows-1251">
             <title>Хабаровский краевой суд - Судебное делопроизводство</title>
           </head>
           <body>
             <h1>ДЕЛО № 33а-3390/2026</h1>
             <a href="/modules.php?name=sud_delo&amp;name_op=r_juid&amp;judicial_uid=27RS0005-01-2025-002659-56">УИД</a>
             <table class="cont1">
               <tr><th>Дата поступления</th><td>16.04.2026</td></tr>
               <tr><th>Категория дела</th><td>об оспаривании действий судебного пристава-исполнителя</td></tr>
               <tr><th>Судья</th><td>Казарикова Оксана Витальевна</td></tr>
             </table>
             <table class="cont2">
               <tr><th>Суд первой инстанции</th><td>Краснофлотский районный суд г. Хабаровска</td></tr>
               <tr><th>Номер дела в суде нижестоящей инстанции</th><td>2а-311/2026</td></tr>
             </table>
             <table class="cont3">
               <tr><th>Наименование события</th><th>Дата</th><th>Время</th><th>Место</th><th>Результат события</th><th>Основания</th><th>Дата размещения</th></tr>
               <tr><td>Передача дела судье</td><td>16.04.2026</td><td>17:01</td><td></td><td></td><td></td><td>16.04.2026</td></tr>
               <tr><td>Судебное заседание</td><td>27.05.2026</td><td>15:00</td><td>зал 12</td><td></td><td></td><td>21.04.2026</td></tr>
               <tr><td>Вынесено решение</td><td>01.06.2026</td><td></td><td></td><td>Решение удовлетворено частично</td><td></td><td>02.06.2026</td></tr>
             </table>
             <table class="cont4">
               <tr><th>Лицо</th><th>ФИО / наименование</th><th>Данные</th></tr>
               <tr><td>АДМИНИСТРАТИВНЫЙ ИСТЕЦ</td><td>Шафорост Антон Евгеньевич</td><td></td></tr>
               <tr><td>АДМИНИСТРАТИВНЫЙ ОТВЕТЧИК</td><td>Главное управление ФССП по Хабаровскому краю и ЕАО</td><td></td></tr>
               <tr><td>ПРЕДСТАВИТЕЛЬ</td><td>Кожеваткин Андрей Владимирович</td><td></td></tr>
               <tr><td>ЗАИНТЕРЕСОВАННОЕ ЛИЦО</td><td>Шафорост Виктория Васильевна</td><td></td></tr>
             </table>
           </body>
           </html>
           """;

    private static string BuildLiveStyleCourtHtml()
        => """
           <html>
           <head><meta http-equiv="Content-Type" content="text/html; charset=windows-1251"><title>Хабаровский краевой суд</title></head>
           <body>
             <div align="center" class=casenumber>ДЕЛО № 33а-3390/2026</div>
             <div id="cont1">
               <table id="tablcont">
                 <tr><th colspan="2">ДЕЛО</th></tr>
                 <tr><td><b>Уникальный идентификатор дела</b></td><td><a href="/modules.php?name=sud_delo&amp;name_op=r_juid&amp;judicial_uid=27RS0005-01-2025-002659-56">27RS0005-01-2025-002659-56</a></td></tr>
                 <tr><td><b>Дата поступления</b></td><td>16.04.2026</td></tr>
                 <tr><td><b>Категория дела</b></td><td>Об оспаривании решений</td></tr>
                 <tr><td><b>Судья</b></td><td>Казарикова Оксана Витальевна</td></tr>
               </table>
             </div>
             <div id="cont2">
               <table id="tablcont">
                 <tr><th colspan="2">РАССМОТРЕНИЕ В НИЖЕСТОЯЩЕМ СУДЕ</th></tr>
                 <tr><td><b>Суд (судебный участок) первой инстанции</b></td><td>Краснофлотский районный суд г. Хабаровска</td></tr>
                 <tr><td><b>Номер дела в первой инстанции</b></td><td>2а-311/2026 (2а-2448/2025;) ~ М-1858/2025</td></tr>
               </table>
             </div>
             <div id='cont3'><table id='tablcont'>
               <tr><th colspan=10>ДВИЖЕНИЕ ДЕЛА</th></tr>
               <tr><td><b>Наименование события</b></td><td><b>Дата</b></td><td><b>Время</b></td><td><b>Место проведения</b></td><td><b>Результат события</b></td><td><b>Основание для выбранного результата события</b></td><td><b>Примечание</b></td><td><b>Дата размещения</b></td></tr>
               <tr><td>Передача дела судье</td><td>16.04.2026</td><td>17:01</td><td></td><td></td><td></td><td></td><td>16.04.2026</td></tr>
               <tr><td>Судебное заседание</td><td>27.05.2026</td><td>15:00</td><td></td><td></td><td></td><td></td><td>21.04.2026</td></tr>
             </table></div>
             <div id='cont4'><table id='tablcont'>
               <tr><th colspan=10>УЧАСТНИКИ</th></tr>
               <tr><td><b>Вид лица, участвующего в деле</b></td><td><b>Фамилия / наименование</b></td><td><b>ИНН</b></td><td><b>КПП</b></td><td><b>ОГРН</b></td><td><b>ОГРНИП</b></td></tr>
               <tr><td>АДМИНИСТРАТИВНЫЙ ОТВЕТЧИК</td><td>Главное управление ФССП по Хабаровскому краю и ЕАО</td><td></td><td></td><td></td><td></td></tr>
               <tr><td>ПРЕДСТАВИТЕЛЬ</td><td>Кожеваткин Андрей Владимирович</td><td></td><td></td><td></td><td></td></tr>
               <tr><td>АДМИНИСТРАТИВНЫЙ ОТВЕТЧИК</td><td>ОСП по Краснофлотскому району г. Хабаровска ГУ ФССП России по Хабаровскому краю и Еврейской автономной области</td><td>2721121647</td><td></td><td>1042700170127</td><td></td></tr>
               <tr><td>АДМИНИСТРАТИВНЫЙ ОТВЕТЧИК</td><td>Поликарпова Юлия Васильевна</td><td></td><td></td><td></td><td></td></tr>
               <tr><td>АДМИНИСТРАТИВНЫЙ ИСТЕЦ</td><td>Шафорост Антон Евгеньевич</td><td></td><td></td><td></td><td></td></tr>
               <tr><td>ЗАИНТЕРЕСОВАННОЕ ЛИЦО</td><td>Шафорост Виктория Васильевна</td><td></td><td></td><td></td><td></td></tr>
             </table></div>
             <div align="right">print</div>
           </body>
           </html>
           """;

    private static string BuildSearchPageHtml()
        => """
           <html>
           <head><meta http-equiv="Content-Type" content="text/html; charset=windows-1251"></head>
           <body>
             <form method="post" action="/modules.php">
               <input name="p2_case__CASE_NUMBERSS">
             </form>
           </body>
           </html>
           """;

    private static string BuildSearchResultHtml()
        => """
           <html>
           <head><meta http-equiv="Content-Type" content="text/html; charset=windows-1251"></head>
           <body>
             <table>
               <tr>
                 <td>33а-3390/2026</td>
                 <td><a href="/modules.php?name=sud_delo&amp;srv_num=1&amp;name_op=case&amp;case_id=43326936&amp;case_uid=30d46dc6-6d6c-4514-8aa6-591c3bc63a1a&amp;delo_id=42">дело</a></td>
               </tr>
             </table>
           </body>
           </html>
           """;

    private static string BuildJudicialUidResultHtml()
        => """
           <html>
           <head><meta http-equiv="Content-Type" content="text/html; charset=windows-1251"></head>
           <body>
             <table>
               <tr>
                 <td>27RS0005-01-2025-002659-56</td>
                 <td><a href="/modules.php?name=sud_delo&amp;srv_num=1&amp;name_op=case&amp;case_id=43326936&amp;case_uid=30d46dc6-6d6c-4514-8aa6-591c3bc63a1a&amp;delo_id=42">33а-3390/2026</a></td>
               </tr>
             </table>
           </body>
           </html>
           """;

    private sealed class FixedResponseHandler(Func<HttpRequestMessage, byte[]> resolveBytes) : HttpMessageHandler
    {
        private int _requestCount;

        public int RequestCount => Volatile.Read(ref _requestCount);

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            Interlocked.Increment(ref _requestCount);
            var response = new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = new ByteArrayContent(resolveBytes(request)),
            };
            response.Content.Headers.ContentType = new("text/html")
            {
                CharSet = "windows-1251",
            };
            return Task.FromResult(response);
        }
    }

    private sealed class StatusCodeResponseHandler(HttpStatusCode statusCode) : HttpMessageHandler
    {
        public int RequestCount { get; private set; }

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            RequestCount++;
            return Task.FromResult(new HttpResponseMessage(statusCode)
            {
                Content = new StringContent(string.Empty, Encoding.UTF8, "text/html"),
            });
        }
    }

    private sealed class ThrowingResponseHandler(Func<HttpRequestMessage, Exception> resolveException) : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
            => Task.FromException<HttpResponseMessage>(resolveException(request));
    }

    private sealed class RecordingResponseHandler(Func<HttpRequestMessage, string> resolveHtml) : HttpMessageHandler
    {
        public List<RecordedRequest> Requests { get; } = [];

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            var body = request.Content is null
                ? string.Empty
                : await request.Content.ReadAsStringAsync(cancellationToken);
            Requests.Add(new RecordedRequest(request.Method, request.RequestUri, body));

            var bytes = Encoding.GetEncoding("windows-1251").GetBytes(resolveHtml(request));
            var response = new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = new ByteArrayContent(bytes),
            };
            response.Content.Headers.ContentType = new("text/html")
            {
                CharSet = "windows-1251",
            };
            return response;
        }
    }

    private sealed class RecordingLogger<T> : ILogger<T>
    {
        public List<LogRecord> Records { get; } = [];

        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;

        public bool IsEnabled(LogLevel logLevel) => true;

        public void Log<TState>(
            LogLevel logLevel,
            EventId eventId,
            TState state,
            Exception? exception,
            Func<TState, Exception?, string> formatter)
        {
            var properties = state is IEnumerable<KeyValuePair<string, object?>> values
                ? values.ToDictionary(item => item.Key, item => item.Value, StringComparer.Ordinal)
                : new Dictionary<string, object?>(StringComparer.Ordinal);
            Records.Add(new LogRecord(logLevel, formatter(state, exception), exception, properties));
        }
    }

    private sealed class FixedOptionsSnapshot<T>(T value) : IOptionsSnapshot<T>
        where T : class
    {
        public T Value { get; } = value;

        public T Get(string? name) => Value;
    }

    private sealed record RecordedRequest(HttpMethod Method, Uri? RequestUri, string Body);

    private sealed record LogRecord(
        LogLevel Level,
        string Message,
        Exception? Exception,
        IReadOnlyDictionary<string, object?> Properties);
}
