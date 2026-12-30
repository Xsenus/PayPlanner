using System.Text;
using System.Text.Json;
using System.Xml.Linq;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Infrastructure;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Controllers;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models.Responses;
using Xunit;

namespace PayPlanner.Api.Tests;

public partial class ContactsControllerTests
{
    private static async Task<(ContactsController Controller, int ActorId)> YealinkAdminAsync(PaymentContext db)
    {
        var actor = await CreateClientUserAsync(db, "yealink-admin", true, true, true, true, true);
        actor.Role!.Name = "admin";
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        return (CreateController(db, actor.Id), actor.Id);
    }

    private static FormFile YealinkBook(params (string Phone, string Extra)[] rows)
    {
        var xml = new XElement("YealinkIPPhoneBook", new XElement("Menu", new XAttribute("Name", "Контакты"),
            rows.Select(row => new XElement("Unit", new XAttribute("Name", "Тест & проверка"),
                new XAttribute("Phone1", row.Phone), new XAttribute("Phone2", row.Extra)))));
        var bytes = Encoding.UTF8.GetBytes(xml.ToString());
        return new FormFile(new MemoryStream(bytes), 0, bytes.Length, "file", "book.xml");
    }

    private static YealinkContactImportResultDto YealinkSuccess(ActionResult<YealinkContactImportResultDto> result)
        => Assert.IsType<YealinkContactImportResultDto>(Assert.IsType<OkObjectResult>(result.Result).Value);

    private static int? YealinkStatus(ActionResult<YealinkContactImportResultDto> result)
        => Assert.IsAssignableFrom<IStatusCodeActionResult>(result.Result).StatusCode;

    private static object YealinkUpdate(YealinkContactImportDetailDto detail) => new
    {
        rowId = detail.RowId,
        action = "updateExisting",
        expectedSourceType = detail.MatchedSourceType,
        expectedSourceId = detail.MatchedSourceId
    };

    private static async Task<string> YealinkDirectoryAsync(PaymentContext db)
        => JsonSerializer.Serialize(new
        {
            clients = await db.Clients.IgnoreQueryFilters().AsNoTracking().OrderBy(x => x.Id)
                .Select(x => new { x.Id, x.Name, x.Phone, x.Notes, x.IsActive, Deleted = EF.Property<bool>(x, "IsDeleted") }).ToArrayAsync(),
            contacts = await db.ExternalContacts.IgnoreQueryFilters().AsNoTracking().OrderBy(x => x.Id)
                .Select(x => new { x.Id, x.FullName, x.Phone, x.PhonesJson, x.SyncToPhonebook, x.IsActive, x.UpdatedAt, Deleted = EF.Property<bool>(x, "IsDeleted") }).ToArrayAsync()
        });

    [Theory]
    [InlineData("client", "8 (900) 111-00-01")]
    [InlineData("external", "+7 900 111 00 02")]
    public async Task YealinkDecision_UpdatesOnlyThePreviewedSource(string sourceType, string number)
    {
        await using var db = await SqliteTestContextFactory.CreateAsync();
        var (controller, actor) = await YealinkAdminAsync(db);
        var client = await CreateClientAsync(db, actor, "Клиент", "79001110001");
        var external = await CreateExternalContactAsync(db, actor, "Контакт", "79001110002");
        var expectedId = sourceType == "client" ? client.Id : external.Id;
        var file = YealinkBook((number, "79001110088"));
        var before = await YealinkDirectoryAsync(db);
        var preview = YealinkSuccess(await controller.ImportYealinkXml(file, dryRun: true));
        var detail = Assert.Single(preview.Details);
        Assert.True(preview.DryRun);
        Assert.Equal("Existing", detail.Action);
        Assert.Equal(sourceType, detail.MatchedSourceType);
        Assert.Equal(expectedId, detail.MatchedSourceId);
        Assert.Equal(before, await YealinkDirectoryAsync(db));

        var decisions = JsonSerializer.Serialize(new[] { YealinkUpdate(detail) });
        var result = YealinkSuccess(await controller.ImportYealinkXml(file, decisionsJson: decisions));
        Assert.Equal(1, result.Updated);
        Assert.Equal(0, result.Created);
        var updated = Assert.Single(result.Details);
        Assert.Equal("Updated", updated.Action);
        Assert.Equal(sourceType, updated.MatchedSourceType);
        Assert.Equal(expectedId, updated.MatchedSourceId);
        var clientAfter = await db.Clients.AsNoTracking().SingleAsync();
        var externalAfter = await db.ExternalContacts.AsNoTracking().SingleAsync();
        if (sourceType == "client")
        {
            Assert.Contains("79001110088", clientAfter.Notes);
            Assert.Equal(external.PhonesJson, externalAfter.PhonesJson);
        }
        else
        {
            Assert.Contains("79001110088", externalAfter.PhonesJson);
            Assert.Equal(client.Notes, clientAfter.Notes);
        }

        // Both numbers now identify the same source.
        var again = Assert.Single(YealinkSuccess(await controller.ImportYealinkXml(file, dryRun: true)).Details);
        Assert.Equal(sourceType, again.MatchedSourceType);
        Assert.Equal(expectedId, again.MatchedSourceId);
    }

