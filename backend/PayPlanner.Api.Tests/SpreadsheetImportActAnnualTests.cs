using System.Text;
using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Invoices;
using Xunit;

namespace PayPlanner.Api.Tests;

public partial class SpreadsheetImportServiceTests
{
    private const string AnnualOversizedImportNumber = "9999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999";

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task AnnualAct_ReimportByUniqueSourceIdPreservesTheOldYearFloorAndRollbackRetainsBothFloors(bool postgres)
    {
        await using var fixture = await BankImportProvenanceModelTests.ModelDatabase.CreateFromModelTemplateAsync(postgres, bankModelTemplate);
        var accessor = new HttpContextAccessor { HttpContext = new DefaultHttpContext() };
        var factory = new CompanyHistoryContextFactory(fixture.Db, postgres, accessor);
        var service = new SpreadsheetImportService(factory, accessor, NullLogger<SpreadsheetImportService>.Instance);
        var client = new Client { Name = "ООО Годовой акт", IsActive = true };
        var historical = new Act
        {
            Number = "42",
            Date = new DateTime(2032, 6, 1),
            Amount = 100m,
            Client = client,
            Comment = "UID 1С: ANNUAL-OLD",
        };
        fixture.Db.Acts.Add(historical);
        await fixture.Db.SaveChangesAsync();
        Assert.Empty(await fixture.Db.ActAnnualNumberCounters.ToArrayAsync());
        var xml = """
            <?xml version="1.0" encoding="UTF-8"?>
            <ФайлОбмена xmlns="http://kub-24.ru/upload" ВерсияФормата="2.0">
              <Объект Нпп="1" Тип="ДокументСсылка.РеализацияТоваровУслуг" ИмяПравила="РеализацияТоваровУслуг">
                <Ссылка><Свойство Имя="{УникальныйИдентификатор}" Тип="Строка"><Значение>ANNUAL-OLD</Значение></Свойство></Ссылка>
                <Свойство Имя="Номер" Тип="Строка"><Значение>7</Значение></Свойство>
                <Свойство Имя="Дата" Тип="Дата"><Значение>2033-06-01T00:00:00</Значение></Свойство>
                <Свойство Имя="Контрагент" Тип="СправочникСсылка.Контрагенты"><Ссылка>
                  <Свойство Имя="Наименование" Тип="Строка"><Значение>ООО Годовой акт</Значение></Свойство>
                </Ссылка></Свойство>
                <Свойство Имя="СуммаДокумента" Тип="Число"><Значение>100</Значение></Свойство>
              </Объект>
            </ФайлОбмена>
            """;
        var files = new[] { new SpreadsheetImportUploadFile("annual-reimport.xml", Encoding.UTF8.GetBytes(xml)) };
        var preview = await service.PreviewAsync(files);
        var row = Assert.Single(Assert.Single(preview.Sections, section => section.Key == "acts").Rows);
        Assert.Equal(SpreadsheetImportOperationAction.Updated, row.Action);
        var selection = SelectOwnershipRows(preview);
        selection.AllowUpdates = true;
        selection.AllowClearingExistingValues = true;

        var batch = await service.ApplyAsync(files, selection);

        Assert.Equal(SpreadsheetImportOperationAction.Updated, Assert.Single(batch.Operations, operation => operation.SectionKey == "acts").Action);
        await using var verify = factory.CreateDbContext();
        var moved = await verify.Acts.AsNoTracking().SingleAsync();
        Assert.Equal(historical.Id, moved.Id);
        Assert.Equal("7", moved.Number);
        Assert.Equal(new DateTime(2033, 6, 1), moved.Date);
        Assert.Equal(42, (await verify.ActAnnualNumberCounters.SingleAsync(counter => counter.Year == 2032)).LastNumber);
        Assert.Equal(7, (await verify.ActAnnualNumberCounters.SingleAsync(counter => counter.Year == 2033)).LastNumber);
        var numbering = new ActAnnualNumberingService(verify);
        Assert.Equal("43", await numbering.PreviewNextAsync(new DateTime(2032, 1, 1), default));
        Assert.Equal("8", await numbering.PreviewNextAsync(new DateTime(2033, 1, 1), default));

        var rollback = await service.RollbackAsync(batch.Id);

        Assert.Equal(SpreadsheetImportRollbackAction.Restored, Assert.Single(rollback.Operations, operation => operation.SectionKey == "acts").RollbackAction);
        verify.ChangeTracker.Clear();
        var restored = await verify.Acts.AsNoTracking().SingleAsync();
        Assert.Equal(historical.Id, restored.Id);
        Assert.Equal("42", restored.Number);
        Assert.Equal(new DateTime(2032, 6, 1), restored.Date);
        Assert.Equal("43", await numbering.PreviewNextAsync(new DateTime(2032, 1, 1), default));
        Assert.Equal("8", await numbering.PreviewNextAsync(new DateTime(2033, 1, 1), default));
    }

