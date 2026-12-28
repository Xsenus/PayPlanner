using System.IO.Compression;
using System.Text.Json;
using System.Xml.Linq;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using Xunit;
using RegistryQuery = PayPlanner.Api.Controllers.V2.CasesV2Controller.FinanceRegistryQuery;

namespace PayPlanner.Api.Tests;

public partial class CasesV2ControllerTests
{
    [Fact]
    public async Task GetFinanceRegistry_SeparatesOffsettingDifferencesByInvoiceEvenWithEqualNumbers()
    {
        await using var db = await CreateContextAsync();
        var seed = await SeedRegistryCaseAsync(db);
        var a = seed.First.Id;
        var b = seed.Second.Id;
        var bank = RegistryAccount(a);
        // All three invoices have the same visible number. The first is paid in two parts.
        var first = RegistryInvoice(seed, a, 100.50m, 45.25m);
        var instalment = RegistryPayment(seed, a, 100.50m, 45.25m, "Платёж по графику");
        instalment.Invoice = first.Invoice;
        var second = RegistryInvoice(seed, a, 90m, 25.25m);
        var expense = RegistryInvoice(seed, b, 200m, 10.05m, PaymentType.Expense);
        db.AddRange(first, instalment, second, expense, RegistryOperation(first, 22.12m, bank),
            RegistryOperation(first, 18.03m, bank), RegistryOperation(second, 30.35m, bank),
            RegistryOperation(expense, 11.30m, RegistryAccount(b)),
            RegistryPayment(seed, a, 1.10m, 1.10m, "Без расхождения"));
        await db.SaveChangesAsync();

        var summary = await ReadRegistryAsync(db, seed);
        Assert.Null(summary.Discrepancies);
        var income = Assert.Single(summary.Totals, total => total.CompanyId == a).Income;
        Assert.Equal(0m, income.Difference);
        Assert.Equal(2, income.DiscrepancyCount);
        var expenses = Assert.Single(summary.Totals, total => total.CompanyId == b);
        Assert.Equal(0, expenses.Income.DiscrepancyCount);
        Assert.Equal(1, expenses.Expense.DiscrepancyCount);

        RegistryQuery Query(int page) => new()
        {
            Page = 2,
            PageSize = 1,
            DifferenceCompanyId = a,
            DifferenceDirection = "Income",
            DifferencePage = page,
            DifferencePageSize = 1,
        };
        var firstPage = await ReadRegistryAsync(db, seed, Query(1));
        var secondPage = await ReadRegistryAsync(db, seed, Query(2));
        Assert.Equal(Assert.Single(firstPage.Items).Key, Assert.Single(secondPage.Items).Key);
        Assert.NotNull(firstPage.Discrepancies);
        Assert.NotNull(secondPage.Discrepancies);
        Assert.Equal(2, firstPage.Discrepancies.Total);
        Assert.Equal(2, secondPage.Discrepancies.Page);
        var groups = new[] { Assert.Single(firstPage.Discrepancies.Items), Assert.Single(secondPage.Discrepancies.Items) };
        Assert.NotEqual(groups[0].Key, groups[1].Key);
        Assert.All(groups, group =>
        {
            Assert.Equal(a, group.CompanyId);
            Assert.Equal("Income", group.Direction);
            Assert.False(string.IsNullOrWhiteSpace(group.Label));
            Assert.Equal(group.Paid, group.Items.Sum(row => row.Paid ?? 0m));
            Assert.Equal(group.Actual, group.Items.Where(row => row.Kind == "operation").Sum(row => row.Amount ?? 0m));
        });
        var positive = Assert.Single(groups, group => group.Difference == 5.10m);
        Assert.Equal(45.25m, positive.Paid);
        Assert.Equal(40.15m, positive.Actual);
        Assert.Contains(positive.Items, row => row.Key == $"payment:{instalment.Id}");
        var negative = Assert.Single(groups, group => group.Difference == -5.10m);
        Assert.Contains(negative.Items, row => row.Key == $"invoice:{second.Id}");
        Assert.Equal(income.Difference, groups.Sum(group => group.Difference));

        var detail = await ReadRegistryAsync(db, seed, new() { DifferenceCompanyId = b, DifferenceDirection = "Expense" });
        Assert.NotNull(detail.Discrepancies);
        var debit = Assert.Single(detail.Discrepancies.Items);
        Assert.Equal(-1.25m, debit.Difference);
        Assert.Equal(expenses.Expense.Difference, debit.Difference);
        Assert.All(debit.Items, row => Assert.True(row.CompanyId == b && row.Direction == "Expense"));
    }

