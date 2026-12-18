using PayPlanner.Api.Models;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services.Acts;
using PayPlanner.Api.Services.Invoices;
using PayPlanner.Api.Services.Tax;
using Xunit;

namespace PayPlanner.Api.Tests;

public class LineItemVatRenderingTests
{
    [Fact]
    public void ExplicitRates_FractionalLinesAndPrintedTotalsAgree_AndLegacyArithmeticIsPreserved()
    {
        var actLines = new[]
        {
            new ActLineItem { Name = "A", Quantity = 1.5m, Price = 0.01m, VatRate = "22" },
            new ActLineItem { Name = "B", Quantity = 1.5m, Price = 0.01m },
        };
        var invoiceLines = actLines.Select(l => new InvoiceLineItemDto { Name = l.Name, Quantity = l.Quantity, Price = l.Price, VatRate = l.VatRate }).ToArray();
        var invoice = new Payment { Amount = 0.04m, Type = PaymentType.Income };
        var act = new Act { Amount = 0.04m, Date = new DateTime(2026, 10, 10) };
        Assert.Equal("0,04|0,02;0,02;", Plain(InvoiceDocumentTemplateEngine.RenderHtml("{{invoice.total}}|{{#lineItems}}{{total}};{{/lineItems}}", invoice, invoiceLines, null, false)));
        Assert.Equal("0,04|0,02;0,02;", Plain(ActDocumentTemplateEngine.RenderHtml("{{act.total}}|{{#lineItems}}{{total}};{{/lineItems}}", act, actLines, null, false)));
        Assert.Equal(0.04m, PayPlanner.Api.Services.Tax.VatCalculator.DocumentTotal(invoiceLines.Select(l => new PayPlanner.Api.Services.Tax.VatLine(l.Quantity, l.Price, l.VatRate))));
        Assert.Equal(0.03m, PayPlanner.Api.Services.Tax.VatCalculator.DocumentTotal(invoiceLines.Select(l => new PayPlanner.Api.Services.Tax.VatLine(l.Quantity, l.Price, null))));
    }
    private static string Plain(string html) => System.Net.WebUtility.HtmlDecode(html).Replace(" ", " ").Replace(" ", " ");

    private static string RenderAct(LegalEntity? company, params ActLineItem[] lines)
    {
        var act = new Act { Number = "A-1", Date = new DateTime(2026, 10, 9), Amount = lines.Sum(l => l.Quantity * l.Price) };
        return Plain(ActDocumentTemplateEngine.RenderHtml(
            "{{act.vat}}|{{#lineItems}}{{name}}={{vat}};{{/lineItems}}", act, lines, company, false));
    }

    private static string RenderInvoice(LegalEntity? company, params InvoiceLineItemDto[] lines)
    {
        var payment = new Payment { Account = "5", Amount = lines.Sum(l => l.Quantity * l.Price), Type = PaymentType.Income };
        return Plain(InvoiceDocumentTemplateEngine.RenderHtml(
            "{{invoice.orderVatLabel}}|{{invoice.orderVatValue}}|{{#lineItems}}{{vat}};{{/lineItems}}", payment, lines, company, false));
    }

    [Fact]
    public void Act_WithRates_ShowsPerLineRateAndTotalVat()
    {
        var html = RenderAct(null,
            new ActLineItem { Name = "Консультация", Quantity = 1, Price = 1220m, VatRate = "22" },
            new ActLineItem { Name = "Выезд", Quantity = 1, Price = 500m, VatRate = "none" });

        Assert.Contains("220,00|", html);
        Assert.Contains("Консультация=22%;", html);
        Assert.Contains("Выезд=Без НДС;", html);
    }

    [Fact]
    public void Act_AllLinesWithoutVat_PrintsNoVat_AndLegacyActKeepsZero()
    {
        var exempt = RenderAct(null, new ActLineItem { Name = "Услуга", Quantity = 1, Price = 100m, VatRate = "none" });
        var legacy = RenderAct(null, new ActLineItem { Name = "Услуга", Quantity = 1, Price = 100m });

        Assert.StartsWith("Без НДС|", exempt);
        Assert.StartsWith("0,00|", legacy);
        Assert.Contains("Услуга=—;", legacy);
    }

