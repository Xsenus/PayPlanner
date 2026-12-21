using System.IO.Compression;
using System.Net;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services.Invoices;
using Xunit;

namespace PayPlanner.Api.Tests;

public partial class InvoiceDocumentTemplateTests
{
    [Fact]
    public async Task InvoiceVatLayout_ClearingSavedRateUpdatesPreviewPrintPdfAndWordWithoutChangingAmount()
    {
        await using var db = await CreateContextAsync();
        var editor = await CreateAccountsUserAsync(db, "invoice-vat", canExport: true);
        var client = new Client { Name = "Тестовый заказчик", IsActive = true };
        db.Clients.Add(client);
        await db.SaveChangesAsync();
        var pdf = new ImagePrintPdfRecorder();
        var controller = CreateController(db, isAdmin: false, userId: editor.Id, pdfService: pdf);
        var line = new InvoiceLineItemRequest { Name = "Услуга", Price = 122m, Quantity = 1m, Unit = "шт", VatRate = "22" };
        var request = new UpsertInvoiceRequest
        {
            ClientId = client.Id,
            Number = "VAT-42",
            Date = new DateTime(2026, 12, 21),
            Amount = 122m,
            Type = PaymentType.Income,
            LineItems = [line],
        };
        var creation = await controller.Create(request, default);
        var invoice = Assert.IsType<InvoiceDto>(Assert.IsType<CreatedResult>(creation.Result).Value);
        var firstPreview = Assert.IsType<ContentResult>(await controller.GetPreview(invoice.Id));
        Assert.Contains("22% / 22,00", WebUtility.HtmlDecode(firstPreview.Content));

        db.ChangeTracker.Clear();
        line.VatRate = null;
        var update = await controller.Update(invoice.Id, request, default);
        var saved = Assert.IsType<InvoiceDto>(Assert.IsType<OkObjectResult>(update.Result).Value);
        Assert.Null(Assert.Single(saved.LineItems).VatRate);
        Assert.Equal(122m, saved.Amount);
        db.ChangeTracker.Clear();
        Assert.Null((await db.InvoiceLineItems.AsNoTracking().SingleAsync()).VatRate);

        static void AssertPrinted(string html)
        {
            Assert.DoesNotContain("class=\"vat\"", html);
            Assert.DoesNotContain("По реквизитам документа", html);
            Assert.DoesNotContain("НДС", html);
            Assert.Contains("Всего к оплате:", html);
            Assert.Contains("122,00", html);
        }

        AssertPrinted(Assert.IsType<ContentResult>(await controller.GetPreview(invoice.Id)).Content!);
        AssertPrinted(Assert.IsType<ContentResult>(await controller.PreparePrintDocument(invoice.Id)).Content!);
        Assert.IsType<FileContentResult>(await controller.PreparePrintDocument(invoice.Id, format: "pdf"));
        AssertPrinted(pdf.Html);
        Assert.IsType<FileContentResult>(await controller.GetDocument(invoice.Id, "pdf"));
        AssertPrinted(pdf.Html);
        var word = Assert.IsType<FileContentResult>(await controller.GetDocument(invoice.Id, "word"));
        using var archive = new ZipArchive(new MemoryStream(word.FileContents));
        using var reader = new StreamReader(archive.GetEntry("word/afchunk.html")!.Open());
        AssertPrinted(await reader.ReadToEndAsync());
        Assert.Equal(122m, (await db.Payments.AsNoTracking().SingleAsync(row => row.Id == invoice.Id)).Amount);
    }

    [Theory]
    [InlineData(null, false)]
    [InlineData("none", true)]
    [InlineData("0", true)]
    public async Task InvoiceVatLayout_LegacyNotesPreserveExplicitRatesAndLeaveStoredTextUntouched(string? rate, bool hasRate)
    {
        await using var db = await CreateContextAsync();
        var id = await CreateInvoiceDocumentFixtureAsync(db);
        var payment = await db.Payments.SingleAsync(row => row.Id == id);
        db.InvoiceLineItems.RemoveRange(await db.InvoiceLineItems.Where(row => row.PaymentId == id).ToArrayAsync());
        var notes = InvoiceLineItemStorage.MergeIntoSystemNotes("Старая запись",
            [new() { Name = "Услуга из примечания", Quantity = 1, Price = payment.Amount, VatRate = rate }]);
        payment.SystemNotes = notes;
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        var preview = Assert.IsType<ContentResult>(await CreateController(db, isAdmin: true).GetPreview(id));
        var html = WebUtility.HtmlDecode(preview.Content!);
        Assert.Contains("Услуга из примечания", html);
        Assert.Equal(hasRate, html.Contains("<th class=\"vat\">НДС</th>", StringComparison.Ordinal));
        if (rate == "none") Assert.Contains("Без НДС", html);
        if (rate == "0") Assert.Contains("0% / 0,00", html);
        if (!hasRate) Assert.DoesNotContain("НДС", html);
        Assert.Equal(notes, (await db.Payments.AsNoTracking().SingleAsync(row => row.Id == id)).SystemNotes);
        Assert.False(await db.InvoiceLineItems.AnyAsync(row => row.PaymentId == id));
    }

