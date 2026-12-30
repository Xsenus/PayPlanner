using System.Data.Common;
using System.Globalization;
using System.Security.Claims;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.VisualBasic.FileIO;
using PayPlanner.Api.Controllers;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using Xunit;

namespace PayPlanner.Api.Tests;

public class ActRegistryExportTests
{
    private static readonly DateTime Start = new(2026, 4, 20);

    [Theory]
    [InlineData("date", "desc")]
    [InlineData("number", "asc")]
    public async Task ExportCsv_PageAndFilteredMatchListAndSummaryAcrossFiftyRows(string sort, string direction)
    {
        await using var db = await SqliteTestContextFactory.CreateAsync();
        var actor = await CreateUserAsync(db);
        var other = await CreateUserAsync(db, "other");
        var first = new Client { Name = "Первый клиент" };
        var second = new Client { Name = "Второй клиент", ResponsibleUserId = actor.Id };
        var outside = new Client { Name = "Клиент вне отбора" };
        db.Clients.AddRange(first, second, outside);
        await db.SaveChangesAsync();

        // Часть актов видна через ответственного за клиента, часть напрямую.
        Act Row(int index) => new()
        {
            Number = $"АКТ-{(60 - index):D3}",
            Title = "Registry sample",
            ClientId = index % 2 == 0 ? first.Id : second.Id,
            ResponsibleId = index % 2 == 0 ? actor.Id : other.Id,
            Amount = 100.25m + index,
            Date = Start.AddDays(index % 3),
            Status = ActStatus.Created,
            WorkflowStatus = ActWorkflowStatus.Approved,
        };

        var included = Enumerable.Range(0, 53).Select(Row).ToArray();
        db.Acts.AddRange(included);
        var hidden = Row(54);
        hidden.ResponsibleId = other.Id;
        var wrongClient = Row(55);
        wrongClient.ClientId = outside.Id;
        wrongClient.ResponsibleId = actor.Id;
        var wrongWorkflow = Row(56);
        wrongWorkflow.WorkflowStatus = ActWorkflowStatus.Draft;
        var wrongSearch = Row(57);
        wrongSearch.Title = "Другое название";
        var tooEarly = Row(58);
        tooEarly.Date = Start.AddDays(-1);
        var tooLate = Row(59);
        tooLate.Date = Start.AddDays(3);
        db.Acts.AddRange(hidden, wrongClient, wrongWorkflow, wrongSearch, tooEarly, tooLate);
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        var controller = Controller(db, actor);
        ActRegistryExportRequest Request(string scope, int page, string? ids = null) => new()
        {
            Scope = scope,
            PageIds = ids,
            Page = page,
            PageSize = 50,
            SortBy = sort,
            SortDir = direction,
            From = Start,
            To = Start.AddDays(2),
            Search = "REGISTRY",
            Status = ActStatus.Created,
            WorkflowStatus = ActWorkflowStatus.Approved,
            ClientIds = $"{first.Id},{second.Id}",
        };
        var ordered = (sort == "date"
            ? included.OrderByDescending(act => act.Date).ThenByDescending(act => act.Id)
            : included.OrderBy(act => act.Number, StringComparer.Ordinal)).ToArray();
        var expected = ordered.Select(act => (act.Id, act.Number)).ToArray();
        var filtered = Request("filtered", 2);
        var pageOne = await ListAsync(controller, Request("filtered", 1), expected.Length);
        var pageTwo = await ListAsync(controller, filtered, expected.Length);
        Assert.Equal(50, pageOne.Length);
        Assert.Equal(3, pageTwo.Length);
        Assert.Equal(expected, pageOne.Concat(pageTwo).Select(act => (act.Id, act.Number)));
        await AssertSummaryAsync(controller, filtered, ordered);

        var currentPage = Request("page", 2, string.Join(",", pageTwo.Select(act => act.Id)));
        var pageFile = await controller.ExportCsv(currentPage, CancellationToken.None);
        Assert.Equal(expected[50..], ReadRows(pageFile));
        var fullFile = await controller.ExportCsv(filtered, CancellationToken.None);
        Assert.Equal(expected, ReadRows(fullFile));
        var retry = await controller.ExportCsv(currentPage, CancellationToken.None);
        Assert.Equal(expected[50..], ReadRows(retry));

        var staleOrder = string.Join(",", pageTwo.Reverse().Select(act => act.Id));
        Assert.IsType<ConflictObjectResult>(await controller.ExportCsv(Request("page", 2, staleOrder), CancellationToken.None));
        await db.Acts.Where(act => act.Id == pageTwo[0].Id)
            .ExecuteUpdateAsync(change => change.SetProperty(act => act.WorkflowStatus, ActWorkflowStatus.Draft));
        Assert.IsType<ConflictObjectResult>(await controller.ExportCsv(currentPage, CancellationToken.None));
    }

