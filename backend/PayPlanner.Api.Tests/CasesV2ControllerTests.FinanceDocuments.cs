using Microsoft.AspNetCore.Mvc;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Storage;
using Xunit;
using FinanceFilters = PayPlanner.Api.Controllers.V2.CasesV2Controller.CaseFinanceFilters;

namespace PayPlanner.Api.Tests;

public partial class CasesV2ControllerTests
{
    [Fact]
    public async Task GetFinance_WorkOrderActsRequireVisiblePublishedRecordsAndSeparateExportPermission()
    {
        var log = new RecordingCommandInterceptor();
        await using var db = await CreateContextAsync(log);
        var (actor, item) = await CreateFinanceCaseAsync(db);
        var order = new ClientCaseWorkOrder { ClientCase = item, Title = "Подготовка документов" };
        Act NewAct(string number, int days) => new()
        {
            Number = number,
            Date = FinanceDay.AddDays(days),
            Amount = 123m,
            ResponsibleId = actor.Id,
            Title = "Отчёт юриста",
            Status = ActStatus.Signed,
        };
        var ordinary = NewAct("Прямой", -1);
        var generated = NewAct("Опубликован", 0);
        var pending = NewAct("В очереди", 1);
        var hidden = NewAct("Чужой", 2);
        hidden.ResponsibleId = null;
        db.AddRange(order, ordinary, generated, pending, hidden);
        await db.SaveChangesAsync();

        var hash = new string('a', 64);
        ActCreateReceipt Receipt(Act act) => new()
        {
            ActorUserId = actor.Id,
            UploadKey = Guid.NewGuid(),
            Operation = "work-order",
            CaseId = item.Id,
            WorkOrderId = order.Id,
            ActId = act.Id,
            CommandSha256 = hash,
        };
        GeneratedFinancialDocumentAttempt Attempt(Act act, int? published) => new()
        {
            UploadKey = Guid.NewGuid(),
            ActorId = actor.Id,
            ActorName = actor.FullName,
            ClientCaseId = item.Id,
            WorkOrderId = order.Id,
            Kind = "act",
            EntityId = act.Id,
            PublishedDocumentId = published,
            FrozenDomainJson = "{}",
            ContentSizeBytes = 1,
            RequestSha256 = hash,
            FrozenDomainSha256 = hash,
            ContentSha256 = hash,
        };
        db.AddRange(Receipt(ordinary), Receipt(hidden), Attempt(generated, 71), Attempt(pending, null));
        await db.SaveChangesAsync();

        var acts = new FinanceFilters { Section = "acts" };
        log.Commands.Clear();
        var denied = await ReadFilteredFinanceAsync(CreateController(db, actor), item.Id, acts);
        Assert.Empty(denied.Acts);
        Assert.DoesNotContain(log.Commands, sql => sql.Contains("ActCreateReceipts", StringComparison.Ordinal));

        await GrantSectionPermissionAsync(db, actor, RolePermissionCatalog.Acts, canExport: false, viewScope: DataVisibilityScope.Own);
        var controller = CreateController(db, actor);
        var visible = await ReadFilteredFinanceAsync(controller, item.Id, acts);
        Assert.Equal(new[] { generated.Id, ordinary.Id }, visible.Acts.Select(row => row.Id));
        Assert.All(visible.Acts, row => Assert.Equal("Подписан", row.Status));
        Assert.False(visible.CanExport);
        Assert.IsType<ForbidResult>(await controller.ExportCaseFinanceCsv(item.Id, default, acts));
        var excluded = await ReadFilteredFinanceAsync(controller, item.Id, new() { Search = "Чужой" });
        Assert.Empty(excluded.Acts);
        Assert.True(excluded.CanExport);

        await GrantSectionPermissionAsync(db, actor, RolePermissionCatalog.Acts, viewScope: DataVisibilityScope.Own);
        controller = CreateController(db, actor);
        var sorted = await ReadFilteredFinanceAsync(controller, item.Id, new() { Order = "asc", Search = "ОТЧЕТ" });
        Assert.Equal(new[] { ordinary.Id, generated.Id }, sorted.Acts.Select(row => row.Id));
        Assert.Equal(0m, sorted.Totals.IncomeTotal);
        var csv = await ReadFinanceCsvAsync(controller, item.Id, new() { Section = "acts", DateFrom = "2096-02-29" });
        Assert.Contains("Опубликован", csv);
        Assert.DoesNotContain("Прямой", csv);
        Assert.DoesNotContain("В очереди", csv);
        Assert.DoesNotContain("Чужой", csv);
    }