    [Theory]
    [InlineData(null, "без НДС")]
    [InlineData("none", "без НДС")]
    [InlineData("0", "в том числе НДС 0,00 руб.")]
    [InlineData("22", "в том числе НДС 22,00 руб.")]
    public void Invoice_QrPurposeDistinguishesExplicitRatesAndKeepsLegacyInstructions(string? rate, string expected)
    {
        var totals = VatCalculator.Calculate([new VatLine(1, 122m, rate)]);
        var purpose = InvoiceDocumentTemplateEngine.BuildInvoiceQrPurpose(122m, new DateTime(2026, 10, 9), "А-5", totals);
        Assert.Contains("№А-5", purpose, StringComparison.Ordinal);
        Assert.EndsWith($"122,00 руб. ({expected})", purpose, StringComparison.Ordinal);
    }

    [Fact]
    public void Invoice_QrPurposeUsesTheSameRoundedVatAsThePrintedDocument()
    {
        var totals = VatCalculator.Calculate([new VatLine(1, 122m, "22"), new VatLine(1, 110m, "10"), new VatLine(1, 44m, "none")]);
        var purpose = InvoiceDocumentTemplateEngine.BuildInvoiceQrPurpose(totals.Total, new DateTime(2026, 10, 9), "А-6", totals);
        Assert.EndsWith("276,00 руб. (в том числе НДС 32,00 руб.)", purpose, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("22", "10", "1 100,00")]
    [InlineData("22", "none", "1 110,00")]
    [InlineData("0", "none", "1 330,00")]
    [InlineData(null, null, "1 330,00")]
    public void Invoice_SubtotalExcludesOnlyExplicitIncludedTax(string? first, string? second, string expected)
    {
        var invoice = new Payment { Account = "5", Amount = 1330m, Type = PaymentType.Income };
        InvoiceLineItemDto[] lines =
        [
            new() { Name = "A", Quantity = 1, Price = 1220m, VatRate = first },
            new() { Name = "B", Quantity = 1, Price = 110m, VatRate = second },
        ];
        var totals = Plain(InvoiceDocumentTemplateEngine.RenderHtml(
            "{{invoice.netTotal}}|{{invoice.subTotal}}|{{invoice.total}}", invoice, lines, null, false));
        Assert.Equal(expected + "|1 330,00|1 330,00", totals);
        var html = Plain(InvoiceDocumentTemplateEngine.RenderHtml(
            InvoiceDocumentTemplateEngine.DefaultTemplateHtml, invoice, lines, null, false));
        Assert.Contains($"<td class=\"totals-value\">{expected}</td>", html);
        Assert.Contains("<td class=\"totals-value\">1 330,00</td>", html);
    }

    [Fact]
    public void Invoice_WithRates_SumsRoundedLineVat_AndLabelsLines()
    {
        var html = RenderInvoice(null,
            new InvoiceLineItemDto { Name = "A", Quantity = 1, Price = 1220m, VatRate = "22" },
            new InvoiceLineItemDto { Name = "B", Quantity = 1, Price = 110m, VatRate = "10" });

        Assert.StartsWith("В том числе НДС:|230,00|", html);
        Assert.Contains("22% / 220,00;", html);
        Assert.Contains("10% / 10,00;", html);
    }

    [Fact]
    public void Invoice_RateOverridesSellerVatExemptFlag_AndNoRatesKeepsLegacyBehaviour()
    {
        var exemptSeller = new LegalEntity { ShortName = "ИП", VatWithoutVat = true };

        var withRate = RenderInvoice(exemptSeller, new InvoiceLineItemDto { Name = "A", Quantity = 1, Price = 122m, VatRate = "22" });
        var legacy = RenderInvoice(exemptSeller, new InvoiceLineItemDto { Name = "A", Quantity = 1, Price = 122m });

        Assert.StartsWith("В том числе НДС:|22,00|", withRate);
        Assert.StartsWith("Без налога (НДС):|-|", legacy);
        Assert.Contains("Без НДС;", legacy);
    }

    [Theory]
    [InlineData(null, false, "Ставка НДС не указана.", "Ставка не указана")]
    [InlineData(null, true, "Без НДС.", "-")]
    [InlineData("none", false, "Без НДС.", "-")]
    [InlineData("0", true, "В том числе НДС (0%) — 0,00 руб.", "0,00")]
    [InlineData("22", true, "В том числе НДС (22%) — 22,00 руб.", "22,00")]
    public void OfferAndOrder_UseActualRateThenExplicitSellerFlag(string? rate, bool exempt, string clause, string orderVat)
    {
        var seller = new LegalEntity { ShortName = "Тест", VatWithoutVat = exempt, TaxSystem = "УСН" };
        var payment = new Payment { Amount = 122m, Type = PaymentType.Income };
        InvoiceLineItemDto[] items = [new() { Name = "A", Price = 122m, Quantity = 1, VatRate = rate }];
        string Render(string html) => Plain(InvoiceDocumentTemplateEngine.RenderForBuyer(
            html, payment, items, seller, false, null, null, includeBuyerPassport: false, useSellerVatWhenUnspecified: true));

        var offer = Render(InvoiceDocumentTemplateEngine.OfferTemplateHtml);
        Assert.Contains("5.1. " + clause, offer);
        Assert.DoesNotContain("исполнитель применяет УСН", offer);
        Assert.Equal(orderVat + "|122,00", Render("{{invoice.orderVatValue}}|{{invoice.total}}"));
        Assert.Equal("5.1. Свой текст", Render("5.1. Свой текст"));
    }

    [Fact]
    public void UnspecifiedVat_DoesNotDeclareExemptionOrOverrideExplicitRatesInQr()
    {
        var date = new DateTime(2026, 12, 17);
        var missing = VatCalculator.Calculate([new VatLine(1m, 122m, null)]);
        Assert.DoesNotContain("НДС", InvoiceDocumentTemplateEngine.BuildInvoiceQrPurpose(122m, date, "Тест", missing, true));
        var mixed = VatCalculator.Calculate([new VatLine(1m, 122m, "22"), new VatLine(1m, 110m, "10")]);
        Assert.Contains("НДС 32,00", InvoiceDocumentTemplateEngine.BuildInvoiceQrPurpose(232m, date, "Тест", mixed, true));

        var offer = Plain(InvoiceDocumentTemplateEngine.RenderHtml(
            "{{invoice.offerVatClause}}", new Payment { Amount = 232m, Type = PaymentType.Income },
            [new() { Quantity = 1m, Price = 122m, VatRate = "22" }, new() { Quantity = 1m, Price = 110m, VatRate = "10" }], null, false));
        Assert.Equal("В том числе НДС (22%, 10%) — 32,00 руб.", offer);
    }

    [Fact]
    public void Invoice_PartialExemptionDoesNotExemptMissingRatesInPrintOfferOrQrWhenOptedIn()
    {
        var seller = new LegalEntity
        {
            ShortName = "Учебная компания",
            TaxSystem = "УСН",
            Inn = "0000000000",
            TreasuryBankName = "Учебный банк",
            TreasuryBankBik = "000000000",
            TreasuryAccountNumber = "00000000000000000000",
        };
        var payment = new Payment { Account = "Тест", Amount = 222m, Type = PaymentType.Income, Date = new DateTime(2026, 12, 18) };
        string[] Render(string? first, string? second, bool enabled = true)
        {
            InvoiceLineItemDto[] lines =
            [
                new() { Name = "A", Price = 122m, Quantity = 1, VatRate = first },
                new() { Name = "B", Price = 100m, Quantity = 1, VatRate = second },
            ];
            const string template = "{{invoice.vatText}}|{{invoice.orderVatValue}}|{{invoice.offerVatClause}}|{{invoice.total}}|"
                + "{{#lineItems}}{{vat}};{{/lineItems}}|{{invoice.qrCodeHtml}}";
            return Plain(InvoiceDocumentTemplateEngine.RenderForBuyer(template, payment, lines, seller, false, null, null,
                includeBuyerPassport: false, useSellerVatWhenUnspecified: enabled)).Split('|');
        }

        var missing = Render(null, null);
        var exempt = Render("none", "none");
        var partial = Render("none", null);
        Assert.Contains("data:image/png;base64,", partial[5]);
        Assert.Equal("Ставка не указана", partial[0]);
        Assert.Equal("Ставка не указана", partial[1]);
        Assert.Equal("Ставка НДС не указана.", partial[2]);
        Assert.Equal("222,00", partial[3]);
        Assert.Equal("Без НДС;—;", partial[4]);
        Assert.Equal(missing[5], partial[5]);
        Assert.NotEqual(exempt[5], partial[5]);
        Assert.Equal("Без НДС", exempt[0]);
        Assert.Equal(exempt[5], Render("none", null, enabled: false)[5]);
        Assert.Equal("В том числе НДС 0,00", Render("0", null)[0]);
        Assert.Equal("В том числе НДС 22,00", Render("22", null)[0]);
        seller.VatWithoutVat = true;
        var sellerExempt = Render("none", null);
        Assert.Equal("Без НДС", sellerExempt[0]);
        Assert.Equal(exempt[5], sellerExempt[5]);
    }

    [Fact]
    public void Invoice_ZeroRateIsNotTreatedAsNoVat()
    {
        var html = RenderInvoice(null, new InvoiceLineItemDto { Name = "A", Quantity = 1, Price = 100m, VatRate = "0" });

        Assert.StartsWith("В том числе НДС:|0,00|", html);
        Assert.Contains("0% / 0,00;", html);
    }
}

public class LineItemVatPersistenceTests
{
    private sealed class NoopForms : PayPlanner.Api.Services.IFormRequirementsService
    {
        public Task<List<string>> GetRequiredFieldsAsync(string section, CancellationToken ct = default) => Task.FromResult(new List<string>());
        public Task<List<string>> GetMissingFieldsAsync(string section, object model, CancellationToken ct = default) => Task.FromResult(new List<string>());
    }