    [Fact]
    public async Task ExportCsv_MatchesLinkedInvoicePaymentCaseContractAndCounterpartyFilters()
    {
        await using var db = await SqliteTestContextFactory.CreateAsync();
        var actor = await CreateUserAsync(db, scope: DataVisibilityScope.All);
        var client = new Client { Name = "Клиент" };
        var legal = new LegalEntity { ShortName = "Поставщик" };
        var contract = new Contract { Number = "C-1", Date = Start };
        var clientCase = new ClientCase { Client = client, Title = "Синтетическое дело" };
        var root = new Invoice { Number = "INV-1", Date = Start };
        var invoice = new Payment
        {
            Account = root.Number,
            Invoice = root,
            Date = Start,
            AccountDate = Start,
            PlannedDate = Start,
            DocumentKind = DocumentKind.Invoice,
            Type = PaymentType.Income,
            Amount = 123m,
            Client = client,
            Contract = contract,
            ClientCase = clientCase,
            CounterpartyName = client.Name,
        };
        var paid = new Payment
        {
            Invoice = root,
            Date = Start,
            PlannedDate = Start,
            DocumentKind = DocumentKind.Payment,
            Type = PaymentType.Income,
            Amount = 123m,
            Client = client,
            CounterpartyName = client.Name,
        };
        var linked = new Act
        {
            Number = "АКТ; \"А\"",
            Date = Start,
            Amount = 123m,
            Status = ActStatus.Signed,
            WorkflowStatus = ActWorkflowStatus.Signed,
            Invoice = invoice,
            Client = client,
            ResponsibleId = actor.Id,
        };
        var byNumber = new Act
        {
            Number = "Ранее созданный",
            Date = Start,
            InvoiceNumber = root.Number,
            Client = client,
            Amount = 3m,
        };
        var supplier = new Act { Number = "Поставщик", Date = Start, LegalEntity = legal, Amount = 7m };
        db.Acts.AddRange(linked, byNumber, supplier);
        db.Payments.Add(paid);
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        var controller = Controller(db, actor);
        async Task CheckAsync(ActRegistryExportRequest query, params Act[] expected)
        {
            var listed = await ListAsync(controller, query, expected.Length);
            Assert.Equal(expected.Select(item => item.Id), listed.Select(item => item.Id));
            await AssertSummaryAsync(controller, query, expected);
            var rows = ReadRows(await controller.ExportCsv(query, CancellationToken.None));
            Assert.Equal(expected.Select(item => (item.Id, item.Number)), rows);
        }

        await CheckAsync(new() { Scope = "filtered", CaseId = clientCase.Id }, linked);
        await CheckAsync(new() { Scope = "filtered", ContractId = contract.Id }, linked);
        await CheckAsync(new() { Scope = "filtered", Type = PaymentType.Income }, linked);
        await CheckAsync(new() { Scope = "filtered", ResponsibleId = actor.Id }, linked);
        await CheckAsync(new() { Scope = "filtered", Status = ActStatus.Signed }, linked);
        await CheckAsync(new() { Scope = "filtered", PaymentId = paid.Id }, linked);
        await CheckAsync(new() { Scope = "filtered", LegalEntityId = legal.Id }, supplier);
        await CheckAsync(new() { Scope = "filtered", InvoiceId = invoice.Id, SortBy = "number", SortDir = "asc" }, linked, byNumber);
        await CheckAsync(new() { Scope = "filtered", ClientId = client.Id, SortBy = "number", SortDir = "asc" }, linked, byNumber);
        Assert.IsType<NoContentResult>(await controller.ExportCsv(new ActRegistryExportRequest
        {
            Scope = "filtered",
            ClientId = client.Id,
            Type = PaymentType.Expense,
        }, CancellationToken.None));
    }