    [Theory]
    [InlineData(RolePermissionCatalog.Accounts)]
    [InlineData(RolePermissionCatalog.Payments)]
    public async Task GetFinance_InvoiceActsRequireExplicitCaseLinkAndBothVisibilityScopes(string limitedSection)
    {
        await using var db = await CreateContextAsync();
        var (actor, item) = await CreateFinanceCaseAsync(db);
        await GrantSectionPermissionAsync(db, actor, RolePermissionCatalog.Acts);
        await GrantSectionPermissionAsync(db, actor, limitedSection, viewScope: DataVisibilityScope.Own);
        var ownClient = new Client { Name = "Доверитель", ResponsibleUserId = actor.Id };
        var other = new ClientCase { Client = item.Client, Title = "Другое дело", ResponsibleUserId = actor.Id };
        Payment Invoice(ClientCase owner)
        {
            var invoice = FinanceRow(owner, "Консультация");
            invoice.DocumentKind = DocumentKind.Invoice;
            invoice.Client = ownClient;
            invoice.Account = "С-13";
            return invoice;
        }
        Act FromInvoice(string number, Payment? invoice) => new()
        {
            Number = number,
            Date = FinanceDay,
            Amount = 123m,
            Invoice = invoice,
            InvoiceNumber = "С-13",
            Client = invoice?.Client ?? ownClient,
        };
        var direct = Invoice(item);
        var linked = Invoice(other);
        linked.InvoiceClientCases.Add(new InvoiceClientCase { ClientCase = item });
        var hidden = Invoice(item);
        hidden.Client = item.Client;
        var mistaken = FromInvoice("Ошибочный продавец", direct);
        mistaken.SellerCompanyId = 55;
        db.AddRange(FromInvoice("Прямой", direct), FromInvoice("Связанный", linked),
            FromInvoice("Скрытый", hidden), FromInvoice("Чужое дело", Invoice(other)),
            FromInvoice("Совпадение номера", null), mistaken);
        await db.SaveChangesAsync();
        var filters = new FinanceFilters { Section = "acts" };
        var result = await ReadFilteredFinanceAsync(CreateController(db, actor), item.Id, filters);
        Assert.Equal(new[] { "Прямой", "Связанный" }, result.Acts.Select(row => row.Number).Order(StringComparer.Ordinal));
        Assert.Empty(result.Invoices);
        Assert.Empty(result.Payments);

        await GrantSectionPermissionAsync(db, actor, RolePermissionCatalog.Accounts, canView: false, canExport: false);
        var noAccounts = await ReadFilteredFinanceAsync(CreateController(db, actor), item.Id, filters);
        Assert.Empty(noAccounts.Acts);
    }

    [Fact]
    public async Task GetFinance_PowersUseLatestAvailableCaseDocumentsAndLocalUploadDay()
    {
        var log = new RecordingCommandInterceptor();
        await using var db = await CreateContextAsync(log);
        var (actor, item) = await CreateFinanceCaseAsync(db);
        var other = new ClientCase { Client = item.Client, Title = "Другое дело", ResponsibleUserId = actor.Id };
        ClientCaseDocument Document(string name, string key, int version = 1) => new()
        {
            ClientCase = item,
            DocumentKey = key,
            Version = version,
            DocumentType = "Доверенность",
            OriginalFileName = name,
            StoredFileName = name,
            StoragePath = name,
            Status = "Подписана",
            UploadedAt = FinanceDay.AddHours(-5),
        };
        var current = Document("Новая.pdf", "power", 2);
        var older = Document("Архив.pdf", "Power");
        var independent = Document("Отдельная.pdf", "");
        independent.UploadedAt = FinanceDay.AddDays(-2);
        var changedType = Document("Вложение.pdf", "changed", 2);
        changedType.DocumentType = "Документ";
        var foreign = Document("Другой процесс.pdf", "power", 3);
        foreign.ClientCase = other;
        var removed = Document("Удалённая.pdf", "removed");
        var missing = Document("Нет файла.pdf", "missing", 2);
        var rows = new[] { current, older, independent, changedType, foreign, removed, missing,
            Document("Заменена.pdf", "changed"), Document("Старая.pdf", "missing") };
        db.ClientCaseDocuments.AddRange(rows);
        db.UserSettings.Add(new UserSetting { UserId = actor.Id, Key = CalendarTimeZoneHelper.UserTimeZoneSettingKey, Value = "Asia/Novosibirsk" });
        await db.SaveChangesAsync();
        db.StorageProductBindings.Add(new StorageProductBinding
        {
            Source = LegacyStorageSources.CaseDocuments,
            SourceId = removed.Id,
            StorageObject = new StorageObject { IsDeleted = true },
        });
        await db.SaveChangesAsync();

        var root = Directory.CreateTempSubdirectory();
        try
        {
            var storage = new LocalCaseDocumentStorage(new TestWebHostEnvironment { ContentRootPath = root.FullName });
            foreach (var row in rows.Where(row => row != missing))
                await storage.SaveAsync(row.StoragePath, new byte[] { 1 }, default);
            var controller = CreateController(db, actor, root.FullName);
            log.Commands.Clear();
            var selection = new FinanceFilters { Section = "powers", Order = "asc" };
            var powers = await ReadFilteredFinanceAsync(controller, item.Id, selection);
            Assert.Equal(new[] { independent.Id, current.Id }, powers.Powers.Select(row => row.Id));
            Assert.Equal(FinanceDay.Date, powers.Powers[1].Date);
            Assert.True(powers.CanExport);
            Assert.Equal(5, log.Commands.Count);
            Assert.Empty((await ReadFilteredFinanceAsync(controller, item.Id, new() { Search = "Архив" })).Powers);
            Assert.Empty((await ReadFilteredFinanceAsync(controller, item.Id, new() { Section = "payments" })).Powers);
            var csv = await ReadFinanceCsvAsync(controller, item.Id, new() { Section = "powers", DateFrom = "2096-02-29" });
            Assert.Contains("Новая.pdf", csv);
            Assert.DoesNotContain("Отдельная.pdf", csv);
            Assert.DoesNotContain("Другой процесс", csv);
        }
        finally
        {
            root.Delete(recursive: true);
        }
    }
}
