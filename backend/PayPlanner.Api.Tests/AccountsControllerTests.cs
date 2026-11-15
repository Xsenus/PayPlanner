using System.Security.Claims;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Controllers;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using Xunit;

namespace PayPlanner.Api.Tests;

public class AccountsControllerTests
{
    [Fact]
    public async Task GetRegistry_ReturnsForbidden_ForAuthenticatedUserWithoutAccountsAccess()
    {
        await using var db = await CreateContextAsync();
        var user = await CreateUserWithoutAccountsAccessAsync(db);
        var controller = new AccountsController(db);
        SetControllerUser(controller, user);

        var result = await controller.GetRegistry(
            from: null,
            to: null,
            status: null,
            search: null,
            type: null,
            sortBy: null,
            sortDir: null,
            page: 1,
            pageSize: 20,
            ct: CancellationToken.None);

        Assert.IsType<ForbidResult>(result.Result);
    }

    [Fact]
    public async Task GetPayablesDashboard_ReturnsForbidden_ForAuthenticatedUserWithoutAccountsAccess()
    {
        await using var db = await CreateContextAsync();
        var user = await CreateUserWithoutAccountsAccessAsync(db);
        var controller = new AccountsController(db);
        SetControllerUser(controller, user);

        var result = await controller.GetPayablesDashboard(
            from: null,
            to: null,
            search: null,
            clientId: null,
            legalEntityId: null,
            clientIds: null,
            clientRole: null,
            ct: CancellationToken.None);

        Assert.IsType<ForbidResult>(result.Result);
    }