    [Fact]
    public void RequestValidation_RejectsUnknownRateCode()
    {
        var request = new PayPlanner.Api.Models.Requests.ActLineItemRequest { SourceKey = "k", Name = "x", Quantity = 1, VatRate = "18" };
        var results = new List<System.ComponentModel.DataAnnotations.ValidationResult>();

        var valid = System.ComponentModel.DataAnnotations.Validator.TryValidateObject(
            request, new System.ComponentModel.DataAnnotations.ValidationContext(request), results, validateAllProperties: true);

        Assert.False(valid);
        Assert.Contains(results, r => r.ErrorMessage == "Неизвестная ставка НДС.");
    }

    [Fact]
    public async Task ManualAct_StoresAndReturnsLineVatRate_AndCorrectionCopiesIt()
    {
        await using var db = new PayPlanner.Api.Data.PaymentContext(
            new Microsoft.EntityFrameworkCore.DbContextOptionsBuilder<PayPlanner.Api.Data.PaymentContext>().UseSqlite("Data Source=:memory:").Options);
        await db.Database.OpenConnectionAsync();
        await db.Database.EnsureCreatedAsync();
        var client = new Client { Name = "Клиент" };
        db.Clients.Add(client);
        await db.SaveChangesAsync();
        var controller = new PayPlanner.Api.Controllers.ActsController(db, new NoopForms());

        var created = await controller.Create(new PayPlanner.Api.Models.Requests.UpsertActRequest
        {
            Number = "ACT-VAT-1",
            Date = new DateTime(2026, 10, 9),
            CreationMode = ActCreationMode.Manual,
            ClientId = client.Id,
            Status = ActStatus.Created,
            LineItems =
            [
                new PayPlanner.Api.Models.Requests.ActLineItemRequest { SourceKey = "m1", Name = "Консультация", Quantity = 1, Price = 1220m, VatRate = " 22% " },
                new PayPlanner.Api.Models.Requests.ActLineItemRequest { SourceKey = "m2", Name = "Выезд", Quantity = 1, Price = 500m },
            ],
        }, CancellationToken.None);

        var dto = Assert.IsType<ActDto>(Assert.IsType<Microsoft.AspNetCore.Mvc.CreatedResult>(created.Result).Value);
        Assert.Equal(new string?[] { "22", null }.AsEnumerable(), dto.LineItems.Select(l => l.VatRate));
        var stored = await db.Set<ActLineItem>().AsNoTracking().OrderBy(l => l.SortOrder).Select(l => l.VatRate).ToListAsync();
        Assert.Equal(new string?[] { "22", null }.AsEnumerable(), stored);
    }
}

public class InvoiceLineItemStorageVatTests
{
    [Fact]
    public void Normalize_KeepsKnownRateAndDropsEmpty()
    {
        var items = PayPlanner.Api.Services.Invoices.InvoiceLineItemStorage.Normalize(
        [
            new PayPlanner.Api.Models.Requests.InvoiceLineItemRequest { Name = "A", Quantity = 1, Price = 10m, VatRate = "10%" },
            new PayPlanner.Api.Models.Requests.InvoiceLineItemRequest { Name = "B", Quantity = 1, Price = 10m, VatRate = "  " },
            new PayPlanner.Api.Models.Requests.InvoiceLineItemRequest { Name = "C", Quantity = 1, Price = 10m, VatRate = "none" },
        ]);

        Assert.Equal(new string?[] { "10", null, "none" }.AsEnumerable(), items.Select(i => i.VatRate));
    }
}