    [Theory]
    [InlineData(null, false, null, null)]
    [InlineData("УСН", false, false, null)]
    [InlineData("ОСНО", false, null, null)]
    [InlineData(null, false, true, "Без НДС")]
    [InlineData("УСН", true, false, "Ставка не указана")]
    [InlineData(null, true, true, "Без НДС")]
    public void InvoiceVatLayout_NoRatesKeepsOnlyExplicitSellerSummaryInBothBuiltInTables(
        string? taxSystem, bool useSeller, bool? exempt, string? expected)
    {
        var seller = new LegalEntity { ShortName = "Продавец", TaxSystem = taxSystem, VatWithoutVat = exempt };
        var payment = new Payment { Type = PaymentType.Income, Amount = 122m, Date = new DateTime(2026, 12, 21) };
        foreach (var source in new[] { InvoiceDocumentTemplateEngine.DefaultTemplateHtml, InvoiceDocumentTemplateEngine.OfferTemplateHtml })
        {
            var html = InvoiceDocumentTemplateEngine.RenderForBuyer(source.ReplaceLineEndings("\r\n"), payment, [], seller,
                false, null, null, includeBuyerPassport: false, useSellerVatWhenUnspecified: useSeller);
            var table = WebUtility.HtmlDecode(html[..html.IndexOf("<div class=\"summary-line\">", StringComparison.Ordinal)]);
            Assert.DoesNotContain("class=\"vat\"", table);
            Assert.DoesNotContain("Итого без НДС", table);
            Assert.DoesNotContain("По реквизитам документа", table);
            Assert.Contains("Всего к оплате:", table);
            Assert.Contains("<td class=\"totals-value\">122,00</td>", table);
            if (expected is null) Assert.DoesNotContain("НДС", table);
            else Assert.Contains($"<td class=\"totals-value\">{expected}</td>", table);
        }
    }

    [Theory]
    [InlineData("none", "Без НДС")]
    [InlineData("0", "0% / 0,00")]
    [InlineData("22", "22% / 22,00")]
    public void InvoiceVatLayout_OneExplicitRateRetainsColumnAndNetTotal(string rate, string expected)
    {
        var html = WebUtility.HtmlDecode(InvoiceDocumentTemplateEngine.RenderForBuyer(
            InvoiceDocumentTemplateEngine.DefaultTemplateHtml, new Payment { Type = PaymentType.Income, Amount = 123m },
            [new() { Name = "А", Quantity = 1, Price = 122m, VatRate = rate }, new() { Name = "Б", Quantity = 1, Price = 1m }],
            null, false, null, null, includeBuyerPassport: false, useSellerVatWhenUnspecified: true));
        Assert.Contains("<th class=\"vat\">НДС</th>", html);
        Assert.Contains($"<td class=\"vat\">{expected}</td>", html);
        Assert.Contains("Итого без НДС:", html);
        Assert.Contains("<td class=\"totals-value\">123,00</td>", html);
    }

    [Fact]
    public void InvoiceVatLayout_LeavesCustomCopiesAndUserTextIntact()
    {
        var payment = new Payment { Type = PaymentType.Income, Amount = 122m, Description = "НДС: По реквизитам документа" };
        var source = InvoiceDocumentTemplateEngine.DefaultTemplateHtml;
        string Render(string html, string key) => WebUtility.HtmlDecode(InvoiceDocumentTemplateEngine.RenderForBuyer(
            html, payment, [], null, false, null, null, includeBuyerPassport: false, templateKey: key));

        var standard = Render(source, InvoiceDocumentTemplateEngine.DefaultTemplateKey);
        Assert.Contains(payment.Description, standard);
        Assert.DoesNotContain("class=\"vat\"", standard);
        Assert.Contains("class=\"vat\"", Render(source, "my-copy"));
        var custom = Render(source + "<p>Моя строка</p>", InvoiceDocumentTemplateEngine.DefaultTemplateKey);
        Assert.Contains("<p>Моя строка</p>", custom);
        Assert.Contains("<th class=\"vat\">НДС</th>", custom);
        Assert.Contains("<td class=\"totals-value\">По реквизитам документа</td>", custom);
    }
}