    [Fact]
    public async Task GetFinanceRegistry_AppliesFiltersBeforeGroupingDifferencesAndKeepsUnknownSellerSeparate()
    {
        await using var db = await CreateContextAsync();
        var seed = await SeedRegistryCaseAsync(db);
        var company = seed.First.Id;
        var invoice = RegistryInvoice(seed, company, 12m, 4.12m);
        var euroBank = RegistryAccount(company);
        euroBank.Name = "Банк EUR";
        euroBank.Currency = "EUR";
        var euro = RegistryOperation(invoice, 100m, euroBank);
        euro.Currency = "EUR";
        db.AddRange(invoice, RegistryOperation(invoice, 4.12m, RegistryAccount(company)), euro,
            RegistryPayment(seed, null, 50m, 7m, "Старая оплата"));
        await db.SaveChangesAsync();

        var visible = await ReadRegistryAsync(db, seed, new() { DifferenceCompanyId = 0, DifferenceDirection = "Income" });
        Assert.NotNull(visible.Discrepancies);
        Assert.Equal(7m, Assert.Single(visible.Discrepancies.Items).Difference);
        Assert.Equal(0, Assert.Single(visible.Totals, total => total.CompanyId == company).Income.DiscrepancyCount);
        var filtered = await ReadRegistryAsync(db, seed, new()
        {
            Kind = "operation",
            From = "2026-03-06",
            To = "2026-03-06",
            DifferenceCompanyId = company,
            DifferenceDirection = "Income",
        });
        Assert.True(filtered.Limited);
        Assert.Equal(2, filtered.Total);
        Assert.NotNull(filtered.Discrepancies);
        var cashOnly = Assert.Single(filtered.Discrepancies.Items);
        Assert.Equal(-4.12m, cashOnly.Difference);
        Assert.Equal(Assert.Single(filtered.Totals).Income.Difference, cashOnly.Difference);
        Assert.Equal("RUB", Assert.Single(cashOnly.Items).Currency);
    }

    [Fact]
    public async Task GetFinanceRegistry_RejectsInvalidDiscrepancyArguments()
    {
        await using var db = await CreateContextAsync();
        var seed = await SeedRegistryCaseAsync(db);
        var controller = CreateController(db, seed.Actor);
        foreach (var query in new RegistryQuery[]
        {
            new() { DifferenceCompanyId = 0 },
            new() { DifferenceDirection = "Income" },
            new() { DifferenceCompanyId = -1, DifferenceDirection = "Expense" },
            new() { DifferenceCompanyId = 0, DifferenceDirection = "Transfer" },
            new() { CompanyId = seed.First.Id, DifferenceCompanyId = seed.Second.Id, DifferenceDirection = "Income" },
            new() { DifferenceCompanyId = 0, DifferenceDirection = "Income", DifferencePage = 0 },
            new() { DifferenceCompanyId = 0, DifferenceDirection = "Income", DifferencePage = int.MaxValue },
            new() { DifferenceCompanyId = 0, DifferenceDirection = "Income", DifferencePageSize = 0 },
            new() { DifferenceCompanyId = 0, DifferenceDirection = "Income", DifferencePageSize = 51 },
        })
        {
            var result = await controller.GetFinanceRegistry(seed.Case.Id, query);
            Assert.IsType<BadRequestObjectResult>(result.Result);
        }
    }

