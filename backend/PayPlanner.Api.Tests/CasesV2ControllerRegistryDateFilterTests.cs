using System.Globalization;
using System.Net;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Services;
using Xunit;

namespace PayPlanner.Api.Tests;

public partial class CasesV2ControllerTests
{
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task RegistryCreationAndUpdateDatesFilterVisiblePagesAndReports(bool postgres)
    {
        await using var database = postgres ? await modelTemplate.CreateDatabaseAsync() : null;
        await using var db = database is null
            ? await CreateContextAsync()
            : new PostgreSqlPaymentContext(new DbContextOptionsBuilder<PostgreSqlPaymentContext>()
                .UseNpgsql(database.ConnectionString).Options);
        var viewer = await CreateUserAsync(db, "date-viewer@example.test", "Сотрудник");
        var stranger = await CreateUserAsync(db, "date-stranger@example.test", "Другой сотрудник");
        var ownClient = new Client { Name = "Свой клиент", IsActive = true, ResponsibleUserId = viewer.Id };
        var otherClient = new Client { Name = "Другой клиент", IsActive = true, ResponsibleUserId = stranger.Id };
        var day = new DateOnly(2026, 11, 17);
        var creationStart = day.ToDateTime(TimeOnly.MinValue, DateTimeKind.Utc);
        var profileStart = creationStart.AddHours(-4);
        db.UserSettings.Add(new UserSetting
        {
            UserId = viewer.Id,
            Key = CalendarTimeZoneHelper.UserTimeZoneSettingKey,
            Value = "Europe/Samara",
        });
        ClientCase Case(string number, DateTime created, Client? client = null) => new()
        {
            CaseNumber = number,
            Title = number,
            Client = client ?? ownClient,
            ResponsibleUserId = (client ?? ownClient).ResponsibleUserId,
            Status = ClientCaseStatus.Open,
            CreatedAt = created,
            StartDate = creationStart,
            DueDate = creationStart,
        };

        var rows = new (ClientCase Case, DateTime? Updated)[]
        {
            (Case("MATCH-FIRST", creationStart), profileStart),
            (Case("MATCH-LAST", creationStart.AddDays(1).AddSeconds(-1)), profileStart.AddDays(1).AddSeconds(-1)),
            (Case("CREATED-EARLY", creationStart.AddSeconds(-1)), profileStart),
            (Case("CREATED-LATE", creationStart.AddDays(1)), profileStart),
            (Case("UPDATED-EARLY", creationStart), profileStart.AddSeconds(-1)),
            (Case("UPDATED-LATE", creationStart), profileStart.AddDays(1)),
            (Case("NO-UPDATE", creationStart), null),
            (Case("HIDDEN-CASE", creationStart, otherClient), profileStart),
        };
        db.ClientCases.AddRange(rows.Select(row => row.Case));
        await db.SaveChangesAsync();
        foreach (var row in rows)
        {
            Assert.Equal(1, await db.ClientCases.Where(item => item.Id == row.Case.Id)
                .ExecuteUpdateAsync(update => update.SetProperty(item => EF.Property<DateTime?>(item, "UpdatedAt"), row.Updated)));
        }

        using var server = CourtSearchServer(db, viewer, new CourtSearchProvider(() => Task.CompletedTask));
        using var client = server.CreateClient();
        client.DefaultRequestHeaders.Add("X-Court-Search-User", viewer.Id.ToString(CultureInfo.InvariantCulture));
        const string created = "createdFrom=2026-11-17&createdTo=2026-11-17";
        const string updated = "updatedFrom=2026-11-17&updatedTo=2026-11-17";
        const string filters = $"{created}&{updated}&sortBy=caseNumber&sortDir=asc";
        async Task<string[]> ReadAsync(string query, int total)
        {
            using var response = await client.GetAsync($"/api/v2/cases?{query}");
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            using var body = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
            Assert.Equal(total, body.RootElement.GetProperty("total").GetInt32());
            return body.RootElement.GetProperty("items").EnumerateArray()
                .Select(row => row.GetProperty("caseNumber").GetString()!).ToArray();
        }

        Assert.Equal(["MATCH-FIRST"], await ReadAsync($"{filters}&page=1&pageSize=1", 2));
        Assert.Equal(["MATCH-LAST"], await ReadAsync($"{filters}&page=2&pageSize=1", 2));
        Assert.Contains("NO-UPDATE", await ReadAsync(created, 5));
        Assert.Contains("CREATED-EARLY", await ReadAsync(updated, 4));
        Assert.DoesNotContain("NO-UPDATE", await ReadAsync("updatedTo=9999-12-31", 6));
        Assert.Contains("CREATED-LATE", await ReadAsync("createdTo=9999-12-31", 7));

        foreach (var route in new[] { "export.csv", "export.xls", "print" })
        {
            using var response = await client.GetAsync($"/api/v2/cases/{route}?{filters}");
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            AssertMatchingReport(await response.Content.ReadAsStringAsync());
        }

        var pdfService = new FakeInvoiceDocumentPdfService("pdf");
        var controller = CreateController(db, viewer, pdfService: pdfService);
        var pdf = await controller.ExportRegistryPdf(null, null, null, null, null, null, null, null,
            null, null, null, "caseNumber", "asc",
            refinements: new CaseRegistryRefinements { CreatedFrom = day, CreatedTo = day, UpdatedFrom = day, UpdatedTo = day });
        await using var pdfContent = Assert.IsType<FileStreamResult>(pdf).FileStream;
        AssertMatchingReport(pdfService.LastHtml);

        foreach (var route in new[] { "", "/export.csv", "/export.xls", "/export.pdf", "/print" })
        {
            using var invalidCreation = await client.GetAsync($"/api/v2/cases{route}?createdFrom=2026-11-18&createdTo=2026-11-17");
            using var invalidUpdate = await client.GetAsync($"/api/v2/cases{route}?updatedFrom=2026-11-18&updatedTo=2026-11-17");
            Assert.Equal(HttpStatusCode.BadRequest, invalidCreation.StatusCode);
            Assert.Equal(HttpStatusCode.BadRequest, invalidUpdate.StatusCode);
        }
        using var impossibleDate = await client.GetAsync("/api/v2/cases?updatedTo=2026-11-31");
        Assert.Equal(HttpStatusCode.BadRequest, impossibleDate.StatusCode);

        static void AssertMatchingReport(string report)
        {
            Assert.Contains("MATCH-FIRST", report);
            Assert.Contains("MATCH-LAST", report);
            Assert.True(report.IndexOf("MATCH-FIRST", StringComparison.Ordinal) < report.IndexOf("MATCH-LAST", StringComparison.Ordinal));
            foreach (var excluded in new[] { "CREATED-EARLY", "CREATED-LATE", "UPDATED-EARLY", "UPDATED-LATE", "NO-UPDATE", "HIDDEN-CASE" })
            {
                Assert.DoesNotContain(excluded, report);
            }
        }
    }
}
