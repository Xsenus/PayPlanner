using System.Security.Claims;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Controllers;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using Xunit;

namespace PayPlanner.Api.Tests;

public class InvoicesControllerCoverageTests
{
    private const string InvoiceMaxClientCasesSettingKey = "invoices.rules.maxClientCasesPerInvoice";
    private const string InvoiceMaxActsSettingKey = "invoices.rules.maxActsPerInvoice";

    [Fact]
    public async Task GetReceivables_GroupsEffectiveIncomeDebtAndExcludesUnissuedDatesAndClosedInvoices()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db, "Общий клиент");
        var other = await CreateClientAsync(db, "Общий клиент");
        var date = DateTime.UtcNow.Date.AddDays(-3);
        await CreateInvoicePaymentAsync(db, "DEBT-1", client, date, 1000m, PaymentStatus.Processing, PaymentType.Income, paidAmount: 400m);
        var installmentId = await CreateInvoicePaymentAsync(db, "DEBT-2", client, date, 700m, PaymentStatus.Processing, PaymentType.Income);
        var parent = await db.Payments.SingleAsync(payment => payment.Id == installmentId);
        db.Payments.AddRange(
            new Payment
            {
                InvoiceId = parent.InvoiceId, ClientId = client, Date = date, Type = PaymentType.Income, DocumentKind = DocumentKind.Payment,
                Amount = 400m, PaidAmount = 100m, Status = PaymentStatus.Processing, SystemNotes = InvoiceManagedPaymentRules.InstallmentPaymentMarker,
            },
            new Payment
            {
                InvoiceId = parent.InvoiceId, ClientId = client, Date = date.AddMonths(1), Type = PaymentType.Income, DocumentKind = DocumentKind.Payment,
                Amount = 100m, Status = PaymentStatus.Pending, SystemNotes = InvoiceManagedPaymentRules.InstallmentPaymentMarker,
            },
            new Payment
            {
                InvoiceId = parent.InvoiceId, ClientId = client, Date = date, Type = PaymentType.Income, DocumentKind = DocumentKind.Payment,
                Amount = 200m, Status = PaymentStatus.Cancelled, SystemNotes = InvoiceManagedPaymentRules.InstallmentPaymentMarker,
            });
        await db.SaveChangesAsync();
        await CreateInvoicePaymentAsync(db, "DEBT-3", other, date, 200m, PaymentStatus.Pending, PaymentType.Income);
        await CreateInvoicePaymentAsync(db, "DEBT-4", other, date, 800m, PaymentStatus.Completed, PaymentType.Income);
        await CreateInvoicePaymentAsync(db, "DEBT-5", other, date, 900m, PaymentStatus.Cancelled, PaymentType.Income);
        await CreateInvoicePaymentAsync(db, "DEBT-6", other, date, 2000m, PaymentStatus.Pending, PaymentType.Expense);
        await CreateInvoicePaymentAsync(db, "DEBT-7", other, date.AddMonths(1), 4000m, PaymentStatus.Pending, PaymentType.Income);
        db.ChangeTracker.Clear();

        var result = await CreateController(db, isAdmin: true, userId: null).GetReceivables(default);
        var debt = Assert.IsType<InvoiceReceivablesDto>(Assert.IsType<OkObjectResult>(result.Result).Value);
        Assert.Equal(1200m, debt.TotalOutstanding);
        Assert.Equal(1100m, debt.OverdueOutstanding);
        Assert.Equal(3, debt.InvoiceCount);
        Assert.Equal(2, debt.CounterpartyCount);
        Assert.Equal(new[] { 1000m, 200m }, debt.Debtors.Select(debtor => debtor.Outstanding));
        Assert.Equal(new[] { 900m, 200m }, debt.Debtors.Select(debtor => debtor.OverdueOutstanding));
        Assert.Equal(new[] { $"client:{client}", $"client:{other}" }, debt.Debtors.Select(debtor => debtor.GroupKey));
        var installment = Assert.Single(debt.Debtors[0].Invoices, invoice => invoice.Id == installmentId);
        Assert.Equal(400m, installment.OutstandingAmount);
        Assert.Equal(300m, installment.OverdueOutstanding);
    }

    [Theory]
    [InlineData("Europe/Moscow", 13, false, 600, 300)]
    [InlineData("Asia/Novosibirsk", 14, false, 600, 500)]
    [InlineData("Europe/Moscow", 13, true, 450, 150)]
    [InlineData("Asia/Novosibirsk", 14, true, 450, 350)]
    public async Task GetReceivables_UsesProfileDateForOutstandingInstallments(
        string timeZone, int localDay, bool limitOverdueInstallment, int outstanding, int overdue)
    {
        await using var db = await CreateContextAsync();
        var clock = new FixedReceivablesClock(new DateTimeOffset(2026, 11, 13, 20, 0, 0, TimeSpan.Zero));
        var userId = await CreateUserAsync(db, "Receivables Admin", roleName: "admin");
        var clientId = await CreateClientAsync(db, "Клиент с рассрочкой");
        db.UserSettings.Add(new UserSetting
        {
            UserId = userId,
            Key = CalendarTimeZoneHelper.UserTimeZoneSettingKey,
            Value = timeZone,
        });
        var issued = new DateTime(2026, 11, 10);
        var paymentId = await CreateInvoicePaymentAsync(db, "DEBT-ZONE", clientId, issued, 900m,
            PaymentStatus.Processing, PaymentType.Income);
        var invoice = await db.Payments.SingleAsync(payment => payment.Id == paymentId);
        db.Payments.AddRange(
            Installment(12, limitOverdueInstallment ? 250m : 400m, 100m, PaymentStatus.Processing),
            Installment(13, 200m, 0m, PaymentStatus.Pending),
            Installment(14, 100m, 0m, PaymentStatus.Pending),
            Installment(11, 200m, 0m, PaymentStatus.Cancelled));
        if (limitOverdueInstallment)
        {
            var cancelledRemainder = Installment(12, 150m, 0m, PaymentStatus.Cancelled);
            cancelledRemainder.SystemNotes += $"\n{InvoiceManagedPaymentRules.CancelledInstallmentRemainderMarker}";
            db.Payments.Add(cancelledRemainder);
        }
        await db.SaveChangesAsync();

        var controller = CreateController(db, isAdmin: true, userId: userId, timeProvider: clock);
        var response = await controller.GetReceivables(default);
        var report = Assert.IsType<InvoiceReceivablesDto>(Assert.IsType<OkObjectResult>(response.Result).Value);
        Assert.Equal(new DateOnly(2026, 11, localDay), report.AsOfDate);
        Assert.Equal((decimal)outstanding, report.TotalOutstanding);
        Assert.Equal((decimal)overdue, report.OverdueOutstanding);
        var debt = Assert.Single(Assert.Single(report.Debtors).Invoices);
        Assert.Equal((decimal)overdue, debt.OverdueOutstanding);
        var cardResponse = await controller.GetById(paymentId, default);
        var card = Assert.IsType<InvoiceDto>(Assert.IsType<OkObjectResult>(cardResponse.Result).Value);
        Assert.Equal(report.TotalOutstanding, debt.OutstandingAmount);
        Assert.Equal(debt.OutstandingAmount, card.OutstandingAmount);

        var summaryResponse = await controller.GetSummary(issued, issued, null, clientId, type: PaymentType.Income);
        var summary = Assert.IsType<InvoiceSummaryDto>(Assert.IsType<OkObjectResult>(summaryResponse.Result).Value);
        Assert.Equal(report.OverdueOutstanding, summary.OverdueOutstanding);
        Assert.Equal(report.TotalOutstanding, summary.Pending.Amount + summary.Overdue.Amount);
        Assert.Equal(1, summary.OutstandingInvoiceCount);

        var rows = await controller.Get(issued, issued, null, clientId, null, null, null, null, null,
            PaymentType.Income, "responsible", "asc", outstandingOnly: true);
        var listed = Assert.Single(GetAnonymousProperty<List<InvoiceDto>>(Assert.IsType<OkObjectResult>(rows).Value, "items"));
        Assert.Equal(summary.OverdueOutstanding, listed.OverdueOutstanding);

        var overdueRows = await controller.Get(issued, issued, null, clientId, null, null, null, null, null,
            PaymentType.Income, "responsible", "asc", overdueOnly: true);
        var overdueListed = Assert.Single(GetAnonymousProperty<List<InvoiceDto>>(Assert.IsType<OkObjectResult>(overdueRows).Value, "items"));
        Assert.Equal(listed.Id, overdueListed.Id);
        Assert.Equal(summary.OverdueOutstanding, overdueListed.OverdueOutstanding);

        Payment Installment(int day, decimal amount, decimal paid, PaymentStatus status) => new()
        {
            InvoiceId = invoice.InvoiceId,
            ClientId = clientId,
            Date = issued,
            PlannedDate = new DateTime(2026, 11, day),
            Type = PaymentType.Income,
            DocumentKind = DocumentKind.Payment,
            Amount = amount,
            PaidAmount = paid,
            Status = status,
            SystemNotes = InvoiceManagedPaymentRules.InstallmentPaymentMarker,
        };
    }

    [Fact]
    public async Task GetSummary_UsesOverdueInstallmentBalanceForScopedExpenseInvoices()
    {
        await using var db = await CreateContextAsync();
        var today = new DateTime(2026, 11, 13);
        var clock = new FixedReceivablesClock(new DateTimeOffset(2026, 11, 13, 12, 0, 0, TimeSpan.Zero));
        var issued = today.AddDays(-3);
        var clientId = await CreateClientAsync(db, "Поставщик");
        var id = await CreateInvoicePaymentAsync(db, "EXP-SCHEDULE", clientId, issued, 600m,
            PaymentStatus.Processing, PaymentType.Expense);
        var invoiceId = await db.Payments.Where(payment => payment.Id == id).Select(payment => payment.InvoiceId).SingleAsync();
        db.Payments.AddRange(
            Installment(today.AddDays(-1), 300m, 100m, PaymentStatus.Processing),
            Installment(today, 100m, 0m, PaymentStatus.Pending),
            Installment(today.AddDays(1), 200m, 0m, PaymentStatus.Pending));
        await CreateInvoicePaymentAsync(db, "OTHER-DIRECTION", clientId, issued, 1000m,
            PaymentStatus.Overdue, PaymentType.Income);
        await CreateInvoicePaymentAsync(db, "OTHER-PERIOD", clientId, issued.AddDays(-1), 2000m,
            PaymentStatus.Overdue, PaymentType.Expense);
        db.ChangeTracker.Clear();

        var controller = CreateController(db, isAdmin: true, userId: null, timeProvider: clock);
        var response = await controller.GetSummary(issued, issued, null, clientId, type: PaymentType.Expense);
        var summary = Assert.IsType<InvoiceSummaryDto>(Assert.IsType<OkObjectResult>(response.Result).Value);
        Assert.Equal(1, summary.Total.Count);
        Assert.Equal(600m, summary.Total.Amount);
        Assert.Equal(500m, summary.Pending.Amount);
        Assert.Equal(0m, summary.Overdue.Amount);
        Assert.Equal(200m, summary.OverdueOutstanding);
        Assert.Equal(1, summary.OutstandingInvoiceCount);

        var tomorrow = today.AddDays(1);
        var futureId = await CreateInvoicePaymentAsync(db, "FUTURE-EXPENSE", clientId, tomorrow, 800m,
            PaymentStatus.Pending, PaymentType.Expense);
        var future = await db.Payments.SingleAsync(payment => payment.Id == futureId);
        future.PlannedDate = today.AddDays(-1);
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        var firstPage = await ReadPage(1);
        var overdue = Assert.Single(GetAnonymousProperty<List<InvoiceDto>>(firstPage.Value, "items"));
        Assert.Equal(2, GetAnonymousProperty<int>(firstPage.Value, "total"));
        Assert.Equal(1300m, GetAnonymousProperty<decimal>(firstPage.Value, "debtAmount"));
        Assert.Equal(id, overdue.Id);
        Assert.Equal(500m, overdue.OutstandingAmount);
        Assert.Equal(summary.OverdueOutstanding, overdue.OverdueOutstanding);

        var secondPage = await ReadPage(2);
        Assert.Equal(1300m, GetAnonymousProperty<decimal>(secondPage.Value, "debtAmount"));
        var futureRow = Assert.Single(GetAnonymousProperty<List<InvoiceDto>>(secondPage.Value, "items"));
        Assert.Equal(futureId, futureRow.Id);
        Assert.Equal(0m, futureRow.OverdueOutstanding);

        var overdueOnly = Assert.IsType<OkObjectResult>(await controller.Get(issued, tomorrow, null, clientId, null, null, null, null,
            null, PaymentType.Expense, "date", "asc", page: 2, pageSize: 1, overdueOnly: true));
        Assert.Equal(1, GetAnonymousProperty<int>(overdueOnly.Value, "total"));
        Assert.Equal(1, GetAnonymousProperty<int>(overdueOnly.Value, "page"));
        Assert.Equal(summary.OverdueOutstanding, GetAnonymousProperty<decimal>(overdueOnly.Value, "debtAmount"));
        var filtered = Assert.Single(GetAnonymousProperty<List<InvoiceDto>>(overdueOnly.Value, "items"));
        Assert.Equal(id, filtered.Id);
        Assert.Equal(summary.OverdueOutstanding, filtered.OverdueOutstanding);
        Assert.IsType<BadRequestObjectResult>(await controller.Get(null, tomorrow, null, clientId, null, null, null, null,
            null, PaymentType.Expense, "date", "asc", overdueOnly: true));

        async Task<OkObjectResult> ReadPage(int page)
            => Assert.IsType<OkObjectResult>(await controller.Get(issued, tomorrow, null, clientId, null, null, null, null,
                null, PaymentType.Expense, "date", "asc", page: page, pageSize: 1, outstandingOnly: true));

        Payment Installment(DateTime dueDate, decimal amount, decimal paid, PaymentStatus status) => new()
        {
            InvoiceId = invoiceId,
            ClientId = clientId,
            Date = issued,
            PlannedDate = dueDate,
            Type = PaymentType.Expense,
            DocumentKind = DocumentKind.Payment,
            Amount = amount,
            PaidAmount = paid,
            Status = status,
            SystemNotes = InvoiceManagedPaymentRules.InstallmentPaymentMarker,
        };
    }

    [Fact]
    public async Task GetReceivablesAndSummary_IncludeAllTimesOnTheLastInvoiceDate()
    {
        await using var db = await CreateContextAsync();
        var today = new DateTime(2026, 11, 13);
        var clock = new FixedReceivablesClock(new DateTimeOffset(2026, 11, 13, 12, 0, 0, TimeSpan.Zero));
        var userId = await CreateUserAsync(db, "Receivables Admin", roleName: "admin");
        var clientId = await CreateClientAsync(db, "Клиент со счетами на сегодня");
        db.UserSettings.Add(new UserSetting
        {
            UserId = userId,
            Key = CalendarTimeZoneHelper.UserTimeZoneSettingKey,
            Value = "UTC",
        });
        var currentId = await CreateInvoicePaymentAsync(db, "DAY-CURRENT", clientId, today.AddHours(18), 100m,
            PaymentStatus.Pending, PaymentType.Income);
        await CreateInvoicePaymentAsync(db, "DAY-TOMORROW", clientId, today.AddDays(1), 400m,
            PaymentStatus.Pending, PaymentType.Income);
        var legacy = new Payment
        {
            Account = "DAY-LEGACY",
            AccountDate = today.AddHours(20),
            Amount = 200m,
            ClientId = clientId,
            Date = today.AddDays(-1),
            PlannedDate = today,
            DocumentKind = DocumentKind.Invoice,
            Status = PaymentStatus.Pending,
            Type = PaymentType.Income,
        };
        db.Payments.Add(legacy);
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        var controller = CreateController(db, isAdmin: true, userId: userId, timeProvider: clock);
        var receivables = await controller.GetReceivables(default);
        var report = Assert.IsType<InvoiceReceivablesDto>(Assert.IsType<OkObjectResult>(receivables.Result).Value);
        Assert.Equal(DateOnly.FromDateTime(today), report.AsOfDate);
        Assert.Equal(300m, report.TotalOutstanding);
        Assert.Equal(0m, report.OverdueOutstanding);
        Assert.Equal(new[] { currentId, legacy.Id }, Assert.Single(report.Debtors).Invoices.Select(invoice => invoice.Id).OrderBy(id => id));

        var summary = await controller.GetSummary(today, today, null, clientId, type: PaymentType.Income);
        var totals = Assert.IsType<InvoiceSummaryDto>(Assert.IsType<OkObjectResult>(summary.Result).Value);
        Assert.Equal(2, totals.Total.Count);
        Assert.Equal(300m, totals.Total.Amount);
    }

    [Fact]
    public async Task GetReceivables_PagesDebtorsWithoutChangingTotals()
    {
        await using var db = await CreateContextAsync();
        var date = DateTime.UtcNow.Date.AddDays(-3);
        var smallestInvoice = 0;
        for (var index = 1; index <= 6; index++)
        {
            var client = await CreateClientAsync(db, $"Клиент {index}");
            var invoice = await CreateInvoicePaymentAsync(db, $"DEBT-PAGE-{index}", client, date,
                index * 100m, PaymentStatus.Pending, PaymentType.Income);
            if (index == 1) smallestInvoice = invoice;
        }
        var controller = CreateController(db, isAdmin: true, userId: null);
        var smallestClient = await db.Payments.Where(payment => payment.Id == smallestInvoice).Select(payment => payment.ClientId).SingleAsync();
        var locate = await controller.GetReceivables(default, locateDebtorGroup: $"client:{smallestClient}");
        var located = Assert.IsType<InvoiceReceivablesDto>(Assert.IsType<OkObjectResult>(locate.Result).Value);
        Assert.Equal(1, located.DebtorPage);
        Assert.Equal(2, located.LocatedDebtorPage);

        var result = await controller.GetReceivables(default, debtorPage: 99, locateDebtorGroup: "client:0");
        var debt = Assert.IsType<InvoiceReceivablesDto>(Assert.IsType<OkObjectResult>(result.Result).Value);
        Assert.Equal(2, debt.DebtorPage);
        Assert.Null(debt.LocatedDebtorPage);
        Assert.Equal(6, debt.CounterpartyCount);
        Assert.Equal(6, debt.InvoiceCount);
        Assert.Equal(2100m, debt.TotalOutstanding);
        Assert.Equal(2100m, debt.OverdueOutstanding);
        Assert.Equal(smallestInvoice, Assert.Single(Assert.Single(debt.Debtors).Invoices).Id);
    }

    [Fact]
    public async Task GetReceivables_PagesInvoicesOnlyForTheRequestedDebtor()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db, "Клиент с несколькими счетами");
        var other = await CreateClientAsync(db, "Другой клиент");
        var date = DateTime.UtcNow.Date.AddDays(-3);
        for (var index = 1; index <= 6; index++)
            await CreateInvoicePaymentAsync(db, $"MAIN-{index}", client, date, index * 100m, PaymentStatus.Pending, PaymentType.Income);
        await CreateInvoicePaymentAsync(db, "OTHER", other, date, 700m, PaymentStatus.Pending, PaymentType.Income);

        var result = await CreateController(db, isAdmin: true, userId: null)
            .GetReceivables(default, debtorGroup: $"client:{client}", documentPage: 2);
        var debt = Assert.IsType<InvoiceReceivablesDto>(Assert.IsType<OkObjectResult>(result.Result).Value);
        Assert.Equal(2800m, debt.TotalOutstanding);
        var debtor = Assert.Single(debt.Debtors, row => row.GroupKey == $"client:{client}");
        Assert.Equal(2, debtor.DocumentPage);
        Assert.Equal(6, debtor.InvoiceCount);
        var lastInvoice = Assert.Single(debtor.Invoices);
        Assert.Equal("MAIN-1", lastInvoice.Number);
        Assert.Equal(100m, lastInvoice.OverdueOutstanding);
        Assert.Equal(1, Assert.Single(debt.Debtors, row => row.GroupKey == $"client:{other}").DocumentPage);
    }

    [Fact]
    public async Task GetReceivables_OnlyIncludesInvoicesVisibleToCurrentUser()
    {
        await using var db = await CreateContextAsync();
        var owner = await CreateUserAsync(db, "Ответственный за счёт");
        var other = await CreateUserAsync(db, "Другой ответственный");
        var client = await CreateClientAsync(db, "Клиент");
        var date = DateTime.UtcNow.Date.AddDays(-3);
        var visible = await CreateInvoicePaymentAsync(db, "OWN-DEBT", client, date, 300m, PaymentStatus.Pending, PaymentType.Income);
        var hidden = await CreateInvoicePaymentAsync(db, "HIDDEN-DEBT", client, date, 700m, PaymentStatus.Pending, PaymentType.Income);
        await AttachResponsibleAsync(db, visible, owner);
        await AttachResponsibleAsync(db, hidden, other);

        var result = await CreateController(db, isAdmin: false, userId: owner).GetReceivables(default);
        var debt = Assert.IsType<InvoiceReceivablesDto>(Assert.IsType<OkObjectResult>(result.Result).Value);
        Assert.Equal(300m, debt.TotalOutstanding);
        Assert.Equal(300m, debt.OverdueOutstanding);
        Assert.Equal(1, debt.InvoiceCount);
        var invoice = Assert.Single(Assert.Single(debt.Debtors).Invoices);
        Assert.Equal(visible, invoice.Id);
        Assert.Equal("OWN-DEBT", invoice.Number);
        Assert.Equal(300m, invoice.OutstandingAmount);
    }

    [Fact]
    public async Task GetSummary_GroupsBuckets_AndCalculatesOverdueAging()
    {
        await using var db = await CreateContextAsync();
        var clientId = await CreateClientAsync(db, "Summary Client");
        var today = DateTime.UtcNow.Date;

        var approvalId = await CreateInvoicePaymentAsync(db, "SUM-001", clientId, today.AddDays(5), 100m, PaymentStatus.Pending, PaymentType.Income);
        var approval = await db.Payments.SingleAsync(payment => payment.Id == approvalId);
        approval.InvoiceWorkflowStatus = InvoiceWorkflowStatus.OnApproval;
        await db.SaveChangesAsync();
        await CreateInvoicePaymentAsync(db, "SUM-002", clientId, today.AddDays(-1), 200m, PaymentStatus.Completed, PaymentType.Income);
        await CreateInvoicePaymentAsync(db, "SUM-003", clientId, today.AddDays(-5), 300m, PaymentStatus.Overdue, PaymentType.Income);
        await CreateInvoicePaymentAsync(db, "SUM-004", clientId, today.AddDays(-20), 400m, PaymentStatus.Overdue, PaymentType.Income);
        await CreateInvoicePaymentAsync(db, "SUM-005", clientId, today.AddDays(-45), 500m, PaymentStatus.Overdue, PaymentType.Income);
        await CreateInvoicePaymentAsync(db, "SUM-006", clientId, today.AddDays(-75), 600m, PaymentStatus.Overdue, PaymentType.Income);
        await CreateInvoicePaymentAsync(db, "SUM-007", clientId, today.AddDays(-120), 700m, PaymentStatus.Overdue, PaymentType.Income);
        await CreateInvoicePaymentAsync(db, "SUM-007-C", clientId, today.AddDays(-2), 900m, PaymentStatus.Cancelled, PaymentType.Income);
        await CreateInvoicePaymentAsync(db, "SUM-008", clientId, today.AddDays(-3), 800m, PaymentStatus.Overdue, PaymentType.Expense);

        var controller = CreateController(db, isAdmin: true, userId: null);

        var action = await controller.GetSummary(
            from: null,
            to: null,
            status: null,
            clientId: null,
            caseId: null,
            responsibleId: null,
            search: null,
            type: PaymentType.Income,
            ct: CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(action.Result);
        var summary = Assert.IsType<InvoiceSummaryDto>(ok.Value);

        Assert.Equal(7, summary.Total.Count);
        Assert.Equal(2_800m, summary.Total.Amount);
        Assert.Equal(1, summary.Pending.Count);
        Assert.Equal(100m, summary.Pending.Amount);
        Assert.Equal(1, summary.Paid.Count);
        Assert.Equal(200m, summary.Paid.Amount);
        Assert.Equal(5, summary.Overdue.Count);
        Assert.Equal(2_500m, summary.Overdue.Amount);
        Assert.Equal(6, summary.OutstandingInvoiceCount);
        var list = await controller.Get(today.AddDays(-121), today.AddDays(6), null,
            clientId, null, null, null, null, null, PaymentType.Income, "date", "desc",
            page: 2, pageSize: 5, outstandingOnly: true);
        var filtered = Assert.IsType<OkObjectResult>(list);
        Assert.Equal(summary.OutstandingInvoiceCount, GetAnonymousProperty<int>(filtered.Value, "total"));
        var last = Assert.Single(GetAnonymousProperty<List<InvoiceDto>>(filtered.Value, "items"));
        Assert.Equal("SUM-007", last.Number);
        Assert.Equal(700m, last.OutstandingAmount);
        var unbounded = await controller.Get(null, today, null, null, null, null, null, null, null,
            PaymentType.Income, null, null, outstandingOnly: true);
        Assert.IsType<BadRequestObjectResult>(unbounded);
        Assert.Equal(300m, summary.OverdueAging.Day0To10);
        Assert.Equal(400m, summary.OverdueAging.Day11To30);
        Assert.Equal(500m, summary.OverdueAging.Day31To60);
        Assert.Equal(600m, summary.OverdueAging.Day61To90);
        Assert.Equal(700m, summary.OverdueAging.Day91Plus);
        Assert.Equal(2_500m, summary.OverdueAging.Total);
        Assert.Contains(new DocumentWorkflowStatusCountDto(InvoiceWorkflowStatus.OnApproval, 1), summary.ByWorkflowStatus);
        Assert.Equal(8, summary.ByWorkflowStatus.Sum(row => row.Count));
    }

    [Fact]
    public async Task GetSummary_IncludesProcessingInvoiceOutstandingAmountInPendingBucket()
    {
        await using var db = await CreateContextAsync();
        var clientId = await CreateClientAsync(db, "Processing Summary Client");
        var today = DateTime.UtcNow.Date;

        var invoiceId = await CreateInvoicePaymentAsync(
            db,
            "SUM-PROC-001",
            clientId,
            today.AddDays(5),
            55_500m,
            PaymentStatus.Processing,
            PaymentType.Income,
            paidAmount: 42_000m);
        var expenseId = await CreateInvoicePaymentAsync(db, "SUM-PROC-002", clientId, today.AddDays(5),
            1_000m, PaymentStatus.Processing, PaymentType.Expense, paidAmount: 250m);
        var contract = new Contract { Number = "SUMMARY-SETTLEMENT", Date = today };
        db.Contracts.Add(contract);
        var contractInvoices = await db.Payments.Where(payment => payment.Id == invoiceId || payment.Id == expenseId).ToListAsync();
        foreach (var payment in contractInvoices) payment.Contract = contract;
        contractInvoices.Single(payment => payment.Id == expenseId).LastPaymentDate = today.AddDays(6);
        await db.SaveChangesAsync();

        var controller = CreateController(db, isAdmin: true, userId: null);

        var action = await controller.GetSummary(
            from: null,
            to: null,
            status: null,
            clientId: null,
            caseId: null,
            responsibleId: null,
            search: null,
            type: PaymentType.Income,
            ct: CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(action.Result);
        var summary = Assert.IsType<InvoiceSummaryDto>(ok.Value);

        Assert.Equal(1, summary.Total.Count);
        Assert.Equal(55_500m, summary.Total.Amount);
        Assert.Equal(1, summary.Pending.Count);
        Assert.Equal(13_500m, summary.Pending.Amount);
        Assert.Equal(0, summary.Paid.Count);
        Assert.Equal(0, summary.Overdue.Count);
        Assert.Null(summary.IncomeSettlement);

        var contractAction = await controller.GetSummary(null, null, null, null, contractId: contract.Id);
        var contractSummary = Assert.IsType<InvoiceSummaryDto>(Assert.IsType<OkObjectResult>(contractAction.Result).Value);
        Assert.Equal(new InvoiceSettlementSummaryDto(42_000m, 13_500m, 1, today.AddDays(5), invoiceId, "SUM-PROC-001")
        {
            LastInvoiceDate = today.AddDays(5),
            LastInvoiceId = invoiceId,
            LastInvoiceNumber = "SUM-PROC-001",
            LastPaymentInvoicePaidAmount = 42_000m,
            OutstandingInvoiceCount = 1,
        }, contractSummary.IncomeSettlement);
        Assert.Equal(new InvoiceSettlementSummaryDto(250m, 750m, 1, today.AddDays(6), expenseId, "SUM-PROC-002")
        {
            LastInvoiceDate = today.AddDays(5),
            LastInvoiceId = expenseId,
            LastInvoiceNumber = "SUM-PROC-002",
            LastPaymentInvoicePaidAmount = 250m,
            OutstandingInvoiceCount = 1,
        }, contractSummary.ExpenseSettlement);

        var sameDateId = await CreateInvoicePaymentAsync(db, "SUM-PROC-003", clientId, today.AddDays(5),
            100m, PaymentStatus.Completed, PaymentType.Income);
        var unpaidId = await CreateInvoicePaymentAsync(db, "SUM-PROC-UNPAID", clientId, today.AddDays(8),
            200m, PaymentStatus.Pending, PaymentType.Income);
        var cancelledId = await CreateInvoicePaymentAsync(db, "SUM-PROC-CANCELLED", clientId, today.AddDays(10),
            100m, PaymentStatus.Completed, PaymentType.Income);
        var additionalInvoices = await db.Payments
            .Where(payment => payment.Id == sameDateId || payment.Id == unpaidId || payment.Id == cancelledId).ToListAsync();
        foreach (var payment in additionalInvoices) payment.ContractId = contract.Id;
        additionalInvoices.Single(payment => payment.Id == cancelledId).InvoiceWorkflowStatus = InvoiceWorkflowStatus.Cancelled;
        await db.SaveChangesAsync();

        var updatedAction = await controller.GetSummary(null, null, null, null, contractId: contract.Id);
        var updated = Assert.IsType<InvoiceSummaryDto>(Assert.IsType<OkObjectResult>(updatedAction.Result).Value);
        Assert.Equal(new InvoiceSettlementSummaryDto(42_100m, 13_700m, 3, today.AddDays(5), sameDateId, "SUM-PROC-003")
        {
            LastInvoiceDate = today.AddDays(8),
            LastInvoiceId = unpaidId,
            LastInvoiceNumber = "SUM-PROC-UNPAID",
            LastPaymentInvoicePaidAmount = 100m,
            OutstandingInvoiceCount = 2,
        }, updated.IncomeSettlement);
    }

    [Fact]
    public async Task GetSummary_DoesNotRestoreDebtOfCancelledInstallments()
    {
        await using var db = await CreateContextAsync();
        var clientId = await CreateClientAsync(db, "Installment Summary Client");
        var date = DateTime.UtcNow.Date.AddDays(1);
        var id = await CreateInvoicePaymentAsync(db, "SUM-INSTALLMENT", clientId, date, 1000m,
            PaymentStatus.Processing, PaymentType.Income, paidAmount: 600m);
        var invoice = await db.Payments.SingleAsync(payment => payment.Id == id);
        var contract = new Contract { Number = "SUMMARY-INSTALLMENT", Date = date };
        invoice.Contract = contract;
        db.Payments.AddRange(
            new Payment
            {
                InvoiceId = invoice.InvoiceId,
                ClientId = clientId,
                Date = date,
                Type = PaymentType.Income,
                DocumentKind = DocumentKind.Payment,
                Amount = 600m,
                PaidAmount = 600m,
                Status = PaymentStatus.Completed,
                SystemNotes = InvoiceManagedPaymentRules.InstallmentPaymentMarker,
            },
            new Payment
            {
                InvoiceId = invoice.InvoiceId,
                ClientId = clientId,
                Date = date.AddMonths(1),
                Type = PaymentType.Income,
                DocumentKind = DocumentKind.Payment,
                Amount = 400m,
                Status = PaymentStatus.Cancelled,
                SystemNotes = InvoiceManagedPaymentRules.InstallmentPaymentMarker,
            });
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        var result = await CreateController(db, isAdmin: true, userId: null).GetSummary(null, null, null, clientId,
            type: PaymentType.Income, ct: CancellationToken.None);
        var summary = Assert.IsType<InvoiceSummaryDto>(Assert.IsType<OkObjectResult>(result.Result).Value);
        Assert.Equal(1, summary.Total.Count);
        Assert.Equal(0m, summary.Pending.Amount);
        Assert.Equal(0, summary.Pending.Count);
        Assert.Equal(0m, summary.Overdue.Amount);
        Assert.Equal(0, summary.OutstandingInvoiceCount);

        var directId = await CreateInvoicePaymentAsync(db, "SUM-DIRECT-CLOSURE", clientId, date, 300m,
            PaymentStatus.Processing, PaymentType.Income, paidAmount: 200m);
        var direct = await db.Payments.SingleAsync(payment => payment.Id == directId);
        direct.ContractId = contract.Id;
        db.Payments.Add(new Payment
        {
            InvoiceId = direct.InvoiceId,
            ClientId = clientId,
            ContractId = contract.Id,
            Date = date,
            Type = PaymentType.Income,
            DocumentKind = DocumentKind.Payment,
            Amount = 100m,
            Status = PaymentStatus.Cancelled,
            SystemNotes = InvoiceManagedPaymentRules.DirectInvoiceRemainderMarker,
        });

        var dueId = await CreateInvoicePaymentAsync(db, "SUM-ACTUAL-DEBT", clientId, date.AddDays(-1), 100m,
            PaymentStatus.Pending, PaymentType.Income);
        var due = await db.Payments.SingleAsync(payment => payment.Id == dueId);
        due.ContractId = contract.Id;
        await db.SaveChangesAsync();

        var contractResult = await CreateController(db, isAdmin: true, userId: null).GetSummary(
            null, null, null, null, contractId: contract.Id);
        var contractSummary = Assert.IsType<InvoiceSummaryDto>(Assert.IsType<OkObjectResult>(contractResult.Result).Value);
        Assert.NotNull(contractSummary.IncomeSettlement);
        Assert.Equal(800m, contractSummary.IncomeSettlement.Paid);
        Assert.Equal(500m, contractSummary.IncomeSettlement.CancelledOutstanding);
        Assert.Equal(100m, contractSummary.IncomeSettlement.Outstanding);
        Assert.Equal(1, contractSummary.IncomeSettlement.OutstandingInvoiceCount);

        var list = await CreateController(db, isAdmin: true, userId: null).Get(
            from: null, to: null, status: null, clientId: null, clientIds: null, contractId: contract.Id,
            caseId: null, responsibleId: null, search: null, type: PaymentType.Income,
            sortBy: "date", sortDir: "desc", pageSize: 1, outstandingOnly: true);
        var listResult = Assert.IsType<OkObjectResult>(list);
        Assert.Equal(1, GetAnonymousProperty<int>(listResult.Value, "total"));
        var remaining = Assert.Single(GetAnonymousProperty<List<InvoiceDto>>(listResult.Value, "items"));
        Assert.Equal("SUM-ACTUAL-DEBT", remaining.Number);
        Assert.Equal(100m, remaining.OutstandingAmount);

        var closed = await CreateController(db, isAdmin: true, userId: null).Get(
            from: null, to: null, status: null, clientId: null, clientIds: null, contractId: contract.Id,
            caseId: null, responsibleId: null, search: "SUM-DIRECT-CLOSURE", type: PaymentType.Income,
            sortBy: "date", sortDir: "desc", pageSize: 1, closedRemainderOnly: true);
        var closedResult = Assert.IsType<OkObjectResult>(closed);
        Assert.Equal(1, GetAnonymousProperty<int>(closedResult.Value, "total"));
        var closedInvoice = Assert.Single(GetAnonymousProperty<List<InvoiceDto>>(closedResult.Value, "items"));
        Assert.Equal(directId, closedInvoice.Id);
        Assert.Equal(100m, closedInvoice.ClosedRemainderAmount);

        var allInvoices = await CreateController(db, isAdmin: true, userId: null).Get(
            from: null, to: null, status: null, clientId: null, clientIds: null, contractId: contract.Id,
            caseId: null, responsibleId: null, search: null, type: PaymentType.Income,
            sortBy: "date", sortDir: "desc");
        var allItems = GetAnonymousProperty<List<InvoiceDto>>(Assert.IsType<OkObjectResult>(allInvoices).Value, "items");
        var closedInGeneralList = Assert.Single(allItems, item => item.Id == directId);
        Assert.Equal(200m, closedInGeneralList.PaidAmount);
        Assert.Equal(0m, closedInGeneralList.OutstandingAmount);
        Assert.Equal(100m, closedInGeneralList.ClosedRemainderAmount);
        Assert.Null(Assert.Single(allItems, item => item.Id == dueId).ClosedRemainderAmount);
    }

    [Fact]
    public async Task GetSummary_UsesOutstandingAmountForOverdueAging()
    {
        await using var db = await CreateContextAsync();
        var clientId = await CreateClientAsync(db, "Overdue Outstanding Summary Client");
        var today = DateTime.UtcNow.Date;

        await CreateInvoicePaymentAsync(
            db,
            "SUM-OVD-001",
            clientId,
            today.AddDays(-20),
            500m,
            PaymentStatus.Overdue,
            PaymentType.Income,
            paidAmount: 200m);

        var controller = CreateController(db, isAdmin: true, userId: null);

        var action = await controller.GetSummary(
            from: null,
            to: null,
            status: null,
            clientId: null,
            caseId: null,
            responsibleId: null,
            search: null,
            type: PaymentType.Income,
            ct: CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(action.Result);
        var summary = Assert.IsType<InvoiceSummaryDto>(ok.Value);

        Assert.Equal(1, summary.Total.Count);
        Assert.Equal(500m, summary.Total.Amount);
        Assert.Equal(1, summary.Overdue.Count);
        Assert.Equal(300m, summary.Overdue.Amount);
        Assert.Equal(0m, summary.OverdueAging.Day0To10);
        Assert.Equal(300m, summary.OverdueAging.Day11To30);
        Assert.Equal(300m, summary.OverdueAging.Total);
    }

    [Fact]
    public async Task GetSummary_UsesProfileTimeZoneForOverdueAging()
    {
        await using var db = await CreateContextAsync();
        var clientId = await CreateClientAsync(db, "Timezone Aging Client");
        var userId = await CreateUserAsync(db, "Timezone Aging Admin", roleName: "admin");
        var selectedZone = ResolveTimeZoneWithDifferentLocalDate();

        db.UserSettings.Add(new UserSetting
        {
            UserId = userId,
            Key = CalendarTimeZoneHelper.UserTimeZoneSettingKey,
            Value = selectedZone.TimeZoneId,
        });

        var dueDate = selectedZone.ProfileToday > selectedZone.UtcToday
            ? selectedZone.ProfileToday.AddDays(-11)
            : selectedZone.ProfileToday.AddDays(-10);

        await CreateInvoicePaymentAsync(
            db,
            "SUM-TZ-001",
            clientId,
            dueDate,
            900m,
            PaymentStatus.Overdue,
            PaymentType.Income);

        var controller = CreateController(db, isAdmin: true, userId: userId);

        var action = await controller.GetSummary(
            from: null,
            to: null,
            status: null,
            clientId: null,
            caseId: null,
            responsibleId: null,
            search: null,
            type: PaymentType.Income,
            ct: CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(action.Result);
        var summary = Assert.IsType<InvoiceSummaryDto>(ok.Value);

        Assert.Equal(1, summary.Overdue.Count);
        Assert.Equal(900m, summary.Overdue.Amount);
        Assert.Equal(selectedZone.ProfileToday < selectedZone.UtcToday ? 900m : 0m, summary.OverdueAging.Day0To10);
        Assert.Equal(selectedZone.ProfileToday > selectedZone.UtcToday ? 900m : 0m, summary.OverdueAging.Day11To30);
        Assert.Equal(900m, summary.OverdueAging.Total);
    }

    [Fact]
    public async Task GetSummary_WhenFilteringAllStatuses_ExcludesCancelledInvoicesFromTotal()
    {
        await using var db = await CreateContextAsync();
        var clientId = await CreateClientAsync(db, "Cancelled Summary Client");
        var today = DateTime.UtcNow.Date;

        await CreateInvoicePaymentAsync(db, "SUM-CAN-001", clientId, today.AddDays(5), 100m, PaymentStatus.Pending, PaymentType.Income);
        await CreateInvoicePaymentAsync(db, "SUM-CAN-002", clientId, today.AddDays(-1), 200m, PaymentStatus.Completed, PaymentType.Income);
        await CreateInvoicePaymentAsync(db, "SUM-CAN-003", clientId, today.AddDays(-2), 300m, PaymentStatus.Cancelled, PaymentType.Income);

        var controller = CreateController(db, isAdmin: true, userId: null);

        var action = await controller.GetSummary(
            from: null,
            to: null,
            status: null,
            clientId: null,
            caseId: null,
            responsibleId: null,
            search: null,
            type: PaymentType.Income,
            ct: CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(action.Result);
        var summary = Assert.IsType<InvoiceSummaryDto>(ok.Value);

        Assert.Equal(2, summary.Total.Count);
        Assert.Equal(300m, summary.Total.Amount);
        Assert.Equal(1, summary.Pending.Count);
        Assert.Equal(100m, summary.Pending.Amount);
        Assert.Equal(1, summary.Paid.Count);
        Assert.Equal(200m, summary.Paid.Amount);
    }

    [Theory]
    [InlineData(PaymentType.Income)]
    [InlineData(PaymentType.Expense)]
    public async Task AccountingOverviewAndRegistryExcludeWorkflowCancelledDebt(PaymentType type)
    {
        await using var db = await CreateContextAsync();
        var today = new DateTime(2026, 11, 13);
        var clock = new FixedReceivablesClock(new DateTimeOffset(2026, 11, 13, 12, 0, 0, TimeSpan.Zero));
        var date = today.AddDays(-2);
        var clientId = await CreateClientAsync(db, "Контрагент");
        var open = await CreateInvoicePaymentAsync(db, "OPEN-DEBT", clientId, date, 100m, PaymentStatus.Overdue, type);
        var cancelled = await CreateInvoicePaymentAsync(db, "CANCELLED-DEBT", clientId, date, 600m, PaymentStatus.Overdue, type, paidAmount: 200m);
        var historical = await db.Payments.SingleAsync(item => item.Id == cancelled);
        historical.InvoiceWorkflowStatus = InvoiceWorkflowStatus.Cancelled;
        if (type == PaymentType.Expense)
        {
            db.Payments.Add(new Payment
            {
                InvoiceId = historical.InvoiceId, ClientId = clientId, Date = date, PlannedDate = date,
                Amount = 600m, PaidAmount = 200m, PaidDate = date, Type = type, Status = PaymentStatus.Overdue,
                DocumentKind = DocumentKind.Payment, SystemNotes = InvoiceManagedPaymentRules.InstallmentPaymentMarker,
            });
        }
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        var invoices = CreateController(db, isAdmin: true, userId: null, timeProvider: clock);
        var response = await invoices.GetSummary(date, date, null, clientId, type: type);
        var summary = Assert.IsType<InvoiceSummaryDto>(Assert.IsType<OkObjectResult>(response.Result).Value);
        Assert.Equal(1, summary.Total.Count);
        Assert.Equal(100m, summary.Total.Amount);
        Assert.Equal(100m, summary.Pending.Amount + summary.Overdue.Amount);
        Assert.Equal(100m, summary.OverdueOutstanding);
        Assert.Equal(100m, summary.OverdueAging.Total);
        Assert.Equal(1, summary.OutstandingInvoiceCount);
        Assert.Contains(summary.ByWorkflowStatus!, row => row.Status == InvoiceWorkflowStatus.Cancelled && row.Count == 1);

        var debt = Assert.IsType<OkObjectResult>(await invoices.Get(date, date, null, clientId, null, null, null, null, null,
            type, "date", "asc", page: 2, pageSize: 1, outstandingOnly: true));
        Assert.Equal(1, GetAnonymousProperty<int>(debt.Value, "total"));
        Assert.Equal(1, GetAnonymousProperty<int>(debt.Value, "page"));
        Assert.Equal(open, Assert.Single(GetAnonymousProperty<List<InvoiceDto>>(debt.Value, "items")).Id);

        var accounts = new AccountsController(db) { ControllerContext = invoices.ControllerContext };
        var registryResponse = await accounts.GetRegistry(date, date, "cancelled", null, type, null, null, clientId: clientId);
        var registry = Assert.IsType<AccountsPageResponse>(Assert.IsType<OkObjectResult>(registryResponse.Result).Value);
        var row = Assert.Single(registry.Items);
        Assert.Equal("CANCELLED-DEBT", row.AccountNumber);
        Assert.Equal("cancelled", row.Status);
        Assert.Equal(0m, row.Invoice!.OutstandingAmount);
        Assert.Equal(200m, row.Invoice.PaidAmount);
        Assert.False(row.IsOverdue);
        Assert.Equal(0m, registry.Summary.Pending.Amount);
        Assert.Equal(0m, registry.Summary.Overdue.Amount);
        Assert.Equal(600m, registry.Summary.Cancelled.Amount);
        if (type == PaymentType.Expense)
        {
            var payablesResponse = await accounts.GetPayablesDashboard(null, null, null, clientId: clientId);
            var payables = Assert.IsType<PayablesDashboardDto>(Assert.IsType<OkObjectResult>(payablesResponse.Result).Value);
            Assert.Equal(100m, payables.TotalOutstanding);
        }
    }

    [Fact]
    public async Task GetSummary_WhenFilteringCancelled_IncludesCancelledInvoicesInTotal()
    {
        await using var db = await CreateContextAsync();
        var clientId = await CreateClientAsync(db, "Cancelled Only Client");
        var today = DateTime.UtcNow.Date;

        await CreateInvoicePaymentAsync(db, "SUM-CAN-101", clientId, today.AddDays(5), 100m, PaymentStatus.Pending, PaymentType.Income);
        await CreateInvoicePaymentAsync(db, "SUM-CAN-102", clientId, today.AddDays(-2), 300m, PaymentStatus.Cancelled, PaymentType.Income);

        var controller = CreateController(db, isAdmin: true, userId: null);

        var action = await controller.GetSummary(
            from: null,
            to: null,
            status: PaymentStatus.Cancelled,
            clientId: null,
            caseId: null,
            responsibleId: null,
            search: null,
            type: PaymentType.Income,
            ct: CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(action.Result);
        var summary = Assert.IsType<InvoiceSummaryDto>(ok.Value);

        Assert.Equal(1, summary.Total.Count);
        Assert.Equal(300m, summary.Total.Amount);
        Assert.Equal(0, summary.Pending.Count);
        Assert.Equal(0m, summary.Pending.Amount);
        Assert.Equal(0, summary.Paid.Count);
        Assert.Equal(0m, summary.Paid.Amount);
        Assert.Equal(0, summary.Overdue.Count);
        Assert.Equal(0m, summary.Overdue.Amount);
    }

    [Fact]
    public async Task GetById_ReturnsEnrichedInvoiceGraph()
    {
        await using var db = await CreateContextAsync();
        await ConfigureInvoiceRulesAsync(db, maxClientCases: 2, maxActs: 2);

        var actorUserId = await CreateUserAsync(db, "Coverage Admin", roleName: "admin");
        var clientId = await CreateClientAsync(db, "Coverage Client");
        var contractId = await CreateContractAsync(db, clientId, "COV-CTR-1");
        var clientCaseId = await CreateClientCaseAsync(db, clientId, "Coverage Case");
        var actId = await CreateActAsync(db, clientId, "COV-ACT-1");
        var responsibleId = await CreateUserAsync(db, "Coverage Responsible");
        var serviceId = await CreateServiceAsync(db, "Coverage Service");

        var controller = CreateController(db, isAdmin: true, userId: actorUserId);
        var createAction = await controller.Create(new UpsertInvoiceRequest
        {
            Number = "COV-INV-1",
            Date = new DateTime(2026, 4, 18),
            DueDate = new DateTime(2026, 4, 25),
            Amount = 9_000m,
            Type = PaymentType.Income,
            Status = PaymentStatus.Pending,
            ClientId = clientId,
            ContractId = contractId,
            ClientCaseId = clientCaseId,
            ClientCaseIds = [clientCaseId],
            ActId = actId,
            ActIds = [actId],
            ResponsibleIds = [responsibleId],
            ServiceId = serviceId,
            Description = "Coverage invoice",
            LineItems =
            [
                new InvoiceLineItemRequest
                {
                    ServiceId = serviceId,
                    Name = "Coverage line item",
                    Quantity = 1m,
                    Unit = "service",
                    Price = 9_000m,
                },
            ],
        }, CancellationToken.None);

        var created = Assert.IsType<CreatedResult>(createAction.Result);
        var createdDto = Assert.IsType<InvoiceDto>(created.Value);

        var getAction = await controller.GetById(createdDto.Id, CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(getAction.Result);
        var dto = Assert.IsType<InvoiceDto>(ok.Value);

        Assert.Equal("COV-INV-1", dto.Number);
        Assert.Equal(clientId, dto.ClientId);
        Assert.Equal("Coverage Client", dto.ClientName);
        Assert.Equal(contractId, dto.ContractId);
        Assert.Equal(clientCaseId, dto.ClientCaseId);
        Assert.Equal("Coverage Case", dto.ClientCaseTitle);
        Assert.Equal([clientCaseId], dto.ClientCaseIds);
        Assert.Single(dto.ClientCases);
        Assert.Equal(clientCaseId, dto.ClientCases[0].Id);
        Assert.Equal(actId, dto.ActId);
        Assert.Equal("COV-ACT-1", dto.ActNumber);
        Assert.Equal([actId], dto.ActIds);
        Assert.Single(dto.Acts);
        Assert.Equal(actId, dto.Acts[0].Id);
        Assert.Single(dto.Responsibles);
        Assert.Equal(responsibleId, dto.Responsibles[0].Id);
        Assert.Single(dto.LineItems);
        Assert.Equal(serviceId, dto.LineItems[0].ServiceId);
        Assert.Equal("Coverage line item", dto.LineItems[0].Name);
        Assert.Equal(serviceId, dto.ServiceId);
        Assert.Equal("Coverage Service", dto.ServiceName);
    }

    [Fact]
    public async Task Create_AllowsExpenseInvoiceWithoutExpenseCounterparty()
    {
        await using var db = await CreateContextAsync();
        var supplierId = await CreateClientAsync(db, "External Supplier");

        var controller = CreateController(db, isAdmin: true, userId: null);
        var createAction = await controller.Create(new UpsertInvoiceRequest
        {
            Number = "EXP-NO-CLIENT-1",
            Date = new DateTime(2026, 5, 5),
            DueDate = new DateTime(2026, 5, 20),
            Amount = 12_500m,
            Type = PaymentType.Expense,
            Status = PaymentStatus.Pending,
            ClientId = supplierId,
            Description = "Expense invoice without client attribution",
        }, CancellationToken.None);

        var created = Assert.IsType<CreatedResult>(createAction.Result);
        var dto = Assert.IsType<InvoiceDto>(created.Value);

        Assert.Equal(PaymentType.Expense, dto.Type);
        Assert.Equal(supplierId, dto.ClientId);
        Assert.Null(dto.ExpenseClientId);
        Assert.Null(dto.ExpenseLegalEntityId);
        Assert.Null(dto.ClientCaseId);

        var payment = await db.Payments.AsNoTracking().SingleAsync(item => item.Id == dto.Id);
        Assert.Equal(PaymentType.Expense, payment.Type);
        Assert.Equal(supplierId, payment.ClientId);
        Assert.Null(payment.ExpenseClientId);
        Assert.Null(payment.ExpenseLegalEntityId);
    }

    [Fact]
    public async Task NumberingSettings_RoundTrip_AndNextNumber_UsesFirstFreeStrategy()
    {
        await using var db = await CreateContextAsync();
        var userId = await CreateUserAsync(db, "Numbering User");
        var clientId = await CreateClientAsync(db, "Numbering Client");

        await CreateInvoicePaymentAsync(db, "5", clientId, new DateTime(2026, 4, 1), 1_000m, PaymentStatus.Pending, PaymentType.Income);
        await CreateInvoicePaymentAsync(db, "7", clientId, new DateTime(2026, 4, 2), 1_000m, PaymentStatus.Pending, PaymentType.Income);
        db.Invoices.Add(new Invoice
        {
            Number = "6",
            Date = new DateTime(2026, 4, 3),
        });
        await db.SaveChangesAsync();

        var controller = CreateController(db, isAdmin: false, userId: userId);

        var initialGetAction = await controller.GetNumberingSettings(CancellationToken.None);
        var initialOk = Assert.IsType<OkObjectResult>(initialGetAction.Result);
        Assert.Equal(1, GetAnonymousProperty<int>(initialOk.Value, "startNumber"));
        Assert.Equal("max-plus-one", GetAnonymousProperty<string>(initialOk.Value, "allocationStrategy"));

        var saveAction = await controller.UpsertNumberingSettings(new InvoiceNumberingSettingsRequest
        {
            StartNumber = 5,
            AllocationStrategy = "first-free",
        }, CancellationToken.None);

        var saveOk = Assert.IsType<OkObjectResult>(saveAction.Result);
        Assert.Equal(5, GetAnonymousProperty<int>(saveOk.Value, "startNumber"));
        Assert.Equal("first-free", GetAnonymousProperty<string>(saveOk.Value, "allocationStrategy"));

        var getAction = await controller.GetNumberingSettings(CancellationToken.None);
        var ok = Assert.IsType<OkObjectResult>(getAction.Result);
        Assert.Equal(5, GetAnonymousProperty<int>(ok.Value, "startNumber"));
        Assert.Equal("first-free", GetAnonymousProperty<string>(ok.Value, "allocationStrategy"));

        var nextAction = await controller.GetNextNumber(new DateTime(2026, 4, 10), CancellationToken.None);
        var nextOk = Assert.IsType<OkObjectResult>(nextAction.Result);
        Assert.Equal("6", GetAnonymousProperty<string>(nextOk.Value, "nextNumber"));
        Assert.Equal(5, GetAnonymousProperty<int>(nextOk.Value, "startNumber"));
        Assert.Equal("first-free", GetAnonymousProperty<string>(nextOk.Value, "allocationStrategy"));

        var january = Assert.IsType<OkObjectResult>((await controller.GetNextNumber(new DateTime(2027, 1, 1), default)).Result);
        Assert.Equal("5", GetAnonymousProperty<string>(january.Value, "nextNumber"));
    }

    [Fact]
    public async Task GetNextNumber_UsesProfileTimeZoneWhenDateIsNotProvided()
    {
        await using var db = await CreateContextAsync();
        var userId = await CreateUserAsync(db, "Numbering Timezone User");
        var selectedZone = ResolveTimeZoneWithDifferentLocalDate();

        db.UserSettings.Add(new UserSetting
        {
            UserId = userId,
            Key = CalendarTimeZoneHelper.UserTimeZoneSettingKey,
            Value = selectedZone.TimeZoneId,
            CreatedAt = DateTime.UtcNow,
            UpdatedAt = DateTime.UtcNow,
        });
        await db.SaveChangesAsync();

        var controller = CreateController(db, isAdmin: false, userId: userId);

        var nextAction = await controller.GetNextNumber(date: null, ct: CancellationToken.None);

        var nextOk = Assert.IsType<OkObjectResult>(nextAction.Result);
        Assert.Equal(selectedZone.ProfileToday.Year, GetAnonymousProperty<int>(nextOk.Value, "year"));
        Assert.Equal("1", GetAnonymousProperty<string>(nextOk.Value, "nextNumber"));
    }

    [Fact]
    public async Task GetNumberingSettings_FallsBackForInvalidValues_AndUpdatesExistingUserSettings()
    {
        await using var db = await CreateContextAsync();
        var userId = await CreateUserAsync(db, "Numbering Fallback User");
        db.UserSettings.AddRange(
            new UserSetting
            {
                UserId = userId,
                Key = "invoices.numbering.startNumber",
                Value = "0",
                CreatedAt = DateTime.UtcNow,
                UpdatedAt = DateTime.UtcNow,
            },
            new UserSetting
            {
                UserId = userId,
                Key = "invoices.numbering.strategy",
                Value = "unsupported",
                CreatedAt = DateTime.UtcNow,
                UpdatedAt = DateTime.UtcNow,
            });
        await db.SaveChangesAsync();

        var controller = CreateController(db, isAdmin: false, userId: userId);

        var getAction = await controller.GetNumberingSettings(CancellationToken.None);

        var initialOk = Assert.IsType<OkObjectResult>(getAction.Result);
        Assert.Equal(1, GetAnonymousProperty<int>(initialOk.Value, "startNumber"));
        Assert.Equal("max-plus-one", GetAnonymousProperty<string>(initialOk.Value, "allocationStrategy"));

        var firstSave = await controller.UpsertNumberingSettings(new InvoiceNumberingSettingsRequest
        {
            StartNumber = 9,
            AllocationStrategy = "first-free",
        }, CancellationToken.None);
        Assert.IsType<OkObjectResult>(firstSave.Result);

        var secondSave = await controller.UpsertNumberingSettings(new InvoiceNumberingSettingsRequest
        {
            StartNumber = 12,
            AllocationStrategy = "max-plus-one",
        }, CancellationToken.None);

        var savedOk = Assert.IsType<OkObjectResult>(secondSave.Result);
        Assert.Equal(12, GetAnonymousProperty<int>(savedOk.Value, "startNumber"));
        Assert.Equal("max-plus-one", GetAnonymousProperty<string>(savedOk.Value, "allocationStrategy"));

        var storedSettings = await db.UserSettings.AsNoTracking()
            .Where(item => item.UserId == userId)
            .OrderBy(item => item.Key)
            .ToListAsync();
        Assert.Equal(2, storedSettings.Count);
        Assert.Equal("12", storedSettings.Single(item => item.Key == "invoices.numbering.startNumber").Value);
        Assert.Equal("max-plus-one", storedSettings.Single(item => item.Key == "invoices.numbering.strategy").Value);
    }

    [Fact]
    public async Task UpsertRulesSettings_RequiresAdmin_AndPersistsValues()
    {
        await using var db = await CreateContextAsync();
        var nonAdminUserId = await CreateUserAsync(db, "Non Admin");
        var adminUserId = await CreateUserAsync(db, "Real Admin", roleName: "admin");

        var nonAdminController = CreateController(db, isAdmin: false, userId: nonAdminUserId);
        var forbidden = await nonAdminController.UpsertRulesSettings(new InvoiceRulesSettingsRequest
        {
            MaxClientCasesPerInvoice = 2,
            MaxActsPerInvoice = 3,
        }, CancellationToken.None);
        Assert.IsType<ForbidResult>(forbidden.Result);

        var adminController = CreateController(db, isAdmin: true, userId: adminUserId);
        var updateAction = await adminController.UpsertRulesSettings(new InvoiceRulesSettingsRequest
        {
            MaxClientCasesPerInvoice = 2,
            MaxActsPerInvoice = 3,
        }, CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(updateAction.Result);
        var dto = Assert.IsType<InvoiceRulesSettingsDto>(ok.Value);
        Assert.Equal(2, dto.MaxClientCasesPerInvoice);
        Assert.Equal(3, dto.MaxActsPerInvoice);

        var getAction = await adminController.GetRulesSettings(CancellationToken.None);
        var getOk = Assert.IsType<OkObjectResult>(getAction.Result);
        var stored = Assert.IsType<InvoiceRulesSettingsDto>(getOk.Value);
        Assert.Equal(2, stored.MaxClientCasesPerInvoice);
        Assert.Equal(3, stored.MaxActsPerInvoice);
    }

    [Fact]
    public async Task CleanupCounterpartyNames_ClearsInvoiceValues_AndRemovesRetiredRequirement()
    {
        await using var db = await CreateContextAsync();
        var clientId = await CreateClientAsync(db, "Cleanup Client");

        var invoicePaymentId = await CreateInvoicePaymentAsync(
            db,
            "CLN-INV-1",
            clientId,
            new DateTime(2026, 4, 12),
            2_500m,
            PaymentStatus.Pending,
            PaymentType.Income,
            counterpartyName: "Legacy invoice counterparty");

        var standalonePayment = new Payment
        {
            Amount = 1_500m,
            CounterpartyName = "Standalone counterparty",
            Date = new DateTime(2026, 4, 12),
            PlannedDate = new DateTime(2026, 4, 12),
            Description = "Standalone payment",
            DocumentKind = DocumentKind.Payment,
            Status = PaymentStatus.Pending,
            Type = PaymentType.Income,
            ClientId = clientId,
        };
        db.Payments.Add(standalonePayment);

        db.FormFieldRequirements.AddRange(
            new FormFieldRequirement
            {
                Section = "contract-invoices",
                FieldKey = "CounterpartyName",
                IsRequired = true,
                CreatedAt = DateTime.UtcNow,
                UpdatedAt = DateTime.UtcNow,
            },
            new FormFieldRequirement
            {
                Section = "contract-invoices",
                FieldKey = "Description",
                IsRequired = true,
                CreatedAt = DateTime.UtcNow,
                UpdatedAt = DateTime.UtcNow,
            });
        await db.SaveChangesAsync();

        var controller = CreateController(db, isAdmin: true, userId: null);

        var action = await controller.CleanupCounterpartyNames(CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(action.Result);
        Assert.Equal(1, GetAnonymousProperty<int>(ok.Value, "cleared"));
        Assert.Equal(1, GetAnonymousProperty<int>(ok.Value, "removedRequirements"));

        db.ChangeTracker.Clear();

        var invoicePayment = await db.Payments.AsNoTracking().SingleAsync(item => item.Id == invoicePaymentId);
        var standaloneStored = await db.Payments.AsNoTracking().SingleAsync(item => item.Id == standalonePayment.Id);
        Assert.Null(invoicePayment.CounterpartyName);
        Assert.Equal("Standalone counterparty", standaloneStored.CounterpartyName);

        var remainingRequirementKeys = await db.FormFieldRequirements.AsNoTracking()
            .OrderBy(item => item.FieldKey)
            .Select(item => item.FieldKey)
            .ToListAsync();
        Assert.Equal(["Description"], remainingRequirementKeys);
    }

    [Fact]
    public async Task MigrateLegacyInvoiceLinks_CreatesInvoiceEntity_AndSyncsCaseLinks()
    {
        await using var db = await CreateContextAsync();
        var clientId = await CreateClientAsync(db, "Migration Client");
        var clientCaseId = await CreateClientCaseAsync(db, clientId, "Migration Case");

        var invoiceDocument = new Payment
        {
            Account = "LEG-55",
            AccountDate = new DateTime(2026, 3, 12),
            Amount = 12_000m,
            ClientId = clientId,
            ClientCaseId = clientCaseId,
            Date = new DateTime(2026, 3, 20),
            PlannedDate = new DateTime(2026, 3, 20),
            Description = "Legacy invoice document",
            DocumentKind = DocumentKind.Invoice,
            Status = PaymentStatus.Pending,
            Type = PaymentType.Income,
        };

        var siblingPayment = new Payment
        {
            Account = "LEG-55",
            AccountDate = new DateTime(2026, 3, 12),
            Amount = 6_000m,
            ClientId = clientId,
            ClientCaseId = clientCaseId,
            Date = new DateTime(2026, 4, 20),
            PlannedDate = new DateTime(2026, 4, 20),
            Description = "Legacy sibling payment",
            DocumentKind = DocumentKind.Payment,
            Status = PaymentStatus.Pending,
            Type = PaymentType.Income,
        };

        db.Payments.AddRange(invoiceDocument, siblingPayment);
        await db.SaveChangesAsync();

        var controller = CreateController(db, isAdmin: true, userId: null);

        var action = await controller.MigrateLegacyInvoiceLinks(CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(action.Result);
        var summary = Assert.IsType<InvoiceLegacyMigrationSummaryDto>(ok.Value);
        Assert.Equal(2, summary.ScannedPayments);
        Assert.Equal(1, summary.InvoicePayments);
        Assert.Equal(1, summary.CreatedInvoices);
        Assert.Equal(2, summary.LinkedPayments);
        Assert.Equal(1, summary.DistinctLegacyInvoiceKeys);
        Assert.Equal(1, summary.RepresentativePaymentsUpdated);

        db.ChangeTracker.Clear();

        var invoices = await db.Invoices.AsNoTracking().ToListAsync();
        var invoice = Assert.Single(invoices);
        Assert.Equal("LEG-55", invoice.Number);
        Assert.Equal(new DateTime(2026, 3, 12), invoice.Date);

        var migratedPayments = await db.Payments.AsNoTracking()
            .Where(item => item.Id == invoiceDocument.Id || item.Id == siblingPayment.Id)
            .OrderBy(item => item.Id)
            .ToListAsync();
        Assert.All(migratedPayments, payment =>
        {
            Assert.Equal(invoice.Id, payment.InvoiceId);
            Assert.Equal("LEG-55", payment.Account);
            Assert.Equal(new DateTime(2026, 3, 12), payment.AccountDate);
            Assert.Equal("LEG-55", payment.LegacyAccountNumber);
            Assert.Equal(new DateTime(2026, 3, 12), payment.LegacyAccountDate);
            Assert.Equal(clientId, payment.ClientId);
            Assert.Equal(clientCaseId, payment.ClientCaseId);
        });

        var caseLinks = await db.InvoiceClientCases.AsNoTracking()
            .Where(item => item.PaymentId == invoiceDocument.Id)
            .Select(item => item.ClientCaseId)
            .ToListAsync();
        Assert.Equal([clientCaseId], caseLinks);
    }

    [Fact]
    public async Task ChangeResponsible_AndBulkDelete_ReturnValidationErrors_ForBadInput()
    {
        await using var db = await CreateContextAsync();
        var controller = CreateController(db, isAdmin: true, userId: null);

        var emptySelection = await controller.ChangeResponsible(new BulkAssignResponsibleRequest
        {
            Ids = [],
            ResponsibleUserId = 999,
        }, CancellationToken.None);
        Assert.IsType<BadRequestObjectResult>(emptySelection);

        var unknownResponsible = await controller.ChangeResponsible(new BulkAssignResponsibleRequest
        {
            Ids = [1],
            ResponsibleUserId = 999,
        }, CancellationToken.None);
        Assert.IsType<BadRequestObjectResult>(unknownResponsible);

        var bulkDeleteAction = await controller.BulkDelete(new BulkIdsRequest
        {
            Ids = [],
        }, CancellationToken.None);
        Assert.IsType<BadRequestObjectResult>(bulkDeleteAction);
    }

    [Fact]
    public async Task Get_AndGetSummary_ReturnUnauthorized_ForAnonymousUser()
    {
        await using var db = await CreateContextAsync();
        var controller = CreateController(db, isAdmin: false, userId: null);

        var listAction = await controller.Get(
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
        Assert.IsType<UnauthorizedResult>(listAction);

        var summaryAction = await controller.GetSummary(
            from: null,
            to: null,
            status: null,
            clientId: null,
            caseId: null,
            responsibleId: null,
            search: null,
            type: null,
            ct: CancellationToken.None);
        Assert.IsType<UnauthorizedResult>(summaryAction.Result);
    }

    [Fact]
    public async Task Get_FiltersByClientIds_SearchesByClient_AndSortsByAmountDescending()
    {
        await using var db = await CreateContextAsync();
        var alphaClientId = await CreateClientAsync(db, "Alpha Client");
        var betaClientId = await CreateClientAsync(db, "Beta Client");

        await CreateInvoicePaymentAsync(db, "ALPHA-10", alphaClientId, new DateTime(2026, 4, 10), 100m, PaymentStatus.Pending, PaymentType.Income);
        await CreateInvoicePaymentAsync(db, "BETA-30", betaClientId, new DateTime(2026, 4, 11), 300m, PaymentStatus.Pending, PaymentType.Income);
        await CreateInvoicePaymentAsync(db, "BETA-20", betaClientId, new DateTime(2026, 4, 12), 200m, PaymentStatus.Pending, PaymentType.Income);

        var controller = CreateController(db, isAdmin: true, userId: null);

        var listAction = await controller.Get(
            from: null,
            to: null,
            status: null,
            clientId: null,
            clientIds: $"{alphaClientId}, invalid, 0, {betaClientId}",
            contractId: null,
            caseId: null,
            responsibleId: null,
            search: null,
            type: PaymentType.Income,
            sortBy: "duedate",
            sortDir: "desc",
            page: 1,
            pageSize: 20,
            ct: CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(listAction);
        var items = GetAnonymousProperty<List<InvoiceDto>>(ok.Value, "items");
        Assert.Equal(["BETA-20", "BETA-30", "ALPHA-10"], items.Select(item => item.Number).ToArray());

        var searchAction = await controller.Get(
            from: null,
            to: null,
            status: null,
            clientId: null,
            clientIds: $"{alphaClientId},{betaClientId}",
            contractId: null,
            caseId: null,
            responsibleId: null,
            search: "beta",
            type: PaymentType.Income,
            sortBy: "number",
            sortDir: "asc",
            page: 1,
            pageSize: 20,
            ct: CancellationToken.None);

        var searchOk = Assert.IsType<OkObjectResult>(searchAction);
        var searchedItems = GetAnonymousProperty<List<InvoiceDto>>(searchOk.Value, "items");
        Assert.Equal(["BETA-20", "BETA-30"], searchedItems.Select(item => item.Number).ToArray());
    }

    [Fact]
    public async Task Get_FiltersByStatusResponsibleAndCase_AndSupportsExtendedSorts()
    {
        await using var db = await CreateContextAsync();
        var alphaClientId = await CreateClientAsync(db, "Alpha Client");
        var betaClientId = await CreateClientAsync(db, "Beta Client");
        var alphaCaseId = await CreateClientCaseAsync(db, alphaClientId, "Alpha Case");
        var betaCaseId = await CreateClientCaseAsync(db, betaClientId, "Beta Case");
        var zuluResponsibleId = await CreateUserAsync(db, "Zulu Lead");
        var alphaResponsibleId = await CreateUserAsync(db, "Alpha Lead");

        var firstInvoiceId = await CreateInvoicePaymentAsync(db, "FLT-1", alphaClientId, new DateTime(2026, 4, 10), 100m, PaymentStatus.Pending, PaymentType.Income);
        var secondInvoiceId = await CreateInvoicePaymentAsync(db, "FLT-2", betaClientId, new DateTime(2026, 4, 11), 200m, PaymentStatus.Overdue, PaymentType.Income);
        var thirdInvoiceId = await CreateInvoicePaymentAsync(
            db,
            "FLT-3",
            alphaClientId,
            new DateTime(2026, 4, 12),
            300m,
            PaymentStatus.Processing,
            PaymentType.Income,
            paidAmount: 100m);

        var firstPayment = await db.Payments.SingleAsync(item => item.Id == firstInvoiceId);
        firstPayment.ClientCaseId = alphaCaseId;
        firstPayment.CreatedAt = new DateTime(2026, 4, 1, 8, 0, 0, DateTimeKind.Utc);

        var secondPayment = await db.Payments.SingleAsync(item => item.Id == secondInvoiceId);
        secondPayment.ClientCaseId = betaCaseId;
        secondPayment.CreatedAt = new DateTime(2026, 4, 3, 8, 0, 0, DateTimeKind.Utc);

        var thirdPayment = await db.Payments.SingleAsync(item => item.Id == thirdInvoiceId);
        thirdPayment.ClientCaseId = alphaCaseId;
        thirdPayment.CreatedAt = new DateTime(2026, 4, 2, 8, 0, 0, DateTimeKind.Utc);

        db.Acts.AddRange(
            new Act
            {
                Number = "ACT-FLT-1",
                Title = "Act for FLT-1",
                Date = new DateTime(2026, 4, 9),
                Amount = 100m,
                ClientId = alphaClientId,
                InvoiceId = firstInvoiceId,
                InvoiceNumber = "FLT-1",
                ResponsibleId = zuluResponsibleId,
                Status = ActStatus.Created,
            },
            new Act
            {
                Number = "ACT-FLT-2",
                Title = "Act for FLT-2",
                Date = new DateTime(2026, 4, 10),
                Amount = 200m,
                ClientId = betaClientId,
                InvoiceId = secondInvoiceId,
                InvoiceNumber = "FLT-2",
                ResponsibleId = alphaResponsibleId,
                Status = ActStatus.Created,
            });
        await db.SaveChangesAsync();

        await AttachResponsibleAsync(db, firstInvoiceId, zuluResponsibleId);
        await AttachResponsibleAsync(db, secondInvoiceId, alphaResponsibleId);
        await AttachResponsibleAsync(db, thirdInvoiceId, alphaResponsibleId);

        var controller = CreateController(db, isAdmin: true, userId: null);

        var filteredAction = await controller.Get(
            from: null,
            to: null,
            status: PaymentStatus.Processing,
            clientId: null,
            clientIds: null,
            contractId: null,
            caseId: alphaCaseId,
            responsibleId: alphaResponsibleId,
            search: null,
            type: PaymentType.Income,
            sortBy: "createdat",
            sortDir: "desc",
            page: 1,
            pageSize: 20,
            ct: CancellationToken.None);
        var filteredOk = Assert.IsType<OkObjectResult>(filteredAction);
        var filteredItems = GetAnonymousProperty<List<InvoiceDto>>(filteredOk.Value, "items");
        Assert.Equal(["FLT-3"], filteredItems.Select(item => item.Number).ToArray());

        var clientSortAction = await controller.Get(
            from: null,
            to: null,
            status: null,
            clientId: null,
            clientIds: null,
            contractId: null,
            caseId: null,
            responsibleId: null,
            search: null,
            type: PaymentType.Income,
            sortBy: "client",
            sortDir: "asc",
            page: 1,
            pageSize: 20,
            ct: CancellationToken.None);
        var clientSortOk = Assert.IsType<OkObjectResult>(clientSortAction);
        var clientSortedItems = GetAnonymousProperty<List<InvoiceDto>>(clientSortOk.Value, "items");
        Assert.Equal(["Alpha Client", "Alpha Client", "Beta Client"], clientSortedItems.Select(item => item.ClientName ?? string.Empty).ToArray());

        var statusSortAction = await controller.Get(
            from: null,
            to: null,
            status: null,
            clientId: null,
            clientIds: null,
            contractId: null,
            caseId: null,
            responsibleId: null,
            search: null,
            type: PaymentType.Income,
            sortBy: "status",
            sortDir: "desc",
            page: 1,
            pageSize: 20,
            ct: CancellationToken.None);
        var statusSortOk = Assert.IsType<OkObjectResult>(statusSortAction);
        var statusSortedItems = GetAnonymousProperty<List<InvoiceDto>>(statusSortOk.Value, "items");
        Assert.Equal("FLT-3", statusSortedItems[0].Number);
        Assert.Equal(3, statusSortedItems.Count);
        Assert.Contains("FLT-1", statusSortedItems.Select(item => item.Number));
        Assert.Contains("FLT-2", statusSortedItems.Select(item => item.Number));
    }

    [Fact]
    public async Task GetById_ReturnsNotFound_WhenInvoiceMissing()
    {
        await using var db = await CreateContextAsync();
        var controller = CreateController(db, isAdmin: true, userId: null);

        var action = await controller.GetById(999, CancellationToken.None);

        Assert.IsType<NotFoundResult>(action.Result);
    }

    [Fact]
    public async Task Get_ForbidsAuthenticatedUserWithoutAccountsView()
    {
        await using var db = await CreateContextAsync();
        var userId = await CreateUserAsync(db, "No Accounts View");
        var user = await db.Users.Include(item => item.Role).SingleAsync(item => item.Id == userId);
        db.RolePermissions.Add(new RolePermission
        {
            RoleId = user.RoleId,
            Section = RolePermissionCatalog.Accounts,
            CanView = false,
            CanCreate = false,
            CanEdit = false,
            CanDelete = false,
            CanExport = false,
            CanViewAnalytics = false,
            ViewScope = DataVisibilityScope.Own,
        });
        await db.SaveChangesAsync();

        var controller = CreateController(db, isAdmin: false, userId: userId);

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
            clientRole: null,
            legalEntityId: null,
            page: 1,
            pageSize: 20,
            ct: CancellationToken.None,
            workflowStatus: null,
            actId: null,
            paymentId: null);

        Assert.IsType<ForbidResult>(result);
    }

    [Fact]
    public async Task NumberingEndpoints_RequireAuthenticatedUser_AndRejectInvalidStartNumber()
    {
        await using var db = await CreateContextAsync();
        var anonymousController = CreateController(db, isAdmin: false, userId: null);

        Assert.IsType<UnauthorizedResult>((await anonymousController.GetNumberingSettings(CancellationToken.None)).Result);
        Assert.IsType<UnauthorizedResult>((await anonymousController.UpsertNumberingSettings(new InvoiceNumberingSettingsRequest
        {
            StartNumber = 5,
            AllocationStrategy = "first-free",
        }, CancellationToken.None)).Result);
        Assert.IsType<UnauthorizedResult>((await anonymousController.GetNextNumber(new DateTime(2026, 4, 10), CancellationToken.None)).Result);

        var userId = await CreateUserAsync(db, "Numbering Owner");
        var controller = CreateController(db, isAdmin: false, userId: userId);
        var badRequest = await controller.UpsertNumberingSettings(new InvoiceNumberingSettingsRequest
        {
            StartNumber = 0,
            AllocationStrategy = "first-free",
        }, CancellationToken.None);

        Assert.IsType<BadRequestObjectResult>(badRequest.Result);
    }

    [Fact]
    public async Task RulesAndCleanupEndpoints_EnforceAdminAccess_AndHandleEmptyCleanup()
    {
        await using var db = await CreateContextAsync();
        var nonAdminUserId = await CreateUserAsync(db, "Regular User");
        var nonAdminController = CreateController(db, isAdmin: false, userId: nonAdminUserId);

        Assert.IsType<ForbidResult>((await nonAdminController.CleanupCounterpartyNames(CancellationToken.None)).Result);
        Assert.IsType<ForbidResult>((await nonAdminController.CleanupOrphanInvoices(CancellationToken.None)).Result);
        Assert.IsType<ForbidResult>((await nonAdminController.MigrateLegacyInvoiceLinks(CancellationToken.None)).Result);

        var adminController = CreateController(db, isAdmin: true, userId: null);
        Assert.IsType<BadRequestObjectResult>((await adminController.UpsertRulesSettings(new InvoiceRulesSettingsRequest
        {
            MaxClientCasesPerInvoice = 0,
            MaxActsPerInvoice = 0,
        }, CancellationToken.None)).Result);

        var cleanup = await adminController.CleanupOrphanInvoices(CancellationToken.None);
        var ok = Assert.IsType<OkObjectResult>(cleanup.Result);
        Assert.Equal(0, GetAnonymousProperty<int>(ok.Value, "deleted"));
    }

    [Fact]
    public async Task AdminMaintenanceEndpoints_ForbidAdminClaimWhenDatabaseRoleIsNotAdmin()
    {
        await using var db = await CreateContextAsync();
        var userId = await CreateUserAsync(db, "Stale Invoice Admin");
        var controller = CreateController(db, isAdmin: true, userId: userId);

        Assert.IsType<UnauthorizedResult>((await controller.RepairPaymentState(
            new RepairInvoicePaymentStateRequest { DryRun = true },
            CancellationToken.None)).Result);
        Assert.IsType<ForbidResult>((await controller.UpsertRulesSettings(new InvoiceRulesSettingsRequest
        {
            MaxClientCasesPerInvoice = 2,
            MaxActsPerInvoice = 3,
        }, CancellationToken.None)).Result);
        Assert.IsType<ForbidResult>((await controller.CleanupCounterpartyNames(CancellationToken.None)).Result);
        Assert.IsType<ForbidResult>((await controller.CleanupOrphanInvoices(CancellationToken.None)).Result);
        Assert.IsType<ForbidResult>((await controller.MigrateLegacyInvoiceLinks(CancellationToken.None)).Result);
        Assert.IsType<ForbidResult>((await controller.RepairLegacyInstallments(
            invoiceEntityId: 1,
            dryRun: true,
            CancellationToken.None)).Result);

        Assert.Empty(await db.SystemSettings.AsNoTracking().ToListAsync());
    }

    [Fact]
    public async Task BulkDelete_ReturnsUnauthorized_WhenCurrentUserIsHidden()
    {
        await using var db = await CreateContextAsync();
        var controller = CreateController(db, isAdmin: false, userId: null);

        var action = await controller.BulkDelete(new BulkIdsRequest
        {
            Ids = [1],
        }, CancellationToken.None);

        Assert.IsType<UnauthorizedResult>(action);
    }

    [Fact]
    public async Task BulkDelete_UsesCurrentUserScope_AndReportsMissingIds()
    {
        await using var db = await CreateContextAsync();
        var ownerUserId = await CreateUserAsync(db, "Owner User");
        var otherUserId = await CreateUserAsync(db, "Other User");
        var clientId = await CreateClientAsync(db, "Scoped Client");
        var ownedPaymentId = await CreateInvoicePaymentAsync(db, "SCP-1", clientId, new DateTime(2026, 4, 10), 100m, PaymentStatus.Pending, PaymentType.Income);
        var foreignPaymentId = await CreateInvoicePaymentAsync(db, "SCP-2", clientId, new DateTime(2026, 4, 11), 200m, PaymentStatus.Pending, PaymentType.Income);
        await AttachResponsibleAsync(db, ownedPaymentId, ownerUserId);
        await AttachResponsibleAsync(db, foreignPaymentId, otherUserId);

        var controller = CreateController(db, isAdmin: false, userId: ownerUserId);

        var action = await controller.BulkDelete(new BulkIdsRequest
        {
            Ids = [ownedPaymentId, foreignPaymentId],
        }, CancellationToken.None);

        var notFound = Assert.IsType<NotFoundObjectResult>(action);
        Assert.Equal([foreignPaymentId], GetAnonymousProperty<List<int>>(notFound.Value, "missingIds"));
    }

    [Fact]
    public async Task ChangeResponsible_ReturnsUnauthorized_WhenCurrentUserIsHidden()
    {
        await using var db = await CreateContextAsync();
        var responsibleId = await CreateUserAsync(db, "Target Responsible");
        var controller = CreateController(db, isAdmin: false, userId: null);

        var action = await controller.ChangeResponsible(new BulkAssignResponsibleRequest
        {
            Ids = [1],
            ResponsibleUserId = responsibleId,
        }, CancellationToken.None);

        Assert.IsType<UnauthorizedResult>(action);
    }

    [Fact]
    public async Task ChangeResponsible_UsesCurrentUserScope_AndReportsMissingIds()
    {
        await using var db = await CreateContextAsync();
        var ownerUserId = await CreateUserAsync(db, "Owner Responsible");
        var otherUserId = await CreateUserAsync(db, "Foreign Responsible");
        var newResponsibleId = await CreateUserAsync(db, "Replacement Responsible");
        var clientId = await CreateClientAsync(db, "Scoped Responsible Client");
        var ownedPaymentId = await CreateInvoicePaymentAsync(db, "SCR-1", clientId, new DateTime(2026, 4, 10), 100m, PaymentStatus.Pending, PaymentType.Income);
        var foreignPaymentId = await CreateInvoicePaymentAsync(db, "SCR-2", clientId, new DateTime(2026, 4, 11), 200m, PaymentStatus.Pending, PaymentType.Income);
        await AttachResponsibleAsync(db, ownedPaymentId, ownerUserId);
        await AttachResponsibleAsync(db, foreignPaymentId, otherUserId);

        var controller = CreateController(db, isAdmin: false, userId: ownerUserId);

        var action = await controller.ChangeResponsible(new BulkAssignResponsibleRequest
        {
            Ids = [ownedPaymentId, foreignPaymentId],
            ResponsibleUserId = newResponsibleId,
        }, CancellationToken.None);

        var notFound = Assert.IsType<NotFoundObjectResult>(action);
        Assert.Equal([foreignPaymentId], GetAnonymousProperty<List<int>>(notFound.Value, "missingIds"));
    }

    [Fact]
    public async Task Delete_ReturnsNotFound_WhenInvoiceMissing()
    {
        await using var db = await CreateContextAsync();
        var controller = CreateController(db, isAdmin: true, userId: null);

        var action = await controller.Delete(999, CancellationToken.None);

        Assert.IsType<NotFoundResult>(action);
    }

    [Fact]
    public async Task MigrateLegacyInvoiceLinks_SkipsPaymentsWithoutClientBinding()
    {
        await using var db = await CreateContextAsync();

        var orphanInvoice = new Invoice
        {
            Number = "LEG-SKIP",
            Date = new DateTime(2026, 3, 5),
        };
        db.Invoices.Add(orphanInvoice);
        await db.SaveChangesAsync();

        db.Payments.Add(new Payment
        {
            Account = "LEG-SKIP",
            AccountDate = new DateTime(2026, 3, 5),
            Amount = 2_000m,
            ClientId = null,
            Date = new DateTime(2026, 3, 20),
            PlannedDate = new DateTime(2026, 3, 20),
            Description = "Skipped legacy payment",
            DocumentKind = DocumentKind.Invoice,
            InvoiceId = orphanInvoice.Id,
            Status = PaymentStatus.Pending,
            Type = PaymentType.Income,
        });
        await db.SaveChangesAsync();

        var controller = CreateController(db, isAdmin: true, userId: null);
        var action = await controller.MigrateLegacyInvoiceLinks(CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(action.Result);
        var summary = Assert.IsType<InvoiceLegacyMigrationSummaryDto>(ok.Value);
        Assert.Equal(1, summary.ScannedPayments);
        Assert.Equal(1, summary.InvoicePayments);
        Assert.Equal(1, summary.MissingClientSkipped);
        Assert.Equal(0, summary.DistinctLegacyInvoiceKeys);
    }

    [Fact]
    public async Task MigrateLegacyInvoiceLinks_SkipsPaymentsWithoutNormalizedNumber()
    {
        await using var db = await CreateContextAsync();
        var clientId = await CreateClientAsync(db, "Missing Number Client");

        db.Payments.Add(new Payment
        {
            Account = "   ",
            AccountDate = new DateTime(2026, 3, 6),
            Amount = 2_500m,
            ClientId = clientId,
            Date = new DateTime(2026, 3, 21),
            PlannedDate = new DateTime(2026, 3, 21),
            Description = "Missing number legacy payment",
            DocumentKind = DocumentKind.Payment,
            Status = PaymentStatus.Pending,
            Type = PaymentType.Income,
        });
        await db.SaveChangesAsync();

        var controller = CreateController(db, isAdmin: true, userId: null);
        var action = await controller.MigrateLegacyInvoiceLinks(CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(action.Result);
        var summary = Assert.IsType<InvoiceLegacyMigrationSummaryDto>(ok.Value);
        Assert.Equal(1, summary.ScannedPayments);
        Assert.Equal(1, summary.MissingNumberSkipped);
        Assert.Equal(0, summary.DistinctLegacyInvoiceKeys);
    }

    [Fact]
    public async Task MigrateLegacyInvoiceLinks_SplitsSharedInvoiceEntity_AndRelinksMismatchedPayment()
    {
        await using var db = await CreateContextAsync();
        var clientId = await CreateClientAsync(db, "Split Client");
        var caseId1 = await CreateClientCaseAsync(db, clientId, "Split Case 1");
        var caseId2 = await CreateClientCaseAsync(db, clientId, "Split Case 2");

        var sharedInvoice = new Invoice
        {
            Number = "LEG-SHARED",
            Date = new DateTime(2026, 2, 14),
        };
        db.Invoices.Add(sharedInvoice);
        await db.SaveChangesAsync();

        var canonicalPayment = new Payment
        {
            Account = "LEG-SHARED",
            AccountDate = new DateTime(2026, 2, 14),
            Amount = 7_000m,
            ClientId = clientId,
            ClientCaseId = caseId1,
            Date = new DateTime(2026, 2, 20),
            PlannedDate = new DateTime(2026, 2, 20),
            Description = "Canonical shared payment",
            DocumentKind = DocumentKind.Invoice,
            InvoiceId = sharedInvoice.Id,
            Status = PaymentStatus.Pending,
            Type = PaymentType.Income,
        };
        var relinkedPayment = new Payment
        {
            Account = "LEG-SHARED",
            AccountDate = new DateTime(2026, 2, 14),
            Amount = 3_500m,
            ClientId = clientId,
            ClientCaseId = caseId2,
            Date = new DateTime(2026, 3, 20),
            PlannedDate = new DateTime(2026, 3, 20),
            Description = "Relinked shared payment",
            DocumentKind = DocumentKind.Payment,
            InvoiceId = sharedInvoice.Id,
            Status = PaymentStatus.Pending,
            Type = PaymentType.Income,
        };

        db.Payments.AddRange(canonicalPayment, relinkedPayment);
        await db.SaveChangesAsync();

        var controller = CreateController(db, isAdmin: true, userId: null);
        var action = await controller.MigrateLegacyInvoiceLinks(CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(action.Result);
        var summary = Assert.IsType<InvoiceLegacyMigrationSummaryDto>(ok.Value);
        Assert.Equal(1, summary.CreatedInvoices);
        Assert.Equal(1, summary.LinkedToExistingInvoice);
        Assert.Equal(1, summary.SplitSharedInvoiceGroups);
        Assert.Equal(1, summary.AlreadyLinked);
        Assert.Equal(1, summary.RelinkedPayments);

        var storedInvoices = await db.Invoices.AsNoTracking()
            .OrderBy(item => item.Id)
            .ToListAsync();
        Assert.Equal(2, storedInvoices.Count);

        var payments = await db.Payments.AsNoTracking()
            .Where(item => item.Id == canonicalPayment.Id || item.Id == relinkedPayment.Id)
            .OrderBy(item => item.Id)
            .ToListAsync();
        Assert.Equal(2, payments.Select(item => item.InvoiceId).Distinct().Count());
    }

    [Fact]
    public async Task MigrateLegacyInvoiceLinks_ReusesExistingInvoice_AndTracksAlreadyLinkedPayments()
    {
        await using var db = await CreateContextAsync();
        var clientId = await CreateClientAsync(db, "Reuse Client");
        var clientCaseId = await CreateClientCaseAsync(db, clientId, "Reuse Case");
        var extraCaseId = await CreateClientCaseAsync(db, clientId, "Legacy Extra Case");

        var invoice = new Invoice
        {
            Number = "LEG-EXIST",
            Date = new DateTime(2026, 3, 12),
        };
        db.Invoices.Add(invoice);
        await db.SaveChangesAsync();

        var invoiceDocument = new Payment
        {
            Account = "LEG-EXIST",
            AccountDate = new DateTime(2026, 3, 12),
            Amount = 10_000m,
            ClientId = clientId,
            ClientCaseId = clientCaseId,
            Date = new DateTime(2026, 3, 20),
            PlannedDate = new DateTime(2026, 3, 20),
            Description = "Existing invoice document",
            DocumentKind = DocumentKind.Invoice,
            InvoiceId = invoice.Id,
            Status = PaymentStatus.Pending,
            Type = PaymentType.Income,
        };
        invoiceDocument.InvoiceClientCases.Add(new InvoiceClientCase
        {
            ClientCaseId = extraCaseId,
        });

        var siblingPayment = new Payment
        {
            Account = "LEG-EXIST",
            AccountDate = new DateTime(2026, 3, 12),
            Amount = 4_000m,
            ClientId = clientId,
            ClientCaseId = clientCaseId,
            Date = new DateTime(2026, 4, 20),
            PlannedDate = new DateTime(2026, 4, 20),
            Description = "Legacy sibling payment",
            DocumentKind = DocumentKind.Payment,
            Status = PaymentStatus.Pending,
            Type = PaymentType.Income,
        };

        db.Payments.AddRange(invoiceDocument, siblingPayment);
        await db.SaveChangesAsync();

        var controller = CreateController(db, isAdmin: true, userId: null);
        var action = await controller.MigrateLegacyInvoiceLinks(CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(action.Result);
        var summary = Assert.IsType<InvoiceLegacyMigrationSummaryDto>(ok.Value);
        Assert.Equal(0, summary.CreatedInvoices);
        Assert.Equal(1, summary.LinkedToExistingInvoice);
        Assert.Equal(1, summary.AlreadyLinked);
        Assert.Equal(1, summary.LinkedPayments);
        Assert.Equal(1, summary.RepresentativePaymentsUpdated);

        db.ChangeTracker.Clear();

        var storedSibling = await db.Payments.AsNoTracking().SingleAsync(item => item.Id == siblingPayment.Id);
        Assert.Equal(invoice.Id, storedSibling.InvoiceId);

        var caseLinks = await db.InvoiceClientCases.AsNoTracking()
            .Where(item => item.PaymentId == invoiceDocument.Id)
            .Select(item => item.ClientCaseId)
            .ToListAsync();
        Assert.Equal([clientCaseId], caseLinks);
    }

    [Fact]
    public async Task MigrateLegacyInvoiceLinks_UsesFallbackCarrier_WhenNoInvoiceDocumentExists()
    {
        await using var db = await CreateContextAsync();
        var clientId = await CreateClientAsync(db, "Fallback Client");
        var clientCaseId = await CreateClientCaseAsync(db, clientId, "Fallback Case");

        db.Payments.Add(new Payment
        {
            Account = "LEG-FALLBACK",
            AccountDate = new DateTime(2026, 2, 10),
            Amount = 5_000m,
            ClientId = clientId,
            Date = new DateTime(2026, 2, 15),
            PlannedDate = new DateTime(2026, 2, 15),
            Description = "Fallback migration payment",
            DocumentKind = DocumentKind.Payment,
            Status = PaymentStatus.Pending,
            Type = PaymentType.Income,
            ClientCaseId = clientCaseId,
        });
        await db.SaveChangesAsync();

        var controller = CreateController(db, isAdmin: true, userId: null);
        var action = await controller.MigrateLegacyInvoiceLinks(CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(action.Result);
        var summary = Assert.IsType<InvoiceLegacyMigrationSummaryDto>(ok.Value);
        Assert.Equal(1, summary.CreatedInvoices);
        Assert.Equal(1, summary.LinkedPayments);
        Assert.Equal(1, summary.RepresentativePaymentsUpdated);

        var payment = await db.Payments.AsNoTracking().SingleAsync(item => item.Account == "LEG-FALLBACK");
        var caseLinks = await db.InvoiceClientCases.AsNoTracking()
            .Where(item => item.PaymentId == payment.Id)
            .Select(item => item.ClientCaseId)
            .ToListAsync();
        Assert.Equal([clientCaseId], caseLinks);
    }

    [Theory]
    [InlineData(2026, "first-free", "10", "11", "12", null)]
    [InlineData(2027, "max-plus-one", "2147483648", "2147483649", "2147483650", null)]
    [InlineData(2027, "first-free", "10", "11", "13", "12")]
    public async Task MigrateLegacyInvoiceLinks_UsesUserNumberingSettings_ForNumericConflicts(
        int year, string strategy, string occupiedNumber, string adjacentNumber, string expectedNumber, string? claimNumber)
    {
        await using var db = await CreateContextAsync();
        var userId = await CreateUserAsync(db, "Migration Numbering User", roleName: "admin");
        var clientId = await CreateClientAsync(db, "Migration Numbering Client");
        var clientCaseId = await CreateClientCaseAsync(db, clientId, "Migration Numbering Case");

        db.UserSettings.AddRange(
            new UserSetting
            {
                UserId = userId,
                Key = "invoices.numbering.startNumber",
                Value = "10",
                CreatedAt = DateTime.UtcNow,
                UpdatedAt = DateTime.UtcNow,
            },
            new UserSetting
            {
                UserId = userId,
                Key = "invoices.numbering.strategy",
                Value = strategy,
                CreatedAt = DateTime.UtcNow,
                UpdatedAt = DateTime.UtcNow,
            });

        await CreateInvoicePaymentAsync(db, occupiedNumber, clientId, new DateTime(year, 4, 1), 1_000m, PaymentStatus.Pending, PaymentType.Income);
        db.Invoices.Add(new Invoice
        {
            Number = adjacentNumber,
            Date = new DateTime(year, 4, 2),
        });
        if (claimNumber is not null)
        {
            db.GeneratedFinancialNumberClaims.Add(new GeneratedFinancialNumberClaim
            {
                Kind = "invoice", DateKey = "2027-04-02", Number = claimNumber,
                Attempt = new GeneratedFinancialDocumentAttempt
                {
                    UploadKey = Guid.NewGuid(), ClientCaseId = clientCaseId, WorkOrderId = 1,
                    ActorId = userId, ActorName = "Бухгалтер", Kind = "invoice", EntityId = 900, InvoiceEntityId = 901,
                    RequestSha256 = new string('a', 64), FrozenDomainJson = "{}", FrozenDomainSha256 = new string('b', 64),
                    ContentSha256 = new string('c', 64), ContentSizeBytes = 1,
                },
            });
        }
        db.Payments.Add(new Payment
        {
            Account = occupiedNumber,
            AccountDate = new DateTime(year, 4, 3),
            Amount = 2_500m,
            ClientId = clientId,
            ClientCaseId = clientCaseId,
            Date = new DateTime(year, 4, 15),
            PlannedDate = new DateTime(year, 4, 15),
            Description = "Legacy numeric invoice",
            DocumentKind = DocumentKind.Payment,
            Status = PaymentStatus.Pending,
            Type = PaymentType.Income,
        });
        await db.SaveChangesAsync();

        var controller = CreateController(db, isAdmin: true, userId: userId);

        var action = await controller.MigrateLegacyInvoiceLinks(CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(action.Result);
        var summary = Assert.IsType<InvoiceLegacyMigrationSummaryDto>(ok.Value);
        Assert.Equal(1, summary.CreatedInvoices);

        var migratedInvoice = await db.Invoices.AsNoTracking()
            .OrderByDescending(item => item.Id)
            .FirstAsync();
        Assert.Equal(expectedNumber, migratedInvoice.Number);
        if (claimNumber is not null)
        {
            var claim = await db.GeneratedFinancialNumberClaims.AsNoTracking().SingleAsync();
            Assert.Equal(claimNumber, claim.Number);
            Assert.False(await db.Invoices.AsNoTracking().AnyAsync(invoice => invoice.Number == claimNumber));
        }
    }

    [Fact]
    public async Task RepairLegacyInstallments_RequiresAdmin()
    {
        await using var db = await CreateContextAsync();
        var userId = await CreateUserAsync(db, "Regular User");
        var controller = CreateController(db, isAdmin: false, userId: userId);

        var action = await controller.RepairLegacyInstallments(49, false, CancellationToken.None);

        Assert.IsType<ForbidResult>(action.Result);
    }

    [Fact]
    public async Task RepairLegacyInstallments_NormalizesBrokenLegacyAggregate_AndReportsRemainingGap()
    {
        await using var db = await CreateContextAsync();
        var clientId = await CreateClientAsync(db, "Repair Client");
        var clientCaseId = await CreateClientCaseAsync(db, clientId, "Repair Case");
        var extraCaseId = await CreateClientCaseAsync(db, clientId, "Wrong Legacy Case");

        var invoice = new Invoice
        {
            Number = "155",
            Date = new DateTime(2025, 10, 24),
        };
        db.Invoices.Add(invoice);
        await db.SaveChangesAsync();

        var representative = new Payment
        {
            Account = "155",
            AccountDate = invoice.Date,
            Amount = 115_000m,
            ClientId = clientId,
            ClientCaseId = clientCaseId,
            Date = new DateTime(2026, 3, 25),
            PlannedDate = invoice.Date,
            Description = "Representative invoice",
            DocumentKind = DocumentKind.Invoice,
            InvoiceId = invoice.Id,
            Status = PaymentStatus.Pending,
            Type = PaymentType.Income,
        };
        representative.InvoiceClientCases.Add(new InvoiceClientCase
        {
            ClientCaseId = extraCaseId,
        });

        var installments = new[]
        {
            new Payment
            {
                Account = null,
                AccountDate = null,
                Amount = 18_000m,
                ClientId = clientId,
                ClientCaseId = clientCaseId,
                Date = new DateTime(2025, 11, 27),
                PlannedDate = new DateTime(2025, 11, 27),
                Description = "Installment 1",
                DocumentKind = DocumentKind.Invoice,
                InvoiceId = invoice.Id,
                Status = PaymentStatus.Completed,
                Type = PaymentType.Income,
                PaidAmount = 18_000m,
                PaidDate = new DateTime(2025, 11, 27),
                LastPaymentDate = new DateTime(2025, 11, 27),
                IsPaid = true,
            },
            new Payment
            {
                Account = "155",
                AccountDate = new DateTime(2025, 10, 20),
                Amount = 18_000m,
                ClientId = clientId,
                ClientCaseId = clientCaseId,
                Date = new DateTime(2025, 12, 25),
                PlannedDate = new DateTime(2025, 12, 25),
                Description = "Installment 2",
                DocumentKind = DocumentKind.Invoice,
                InvoiceId = invoice.Id,
                Status = PaymentStatus.Completed,
                Type = PaymentType.Income,
                PaidAmount = 18_000m,
                PaidDate = new DateTime(2025, 12, 25),
                LastPaymentDate = new DateTime(2025, 12, 25),
                IsPaid = true,
            },
            new Payment
            {
                Account = "155",
                AccountDate = invoice.Date,
                Amount = 18_000m,
                ClientId = clientId,
                ClientCaseId = clientCaseId,
                Date = new DateTime(2026, 1, 30),
                PlannedDate = new DateTime(2026, 1, 30),
                Description = "Installment 3",
                DocumentKind = DocumentKind.Payment,
                InvoiceId = invoice.Id,
                Status = PaymentStatus.Completed,
                Type = PaymentType.Income,
                PaidAmount = 18_000m,
                PaidDate = new DateTime(2026, 1, 30),
                LastPaymentDate = new DateTime(2026, 1, 30),
                IsPaid = true,
            },
            new Payment
            {
                Account = "155",
                AccountDate = invoice.Date,
                Amount = 18_000m,
                ClientId = clientId,
                ClientCaseId = clientCaseId,
                Date = new DateTime(2026, 2, 25),
                PlannedDate = new DateTime(2026, 2, 25),
                Description = "Installment 4",
                DocumentKind = DocumentKind.Invoice,
                InvoiceId = invoice.Id,
                Status = PaymentStatus.Overdue,
                Type = PaymentType.Income,
            },
            new Payment
            {
                Account = "155",
                AccountDate = invoice.Date,
                Amount = 18_000m,
                ClientId = clientId,
                ClientCaseId = clientCaseId,
                Date = new DateTime(2026, 3, 25),
                PlannedDate = new DateTime(2026, 3, 25),
                Description = "Installment 5",
                DocumentKind = DocumentKind.Invoice,
                InvoiceId = invoice.Id,
                Status = PaymentStatus.Overdue,
                Type = PaymentType.Income,
            },
        };

        db.Payments.Add(representative);
        db.Payments.AddRange(installments);
        await db.SaveChangesAsync();

        var controller = CreateController(db, isAdmin: true, userId: null);
        var action = await controller.RepairLegacyInstallments(invoice.Id, false, CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(action.Result);
        var summary = Assert.IsType<InvoiceLegacyInstallmentRepairSummaryDto>(ok.Value);
        Assert.True(summary.LegacyAggregateDetected);
        Assert.True(summary.Repaired);
        Assert.Equal(invoice.Id, summary.InvoiceEntityId);
        Assert.Equal("155", summary.InvoiceNumber);
        Assert.Equal(representative.Id, summary.RepresentativePaymentId);
        Assert.Equal(6, summary.ScannedPayments);
        Assert.Equal(5, summary.ChildPayments);
        Assert.Equal(4, summary.UpdatedKinds);
        Assert.Equal(5, summary.AddedMarkers);
        Assert.Equal(2, summary.NormalizedLinks);
        Assert.Equal(1, summary.UpdatedCaseLinks);
        Assert.Equal(115_000m, summary.InvoiceAmount);
        Assert.Equal(90_000m, summary.ChildPaymentsTotal);
        Assert.Equal(25_000m, summary.RemainingUnscheduledAmount);

        db.ChangeTracker.Clear();

        var storedRepresentative = await db.Payments.AsNoTracking()
            .Include(payment => payment.InvoiceClientCases)
            .SingleAsync(payment => payment.Id == representative.Id);
        Assert.Equal(DocumentKind.Invoice, storedRepresentative.DocumentKind);
        Assert.Equal([clientCaseId], storedRepresentative.InvoiceClientCases.Select(link => link.ClientCaseId).ToArray());

        var storedInstallments = await db.Payments.AsNoTracking()
            .Where(payment => payment.InvoiceId == invoice.Id && payment.Id != representative.Id)
            .OrderBy(payment => payment.Id)
            .ToListAsync();
        Assert.Equal(5, storedInstallments.Count);
        Assert.All(storedInstallments, payment =>
        {
            Assert.Equal(DocumentKind.Payment, payment.DocumentKind);
            Assert.Contains("[pp:installment-payment]", payment.SystemNotes, StringComparison.Ordinal);
            Assert.Equal("155", payment.Account);
            Assert.Equal(invoice.Date, payment.AccountDate);
        });
    }

    [Fact]
    public async Task RepairLegacyInstallments_RepairsConvertedLegacyAggregate_ByCreatingMissingPayment()
    {
        await using var db = await CreateContextAsync();
        var clientId = await CreateClientAsync(db, "Converted Repair Client");
        var clientCaseId = await CreateClientCaseAsync(db, clientId, "Converted Repair Case");

        var invoice = new Invoice
        {
            Number = "122",
            Date = new DateTime(2025, 7, 3),
        };
        db.Invoices.Add(invoice);
        await db.SaveChangesAsync();

        var first = CreateConvertedLegacyInstallmentPayment(
            invoice,
            clientId,
            clientCaseId,
            sequence: 1,
            date: new DateTime(2025, 7, 8),
            amount: 50_000m);
        var second = CreateConvertedLegacyInstallmentPayment(
            invoice,
            clientId,
            clientCaseId,
            sequence: 2,
            date: new DateTime(2025, 8, 8),
            amount: 50_000m);
        var third = CreateConvertedLegacyInstallmentPayment(
            invoice,
            clientId,
            clientCaseId,
            sequence: 3,
            date: new DateTime(2025, 9, 9),
            amount: 50_000m);
        var representative = new Payment
        {
            Account = invoice.Number,
            AccountDate = invoice.Date,
            Amount = 62_500m,
            PaidAmount = 62_500m,
            PaidDate = new DateTime(2025, 10, 7),
            LastPaymentDate = new DateTime(2025, 10, 7),
            ClientId = clientId,
            ClientCaseId = clientCaseId,
            Date = new DateTime(2025, 10, 7),
            PlannedDate = new DateTime(2025, 10, 7),
            Description = "Last legacy installment",
            DocumentKind = DocumentKind.Invoice,
            InvoiceId = invoice.Id,
            Status = PaymentStatus.Completed,
            IsPaid = true,
            Type = PaymentType.Income,
        };
        db.Payments.AddRange(first, second, third, representative);
        await db.SaveChangesAsync();

        var controller = CreateController(db, isAdmin: true, userId: null);
        var dryRunAction = await controller.RepairLegacyInstallments(invoice.Id, true, CancellationToken.None);

        var dryRunOk = Assert.IsType<OkObjectResult>(dryRunAction.Result);
        var dryRunSummary = Assert.IsType<InvoiceLegacyInstallmentRepairSummaryDto>(dryRunOk.Value);
        Assert.False(dryRunSummary.LegacyAggregateDetected);
        Assert.True(dryRunSummary.ConvertedLegacyAggregateDetected);
        Assert.True(dryRunSummary.DryRun);
        Assert.True(dryRunSummary.Repaired);
        Assert.Equal(1, dryRunSummary.CreatedPayments);
        Assert.Equal(1, dryRunSummary.UpdatedInvoiceAmounts);
        Assert.Equal(62_500m, dryRunSummary.MissingInstallmentAmount);
        Assert.Equal(212_500m, dryRunSummary.ResultingInvoiceAmount);
        Assert.Equal(212_500m, dryRunSummary.ResultingChildPaymentsTotal);

        db.ChangeTracker.Clear();
        Assert.Equal(4, await db.Payments.CountAsync(payment => payment.InvoiceId == invoice.Id));
        Assert.Equal(62_500m, await db.Payments
            .Where(payment => payment.Id == representative.Id)
            .Select(payment => payment.Amount)
            .SingleAsync());

        var applyAction = await controller.RepairLegacyInstallments(invoice.Id, false, CancellationToken.None);

        var applyOk = Assert.IsType<OkObjectResult>(applyAction.Result);
        var applySummary = Assert.IsType<InvoiceLegacyInstallmentRepairSummaryDto>(applyOk.Value);
        Assert.True(applySummary.ConvertedLegacyAggregateDetected);
        Assert.True(applySummary.Repaired);
        Assert.False(applySummary.DryRun);
        Assert.Equal(1, applySummary.CreatedPayments);
        Assert.Equal(1, applySummary.UpdatedInvoiceAmounts);
        Assert.Equal(1, applySummary.UpdatedInvoicePaidAmounts);
        Assert.Equal(4, applySummary.AddedMarkers);
        Assert.Contains(applySummary.Actions, action => action.Contains("Создать платеж рассрочки", StringComparison.Ordinal));

        db.ChangeTracker.Clear();

        var storedPayments = await db.Payments.AsNoTracking()
            .Where(payment => payment.InvoiceId == invoice.Id)
            .OrderBy(payment => payment.DocumentKind == DocumentKind.Invoice ? 0 : 1)
            .ThenBy(payment => payment.PlannedDate)
            .ThenBy(payment => payment.Id)
            .ToListAsync();
        Assert.Equal(5, storedPayments.Count);

        var storedRepresentative = Assert.Single(storedPayments, payment => payment.DocumentKind == DocumentKind.Invoice);
        Assert.Equal(representative.Id, storedRepresentative.Id);
        Assert.Equal(212_500m, storedRepresentative.Amount);
        Assert.Equal(212_500m, storedRepresentative.PaidAmount);
        Assert.Equal(PaymentStatus.Completed, storedRepresentative.Status);
        Assert.True(storedRepresentative.IsPaid);

        var storedInstallments = storedPayments
            .Where(payment => payment.DocumentKind == DocumentKind.Payment)
            .OrderBy(payment => payment.PlannedDate)
            .ToList();
        Assert.Equal(4, storedInstallments.Count);
        Assert.Equal(212_500m, storedInstallments.Sum(payment => payment.Amount));
        Assert.All(storedInstallments, payment =>
        {
            Assert.Contains("[pp:installment-payment]", payment.SystemNotes, StringComparison.Ordinal);
            Assert.Contains("\"ToPay\":212500", payment.SystemNotes, StringComparison.Ordinal);
            Assert.Contains("\"Months\":4", payment.SystemNotes, StringComparison.Ordinal);
        });

        var createdMissingPayment = Assert.Single(storedInstallments, payment => payment.Amount == 62_500m);
        Assert.Equal(new DateTime(2025, 10, 7), createdMissingPayment.PlannedDate);
        Assert.Equal(62_500m, createdMissingPayment.PaidAmount);
        Assert.Equal(PaymentStatus.Completed, createdMissingPayment.Status);
    }

    private static Payment CreateConvertedLegacyInstallmentPayment(
        Invoice invoice,
        int clientId,
        int clientCaseId,
        int sequence,
        DateTime date,
        decimal amount)
        => new()
        {
            Account = invoice.Number,
            AccountDate = invoice.Date,
            Amount = amount,
            PaidAmount = amount,
            PaidDate = date,
            LastPaymentDate = date,
            ClientId = clientId,
            ClientCaseId = clientCaseId,
            Date = date,
            PlannedDate = date,
            Description = $"Converted installment {sequence}",
            DocumentKind = DocumentKind.Payment,
            InvoiceId = invoice.Id,
            Status = PaymentStatus.Completed,
            IsPaid = true,
            Type = PaymentType.Income,
            SystemNotes = FormattableString.Invariant(
                $"[pp:installment-payment] {{\"Sequence\":{sequence},\"Total\":62500,\"DownPayment\":0,\"AnnualRate\":0,\"Months\":3,\"StartDate\":\"2025-07-08T00:00:00\",\"RoundingMode\":0,\"RoundingStep\":null,\"ToPay\":62500,\"Overpay\":0,\"LoanAmount\":62500,\"BaseMonthlyPayment\":20833.33,\"RoundedMonthlyPayment\":null,\"Item\":{{\"Sequence\":{sequence},\"Date\":\"{date:yyyy-MM-dd}T00:00:00\",\"Principal\":{amount},\"Interest\":0,\"Payment\":{amount},\"Balance\":0}}}}"),
        };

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

    private sealed class FixedReceivablesClock(DateTimeOffset now) : TimeProvider
    {
        public override DateTimeOffset GetUtcNow() => now;
    }

    private static InvoicesController CreateController(PaymentContext db, bool isAdmin, int? userId, TimeProvider? timeProvider = null)
    {
        var claims = new List<Claim>();
        if (isAdmin)
        {
            claims.Add(new Claim(ClaimTypes.Role, "admin"));
        }

        if (userId.HasValue)
        {
            claims.Add(new Claim(ClaimTypes.NameIdentifier, userId.Value.ToString()));
        }

        var controller = new InvoicesController(db, new NoopEmailService(), new NoopFormRequirementsService(), timeProvider: timeProvider);
        controller.ControllerContext = new ControllerContext
        {
            HttpContext = new DefaultHttpContext
            {
                User = new ClaimsPrincipal(new ClaimsIdentity(claims, authenticationType: "Test")),
            },
        };

        return controller;
    }

    private static T GetAnonymousProperty<T>(object? source, string name)
    {
        Assert.NotNull(source);
        var property = source!.GetType().GetProperty(name);
        Assert.NotNull(property);
        return Assert.IsType<T>(property!.GetValue(source));
    }

    private static async Task ConfigureInvoiceRulesAsync(PaymentContext db, int maxClientCases, int maxActs)
    {
        var now = DateTime.UtcNow;
        db.SystemSettings.AddRange(
            new SystemSetting
            {
                Key = InvoiceMaxClientCasesSettingKey,
                Value = maxClientCases.ToString(),
                CreatedAt = now,
                UpdatedAt = now,
            },
            new SystemSetting
            {
                Key = InvoiceMaxActsSettingKey,
                Value = maxActs.ToString(),
                CreatedAt = now,
                UpdatedAt = now,
            });
        await db.SaveChangesAsync();
    }

    private static async Task<int> CreateUserAsync(PaymentContext db, string fullName, string roleName = "user")
    {
        var role = await db.Roles.FirstOrDefaultAsync(item => item.Name == roleName);
        if (role is null)
        {
            role = new Role
            {
                Name = roleName,
                Description = roleName,
                CreatedAt = DateTime.UtcNow,
            };
            db.Roles.Add(role);
            await db.SaveChangesAsync();
        }

        var user = new User
        {
            Email = $"invoice-coverage-{Guid.NewGuid():N}@example.com",
            PasswordHash = "hash",
            FullName = fullName,
            RoleId = role.Id,
            IsActive = true,
            IsApproved = true,
            CreatedAt = DateTime.UtcNow,
            UpdatedAt = DateTime.UtcNow,
        };

        db.Users.Add(user);
        await db.SaveChangesAsync();
        return user.Id;
    }

    private static (string TimeZoneId, DateTime UtcToday, DateTime ProfileToday) ResolveTimeZoneWithDifferentLocalDate()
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
                return (timeZoneId, utcToday, profileToday);
            }
        }

        throw new InvalidOperationException("No test timezone with a local date different from UTC was found.");
    }

    private static async Task<int> CreateClientAsync(PaymentContext db, string name)
    {
        var client = new Client
        {
            Name = name,
            IsActive = true,
        };

        db.Clients.Add(client);
        await db.SaveChangesAsync();
        return client.Id;
    }

    private static async Task<int> CreateContractAsync(PaymentContext db, int clientId, string number)
    {
        var contract = new Contract
        {
            Number = number,
            Title = $"Contract {number}",
            Date = new DateTime(2026, 4, 1),
            BillingMode = ContractBillingMode.Fixed,
            Amount = 50_000m,
        };

        db.Contracts.Add(contract);
        await db.SaveChangesAsync();

        db.Set<ClientContract>().Add(new ClientContract
        {
            ClientId = clientId,
            ContractId = contract.Id,
        });
        await db.SaveChangesAsync();

        return contract.Id;
    }

    private static async Task<int> CreateClientCaseAsync(PaymentContext db, int clientId, string title)
    {
        var entity = new ClientCase
        {
            ClientId = clientId,
            Title = title,
            Status = ClientCaseStatus.Open,
        };

        db.ClientCases.Add(entity);
        await db.SaveChangesAsync();
        return entity.Id;
    }

    private static async Task<int> CreateActAsync(PaymentContext db, int clientId, string number)
    {
        var entity = new Act
        {
            Number = number,
            Title = $"Act {number}",
            Date = new DateTime(2026, 4, 1),
            Amount = 5_000m,
            ClientId = clientId,
            Status = ActStatus.Created,
        };

        db.Acts.Add(entity);
        await db.SaveChangesAsync();
        return entity.Id;
    }

    private static async Task<int> CreateServiceAsync(PaymentContext db, string name)
    {
        var entity = new ServiceDictionaryItem
        {
            Name = name,
            Description = string.Empty,
            Unit = "service",
            DefaultPrice = 0m,
            ColorHex = "#111827",
            IsActive = true,
        };

        db.Services.Add(entity);
        await db.SaveChangesAsync();
        return entity.Id;
    }

    private static async Task<int> CreateInvoicePaymentAsync(
        PaymentContext db,
        string invoiceNumber,
        int clientId,
        DateTime dueDate,
        decimal amount,
        PaymentStatus status,
        PaymentType type,
        string? counterpartyName = null,
        decimal? paidAmount = null)
    {
        var invoice = new Invoice
        {
            Number = invoiceNumber,
            Date = dueDate,
        };

        db.Invoices.Add(invoice);
        await db.SaveChangesAsync();

        var effectivePaidAmount = paidAmount ?? (status == PaymentStatus.Completed ? amount : 0m);
        var payment = new Payment
        {
            Account = invoiceNumber,
            AccountDate = dueDate,
            Amount = amount,
            ClientId = clientId,
            CounterpartyName = counterpartyName,
            Date = dueDate,
            PlannedDate = dueDate,
            Description = $"Invoice {invoiceNumber}",
            DocumentKind = DocumentKind.Invoice,
            InvoiceId = invoice.Id,
            Status = status,
            Type = type,
            PaidAmount = effectivePaidAmount,
            PaidDate = effectivePaidAmount > 0m ? dueDate : null,
            IsPaid = status == PaymentStatus.Completed && effectivePaidAmount >= amount,
        };

        db.Payments.Add(payment);
        await db.SaveChangesAsync();
        return payment.Id;
    }

    private static async Task AttachResponsibleAsync(PaymentContext db, int paymentId, int userId)
    {
        db.Set<PaymentResponsible>().Add(new PaymentResponsible
        {
            PaymentId = paymentId,
            UserId = userId,
        });
        await db.SaveChangesAsync();
    }

    private sealed class NoopEmailService : IEmailService
    {
        public Task SendRegistrationPendingEmailAsync(string toEmail, string fullName) => Task.CompletedTask;
        public Task SendRegistrationApprovedEmailAsync(string toEmail, string fullName) => Task.CompletedTask;
        public Task SendRegistrationRejectedEmailAsync(string toEmail, string fullName, string? reason) => Task.CompletedTask;
        public Task SendAdminNewRegistrationNotificationAsync(string adminEmail, string newUserFullName, string newUserEmail) => Task.CompletedTask;
        public Task SendEmailWithAttachmentAsync(string toEmail, string subject, string body, string attachmentFileName, byte[] attachmentBytes, string attachmentContentType) => Task.CompletedTask;
    }

    private sealed class NoopFormRequirementsService : IFormRequirementsService
    {
        public Task<List<string>> GetRequiredFieldsAsync(string section, CancellationToken ct = default) => Task.FromResult(new List<string>());
        public Task<List<string>> GetMissingFieldsAsync(string section, object model, CancellationToken ct = default) => Task.FromResult(new List<string>());
    }
}
