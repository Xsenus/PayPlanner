using System.Globalization;
using System.Net;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using Xunit;

namespace PayPlanner.Api.Tests;

public partial class CasesV2ControllerTests
{
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task RegistryResponsibleFilterCombinesAssigneesAndPreservesDepartmentScope(bool postgres)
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
        var actor = await CreateUserAsync(db, "case-registry-actor@example.test", "Первый юрист", DataVisibilityScope.Department);
        var colleague = await CreateUserAsync(db, "case-registry-colleague@example.test", "Второй юрист");
        var unselected = await CreateUserAsync(db, "case-registry-unselected@example.test", "Третий юрист");
        var outsider = await CreateUserAsync(db, "case-registry-outsider@example.test", "Юрист другого отдела");
        foreach (var user in new[] { actor, colleague, unselected })
        {
            user.DepartmentId = department.Id;
            user.Department = department.Name;
        }
        outsider.DepartmentId = otherDepartment.Id;
        outsider.Department = otherDepartment.Name;

        var visibleClient = new Client { Name = "Клиент отдела", IsActive = true, ResponsibleUserId = actor.Id };
        var hiddenClient = new Client { Name = "Клиент другого отдела", IsActive = true, ResponsibleUserId = outsider.Id };
        ClientCase Case(string number, User? responsible, string title = "Дело по договору",
            ClientCaseStatus status = ClientCaseStatus.Open, bool restricted = false) => new()
            {
                CaseNumber = number,
                Title = title,
                Client = responsible == outsider ? hiddenClient : visibleClient,
                ResponsibleUserId = responsible?.Id,
                Status = status,
                IsHiddenFromExecutor = restricted,
            };
        db.ClientCases.AddRange(
            Case("MATCH-FIRST", actor),
            Case("MATCH-SECOND", colleague),
            Case("NOT-SELECTED", unselected),
            Case("NO-ASSIGNEE", null),
            Case("WRONG-TITLE", actor, "Дело другого типа"),
            Case("CLOSED", colleague, status: ClientCaseStatus.Closed),
            Case("OTHER-DEPARTMENT", outsider),
            Case("RESTRICTED", colleague, restricted: true));
        await db.SaveChangesAsync();

        using var server = CourtSearchServer(db, actor, new CourtSearchProvider(() => Task.CompletedTask));
        using var client = server.CreateClient();
        client.DefaultRequestHeaders.Add("X-Court-Search-User", actor.Id.ToString(CultureInfo.InvariantCulture));
        var common = $"status=Open&search={Uri.EscapeDataString("договору")}&sortBy=caseNumber&sortDir=asc";
        var selected = new[] { colleague.Id, actor.Id, outsider.Id, colleague.Id };
        var selection = string.Join("&", selected.Select(id => $"responsibleUserIds={id}"));
        var filtered = $"{common}&{selection}";
        async Task<string[]> ReadAsync(string query, int total)
        {
            using var response = await client.GetAsync($"/api/v2/cases?{query}");
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            using var body = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
            Assert.Equal(total, body.RootElement.GetProperty("total").GetInt32());
            return body.RootElement.GetProperty("items").EnumerateArray()
                .Select(row => row.GetProperty("caseNumber").GetString()!).ToArray();
        }

        Assert.Equal(["MATCH-FIRST", "MATCH-SECOND", "NO-ASSIGNEE", "NOT-SELECTED"], await ReadAsync(common, 4));
        Assert.Equal(["MATCH-FIRST"], await ReadAsync($"{filtered}&page=1&pageSize=1", 2));
        Assert.Equal(["MATCH-SECOND"], await ReadAsync($"{filtered}&page=2&pageSize=1", 2));
        Assert.Equal(["MATCH-FIRST"], await ReadAsync($"{common}&responsibleUserId={actor.Id}", 1));
        Assert.Equal(["MATCH-FIRST"], await ReadAsync($"{filtered}&responsibleUserId={actor.Id}", 1));

        foreach (var route in new[] { "export.csv", "export.xls", "print" })
        {
            using var response = await client.GetAsync($"/api/v2/cases/{route}?{filtered}");
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            AssertMatchingReport(await response.Content.ReadAsStringAsync());
        }
        var pdfService = new FakeInvoiceDocumentPdfService("pdf");
        var controller = CreateController(db, actor, pdfService: pdfService);
        var pdf = await controller.ExportRegistryPdf(null, null, ClientCaseStatus.Open, "договору", null, null, null,
            null, null, null, null, "caseNumber", "asc", refinements: new CaseRegistryRefinements { ResponsibleUserIds = selected });
        await using var pdfContent = Assert.IsType<FileStreamResult>(pdf).FileStream;
        AssertMatchingReport(pdfService.LastHtml);

        foreach (var route in new[] { "", "/export.csv", "/export.xls", "/export.pdf", "/print" })
        {
            using var invalid = await client.GetAsync($"/api/v2/cases{route}?responsibleUserIds=0");
            Assert.Equal(HttpStatusCode.BadRequest, invalid.StatusCode);
        }
        var tooMany = string.Join("&", Enumerable.Repeat($"responsibleUserIds={actor.Id}", 501));
        using var oversized = await client.GetAsync($"/api/v2/cases?{tooMany}");
        Assert.Equal(HttpStatusCode.BadRequest, oversized.StatusCode);

        static void AssertMatchingReport(string report)
        {
            Assert.Contains("MATCH-FIRST", report);
            Assert.Contains("MATCH-SECOND", report);
            Assert.True(report.IndexOf("MATCH-FIRST", StringComparison.Ordinal) < report.IndexOf("MATCH-SECOND", StringComparison.Ordinal));
            foreach (var excluded in new[] { "NOT-SELECTED", "NO-ASSIGNEE", "WRONG-TITLE", "CLOSED", "OTHER-DEPARTMENT", "RESTRICTED" })
            {
                Assert.DoesNotContain(excluded, report);
            }
        }
    }
}