    private static readonly XNamespace FinanceXml = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";

    private sealed record FinanceSheet(XDocument Document)
    {
        public IEnumerable<XElement> Rows => Document.Descendants(FinanceXml + "row").Where(row => (int)row.Attribute("r")! >= 6);
    }

    private static XElement? FinanceCell(XElement row, string column)
        => row.Elements(FinanceXml + "c").SingleOrDefault(cell => (string?)cell.Attribute("r") == column + row.Attribute("r")!.Value);

    private static decimal FinanceValue(XElement row, string column)
        => (decimal)FinanceCell(row, column)!.Element(FinanceXml + "v")!;

    private static async Task<(FinanceSheet Registry, FinanceSheet Totals, FinanceSheet Differences)> ReadFinanceWorkbookAsync(
        PaymentContext db, RegistryCase seed, RegistryQuery query)
    {
        var result = await CreateController(db, seed.Actor).ExportFinanceRegistryExcel(seed.Case.Id, query);
        var file = Assert.IsType<FileStreamResult>(result);
        await using var stream = file.FileStream;
        Assert.Equal("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", file.ContentType);
        Assert.EndsWith(".xlsx", file.FileDownloadName);
        Assert.Equal(0, stream.Position);
        using var archive = new ZipArchive(stream, ZipArchiveMode.Read);

        XDocument Load(string path)
        {
            using var contents = archive.GetEntry(path)!.Open();
            return XDocument.Load(contents);
        }
        var workbook = Load("xl/workbook.xml");
        Assert.Equal(new[] { "Реестр", "Сверка", "Расхождения" },
            workbook.Descendants(FinanceXml + "sheet").Select(sheet => sheet.Attribute("name")!.Value));
        var sheets = Enumerable.Range(1, 3).Select(i => new FinanceSheet(Load($"xl/worksheets/sheet{i}.xml"))).ToArray();
        Assert.All(sheets, sheet => Assert.Empty(sheet.Document.Descendants(FinanceXml + "f")));
        return (sheets[0], sheets[1], sheets[2]);
    }

    [Fact]
    public async Task ExportFinanceRegistryExcel_ExportsBothCompaniesAndAllDifferencesRegardlessOfOpenPages()
    {
        await using var db = await CreateContextAsync();
        var seed = await SeedRegistryCaseAsync(db);
        var a = seed.First.Id;
        var b = seed.Second.Id;
        var income = RegistryInvoice(seed, a, 120.45m, 45.20m);
        var expense = RegistryInvoice(seed, b, 210m, 40.15m, PaymentType.Expense);
        db.AddRange(income, expense, RegistryOperation(income, 41.20m, RegistryAccount(a)),
            RegistryOperation(expense, 50.15m, RegistryAccount(b)));
        await db.SaveChangesAsync();

        var query = new RegistryQuery
        {
            Page = 2,
            PageSize = 1,
            DifferenceCompanyId = a,
            DifferenceDirection = "Income",
            DifferencePageSize = 1,
        };
        var page = await ReadRegistryAsync(db, seed, query);
        Assert.True(page.CanExport);
        Assert.Single(page.Items);
        Assert.Equal(4, page.Total);
        var (registry, totals, differences) = await ReadFinanceWorkbookAsync(db, seed, query);
        var full = await ReadRegistryAsync(db, seed);
        Assert.Equal(full.Items.Select(row => row.Key), registry.Rows.Select(row => FinanceCell(row, "M")!.Value));
        var detailByGroup = differences.Rows.GroupBy(row => FinanceCell(row, "N")!.Value).ToArray();
        Assert.Equal(2, detailByGroup.Length);
        foreach (var (company, direction, expected) in new[]
        {
            (seed.First, "Доход", 4m),
            (seed.Second, "Расход", -10m),
        })
        {
            var total = Assert.Single(totals.Rows, row => FinanceCell(row, "A")?.Value == company.ShortName
                && FinanceCell(row, "B")?.Value == direction);
            Assert.Equal(expected, FinanceValue(total, "G"));
            Assert.Equal(1m, FinanceValue(total, "H"));
            var group = Assert.Single(detailByGroup, rows => FinanceCell(rows.First(), "A")?.Value == company.ShortName);
            var first = Assert.Single(group, row => FinanceCell(row, "F")?.Element(FinanceXml + "v") is not null);
            Assert.Equal(expected, FinanceValue(first, "F"));
            Assert.Equal(FinanceValue(total, "D"), FinanceValue(first, "D"));
            Assert.Equal(FinanceValue(total, "F"), FinanceValue(first, "E"));
            Assert.Equal(full.Items.Where(row => row.CompanyId == company.Id).Select(row => row.Key).Order(),
                group.Select(row => FinanceCell(row, "M")!.Value).Order());
        }
    }

