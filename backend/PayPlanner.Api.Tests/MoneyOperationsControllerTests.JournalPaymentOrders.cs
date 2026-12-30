using System.Text;
using System.Xml.Linq;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Responses;
using Xunit;

namespace PayPlanner.Api.Tests;

public partial class MoneyOperationsControllerTests
{
    private static MoneyOperation JournalOrderMovement(int id, DateTime date, decimal amount, string? order) => new()
    {
        Id = id,
        Source = MoneyOperationSource.Bank,
        AccountingType = MoneyOperationAccountingType.Fact,
        Direction = MoneyOperationDirection.Income,
        Date = date,
        Currency = "RUB",
        Amount = amount,
        CounterpartyName = "Контрагент",
        PaymentOrderNumber = order,
    };

    private static Payment JournalOrderPayment(int id, DateTime date, decimal amount, string? order) => new()
    {
        Id = id,
        Type = PaymentType.Expense,
        Status = PaymentStatus.Completed,
        DocumentKind = DocumentKind.Payment,
        Date = date,
        Amount = amount,
        PaidAmount = amount,
        CounterpartyName = "Контрагент",
        PaymentOrderNumber = order,
    };

    [Fact]
    public async Task JournalPaymentOrders_NumberSearchKeepsBothSourcesAndTotalsAcrossPages()
    {
        await using var db = await CreateContextAsync();
        var day = new DateTime(2026, 10, 28);
        // Two source records can share the same local ID, number, amount and date.
        db.MoneyOperations.AddRange(
            JournalOrderMovement(41, day, 12m, "00071"),
            JournalOrderMovement(42, day, 25m, "O-00071-2"),
            JournalOrderMovement(43, day, 30m, "O-00071-3"),
            JournalOrderMovement(44, day, 200m, "OTHER"));
        db.Payments.AddRange(
            JournalOrderPayment(41, day, 12m, "00071"),
            JournalOrderPayment(42, day, 20m, "P-00071-2"),
            JournalOrderPayment(43, day, 52m, "P-00071-3"),
            JournalOrderPayment(44, day, 300m, null));
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        var controller = await CreateAuthorizedJournalControllerAsync(db);
        const string search = "  00071  ";

        async Task<MoneyOperationsPageResponse> Page(int number)
        {
            var result = await controller.GetPaged(null, null, null, null, null,
                search: search, page: number, pageSize: 5);
            return Assert.IsType<MoneyOperationsPageResponse>(Assert.IsType<OkObjectResult>(result.Result).Value);
        }

        var first = await Page(1);
        var second = await Page(2);
        Assert.All(new[] { first, second }, page =>
        {
            Assert.Equal(6, page.Total);
            Assert.Equal(67m, page.Summary.Income);
            Assert.Equal(84m, page.Summary.Expense);
            Assert.Equal(-17m, page.Summary.EndBalance);
            Assert.Equal(3, page.Summary.IncomeCount);
            Assert.Equal(3, page.Summary.ExpenseCount);
        });
        Assert.Equal(5, first.Items.Count);
        Assert.Single(second.Items);
        var items = first.Items.Concat(second.Items).ToArray();
        Assert.Equal(new[] { 43, 42, 41, -41, -42, -43 }, items.Select(row => row.Id));
        var orders = new[] { "O-00071-3", "O-00071-2", "00071", "00071", "P-00071-2", "P-00071-3" };
        Assert.Equal(orders, items.Select(row => row.PaymentOrderNumber));
        Assert.All(items.Where(row => row.Id < 0), row =>
        {
            Assert.True(row.IsReadonly);
            Assert.Equal(-row.Id, row.RelatedPaymentId);
        });
        var csv = Assert.IsType<FileContentResult>(await controller.ExportCsv(null, null, null, null, null, search: search));
        var lines = Encoding.UTF8.GetString(csv.FileContents).Split('\n', StringSplitOptions.RemoveEmptyEntries);
        var column = Array.IndexOf(lines[0].Split(';'), "Платежное поручение");
        Assert.True(column >= 0);
        Assert.Equal(orders, lines.Skip(1).Select(line => line.Split(';')[column]));
    }