    [Fact]
    public async Task ExportCsv_WritesUserTextAsSingleCellsAndDoesNotIncludeNotes()
    {
        await using var db = await SqliteTestContextFactory.CreateAsync();
        var actor = await CreateUserAsync(db);
        db.Acts.Add(new Act
        {
            Number = "=1+2",
            Date = Start,
            ResponsibleId = actor.Id,
            Title = "  +1; \"текст\"\r\nстрока",
            Amount = 123.45m,
            Comment = "Описание только в карточке",
            Status = ActStatus.Signed,
            WorkflowStatus = ActWorkflowStatus.Signed,
        });
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        var result = await Controller(db, actor).ExportCsv(new ActRegistryExportRequest { Scope = "filtered" }, CancellationToken.None);
        Assert.Equal("'=1+2", Assert.Single(ReadRows(result)).Number);
        var text = Encoding.UTF8.GetString(Assert.IsType<FileContentResult>(result).FileContents);
        Assert.Contains("\"'  +1; \"\"текст\"\" строка\"", text);
        Assert.Contains(";123,45;", text);
        Assert.DoesNotContain("Описание только в карточке", text);
        Assert.Equal(2, text.Split('\n', StringSplitOptions.RemoveEmptyEntries).Length);
    }

    [Theory]
    [InlineData("page", null)]
    [InlineData("page", "5,5")]
    [InlineData("filtered", "2")]
    [InlineData("page", "1,,2")]
    [InlineData("page", "")]
    [InlineData("page", "1,error")]
    [InlineData("page", "-1")]
    [InlineData("unexpected", null)]
    public async Task ExportCsv_RejectsMalformedSelection(string scope, string? pageIds)
    {
        await using var db = await SqliteTestContextFactory.CreateAsync();
        var actor = await CreateUserAsync(db);
        var result = await Controller(db, actor).ExportCsv(new ActRegistryExportRequest
        {
            Scope = scope,
            PageIds = pageIds,
            Page = 1,
            PageSize = 50,
        }, CancellationToken.None);
        Assert.IsType<BadRequestObjectResult>(result);
    }

    [Theory]
    [InlineData(false, true)]
    [InlineData(true, false)]
    public async Task ExportCsv_RequiresViewAndExportBeforeReadingActs(bool canView, bool canExport)
    {
        var observer = new RegistryReadInterceptor();
        await using var db = await SqliteTestContextFactory.CreateAsync(interceptor: observer);
        var actor = await CreateUserAsync(db, canView: canView, canExport: canExport);
        db.Acts.Add(new Act { Number = "Запрещённый", Date = Start, ResponsibleId = actor.Id });
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        var result = await Controller(db, actor).ExportCsv(new ActRegistryExportRequest { Scope = "filtered" }, CancellationToken.None);
        Assert.IsType<ForbidResult>(result);
        Assert.False(observer.ReadActs);
    }