    [Fact]
    public async Task ExportFinanceRegistryExcel_UsesAllFiltersAndPreservesTypedValuesAndLiteralText()
    {
        await using var db = await CreateContextAsync();
        var seed = await SeedRegistryCaseAsync(db);
        var a = seed.First.Id;
        const string caption = "=1+2 & <Сверка> 😀";
        var first = RegistryPayment(seed, a, 19.49m, 1.15m, caption + "\u0001", day: 2);
        first.PaymentOrderNumber = "000017";
        var last = RegistryPayment(seed, a, 2.50m, 0m, "Сверка", day: 4);
        var wrongKind = RegistryPayment(seed, a, 10m, 0m, "Сверка PRIVATE-KIND");
        wrongKind.DocumentKind = DocumentKind.Accrual;
        wrongKind.PlannedDate = RegistryDate(3);
        db.AddRange(first, last, wrongKind,
            RegistryPayment(seed, a, 30m, 0m, "Сверка PRIVATE-DATE", day: 5),
            RegistryPayment(seed, a, 40m, 0m, "PRIVATE-TEXT", day: 3),
            RegistryPayment(seed, seed.Second.Id, 50m, 0m, "Сверка PRIVATE-SELLER", day: 3));
        await db.SaveChangesAsync();

        var (registry, totals, differences) = await ReadFinanceWorkbookAsync(db, seed, new()
        {
            PageSize = 1,
            CompanyId = a,
            Search = "сверка",
            Kind = "payment",
            From = "2026-03-02",
            To = "2026-03-04",
            Sort = "amountAsc",
        });
        foreach (var sheet in new[] { registry, totals, differences })
            Assert.DoesNotContain("PRIVATE-", sheet.Document.Root!.Value);
        Assert.Equal(new[] { 2.50m, 19.49m }, registry.Rows.Select(row => FinanceValue(row, "H")));
        var payment = registry.Rows.Last();
        Assert.Equal((decimal)RegistryDate(2).ToOADate(), FinanceValue(payment, "A"));
        Assert.Equal("000017", FinanceCell(payment, "D")!.Value);
        Assert.Equal("inlineStr", FinanceCell(payment, "F")!.Attribute("t")!.Value);
        Assert.Equal(caption, FinanceCell(payment, "F")!.Value);
        Assert.Equal(1.15m, FinanceValue(payment, "I"));
        Assert.Equal(18.34m, FinanceValue(payment, "J"));
        var total = Assert.Single(totals.Rows, row => FinanceCell(row, "B")?.Value == "Доход");
        Assert.Equal(21.99m, FinanceValue(total, "C"));
        Assert.Equal(1.15m, FinanceValue(total, "G"));
        Assert.Equal(1.15m, FinanceValue(Assert.Single(differences.Rows), "F"));
    }