    [Fact]
    public async Task GetRegistry_FiltersByRepresentativeInvoiceId()
    {
        await using var db = await CreateContextAsync();
        await CreateInvoiceDocumentAsync(db, "TARGET-INV", new DateTime(2026, 8, 15), 12_000m);
        await CreateInvoiceDocumentAsync(db, "OTHER-INV", new DateTime(2026, 8, 15), 15_000m);
        var targetId = await db.Payments
            .Where(payment => payment.DocumentKind == DocumentKind.Invoice && payment.Account == "TARGET-INV")
            .Select(payment => payment.Id)
            .SingleAsync();
        var targetInvoiceEntityId = await db.Payments
            .Where(payment => payment.Id == targetId)
            .Select(payment => payment.InvoiceId)
            .SingleAsync();
        var installment = CreatePayment(new DateTime(2026, 9, 15), 6_000m, "Installment for target invoice");
        installment.InvoiceId = targetInvoiceEntityId;
        installment.SystemNotes = "[pp:installment-payment] {\"sequence\":1}";
        db.Payments.Add(installment);
        await db.SaveChangesAsync();
        var controller = new AccountsController(db);

        var result = await controller.GetRegistry(
            from: null,
            to: null,
            status: null,
            search: null,
            type: null,
            sortBy: null,
            sortDir: null,
            invoiceId: targetId,
            page: 1,
            pageSize: 20,
            ct: CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(result.Result);
        var payload = Assert.IsType<AccountsPageResponse>(ok.Value);
        var row = Assert.Single(payload.Items);
        Assert.Equal(targetId, row.Invoice?.Id);
        Assert.Equal("TARGET-INV", row.AccountNumber);
        Assert.Collection(row.Payments, payment => Assert.Equal(installment.Id, payment.Id));
    }

    [Fact]
    public async Task GetRegistry_IncludesAllTimesOnTheLastInvoiceDateInRowsAndTotals()
    {
        await using var db = await CreateContextAsync();
        var date = new DateTime(2026, 8, 15);
        await CreateInvoiceDocumentAsync(db, "DAY-CURRENT", date.AddHours(18), 100m);
        await CreateInvoiceDocumentAsync(db, "DAY-TOMORROW", date.AddDays(1), 400m);
        var legacy = CreatePayment(date.AddDays(-1), 200m, "Счёт без отдельной карточки");
        legacy.Account = "DAY-LEGACY";
        legacy.AccountDate = date.AddHours(20);
        legacy.DocumentKind = DocumentKind.Invoice;
        db.Payments.Add(legacy);
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        var controller = new AccountsController(db);
        var result = await controller.GetRegistry(date, date, null, null, PaymentType.Income, "number", "asc");
        var response = Assert.IsType<AccountsPageResponse>(Assert.IsType<OkObjectResult>(result.Result).Value);
        Assert.Equal(2, response.Total);
        Assert.Equal(300m, response.Summary.Total.Amount);
        Assert.Equal(new[] { "DAY-CURRENT", "DAY-LEGACY" }, response.Items.Select(row => row.AccountNumber));
    }

    [Fact]
    public async Task GetRegistry_FiltersByDocumentWorkflowBeforeSummaryAndPaging()
    {
        await using var db = await CreateContextAsync();
        var date = new DateTime(2026, 8, 15);
        await CreateInvoiceDocumentAsync(db, "A-1", date, 10_000m);
        await CreateInvoiceDocumentAsync(db, "A-2", date, 20_000m);
        await CreateInvoiceDocumentAsync(db, "A-3", date, 40_000m);
        var payments = await db.Payments.ToListAsync();
        foreach (var payment in payments)
            payment.InvoiceWorkflowStatus = payment.Account == "A-1" ? InvoiceWorkflowStatus.Draft : InvoiceWorkflowStatus.OnApproval;
        var draft = payments.Single(payment => payment.Account == "A-1");
        var installment = CreatePayment(date.AddDays(7), 5_000m, "Installment with a different document status");
        installment.InvoiceId = draft.InvoiceId;
        installment.InvoiceWorkflowStatus = InvoiceWorkflowStatus.OnApproval;
        installment.SystemNotes = "[pp:installment-payment] {\"sequence\":1}";
        db.Payments.Add(installment);
        await db.SaveChangesAsync();

        var controller = new AccountsController(db);
        var result = await controller.GetRegistry(date, date, null, null, PaymentType.Income, "number", "asc",
            page: 2, pageSize: 1, workflowStatus: " onapproval ");
        var response = Assert.IsType<AccountsPageResponse>(Assert.IsType<OkObjectResult>(result.Result).Value);
        Assert.Equal(2, response.Total);
        Assert.Equal(60_000m, response.Summary.Total.Amount);
        var invoice = Assert.Single(response.Items).Invoice;
        Assert.Equal("A-3", invoice?.Number);
        Assert.Equal(InvoiceWorkflowStatus.OnApproval, invoice?.WorkflowStatus);

        var summary = await controller.GetRegistry(date, date, null, null, PaymentType.Income, null, null, summaryOnly: true);
        var overview = Assert.IsType<AccountsPageResponse>(Assert.IsType<OkObjectResult>(summary.Result).Value);
        Assert.Empty(overview.Items);
        Assert.Equal(3, overview.Total);
        Assert.Equal(response.Total, Assert.Single(overview.ByWorkflowStatus!, row => row.Status == InvoiceWorkflowStatus.OnApproval).Count);
        Assert.Equal(1, Assert.Single(overview.ByWorkflowStatus!, row => row.Status == InvoiceWorkflowStatus.Draft).Count);

        var counts = await controller.GetRegistry(date, date, null, null, PaymentType.Income, null, null, workflowCountsOnly: true);
        var countsPage = Assert.IsType<AccountsPageResponse>(Assert.IsType<OkObjectResult>(counts.Result).Value);
        Assert.Empty(countsPage.Items);
        Assert.Equal(overview.Total, countsPage.Total);
        Assert.Equal(overview.ByWorkflowStatus!.OrderBy(row => row.Status).ToArray(),
            countsPage.ByWorkflowStatus!.OrderBy(row => row.Status).ToArray());

        var selectedCounts = await controller.GetRegistry(date, date, null, null, PaymentType.Income, null, null,
            workflowStatus: InvoiceWorkflowStatus.OnApproval, workflowCountsOnly: true);
        var selectedPage = Assert.IsType<AccountsPageResponse>(Assert.IsType<OkObjectResult>(selectedCounts.Result).Value);
        Assert.Equal(response.Total, selectedPage.Total);
        Assert.Equal(new DocumentWorkflowStatusCountDto(InvoiceWorkflowStatus.OnApproval, response.Total),
            Assert.Single(selectedPage.ByWorkflowStatus!));
    }

    [Fact]
    public async Task GetSuggestions_ReturnsForbidden_ForAuthenticatedUserWithoutAccountsAccess()
    {
        await using var db = await CreateContextAsync();
        var user = await CreateUserWithoutAccountsAccessAsync(db);
        var controller = new AccountsController(db);
        SetControllerUser(controller, user);

        var result = await controller.Get(
            clientId: null,
            caseId: null,
            clientRole: null,
            q: null,
            withDate: false,
            dedupe: false,
            take: 50,
            ct: CancellationToken.None);

        Assert.IsType<ForbidResult>(result);
    }

    [Fact]
    public async Task GetRegistry_ReturnsPartialStatus_WhenInvoiceHasPartialPaidAmount()
    {
        await using var db = await CreateContextAsync();
        await CreateInvoiceWithDirectPartialPaymentAsync(db);

        var controller = new AccountsController(db);

        var result = await controller.GetRegistry(
            from: null,
            to: null,
            status: null,
            search: null,
            type: null,
            sortBy: null,
            sortDir: null,
            page: 1,
            pageSize: 20,
            ct: CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(result.Result);
        var payload = Assert.IsType<AccountsPageResponse>(ok.Value);
        var row = Assert.Single(payload.Items);

        Assert.Equal("partial", row.Status);
        Assert.False(row.IsOverdue);
        Assert.Equal(86_000m, payload.Summary.Total.Amount);
        Assert.Equal(71_000m, payload.Summary.Pending.Amount);
        Assert.Equal(1, payload.Summary.Pending.Count);
        Assert.Equal(0m, payload.Summary.Overdue.Amount);
        Assert.NotNull(row.Invoice);
        Assert.Equal(15_000m, row.Invoice!.PaidAmount);
        Assert.Equal(71_000m, row.Invoice.OutstandingAmount);
    }

    [Fact]
    public async Task GetRegistry_IncludesInvoiceDocumentSigningFields()
    {
        await using var db = await CreateContextAsync();
        await CreateSignedInvoiceDocumentAsync(db);

        var controller = new AccountsController(db);

        var result = await controller.GetRegistry(
            from: null,
            to: null,
            status: null,
            search: null,
            type: null,
            sortBy: null,
            sortDir: null,
            page: 1,
            pageSize: 20,
            ct: CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(result.Result);
        var payload = Assert.IsType<AccountsPageResponse>(ok.Value);
        var row = Assert.Single(payload.Items);

        Assert.NotNull(row.Invoice);
        Assert.Equal(InvoiceWorkflowStatus.SignedByClient, row.Invoice!.WorkflowStatus);
        Assert.Equal(new DateTime(2026, 4, 2, 10, 0, 0), row.Invoice.SentForSigningAt);
        Assert.Equal(new DateTime(2026, 4, 3, 11, 30, 0), row.Invoice.SignedAt);
        Assert.Null(row.Invoice.CancelledAt);
        Assert.Null(row.Invoice.CancelledReason);
    }

    [Fact]
    public async Task GetRegistry_ReturnsLinkedActWorkflowStatus()
    {
        await using var db = await CreateContextAsync();

        var invoice = new Invoice
        {
            Number = "INV-ACT-WORKFLOW",
            Date = new DateTime(2026, 5, 29),
        };
        db.Invoices.Add(invoice);
        await db.SaveChangesAsync();

        var payment = CreatePayment(invoice.Date, 30_000m, "Invoice with act workflow status");
        payment.DocumentKind = DocumentKind.Invoice;
        payment.InvoiceId = invoice.Id;
        payment.Account = invoice.Number;
        payment.AccountDate = invoice.Date;
        payment.Status = PaymentStatus.Pending;
        db.Payments.Add(payment);
        await db.SaveChangesAsync();

        db.Acts.Add(new Act
        {
            Number = "ACT-WORKFLOW",
            Date = invoice.Date.AddDays(1),
            Amount = payment.Amount,
            InvoiceId = payment.Id,
            Status = ActStatus.Created,
            WorkflowStatus = ActWorkflowStatus.RequiresClientSignature,
        });
        await db.SaveChangesAsync();

        var controller = new AccountsController(db);

        var result = await controller.GetRegistry(
            from: null,
            to: null,
            status: null,
            search: null,
            type: null,
            sortBy: null,
            sortDir: null,
            page: 1,
            pageSize: 20,
            ct: CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(result.Result);
        var payload = Assert.IsType<AccountsPageResponse>(ok.Value);
        var row = Assert.Single(payload.Items);
        var act = Assert.Single(row.Acts);

        Assert.Equal(ActStatus.Created, act.Status);
        Assert.Equal(ActWorkflowStatus.RequiresClientSignature, act.WorkflowStatus);
        Assert.NotNull(row.Invoice);
        Assert.Equal(ActWorkflowStatus.RequiresClientSignature, row.Invoice!.ActWorkflowStatus);
        Assert.Equal(ActWorkflowStatus.RequiresClientSignature, Assert.Single(row.Invoice.Acts).WorkflowStatus);
    }

    [Fact]
    public async Task GetRegistry_FiltersByContractId()
    {
        await using var db = await CreateContextAsync();

        var targetContract = new Contract
        {
            Number = "CTR-100",
            Date = new DateTime(2026, 4, 1),
        };
        var otherContract = new Contract
        {
            Number = "CTR-200",
            Date = new DateTime(2026, 4, 2),
        };
        db.Contracts.AddRange(targetContract, otherContract);
        await db.SaveChangesAsync();

        var targetInvoice = new Invoice { Number = "INV-100", Date = new DateTime(2026, 4, 3) };
        var linkedInvoice = new Invoice { Number = "INV-LINK", Date = new DateTime(2026, 4, 4) };
        var otherInvoice = new Invoice { Number = "INV-200", Date = new DateTime(2026, 4, 5) };
        db.Invoices.AddRange(targetInvoice, linkedInvoice, otherInvoice);
        await db.SaveChangesAsync();

        var targetPayment = CreatePayment(targetInvoice.Date, 10_000m, "Target contract invoice");
        targetPayment.DocumentKind = DocumentKind.Invoice;
        targetPayment.InvoiceId = targetInvoice.Id;
        targetPayment.Account = targetInvoice.Number;
        targetPayment.AccountDate = targetInvoice.Date;
        targetPayment.ContractId = targetContract.Id;

        var linkedPayment = CreatePayment(linkedInvoice.Date, 15_000m, "Linked contract invoice");
        linkedPayment.DocumentKind = DocumentKind.Invoice;
        linkedPayment.InvoiceId = linkedInvoice.Id;
        linkedPayment.Account = linkedInvoice.Number;
        linkedPayment.AccountDate = linkedInvoice.Date;

        var otherPayment = CreatePayment(otherInvoice.Date, 20_000m, "Other contract invoice");
        otherPayment.DocumentKind = DocumentKind.Invoice;
        otherPayment.InvoiceId = otherInvoice.Id;
        otherPayment.Account = otherInvoice.Number;
        otherPayment.AccountDate = otherInvoice.Date;
        otherPayment.ContractId = otherContract.Id;

        db.Payments.AddRange(targetPayment, linkedPayment, otherPayment);
        await db.SaveChangesAsync();

        db.ContractInvoices.Add(new ContractInvoice { ContractId = targetContract.Id, InvoiceId = linkedPayment.Id });
        await db.SaveChangesAsync();

        var controller = new AccountsController(db);

        var result = await controller.GetRegistry(
            from: null,
            to: null,
            status: null,
            search: null,
            type: null,
            sortBy: null,
            sortDir: null,
            contractId: targetContract.Id,
            page: 1,
            pageSize: 20,
            ct: CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(result.Result);
        var payload = Assert.IsType<AccountsPageResponse>(ok.Value);

        Assert.Equal(2, payload.Total);
        Assert.Contains(payload.Items, row => row.Invoice?.Number == targetInvoice.Number);
        Assert.Contains(payload.Items, row => row.Invoice?.Number == linkedInvoice.Number);
        Assert.DoesNotContain(payload.Items, row => row.Invoice?.Number == otherInvoice.Number);
        Assert.Equal(25_000m, payload.Summary.Total.Amount);
    }

    [Fact]
    public async Task GetRegistry_ReturnsOverdueStatus_WhenInstallmentInvoiceHasPaidProgress_AndOverdueTail()
    {
        await using var db = await CreateContextAsync();
        await CreateInstallmentInvoiceAggregateAsync(db);

        var controller = new AccountsController(db);

        var result = await controller.GetRegistry(
            from: null,
            to: null,
            status: null,
            search: null,
            type: null,
            sortBy: null,
            sortDir: null,
            page: 1,
            pageSize: 20,
            ct: CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(result.Result);
        var payload = Assert.IsType<AccountsPageResponse>(ok.Value);
        var row = Assert.Single(payload.Items);

        Assert.Equal("overdue", row.Status);
        Assert.True(row.IsOverdue);
        Assert.Equal(6, row.Payments.Count);
        Assert.DoesNotContain(row.Payments, payment => payment.DocumentKind == DocumentKind.Invoice);
        Assert.Equal(86_000m, payload.Summary.Total.Amount);
        Assert.Equal(56_000m, payload.Summary.Pending.Amount);
        Assert.Equal(56_000m, payload.Summary.Overdue.Amount);
        Assert.NotNull(row.Invoice);
        Assert.Equal(30_000m, row.Invoice!.PaidAmount);
        Assert.Equal(56_000m, row.Invoice.OutstandingAmount);
    }

    [Fact]
    public async Task GetRegistry_DoesNotReportCancelledInstallmentRemaindersAsDebtOrPaidMoney()
    {
        await using var db = await CreateContextAsync();
        await CreateInstallmentInvoiceAggregateAsync(db);
        var installments = await db.Payments.Where(payment => payment.DocumentKind == DocumentKind.Payment).ToListAsync();
        foreach (var installment in installments.Where(payment => payment.Status != PaymentStatus.Completed))
        {
            installment.Status = PaymentStatus.Cancelled;
            installment.SystemNotes += $"\n{InvoiceManagedPaymentRules.CancelledInstallmentRemainderMarker}";
        }
        await db.SaveChangesAsync();

        var result = await new AccountsController(db).GetRegistry(
            from: null, to: null, status: null, search: null, type: null, sortBy: null, sortDir: null,
            page: 1, pageSize: 20, ct: CancellationToken.None);
        var payload = Assert.IsType<AccountsPageResponse>(Assert.IsType<OkObjectResult>(result.Result).Value);
        var row = Assert.Single(payload.Items);
        Assert.Equal("partial", row.Status);
        Assert.Equal(86_000m, row.TotalAmount);
        Assert.NotNull(row.Invoice);
        Assert.Equal(30_000m, row.Invoice.PaidAmount);
        Assert.Equal(0m, row.Invoice.OutstandingAmount);
        Assert.Equal(0, payload.Summary.Pending.Count);
        Assert.Equal(0m, payload.Summary.Pending.Amount);
        Assert.Equal(0m, payload.Summary.Overdue.Amount);
    }

    [Fact]
    public async Task GetRegistry_KeepsFullInstallmentSchedule_WhenRegistryFilteredByInvoiceDate()
    {
        await using var db = await CreateContextAsync();
        await CreateInstallmentInvoiceAggregateAsync(db);

        var controller = new AccountsController(db);

        var result = await controller.GetRegistry(
            from: new DateTime(2026, 1, 1),
            to: new DateTime(2026, 1, 31),
            status: null,
            search: null,
            type: null,
            sortBy: null,
            sortDir: null,
            page: 1,
            pageSize: 20,
            ct: CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(result.Result);
        var payload = Assert.IsType<AccountsPageResponse>(ok.Value);
        var row = Assert.Single(payload.Items);

        Assert.Equal("2", row.AccountNumber);
        Assert.Equal(6, row.Payments.Count);
        Assert.DoesNotContain(row.Payments, payment => payment.DocumentKind == DocumentKind.Invoice);
        Assert.Equal(new DateTime(2026, 6, 25), row.DueDate);
    }

    [Fact]
    public async Task GetRegistry_KeepsConvertedLegacyRepresentative_WhenGeneratedInstallmentsExceedIt()
    {
        await using var db = await CreateContextAsync();
        await CreateConvertedLegacyInstallmentAggregateAsync(db);

        var controller = new AccountsController(db);

        var result = await controller.GetRegistry(
            from: null,
            to: null,
            status: null,
            search: null,
            type: PaymentType.Income,
            sortBy: null,
            sortDir: null,
            page: 1,
            pageSize: 20,
            ct: CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(result.Result);
        var payload = Assert.IsType<AccountsPageResponse>(ok.Value);
        var row = Assert.Single(payload.Items);

        Assert.Equal("122", row.AccountNumber);
        Assert.Equal("paid", row.Status);
        Assert.Equal(212_500m, row.TotalAmount);
        Assert.Equal(new DateTime(2025, 10, 7), row.DueDate);
        Assert.Equal(4, row.Payments.Count);
        Assert.Contains(row.Payments, payment => payment.DocumentKind == DocumentKind.Invoice && payment.Amount == 62_500m);
    }

    [Fact]
    public async Task GetRegistry_KeepsLegacySiblingPayment_WhenPaymentHasNoInvoiceId_ButSharesAccountAndDate()
    {
        await using var db = await CreateContextAsync();
        await CreateInvoiceWithLegacySiblingPaymentAsync(db);

        var controller = new AccountsController(db);

        var result = await controller.GetRegistry(
            from: new DateTime(2026, 4, 1),
            to: new DateTime(2026, 4, 30),
            status: null,
            search: null,
            type: PaymentType.Income,
            sortBy: null,
            sortDir: null,
            page: 1,
            pageSize: 20,
            ct: CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(result.Result);
        var payload = Assert.IsType<AccountsPageResponse>(ok.Value);
        var row = Assert.Single(payload.Items);

        Assert.Equal("24", row.AccountNumber);
        var payment = Assert.Single(row.Payments);
        Assert.Equal(3_000m, payment.Amount);
        Assert.Equal(new DateTime(2026, 4, 4), row.DueDate);
    }

    [Fact]
    public async Task GetRegistry_UsesFullLegacyInstallmentAggregate_WhenChildrenWereSavedAsInvoiceRows()
    {
        await using var db = await CreateContextAsync();
        await CreateLegacyBrokenInstallmentAggregateAsync(db);

        var controller = new AccountsController(db);

        var result = await controller.GetRegistry(
            from: null,
            to: null,
            status: null,
            search: null,
            type: PaymentType.Income,
            sortBy: null,
            sortDir: null,
            page: 1,
            pageSize: 20,
            ct: CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(result.Result);
        var payload = Assert.IsType<AccountsPageResponse>(ok.Value);
        var row = Assert.Single(payload.Items);

        Assert.Equal("155", row.AccountNumber);
        Assert.Equal("partial", row.Status);
        Assert.Equal(205_000m, row.TotalAmount);
        Assert.Equal(new DateTime(2026, 1, 30), row.DueDate);
        Assert.Equal(new DateTime(2025, 12, 25), row.PaidDate);
        Assert.Equal(3, row.Payments.Count);
        Assert.Equal(new[] { 18_000m, 18_000m, 18_000m }, row.Payments.Select(payment => payment.Amount).OrderBy(amount => amount).ToArray());
        Assert.DoesNotContain(row.Payments, payment => payment.Amount == 205_000m);
    }

    [Fact]
    public async Task GetRegistry_IgnoresCancelledLegacyInvoiceRows_WhenCalculatingDebt()
    {
        await using var db = await CreateContextAsync();
        await CreateLegacyInvoiceWithCancelledNoiseAsync(db);

        var controller = new AccountsController(db);

        var result = await controller.GetRegistry(
            from: null,
            to: null,
            status: null,
            search: "Noise Client",
            type: PaymentType.Income,
            sortBy: null,
            sortDir: null,
            page: 1,
            pageSize: 20,
            ct: CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(result.Result);
        var payload = Assert.IsType<AccountsPageResponse>(ok.Value);
        var row = Assert.Single(payload.Items);

        Assert.Equal("8", row.AccountNumber);
        Assert.Equal("paid", row.Status);
        Assert.False(row.IsOverdue);
        Assert.Equal(25_000m, row.TotalAmount);
        Assert.NotNull(row.Invoice);
        Assert.Equal(25_000m, row.Invoice!.Amount);
        Assert.Equal(25_000m, row.Invoice.PaidAmount);
        Assert.Equal(0m, row.Invoice.OutstandingAmount);
        Assert.Equal(PaymentStatus.Completed, row.Invoice.Status);
        Assert.Equal(25_000m, payload.Summary.Total.Amount);
        Assert.Equal(25_000m, payload.Summary.Paid.Amount);
        Assert.Equal(0m, payload.Summary.Pending.Amount);
        Assert.Equal(8, row.Payments.Count);
    }

    [Fact]
    public async Task GetRegistry_UsesInvoiceNumberAsTieBreaker_WhenDatesMatch()
    {
        await using var db = await CreateContextAsync();
        await CreateInvoiceDocumentAsync(db, "31", new DateTime(2026, 4, 8), 10_000m);
        await CreateInvoiceDocumentAsync(db, "30", new DateTime(2026, 4, 8), 18_000m);

        var controller = new AccountsController(db);

        var result = await controller.GetRegistry(
            from: new DateTime(2026, 4, 1),
            to: new DateTime(2026, 4, 30),
            status: null,
            search: null,
            type: PaymentType.Income,
            sortBy: "date",
            sortDir: "desc",
            page: 1,
            pageSize: 20,
            ct: CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(result.Result);
        var payload = Assert.IsType<AccountsPageResponse>(ok.Value);

        Assert.Equal(new[] { "31", "30" }, payload.Items.Select(item => item.AccountNumber).ToArray());
    }

    [Fact]
    public async Task GetRegistry_SortsInvoiceNumbersNaturally_WhenSortingByNumber()
    {
        await using var db = await CreateContextAsync();
        await CreateInvoiceDocumentAsync(db, "10", new DateTime(2026, 4, 8), 10_000m);
        await CreateInvoiceDocumentAsync(db, "2", new DateTime(2026, 4, 8), 18_000m);

        var controller = new AccountsController(db);

        var result = await controller.GetRegistry(
            from: new DateTime(2026, 4, 1),
            to: new DateTime(2026, 4, 30),
            status: null,
            search: null,
            type: PaymentType.Income,
            sortBy: "number",
            sortDir: "asc",
            page: 1,
            pageSize: 20,
            ct: CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(result.Result);
        var payload = Assert.IsType<AccountsPageResponse>(ok.Value);

        Assert.Equal(new[] { "2", "10" }, payload.Items.Select(item => item.AccountNumber).ToArray());
    }

    [Fact]
    public async Task GetRegistry_IncludesInvoiceAndActLineItemsInInvoiceSnapshot()
    {
        await using var db = await CreateContextAsync();

        var client = new Client
        {
            Name = "Line Item Client",
        };

        var invoice = new Invoice
        {
            Number = "50",
            Date = new DateTime(2026, 4, 10),
        };

        db.AddRange(client, invoice);
        await db.SaveChangesAsync();

        var representativePayment = CreatePayment(invoice.Date, 12_000m, "Representative payment for invoice 50");
        representativePayment.DocumentKind = DocumentKind.Invoice;
        representativePayment.InvoiceId = invoice.Id;
        representativePayment.Account = invoice.Number;
        representativePayment.AccountDate = invoice.Date;
        representativePayment.Client = client;
        representativePayment.CounterpartyName = client.Name;
        representativePayment.InvoiceLineItems.Add(new InvoiceLineItem
        {
            Name = "Document preparation",
            Quantity = 2m,
            Unit = "service",
            Price = 6_000m,
            SortOrder = 0,
        });

        db.Payments.Add(representativePayment);
        await db.SaveChangesAsync();

        var storedInvoiceLineItemId = await db.InvoiceLineItems
            .AsNoTracking()
            .Where(item => item.PaymentId == representativePayment.Id)
            .Select(item => item.Id)
            .SingleAsync();

        db.Acts.Add(new Act
        {
            Number = "ACT-50",
            Date = new DateTime(2026, 4, 11),
            Amount = 6_000m,
            CreationMode = ActCreationMode.Partial,
            InvoiceId = representativePayment.Id,
            InvoiceNumber = invoice.Number,
            ClientId = client.Id,
            Status = ActStatus.Created,
            LineItems =
            {
                new ActLineItem
                {
                    SortOrder = 0,
                    InvoiceLineItemId = storedInvoiceLineItemId,
                    SourceKey = $"db:{storedInvoiceLineItemId}",
                    SourceSortOrder = 0,
                    Name = "Document preparation",
                    Quantity = 1m,
                    Unit = "service",
                    Price = 6_000m,
                },
            },
        });
        await db.SaveChangesAsync();

        var controller = new AccountsController(db);

        var result = await controller.GetRegistry(
            from: new DateTime(2026, 4, 1),
            to: new DateTime(2026, 4, 30),
            status: null,
            search: null,
            type: PaymentType.Income,
            sortBy: null,
            sortDir: null,
            page: 1,
            pageSize: 20,
            ct: CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(result.Result);
        var payload = Assert.IsType<AccountsPageResponse>(ok.Value);
        var row = Assert.Single(payload.Items);
        var invoiceSnapshot = Assert.IsType<InvoiceDto>(row.Invoice);
        var invoiceLineItem = Assert.Single(invoiceSnapshot.LineItems);
        var linkedAct = Assert.Single(invoiceSnapshot.Acts);
        var actLineItem = Assert.Single(linkedAct.LineItems);

        Assert.Equal("Document preparation", invoiceLineItem.Name);
        Assert.Equal(2m, invoiceLineItem.Quantity);
        Assert.Equal($"db:{storedInvoiceLineItemId}", invoiceLineItem.SourceKey);
        Assert.Equal("ACT-50", linkedAct.Number);
        Assert.Equal($"db:{storedInvoiceLineItemId}", actLineItem.SourceKey);
        Assert.Equal(1m, actLineItem.Quantity);
    }

    [Fact]
    public async Task GetRegistry_FiltersExpenseInvoicesByClientRole()
    {
        await using var db = await CreateContextAsync();

        var supplier = new Client { Name = "Supplier" };
        var firstClient = new Client { Name = "First Client" };
        var secondClient = new Client { Name = "Second Client" };
        db.Clients.AddRange(supplier, firstClient, secondClient);
        await db.SaveChangesAsync();

        await CreateExpenseInvoiceAsync(db, "EXP-1", supplier, firstClient, 5_000m);
        await CreateExpenseInvoiceAsync(db, "EXP-2", supplier, secondClient, 7_000m);

        var controller = new AccountsController(db);

        var result = await controller.GetRegistry(
            from: null,
            to: null,
            status: null,
            search: null,
            type: PaymentType.Expense,
            sortBy: null,
            sortDir: null,
            clientId: firstClient.Id,
            clientRole: "expenseClient",
            page: 1,
            pageSize: 20,
            ct: CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(result.Result);
        var payload = Assert.IsType<AccountsPageResponse>(ok.Value);
        var row = Assert.Single(payload.Items);

        Assert.Equal("EXP-1", row.AccountNumber);
        Assert.Equal(firstClient.Id, row.Invoice?.ExpenseClientId);
        Assert.Equal(supplier.Id, row.Invoice?.ClientId);
    }

    [Fact]
    public async Task GetRegistry_PayablesOnlyReturnsOpenExpenseInvoices()
    {
        await using var db = await CreateContextAsync();

        var supplier = new Client { Name = "Supplier" };
        db.Clients.Add(supplier);
        await db.SaveChangesAsync();

        await CreateExpenseInvoiceAsync(db, "OPEN", supplier, null, 5_000m, PaymentStatus.Pending);
        await CreateExpenseInvoiceAsync(db, "PAID", supplier, null, 7_000m, PaymentStatus.Completed, paidAmount: 7_000m);
        await CreateInvoiceDocumentAsync(db, "INCOME", new DateTime(2026, 4, 8), 9_000m);

        var controller = new AccountsController(db);

        var result = await controller.GetRegistry(
            from: null,
            to: null,
            status: null,
            search: null,
            type: null,
            sortBy: null,
            sortDir: null,
            payablesOnly: true,
            page: 1,
            pageSize: 20,
            ct: CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(result.Result);
        var payload = Assert.IsType<AccountsPageResponse>(ok.Value);
        var row = Assert.Single(payload.Items);

        Assert.Equal("OPEN", row.AccountNumber);
        Assert.Equal(PaymentType.Expense, row.Type);
        Assert.NotEqual("paid", row.Status);
    }

    [Fact]
    public async Task GetPayablesDashboard_GroupsOpenExpenseDebtBySupplierAndDueBucket()
    {
        await using var db = await CreateContextAsync();

        var today = DateTime.UtcNow.Date;
        var supplier = new Client { Name = "Geo Supplier" };
        var utilitySupplier = new Client { Name = "Utility Supplier" };
        var client = new Client { Name = "Matter Client" };
        var clientCase = new ClientCase
        {
            Client = client,
            Title = "Matter case",
            Status = ClientCaseStatus.Open,
        };

        db.Clients.AddRange(supplier, utilitySupplier, client);
        db.ClientCases.Add(clientCase);
        await db.SaveChangesAsync();

        var overdue = CreatePayment(today.AddDays(-1), 5_000m, "Overdue supplier debt");
        overdue.Type = PaymentType.Expense;
        overdue.Status = PaymentStatus.Overdue;
        overdue.PaidAmount = 1_000m;
        overdue.ClientId = supplier.Id;
        overdue.ExpenseClientId = client.Id;
        overdue.ClientCaseId = clientCase.Id;
        overdue.CounterpartyName = supplier.Name;

        var upcoming = CreatePayment(today.AddDays(5), 3_000m, "Upcoming utility debt");
        upcoming.Type = PaymentType.Expense;
        upcoming.Status = PaymentStatus.Pending;
        upcoming.ClientId = utilitySupplier.Id;
        upcoming.CounterpartyName = utilitySupplier.Name;

        var paid = CreatePayment(today, 2_000m, "Paid expense");
        paid.Type = PaymentType.Expense;
        paid.Status = PaymentStatus.Completed;
        paid.PaidAmount = 2_000m;
        paid.ClientId = supplier.Id;
        paid.CounterpartyName = supplier.Name;

        db.Payments.AddRange(overdue, upcoming, paid);
        await db.SaveChangesAsync();

        var controller = new AccountsController(db);

        var result = await controller.GetPayablesDashboard(
            from: null,
            to: null,
            search: null,
            clientId: null,
            clientIds: null,
            clientRole: null,
            ct: CancellationToken.None);

        var response = Assert.IsType<OkObjectResult>(result.Result);
        var dashboard = Assert.IsType<PayablesDashboardDto>(response.Value);

        Assert.Equal(7_000m, dashboard.TotalOutstanding);
        Assert.Equal(4_000m, dashboard.OverdueOutstanding);
        Assert.Equal(3_000m, dashboard.UpcomingOutstanding);
        Assert.Equal(1, dashboard.UpcomingPaymentCount);
        var nearest = Assert.Single(dashboard.UpcomingPayments);
        Assert.Equal(upcoming.Id, nearest.Id);
        Assert.Equal(utilitySupplier.Name, nearest.SupplierName);
        Assert.Equal(DateOnly.FromDateTime(today.AddDays(5)), nearest.DueDate);
        Assert.Equal(3_000m, nearest.OutstandingAmount);
        Assert.Equal(0m, nearest.OverdueOutstanding);
        Assert.Equal(2, dashboard.PaymentCount);
        Assert.Equal(2, dashboard.SupplierCount);

        var overdueBucket = Assert.Single(dashboard.DueBuckets, bucket => bucket.Key == "overdue");
        Assert.Equal(4_000m, overdueBucket.Amount);
        Assert.Equal(1, overdueBucket.Count);

        var weekBucket = Assert.Single(dashboard.DueBuckets, bucket => bucket.Key == "week");
        Assert.Equal(3_000m, weekBucket.Amount);
        Assert.Equal(1, weekBucket.Count);

        var supplierGroup = Assert.Single(dashboard.Suppliers, group => group.SupplierId == supplier.Id);
        Assert.Equal(4_000m, supplierGroup.TotalOutstanding);
        Assert.Equal(4_000m, supplierGroup.OverdueOutstanding);
        Assert.Equal(1, supplierGroup.CaseCount);
        Assert.Empty(supplierGroup.OutstandingPayments);

        var detailedResult = await controller.GetPayablesDashboard(null, null, null, includeOutstandingPayments: true);
        var detailed = Assert.IsType<PayablesDashboardDto>(Assert.IsType<OkObjectResult>(detailedResult.Result).Value);
        var supplierDebt = Assert.Single(detailed.Suppliers, group => group.SupplierId == supplier.Id);
        var payment = Assert.Single(supplierDebt.OutstandingPayments);
        Assert.Equal(overdue.Id, payment.Id);
        Assert.Equal(4_000m, payment.OutstandingAmount);
        Assert.Equal(4_000m, payment.OverdueOutstanding);

        var restricted = await CreateUserWithoutAccountsAccessAsync(db);
        db.RolePermissions.Add(new RolePermission
        {
            RoleId = restricted.RoleId,
            Section = RolePermissionCatalog.Accounts,
            CanView = true,
            ViewScope = DataVisibilityScope.All,
        });
        await db.SaveChangesAsync();
        SetControllerUser(controller, restricted);
        var restrictedResult = await controller.GetPayablesDashboard(null, null, null,
            includeOutstandingPayments: true, includeUpcomingPaymentAccess: true);
        var restrictedDashboard = Assert.IsType<PayablesDashboardDto>(Assert.IsType<OkObjectResult>(restrictedResult.Result).Value);
        Assert.Equal(dashboard.TotalOutstanding, restrictedDashboard.TotalOutstanding);
        Assert.All(restrictedDashboard.Suppliers, group => Assert.Empty(group.OutstandingPayments));
        Assert.False(Assert.Single(restrictedDashboard.UpcomingPayments).CanOpenPayment);
    }

    [Fact]
    public async Task GetPayablesDashboard_MarksOnlyUpcomingPaymentsVisibleInThePaymentSection()
    {
        await using var db = await CreateContextAsync();
        var user = await CreateUserWithoutAccountsAccessAsync(db);
        db.RolePermissions.AddRange(
            new RolePermission { RoleId = user.RoleId, Section = RolePermissionCatalog.Accounts, CanView = true, ViewScope = DataVisibilityScope.All },
            new RolePermission { RoleId = user.RoleId, Section = RolePermissionCatalog.Payments, CanView = true, ViewScope = DataVisibilityScope.Own });
        var ownSupplier = new Client { Name = "Assigned supplier", ResponsibleUserId = user.Id };
        var due = DateTime.UtcNow.Date.AddDays(2);
        var visible = CreatePayment(due, 100m, "Visible upcoming payment");
        visible.Type = PaymentType.Expense;
        visible.Client = ownSupplier;
        var hidden = CreatePayment(due, 200m, "Upcoming payment outside payment visibility");
        hidden.Type = PaymentType.Expense;
        var invoice = new Invoice { Number = "EXP-52", Date = due.AddDays(-1) };
        var invoiceDocument = CreatePayment(due, 200m, "Expense invoice with installments");
        invoiceDocument.Type = PaymentType.Expense;
        invoiceDocument.DocumentKind = DocumentKind.Invoice;
        invoiceDocument.Invoice = invoice;
        hidden.Invoice = invoice;
        hidden.DocumentKind = DocumentKind.Payment;
        hidden.SystemNotes = InvoiceManagedPaymentRules.InstallmentPaymentMarker;
        visible.Account = invoice.Number; // A matching display number alone does not identify a linked invoice.
        visible.DocumentKind = DocumentKind.Payment;
        db.Payments.AddRange(visible, hidden, invoiceDocument);
        await db.SaveChangesAsync();

        var controller = new AccountsController(db);
        SetControllerUser(controller, user);
        var result = await controller.GetPayablesDashboard(null, null, null, includeUpcomingPaymentAccess: true);
        var dashboard = Assert.IsType<PayablesDashboardDto>(Assert.IsType<OkObjectResult>(result.Result).Value);
        Assert.Equal(300m, dashboard.UpcomingOutstanding);
        Assert.Equal(2, dashboard.UpcomingPaymentCount);
        var accessiblePayment = Assert.Single(dashboard.UpcomingPayments, row => row.Id == visible.Id);
        Assert.True(accessiblePayment.CanOpenPayment);
        Assert.Equal(visible.Description, accessiblePayment.DescriptionPreview);
        var installment = Assert.Single(dashboard.UpcomingPayments, row => row.Id == hidden.Id);
        Assert.False(installment.CanOpenPayment);
        Assert.Null(installment.DescriptionPreview);
        Assert.Equal(invoiceDocument.Id, installment.ExpenseInvoiceId);
        Assert.Null(Assert.Single(dashboard.UpcomingPayments, row => row.Id == visible.Id).ExpenseInvoiceId);
        Assert.All(dashboard.Suppliers, group => Assert.Empty(group.OutstandingPayments));
    }

    [Fact]
    public async Task GetPayablesDashboard_ShowsShortPreviewOfAnAccessibleExpenseInvoiceWithoutPaymentAccess()
    {
        await using var db = await CreateContextAsync();
        var user = await CreateUserWithoutAccountsAccessAsync(db);
        db.RolePermissions.Add(new RolePermission
        {
            RoleId = user.RoleId,
            Section = RolePermissionCatalog.Accounts,
            CanView = true,
            ViewScope = DataVisibilityScope.All,
        });
        var due = DateTime.UtcNow.Date.AddDays(2);
        var expectedPrefix = new string('а', 159);
        var document = CreatePayment(due, 450m, $" {expectedPrefix}😀 продолжение ");
        document.Type = PaymentType.Expense;
        document.DocumentKind = DocumentKind.Invoice;
        document.Invoice = new Invoice { Number = "EXP-PREVIEW", Date = due };
        document.Account = "EXP-PREVIEW";
        db.Payments.Add(document);
        await db.SaveChangesAsync();

        var controller = new AccountsController(db);
        SetControllerUser(controller, user);
        var result = await controller.GetPayablesDashboard(null, null, null, includeUpcomingPaymentAccess: true);
        var dashboard = Assert.IsType<PayablesDashboardDto>(Assert.IsType<OkObjectResult>(result.Result).Value);
        var row = Assert.Single(dashboard.UpcomingPayments);
        Assert.False(row.CanOpenPayment);
        Assert.Equal(document.Id, row.ExpenseInvoiceId);
        Assert.Equal(expectedPrefix + "…", row.DescriptionPreview);
        Assert.Equal(450m, dashboard.UpcomingOutstanding);
    }

    [Fact]
    public async Task GetPayablesDashboard_PagesUpcomingPaymentsWithoutChangingTotals()
    {
        await using var db = await CreateContextAsync();
        var due = DateTime.UtcNow.Date.AddDays(3);
        var payments = Enumerable.Range(1, 6).Select(index =>
        {
            var payment = CreatePayment(due, 100m * index, $"Upcoming payment {index}");
            payment.Type = PaymentType.Expense;
            payment.Status = PaymentStatus.Pending;
            return payment;
        }).ToArray();
        db.Payments.AddRange(payments);
        await db.SaveChangesAsync();

        var controller = new AccountsController(db);
        var first = await controller.GetPayablesDashboard(null, null, null);
        var last = await controller.GetPayablesDashboard(null, null, null, upcomingPage: 99);
        var firstPage = Assert.IsType<PayablesDashboardDto>(Assert.IsType<OkObjectResult>(first.Result).Value);
        var lastPage = Assert.IsType<PayablesDashboardDto>(Assert.IsType<OkObjectResult>(last.Result).Value);
        Assert.Equal(1, firstPage.UpcomingPaymentPage);
        Assert.Equal(2, lastPage.UpcomingPaymentPage);
        Assert.Equal(6, lastPage.UpcomingPaymentCount);
        Assert.Equal(2_100m, firstPage.UpcomingOutstanding);
        Assert.Equal(firstPage.UpcomingOutstanding, lastPage.UpcomingOutstanding);
        var orderedIds = payments.Select(payment => payment.Id).OrderBy(id => id).ToArray();
        Assert.Equal(orderedIds[..5], firstPage.UpcomingPayments.Select(payment => payment.Id).ToArray());
        Assert.Equal(orderedIds[5], Assert.Single(lastPage.UpcomingPayments).Id);

        var located = await controller.GetPayablesDashboard(null, null, null, locateUpcomingPaymentId: orderedIds[5]);
        var locatedPage = Assert.IsType<PayablesDashboardDto>(Assert.IsType<OkObjectResult>(located.Result).Value);
        Assert.Equal(2, locatedPage.UpcomingPaymentPage);
        Assert.Equal(firstPage.UpcomingOutstanding, locatedPage.UpcomingOutstanding);
        Assert.Equal(orderedIds[5], Assert.Single(locatedPage.UpcomingPayments).Id);

        var outsideHorizon = await controller.GetPayablesDashboard(null, null, null, upcomingDays: 0, locateUpcomingPaymentId: orderedIds[5]);
        var empty = Assert.IsType<PayablesDashboardDto>(Assert.IsType<OkObjectResult>(outsideHorizon.Result).Value);
        Assert.Equal(1, empty.UpcomingPaymentPage);
        Assert.Empty(empty.UpcomingPayments);
    }

    [Fact]
    public async Task GetPayablesDashboard_ChangesOnlyUpcomingHorizonAndIncludesLastDay()
    {
        await using var db = await CreateContextAsync();
        var zone = await CalendarTimeZoneHelper.ResolveUserTimeZoneAsync(db, null, default);
        var today = CalendarTimeZoneHelper.ToUserLocal(DateTime.UtcNow, zone).Date;
        foreach (var (day, amount) in new[] { (-1, 1m), (0, 10m), (7, 20m), (30, 40m), (31, 80m) })
        {
            var payment = CreatePayment(today.AddDays(day), amount, $"Expense due in {day} days");
            payment.Type = PaymentType.Expense;
            payment.Status = PaymentStatus.Pending;
            db.Payments.Add(payment);
        }
        await db.SaveChangesAsync();

        var controller = new AccountsController(db);
        foreach (var (days, count, amount) in new[] { (0, 1, 10m), (7, 2, 30m), (30, 3, 70m) })
        {
            var result = await controller.GetPayablesDashboard(null, null, null, upcomingDays: days);
            var dashboard = Assert.IsType<PayablesDashboardDto>(Assert.IsType<OkObjectResult>(result.Result).Value);
            Assert.Equal(days, dashboard.UpcomingDays);
            Assert.Equal(count, dashboard.UpcomingPaymentCount);
            Assert.Equal(amount, dashboard.UpcomingOutstanding);
            Assert.Equal(151m, dashboard.TotalOutstanding);
            Assert.Equal(1m, dashboard.OverdueOutstanding);
        }
        Assert.IsType<BadRequestObjectResult>((await controller.GetPayablesDashboard(null, null, null, upcomingDays: 31)).Result);
    }

    [Fact]
    public async Task GetPayablesDashboard_PagesSupplierGroupsWithTheSameTotals()
    {
        await using var db = await CreateContextAsync();
        var due = DateTime.UtcNow.Date.AddDays(3);
        for (var index = 1; index <= 6; index++)
        {
            var payment = CreatePayment(due, index * 100m, $"Upcoming payment {index}");
            payment.Type = PaymentType.Expense;
            payment.CounterpartyName = $"Supplier {index}";
            db.Payments.Add(payment);
        }
        await db.SaveChangesAsync();

        var controller = new AccountsController(db);
        var result = await controller.GetPayablesDashboard(null, null, null, supplierPage: 99,
            locateSupplierGroup: "name:Supplier 6");
        var dashboard = Assert.IsType<PayablesDashboardDto>(Assert.IsType<OkObjectResult>(result.Result).Value);
        Assert.Equal(2, dashboard.SupplierPage);
        Assert.Equal(1, dashboard.LocatedSupplierPage);
        Assert.Equal(6, dashboard.SupplierGroupCount);
        Assert.Equal(6, dashboard.PaymentCount);
        Assert.Equal(2100m, dashboard.TotalOutstanding);
        var lastSupplier = Assert.Single(dashboard.Suppliers);
        Assert.Equal("Supplier 1", lastSupplier.SupplierName);

        var firstPageResult = await controller.GetPayablesDashboard(null, null, null, supplierPage: 1,
            locateSupplierGroup: lastSupplier.GroupKey);
        var firstPage = Assert.IsType<PayablesDashboardDto>(Assert.IsType<OkObjectResult>(firstPageResult.Result).Value);
        Assert.Equal(2, firstPage.LocatedSupplierPage);
        Assert.DoesNotContain(firstPage.Suppliers, supplier => supplier.GroupKey == lastSupplier.GroupKey);

        var filteredResult = await controller.GetPayablesDashboard(null, null, "Supplier 6",
            locateSupplierGroup: lastSupplier.GroupKey);
        var filtered = Assert.IsType<PayablesDashboardDto>(Assert.IsType<OkObjectResult>(filteredResult.Result).Value);
        Assert.Null(filtered.LocatedSupplierPage);
    }

    [Fact]
    public async Task GetPayablesDashboard_PagesPaymentsOnlyForTheRequestedSupplier()
    {
        await using var db = await CreateContextAsync();
        var due = DateTime.UtcNow.Date.AddDays(-3);
        var payments = Enumerable.Range(1, 6).Select(index =>
        {
            var payment = CreatePayment(due, 100m, $"Supplier payment {index}");
            payment.Type = PaymentType.Expense;
            payment.CounterpartyName = "Main supplier";
            return payment;
        }).ToArray();
        payments[^1].DocumentKind = DocumentKind.Invoice;
        payments[^1].Account = "EXP-06";
        var other = CreatePayment(due, 200m, "Other payment");
        other.Type = PaymentType.Expense;
        other.CounterpartyName = "Other supplier";
        other.DocumentKind = DocumentKind.Payment;
        other.Account = "EXP-06";
        db.Payments.AddRange(payments);
        db.Payments.Add(other);
        await db.SaveChangesAsync();

        var controller = new AccountsController(db);
        var result = await controller.GetPayablesDashboard(null, null, null, includeOutstandingPayments: true,
            documentSupplierName: "Main supplier", documentPage: 2);
        var dashboard = Assert.IsType<PayablesDashboardDto>(Assert.IsType<OkObjectResult>(result.Result).Value);
        Assert.Equal(800m, dashboard.TotalOutstanding);
        Assert.Empty(dashboard.UpcomingPayments);
        var supplier = Assert.Single(dashboard.Suppliers, row => row.SupplierName == "Main supplier");
        Assert.Equal(2, supplier.DocumentPage);
        Assert.Equal(6, supplier.VisiblePaymentCount);
        var outstanding = Assert.Single(supplier.OutstandingPayments);
        Assert.Equal(payments[^1].Id, outstanding.Id);
        Assert.Equal(payments[^1].Id, outstanding.ExpenseInvoiceId);
        Assert.Equal(100m, outstanding.OverdueOutstanding);
        var otherSupplier = Assert.Single(dashboard.Suppliers, row => row.SupplierName == "Other supplier");
        Assert.Equal(1, otherSupplier.DocumentPage);
        Assert.Null(Assert.Single(otherSupplier.OutstandingPayments).ExpenseInvoiceId);
    }

    [Fact]
    public async Task GetPayablesDashboard_KeepsSameNameLegalSuppliersSeparate()
    {
        await using var db = await CreateContextAsync();
        var first = new LegalEntity { ShortName = "Shared supplier", FullName = "First registered company" };
        var second = new LegalEntity { ShortName = "Shared supplier", FullName = "Second registered company" };
        var expenseClient = new Client { Name = "Client of the expense" };
        db.LegalEntities.AddRange(first, second);
        db.Clients.Add(expenseClient);
        await db.SaveChangesAsync();

        var due = DateTime.UtcNow.Date.AddDays(3);
        var firstPayments = Enumerable.Range(1, 6).Select(index =>
        {
            var payment = CreatePayment(due, 100m, $"First supplier payment {index}");
            payment.Type = PaymentType.Expense;
            payment.LegalEntityId = first.Id;
            payment.ExpenseClientId = expenseClient.Id;
            return payment;
        }).ToArray();
        var secondPayment = CreatePayment(due, 200m, "Second supplier payment");
        secondPayment.Type = PaymentType.Expense;
        secondPayment.LegalEntityId = second.Id;
        db.Payments.AddRange(firstPayments);
        db.Payments.Add(secondPayment);
        await db.SaveChangesAsync();

        var controller = new AccountsController(db);
        var firstKey = $"entity:{first.Id}";
        var result = await controller.GetPayablesDashboard(null, null, null, includeOutstandingPayments: true,
            documentSupplierGroup: firstKey, documentPage: 2);
        var dashboard = Assert.IsType<PayablesDashboardDto>(Assert.IsType<OkObjectResult>(result.Result).Value);
        Assert.Equal(2, dashboard.SupplierCount);
        Assert.Equal(800m, dashboard.TotalOutstanding);
        Assert.All(dashboard.UpcomingPayments, row => Assert.Equal(first.ShortName, row.SupplierName));
        var firstGroup = Assert.Single(dashboard.Suppliers, group => group.GroupKey == firstKey);
        var secondGroup = Assert.Single(dashboard.Suppliers, group => group.GroupKey == $"entity:{second.Id}");
        Assert.Equal(2, firstGroup.DocumentPage);
        Assert.Equal(firstPayments.Max(payment => payment.Id), Assert.Single(firstGroup.OutstandingPayments).Id);
        Assert.Equal(secondPayment.Id, Assert.Single(secondGroup.OutstandingPayments).Id);

        var filteredResult = await controller.GetPayablesDashboard(null, null, "second registered");
        var filtered = Assert.IsType<PayablesDashboardDto>(Assert.IsType<OkObjectResult>(filteredResult.Result).Value);
        Assert.Equal(secondGroup.GroupKey, Assert.Single(filtered.Suppliers).GroupKey);
    }

    [Fact]
    public async Task GetPayablesDashboard_UsesProfileTimeZoneForTodayBucket()
    {
        await using var db = await CreateContextAsync();

        var (timeZoneId, profileToday) = ResolveTimeZoneWithDifferentLocalDate();
        var role = new Role { Name = "admin", Description = "Admin" };
        var user = new User
        {
            Email = "accounts-timezone@example.test",
            FullName = "Accounts Timezone User",
            IsActive = true,
            Role = role,
        };
        db.Roles.Add(role);
        db.Users.Add(user);
        await db.SaveChangesAsync();

        db.UserSettings.Add(new UserSetting
        {
            UserId = user.Id,
            Key = CalendarTimeZoneHelper.UserTimeZoneSettingKey,
            Value = timeZoneId,
        });

        var supplier = new Client { Name = "Timezone Supplier" };
        db.Clients.Add(supplier);
        await db.SaveChangesAsync();

        var profileTodayPayment = CreatePayment(profileToday, 1_500m, "Profile today supplier debt");
        profileTodayPayment.Type = PaymentType.Expense;
        profileTodayPayment.Status = PaymentStatus.Pending;
        profileTodayPayment.ClientId = supplier.Id;
        profileTodayPayment.CounterpartyName = supplier.Name;

        db.Payments.Add(profileTodayPayment);
        await db.SaveChangesAsync();

        var controller = new AccountsController(db)
        {
            ControllerContext = new ControllerContext
            {
                HttpContext = new DefaultHttpContext
                {
                    User = new ClaimsPrincipal(new ClaimsIdentity(
                        [
                            new Claim(ClaimTypes.NameIdentifier, user.Id.ToString()),
                            new Claim(ClaimTypes.Name, user.FullName),
                            new Claim(ClaimTypes.Role, "admin"),
                        ],
                        authenticationType: "Test")),
                },
            },
        };

        var result = await controller.GetPayablesDashboard(
            from: null,
            to: null,
            search: null,
            clientId: null,
            clientIds: null,
            clientRole: null,
            ct: CancellationToken.None);

        var response = Assert.IsType<OkObjectResult>(result.Result);
        var dashboard = Assert.IsType<PayablesDashboardDto>(response.Value);
        var todayBucket = Assert.Single(dashboard.DueBuckets, bucket => bucket.Key == "today");

        Assert.Equal(DateOnly.FromDateTime(profileToday), dashboard.AsOfDate);
        Assert.Equal(1_500m, todayBucket.Amount);
        Assert.Equal(1, todayBucket.Count);
        Assert.Equal(0m, dashboard.OverdueOutstanding);
        Assert.Equal(0m, Assert.Single(dashboard.UpcomingPayments).OverdueOutstanding);
    }

    [Fact]
    public async Task GetPayablesDashboard_IncludesAllTimesOfTheLastRequestedDate()
    {
        await using var db = await CreateContextAsync();
        var date = new DateTime(2026, 11, 12);
        var planned = CreatePayment(date.AddHours(15), 100m, "Planned payment on the last date");
        var legacy = CreatePayment(date.AddHours(20), 200m, "Legacy payment on the last date");
        legacy.PlannedDate = default;
        var followingDay = CreatePayment(date.AddDays(1), 400m, "Next date");
        foreach (var payment in new[] { planned, legacy, followingDay }) payment.Type = PaymentType.Expense;
        db.Payments.AddRange(planned, legacy, followingDay);
        await db.SaveChangesAsync();

        var controller = new AccountsController(db);
        var action = await controller.GetPayablesDashboard(date, date, null, includeOutstandingPayments: true);
        var dashboard = Assert.IsType<PayablesDashboardDto>(Assert.IsType<OkObjectResult>(action.Result).Value);
        Assert.Equal(2, dashboard.PaymentCount);
        Assert.Equal(300m, dashboard.TotalOutstanding);
        var supplier = Assert.Single(dashboard.Suppliers);
        Assert.Equal(new[] { planned.Id, legacy.Id }.OrderBy(id => id),
            supplier.OutstandingPayments.Select(payment => payment.Id).OrderBy(id => id));
    }

    [Theory]
    [InlineData(700, false, 0)]
    [InlineData(300, false, 400)]
    [InlineData(300, true, 0)]
    public async Task GetPayablesDashboard_UsesEarlierSettlementBeforeCountingOpenInstallments(
        int paidAmount, bool cancelled, int expectedInvoiceDebt)
    {
        await using var db = await CreateContextAsync();
        var due = DateTime.UtcNow.Date.AddDays(2);
        var invoice = new Invoice { Number = "EXP-SETTLEMENT", Date = due.AddMonths(-2) };
        db.Invoices.Add(invoice);
        await db.SaveChangesAsync();

        var representative = CreateLinkedPayment(invoice, invoice.Date, 700m,
            cancelled ? PaymentStatus.Cancelled : PaymentStatus.Processing);
        representative.DocumentKind = DocumentKind.Invoice;
        var paid = CreateLinkedPayment(invoice, due.AddMonths(-1), paidAmount, PaymentStatus.Completed);
        paid.PaidAmount = paidAmount;
        paid.SystemNotes = InvoiceManagedPaymentRules.InstallmentPaymentMarker;
        var open = CreateLinkedPayment(invoice, due, 400m, PaymentStatus.Pending);
        open.SystemNotes = InvoiceManagedPaymentRules.InstallmentPaymentMarker;
        var separate = CreatePayment(due, 55m, "Separate open expense");
        foreach (var payment in new[] { representative, paid, open, separate })
        {
            payment.Type = PaymentType.Expense;
            payment.CounterpartyName = "Supplier";
            db.Payments.Add(payment);
        }
        await db.SaveChangesAsync();

        var controller = new AccountsController(db);
        var action = await controller.GetPayablesDashboard(due, due, null, includeOutstandingPayments: true);
        var dashboard = Assert.IsType<PayablesDashboardDto>(Assert.IsType<OkObjectResult>(action.Result).Value);
        Assert.Equal(55m + expectedInvoiceDebt, dashboard.TotalOutstanding);
        Assert.Equal(55m + expectedInvoiceDebt, dashboard.UpcomingOutstanding);
        var supplier = Assert.Single(dashboard.Suppliers);
        Assert.Equal(dashboard.TotalOutstanding, supplier.TotalOutstanding);
        Assert.Contains(supplier.OutstandingPayments, payment => payment.Id == separate.Id);
        Assert.Equal(expectedInvoiceDebt > 0, supplier.OutstandingPayments.Any(payment => payment.Id == open.Id));
        Assert.Equal(expectedInvoiceDebt > 0, dashboard.UpcomingPayments.Any(payment => payment.Id == open.Id));
        Assert.Equal(PaymentStatus.Pending, (await db.Payments.AsNoTracking().SingleAsync(payment => payment.Id == open.Id)).Status);
    }

    [Theory]
    [InlineData(InvoiceManagedPaymentRules.InstallmentPaymentMarker, false, 600)]
    [InlineData(PaymentRemainderTransferRules.PartialRemainderMarker, false, 600)]
    [InlineData(InvoiceManagedPaymentRules.DirectInvoiceRemainderMarker, false, 600)]
    [InlineData(InvoiceManagedPaymentRules.DirectInvoiceRemainderMarker, true, 400)]
    public async Task GetPayablesDashboard_OnlyUsesRelatedRowsInTheExpenseDirection(
        string unrelatedMarker, bool hasExpenseClosure, int expectedDebt)
    {
        await using var db = await CreateContextAsync();
        var due = DateTime.UtcNow.Date.AddDays(2);
        var invoice = new Invoice { Number = "EXP-DIRECTION", Date = due };
        db.Invoices.Add(invoice);
        await db.SaveChangesAsync();

        var expense = CreateLinkedPayment(invoice, due, 1000m, PaymentStatus.Processing);
        expense.DocumentKind = DocumentKind.Invoice;
        expense.Type = PaymentType.Expense;
        expense.PaidAmount = 400m;
        var incomeStatus = unrelatedMarker == InvoiceManagedPaymentRules.DirectInvoiceRemainderMarker
            ? PaymentStatus.Cancelled : PaymentStatus.Pending;
        var unrelatedIncome = CreateLinkedPayment(invoice, due, 600m, incomeStatus);
        unrelatedIncome.SystemNotes = unrelatedMarker;
        db.Payments.AddRange(expense, unrelatedIncome);
        if (hasExpenseClosure)
        {
            var expenseClosure = CreateLinkedPayment(invoice, due, 200m, PaymentStatus.Cancelled);
            expenseClosure.Type = PaymentType.Expense;
            expenseClosure.SystemNotes = InvoiceManagedPaymentRules.DirectInvoiceRemainderMarker;
            db.Payments.Add(expenseClosure);
        }
        await db.SaveChangesAsync();

        var controller = new AccountsController(db);
        var action = await controller.GetPayablesDashboard(null, null, null, includeOutstandingPayments: true);
        var dashboard = Assert.IsType<PayablesDashboardDto>(Assert.IsType<OkObjectResult>(action.Result).Value);
        Assert.Equal(1, dashboard.PaymentCount);
        Assert.Equal((decimal)expectedDebt, dashboard.TotalOutstanding);
        Assert.Equal((decimal)expectedDebt, dashboard.UpcomingOutstanding);
        var upcoming = Assert.Single(dashboard.UpcomingPayments);
        Assert.Equal(expense.Id, upcoming.Id);
        Assert.Equal((decimal)expectedDebt, upcoming.OutstandingAmount);
        var supplier = Assert.Single(dashboard.Suppliers);
        Assert.Equal((decimal)expectedDebt, supplier.TotalOutstanding);
        Assert.Equal(expense.Id, Assert.Single(supplier.OutstandingPayments).Id);
    }

    [Theory]
    [InlineData(200, 400)]
    [InlineData(600, 0)]
    public async Task GetPayablesDashboard_UsesTheUnclosedPartOfADirectInvoice(int amountClosed, int expectedDebt)
    {
        await using var db = await CreateContextAsync();
        var due = DateTime.UtcNow.Date.AddDays(-2);
        var invoice = new Invoice { Number = "EXP-DIRECT", Date = due };
        db.Invoices.Add(invoice);
        await db.SaveChangesAsync();
        var representative = CreateLinkedPayment(invoice, due, 1000m, PaymentStatus.Processing);
        representative.DocumentKind = DocumentKind.Invoice;
        representative.Type = PaymentType.Expense;
        representative.PaidAmount = 400m;
        var closure = CreateLinkedPayment(invoice, due, amountClosed, PaymentStatus.Cancelled);
        closure.Type = PaymentType.Expense;
        closure.SystemNotes = InvoiceManagedPaymentRules.DirectInvoiceRemainderMarker;
        db.Payments.AddRange(representative, closure);
        await db.SaveChangesAsync();

        var controller = new AccountsController(db);
        var action = await controller.GetPayablesDashboard(null, null, null, includeOutstandingPayments: true);
        var dashboard = Assert.IsType<PayablesDashboardDto>(Assert.IsType<OkObjectResult>(action.Result).Value);
        Assert.Equal((decimal)expectedDebt, dashboard.TotalOutstanding);
        Assert.Equal((decimal)expectedDebt, dashboard.OverdueOutstanding);
        if (expectedDebt == 0)
        {
            Assert.Empty(dashboard.Suppliers);
        }
        else
        {
            var payment = Assert.Single(Assert.Single(dashboard.Suppliers).OutstandingPayments);
            Assert.Equal(representative.Id, payment.Id);
            Assert.Equal((decimal)expectedDebt, payment.OverdueOutstanding);
        }
    }

    private static async Task<PaymentContext> CreateContextAsync()
    {
        var connection = new SqliteConnection("Data Source=:memory:");
        await connection.OpenAsync();

        var options = new DbContextOptionsBuilder<PaymentContext>()
            .UseSqlite(connection)
            .Options;

        var db = new PaymentContext(options);
        await db.Database.EnsureCreatedAsync();
        return db;
    }

    private static (string TimeZoneId, DateTime ProfileToday) ResolveTimeZoneWithDifferentLocalDate()
    {
        var nowUtc = DateTime.UtcNow;
        var utcToday = nowUtc.Date;
        foreach (var timeZoneId in new[]
        {
            "Pacific/Kiritimati",
            "Line Islands Standard Time",
            "Pacific/Pago_Pago",
            "Samoa Standard Time",
        })
        {
            var timeZone = CalendarTimeZoneHelper.ResolveTimeZone(timeZoneId);
            var profileToday = CalendarTimeZoneHelper.ToUserLocal(nowUtc, timeZone).Date;
            if (profileToday != utcToday)
            {
                return (timeZoneId, profileToday);
            }
        }

        throw new InvalidOperationException("No test timezone with a local date different from UTC was found.");
    }

    private static async Task CreateInvoiceWithDirectPartialPaymentAsync(PaymentContext db)
    {
        var invoice = new Invoice
        {
            Number = "INV-100",
            Date = new DateTime(2026, 1, 19),
        };

        db.Invoices.Add(invoice);
        await db.SaveChangesAsync();

        var payment = CreatePayment(new DateTime(2026, 1, 19), 86_000m, "Счёт с частичной оплатой");
        payment.DocumentKind = DocumentKind.Invoice;
        payment.InvoiceId = invoice.Id;
        payment.Account = invoice.Number;
        payment.AccountDate = invoice.Date;
        payment.Status = PaymentStatus.Pending;
        payment.PaidAmount = 15_000m;
        payment.PaidDate = new DateTime(2026, 2, 1);
        payment.LastPaymentDate = payment.PaidDate;

        db.Payments.Add(payment);
        await db.SaveChangesAsync();
    }

    private static async Task CreateSignedInvoiceDocumentAsync(PaymentContext db)
    {
        var invoice = new Invoice
        {
            Number = "INV-SIGNED",
            Date = new DateTime(2026, 4, 2),
        };

        db.Invoices.Add(invoice);
        await db.SaveChangesAsync();

        var payment = CreatePayment(invoice.Date, 24_000m, "Signed invoice");
        payment.DocumentKind = DocumentKind.Invoice;
        payment.InvoiceId = invoice.Id;
        payment.Account = invoice.Number;
        payment.AccountDate = invoice.Date;
        payment.Status = PaymentStatus.Pending;
        payment.InvoiceWorkflowStatus = InvoiceWorkflowStatus.SignedByClient;
        payment.InvoiceSentForSigningAt = new DateTime(2026, 4, 2, 10, 0, 0);
        payment.InvoiceSignedAt = new DateTime(2026, 4, 3, 11, 30, 0);

        db.Payments.Add(payment);
        await db.SaveChangesAsync();
    }

    private static async Task CreateInstallmentInvoiceAggregateAsync(PaymentContext db)
    {
        var invoice = new Invoice
        {
            Number = "2",
            Date = new DateTime(2026, 1, 19),
        };

        db.Invoices.Add(invoice);
        await db.SaveChangesAsync();

        var invoicePayment = CreatePayment(invoice.Date, 86_000m, "Счёт №2 от 19 января 2026 г.");
        invoicePayment.DocumentKind = DocumentKind.Invoice;
        invoicePayment.InvoiceId = invoice.Id;
        invoicePayment.Account = invoice.Number;
        invoicePayment.AccountDate = invoice.Date;
        invoicePayment.Status = PaymentStatus.Pending;

        var firstPaid = CreateLinkedPayment(invoice, new DateTime(2026, 2, 1), 15_000m, PaymentStatus.Completed);
        firstPaid.PaidAmount = firstPaid.Amount;
        firstPaid.PaidDate = firstPaid.Date;
        firstPaid.LastPaymentDate = firstPaid.Date;
        firstPaid.IsPaid = true;
        firstPaid.SystemNotes = $"{InvoiceManagedPaymentRules.InstallmentPaymentMarker} 1";

        var secondPaid = CreateLinkedPayment(invoice, new DateTime(2026, 3, 4), 15_000m, PaymentStatus.Completed);
        secondPaid.PaidAmount = secondPaid.Amount;
        secondPaid.PaidDate = secondPaid.Date;
        secondPaid.LastPaymentDate = secondPaid.Date;
        secondPaid.IsPaid = true;
        secondPaid.SystemNotes = $"{InvoiceManagedPaymentRules.InstallmentPaymentMarker} 2";

        var overdue = CreateLinkedPayment(invoice, new DateTime(2026, 3, 25), 15_000m, PaymentStatus.Overdue);
        overdue.SystemNotes = $"{InvoiceManagedPaymentRules.InstallmentPaymentMarker} 3";
        var fourth = CreateLinkedPayment(invoice, new DateTime(2026, 4, 27), 15_000m, PaymentStatus.Pending);
        fourth.SystemNotes = $"{InvoiceManagedPaymentRules.InstallmentPaymentMarker} 4";
        var fifth = CreateLinkedPayment(invoice, new DateTime(2026, 5, 25), 15_000m, PaymentStatus.Pending);
        fifth.SystemNotes = $"{InvoiceManagedPaymentRules.InstallmentPaymentMarker} 5";
        var sixth = CreateLinkedPayment(invoice, new DateTime(2026, 6, 25), 11_000m, PaymentStatus.Pending);
        sixth.SystemNotes = $"{InvoiceManagedPaymentRules.InstallmentPaymentMarker} 6";

        db.Payments.AddRange(invoicePayment, firstPaid, secondPaid, overdue, fourth, fifth, sixth);
        await db.SaveChangesAsync();
    }

    private static async Task CreateConvertedLegacyInstallmentAggregateAsync(PaymentContext db)
    {
        var client = new Client
        {
            Name = "Converted Legacy Client",
        };

        var invoice = new Invoice
        {
            Number = "122",
            Date = new DateTime(2025, 7, 3),
        };

        db.Invoices.Add(invoice);
        await db.SaveChangesAsync();

        var representativePayment = CreatePayment(new DateTime(2025, 10, 7), 62_500m, "Invoice 122 final legacy installment");
        representativePayment.DocumentKind = DocumentKind.Invoice;
        representativePayment.InvoiceId = invoice.Id;
        representativePayment.Account = invoice.Number;
        representativePayment.AccountDate = invoice.Date;
        representativePayment.Client = client;
        representativePayment.CounterpartyName = client.Name;
        representativePayment.Status = PaymentStatus.Completed;
        representativePayment.PaidAmount = representativePayment.Amount;
        representativePayment.PaidDate = representativePayment.Date;
        representativePayment.LastPaymentDate = representativePayment.Date;
        representativePayment.IsPaid = true;

        var firstInstallment = CreateLinkedPayment(invoice, new DateTime(2025, 7, 8), 50_000m, PaymentStatus.Completed);
        var secondInstallment = CreateLinkedPayment(invoice, new DateTime(2025, 8, 8), 50_000m, PaymentStatus.Completed);
        var thirdInstallment = CreateLinkedPayment(invoice, new DateTime(2025, 9, 9), 50_000m, PaymentStatus.Completed);

        foreach (var installment in new[] { firstInstallment, secondInstallment, thirdInstallment })
        {
            installment.Client = client;
            installment.CounterpartyName = client.Name;
            installment.PaidAmount = installment.Amount;
            installment.PaidDate = installment.Date;
            installment.LastPaymentDate = installment.Date;
            installment.IsPaid = true;
            installment.SystemNotes = $"{InvoiceManagedPaymentRules.InstallmentPaymentMarker} {{\"sequence\":1}}";
        }

        db.Payments.AddRange(representativePayment, firstInstallment, secondInstallment, thirdInstallment);
        await db.SaveChangesAsync();
    }

    private static async Task CreateInvoiceWithLegacySiblingPaymentAsync(PaymentContext db)
    {
        var client = new Client
        {
            Name = "Test Client",
        };

        var clientCase = new ClientCase
        {
            Client = client,
            Title = "Test Case",
        };

        var invoice = new Invoice
        {
            Number = "24",
            Date = new DateTime(2026, 4, 2),
        };

        db.Invoices.Add(invoice);
        await db.SaveChangesAsync();

        var representativePayment = CreatePayment(invoice.Date, 10_000m, "Representative payment for invoice 24");
        representativePayment.DocumentKind = DocumentKind.Invoice;
        representativePayment.InvoiceId = invoice.Id;
        representativePayment.Account = invoice.Number;
        representativePayment.AccountDate = invoice.Date;
        representativePayment.Client = client;
        representativePayment.ClientCase = clientCase;
        representativePayment.CounterpartyName = client.Name;
        representativePayment.Status = PaymentStatus.Completed;
        representativePayment.IsPaid = true;
        representativePayment.PaidAmount = representativePayment.Amount;
        representativePayment.PaidDate = new DateTime(2026, 4, 3);
        representativePayment.LastPaymentDate = representativePayment.PaidDate;

        var legacySiblingPayment = CreatePayment(new DateTime(2026, 4, 4), 3_000m, "Legacy sibling payment for invoice 24");
        legacySiblingPayment.InvoiceId = null;
        legacySiblingPayment.Account = invoice.Number;
        legacySiblingPayment.AccountDate = invoice.Date;
        legacySiblingPayment.Client = client;
        legacySiblingPayment.ClientCase = clientCase;
        legacySiblingPayment.CounterpartyName = client.Name;
        legacySiblingPayment.Status = PaymentStatus.Completed;
        legacySiblingPayment.IsPaid = true;
        legacySiblingPayment.PaidAmount = legacySiblingPayment.Amount;
        legacySiblingPayment.PaidDate = legacySiblingPayment.Date;
        legacySiblingPayment.LastPaymentDate = legacySiblingPayment.Date;

        db.Payments.AddRange(representativePayment, legacySiblingPayment);
        await db.SaveChangesAsync();
    }

    private static async Task CreateLegacyBrokenInstallmentAggregateAsync(PaymentContext db)
    {
        var client = new Client
        {
            Name = "Broken Legacy Client",
        };

        var clientCase = new ClientCase
        {
            Client = client,
            Title = "Broken Legacy Case",
        };

        var invoice = new Invoice
        {
            Number = "155",
            Date = new DateTime(2025, 10, 24),
        };

        db.Invoices.Add(invoice);
        await db.SaveChangesAsync();

        var representativePayment = CreatePayment(new DateTime(2026, 8, 25), 205_000m, "Representative payment for invoice 155");
        representativePayment.DocumentKind = DocumentKind.Invoice;
        representativePayment.InvoiceId = invoice.Id;
        representativePayment.Account = invoice.Number;
        representativePayment.AccountDate = invoice.Date;
        representativePayment.Client = client;
        representativePayment.ClientCase = clientCase;
        representativePayment.CounterpartyName = client.Name;
        representativePayment.Status = PaymentStatus.Pending;
        representativePayment.PlannedDate = invoice.Date;

        var firstInstallment = CreateLinkedPayment(invoice, new DateTime(2025, 11, 27), 18_000m, PaymentStatus.Completed);
        firstInstallment.DocumentKind = DocumentKind.Invoice;
        firstInstallment.Client = client;
        firstInstallment.ClientCase = clientCase;
        firstInstallment.CounterpartyName = client.Name;
        firstInstallment.PaidAmount = firstInstallment.Amount;
        firstInstallment.PaidDate = firstInstallment.Date;
        firstInstallment.LastPaymentDate = firstInstallment.Date;
        firstInstallment.IsPaid = true;

        var secondInstallment = CreateLinkedPayment(invoice, new DateTime(2025, 12, 25), 18_000m, PaymentStatus.Completed);
        secondInstallment.DocumentKind = DocumentKind.Payment;
        secondInstallment.Client = client;
        secondInstallment.ClientCase = clientCase;
        secondInstallment.CounterpartyName = client.Name;
        secondInstallment.PaidAmount = secondInstallment.Amount;
        secondInstallment.PaidDate = secondInstallment.Date;
        secondInstallment.LastPaymentDate = secondInstallment.Date;
        secondInstallment.IsPaid = true;

        var thirdInstallment = CreateLinkedPayment(invoice, new DateTime(2026, 1, 30), 18_000m, PaymentStatus.Pending);
        thirdInstallment.DocumentKind = DocumentKind.Invoice;
        thirdInstallment.Client = client;
        thirdInstallment.ClientCase = clientCase;
        thirdInstallment.CounterpartyName = client.Name;

        db.Payments.AddRange(representativePayment, firstInstallment, secondInstallment, thirdInstallment);
        await db.SaveChangesAsync();
    }

    private static async Task CreateLegacyInvoiceWithCancelledNoiseAsync(PaymentContext db)
    {
        var client = new Client
        {
            Name = "Noise Client",
        };

        var clientCase = new ClientCase
        {
            Client = client,
            Title = "Noise Case",
        };

        var invoice = new Invoice
        {
            Number = "8",
            Date = new DateTime(2026, 2, 2),
        };

        db.Invoices.Add(invoice);
        await db.SaveChangesAsync();

        Payment CreateInvoiceRow(decimal amount, PaymentStatus status, int sequence)
        {
            var payment = CreateLinkedPayment(invoice, new DateTime(2026, 2, 5), amount, status);
            payment.DocumentKind = DocumentKind.Invoice;
            payment.Client = client;
            payment.ClientCase = clientCase;
            payment.CounterpartyName = client.Name;
            payment.Description = $"Legacy row {sequence}";
            if (status == PaymentStatus.Completed)
            {
                payment.PaidAmount = amount;
                payment.PaidDate = payment.Date;
                payment.LastPaymentDate = payment.Date;
                payment.IsPaid = true;
            }

            return payment;
        }

        db.Payments.AddRange(
            CreateInvoiceRow(25_000m, PaymentStatus.Cancelled, 1),
            CreateInvoiceRow(15_000m, PaymentStatus.Completed, 2),
            CreateInvoiceRow(10_000m, PaymentStatus.Completed, 3),
            CreateInvoiceRow(0.10m, PaymentStatus.Cancelled, 4),
            CreateInvoiceRow(1m, PaymentStatus.Cancelled, 5),
            CreateInvoiceRow(100m, PaymentStatus.Cancelled, 6),
            CreateInvoiceRow(25_000m, PaymentStatus.Cancelled, 7),
            CreateInvoiceRow(25_000m, PaymentStatus.Cancelled, 8));
        await db.SaveChangesAsync();
    }

    private static async Task CreateInvoiceDocumentAsync(PaymentContext db, string number, DateTime date, decimal amount)
    {
        var invoice = new Invoice
        {
            Number = number,
            Date = date,
        };

        db.Invoices.Add(invoice);
        await db.SaveChangesAsync();

        var payment = CreatePayment(date, amount, $"Invoice {number}");
        payment.DocumentKind = DocumentKind.Invoice;
        payment.InvoiceId = invoice.Id;
        payment.Account = invoice.Number;
        payment.AccountDate = invoice.Date;
        payment.Status = PaymentStatus.Pending;

        db.Payments.Add(payment);
        await db.SaveChangesAsync();
    }

    private static async Task CreateExpenseInvoiceAsync(
        PaymentContext db,
        string number,
        Client supplier,
        Client? expenseClient,
        decimal amount,
        PaymentStatus status = PaymentStatus.Pending,
        decimal paidAmount = 0m)
    {
        var invoice = new Invoice
        {
            Number = number,
            Date = new DateTime(2026, 4, 8),
        };

        db.Invoices.Add(invoice);
        await db.SaveChangesAsync();

        var payment = CreatePayment(invoice.Date, amount, $"Expense invoice {number}");
        payment.DocumentKind = DocumentKind.Invoice;
        payment.InvoiceId = invoice.Id;
        payment.Account = invoice.Number;
        payment.AccountDate = invoice.Date;
        payment.Type = PaymentType.Expense;
        payment.Status = status;
        payment.PaidAmount = paidAmount;
        payment.IsPaid = status == PaymentStatus.Completed;
        payment.PaidDate = status == PaymentStatus.Completed ? invoice.Date : null;
        payment.LastPaymentDate = payment.PaidDate;
        payment.Client = supplier;
        payment.CounterpartyName = supplier.Name;
        if (expenseClient is not null)
        {
            payment.ExpenseClient = expenseClient;
        }

        db.Payments.Add(payment);
        await db.SaveChangesAsync();
    }

    private static Payment CreateLinkedPayment(Invoice invoice, DateTime date, decimal amount, PaymentStatus status)
    {
        var payment = CreatePayment(date, amount, $"Счёт №{invoice.Number} от {invoice.Date:dd MMMM yyyy} г.");
        payment.InvoiceId = invoice.Id;
        payment.Account = invoice.Number;
        payment.AccountDate = invoice.Date;
        payment.Status = status;
        return payment;
    }

    private static async Task<User> CreateUserWithoutAccountsAccessAsync(PaymentContext db)
    {
        var role = new Role
        {
            Name = "No accounts",
            Description = "No accounts access",
            Permissions =
            {
                new RolePermission
                {
                    Section = RolePermissionCatalog.Notifications,
                    CanView = true,
                    ViewScope = DataVisibilityScope.Own,
                },
            },
        };
        var user = new User
        {
            Email = "no-accounts@example.test",
            FullName = "No Accounts User",
            PasswordHash = "hash",
            IsActive = true,
            IsApproved = true,
            Role = role,
        };

        db.Roles.Add(role);
        db.Users.Add(user);
        await db.SaveChangesAsync();
        return user;
    }

    private static void SetControllerUser(ControllerBase controller, User user)
    {
        controller.ControllerContext = new ControllerContext
        {
            HttpContext = new DefaultHttpContext
            {
                User = new ClaimsPrincipal(new ClaimsIdentity(
                    [
                        new Claim(ClaimTypes.NameIdentifier, user.Id.ToString()),
                        new Claim(ClaimTypes.Name, user.FullName),
                    ],
                    "TestAuth")),
            },
        };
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
}