    [Fact]
    public async Task JournalPaymentOrders_ExcelKeepsLeadingZeroesAndNumericAmountsAndPrintUsesSameFilter()
    {
        await using var db = await CreateContextAsync();
        var day = new DateTime(2026, 10, 28);
        var movement = JournalOrderMovement(1, day, 120m, "000711");
        movement.VatRate = 20m;
        movement.VatAmount = 20m;
        db.MoneyOperations.Add(movement);
        db.Payments.AddRange(JournalOrderPayment(1, day, 9m, "000712"), JournalOrderPayment(2, day, 90m, "OTHER"));
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        var controller = await CreateAuthorizedJournalControllerAsync(db);

        var excel = Assert.IsType<FileContentResult>(await controller.ExportExcel(null, null, null, null, null, search: "00071"));
        XNamespace ss = "urn:schemas-microsoft-com:office:spreadsheet";
        using var stream = new MemoryStream(excel.FileContents);
        var rows = XDocument.Load(stream).Descendants(ss + "Row")
            .Select(row => row.Descendants(ss + "Data").ToArray()).ToArray();
        Assert.Equal(3, rows.Length);
        XElement Cell(int row, string title) => rows[row][Array.FindIndex(rows[0], cell => cell.Value == title)];
        Assert.Equal("000711", Cell(1, "Платежное поручение").Value);
        Assert.Equal("000712", Cell(2, "Платежное поручение").Value);
        foreach (var index in new[] { 1, 2 })
        {
            Assert.Equal("String", (string?)Cell(index, "Платежное поручение").Attribute(ss + "Type"));
            Assert.Equal("Number", (string?)Cell(index, "Сумма").Attribute(ss + "Type"));
        }
        Assert.Equal("Number", (string?)Cell(1, "Ставка НДС").Attribute(ss + "Type"));
        Assert.Equal("Number", (string?)Cell(1, "Сумма НДС").Attribute(ss + "Type"));

        var html = Assert.IsType<ContentResult>(await controller.Print(null, null, null, null, null, search: "00071")).Content;
        Assert.Contains("000711", html);
        Assert.Contains("000712", html);
        Assert.DoesNotContain("OTHER", html);
    }

    [Theory]
    [InlineData("last")]
    [InlineData("paid")]
    [InlineData("date")]
    public async Task JournalPaymentOrders_SqliteIncludesLastDayAndPriorEveningInOpeningBalance(string dateField)
    {
        await using var db = await CreateContextAsync();
        var day = new DateTime(2026, 10, 28);
        var previous = day.AddMinutes(-5);
        var next = day.AddDays(1);
        var evening = next.AddSeconds(-1);
        var payment = JournalOrderPayment(2, evening, 9m, "DAY-PAY");
        if (dateField is "last" or "paid")
        {
            payment.Date = previous;
            payment.PaidDate = dateField == "paid" ? evening : previous;
            payment.LastPaymentDate = dateField == "last" ? evening : null;
        }
        db.MoneyOperations.AddRange(
            JournalOrderMovement(1, previous, 100m, "PREV-MOVE"),
            JournalOrderMovement(2, evening, 40m, "DAY-MOVE"),
            JournalOrderMovement(3, next, 800m, "NEXT-MOVE"));
        db.Payments.AddRange(
            JournalOrderPayment(1, previous, 35m, "PREV-PAY"),
            payment,
            JournalOrderPayment(3, next, 200m, "NEXT-PAY"));
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        Assert.Equal(evening, (await db.MoneyOperations.AsNoTracking().SingleAsync(item => item.Id == 2)).Date);
        var stored = await db.Payments.AsNoTracking().SingleAsync(item => item.Id == 2);
        Assert.Equal(evening, stored.LastPaymentDate ?? stored.PaidDate ?? stored.Date);
        var controller = await CreateAuthorizedJournalControllerAsync(db);

        var result = await controller.GetPaged(day, day, null, null, null);
        var page = Assert.IsType<MoneyOperationsPageResponse>(Assert.IsType<OkObjectResult>(result.Result).Value);
        Assert.Equal(2, page.Total);
        Assert.Equal(new[] { 2, -2 }, page.Items.Select(item => item.Id));
        Assert.Equal(65m, page.Summary.StartBalance);
        Assert.Equal(40m, page.Summary.Income);
        Assert.Equal(9m, page.Summary.Expense);
        Assert.Equal(96m, page.Summary.EndBalance);
        var file = Assert.IsType<FileContentResult>(await controller.ExportCsv(day, day, null, null, null));
        var csv = Encoding.UTF8.GetString(file.FileContents);
        Assert.Contains("DAY-MOVE", csv);
        Assert.Contains("DAY-PAY", csv);
        Assert.DoesNotContain("PREV-", csv);
        Assert.DoesNotContain("NEXT-", csv);
    }
}