    [Fact]
    public async Task ExportFinanceRegistryExcel_RechecksExportGrantsOnEveryIncludedSection()
    {
        await using var db = await CreateContextAsync();
        var seed = await SeedRegistryCaseAsync(db);
        var a = seed.First.Id;
        var header = RegistryInvoice(seed, a, 50m, 10m);
        var contract = new Contract { SellerCompanyId = a, Number = "CON-7", Amount = 9900m, Date = RegistryDate(1) };
        db.AddRange(header, new ClientCaseContract { ClientCase = seed.Case, Contract = contract },
            new Act { Invoice = header, SellerCompanyId = a, Number = "ACT-3", Amount = 800m, Date = RegistryDate(2) },
            new PowerOfAttorney { ClientId = seed.Case.ClientId!.Value, Number = "POA-4", IssuedAt = RegistryDate(3) });
        await db.SaveChangesAsync();

        var original = await ReadRegistryAsync(db, seed);
        Assert.True(original.CanExport);
        Assert.Equal(4, original.Total);
        foreach (var section in new[] { RolePermissionCatalog.Cases, RolePermissionCatalog.Payments,
            RolePermissionCatalog.Accounts, RolePermissionCatalog.Contracts, RolePermissionCatalog.Acts, RolePermissionCatalog.Clients })
        {
            await GrantSectionPermissionAsync(db, seed.Actor, section, canExport: false);
            var page = await ReadRegistryAsync(db, seed);
            Assert.False(page.CanExport);
            Assert.Equal(original.Total, page.Total);
            var denied = await CreateController(db, seed.Actor, includeAdminRoleClaim: true)
                .ExportFinanceRegistryExcel(seed.Case.Id, new() { PageSize = 1 });
            Assert.IsType<ForbidResult>(denied);
            await GrantSectionPermissionAsync(db, seed.Actor, section);
        }

        var controller = CreateController(db, seed.Actor);
        Assert.IsType<NotFoundResult>(await controller.ExportFinanceRegistryExcel(int.MaxValue, new()));
        Assert.IsType<BadRequestObjectResult>(await controller.ExportFinanceRegistryExcel(seed.Case.Id, new() { From = "invalid" }));
    }

    [Fact]
    public async Task ExportFinanceRegistryExcel_RevokedSellerDisappearsFromEverySheetAndDetail()
    {
        await using var db = await CreateContextAsync();
        var seed = await SeedRegistryCaseAsync(db);
        var b = seed.Second.Id;
        var invoice = RegistryInvoice(seed, b, 120m, 15m);
        invoice.Description = "PRIVATE-INVOICE";
        var operation = RegistryOperation(invoice, 10m, RegistryAccount(b));
        operation.PaymentOrderNumber = "PRIVATE-BANK";
        db.AddRange(invoice, operation, RegistryPayment(seed, seed.First.Id, 80m, 5m, "Открытый платёж"));
        await db.SaveChangesAsync();
        var query = new RegistryQuery { DifferenceCompanyId = b, DifferenceDirection = "Income" };
        var before = await ReadRegistryAsync(db, seed, query);
        Assert.NotNull(before.Discrepancies);
        Assert.Equal(5m, Assert.Single(before.Discrepancies.Items).Difference);

        await db.UserCompanyAccesses.Where(x => x.UserId == seed.Actor.Id && x.LegalEntityId == b).ExecuteDeleteAsync();
        var after = await ReadRegistryAsync(db, seed, query);
        Assert.True(after.Limited);
        Assert.NotNull(after.Discrepancies);
        Assert.Equal(0, after.Discrepancies.Total);
        Assert.Empty(after.Discrepancies.Items);
        Assert.DoesNotContain("PRIVATE-", JsonSerializer.Serialize(after));
        var (registry, totals, differences) = await ReadFinanceWorkbookAsync(db, seed, new());
        foreach (var sheet in new[] { registry, totals, differences })
        {
            var text = sheet.Document.Root!.Value;
            Assert.DoesNotContain("PRIVATE-", text);
            Assert.DoesNotContain(seed.Second.ShortName, text);
            Assert.Contains("Сверка может быть неполной", text);
        }
        Assert.Equal("Открытый платёж", FinanceCell(Assert.Single(registry.Rows), "F")!.Value);
        Assert.Equal(5m, FinanceValue(Assert.Single(differences.Rows), "F"));
    }
}