    [Theory]
    [InlineData("two-clients")]
    [InlineData("same-number")]
    [InlineData("two-numbers")]
    public async Task YealinkDecision_AmbiguousMatchesNeverUpdateAnArbitrarySource(string mode)
    {
        await using var db = await SqliteTestContextFactory.CreateAsync();
        var (controller, actor) = await YealinkAdminAsync(db);
        var client = await CreateClientAsync(db, actor, "Первый", "79001110001");
        if (mode == "two-clients")
            await CreateClientAsync(db, actor, "Второй", "89001110001");
        else
            await CreateExternalContactAsync(db, actor, "Сторонний", mode == "two-numbers" ? "79001110002" : "89001110001");
        var file = YealinkBook(("79001110001", mode == "two-numbers" ? "79001110002" : "79001110088"));
        var before = await YealinkDirectoryAsync(db);
        var detail = Assert.Single(YealinkSuccess(await controller.ImportYealinkXml(file, dryRun: true)).Details);
        Assert.Equal("Existing", detail.Action);
        Assert.Null(detail.MatchedSourceId);
        Assert.Equal(before, await YealinkDirectoryAsync(db));
        var decisions = JsonSerializer.Serialize(new[]
        {
            new { rowId = 1, action = "updateExisting", expectedSourceType = "client", expectedSourceId = client.Id }
        });
        Assert.Equal(409, YealinkStatus(await controller.ImportYealinkXml(file, decisionsJson: decisions)));
        Assert.Equal(before, await YealinkDirectoryAsync(db));
    }

    [Theory]
    [InlineData("no-match")]
    [InlineData("deleted")]
    [InlineData("different-id")]
    [InlineData("different-type-same-id")]
    [InlineData("missing-row")]
    public async Task YealinkDecision_StaleSecondUpdateRejectsTheWholeBook(string change)
    {
        await using var db = await SqliteTestContextFactory.CreateAsync();
        var (controller, actor) = await YealinkAdminAsync(db);
        const string number = "79001110001";
        var client = await CreateClientAsync(db, actor, "Первый", number);
        var file = YealinkBook(("79001110099", ""), (number, "79001110088"));
        var preview = YealinkSuccess(await controller.ImportYealinkXml(file, dryRun: true));
        Assert.Equal("WouldCreateExternal", preview.Details[0].Action);
        Assert.Equal("client", preview.Details[1].MatchedSourceType);
        Assert.Equal(client.Id, preview.Details[1].MatchedSourceId);
        var decisions = JsonSerializer.Serialize(new object[] { new { rowId = 1, action = "createClient" }, YealinkUpdate(preview.Details[1]) });

        if (change == "missing-row") file = YealinkBook(("79001110099", ""));
        else if (change == "deleted")
            await db.Clients.Where(x => x.Id == client.Id).ExecuteUpdateAsync(s => s.SetProperty(x => EF.Property<bool>(x, "IsDeleted"), true));
        else
        {
            await db.Clients.Where(x => x.Id == client.Id).ExecuteUpdateAsync(s => s.SetProperty(x => x.Phone, "79001110077"));
            if (change == "different-id")
                Assert.NotEqual(client.Id, (await CreateClientAsync(db, actor, "Другой клиент", number)).Id);
            if (change == "different-type-same-id")
                Assert.Equal(client.Id, (await CreateExternalContactAsync(db, actor, "Другой контакт", number)).Id);
        }
        var before = await YealinkDirectoryAsync(db);
        Assert.Equal(409, YealinkStatus(await controller.ImportYealinkXml(file, decisionsJson: decisions)));
        Assert.Null(db.Database.CurrentTransaction);
        Assert.Equal(before, await YealinkDirectoryAsync(db));
    }

    [Theory]
    [InlineData("createClient")]
    [InlineData("createExternal")]
    public async Task YealinkDecision_NewMatchOnCreateRollsBackEarlierUpdate(string action)
    {
        await using var db = await SqliteTestContextFactory.CreateAsync();
        var (controller, actor) = await YealinkAdminAsync(db);
        await CreateExternalContactAsync(db, actor, "Первый контакт", "79001110002");
        var file = YealinkBook(("79001110002", "79001110088"), ("79001110099", ""));
        var preview = YealinkSuccess(await controller.ImportYealinkXml(file, dryRun: true));
        Assert.Equal("Existing", preview.Details[0].Action);
        Assert.Equal("WouldCreateExternal", preview.Details[1].Action);
        var decisions = JsonSerializer.Serialize(new object[] { YealinkUpdate(preview.Details[0]), new { rowId = 2, action } });
        await CreateClientAsync(db, actor, "Добавлен после предпросмотра", "89001110099");
        var before = await YealinkDirectoryAsync(db);

        Assert.Equal(409, YealinkStatus(await controller.ImportYealinkXml(file, decisionsJson: decisions)));
        Assert.Null(db.Database.CurrentTransaction);
        Assert.Equal(before, await YealinkDirectoryAsync(db));
    }

