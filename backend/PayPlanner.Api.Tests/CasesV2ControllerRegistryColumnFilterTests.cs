using System.Globalization;
using System.Net;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services;
using Xunit;

namespace PayPlanner.Api.Tests;

public partial class CasesV2ControllerTests
{
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task RegistryTextAndHearingFiltersShareTheAuthorizedSelectionAcrossPagesAndReports(bool postgres)
    {
        await using var database = postgres ? await modelTemplate.CreateDatabaseAsync() : null;
        await using var db = database is null
            ? await CreateContextAsync()
            : new PostgreSqlPaymentContext(new DbContextOptionsBuilder<PostgreSqlPaymentContext>()
                .UseNpgsql(database.ConnectionString).Options);
        var viewer = await CreateUserAsync(db, "column-viewer@example.test", "Сотрудник");
        var stranger = await CreateUserAsync(db, "column-stranger@example.test", "Другой сотрудник");
        var clientOwner = new Client { Name = "Северный филиал", IsActive = true, ResponsibleUserId = viewer.Id };
        var otherClient = new Client { Name = "Южный филиал", IsActive = true, ResponsibleUserId = viewer.Id };
        var hiddenClient = new Client { Name = "Северный офис", IsActive = true, ResponsibleUserId = stranger.Id };
        var company = new LegalEntity { ShortName = "Компания", FullName = "Северный холдинг", ResponsibleUserId = viewer.Id };
        var localMidnightUtc = new DateTime(2026, 11, 16, 20, 0, 0, DateTimeKind.Utc);
        db.UserSettings.Add(new UserSetting
        {
            UserId = viewer.Id,
            Key = CalendarTimeZoneHelper.UserTimeZoneSettingKey,
            Value = "Europe/Samara",
        });

        ClientCase MakeCase(string suffix) => new()
        {
            CaseNumber = $"EXP_%/{suffix}",
            Title = "Возмещение расходов",
            Client = clientOwner,
            ResponsibleUserId = viewer.Id,
            Status = ClientCaseStatus.Open,
            CourtName = "Арбитражный суд",
            CourtCaseNumber = "А55-123",
            NextHearingAt = localMidnightUtc,
        };

        var first = MakeCase("01");
        var last = MakeCase("02");
        last.Client = null;
        last.LegalEntity = company;
        last.Status = ClientCaseStatus.OnHold;
        last.NextHearingAt = localMidnightUtc.AddDays(1).AddSeconds(-1);
        var wrongNumber = MakeCase("WRONG-NUMBER");
        wrongNumber.CaseNumber = "EXPxx/WRONG-NUMBER";
        var wrongTitle = MakeCase("WRONG-TITLE");
        wrongTitle.Title = "Проценты по договору";
        var wrongClient = MakeCase("WRONG-CLIENT");
        wrongClient.Client = otherClient;
        var wrongCourt = MakeCase("WRONG-COURT");
        wrongCourt.CourtName = "Районный суд";
        var wrongCourtNumber = MakeCase("WRONG-REFERENCE");
        wrongCourtNumber.CourtCaseNumber = "А55-456";
        var early = MakeCase("WRONG-EARLY");
        early.NextHearingAt = localMidnightUtc.AddSeconds(-1);
        var late = MakeCase("WRONG-LATE");
        late.NextHearingAt = localMidnightUtc.AddDays(1);
        var undated = MakeCase("WRONG-MISSING");
        undated.NextHearingAt = null;
        var hidden = MakeCase("WRONG-HIDDEN");
        hidden.Client = hiddenClient;
        hidden.ResponsibleUserId = stranger.Id;
        db.ClientCases.AddRange(first, last, wrongNumber, wrongTitle, wrongClient, wrongCourt, wrongCourtNumber, early, late, undated, hidden);
        await db.SaveChangesAsync();

        var pdf = new FakeInvoiceDocumentPdfService("pdf");
        using var server = CourtSearchServer(db, viewer, new CourtSearchProvider(() => Task.CompletedTask), pdf);
        using var client = server.CreateClient();
        client.DefaultRequestHeaders.Add("X-Court-Search-User", viewer.Id.ToString(CultureInfo.InvariantCulture));
        static string Encode(string value) => Uri.EscapeDataString(value);
        var filters = $"caseNumber={Encode(" EXP_%/ ")}&caseTitle={Encode("Возмещение")}&clientName={Encode("Северный")}" +
            $"&courtName={Encode("Арбитражный")}&courtCaseNumber={Encode("А55-123")}" +
            "&hearingFrom=2026-11-17&hearingTo=2026-11-17&sortBy=caseNumber&sortDir=asc";

        for (var page = 1; page <= 2; page++)
        {
            using var response = await client.GetAsync($"/api/v2/cases?{filters}&includeStatusSummary=true&page={page}&pageSize=1");
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            using var body = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
            Assert.Equal(2, body.RootElement.GetProperty("total").GetInt32());
            var statusCounts = body.RootElement.GetProperty("statusCounts");
            Assert.Equal(2, statusCounts.EnumerateObject().Count());
            Assert.Equal(1, statusCounts.GetProperty("Open").GetInt32());
            Assert.Equal(1, statusCounts.GetProperty("OnHold").GetInt32());
            var row = Assert.Single(body.RootElement.GetProperty("items").EnumerateArray());
            Assert.Equal($"EXP_%/0{page}", row.GetProperty("caseNumber").GetString());
        }

        using (var response = await client.GetAsync($"/api/v2/cases?{filters}&status=OnHold&includeStatusSummary=true"))
        {
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            using var body = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
            var status = Assert.Single(body.RootElement.GetProperty("statusCounts").EnumerateObject());
            Assert.Equal("OnHold", status.Name);
            Assert.Equal(1, status.Value.GetInt32());
            Assert.Equal(1, body.RootElement.GetProperty("total").GetInt32());
        }

        foreach (var route in new[] { "export.csv", "export.xls", "print", "export.pdf" })
        {
            using var response = await client.GetAsync($"/api/v2/cases/{route}?{filters}");
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            var content = await response.Content.ReadAsStringAsync();
            var report = route == "export.pdf" ? pdf.LastHtml : content;
            Assert.Contains("EXP_%/01", report);
            Assert.Contains("EXP_%/02", report);
            Assert.True(report.IndexOf("EXP_%/01", StringComparison.Ordinal) < report.IndexOf("EXP_%/02", StringComparison.Ordinal));
            Assert.DoesNotContain("WRONG-", report);
        }

        foreach (var route in new[] { "", "/export.csv", "/export.xls", "/print", "/export.pdf" })
        {
            using var response = await client.GetAsync($"/api/v2/cases{route}?hearingFrom=2026-11-18&hearingTo=2026-11-17");
            Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        }
    }
}