    [Theory]
    [InlineData("view")]
    [InlineData("export")]
    [InlineData("scope")]
    public async Task ExportCsv_DiscardsFileWhenAccessChangesDuringRead(string change)
    {
        var observer = new RegistryReadInterceptor();
        await using var db = await SqliteTestContextFactory.CreateAsync(interceptor: observer);
        var actor = await CreateUserAsync(db, scope: DataVisibilityScope.All);
        var other = await CreateUserAsync(db, "other");
        db.Acts.AddRange(
            new Act { Number = "Личный", Date = Start, ResponsibleId = actor.Id },
            new Act { Number = "Другой сотрудник", Date = Start, ResponsibleId = other.Id });
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        observer.Revoke = (actor.RoleId, change);

        var result = await Controller(db, actor).ExportCsv(new ActRegistryExportRequest { Scope = "filtered" }, CancellationToken.None);
        Assert.Null(observer.Revoke);
        Assert.IsType<ForbidResult>(result);
    }

    [Fact]
    public async Task ExportCsv_LimitCountsVisibleMatchesAndRefusesToTruncate()
    {
        await using var db = await SqliteTestContextFactory.CreateAsync();
        var actor = await CreateUserAsync(db);
        var other = await CreateUserAsync(db, "other");
        // Одна вставка в SQLite. Последняя строка доступна только другому сотруднику.
        await db.Database.ExecuteSqlInterpolatedAsync($"""
            WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n < 5001)
            INSERT INTO "Acts" ("Number", "Date", "Status", "Amount", "ResponsibleId")
            SELECT printf('REG-%04d', n), '2026-04-20', 'Created', 1,
                   CASE WHEN n <= 5000 THEN {actor.Id} ELSE {other.Id} END
            FROM seq
            """);
        var controller = Controller(db, actor);
        var request = new ActRegistryExportRequest { Scope = "filtered", SortBy = "number", SortDir = "asc" };
        var rows = ReadRows(await controller.ExportCsv(request, CancellationToken.None));
        Assert.Equal(Enumerable.Range(1, 5000).Select(n => $"REG-{n:D4}"), rows.Select(item => item.Number));

        await db.Acts.Where(act => act.Number == "REG-5001")
            .ExecuteUpdateAsync(change => change.SetProperty(act => act.ResponsibleId, actor.Id));
        Assert.IsType<BadRequestObjectResult>(await controller.ExportCsv(request, CancellationToken.None));

        var page = new ActRegistryExportRequest
        {
            Scope = "page",
            Page = 1,
            PageSize = 50,
            SortBy = "number",
            SortDir = "asc",
            PageIds = string.Join(",", rows.Take(50).Select(item => item.Id)),
        };
        Assert.Equal(rows[..50], ReadRows(await controller.ExportCsv(page, CancellationToken.None)));
    }

    private static async Task<ActDto[]> ListAsync(ActsController controller, ActRegistryExportRequest query, int count)
    {
        var action = await controller.Get(query.From, query.To, query.Status, query.Type, query.ClientId, query.ContractId,
            query.ClientIds, query.ResponsibleId, query.Search, query.SortBy, query.SortDir, query.Page, query.PageSize,
            workflowStatus: query.WorkflowStatus, legalEntityId: query.LegalEntityId, caseId: query.CaseId,
            invoiceId: query.InvoiceId, paymentId: query.PaymentId);
        var value = Assert.IsType<OkObjectResult>(action).Value;
        Assert.Equal(count, Assert.IsType<int>(value?.GetType().GetProperty("total")?.GetValue(value)));
        return Assert.IsAssignableFrom<IEnumerable<ActDto>>(value?.GetType().GetProperty("items")?.GetValue(value)).ToArray();
    }

    private static async Task AssertSummaryAsync(ActsController controller, ActRegistryExportRequest query, Act[] expected)
    {
        var action = await controller.GetSummary(query.From, query.To, query.Status, query.Type, query.ClientId, query.ContractId,
            query.ResponsibleId, search: query.Search, workflowStatus: query.WorkflowStatus, legalEntityId: query.LegalEntityId,
            caseId: query.CaseId, invoiceId: query.InvoiceId, paymentId: query.PaymentId, clientIds: query.ClientIds);
        var summary = JsonSerializer.SerializeToElement(Assert.IsType<OkObjectResult>(action).Value);
        Assert.Equal(expected.Length, summary.GetProperty("totalCount").GetInt32());
        Assert.Equal(expected.Sum(act => act.Amount), summary.GetProperty("totalAmount").GetDecimal());
    }