    [Theory]
    [InlineData("[")]
    [InlineData("null")]
    [InlineData("{}")]
    [InlineData("[null]")]
    [InlineData("""[{"rowId":0,"action":"createClient"}]""")]
    [InlineData("""[{"rowId":1,"action":"skip"},{"rowId":1,"action":"createClient"}]""")]
    [InlineData("""[{"rowId":1,"action":"createClient"},{"rowId":2,"action":"unknown"}]""")]
    public async Task YealinkDecision_MalformedDecisionListNeverFallsBackToCreatingContacts(string decisions)
    {
        await using var db = await SqliteTestContextFactory.CreateAsync();
        var (controller, _) = await YealinkAdminAsync(db);
        var file = YealinkBook(("79001110001", ""), ("79001110002", ""));
        var before = await YealinkDirectoryAsync(db);
        Assert.Equal(400, YealinkStatus(await controller.ImportYealinkXml(file, decisionsJson: decisions)));
        Assert.Equal(before, await YealinkDirectoryAsync(db));
    }

    [Theory]
    [InlineData("""[{"rowId":1,"action":"updateExisting"}]""")]
    [InlineData("""[{"rowId":1,"action":"updateExisting","expectedSourceType":"client"}]""")]
    [InlineData("""[{"rowId":1,"action":"updateExisting","expectedSourceId":1}]""")]
    [InlineData("""[{"rowId":1,"action":"updateExisting","expectedSourceType":"client","expectedSourceId":0}]""")]
    [InlineData("""[{"rowId":1,"action":"updateExisting","expectedSourceType":"other","expectedSourceId":1}]""")]
    public async Task YealinkDecision_UpdateRequiresAValidSourcePair(string decisions)
    {
        await using var db = await SqliteTestContextFactory.CreateAsync();
        var (controller, actor) = await YealinkAdminAsync(db);
        await CreateClientAsync(db, actor, "Клиент", "79001110001");
        var file = YealinkBook(("79001110001", "79001110088"));
        var before = await YealinkDirectoryAsync(db);
        Assert.Equal(400, YealinkStatus(await controller.ImportYealinkXml(file, decisionsJson: decisions)));
        Assert.Equal(before, await YealinkDirectoryAsync(db));
    }

    [Fact]
    public async Task YealinkDecision_DryRunAcceptsOldUpdateAndPartialDecisionsKeepOtherDefaults()
    {
        await using var db = await SqliteTestContextFactory.CreateAsync();
        var (controller, actor) = await YealinkAdminAsync(db);
        await CreateClientAsync(db, actor, "Клиент", "79001110001");
        var file = YealinkBook(("79001110001", "79001110088"), ("79001110002", ""), ("79001110003", ""));
        var before = await YealinkDirectoryAsync(db);
        var preview = YealinkSuccess(await controller.ImportYealinkXml(file, true, """[{"rowId":1,"action":"updateExisting"}]"""));
        Assert.True(preview.DryRun);
        Assert.Equal(0, preview.Updated);
        Assert.Equal(2, preview.Created);
        Assert.Equal(before, await YealinkDirectoryAsync(db));

        var result = YealinkSuccess(await controller.ImportYealinkXml(file, decisionsJson: """[{"rowId":2,"action":"skip"}]"""));
        Assert.Equal(1, result.SkippedExisting);
        Assert.Equal(1, result.SkippedByUser);
        Assert.Equal(1, result.Created);
        Assert.Equal("79001110003", (await db.ExternalContacts.AsNoTracking().SingleAsync()).Phone);
        Assert.DoesNotContain("79001110088", (await db.Clients.AsNoTracking().SingleAsync()).Notes);
    }

    [Fact]
    public async Task YealinkDecision_LegacyImportWithoutDecisionsRemainsIdempotent()
    {
        await using var db = await SqliteTestContextFactory.CreateAsync();
        var (controller, _) = await YealinkAdminAsync(db);
        var file = YealinkBook(("79001110001", ""));
        Assert.Equal(1, YealinkSuccess(await controller.ImportYealinkXml(file, dryRun: true)).Created);
        Assert.Empty(await db.ExternalContacts.AsNoTracking().ToArrayAsync());
        Assert.Equal(1, YealinkSuccess(await controller.ImportYealinkXml(file)).Created);
        var before = await YealinkDirectoryAsync(db);
        var repeated = YealinkSuccess(await controller.ImportYealinkXml(file));
        Assert.Equal(1, repeated.SkippedExisting);
        Assert.Equal(0, repeated.Created);
        Assert.Equal(before, await YealinkDirectoryAsync(db));
        Assert.Empty(await db.Clients.AsNoTracking().ToArrayAsync());
    }
}
