using System.Globalization;
using System.Net;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using Xunit;

namespace PayPlanner.Api.Tests;

public partial class CasesV2ControllerTests
{
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task RegistryCourtCaseNumberSortKeepsVisiblePagesAndReportOrder(bool postgres)
    {
        await using var database = postgres ? await modelTemplate.CreateDatabaseAsync() : null;
        await using var db = database is null
            ? await CreateContextAsync()
            : new PostgreSqlPaymentContext(new DbContextOptionsBuilder<PostgreSqlPaymentContext>()
                .UseNpgsql(database.ConnectionString).Options);
        var department = new DepartmentDictionaryItem { Name = "Судебный отдел", IsActive = true };
        var otherDepartment = new DepartmentDictionaryItem { Name = "Другой отдел", IsActive = true };
        db.Departments.AddRange(department, otherDepartment);
        await db.SaveChangesAsync();

        var actor = await CreateUserAsync(db, "registry-court-sort@example.test", "Юрист", DataVisibilityScope.Department);
        actor.DepartmentId = department.Id;
        actor.Department = department.Name;
        var outsider = await CreateUserAsync(db, "registry-court-sort-outsider@example.test", "Юрист другого отдела");
        outsider.DepartmentId = otherDepartment.Id;
        outsider.Department = otherDepartment.Name;
        var client = new Client { Name = "Клиент отдела", IsActive = true, ResponsibleUserId = actor.Id };
        var otherClient = new Client { Name = "Клиент другого отдела", IsActive = true, ResponsibleUserId = outsider.Id };

        ClientCase NewCase(string number, string courtNumber, string courtName, Client owner) => new()
        {
            CaseNumber = number,
            CourtCaseNumber = courtNumber,
            CourtName = courtName,
            Title = number,
            Client = owner,
            ResponsibleUserId = owner.ResponsibleUserId,
            Status = ClientCaseStatus.Open,
        };

        var first = NewCase("CRM-040", "А55-010/2026", "Суд 3", client);
        var firstTie = NewCase("CRM-030", "А55-020/2026", "Суд 2", client);
        var secondTie = NewCase("CRM-020", "А55-020/2026", "Суд 1", client);
        var whitespace = NewCase("CRM-010", " ", "Суд 4", client);
        var empty = NewCase("CRM-000", "", "Суд 5", client);
        var hidden = NewCase("HIDDEN-COURT-NUMBER", "А55-000/2026", "Суд 0", otherClient);
        db.ClientCases.AddRange(first, firstTie, secondTie, whitespace, empty, hidden);
        await db.SaveChangesAsync();

        var tied = new[] { firstTie, secondTie }.OrderBy(item => item.Id).ToArray();
        var blanks = new[] { whitespace, empty }.OrderBy(item => item.Id).ToArray();
        using var server = CourtSearchServer(db, actor, new CourtSearchProvider(() => Task.CompletedTask));
        using var http = server.CreateClient();
        http.DefaultRequestHeaders.Add("X-Court-Search-User", actor.Id.ToString(CultureInfo.InvariantCulture));

        async Task<string[]> ReadPageAsync(string sortBy, string sortDir, int page)
        {
            using var response = await http.GetAsync($"/api/v2/cases?sortBy={sortBy}&sortDir={sortDir}&page={page}&pageSize=2");
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            using var body = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
            Assert.Equal(5, body.RootElement.GetProperty("total").GetInt32());
            return body.RootElement.GetProperty("items").EnumerateArray()
                .Select(item => item.GetProperty("caseNumber").GetString()!).ToArray();
        }

        Assert.Equal([first.CaseNumber, tied[0].CaseNumber], await ReadPageAsync("courtCaseNumber", "asc", 1));
        Assert.Equal([tied[1].CaseNumber, blanks[0].CaseNumber], await ReadPageAsync("courtCaseNumber", "asc", 2));
        Assert.Equal([blanks[1].CaseNumber], await ReadPageAsync("courtCaseNumber", "asc", 3));
        Assert.Equal(tied.Select(item => item.CaseNumber), await ReadPageAsync("courtCaseNumber", "desc", 1));
        Assert.Equal([first.CaseNumber, blanks[0].CaseNumber], await ReadPageAsync("courtCaseNumber", "desc", 2));
        Assert.Equal([blanks[1].CaseNumber], await ReadPageAsync("courtCaseNumber", "desc", 3));
        Assert.Equal([empty.CaseNumber, whitespace.CaseNumber], await ReadPageAsync("caseNumber", "asc", 1));
        Assert.Equal([secondTie.CaseNumber, firstTie.CaseNumber], await ReadPageAsync("court", "asc", 1));

        foreach (var route in new[] { "export.csv", "export.xls", "print" })
        {
            using var response = await http.GetAsync($"/api/v2/cases/{route}?sortBy=courtCaseNumber&sortDir=desc");
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            AssertReportOrder(await response.Content.ReadAsStringAsync());
        }

        var pdfService = new FakeInvoiceDocumentPdfService("pdf");
        var controller = CreateController(db, actor, pdfService: pdfService);
        var pdf = await controller.ExportRegistryPdf(null, null, null, null, null, null, null,
            null, null, null, null, "courtCaseNumber", "desc");
        await using var pdfContent = Assert.IsType<FileStreamResult>(pdf).FileStream;
        AssertReportOrder(pdfService.LastHtml);

        void AssertReportOrder(string report)
        {
            Assert.DoesNotContain(hidden.CaseNumber, report);
            var previous = -1;
            foreach (var item in tied.Append(first).Concat(blanks))
            {
                var position = report.IndexOf(item.CaseNumber, StringComparison.Ordinal);
                Assert.True(position > previous, $"Expected {item.CaseNumber} after position {previous}.");
                previous = position;
            }
        }
    }
}