    [Theory]
    [InlineData(false, "42", 42L, "43", "44")]
    [InlineData(true, "42", 42L, "43", "44")]
    [InlineData(false, AnnualOversizedImportNumber, 1L, "2", "3")]
    [InlineData(true, AnnualOversizedImportNumber, 1L, "2", "3")]
    public async Task AnnualAct_ImportKeepsDuplicateNumbersAndRollbackDoesNotLowerTheIssuedFloor(bool postgres, string importedNumber, long floor, string nextNumber, string afterRollback)
    {
        await using var fixture = await BankImportProvenanceModelTests.ModelDatabase.CreateFromModelTemplateAsync(postgres, bankModelTemplate);
        var accessor = new HttpContextAccessor { HttpContext = new DefaultHttpContext() };
        var factory = new CompanyHistoryContextFactory(fixture.Db, postgres, accessor);
        var service = new SpreadsheetImportService(factory, accessor, NullLogger<SpreadsheetImportService>.Instance);
        var date = new DateTime(2050, 6, 1);
        await using (var transaction = await fixture.Db.Database.BeginTransactionAsync())
        {
            Assert.Equal("1", await new ActAnnualNumberingService(fixture.Db).NextAsync(date, default));
            await transaction.CommitAsync();
        }
        var files = new[]
        {
            CreateActFile(["Дата акта", "№ акта", "Сумма", "Контрагент", "Статус"],
                ["01.06.2050", importedNumber, "100", "Первый синтетический владелец", "Подписан"],
                ["01.06.2050", importedNumber, "200", "Второй синтетический владелец", "Подписан"])
        };
        var batch = await service.ApplyAsync(files, SelectOwnershipRows(await service.PreviewAsync(files)));
        Assert.Equal(SpreadsheetImportBatchStatus.Applied, batch.Status);
        await using var verify = factory.CreateDbContext();
        var imported = await verify.Acts.AsNoTracking().OrderBy(item => item.Id).ToArrayAsync();
        Assert.Equal(2, imported.Length);
        Assert.All(imported, act => Assert.Equal(importedNumber, act.Number));
        Assert.NotEqual(imported[0].ClientId, imported[1].ClientId);
        Assert.Equal(floor, (await verify.ActAnnualNumberCounters.SingleAsync()).LastNumber);
        await using (var transaction = await verify.Database.BeginTransactionAsync())
        {
            Assert.Equal(nextNumber, await new ActAnnualNumberingService(verify).NextAsync(date, default));
            await transaction.CommitAsync();
        }

        var rollback = await service.RollbackAsync(batch.Id);

        Assert.Equal(2, rollback.Operations.Count(item => item.SectionKey == "acts" && item.RollbackAction == SpreadsheetImportRollbackAction.Deleted));
        verify.ChangeTracker.Clear();
        Assert.Empty(await verify.Acts.ToArrayAsync());
        Assert.Equal(floor + 1, (await verify.ActAnnualNumberCounters.SingleAsync()).LastNumber);
        await using (var transaction = await verify.Database.BeginTransactionAsync())
        {
            Assert.Equal(afterRollback, await new ActAnnualNumberingService(verify).NextAsync(date, default));
            await transaction.CommitAsync();
        }
    }
}