    private static (int Id, string Number)[] ReadRows(IActionResult result)
    {
        var file = Assert.IsType<FileContentResult>(result);
        Assert.Equal("text/csv; charset=utf-8", file.ContentType);
        var bom = Encoding.UTF8.GetPreamble();
        Assert.Equal(bom, file.FileContents[..bom.Length]);
        var text = new UTF8Encoding(false, true).GetString(file.FileContents, bom.Length, file.FileContents.Length - bom.Length);
        using var parser = new TextFieldParser(new StringReader(text)) { TrimWhiteSpace = false, HasFieldsEnclosedInQuotes = true };
        parser.SetDelimiters(";");
        var headers = Assert.IsType<string[]>(parser.ReadFields());
        Assert.True(headers.Length >= 2);
        var rows = new List<(int, string)>();
        while (!parser.EndOfData)
        {
            var cells = Assert.IsType<string[]>(parser.ReadFields());
            Assert.Equal(headers.Length, cells.Length);
            rows.Add((int.Parse(cells[0], CultureInfo.InvariantCulture), cells[1]));
        }
        return rows.ToArray();
    }

    private static ActsController Controller(PaymentContext db, User actor) => new(db, new FormRequirementsService(db))
    {
        ControllerContext = new ControllerContext
        {
            HttpContext = new DefaultHttpContext
            {
                User = new ClaimsPrincipal(new ClaimsIdentity(
                    [new Claim(ClaimTypes.NameIdentifier, actor.Id.ToString(CultureInfo.InvariantCulture))], "Test")),
            },
        },
    };

    private static async Task<User> CreateUserAsync(PaymentContext db, string name = "registry",
        bool canView = true, bool canExport = true, string scope = DataVisibilityScope.Own)
    {
        var user = new User
        {
            Email = $"{name}@example.test",
            FullName = name,
            IsActive = true,
            IsApproved = true,
            PasswordHash = "fixture",
            Role = new Role
            {
                Name = $"acts-{name}",
                Permissions = [new RolePermission
                {
                    Section = RolePermissionCatalog.Acts, CanView = canView, CanExport = canExport, ViewScope = scope,
                }],
            },
        };
        db.Users.Add(user);
        await db.SaveChangesAsync();
        return user;
    }

    private sealed class RegistryReadInterceptor : DbCommandInterceptor
    {
        public bool ReadActs { get; private set; }
        public (int RoleId, string Change)? Revoke { get; set; }

        public override async ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(
            DbCommand command, CommandEventData eventData, InterceptionResult<DbDataReader> result,
            CancellationToken cancellationToken = default)
        {
            if (!command.CommandText.Contains("FROM \"Acts\"", StringComparison.Ordinal)) return result;
            ReadActs = true;
            if (Revoke is not { } target || !command.CommandText.Contains("\"Number\"", StringComparison.Ordinal)) return result;
            Revoke = null;
            await using var update = command.Connection!.CreateCommand();
            update.Transaction = command.Transaction;
            update.CommandText = target.Change switch
            {
                "view" => "UPDATE RolePermissions SET CanView = 0 WHERE RoleId = @role",
                "export" => "UPDATE RolePermissions SET CanExport = 0 WHERE RoleId = @role",
                "scope" => "UPDATE RolePermissions SET ViewScope = 'own' WHERE RoleId = @role",
                _ => throw new InvalidOperationException(),
            };
            var parameter = update.CreateParameter();
            parameter.ParameterName = "@role";
            parameter.Value = target.RoleId;
            update.Parameters.Add(parameter);
            Assert.Equal(1, await update.ExecuteNonQueryAsync(cancellationToken));
            return result;
        }
    }
}
