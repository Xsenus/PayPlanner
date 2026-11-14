using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Http;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using PayPlanner.Api.Controllers;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Invoices;
using System.Data.Common;
using System.Security.Claims;
using Xunit;

namespace PayPlanner.Api.Tests;

public partial class InvoicesControllerListTests
{
    [Theory]
    [InlineData(null)]
    [InlineData("SEARCH-109")]
    [InlineData("Lookup Client")]
    [InlineData("second historical row")]
    public async Task GetById_OpensEveryRegistryLink_WhenHistoricalInvoiceHasSeveralDocumentRows(string? search)
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db, "Lookup Client");
        var first = await CreateInvoiceDocumentAsync(db, "SEARCH-109", new DateTime(2025, 6, 7), 9750m);
        first.ClientId = client.Id;
        var second = CreatePayment(first.Date, 10750m, "second historical row");
        second.DocumentKind = DocumentKind.Invoice;
        second.InvoiceId = first.InvoiceId;
        second.Account = first.Account;
        second.AccountDate = first.AccountDate;
        second.ClientId = client.Id;
        db.Payments.Add(second);
        await db.SaveChangesAsync();
        var before = await db.Payments.AsNoTracking().OrderBy(row => row.Id)
            .Select(row => new { row.Id, row.InvoiceId, row.Account, row.Amount, row.PaidAmount, row.Status }).ToListAsync();

        var registry = new AccountsController(db);
        var page = Assert.IsType<AccountsPageResponse>(Assert.IsType<OkObjectResult>((await registry.GetRegistry(
            null, null, null, search, null, null, null, clientId: client.Id)).Result).Value);
        var row = Assert.Single(page.Items);
        var link = Assert.IsType<InvoiceDto>(row.Invoice);
        // Keep the established editor identity; the display aggregate must not become an editor ID.
        Assert.Equal(first.Id, link.Id);
        var opened = Assert.IsType<InvoiceDto>(Assert.IsType<OkObjectResult>((await CreateController(db)
            .GetById(link.Id, CancellationToken.None)).Result).Value);
        Assert.Equal(first.Id, opened.Id);
        Assert.Equal(client.Id, opened.ClientId);
        Assert.Equal(first.InvoiceId, opened.InvoiceEntityId);
        Assert.Equal(before, await db.Payments.AsNoTracking().OrderBy(item => item.Id)
            .Select(item => new { item.Id, item.InvoiceId, item.Account, item.Amount, item.PaidAmount, item.Status }).ToListAsync());
    }

    [Theory]
    [InlineData("number", false)]
    [InlineData("client", false)]
    [InlineData("number", true)]
    [InlineData("client", true)]
    [InlineData("line", true)]
    [InlineData("legacy-line", true)]
    public async Task Get_SearchKeepsDistinctInvoiceIds_WithSameNumberAndHidesUnrelatedOrArchivedDocuments(string by, bool restricted)
    {
        await using var db = await CreateContextAsync();
        var role = new Role { Name = restricted ? "lookup-own" : "admin", Description = "Lookup fixture" };
        role.Permissions.Add(new RolePermission { Section = RolePermissionCatalog.Accounts, CanView = true, ViewScope = DataVisibilityScope.Own });
        var user = new User { Email = "lookup@fixture.local", FullName = "Lookup", PasswordHash = "unused", Role = role, IsActive = true, IsApproved = true };
        db.Users.Add(user);
        await db.SaveChangesAsync();
        var client = await CreateClientAsync(db, "Lookup Client");
        client.ResponsibleUserId = user.Id;
        var outside = await CreateClientAsync(db, "Other Client");
        var first = await CreateInvoiceDocumentAsync(db, "SAME-109", new DateTime(2025, 6, 7), 100m);
        first.ClientId = client.Id;
        var second = await CreateInvoiceDocumentAsync(db, "SAME-109", new DateTime(2026, 6, 7), 200m);
        second.ClientId = client.Id;
        var foreign = await CreateInvoiceDocumentAsync(db, "SAME-109", new DateTime(2026, 6, 8), 900m);
        foreign.ClientId = outside.Id;
        var archived = await CreateInvoiceDocumentAsync(db, "SAME-109", new DateTime(2026, 6, 9), 300m);
        archived.ClientId = client.Id;
        db.Entry(archived).Property<bool>("IsDeleted").CurrentValue = true;
        if (by == "legacy-line")
        {
            first.SystemNotes = InvoiceLineItemStorage.MergeIntoSystemNotes(null,
                [new InvoiceLineItemRequest { Name = "Экспертное заключение" }]);
            second.SystemNotes = first.SystemNotes;
            foreign.SystemNotes = first.SystemNotes;
            archived.SystemNotes = first.SystemNotes;
            var replaced = await CreateInvoiceDocumentAsync(db, "OTHER-110", new DateTime(2026, 6, 7), 300m);
            replaced.ClientId = client.Id;
            replaced.SystemNotes = first.SystemNotes;
            db.InvoiceLineItems.Add(CreateInvoiceLineItem(replaced, "Replacement service"));
        }
        else if (by == "line")
        {
            db.InvoiceLineItems.AddRange(
                CreateInvoiceLineItem(first, "Expert Review"),
                CreateInvoiceLineItem(first, "Expert Review Appendix"),
                CreateInvoiceLineItem(second, "Expert Review"),
                CreateInvoiceLineItem(foreign, "Expert Review"),
                CreateInvoiceLineItem(archived, "Expert Review"));
        }
        await db.SaveChangesAsync();
        var principal = new ClaimsPrincipal(new ClaimsIdentity([new Claim(ClaimTypes.NameIdentifier, user.Id.ToString())], "Fixture"));
        var controller = CreateController(db);
        controller.ControllerContext.HttpContext.User = principal;
        var registry = new AccountsController(db) { ControllerContext = new ControllerContext { HttpContext = new DefaultHttpContext { User = principal } } };
        var search = by == "number" ? "SAME-109" : "lookup client";
        var page = Assert.IsType<AccountsPageResponse>(Assert.IsType<OkObjectResult>((await registry.GetRegistry(
            null, null, null, search, null, null, null, clientId: client.Id)).Result).Value);
        Assert.Equal(2, page.Total);
        Assert.Equal(new[] { first.Id, second.Id }, page.Items.Select(row => row.Invoice!.Id).Order().ToArray());
        foreach (var id in new[] { first.Id, second.Id })
        {
            var opened = Assert.IsType<InvoiceDto>(Assert.IsType<OkObjectResult>((await controller.GetById(id, CancellationToken.None)).Result).Value);
            Assert.Equal(id, opened.Id);
            Assert.Equal(client.Id, opened.ClientId);
        }
        Assert.IsType<NotFoundResult>((await controller.GetById(archived.Id, CancellationToken.None)).Result);
        if (restricted)
        {
            Assert.IsType<NotFoundResult>((await controller.GetById(foreign.Id, CancellationToken.None)).Result);
            var visible = Assert.IsType<AccountsPageResponse>(Assert.IsType<OkObjectResult>((await registry.GetRegistry(
                null, null, null, "SAME-109", null, null, null)).Result).Value);
            Assert.DoesNotContain(visible.Items, row => row.Invoice!.Id == foreign.Id);
        }
        if (by is "line" or "legacy-line")
        {
            var positionSearch = by == "line" ? "expert review" : "экспертное заключение";
            async Task<OkObjectResult> GetPage(int page, bool activeOnly) =>
                Assert.IsType<OkObjectResult>(await controller.Get(null, null, null,
                    null, null, null, null, null, positionSearch, PaymentType.Income, "date", "asc",
                    page: page, pageSize: 1, ct: CancellationToken.None, activeOnly: activeOnly));

            foreach (var activeOnly in new[] { false, true })
            {
                var firstPage = await GetPage(1, activeOnly);
                Assert.Equal(2, Assert.IsType<int>(firstPage.Value!.GetType().GetProperty("total")!.GetValue(firstPage.Value)));
                Assert.Equal(first.Id, Assert.Single(ExtractInvoiceItems(firstPage)).Id);
                Assert.Equal(second.Id, Assert.Single(ExtractInvoiceItems(await GetPage(2, activeOnly))).Id);
            }
        }
        else
        {
            var list = ExtractInvoiceItems(Assert.IsType<OkObjectResult>(await controller.Get(null, null, null,
                client.Id, null, null, null, null, search, null, null, null, page: 1, pageSize: 20, ct: CancellationToken.None)));
            Assert.Equal(new[] { first.Id, second.Id }, list.Select(row => row.Id).Order().ToArray());
        }
        Assert.Equal(by == "legacy-line" ? 5 : 4, await db.Invoices.IgnoreQueryFilters().CountAsync());
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Get_ExactNumberFiltersVisibleInvoicesBeforePagination(bool activeOnly)
    {
        await using var db = await CreateContextAsync();
        var role = new Role { Name = "exact-number-own", Description = "Exact number fixture" };
        role.Permissions.Add(new RolePermission { Section = RolePermissionCatalog.Accounts, CanView = true, ViewScope = DataVisibilityScope.Own });
        var user = new User { Email = "exact-number@fixture.local", FullName = "Lookup", PasswordHash = "unused", Role = role, IsActive = true, IsApproved = true };
        db.Users.Add(user);
        await db.SaveChangesAsync();
        var client = await CreateClientAsync(db, "Visible client");
        client.ResponsibleUserId = user.Id;
        var foreignClient = await CreateClientAsync(db, "Foreign client");
        const string number = @"А_24%\п";
        async Task<Payment> AddInvoice(string invoiceNumber, DateTime date, int clientId)
        {
            var payment = await CreateInvoiceDocumentAsync(db, invoiceNumber, date, 100m);
            payment.ClientId = clientId;
            return payment;
        }

        var first = await AddInvoice(number, new DateTime(2025, 6, 7), client.Id);
        first.Account = "OLD-ALIAS";
        var second = CreatePayment(new DateTime(2026, 6, 7), 100m, "Legacy invoice");
        second.DocumentKind = DocumentKind.Invoice;
        second.Account = number;
        second.ClientId = client.Id;
        db.Payments.Add(second);
        await AddInvoice(number + "-extra", new DateTime(2024, 6, 7), client.Id);
        await AddInvoice(@"Аб24в\п", new DateTime(2024, 6, 8), client.Id);
        var descriptionMatch = await AddInvoice("OTHER-1", new DateTime(2024, 6, 9), client.Id);
        descriptionMatch.Description = number;
        await AddInvoice(number, new DateTime(2024, 6, 10), foreignClient.Id);
        var archived = await AddInvoice(number, new DateTime(2024, 6, 11), client.Id);
        db.Entry(archived).Property<bool>("IsDeleted").CurrentValue = true;
        await db.SaveChangesAsync();

        var controller = CreateController(db);
        controller.ControllerContext.HttpContext.User = new ClaimsPrincipal(new ClaimsIdentity(
            [new Claim(ClaimTypes.NameIdentifier, user.Id.ToString())], "Fixture"));
        async Task<OkObjectResult> GetPage(string exactNumber, int page) => Assert.IsType<OkObjectResult>(
            await controller.Get(null, null, null, null, null, null, null, null, null, null, "date", "asc",
                page: page, pageSize: 1, activeOnly: activeOnly, exactNumber: exactNumber));

        var firstPage = await GetPage(@"  а_24%\П  ", 1);
        Assert.Equal(2, Assert.IsType<int>(firstPage.Value!.GetType().GetProperty("total")!.GetValue(firstPage.Value)));
        Assert.Equal(first.Id, Assert.Single(ExtractInvoiceItems(firstPage)).Id);
        Assert.Equal(second.Id, Assert.Single(ExtractInvoiceItems(await GetPage(number, 2))).Id);
        Assert.Empty(ExtractInvoiceItems(await GetPage("OLD-ALIAS", 1)));
    }

    [Fact]
    public async Task Get_ReturnsSingleInvoiceRow_WhenInvoiceHasInstallmentPayments()
    {
        await using var db = await CreateContextAsync();
        var aggregate = await CreateInstallmentInvoiceAggregateAsync(db);
        await CreateInvoiceDocumentAsync(db, "PLAIN-INV", new DateTime(2026, 4, 30), 8_000m);
        var controller = CreateController(db);

        var result = await controller.Get(
            from: null,
            to: null,
            status: null,
            clientId: null,
            clientIds: null,
            contractId: null,
            caseId: null,
            responsibleId: null,
            search: null,
            type: null,
            sortBy: null,
            sortDir: null,
            page: 1,
            pageSize: 20,
            ct: CancellationToken.None,
            installmentsOnly: true);

        var ok = Assert.IsType<OkObjectResult>(result);
        var items = ExtractInvoiceItems(ok);
        var invoice = Assert.Single(items);

        Assert.Equal(aggregate.InvoicePaymentId, invoice.Id);
        Assert.Equal(DocumentKind.Invoice, invoice.DocumentKind);
        Assert.Equal("25", invoice.Number);
    }

    [Fact]
    public async Task Get_ReturnsFallbackRepresentative_WhenLegacyInvoiceHasNoInvoiceDocument()
    {
        await using var db = await CreateContextAsync();
        var legacyRepresentativeId = await CreateLegacyInvoiceAggregateWithoutInvoiceDocumentAsync(db);
        var controller = CreateController(db);

        var result = await controller.Get(
            from: null,
            to: null,
            status: null,
            clientId: null,
            clientIds: null,
            contractId: null,
            caseId: null,
            responsibleId: null,
            search: null,
            type: null,
            sortBy: null,
            sortDir: null,
            page: 1,
            pageSize: 20,
            ct: CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(result);
        var items = ExtractInvoiceItems(ok);
        var invoice = Assert.Single(items);

        Assert.Equal(legacyRepresentativeId, invoice.Id);
        Assert.Equal("LEG-7", invoice.Number);
    }

    [Fact]
    public async Task Get_FiltersByContractId_UsingCanonicalAndLegacyLinks()
    {
        await using var db = await CreateContextAsync();
        var contract = await CreateContractAsync(db, "CTR-LIST-1");

        var canonicalInvoice = await CreateInvoiceDocumentAsync(db, "INV-CAN-1", new DateTime(2026, 4, 8), 15_000m);
        canonicalInvoice.ContractId = contract.Id;

        var legacyInvoice = await CreateInvoiceDocumentAsync(db, "INV-LEG-1", new DateTime(2026, 4, 9), 16_000m);
        var outsideInvoice = await CreateInvoiceDocumentAsync(db, "INV-OUT-1", new DateTime(2026, 4, 10), 17_000m);

        db.ContractInvoices.Add(new ContractInvoice
        {
            ContractId = contract.Id,
            InvoiceId = legacyInvoice.Id,
        });
        await db.SaveChangesAsync();

        var controller = CreateController(db);
        var result = await controller.Get(
            from: null,
            to: null,
            status: null,
            clientId: null,
            clientIds: null,
            contractId: contract.Id,
            caseId: null,
            responsibleId: null,
            search: null,
            type: null,
            sortBy: "number",
            sortDir: "asc",
            page: 1,
            pageSize: 20,
            ct: CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(result);
        var items = ExtractInvoiceItems(ok);

        Assert.Equal(new[] { "INV-CAN-1", "INV-LEG-1" }, items.Select(item => item.Number).ToArray());
        Assert.DoesNotContain(items, item => item.Id == outsideInvoice.Id);
    }

    [Fact]
    public async Task Get_ActiveOnlyExcludesCancelledBeforePaginationAndKeepsPaidInvoices()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db, "Reconciliation client");
        var day = new DateTime(2026, 4, 8);
        var paid = await CreateInvoiceDocumentAsync(db, "RECON-PAID", day, 15_000m);
        paid.ClientId = client.Id;
        paid.Status = PaymentStatus.Completed;
        paid.PaidAmount = paid.Amount;
        var cancelled = await CreateInvoiceDocumentAsync(db, "RECON-CANCELLED", day.AddDays(1), 16_000m);
        cancelled.ClientId = client.Id;
        cancelled.Status = PaymentStatus.Cancelled;
        var cancelledWorkflow = await CreateInvoiceDocumentAsync(db, "RECON-WORKFLOW", day.AddDays(2), 17_000m);
        cancelledWorkflow.ClientId = client.Id;
        cancelledWorkflow.InvoiceWorkflowStatus = InvoiceWorkflowStatus.Cancelled;
        await db.SaveChangesAsync();

        var controller = CreateController(db);
        async Task<OkObjectResult> GetPage(bool activeOnly) => Assert.IsType<OkObjectResult>(await controller.Get(
            from: null, to: null, status: null, clientId: client.Id, clientIds: null, contractId: null, caseId: null,
            responsibleId: null, search: null, type: PaymentType.Income, sortBy: "date", sortDir: "desc",
            clientRole: "counterparty", page: 1, pageSize: 1, activeOnly: activeOnly));

        var filtered = await GetPage(true);
        Assert.Equal(paid.Id, Assert.Single(ExtractInvoiceItems(filtered)).Id);
        Assert.Equal(1, Assert.IsType<int>(filtered.Value!.GetType().GetProperty("total")!.GetValue(filtered.Value)));
        Assert.Equal(cancelledWorkflow.Id, Assert.Single(ExtractInvoiceItems(await GetPage(false))).Id);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Get_DateSortKeepsSameDateInvoicesInStablePages(bool activeOnly)
    {
        await using var db = await CreateContextAsync();
        var day = new DateTime(2026, 4, 8);
        var first = await CreateInvoiceDocumentAsync(db, "DATE-PAGE-1", day, 100m);
        var second = await CreateInvoiceDocumentAsync(db, "DATE-PAGE-2", day, 200m);
        var controller = CreateController(db);

        async Task<int> GetId(int page)
        {
            var result = await controller.Get(
                from: day, to: day, status: null, clientId: null, clientIds: null, contractId: null, caseId: null,
                responsibleId: null, search: null, type: PaymentType.Income, sortBy: "date", sortDir: "desc",
                page: page, pageSize: 1, activeOnly: activeOnly);
            return Assert.Single(ExtractInvoiceItems(Assert.IsType<OkObjectResult>(result))).Id;
        }

        Assert.Equal(second.Id, await GetId(1));
        Assert.Equal(first.Id, await GetId(2));
    }

    [Fact]
    public async Task Get_FiltersByActIdAndPaymentId()
    {
        await using var db = await CreateContextAsync();

        var invoice = await CreateInvoiceDocumentAsync(db, "INV-REL-1", new DateTime(2026, 4, 21), 18_000m);
        var outsideInvoice = await CreateInvoiceDocumentAsync(db, "INV-REL-OUT", new DateTime(2026, 4, 22), 19_000m);

        var linkedPayment = CreatePayment(new DateTime(2026, 4, 23), 9_000m, "Платеж по счету INV-REL-1");
        linkedPayment.InvoiceId = invoice.InvoiceId;
        linkedPayment.Account = invoice.Account;
        linkedPayment.AccountDate = invoice.AccountDate;
        db.Payments.Add(linkedPayment);

        var act = new Act
        {
            Number = "ACT-INV-REL",
            Date = new DateTime(2026, 4, 24),
            Amount = 18_000m,
            CreationMode = ActCreationMode.Manual,
            InvoiceId = invoice.Id,
            Status = ActStatus.Created,
            CreatedAt = DateTime.UtcNow,
            UpdatedAt = DateTime.UtcNow,
        };
        db.Acts.Add(act);
        await db.SaveChangesAsync();

        var controller = CreateController(db);

        var actResult = await controller.Get(
            from: null,
            to: null,
            status: null,
            clientId: null,
            clientIds: null,
            contractId: null,
            caseId: null,
            responsibleId: null,
            search: null,
            type: null,
            sortBy: "number",
            sortDir: "asc",
            page: 1,
            pageSize: 20,
            ct: CancellationToken.None,
            actId: act.Id);

        var actItems = ExtractInvoiceItems(Assert.IsType<OkObjectResult>(actResult));
        Assert.Collection(actItems, item => Assert.Equal(invoice.Id, item.Id));

        var paymentResult = await controller.Get(
            from: null,
            to: null,
            status: null,
            clientId: null,
            clientIds: null,
            contractId: null,
            caseId: null,
            responsibleId: null,
            search: null,
            type: null,
            sortBy: "number",
            sortDir: "asc",
            page: 1,
            pageSize: 20,
            ct: CancellationToken.None,
            paymentId: linkedPayment.Id);

        var paymentItems = ExtractInvoiceItems(Assert.IsType<OkObjectResult>(paymentResult));
        Assert.Collection(paymentItems, item => Assert.Equal(invoice.Id, item.Id));
        Assert.DoesNotContain(paymentItems, item => item.Id == outsideInvoice.Id);
    }

    [Fact]
    public async Task Get_FiltersExpenseInvoicesByClientRole()
    {
        await using var db = await CreateContextAsync();
        var supplier = await CreateClientAsync(db, "Supplier");
        var expenseClient = await CreateClientAsync(db, "Expense Client");
        var unrelated = await CreateClientAsync(db, "Unrelated");

        var supplierInvoice = await CreateInvoiceDocumentAsync(db, "EXP-SUP", new DateTime(2026, 4, 11), 5_000m);
        supplierInvoice.Type = PaymentType.Expense;
        supplierInvoice.ClientId = supplier.Id;
        supplierInvoice.ExpenseClientId = expenseClient.Id;

        var clientExpenseInvoice = await CreateInvoiceDocumentAsync(db, "EXP-CLIENT", new DateTime(2026, 4, 12), 7_000m);
        clientExpenseInvoice.Type = PaymentType.Expense;
        clientExpenseInvoice.ClientId = unrelated.Id;
        clientExpenseInvoice.ExpenseClientId = supplier.Id;

        await db.SaveChangesAsync();

        var controller = CreateController(db);
        var supplierResult = await controller.Get(
            from: null,
            to: null,
            status: null,
            clientId: supplier.Id,
            clientIds: null,
            contractId: null,
            caseId: null,
            responsibleId: null,
            search: null,
            type: PaymentType.Expense,
            sortBy: "number",
            sortDir: "asc",
            clientRole: "counterparty",
            page: 1,
            pageSize: 20,
            ct: CancellationToken.None);

        var supplierItems = ExtractInvoiceItems(Assert.IsType<OkObjectResult>(supplierResult));
        Assert.Collection(supplierItems, item => Assert.Equal("EXP-SUP", item.Number));

        var expenseClientResult = await controller.Get(
            from: null,
            to: null,
            status: null,
            clientId: supplier.Id,
            clientIds: null,
            contractId: null,
            caseId: null,
            responsibleId: null,
            search: null,
            type: PaymentType.Expense,
            sortBy: "number",
            sortDir: "asc",
            clientRole: "expenseClient",
            page: 1,
            pageSize: 20,
            ct: CancellationToken.None);

        var expenseClientItems = ExtractInvoiceItems(Assert.IsType<OkObjectResult>(expenseClientResult));
        Assert.Collection(expenseClientItems, item => Assert.Equal("EXP-CLIENT", item.Number));
    }

    [Fact]
    public async Task Get_FiltersInvoicesByLegalEntityAndRole()
    {
        await using var db = await CreateContextAsync();
        var target = await CreateLegalEntityAsync(db, "ООО Цель");
        var supplier = await CreateLegalEntityAsync(db, "ООО Поставщик");

        var incomeInvoice = await CreateInvoiceDocumentAsync(db, "LE-INCOME", new DateTime(2026, 4, 13), 10_000m);
        incomeInvoice.LegalEntityId = target.Id;

        var expenseInvoice = await CreateInvoiceDocumentAsync(db, "LE-EXPENSE", new DateTime(2026, 4, 14), 11_000m);
        expenseInvoice.Type = PaymentType.Expense;
        expenseInvoice.LegalEntityId = supplier.Id;
        expenseInvoice.ExpenseLegalEntityId = target.Id;

        var outsideInvoice = await CreateInvoiceDocumentAsync(db, "LE-OUTSIDE", new DateTime(2026, 4, 15), 12_000m);
        outsideInvoice.LegalEntityId = supplier.Id;

        await db.SaveChangesAsync();

        var controller = CreateController(db);
        var allRolesResult = await controller.Get(
            from: null,
            to: null,
            status: null,
            clientId: null,
            clientIds: null,
            contractId: null,
            caseId: null,
            responsibleId: null,
            search: null,
            type: null,
            sortBy: "number",
            sortDir: "asc",
            legalEntityId: target.Id,
            page: 1,
            pageSize: 20,
            ct: CancellationToken.None);

        var allRoleItems = ExtractInvoiceItems(Assert.IsType<OkObjectResult>(allRolesResult));
        Assert.Equal(new[] { "LE-EXPENSE", "LE-INCOME" }, allRoleItems.Select(item => item.Number).ToArray());
        Assert.DoesNotContain(allRoleItems, item => item.Id == outsideInvoice.Id);

        var counterpartyResult = await controller.Get(
            from: null,
            to: null,
            status: null,
            clientId: null,
            clientIds: null,
            contractId: null,
            caseId: null,
            responsibleId: null,
            search: null,
            type: null,
            sortBy: "number",
            sortDir: "asc",
            clientRole: "counterparty",
            legalEntityId: target.Id,
            page: 1,
            pageSize: 20,
            ct: CancellationToken.None);

        var counterpartyItems = ExtractInvoiceItems(Assert.IsType<OkObjectResult>(counterpartyResult));
        Assert.Collection(counterpartyItems, item => Assert.Equal("LE-INCOME", item.Number));

        var expenseClientResult = await controller.Get(
            from: null,
            to: null,
            status: null,
            clientId: null,
            clientIds: null,
            contractId: null,
            caseId: null,
            responsibleId: null,
            search: null,
            type: null,
            sortBy: "number",
            sortDir: "asc",
            clientRole: "expenseClient",
            legalEntityId: target.Id,
            page: 1,
            pageSize: 20,
            ct: CancellationToken.None);

        var expenseClientItems = ExtractInvoiceItems(Assert.IsType<OkObjectResult>(expenseClientResult));
        Assert.Collection(expenseClientItems, item => Assert.Equal("LE-EXPENSE", item.Number));
    }

    [Fact]
    public async Task Get_WithStatus_LoadsMetadataOnlyForRequestedPage()
    {
        var interceptor = new RecordingCommandInterceptor();
        await using var db = await CreateContextAsync(interceptor);

        var firstInvoice = await CreateInvoiceDocumentAsync(db, "INV-PAGE-1", new DateTime(2027, 5, 1), 10_000m);
        var secondInvoice = await CreateInvoiceDocumentAsync(db, "INV-PAGE-2", new DateTime(2027, 5, 2), 20_000m);
        var thirdInvoice = await CreateInvoiceDocumentAsync(db, "INV-PAGE-3", new DateTime(2027, 5, 3), 30_000m);
        db.InvoiceLineItems.AddRange(
            CreateInvoiceLineItem(firstInvoice, "Первая услуга"),
            CreateInvoiceLineItem(secondInvoice, "Вторая услуга"),
            CreateInvoiceLineItem(thirdInvoice, "Третья услуга"));
        await db.SaveChangesAsync();
        interceptor.Commands.Clear();

        var controller = CreateController(db);
        var result = await controller.Get(
            from: null,
            to: null,
            status: PaymentStatus.Pending,
            clientId: null,
            clientIds: null,
            contractId: null,
            caseId: null,
            responsibleId: null,
            search: null,
            type: null,
            sortBy: "number",
            sortDir: "asc",
            page: 1,
            pageSize: 1,
            ct: CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(result);
        var invoice = Assert.Single(ExtractInvoiceItems(ok));
        Assert.Equal(firstInvoice.Id, invoice.Id);
        Assert.Collection(invoice.LineItems, item => Assert.Equal("Первая услуга", item.Name));

        var lineItemsCommand = Assert.Single(interceptor.Commands, command =>
            command.CommandText.Contains("FROM \"InvoiceLineItems\"", StringComparison.Ordinal));
        Assert.Contains(
            lineItemsCommand.ParameterValues,
            value => string.Equals(value, $"[{firstInvoice.Id}]", StringComparison.Ordinal));
        Assert.DoesNotContain(
            lineItemsCommand.ParameterValues,
            value => value?.Contains(secondInvoice.Id.ToString(), StringComparison.Ordinal) == true
                || value?.Contains(thirdInvoice.Id.ToString(), StringComparison.Ordinal) == true);
    }

    [Fact]
    public async Task Get_WithStatusAndResponsibleSort_PreservesMetadataBasedOrder()
    {
        await using var db = await CreateContextAsync();
        var role = new Role { Name = "invoice-sort", Description = "Invoice sort test" };
        var responsibleZ = new User
        {
            Email = "z@example.test",
            PasswordHash = "test",
            FullName = "Яков",
            Role = role,
        };
        var responsibleA = new User
        {
            Email = "a@example.test",
            PasswordHash = "test",
            FullName = "Анна",
            Role = role,
        };
        var firstInvoice = await CreateInvoiceDocumentAsync(db, "INV-RESP-1", new DateTime(2027, 6, 1), 10_000m);
        var secondInvoice = await CreateInvoiceDocumentAsync(db, "INV-RESP-2", new DateTime(2027, 6, 2), 20_000m);
        db.Users.AddRange(responsibleZ, responsibleA);
        db.PaymentResponsibles.AddRange(
            new PaymentResponsible { Payment = firstInvoice, User = responsibleZ },
            new PaymentResponsible { Payment = secondInvoice, User = responsibleA });
        await db.SaveChangesAsync();

        var controller = CreateController(db);
        var result = await controller.Get(
            from: null,
            to: null,
            status: PaymentStatus.Pending,
            clientId: null,
            clientIds: null,
            contractId: null,
            caseId: null,
            responsibleId: null,
            search: null,
            type: null,
            sortBy: "responsible",
            sortDir: "asc",
            page: 1,
            pageSize: 1,
            ct: CancellationToken.None);

        var invoice = Assert.Single(ExtractInvoiceItems(Assert.IsType<OkObjectResult>(result)));
        Assert.Equal(secondInvoice.Id, invoice.Id);
        Assert.Equal("Анна", invoice.ResponsibleName);
    }

    private static List<InvoiceDto> ExtractInvoiceItems(OkObjectResult ok)
    {
        var itemsProperty = ok.Value?.GetType().GetProperty("items");
        Assert.NotNull(itemsProperty);

        var rawItems = itemsProperty!.GetValue(ok.Value);
        var items = Assert.IsAssignableFrom<IEnumerable<InvoiceDto>>(rawItems);
        return items.ToList();
    }

    private static async Task<PaymentContext> CreateContextAsync(DbCommandInterceptor? interceptor = null)
    {
        var connection = new SqliteConnection("Data Source=:memory:");
        await connection.OpenAsync();

        var optionsBuilder = new DbContextOptionsBuilder<PaymentContext>()
            .UseSqlite(connection);
        if (interceptor is not null)
        {
            optionsBuilder.AddInterceptors(interceptor);
        }

        var db = new PaymentContext(optionsBuilder.Options);
        await db.Database.EnsureCreatedAsync();
        return db;
    }

    private static InvoicesController CreateController(PaymentContext db)
    {
        var controller = new InvoicesController(db, new NoopEmailService(), new NoopFormRequirementsService());
        controller.ControllerContext = new ControllerContext
        {
            HttpContext = new DefaultHttpContext
            {
                User = new ClaimsPrincipal(new ClaimsIdentity(
                    new[]
                    {
                        new Claim(ClaimTypes.Role, "admin"),
                    },
                    authenticationType: "Test")),
            },
        };

        return controller;
    }

    private static async Task<(int InvoicePaymentId, int InvoiceEntityId)> CreateInstallmentInvoiceAggregateAsync(PaymentContext db)
    {
        var invoice = new Invoice
        {
            Number = "25",
            Date = new DateTime(2026, 4, 7),
        };

        db.Invoices.Add(invoice);
        await db.SaveChangesAsync();

        var invoicePayment = CreatePayment(invoice.Date, 25_000m, "Счёт с рассрочкой");
        invoicePayment.DocumentKind = DocumentKind.Invoice;
        invoicePayment.InvoiceId = invoice.Id;
        invoicePayment.Account = invoice.Number;
        invoicePayment.AccountDate = invoice.Date;

        var firstInstallment = CreatePayment(invoice.Date, 4_100m, "Рассрочка по счёту №25 · платёж 1/2");
        firstInstallment.InvoiceId = invoice.Id;
        firstInstallment.SystemNotes = "[pp:installment-payment] {\"sequence\":1}";

        var secondInstallment = CreatePayment(invoice.Date.AddMonths(1), 4_100m, "Рассрочка по счёту №25 · платёж 2/2");
        secondInstallment.InvoiceId = invoice.Id;
        secondInstallment.SystemNotes = "[pp:installment-payment] {\"sequence\":2}";

        db.Payments.AddRange(invoicePayment, firstInstallment, secondInstallment);
        await db.SaveChangesAsync();

        return (invoicePayment.Id, invoice.Id);
    }

    private static async Task<Contract> CreateContractAsync(PaymentContext db, string number)
    {
        var contract = new Contract
        {
            Number = number,
            Date = new DateTime(2026, 4, 1),
            BillingMode = ContractBillingMode.Actual,
            IsOpenEnded = true,
        };

        db.Contracts.Add(contract);
        await db.SaveChangesAsync();
        return contract;
    }

    private static async Task<Client> CreateClientAsync(PaymentContext db, string name)
    {
        var client = new Client
        {
            Name = name,
            CreatedAt = DateTime.UtcNow,
            IsActive = true,
        };

        db.Clients.Add(client);
        await db.SaveChangesAsync();
        return client;
    }

    private static async Task<LegalEntity> CreateLegalEntityAsync(PaymentContext db, string shortName)
    {
        var legalEntity = new LegalEntity
        {
            ShortName = shortName,
            CreatedAt = DateTime.UtcNow,
            UpdatedAt = DateTime.UtcNow,
        };

        db.LegalEntities.Add(legalEntity);
        await db.SaveChangesAsync();
        return legalEntity;
    }

    private static async Task<int> CreateLegacyInvoiceAggregateWithoutInvoiceDocumentAsync(PaymentContext db)
    {
        var invoice = new Invoice
        {
            Number = "LEG-7",
            Date = new DateTime(2025, 12, 29),
        };

        db.Invoices.Add(invoice);
        await db.SaveChangesAsync();

        var firstPayment = CreatePayment(new DateTime(2025, 12, 29), 10_000m, "Старый счёт без отдельного документа");
        firstPayment.InvoiceId = invoice.Id;
        firstPayment.Account = invoice.Number;
        firstPayment.AccountDate = invoice.Date;

        var secondPayment = CreatePayment(new DateTime(2026, 1, 29), 10_000m, "Второй платёж по старому счёту");
        secondPayment.InvoiceId = invoice.Id;
        secondPayment.Account = invoice.Number;
        secondPayment.AccountDate = invoice.Date;

        db.Payments.AddRange(firstPayment, secondPayment);
        await db.SaveChangesAsync();

        return firstPayment.Id;
    }

    private static async Task<Payment> CreateInvoiceDocumentAsync(PaymentContext db, string number, DateTime date, decimal amount)
    {
        var invoice = new Invoice
        {
            Number = number,
            Date = date,
        };

        db.Invoices.Add(invoice);
        await db.SaveChangesAsync();

        var payment = CreatePayment(date, amount, $"Счет {number}");
        payment.DocumentKind = DocumentKind.Invoice;
        payment.InvoiceId = invoice.Id;
        payment.Account = invoice.Number;
        payment.AccountDate = invoice.Date;

        db.Payments.Add(payment);
        await db.SaveChangesAsync();
        return payment;
    }

    private static Payment CreatePayment(DateTime date, decimal amount, string description)
    {
        return new Payment
        {
            Amount = amount,
            CounterpartyName = "Тестовый клиент",
            Date = date,
            PlannedDate = date,
            Description = description,
            DocumentKind = DocumentKind.Payment,
            Status = PaymentStatus.Pending,
            Type = PaymentType.Income,
        };
    }

    private static InvoiceLineItem CreateInvoiceLineItem(Payment payment, string name)
    {
        return new InvoiceLineItem
        {
            PaymentId = payment.Id,
            Name = name,
            Quantity = 1,
            Unit = "шт",
            Price = payment.Amount,
        };
    }

    private sealed class RecordingCommandInterceptor : DbCommandInterceptor
    {
        public List<RecordedCommand> Commands { get; } = [];

        public override ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(
            DbCommand command,
            CommandEventData eventData,
            InterceptionResult<DbDataReader> result,
            CancellationToken cancellationToken = default)
        {
            Commands.Add(new RecordedCommand(
                command.CommandText,
                command.Parameters.Cast<DbParameter>().Select(parameter => parameter.Value?.ToString()).ToList()));
            return base.ReaderExecutingAsync(command, eventData, result, cancellationToken);
        }
    }

    private sealed record RecordedCommand(string CommandText, IReadOnlyList<string?> ParameterValues);

    private sealed class NoopEmailService : IEmailService
    {
        public Task SendRegistrationPendingEmailAsync(string toEmail, string fullName) => Task.CompletedTask;

        public Task SendRegistrationApprovedEmailAsync(string toEmail, string fullName) => Task.CompletedTask;

        public Task SendRegistrationRejectedEmailAsync(string toEmail, string fullName, string? reason) => Task.CompletedTask;

        public Task SendAdminNewRegistrationNotificationAsync(string adminEmail, string newUserFullName, string newUserEmail) => Task.CompletedTask;

        public Task SendEmailWithAttachmentAsync(
            string toEmail,
            string subject,
            string body,
            string attachmentFileName,
            byte[] attachmentBytes,
            string attachmentContentType) => Task.CompletedTask;
    }

    private sealed class NoopFormRequirementsService : IFormRequirementsService
    {
        public Task<List<string>> GetRequiredFieldsAsync(string section, CancellationToken ct = default) => Task.FromResult(new List<string>());

        public Task<List<string>> GetMissingFieldsAsync(string section, object model, CancellationToken ct = default) => Task.FromResult(new List<string>());
    }
}
