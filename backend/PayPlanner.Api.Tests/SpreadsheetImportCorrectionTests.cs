using System.Text;
using Microsoft.AspNetCore.Http;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Services;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed class SpreadsheetImportCorrectionTests
{
    private sealed class ImportFactory(SqliteConnection connection) : IDbContextFactory<PaymentContext>
    {
        public PaymentContext CreateDbContext() => new(new DbContextOptionsBuilder<PaymentContext>().UseSqlite(connection).Options);
    }

    [Theory]
    [InlineData(false, false)]
    [InlineData(false, true)]
    [InlineData(true, false)]
    public async Task ImportAndRollback_KeepActsWithCorrectionHistory(bool rollback, bool targetCorrection)
    {
        await using var connection = new SqliteConnection("Data Source=:memory:");
        await connection.OpenAsync();
        var factory = new ImportFactory(connection);
        await using var db = factory.CreateDbContext();
        await db.Database.EnsureCreatedAsync();
        var accessor = new HttpContextAccessor { HttpContext = new DefaultHttpContext() };
        var service = new SpreadsheetImportService(factory, accessor, NullLogger<SpreadsheetImportService>.Instance);
        var client = new Client { Name = "ООО Корректировка", IsActive = true };
        var target = new Act
        {
            Number = "42",
            Date = new DateTime(2032, 6, 1),
            Amount = 100m,
            Client = client,
            Comment = "UID 1С: ACT-REVISION",
        };
        db.Acts.Add(target);
        await db.SaveChangesAsync();

        async Task AddVersionAsync()
        {
            var other = new Act
            {
                Number = "42-A",
                Date = new DateTime(2032, 7, 1),
                Amount = 80m,
                ClientId = client.Id,
                OriginalActId = targetCorrection ? null : target.Id,
            };
            db.Acts.Add(other);
            if (targetCorrection) target.OriginalAct = other;
            await db.SaveChangesAsync();
        }

        var xml = """
            <?xml version="1.0" encoding="UTF-8"?>
            <ФайлОбмена xmlns="http://kub-24.ru/upload" ВерсияФормата="2.0">
              <Объект Нпп="1" Тип="ДокументСсылка.РеализацияТоваровУслуг" ИмяПравила="РеализацияТоваровУслуг">
                <Ссылка><Свойство Имя="{УникальныйИдентификатор}" Тип="Строка"><Значение>ACT-REVISION</Значение></Свойство></Ссылка>
                <Свойство Имя="Номер" Тип="Строка"><Значение>7</Значение></Свойство>
                <Свойство Имя="Дата" Тип="Дата"><Значение>2033-06-01T00:00:00</Значение></Свойство>
                <Свойство Имя="Контрагент" Тип="СправочникСсылка.Контрагенты"><Ссылка>
                  <Свойство Имя="Наименование" Тип="Строка"><Значение>ООО Корректировка</Значение></Свойство>
                </Ссылка></Свойство>
                <Свойство Имя="СуммаДокумента" Тип="Число"><Значение>100</Значение></Свойство>
              </Объект>
            </ФайлОбмена>
            """;
        var files = new[] { new SpreadsheetImportUploadFile("revision.xml", Encoding.UTF8.GetBytes(xml)) };
        var preview = await service.PreviewAsync(files);
        var row = Assert.Single(Assert.Single(preview.Sections, section => section.Key == "acts").Rows);
        Assert.Equal(SpreadsheetImportOperationAction.Updated, row.Action);
        if (!rollback) await AddVersionAsync();
        var batch = await service.ApplyAsync(files, new SpreadsheetImportApplyRequest
        {
            SelectedPreviewIds = [row.PreviewId],
            AllowUpdates = true,
            AllowClearingExistingValues = true,
        });
        var applied = Assert.Single(batch.Operations, operation => operation.SectionKey == "acts");
        if (rollback)
        {
            Assert.Equal(SpreadsheetImportOperationAction.Updated, applied.Action);
            await AddVersionAsync();
            var result = await service.RollbackAsync(batch.Id);
            var operation = Assert.Single(result.Operations, item => item.SectionKey == "acts");
            Assert.Equal(SpreadsheetImportRollbackAction.Skipped, operation.RollbackAction);
            Assert.Contains("корректиров", operation.RollbackMessage);
        }
        else
        {
            Assert.Equal(SpreadsheetImportOperationAction.Skipped, applied.Action);
            Assert.Contains("корректиров", applied.Message);
        }
        db.ChangeTracker.Clear();
        Assert.Equal(2, await db.Acts.CountAsync());
        Assert.Equal(rollback ? "7" : "42", (await db.Acts.SingleAsync(a => a.Id == target.Id)).Number);
        Assert.Equal(80m, (await db.Acts.SingleAsync(a => a.Id != target.Id)).Amount);
    }
}
