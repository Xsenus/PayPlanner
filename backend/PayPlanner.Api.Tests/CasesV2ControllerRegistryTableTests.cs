using System.Globalization;
using System.Net;
using System.Net.Http.Json;
using System.Reflection;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Xml;
using System.Xml.Linq;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Controllers.V2;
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
    public async Task RegistryUsesPostedAccrualInFinancialFiltersAndExport(bool postgres)
    {
        await using var database = postgres ? await modelTemplate.CreateDatabaseAsync() : null;
        await using var db = database is null
            ? await CreateContextAsync()
            : new PostgreSqlPaymentContext(new DbContextOptionsBuilder<PostgreSqlPaymentContext>()
                .UseNpgsql(database.ConnectionString).Options);
        var viewer = await CreateUserAsync(db, "registry-accrual-viewer@example.test", "Сотрудник");
        await GrantSectionPermissionAsync(db, viewer, RolePermissionCatalog.Cases, viewScope: DataVisibilityScope.Own);
        await GrantSectionPermissionAsync(db, viewer, RolePermissionCatalog.Payments, viewScope: DataVisibilityScope.Own);
        var date = new DateTime(2026, 11, 19, 0, 0, 0, DateTimeKind.Utc);
        var contract = new Contract { Number = "REGISTRY-REVERSAL", Date = date, Status = ContractStatus.Concluded };
        db.Contracts.Add(contract);
        await db.SaveChangesAsync();
        var document = await TerminationEvidenceTestData.AddDocumentAsync(db, contract.Id);
        document.ClientCase.CaseNumber = "REVERSAL-001";
        document.ClientCase.ResponsibleUserId = viewer.Id;
        document.ClientCase.Client!.ResponsibleUserId = viewer.Id;
        var invoice = new Invoice { Number = "REGISTRY-INVOICE", Date = date };
        var payment = new Payment
        {
            Invoice = invoice,
            ContractId = contract.Id,
            ClientId = document.ClientCase.ClientId,
            ClientCaseId = document.ClientCaseId,
            Date = date,
            PlannedDate = date,
            Amount = 100m,
            PaidAmount = 75m,
            Type = PaymentType.Income,
            DocumentKind = DocumentKind.Invoice,
            Status = PaymentStatus.Pending,
        };
        var process = new ContractTerminationProcess
        {
            Id = Guid.NewGuid(),
            Version = Guid.NewGuid(),
            ContractId = contract.Id,
            TerminationDate = date,
            ConfirmationCaseId = document.ClientCaseId,
            ConfirmationDocumentId = document.Id,
            ConfirmationDocumentVersion = document.Version,
            CreatedAtUtc = date,
            UpdatedAtUtc = date,
        };
        db.AddRange(payment, process);
        await db.SaveChangesAsync();
        db.InvoiceAccrualReversals.Add(new InvoiceAccrualReversal
        {
            Id = Guid.NewGuid(),
            InvoiceId = invoice.Id,
            InvoicePaymentId = payment.Id,
            TerminationProcessId = process.Id,
            BasisDocumentId = document.Id,
            BasisDocumentVersion = document.Version,
            EffectiveDate = date,
            Reason = "Частичное сторно",
            ActorUserId = viewer.Id,
            PostedAtUtc = date,
            Lines =
            [
                new InvoiceAccrualReversalLine
                {
                    SourcePaymentId = payment.Id,
                    OriginalAccrualMinor = 10000,
                    RecordedPaymentsMinor = 7500,
                    AdjustmentMinor = -2500,
                },
            ],
        });
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        using var server = CourtSearchServer(db, viewer, new CourtSearchProvider(() => Task.CompletedTask));
        using var client = server.CreateClient();
        client.DefaultRequestHeaders.Add("X-Court-Search-User", viewer.Id.ToString(CultureInfo.InvariantCulture));
        const string filter = "caseNumber=REVERSAL-001&minIncomeTotal=75&maxIncomeTotal=75&minDebt=0&maxDebt=0";
        using var list = await client.GetAsync($"/api/v2/cases?{filter}");
        Assert.Equal(HttpStatusCode.OK, list.StatusCode);
        using var body = JsonDocument.Parse(await list.Content.ReadAsStringAsync());
        var row = Assert.Single(body.RootElement.GetProperty("items").EnumerateArray());
        Assert.Equal(75m, row.GetProperty("incomeTotal").GetDecimal());
        Assert.Equal(75m, row.GetProperty("incomePaid").GetDecimal());
        Assert.Equal(0m, row.GetProperty("incomeOutstanding").GetDecimal());

        using var csv = await client.GetAsync($"/api/v2/cases/export.csv?{filter}");
        Assert.Equal(HttpStatusCode.OK, csv.StatusCode);
        using var csvReader = new StringReader(await csv.Content.ReadAsStringAsync());
        Assert.NotNull(csvReader.ReadLine());
        var rowText = Assert.IsType<string>(csvReader.ReadLine());
        Assert.StartsWith("\"REVERSAL-001\";", rowText);
        var amounts = rowText.Split(';').Skip(16).Take(3).Select(value => value.Trim('"'));
        Assert.Equal(new[] { 75m, 75m, 0m }.Select(value => value.ToString("N2", CultureInfo.GetCultureInfo("ru-RU")) + " ₽"), amounts);
        Assert.Null(csvReader.ReadLine());
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task RegistryUsesIndependentContractVisibilityForColumnsFiltersAndReports(bool postgres)
    {
        await using var database = postgres ? await modelTemplate.CreateDatabaseAsync() : null;
        await using var db = database is null
            ? await CreateContextAsync()
            : new PostgreSqlPaymentContext(new DbContextOptionsBuilder<PostgreSqlPaymentContext>()
                .UseNpgsql(database.ConnectionString).Options);
        var viewer = await CreateUserAsync(db, "registry-contract-viewer@example.test", "Сотрудник");
        var stranger = await CreateUserAsync(db, "registry-contract-hidden@example.test", "Другой сотрудник");
        await GrantSectionPermissionAsync(db, viewer, RolePermissionCatalog.Cases, viewScope: DataVisibilityScope.Own);
        await GrantSectionPermissionAsync(db, viewer, RolePermissionCatalog.Contracts, viewScope: DataVisibilityScope.Own);
        await GrantSectionPermissionAsync(db, viewer, RolePermissionCatalog.Payments, viewScope: DataVisibilityScope.Own);
        var owner = new Client { Name = "Клиент", IsActive = true, ResponsibleUserId = viewer.Id };
        var otherOwner = new Client { Name = "Другой клиент", IsActive = true, ResponsibleUserId = stranger.Id };
        ClientCase MakeCase(string number) => new()
        {
            CaseNumber = number,
            Title = number,
            Client = owner,
            ResponsibleUserId = viewer.Id,
        };
        var first = MakeCase("CASE-ALPHA");
        var second = MakeCase("CASE-BETA");
        var blank = MakeCase("CASE-HIDDEN-CONTRACT");
        static Contract MakeContract(string number, Client owner, ClientCase clientCase) => new()
        {
            Number = number,
            Date = new DateTime(2026, 11, 19, 0, 0, 0, DateTimeKind.Utc),
            ClientContracts = [new ClientContract { Client = owner }],
            ClientCaseContracts = [new ClientCaseContract { ClientCase = clientCase }],
        };
        db.Contracts.AddRange(MakeContract("ДОГ-020", owner, first), MakeContract("ДОГ-010", owner, second),
            MakeContract("ДОГ-011", owner, second), MakeContract("DOC-SECRET-A", otherOwner, first),
            MakeContract("DOC-SECRET-B", otherOwner, blank));
        await db.SaveChangesAsync();

        var contractFilter = Uri.EscapeDataString("дог-020");
        var pdf = new FakeInvoiceDocumentPdfService("pdf");
        using var server = CourtSearchServer(db, viewer, new CourtSearchProvider(() => Task.CompletedTask), pdf);
        using var client = server.CreateClient();
        client.DefaultRequestHeaders.Add("X-Court-Search-User", viewer.Id.ToString(CultureInfo.InvariantCulture));
        using (var list = await client.GetAsync("/api/v2/cases?includeContractNumbers=true&sortBy=contractNumber&sortDir=asc"))
        {
            Assert.Equal(HttpStatusCode.OK, list.StatusCode);
            using var content = JsonDocument.Parse(await list.Content.ReadAsStringAsync());
            var rows = content.RootElement.GetProperty("items").EnumerateArray().ToArray();
            Assert.Equal(new[] { "CASE-BETA", "CASE-ALPHA", "CASE-HIDDEN-CONTRACT" },
                rows.Select(row => row.GetProperty("caseNumber").GetString()));
            Assert.Equal(new[] { "ДОГ-010", "ДОГ-011" }, rows[0].GetProperty("registryContractNumbers").EnumerateArray().Select(number => number.GetString()));
            Assert.Equal("ДОГ-020", Assert.Single(rows[1].GetProperty("registryContractNumbers").EnumerateArray()).GetString());
            Assert.Empty(rows[2].GetProperty("registryContractNumbers").EnumerateArray());
        }

        foreach (var route in new[] { "export.csv", "export.xls", "print", "export.pdf" })
        {
            using var response = await client.GetAsync($"/api/v2/cases/{route}?contractNumber={contractFilter}");
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            var body = await response.Content.ReadAsStringAsync();
            var report = route == "export.pdf" ? pdf.LastHtml : body;
            Assert.Contains("CASE-ALPHA", report);
            Assert.Contains("ДОГ-020", report);
            Assert.DoesNotContain("CASE-BETA", report);
            Assert.DoesNotContain("CASE-HIDDEN-CONTRACT", report);
            Assert.DoesNotContain("DOC-SECRET-", report);
        }

        using (var configuredPrint = await client.GetAsync(
            $"/api/v2/cases/print?contractNumber={contractFilter}&printColumns=contractNumber&printColumns=caseNumber&printColumns=actions"))
        {
            Assert.Equal(HttpStatusCode.OK, configuredPrint.StatusCode);
            var html = await configuredPrint.Content.ReadAsStringAsync();
            Assert.Contains("<thead><tr><th>Договоры</th><th>№ дела</th></tr></thead>", html);
            Assert.Contains("<tr><td>ДОГ-020</td><td>CASE-ALPHA</td></tr>", html);
            Assert.DoesNotContain("DOC-SECRET-", html);
            Assert.DoesNotContain("Гонорар", html);
            Assert.DoesNotContain("Действия", html);
        }

        using (var financialPrint = await client.GetAsync(
            $"/api/v2/cases/print?contractNumber={contractFilter}&printColumns=caseNumber&printColumns=incomePaid"))
        {
            Assert.Equal(HttpStatusCode.OK, financialPrint.StatusCode);
            var html = await financialPrint.Content.ReadAsStringAsync();
            Assert.Contains("<th>Оплачено (доступные платежи)</th>", html);
            Assert.Contains("<div><span>Оплачено (доступные платежи)</span>", html);
            Assert.DoesNotContain("Гонорар", html);
            Assert.DoesNotContain("Счета (доступные)", html);
        }

        using var matchingSelection = await client.GetAsync($"/api/v2/cases?contractNumber={contractFilter}&includeSelectionIds=true");
        Assert.Equal(HttpStatusCode.OK, matchingSelection.StatusCode);
        using var selected = JsonDocument.Parse(await matchingSelection.Content.ReadAsStringAsync());
        Assert.Equal(first.Id, Assert.Single(selected.RootElement.GetProperty("selectionIds").EnumerateArray()).GetInt32());
        using var hiddenContract = await client.GetAsync("/api/v2/cases?contractNumber=doc-secret");
        Assert.Equal(HttpStatusCode.OK, hiddenContract.StatusCode);
        using var hidden = JsonDocument.Parse(await hiddenContract.Content.ReadAsStringAsync());
        Assert.Equal(0, hidden.RootElement.GetProperty("total").GetInt32());

        await GrantSectionPermissionAsync(db, viewer, RolePermissionCatalog.Contracts, canView: false);
        using var denied = await client.GetAsync($"/api/v2/cases?includeContractNumbers=true&contractNumber={contractFilter}&sortBy=contractNumber");
        Assert.Equal(HttpStatusCode.OK, denied.StatusCode);
        var deniedText = await denied.Content.ReadAsStringAsync();
        Assert.DoesNotContain("ДОГ-020", deniedText);
        Assert.DoesNotContain("DOC-", deniedText);
        using var deniedData = JsonDocument.Parse(deniedText);
        Assert.Equal(3, deniedData.RootElement.GetProperty("total").GetInt32());
        Assert.All(deniedData.RootElement.GetProperty("items").EnumerateArray(),
            row => Assert.False(row.TryGetProperty("registryContractNumbers", out _)));

        await GrantSectionPermissionAsync(db, viewer, RolePermissionCatalog.Payments, canView: false);
        using var unauthorizedColumns = await client.GetAsync(
            "/api/v2/cases/print?printColumns=contractNumber&printColumns=feeAmount&printColumns=actions");
        Assert.Equal(HttpStatusCode.OK, unauthorizedColumns.StatusCode);
        var safeHtml = await unauthorizedColumns.Content.ReadAsStringAsync();
        Assert.Contains("<thead><tr><th>№ дела</th></tr></thead>", safeHtml);
        Assert.DoesNotContain("Договоры", safeHtml);
        Assert.DoesNotContain("DOC-", safeHtml);
        Assert.DoesNotContain("Гонорар", safeHtml);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task RegistrySelectedExportsRevalidateExportPermissionAndTheFixedSelection(bool postgres)
    {
        await using var database = postgres ? await modelTemplate.CreateDatabaseAsync() : null;
        await using var db = database is null
            ? await CreateContextAsync()
            : new PostgreSqlPaymentContext(new DbContextOptionsBuilder<PostgreSqlPaymentContext>()
                .UseNpgsql(database.ConnectionString).Options);
        var viewer = await CreateUserAsync(db, "selected-csv-viewer@example.test", "Экспорт");
        var stranger = await CreateUserAsync(db, "selected-csv-stranger@example.test", "Другой отдел");
        await GrantSectionPermissionAsync(db, viewer, RolePermissionCatalog.Cases, canEdit: false, viewScope: DataVisibilityScope.Own);
        var localClient = new Client { Name = "Клиент", IsActive = true, ResponsibleUserId = viewer.Id };
        var foreignClient = new Client { Name = "Скрытый клиент", IsActive = true, ResponsibleUserId = stranger.Id };
        static ClientCase MakeCase(string number, Client client) => new()
        {
            CaseNumber = number,
            Title = number,
            Client = client,
            ResponsibleUserId = client.ResponsibleUserId,
            Status = ClientCaseStatus.Open,
        };
        var one = MakeCase("SELECTED-01", localClient);
        var two = MakeCase("SELECTED-02", localClient);
        var skipped = MakeCase("UNCHOSEN-03", localClient);
        var hidden = MakeCase("HIDDEN-04", foreignClient);
        db.ClientCases.AddRange(one, two, skipped, hidden);
        await db.SaveChangesAsync();

        var pdf = new FakeInvoiceDocumentPdfService("pdf");
        using var server = CourtSearchServer(db, viewer, new CourtSearchProvider(() => Task.CompletedTask), pdf);
        using var client = server.CreateClient();
        client.DefaultRequestHeaders.Add("X-Court-Search-User", viewer.Id.ToString(CultureInfo.InvariantCulture));
        const string selectRoute = "/api/v2/cases?includeSelectionIds=true&sortBy=caseNumber&sortDir=asc";
        using (var available = await client.GetAsync(selectRoute))
        {
            Assert.Equal(HttpStatusCode.OK, available.StatusCode);
            using var body = JsonDocument.Parse(await available.Content.ReadAsStringAsync());
            Assert.Empty(body.RootElement.GetProperty("items").EnumerateArray());
            Assert.Equal(new[] { one.Id, two.Id, skipped.Id },
                body.RootElement.GetProperty("selectionIds").EnumerateArray().Select(id => id.GetInt32()));
        }

        const string route = "/api/v2/cases/export-selected";
        var selection = new { ids = new[] { hidden.Id, two.Id, one.Id, two.Id }, sortBy = "caseNumber", sortDir = "asc" };
        var formats = new[] { (Extension: "csv", Mime: "text/csv"), (Extension: "xls", Mime: "application/vnd.ms-excel"), (Extension: "pdf", Mime: "application/pdf") };
        foreach (var (extension, mime) in formats)
        {
            using var response = await client.PostAsJsonAsync($"{route}.{extension}", selection);
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            Assert.Equal(mime, response.Content.Headers.ContentType?.MediaType);
            Assert.StartsWith("cases-registry-selected-", response.Content.Headers.ContentDisposition?.FileNameStar);
            Assert.EndsWith($".{extension}", response.Content.Headers.ContentDisposition?.FileNameStar);
            var body = await response.Content.ReadAsStringAsync();
            var report = extension == "pdf" ? pdf.LastHtml : body;
            var numbers = Regex.Matches(report, @"SELECTED-0[12]").Select(match => match.Value).Distinct(StringComparer.Ordinal);
            Assert.Equal(new[] { "SELECTED-01", "SELECTED-02" }, numbers);
            Assert.DoesNotContain("UNCHOSEN-", report);
            Assert.DoesNotContain("HIDDEN-", report);
            if (extension == "csv") Assert.Equal(3, report.Split('\n').Length);
        }

        using var malformed = await client.PostAsJsonAsync($"{route}.csv", new { ids = new[] { one.Id, -1 } });
        using var excess = await client.PostAsJsonAsync($"{route}.csv", new { ids = Enumerable.Range(1, 501).ToArray() });
        Assert.Equal(HttpStatusCode.BadRequest, malformed.StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, excess.StatusCode);

        await GrantSectionPermissionAsync(db, viewer, RolePermissionCatalog.Cases, canEdit: false, canExport: false, viewScope: DataVisibilityScope.Own);
        using var deniedSelection = await client.GetAsync(selectRoute);
        Assert.Equal(HttpStatusCode.Forbidden, deniedSelection.StatusCode);
        foreach (var (extension, _) in formats)
        {
            using var denied = await client.PostAsJsonAsync($"{route}.{extension}", selection);
            Assert.Equal(HttpStatusCode.Forbidden, denied.StatusCode);
        }
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task RegistryTablesExportEveryVisibleCaseBeyondLegacyLimit(bool postgres)
    {
        await using var database = postgres ? await modelTemplate.CreateDatabaseAsync() : null;
        await using var db = database is null
            ? await CreateContextAsync()
            : new PostgreSqlPaymentContext(new DbContextOptionsBuilder<PostgreSqlPaymentContext>()
                .UseNpgsql(database.ConnectionString).Options);
        var viewer = await CreateUserAsync(db, "csv-viewer@example.test", "Сотрудник");
        var stranger = await CreateUserAsync(db, "csv-stranger@example.test", "Другой сотрудник");
        await GrantSectionPermissionAsync(db, viewer, RolePermissionCatalog.Payments, viewScope: DataVisibilityScope.Own);
        var ownClient = new Client { Name = "Свой клиент", IsActive = true, ResponsibleUserId = viewer.Id };
        var otherClient = new Client { Name = "Другой клиент", IsActive = true, ResponsibleUserId = stranger.Id };
        db.Clients.AddRange(ownClient, otherClient);
        await db.SaveChangesAsync();

        const int visibleCount = 10_021;
        const string stage = "Подготовка";
        var createdAt = new DateTime(2026, 11, 17, 12, 0, 0, DateTimeKind.Utc);
        ClientCase Case(string number, Client client, string currentStage) => new()
        {
            CaseNumber = number,
            Title = number,
            ClientId = client.Id,
            ResponsibleUserId = client.ResponsibleUserId,
            Status = ClientCaseStatus.Open,
            CreatedAt = createdAt,
            Stage = currentStage,
            FeeAmount = 2.50m,
        };
        var expected = Enumerable.Range(1, visibleCount).Select(index => $"VISIBLE-{index:D5}").ToArray();
        for (var offset = 0; offset < expected.Length; offset += 250)
        {
            db.ClientCases.AddRange(expected.Skip(offset).Take(250).Select(number => Case(number, ownClient, stage)));
            db.ClientCases.Add(Case($"HIDDEN-{offset:D5}", otherClient, stage));
            db.ClientCases.Add(Case($"OTHER-{offset:D5}", ownClient, "Черновик"));
            await db.SaveChangesAsync();
            db.ChangeTracker.Clear();
        }

        var firstNumber = expected[0];
        var lastNumber = expected[^1];
        var firstCaseId = await db.ClientCases.Where(item => item.CaseNumber == firstNumber).Select(item => item.Id).SingleAsync();
        var lastCase = await db.ClientCases.SingleAsync(item => item.CaseNumber == lastNumber);
        // The viewer manages this case, while the client and its unrelated payments belong to the other employee.
        lastCase.ClientId = otherClient.Id;
        lastCase.Title = "Дело <проверка>";
        var lastCaseId = lastCase.Id;
        var filteredCaseId = await db.ClientCases.Where(item => item.CaseNumber == "OTHER-00000").Select(item => item.Id).SingleAsync();
        Payment Income(Client paymentClient, int? caseId, decimal amount, DocumentKind kind = DocumentKind.Payment,
            Invoice? invoice = null, string? legacyAccount = null) => new()
            {
                ClientId = paymentClient.Id,
                ClientCaseId = caseId,
                DocumentKind = kind,
                Invoice = invoice,
                LegacyAccountNumber = legacyAccount,
                Type = PaymentType.Income,
                Status = kind == DocumentKind.Invoice ? PaymentStatus.Pending : PaymentStatus.Completed,
                Amount = amount,
                PaidAmount = kind == DocumentKind.Invoice ? 0 : amount,
                Date = createdAt,
                PlannedDate = createdAt,
            };
        var acrossBatches = new Invoice { Number = "ACROSS-BATCHES", Date = createdAt };
        var outsideFilter = new Invoice { Number = "OUTSIDE-FILTER", Date = createdAt };
        var outsidePermission = new Invoice { Number = "OUTSIDE-PERMISSION", Date = createdAt };
        var legacyInvoice = Income(ownClient, null, 100, DocumentKind.Invoice, legacyAccount: "Legacy-Across");
        legacyInvoice.InvoiceClientCases.Add(new InvoiceClientCase { ClientCaseId = firstCaseId });
        var legacyPayment = Income(ownClient, null, 30, legacyAccount: " LEGACY-ACROSS ");
        legacyPayment.InvoiceClientCases.Add(new InvoiceClientCase { ClientCaseId = lastCaseId });
        db.Payments.AddRange(
            Income(ownClient, firstCaseId, 70), Income(ownClient, lastCaseId, 30), Income(otherClient, lastCaseId, 900),
            Income(ownClient, firstCaseId, 200, DocumentKind.Invoice, acrossBatches), Income(ownClient, lastCaseId, 80, invoice: acrossBatches),
            Income(ownClient, firstCaseId, 60, DocumentKind.Invoice, outsideFilter), Income(ownClient, filteredCaseId, 40, invoice: outsideFilter),
            Income(ownClient, firstCaseId, 20, DocumentKind.Invoice, outsidePermission), Income(otherClient, lastCaseId, 10, invoice: outsidePermission),
            legacyInvoice, legacyPayment);
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        var pdfService = new FakeInvoiceDocumentPdfService("pdf");
        using var server = CourtSearchServer(db, viewer, new CourtSearchProvider(() => Task.CompletedTask), pdfService);
        using var client = server.CreateClient();
        client.DefaultRequestHeaders.Add("X-Court-Search-User", viewer.Id.ToString(CultureInfo.InvariantCulture));
        var registryScope = $"createdFrom=2026-11-17&createdTo=2026-11-17&stage={Uri.EscapeDataString(stage)}";
        var filter = $"{registryScope}&sortBy=createdAt&sortDir=desc";

        foreach (var page in new[] { 1, 26, 51 })
        {
            using var list = await client.GetAsync($"/api/v2/cases?{filter}&page={page}&pageSize=200");
            Assert.Equal(HttpStatusCode.OK, list.StatusCode);
            using var body = JsonDocument.Parse(await list.Content.ReadAsStringAsync());
            Assert.Equal(visibleCount, body.RootElement.GetProperty("total").GetInt32());
            var rows = body.RootElement.GetProperty("items").EnumerateArray().ToArray();
            var numbers = rows.Select(row => row.GetProperty("caseNumber").GetString());
            Assert.Equal(expected.Skip((page - 1) * 200).Take(200), numbers);
            if (page == 1) AssertCaseMoney(rows[0], 150, 70, 80);
            if (page == 51) AssertCaseMoney(rows[^1], 140, 140, 0);
        }

        static void AssertCaseMoney(JsonElement row, decimal total, decimal paid, decimal debt)
        {
            Assert.False(row.GetProperty("hasCompletePaymentVisibility").GetBoolean());
            Assert.Equal(total, row.GetProperty("incomeTotal").GetDecimal());
            Assert.Equal(paid, row.GetProperty("incomePaid").GetDecimal());
            Assert.Equal(debt, row.GetProperty("incomeOutstanding").GetDecimal());
        }

        using var response = await client.GetAsync($"/api/v2/cases/export.csv?{filter}", HttpCompletionOption.ResponseHeadersRead);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal("text/csv", response.Content.Headers.ContentType?.MediaType);
        Assert.EndsWith(".csv", response.Content.Headers.ContentDisposition?.FileNameStar);
        await using var stream = await response.Content.ReadAsStreamAsync();
        var preamble = new byte[3];
        await stream.ReadExactlyAsync(preamble);
        Assert.Equal(Encoding.UTF8.GetPreamble(), preamble);
        using var reader = new StreamReader(stream, Encoding.UTF8);
        Assert.StartsWith("\"№ дела\";", await reader.ReadLineAsync());
        foreach (var number in expected)
        {
            var row = await reader.ReadLineAsync();
            Assert.StartsWith($"\"{number}\";", row);
            if (number == expected[0] || number == expected[^1])
            {
                var amounts = row!.Split(';').Skip(16).Take(3).Select(value => value.Trim('"'));
                var expectedAmounts = number == expected[0] ? new[] { Money(150), Money(70), Money(80) }
                    : new[] { Money(140), Money(140), Money(0) };
                Assert.Equal(expectedAmounts, amounts);
            }
        }
        Assert.Null(await reader.ReadLineAsync());

        using var excel = await client.GetAsync($"/api/v2/cases/export.xls?{filter}", HttpCompletionOption.ResponseHeadersRead);
        Assert.Equal(HttpStatusCode.OK, excel.StatusCode);
        Assert.Equal("application/vnd.ms-excel", excel.Content.Headers.ContentType?.MediaType);
        Assert.EndsWith(".xls", excel.Content.Headers.ContentDisposition?.FileNameStar);
        await using var spreadsheet = await excel.Content.ReadAsStreamAsync();
        using var xml = XmlReader.Create(spreadsheet);
        Assert.True(xml.ReadToFollowing("Worksheet", SpreadsheetNamespace));
        Assert.Equal("Реестр дел", xml.GetAttribute("Name", SpreadsheetNamespace));
        using (var sheet = xml.ReadSubtree())
        using (var rows = ReadSpreadsheetRows(sheet).GetEnumerator())
        {
            var summary = new Dictionary<string, string>(StringComparer.Ordinal);
            while (rows.MoveNext() && rows.Current.FirstOrDefault() != "№ дела")
            {
                if (rows.Current.Length == 2) summary.Add(rows.Current[0], rows.Current[1]);
            }
            Assert.Contains("Оплачено (доступные платежи)", rows.Current);
            Assert.Equal(visibleCount.ToString(CultureInfo.InvariantCulture), summary["Дел"]);
            Assert.Equal(Money(visibleCount * 2.50m), summary["Гонорар"]);
            Assert.Equal(Money(290), summary["Счета (доступные)"]);
            Assert.Equal(Money(210), summary["Оплачено (доступные платежи)"]);
            Assert.Equal(Money(80), summary["Долг (расчёт по доступным платежам)"]);
            Assert.Contains("только по доступным платежам", summary["Доступ к платежам"]);
            Assert.DoesNotContain("Ограничение выгрузки", summary.Keys);
            foreach (var number in expected)
            {
                Assert.True(rows.MoveNext());
                Assert.Equal(number, rows.Current[0]);
            }
            Assert.False(rows.MoveNext());
        }
        Assert.False(xml.ReadToFollowing("Worksheet", SpreadsheetNamespace));

        using var print = await client.GetAsync($"/api/v2/cases/print?{filter}", HttpCompletionOption.ResponseHeadersRead);
        Assert.Equal(HttpStatusCode.OK, print.StatusCode);
        Assert.Equal("text/html", print.Content.Headers.ContentType?.MediaType);
        Assert.Null(print.Content.Headers.ContentDisposition);
        var html = await print.Content.ReadAsStringAsync();
        AssertRegistryHtml(html);
        Assert.Single(Regex.Matches(html, "<tbody>"));

        using var pdf = await client.GetAsync($"/api/v2/cases/export.pdf?{filter}", HttpCompletionOption.ResponseHeadersRead);
        Assert.Equal(HttpStatusCode.OK, pdf.StatusCode);
        Assert.Equal("application/pdf", pdf.Content.Headers.ContentType?.MediaType);
        Assert.EndsWith(".pdf", pdf.Content.Headers.ContentDisposition?.FileNameStar);
        Assert.Equal("pdf", await pdf.Content.ReadAsStringAsync());
        AssertRegistryHtml(pdfService.LastHtml);
        var sections = Regex.Matches(pdfService.LastHtml, @"<tbody>([\s\S]*?)</tbody>", RegexOptions.CultureInvariant);
        Assert.Equal(Enumerable.Repeat(200, 50).Append(21), sections.Select(section => Regex.Matches(section.Groups[1].Value, "<tr>").Count));
        Assert.Equal(51, Regex.Matches(pdfService.LastHtml, "<thead>").Count);

        var paidFilter = $"{registryScope}&sortBy=incomePaid&sortDir=desc&minPaid=70&maxPaid=140";
        var paymentOrder = new[] { lastNumber, firstNumber };
        for (var page = 1; page <= paymentOrder.Length; page++)
        {
            using var list = await client.GetAsync($"/api/v2/cases?{paidFilter}&includeStatusSummary=true&page={page}&pageSize=1");
            Assert.Equal(HttpStatusCode.OK, list.StatusCode);
            using var body = JsonDocument.Parse(await list.Content.ReadAsStringAsync());
            Assert.Equal(2, body.RootElement.GetProperty("total").GetInt32());
            Assert.Equal(2, body.RootElement.GetProperty("statusCounts").GetProperty("Open").GetInt32());
            var row = Assert.Single(body.RootElement.GetProperty("items").EnumerateArray());
            Assert.Equal(paymentOrder[page - 1], row.GetProperty("caseNumber").GetString());
        }

        using (var selectPayments = await client.GetAsync($"/api/v2/cases?{paidFilter}&includeSelectionIds=true"))
        {
            Assert.Equal(HttpStatusCode.OK, selectPayments.StatusCode);
            using var body = JsonDocument.Parse(await selectPayments.Content.ReadAsStringAsync());
            Assert.Empty(body.RootElement.GetProperty("items").EnumerateArray());
            Assert.Equal(new[] { lastCaseId, firstCaseId },
                body.RootElement.GetProperty("selectionIds").EnumerateArray().Select(id => id.GetInt32()));
        }

        using (var excessiveSelection = await client.GetAsync($"/api/v2/cases?{filter}&includeSelectionIds=true"))
        {
            Assert.Equal(HttpStatusCode.BadRequest, excessiveSelection.StatusCode);
        }

        var totalFilter = $"{registryScope}&sortBy=incomeTotal&sortDir=asc&minIncomeTotal=140&maxIncomeTotal=140";
        using (var byTotal = await client.GetAsync($"/api/v2/cases?{totalFilter}&page=1&pageSize=1&includeStatusSummary=true"))
        {
            Assert.Equal(HttpStatusCode.OK, byTotal.StatusCode);
            using var body = JsonDocument.Parse(await byTotal.Content.ReadAsStringAsync());
            Assert.Equal(1, body.RootElement.GetProperty("total").GetInt32());
            Assert.Equal(1, body.RootElement.GetProperty("statusCounts").GetProperty("Open").GetInt32());
            var row = Assert.Single(body.RootElement.GetProperty("items").EnumerateArray());
            Assert.Equal(lastNumber, row.GetProperty("caseNumber").GetString());
            AssertCaseMoney(row, 140, 140, 0);
        }

        using (var selectByTotal = await client.GetAsync($"/api/v2/cases?{totalFilter}&includeSelectionIds=true"))
        {
            Assert.Equal(HttpStatusCode.OK, selectByTotal.StatusCode);
            using var body = JsonDocument.Parse(await selectByTotal.Content.ReadAsStringAsync());
            var selection = Assert.Single(body.RootElement.GetProperty("selectionIds").EnumerateArray());
            Assert.Equal(lastCaseId, selection.GetInt32());
        }

        foreach (var (paymentFilter, expectedNumbers) in new[] { (paidFilter, paymentOrder), (totalFilter, new[] { lastNumber }) })
        {
            foreach (var route in new[] { "export.csv", "export.xls", "print", "export.pdf" })
            {
                using var responseByPayment = await client.GetAsync($"/api/v2/cases/{route}?{paymentFilter}");
                Assert.Equal(HttpStatusCode.OK, responseByPayment.StatusCode);
                var content = await responseByPayment.Content.ReadAsStringAsync();
                var numbers = Regex.Matches(route == "export.pdf" ? pdfService.LastHtml : content, @"(?:VISIBLE|HIDDEN|OTHER)-[0-9]{5}")
                    .Select(match => match.Value).Distinct(StringComparer.Ordinal);
                Assert.Equal(expectedNumbers, numbers);
            }
        }

        using (var debt = await client.GetAsync($"/api/v2/cases?{registryScope}&sortBy=incomeOutstanding&minDebt=80&maxDebt=80"))
        {
            Assert.Equal(HttpStatusCode.OK, debt.StatusCode);
            using var body = JsonDocument.Parse(await debt.Content.ReadAsStringAsync());
            Assert.Equal(1, body.RootElement.GetProperty("total").GetInt32());
            var row = Assert.Single(body.RootElement.GetProperty("items").EnumerateArray());
            Assert.Equal(firstNumber, row.GetProperty("caseNumber").GetString());
            AssertCaseMoney(row, 150, 70, 80);
        }

        foreach (var route in new[] { "", "/export.csv", "/export.xls", "/print", "/export.pdf" })
        {
            foreach (var range in new[] { "minPaid=71&maxPaid=70", "minIncomeTotal=141&maxIncomeTotal=140" })
            {
                using var invalid = await client.GetAsync($"/api/v2/cases{route}?{range}");
                Assert.Equal(HttpStatusCode.BadRequest, invalid.StatusCode);
            }
        }

        await GrantSectionPermissionAsync(db, viewer, RolePermissionCatalog.Payments, canView: false);
        using (var withoutPaymentAccess = await client.GetAsync($"/api/v2/cases?{totalFilter}&page=1&pageSize=1"))
        {
            Assert.Equal(HttpStatusCode.OK, withoutPaymentAccess.StatusCode);
            using var body = JsonDocument.Parse(await withoutPaymentAccess.Content.ReadAsStringAsync());
            Assert.Equal(visibleCount, body.RootElement.GetProperty("total").GetInt32());
            var row = Assert.Single(body.RootElement.GetProperty("items").EnumerateArray());
            Assert.Equal(firstNumber, row.GetProperty("caseNumber").GetString());
            Assert.Equal(0m, row.GetProperty("incomeTotal").GetDecimal());
            Assert.Equal(0m, row.GetProperty("incomePaid").GetDecimal());
        }

        await GrantSectionPermissionAsync(db, viewer, RolePermissionCatalog.Cases, canEdit: false, canExport: false, viewScope: DataVisibilityScope.Own);
        using var deniedSelection = await client.GetAsync($"/api/v2/cases?{paidFilter}&includeSelectionIds=true");
        Assert.Equal(HttpStatusCode.Forbidden, deniedSelection.StatusCode);

        void AssertRegistryHtml(string content)
        {
            var printedNumbers = Regex.Matches(content, @"<td>((?:VISIBLE|HIDDEN|OTHER)-[0-9]{5})</td>", RegexOptions.CultureInvariant)
                .Select(match => match.Groups[1].Value);
            Assert.Equal(expected, printedNumbers);
            Assert.Contains("Дело &lt;проверка&gt;", content);
            Assert.Contains("<div><span>Дел</span><strong>10021</strong></div>", content);
            Assert.Contains($"<div><span>Гонорар</span><strong>{WebUtility.HtmlEncode(Money(visibleCount * 2.50m))}</strong></div>", content);
            Assert.Contains($"<div><span>Счета (доступные)</span><strong>{WebUtility.HtmlEncode(Money(290))}</strong></div>", content);
            Assert.Contains($"<div><span>Оплачено (доступные платежи)</span><strong>{WebUtility.HtmlEncode(Money(210))}</strong></div>", content);
            Assert.Contains($"<div><span>Долг (расчёт по доступным платежам)</span><strong>{WebUtility.HtmlEncode(Money(80))}</strong></div>", content);
            Assert.Contains("<th>Счета (доступные)</th>", content);
            Assert.Contains("только по доступным платежам", content);
            Assert.DoesNotContain("первые 5000", content, StringComparison.OrdinalIgnoreCase);
        }

        static string Money(decimal value) => value.ToString("N2", CultureInfo.GetCultureInfo("ru-RU")) + " ₽";
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task RegistryPrintSettingsApplyToHtmlPdfAndExcelWithoutChangingVisibility(bool postgres)
    {
        await using var database = postgres ? await modelTemplate.CreateDatabaseAsync() : null;
        await using var db = database is null
            ? await CreateContextAsync()
            : new PostgreSqlPaymentContext(new DbContextOptionsBuilder<PostgreSqlPaymentContext>()
                .UseNpgsql(database.ConnectionString).Options);
        var admin = await CreateUserAsync(db, "admin-print@example.test", "Администратор");
        var viewer = await CreateUserAsync(db, "viewer-print@example.test", "Сотрудник");
        admin.Role!.Name = "admin";
        db.ClientCases.Add(new ClientCase
        {
            CaseNumber = "VISIBLE-123",
            Title = "Дело",
            ResponsibleUserId = viewer.Id,
            Client = new Client { Name = "Клиент", IsActive = true, ResponsibleUserId = viewer.Id },
            Status = ClientCaseStatus.Open,
        });
        await db.SaveChangesAsync();
        var editor = CreateController(db, admin, includeAdminRoleClaim: true);
        var denied = CreateController(db, viewer, includeAdminRoleClaim: true);
        Assert.IsType<ForbidResult>((await denied.GetRegistryPrintSettings(default)).Result);
        Assert.IsType<ForbidResult>((await denied.UpdateRegistryPrintSettings(new(false), default)).Result);
        Assert.IsType<BadRequestObjectResult>((await editor.UpdateRegistryPrintSettings(new(null), default)).Result);
        var pdf = new FakeInvoiceDocumentPdfService("pdf");
        using var server = CourtSearchServer(db, viewer, new CourtSearchProvider(() => Task.CompletedTask), pdf);
        using var client = server.CreateClient();
        client.DefaultRequestHeaders.Add("X-Court-Search-User", viewer.Id.ToString(CultureInfo.InvariantCulture));
        foreach (var setting in new bool?[] { null, false, true })
        {
            if (setting.HasValue)
                Assert.IsType<OkObjectResult>((await editor.UpdateRegistryPrintSettings(new(setting), default)).Result);
            var result = Assert.IsType<OkObjectResult>((await editor.GetRegistryPrintSettings(default)).Result);
            Assert.Equal(setting ?? true, Assert.IsType<CasesV2Controller.RegistryPrintSettingsDto>(result.Value).ShowGeneratedAt);
            var html = await client.GetStringAsync("/api/v2/cases/print");
            var excel = await client.GetStringAsync("/api/v2/cases/export.xls");
            using var response = await client.GetAsync("/api/v2/cases/export.pdf");
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            Assert.NotNull(pdf.LastHtml);
            foreach (var text in new[] { html, excel, pdf.LastHtml })
            {
                Assert.Contains("VISIBLE-123", text);
                if (setting == false) Assert.DoesNotContain("Сформировано", text);
                else Assert.Contains("Сформировано", text);
            }
        }
        admin.IsApproved = false;
        await db.SaveChangesAsync();
        Assert.IsType<ForbidResult>((await editor.UpdateRegistryPrintSettings(new(false), default)).Result);
    }

    [Fact]
    public async Task RegistryExcelMovesOverflowRowsToANewWorksheet()
    {
        var method = typeof(CasesV2Controller).GetMethod("WriteRegistryExcelAsync", BindingFlags.Static | BindingFlags.NonPublic);
        Assert.NotNull(method);
        var write = method.CreateDelegate<Func<IAsyncEnumerable<ClientCase>, DataVisibilityAccess?, DateTime,
            TimeZoneInfo, Stream, CancellationToken, bool, bool, Task>>();
        var path = Path.Combine(Path.GetTempPath(), $"pp_case_registry_test_{Guid.NewGuid():N}.xls");
        await using var output = new FileStream(path, FileMode.CreateNew, FileAccess.ReadWrite, FileShare.None,
            bufferSize: 8192, FileOptions.Asynchronous | FileOptions.DeleteOnClose);
        await write(Cases(), null, new DateTime(2026, 12, 2), TimeZoneInfo.Utc, output, CancellationToken.None, false, true);
        output.Position = 0;

        using var xml = XmlReader.Create(output);
        var nextNumber = 1;
        foreach (var (name, count) in new[] { ("Реестр дел", 65_000), ("Реестр дел 2", 1) })
        {
            var endNumber = nextNumber + count;
            Assert.True(xml.ReadToFollowing("Worksheet", SpreadsheetNamespace));
            Assert.Equal(name, xml.GetAttribute("Name", SpreadsheetNamespace));
            using var sheet = xml.ReadSubtree();
            var rows = ReadSpreadsheetRows(sheet).SkipWhile(row => row.FirstOrDefault() != "№ дела").Skip(1);
            foreach (var row in rows)
            {
                Assert.Equal(nextNumber.ToString(CultureInfo.InvariantCulture), row[0]);
                nextNumber++;
            }
            Assert.Equal(endNumber, nextNumber);
        }
        Assert.False(xml.ReadToFollowing("Worksheet", SpreadsheetNamespace));

        static async IAsyncEnumerable<ClientCase> Cases()
        {
            await Task.CompletedTask;
            for (var number = 1; number <= 65_001; number++)
                yield return new ClientCase { CaseNumber = number.ToString(CultureInfo.InvariantCulture) };
        }
    }

    private const string SpreadsheetNamespace = "urn:schemas-microsoft-com:office:spreadsheet";

    private static IEnumerable<string[]> ReadSpreadsheetRows(XmlReader reader)
    {
        while (reader.ReadToFollowing("Row", SpreadsheetNamespace))
        {
            using var row = reader.ReadSubtree();
            yield return XElement.Load(row).Descendants(XName.Get("Data", SpreadsheetNamespace)).Select(cell => cell.Value).ToArray();
        }
    }

    private static async Task<string> ReadRegistryExportAsync(FileStreamResult file)
    {
        using var reader = new StreamReader(file.FileStream, Encoding.UTF8);
        return await reader.ReadToEndAsync();
    }
}
