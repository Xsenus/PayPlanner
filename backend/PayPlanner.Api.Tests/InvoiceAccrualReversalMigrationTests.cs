using System.Security.Claims;
using System.Text;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;
using PayPlanner.Api.Controllers;
using PayPlanner.Api.Controllers.V2;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed class InvoiceAccrualReversalMigrationTests(PostgreSqlMigratedTemplate template) : IClassFixture<PostgreSqlMigratedTemplate>
{
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task BankLateReceiptMigrationProtectsReviewHistoryOnDowngrade(bool postgres)
    {
        await using var database = postgres ? await template.CreateDatabaseAsync("pp_late_receipt_") : null;
        await using var sqlite = postgres ? null : new SqliteConnection("Data Source=:memory:");
        if (sqlite is not null) await sqlite.OpenAsync();
        await using PaymentContext db = postgres
            ? new PostgreSqlPaymentContext(new DbContextOptionsBuilder<PostgreSqlPaymentContext>().UseNpgsql(database!.ConnectionString).Options)
            : new PaymentContext(new DbContextOptionsBuilder<PaymentContext>().UseSqlite(sqlite!).UsePayPlannerSqliteMigrations().Options);
        var previous = postgres ? "20261130203813_AddInvoiceAccrualReversalsPostgreSql" : "20261130203806_AddInvoiceAccrualReversals";
        await db.Database.MigrateAsync(previous);
        await db.Database.MigrateAsync();
        Assert.False(db.Database.HasPendingModelChanges());
        Assert.Empty(await db.BankLateInvoiceReceipts.ToArrayAsync());

        await db.Database.MigrateAsync(previous);
        await db.Database.MigrateAsync();
        var operation = new MoneyOperation
        {
            Source = MoneyOperationSource.Bank,
            Direction = MoneyOperationDirection.Income,
            Currency = "RUB",
            Amount = 8_000m,
            Date = DateTime.UtcNow,
            LateInvoiceReceipt = new BankLateInvoiceReceipt(),
        };
        db.MoneyOperations.Add(operation);
        await db.SaveChangesAsync();

        if (postgres)
            await Assert.ThrowsAsync<PostgresException>(() => db.Database.MigrateAsync(previous));
        else
            await Assert.ThrowsAsync<SqliteException>(() => db.Database.MigrateAsync(previous));

        db.ChangeTracker.Clear();
        Assert.Equal(operation.Id, (await db.BankLateInvoiceReceipts.SingleAsync()).MoneyOperationId);
        Assert.Equal(8_000m, (await db.MoneyOperations.SingleAsync()).Amount);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task BankRefundDebitMigrationPreservesExistingRequestsAndProtectsMatchedDebits(bool postgres)
    {
        await using var database = postgres ? await template.CreateDatabaseAsync("pp_refund_debit_") : null;
        await using var sqlite = postgres ? null : new SqliteConnection("Data Source=:memory:");
        if (sqlite is not null) await sqlite.OpenAsync();
        await using PaymentContext db = postgres
            ? new PostgreSqlPaymentContext(new DbContextOptionsBuilder<PostgreSqlPaymentContext>().UseNpgsql(database!.ConnectionString).Options)
            : new PaymentContext(new DbContextOptionsBuilder<PaymentContext>().UseSqlite(sqlite!).UsePayPlannerSqliteMigrations().Options);
        var previous = postgres ? "20261130230700_AddBankLateInvoiceReceipts" : "20261130230651_AddBankLateInvoiceReceipts";
        await db.Database.MigrateAsync(previous);
        var now = DateTime.UtcNow;
        var invoice = new Invoice { Number = "SYN-REFUND-DEBIT", Date = now.Date };
        var receipt = Movement(MoneyOperationDirection.Income);
        var debit = Movement(MoneyOperationDirection.Expense);
        await HistoricalAuditSeed.InsertAsync(db, invoice, receipt, debit);
        var task = new TaskJournalItem { Title = "Synthetic refund", ObjectName = invoice.Number, DueAt = now.AddDays(1) };
        await TaskMigrationTestData.InsertHistoricalTaskAsync(db, task);
        await db.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO "BankLateInvoiceReceipts" ("MoneyOperationId", "InvoiceId", "RefundTaskId")
            VALUES ({receipt.Id}, {invoice.Id}, {task.Id})
            """);

        await db.Database.MigrateAsync();
        await db.Database.MigrateAsync(previous);
        await db.Database.MigrateAsync();
        Assert.False(db.Database.HasPendingModelChanges());
        var review = await db.BankLateInvoiceReceipts.SingleAsync();
        Assert.Equal(task.Id, review.RefundTaskId);
        Assert.Null(review.RefundBankOperationId);

        review.RefundBankOperationId = receipt.Id;
        await Assert.ThrowsAsync<DbUpdateException>(() => db.SaveChangesAsync());
        db.ChangeTracker.Clear();
        review = await db.BankLateInvoiceReceipts.SingleAsync();
        review.RefundBankOperationId = debit.Id;
        await db.SaveChangesAsync();
        if (postgres)
            await Assert.ThrowsAsync<PostgresException>(() => db.Database.MigrateAsync(previous));
        else
            await Assert.ThrowsAsync<SqliteException>(() => db.Database.MigrateAsync(previous));

        Assert.Equal(debit.Id, (await db.BankLateInvoiceReceipts.AsNoTracking().SingleAsync()).RefundBankOperationId);
        Assert.Equal(2, await db.MoneyOperations.CountAsync());

        MoneyOperation Movement(MoneyOperationDirection direction) => new()
        {
            Source = MoneyOperationSource.Bank,
            Direction = direction,
            AccountingType = MoneyOperationAccountingType.Fact,
            Date = now.Date,
            Amount = 8_000m,
            Currency = "RUB",
        };
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task LateReceiptCreditMigrationKeepsLegacyBalanceAndProtectsCompanyEntries(bool postgres)
    {
        await using var database = postgres ? await template.CreateDatabaseAsync("pp_credit_consent_") : null;
        await using var sqlite = postgres ? null : new SqliteConnection("Data Source=:memory:");
        if (sqlite is not null) await sqlite.OpenAsync();
        await using PaymentContext db = postgres
            ? new PostgreSqlPaymentContext(new DbContextOptionsBuilder<PostgreSqlPaymentContext>().UseNpgsql(database!.ConnectionString).Options)
            : new PaymentContext(new DbContextOptionsBuilder<PaymentContext>().UseSqlite(sqlite!).UsePayPlannerSqliteMigrations().Options);
        var previous = postgres ? "20261130233029_ConfirmBankLateReceiptRefunds" : "20261130233021_ConfirmBankLateReceiptRefunds";
        await db.Database.MigrateAsync(previous);
        var now = DateTime.UtcNow;
        var client = new Client { Name = "Legacy balance customer" };
        var company = new LegalEntity { ShortName = "Synthetic seller for credit" };
        await HistoricalAuditSeed.InsertAsync(db, client, company);
        await db.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO "ClientBalanceTransactions" ("ClientId", "Amount", "Type", "Direction", "Description", "CreatedAt")
            VALUES ({client.Id}, {100m}, 'ManualAdjustment', 'Credit', 'legacy', {now})
            """);

        await db.Database.MigrateAsync();
        await db.Database.MigrateAsync(previous);
        await db.Database.MigrateAsync();
        Assert.False(db.Database.HasPendingModelChanges());
        var legacy = await db.ClientBalanceTransactions.AsNoTracking().SingleAsync();
        Assert.Equal(100m, legacy.Amount);
        Assert.Null(legacy.SellerCompanyId);

        db.ClientBalanceTransactions.Add(ScopedCredit(null));
        await Assert.ThrowsAsync<DbUpdateException>(() => db.SaveChangesAsync());
        db.ChangeTracker.Clear();
        db.ClientBalanceTransactions.Add(ScopedCredit(company.Id));
        await db.SaveChangesAsync();

        if (postgres)
            await Assert.ThrowsAsync<PostgresException>(() => db.Database.MigrateAsync(previous));
        else
            await Assert.ThrowsAsync<SqliteException>(() => db.Database.MigrateAsync(previous));
        Assert.Equal(500m, (await db.ClientBalanceTransactions.AsNoTracking().SingleAsync(item => item.SellerCompanyId == company.Id)).Amount);

        ClientBalanceTransaction ScopedCredit(int? sellerCompanyId) => new()
        {
            ClientId = client.Id,
            SellerCompanyId = sellerCompanyId,
            Amount = 500m,
            Type = ClientBalanceTransactionType.LateReceiptCredit,
            Direction = ClientBalanceDirection.Credit,
            CreatedAt = now,
        };
    }

    [Theory]
    [InlineData(false, false)]
    [InlineData(false, true)]
    [InlineData(true, false)]
    [InlineData(true, true)]
    public async Task PostedHistoryRetainsBasisAndSourcesAcrossCleanAndUpgradedDatabases(bool postgres, bool upgrade)
    {
        await using var database = postgres ? await template.CreateDatabaseAsync("pp_invoice_reversal_") : null;
        await using var sqlite = postgres ? null : new SqliteConnection("Data Source=:memory:");
        if (sqlite is not null) await sqlite.OpenAsync();
        await using PaymentContext db = postgres
            ? new PostgreSqlPaymentContext(new DbContextOptionsBuilder<PostgreSqlPaymentContext>().UseNpgsql(database!.ConnectionString).Options)
            : new PaymentContext(new DbContextOptionsBuilder<PaymentContext>().UseSqlite(sqlite!).UsePayPlannerSqliteMigrations().Options);
        var previous = postgres ? "20261130194858_AddInvoiceInstallmentSuspensionsPostgreSql" : "20261130194850_AddInvoiceInstallmentSuspensions";
        if (upgrade) await db.Database.MigrateAsync(previous);
        else await db.Database.MigrateAsync();

        var date = new DateTime(2026, 6, 1);
        var now = DateTime.UnixEpoch.AddDays(1);
        var contract = new Contract { Number = "SYN-ACCRUAL-CONTRACT", Date = date, Status = ContractStatus.Concluded };
        await using var previousSchema = upgrade ? HistoricalAuditSeed.Open(db) : null;
        var seed = previousSchema ?? db;
        seed.Add(contract);
        await seed.SaveChangesAsync();
        var document = await TerminationEvidenceTestData.AddDocumentAsync(seed, contract.Id);
        var clientCase = await seed.ClientCases.SingleAsync(item => item.Id == document.ClientCaseId);
        clientCase.FeeAmount = 101_250.25m;
        clientCase.CreatedAt = DateTime.SpecifyKind(date, DateTimeKind.Utc);
        if (upgrade)
        {
            var company = new LegalEntity { ShortName = "Synthetic client company", FullName = "Synthetic client company" };
            seed.Add(company);
            clientCase.ClientId = null;
            clientCase.LegalEntity = company;
            await seed.SaveChangesAsync();
        }
        var draft = new ContractTerminationProcess
        {
            Id = Guid.NewGuid(),
            Version = Guid.NewGuid(),
            ContractId = contract.Id,
            TerminationDate = date,
            ConfirmationDocumentId = document.Id,
            ConfirmationDocumentVersion = document.Version,
            ConfirmationCaseId = document.ClientCaseId,
            CreatedAtUtc = now,
            UpdatedAtUtc = now,
        };
        if (upgrade) await TerminationEvidenceTestData.InsertLegacyProcessAsync(seed, draft);
        else seed.Add(draft);
        var installmentInvoice = new Invoice { Number = "SYN-INSTALLMENT", Date = date };
        var ordinaryInvoice = new Invoice { Number = "SYN-ORDINARY", Date = date };
        var representative = Source(installmentInvoice, DocumentKind.Invoice, 100_000m, 35_000m);
        representative.Status = PaymentStatus.Overdue;
        representative.InvoiceWorkflowStatus = InvoiceWorkflowStatus.Overdue;
        var first = Source(installmentInvoice, DocumentKind.Payment, 40_000m, 10_000m);
        var second = Source(installmentInvoice, DocumentKind.Payment, upgrade ? 50_000m : 60_000m, 30_000m);
        var unpaidInstallments = first.Amount - first.PaidAmount + second.Amount - second.PaidAmount;
        var ordinary = Source(ordinaryInvoice, DocumentKind.Invoice, 1_250.25m, 375.13m);
        seed.AddRange(representative, first, second, ordinary);
        if (upgrade)
        {
            var receipt = Source(ordinaryInvoice, DocumentKind.Payment, 375.13m, 375.13m);
            receipt.Status = PaymentStatus.Completed;
            receipt.SystemNotes = string.Empty;
            var cancelled = Source(installmentInvoice, DocumentKind.Payment, 10_000m, 0m);
            cancelled.Status = PaymentStatus.Cancelled;
            seed.AddRange(receipt, cancelled);
        }
        await seed.SaveChangesAsync();
        seed.ChangeTracker.Clear();
        if (upgrade) await db.Database.MigrateAsync();
        Assert.False(db.Database.HasPendingModelChanges());
        Assert.Empty(await db.InvoiceAccrualReversals.ToArrayAsync());
        Assert.Equal(upgrade ? 6 : 4, await db.Payments.CountAsync(item => item.ContractId == contract.Id));
        await TerminationEvidenceTestData.EnableCaseAccessAsync(db, 1);
        var formRequirements = new FormRequirementsService(db);
        var contracts = new ContractsController(db, formRequirements, caseDocumentStorage: TerminationEvidenceTestData.Storage)
        {
            ControllerContext = AdminContext(),
        };
        var invoices = new InvoicesController(db, null!, formRequirements) { ControllerContext = AdminContext() };
        var accounts = new AccountsController(db) { ControllerContext = AdminContext() };
        var reports = new ReportsController(db, NullLogger<ReportsController>.Instance) { ControllerContext = AdminContext() };
        var cases = new CasesV2Controller(db, caseDocumentStorage: TerminationEvidenceTestData.Storage) { ControllerContext = AdminContext() };
        var clients = new ClientsController(db, null!, formRequirements) { ControllerContext = AdminContext() };
        var companies = new LegalEntitiesController(db, null!, formRequirements) { ControllerContext = AdminContext() };
        var before = Assert.IsType<ContractTerminationCheckDto>(Assert.IsType<OkObjectResult>(
            (await contracts.GetTerminationCheck(contract.Id, default)).Result).Value);
        Assert.Equal(unpaidInstallments + 875.12m, before.UnpaidInvoiceAmount);
        Assert.Equal(unpaidInstallments + 875.12m, (await ReadForecastAsync()).ExpectedIncome);
        Assert.Equal(1, (await ReadInvoiceStatusesAsync(reports)).OverdueCount);

        var obsolete = Header(representative);
        obsolete.BasisDocumentVersion++;
        await RejectAsync(obsolete, "requires the reviewed contract and confirmation version");
        await RejectAsync(Header(representative, Line(first, 4_000_001, 1_000_000)),
            "requires the original unpaid accrual");
        await RejectAsync(Header(representative, Line(first, 4_000_000, 999_999)),
            "requires the original unpaid accrual");
        await RejectAsync(Header(representative, Line(representative, 10_000_000, 4_000_000)),
            "requires the original unpaid accrual");
        await RejectAsync(Header(representative, Line(first, 4_000_000, 1_000_000), Line(ordinary, 125_025, 37_513)),
            "requires the original unpaid accrual");
        var mismatchedAdjustment = Line(first, 4_000_000, 1_000_000);
        mismatchedAdjustment.AdjustmentMinor--;
        await RejectAsync(Header(representative, mismatchedAdjustment), "CK_InvoiceAccrualReversalLines_Amounts");
        Assert.Empty(await db.InvoiceAccrualReversalLines.ToArrayAsync());

        var schedulePreview = await PreviewAsync(representative);
        Assert.True(schedulePreview.CanPostReversal);
        Assert.True(schedulePreview.CanApproveReversal);
        Assert.Null(schedulePreview.PostingIssue);
        var scheduleRequest = new PostTerminationReversalRequest { PostingVersion = schedulePreview.PostingVersion! };
        Assert.IsType<BadRequestObjectResult>((await contracts.PostTerminationReversal(contract.Id, representative.Id, scheduleRequest, default)).Result);
        scheduleRequest.NoExternalClosingDocuments = true;
        Assert.IsType<ConflictObjectResult>((await contracts.PostTerminationReversal(contract.Id, ordinary.Id, scheduleRequest, default)).Result);

        var issued = new Act { Number = "SYN-ISSUED", InvoiceId = representative.Id, Date = date, Amount = 40_000m, Status = ActStatus.Signed };
        db.Add(issued);
        await db.SaveChangesAsync();
        Assert.Null((await PreviewAsync(representative)).PostingVersion);
        Assert.IsType<ConflictObjectResult>((await contracts.PostTerminationReversal(contract.Id, representative.Id, scheduleRequest, default)).Result);
        await db.Acts.Where(item => item.Id == issued.Id).ExecuteDeleteAsync();

        await db.Payments.Where(item => item.Id == first.Id).ExecuteUpdateAsync(setters => setters.SetProperty(item => item.PaidAmount, 10_001m));
        Assert.IsType<ConflictObjectResult>((await contracts.PostTerminationReversal(contract.Id, representative.Id, scheduleRequest, default)).Result);
        Assert.Empty(await db.InvoiceAccrualReversals.AsNoTracking().ToArrayAsync());
        Assert.False(await db.ObjectAuditEvents.AnyAsync(item => item.Action == "STORNO_POST"));
        await db.Payments.Where(item => item.Id == first.Id).ExecuteUpdateAsync(setters => setters.SetProperty(item => item.PaidAmount, 10_000m));

        var schedule = await PostAsync(representative, scheduleRequest);
        Assert.IsType<ConflictObjectResult>((await contracts.PostTerminationReversal(contract.Id, representative.Id, scheduleRequest, default)).Result);
        var ordinaryPreview = await PreviewAsync(ordinary);
        var ordinaryPosting = await PostAsync(ordinary, new PostTerminationReversalRequest
        {
            PostingVersion = ordinaryPreview.PostingVersion!,
            NoExternalClosingDocuments = true,
        });
        Assert.Equal(2, await db.ObjectAuditEvents.CountAsync(item => item.Action == "STORNO_POST" && item.ActorUserId == 1));
        Assert.IsType<ConflictObjectResult>((await contracts.SaveTerminationDraft(contract.Id, new SaveContractTerminationDraftRequest
        {
            DraftId = draft.Id,
            DraftVersion = draft.Version,
            TerminationDate = date,
            ClearConfirmation = true,
        }, default)).Result);
        var afterPosting = Assert.IsType<ContractTerminationCheckDto>(Assert.IsType<OkObjectResult>(
            (await contracts.GetTerminationCheck(contract.Id, default)).Result).Value);
        Assert.IsType<ConflictObjectResult>((await contracts.Terminate(contract.Id, new TerminateContractRequest
        {
            DraftId = draft.Id,
            DraftVersion = draft.Version,
            TerminationDate = date.AddDays(1),
            Terms = "Synthetic termination",
            Reason = "Synthetic reason",
            ConfirmationDocumentId = document.Id,
            ExpectedVersion = afterPosting.Version,
        }, default)).Result);

        db.Add(Header(representative));
        await Assert.ThrowsAsync<DbUpdateException>(() => db.SaveChangesAsync());
        db.ChangeTracker.Clear();

        var storedSchedule = await db.InvoiceAccrualReversals.AsNoTracking().Include(item => item.Lines)
            .SingleAsync(item => item.Id == schedule.Id);
        Assert.Equal(draft.Id, storedSchedule.TerminationProcessId);
        Assert.Equal(document.Id, storedSchedule.BasisDocumentId);
        Assert.Equal(document.Version, storedSchedule.BasisDocumentVersion);
        Assert.Equal(2, storedSchedule.Lines.Count);
        Assert.Equal((long)(-unpaidInstallments * 100m), storedSchedule.Lines.Sum(item => item.AdjustmentMinor));
        var storedOrdinary = await db.InvoiceAccrualReversalLines.AsNoTracking()
            .SingleAsync(item => item.ReversalId == ordinaryPosting.Id);
        Assert.Equal(-87_512L, storedOrdinary.AdjustmentMinor);
        Assert.Equal(375.13m, (await db.Payments.AsNoTracking().SingleAsync(item => item.Id == ordinary.Id)).PaidAmount);
        Assert.Equal(10_000m, (await db.Payments.AsNoTracking().SingleAsync(item => item.Id == first.Id)).PaidAmount);

        var incomingOperation = new MoneyOperation
        {
            Source = MoneyOperationSource.Bank,
            Direction = MoneyOperationDirection.Income,
            AccountingType = MoneyOperationAccountingType.Fact,
            Amount = 30_000m,
            Currency = "RUB",
            Date = date.AddDays(1),
        };
        db.Add(incomingOperation);
        await db.SaveChangesAsync();
        await using (await db.Database.BeginTransactionAsync())
        {
            var refused = await Assert.ThrowsAsync<MoneyInvoiceAllocationException>(() =>
                MoneyOperationInvoiceAllocationService.ApplyAsync(db, incomingOperation, installmentInvoice.Id));
            Assert.True(refused.ClosedByReversal);
            Assert.Contains("проведено сторно", refused.Message);
        }
        Assert.Null((await db.MoneyOperations.AsNoTracking().SingleAsync(item => item.Id == incomingOperation.Id)).LinkedInvoiceId);
        Assert.Equal(10_000m, (await db.Payments.AsNoTracking().SingleAsync(item => item.Id == first.Id)).PaidAmount);
        Assert.Empty(await db.ClientBalanceTransactions.AsNoTracking().ToArrayAsync());

        var checkedContract = Assert.IsType<ContractTerminationCheckDto>(Assert.IsType<OkObjectResult>(
            (await contracts.GetTerminationCheck(contract.Id, default)).Result).Value);
        Assert.NotEqual(before.Version, checkedContract.Version);
        Assert.False(checkedContract.HasUnpaidInvoices);
        Assert.Equal(0m, checkedContract.UnpaidInvoiceAmount);
        var forecast = await ReadForecastAsync();
        Assert.Equal(0m, forecast.ExpectedIncome);
        Assert.Equal(0, forecast.IncomeCount);
        var scheduleReview = Assert.Single(checkedContract.Invoices!, item => item.PaymentId == representative.Id);
        Assert.Equal(40_000m, scheduleReview.PaidAmount);
        Assert.Equal(40_000m, scheduleReview.AccrualReversal!.AdjustedAccrual);
        Assert.Equal(-unpaidInstallments, scheduleReview.AccrualReversal.Adjustment);
        Assert.All(scheduleReview.Installments, item =>
        {
            Assert.Equal(0m, item.OutstandingAmount);
            var expected = item.PaymentId == first.Id ? first.PaidAmount - first.Amount
                : item.PaymentId == second.Id ? second.PaidAmount - second.Amount : (decimal?)null;
            Assert.Equal(expected, item.AccrualAdjustment);
        });
        var preview = await contracts.GetTerminationSettlementPreview(contract.Id, representative.Id,
            new PreviewTerminationSettlementRequest { ReviewedVersion = checkedContract.Version }, default);
        var postedPreview = Assert.IsType<ContractTerminationSettlementPreviewDto>(Assert.IsType<OkObjectResult>(preview.Result).Value);
        Assert.Null(postedPreview.Calculation);
        Assert.Contains("уже проведено", postedPreview.CalculationIssue);

        var ordinaryDetail = Assert.IsType<InvoiceDto>(Assert.IsType<OkObjectResult>(
            (await invoices.GetById(ordinary.Id, default)).Result).Value);
        Assert.Equal(1_250.25m, ordinaryDetail.Amount);
        Assert.Equal(375.13m, ordinaryDetail.PaidAmount);
        Assert.Equal(0m, ordinaryDetail.OutstandingAmount);
        Assert.False(ordinaryDetail.IsPaid);
        Assert.Equal(-875.12m, ordinaryDetail.AccrualReversal!.Adjustment);
        var invoiceSummary = Assert.IsType<InvoiceSummaryDto>(Assert.IsType<OkObjectResult>(
            (await invoices.GetSummary(null, null, null, null, contractId: contract.Id)).Result).Value);
        Assert.Equal(40_375.13m, invoiceSummary.Total.Amount);
        Assert.Equal(0, invoiceSummary.Pending.Count);
        Assert.Equal(0, invoiceSummary.Overdue.Count);
        var registry = Assert.IsType<AccountsPageResponse>(Assert.IsType<OkObjectResult>(
            (await accounts.GetRegistry(null, null, null, null, PaymentType.Income, null, null, contractId: contract.Id)).Result).Value);
        Assert.Equal(2, registry.Items.Count);
        Assert.All(registry.Items, row =>
        {
            Assert.Equal(0m, row.Invoice!.OutstandingAmount);
            Assert.False(row.Invoice.IsPaid);
        });
        Assert.Equal(40_375.13m, registry.Summary.Total.Amount);
        Assert.Equal(0, registry.Summary.Pending.Count);

        var caseFinance = await ReadCaseFinanceAsync(cases);
        Assert.Equal(101_250.25m, caseFinance.Totals.FeeAmount);
        Assert.Equal(40_375.13m, caseFinance.Totals.IncomeTotal);
        Assert.Equal(40_375.13m, caseFinance.Totals.IncomePaid);
        Assert.Equal(0m, caseFinance.Totals.IncomeOutstanding);
        Assert.Equal(0m, caseFinance.Totals.OutstandingBalance);
        Assert.Equal(0, caseFinance.Calendar.OverdueCount);
        Assert.Equal(upgrade ? 1 : 0, caseFinance.Calendar.PaidCount);
        Assert.Null(caseFinance.Calendar.NextPaymentDate);
        Assert.Equal(2, caseFinance.Invoices.Count);
        Assert.All(caseFinance.Invoices, invoice => Assert.Equal("ClosedByTermination", invoice.Status));
        Assert.Contains(caseFinance.Invoices, invoice => invoice.Id == representative.Id && invoice.Amount == 40_000m);
        Assert.All(caseFinance.Payments.Where(payment => payment.Id == first.Id || payment.Id == second.Id), payment =>
        {
            Assert.Equal("ClosedByTermination", payment.Status);
            Assert.Equal(representative.Id, payment.InvoiceId);
        });
        var summary = Assert.IsType<CasesV2Controller.ClientCaseSummaryDto>(Assert.IsType<OkObjectResult>(
            (await cases.GetSummary(clientCase.Id, default)).Result).Value);
        Assert.Equal(0m, summary.DebtAmount);
        var clientFinance = await ReadClientFinanceAsync();
        Assert.Equal(40_375.13m, clientFinance.IncomeTotal);
        Assert.Equal(40_375.13m, clientFinance.IncomePaid);
        Assert.Equal(0m, clientFinance.IncomeOutstanding);

        var financeReport = await ReadManagementFinanceAsync(reports);
        Assert.Equal(101_250.25m, financeReport.FeeTotal);
        Assert.Equal(40_375.13m, financeReport.PaidTotal);
        Assert.Equal(0m, financeReport.OutstandingTotal);
        Assert.Equal(0, financeReport.FullyPaidCaseCount);
        var managedCase = Assert.Single(financeReport.Items);
        Assert.Equal("closedByReversal", managedCase.FinanceState);
        Assert.Equal("Закрыто сторно", managedCase.FinanceStateLabel);
        Assert.Equal(0m, Assert.Single(financeReport.ByResponsible).OutstandingTotal);
        Assert.Equal(0m, Assert.Single(financeReport.ByStatus).OutstandingTotal);
        var legalReport = await ReadLegalWorkAsync(reports);
        Assert.Equal(40_375.13m, legalReport.PaidTotal);
        Assert.Equal(0m, legalReport.OutstandingTotal);
        Assert.Equal(0m, Assert.Single(legalReport.Cases).OutstandingTotal);
        Assert.Equal(0m, Assert.Single(legalReport.FinanceByStatus).OutstandingTotal);
        Assert.Equal(0m, Assert.Single(legalReport.Responsibles).OutstandingTotal);

        var statusReport = await ReadInvoiceStatusesAsync(reports);
        Assert.Equal(2, statusReport.InvoiceCount);
        Assert.Equal(0, statusReport.PaidCount);
        Assert.Equal(0, statusReport.OverdueCount);
        Assert.Equal(40_375.13m, statusReport.TotalAmount);
        Assert.Equal(40_375.13m, statusReport.PaidAmount);
        Assert.Equal(0m, statusReport.OutstandingAmount);
        var closedBucket = Assert.Single(statusReport.Statuses);
        Assert.Equal("ClosedByTermination", closedBucket.Status);
        Assert.Equal("Закрыт сторно", closedBucket.StatusLabel);
        Assert.Equal(2, closedBucket.InvoiceCount);
        Assert.Equal(100m, closedBucket.Share);

        var scopeRole = new Role
        {
            Name = "Synthetic invoice report reader",
            Permissions =
            [
                new RolePermission { Section = RolePermissionCatalog.Reports, CanView = true, ViewScope = DataVisibilityScope.All },
                new RolePermission { Section = RolePermissionCatalog.Accounts, CanView = true, ViewScope = DataVisibilityScope.Own },
                new RolePermission { Section = RolePermissionCatalog.Cases, CanView = true, ViewScope = DataVisibilityScope.All },
                new RolePermission { Section = RolePermissionCatalog.Payments, CanView = true, ViewScope = DataVisibilityScope.All },
            ],
        };
        var reader = new User
        {
            Id = 2,
            Role = scopeRole,
            FullName = "Synthetic report reader",
            Email = "report-reader@example.test",
            PasswordHash = "test",
            IsActive = true,
            IsApproved = true,
        };
        db.Add(new PaymentResponsible { PaymentId = ordinary.Id, User = reader });
        await db.SaveChangesAsync();
        var scopedReports = new ReportsController(db, NullLogger<ReportsController>.Instance)
        {
            ControllerContext = AdminContext(),
        };
        scopedReports.HttpContext.User = new ClaimsPrincipal(new ClaimsIdentity(
            [new Claim(ClaimTypes.NameIdentifier, reader.Id.ToString(System.Globalization.CultureInfo.InvariantCulture))], "Test"));
        var scopedReport = await ReadInvoiceStatusesAsync(scopedReports);
        Assert.Equal(1, scopedReport.InvoiceCount);
        Assert.Equal(375.13m, scopedReport.TotalAmount);
        Assert.Equal(375.13m, scopedReport.PaidAmount);
        Assert.Equal(0m, scopedReport.OutstandingAmount);
        Assert.Equal("ClosedByTermination", Assert.Single(scopedReport.Statuses).Status);
        var scopedFinance = await ReadManagementFinanceAsync(scopedReports);
        Assert.False(scopedFinance.HasCompletePaymentVisibility);
        Assert.Equal(375.13m, scopedFinance.PaidTotal);
        Assert.Equal(100_000m, scopedFinance.OutstandingTotal);
        Assert.Equal("partial", Assert.Single(scopedFinance.Items).FinanceState);

        var export = Assert.IsType<FileContentResult>(await reports.ExportManagementReportCsv("invoice-statuses",
            date, date.AddDays(1), null, null, null, null, null, contract.Id, null, null, null,
            null, null, null, null, null, null, null, null, null, default));
        var csv = Encoding.UTF8.GetString(export.FileContents);
        Assert.Contains("Закрыт сторно", csv);
        Assert.Contains("40375.13", csv);
        Assert.DoesNotContain("101250.25", csv);

        var openInvoice = Source(new Invoice { Number = "SYN-OPEN", Date = date.AddDays(1) }, DocumentKind.Invoice, 2_000m, 200m);
        openInvoice.Date = date.AddDays(1);
        openInvoice.Status = PaymentStatus.Overdue;
        openInvoice.InvoiceWorkflowStatus = InvoiceWorkflowStatus.Overdue;
        db.Add(openInvoice);
        await db.SaveChangesAsync();
        var combinedReport = await ReadInvoiceStatusesAsync(reports);
        Assert.Equal(3, combinedReport.InvoiceCount);
        Assert.Equal(1, combinedReport.OverdueCount);
        Assert.Equal(42_375.13m, combinedReport.TotalAmount);
        Assert.Equal(40_575.13m, combinedReport.PaidAmount);
        Assert.Equal(1_800m, combinedReport.OutstandingAmount);
        Assert.Equal(1_800m, Assert.Single(combinedReport.Statuses, status => status.Status == InvoiceWorkflowStatus.Overdue).OutstandingAmount);
        Assert.Equal(1_800m, (await ReadCaseFinanceAsync(cases)).Totals.OutstandingBalance);
        Assert.Equal(1_800m, (await ReadClientFinanceAsync()).IncomeOutstanding);
        Assert.Equal(1_800m, (await ReadManagementFinanceAsync(reports)).OutstandingTotal);
        Assert.Equal(1_800m, Assert.Single((await ReadLegalWorkAsync(reports)).Responsibles).OutstandingTotal);

        await db.ClientCases.Where(item => item.Id == clientCase.Id)
            .ExecuteUpdateAsync(setters => setters.SetProperty(item => item.FeeAmount, 106_250.25m));
        var financeWithUnbilledFee = await ReadCaseFinanceAsync(cases);
        Assert.Equal(1_800m, financeWithUnbilledFee.Totals.IncomeOutstanding);
        Assert.Equal(4_800m, financeWithUnbilledFee.Totals.OutstandingBalance);
        Assert.Equal(4_800m, (await ReadManagementFinanceAsync(reports)).OutstandingTotal);
        Assert.Equal(4_800m, (await ReadLegalWorkAsync(reports)).OutstandingTotal);
        var caseExport = Assert.IsType<FileContentResult>(await reports.ExportManagementReportCsv("case-finance",
            date, date.AddDays(1), null, null, null, null, null, null, null, null, null,
            null, null, null, null, null, null, null, null, null, default));
        var financeCsv = Encoding.UTF8.GetString(caseExport.FileContents);
        Assert.Contains("Остаток;4800.00", financeCsv);
        Assert.Contains("Оплачено;40575.13", financeCsv);
        var legalPrint = Assert.IsType<ContentResult>(await reports.PrintLegalWork(date, date.AddDays(1),
            null, null, null, default));
        Assert.Contains("4800.00", legalPrint.Content);

        var linkedCase = new ClientCase
        {
            Title = "Synthetic case linked only to the invoice",
            FeeAmount = 100_000m,
            ClientId = clientCase.ClientId,
            LegalEntityId = clientCase.LegalEntityId,
        };
        db.Add(linkedCase);
        await db.SaveChangesAsync();
        db.Add(new InvoiceClientCase { PaymentId = representative.Id, ClientCaseId = linkedCase.Id });
        await db.SaveChangesAsync();
        var linkedFinance = Assert.IsType<CasesV2Controller.ClientCaseFinanceDetailDto>(Assert.IsType<OkObjectResult>(
            (await cases.GetFinance(linkedCase.Id, default)).Result).Value);
        Assert.Equal(40_000m, linkedFinance.Totals.IncomePaid);
        Assert.Equal(0m, linkedFinance.Totals.OutstandingBalance);
        Assert.Equal("ClosedByTermination", Assert.Single(linkedFinance.Payments).Status);

        var overpaidCase = new ClientCase
        {
            Title = "Synthetic case with an independent overpayment",
            FeeAmount = 1_000m,
            CreatedAt = clientCase.CreatedAt,
            ClientId = clientCase.ClientId,
            LegalEntityId = clientCase.LegalEntityId,
        };
        db.Add(new Payment
        {
            ClientCase = overpaidCase,
            ClientId = clientCase.ClientId,
            LegalEntityId = clientCase.LegalEntityId,
            DocumentKind = DocumentKind.Payment,
            Type = PaymentType.Income,
            Status = PaymentStatus.Completed,
            Date = date,
            Amount = 2_000m,
            PaidAmount = 2_000m,
        });
        await db.SaveChangesAsync();
        var reportWithOverpayment = await ReadLegalWorkAsync(reports);
        Assert.Equal(2, reportWithOverpayment.TotalCases);
        Assert.Equal(4_800m, reportWithOverpayment.OutstandingTotal);
        Assert.Equal(4_800m, Assert.Single(reportWithOverpayment.Responsibles).OutstandingTotal);

        await AssertDatabaseConstraintAsync(() => db.InvoiceAccrualReversals.Where(item => item.Id == schedule.Id)
            .ExecuteUpdateAsync(setters => setters.SetProperty(item => item.Reason, "Подмена основания")),
            "Posted accrual reversal history is immutable");
        await AssertDatabaseConstraintAsync(() => db.InvoiceAccrualReversalLines.Where(item => item.SourcePaymentId == first.Id)
            .ExecuteDeleteAsync(), "Posted accrual reversal history is immutable");
        await AssertDatabaseConstraintAsync(() => db.Database.MigrateAsync(previous),
            postgres ? "Posted accrual reversal history requires its schema" : "CHECK constraint failed");
        Assert.Equal(2, await db.InvoiceAccrualReversals.CountAsync());
        Assert.Equal(3, await db.InvoiceAccrualReversalLines.CountAsync());

        async Task<CashFlowForecastReportDto> ReadForecastAsync()
            => Assert.IsType<CashFlowForecastReportDto>(Assert.IsType<OkObjectResult>((await reports.CashFlowForecast(
                date, date.AddDays(1), null, null, null, null, contract.Id, null, default)).Result).Value);

        async Task<InvoiceStatusReportDto> ReadInvoiceStatusesAsync(ReportsController controller)
            => Assert.IsType<InvoiceStatusReportDto>(Assert.IsType<OkObjectResult>((await controller.InvoiceStatuses(
                date, date.AddDays(1), default, contractId: contract.Id)).Result).Value);

        async Task<CaseFinanceReportDto> ReadManagementFinanceAsync(ReportsController controller)
            => Assert.IsType<CaseFinanceReportDto>(Assert.IsType<OkObjectResult>((await controller.CaseFinance(
                date, date.AddDays(1), null, null, null, 25, default)).Result).Value);

        async Task<LegalWorkReportDto> ReadLegalWorkAsync(ReportsController controller)
            => Assert.IsType<LegalWorkReportDto>(Assert.IsType<OkObjectResult>((await controller.LegalWork(
                date, date.AddDays(1), null, null, null, default)).Result).Value);

        async Task<CasesV2Controller.ClientCaseFinanceDetailDto> ReadCaseFinanceAsync(CasesV2Controller controller)
            => Assert.IsType<CasesV2Controller.ClientCaseFinanceDetailDto>(Assert.IsType<OkObjectResult>(
                (await controller.GetFinance(clientCase.Id, default)).Result).Value);

        async Task<ClientCaseFinanceSummaryDto> ReadClientFinanceAsync()
        {
            var result = clientCase.LegalEntityId is int companyId
                ? (await companies.GetCaseFinanceSummaries(companyId, default)).Result
                : await clients.GetCaseFinanceSummaries(clientCase.ClientId!.Value, default);
            return Assert.Single(Assert.IsAssignableFrom<IReadOnlyList<ClientCaseFinanceSummaryDto>>(
                Assert.IsType<OkObjectResult>(result).Value));
        }

        async Task<ContractTerminationSettlementPreviewDto> PreviewAsync(Payment payment)
        {
            var check = Assert.IsType<ContractTerminationCheckDto>(Assert.IsType<OkObjectResult>(
                (await contracts.GetTerminationCheck(contract.Id, default)).Result).Value);
            return Assert.IsType<ContractTerminationSettlementPreviewDto>(Assert.IsType<OkObjectResult>(
                (await contracts.GetTerminationSettlementPreview(contract.Id, payment.Id,
                    new PreviewTerminationSettlementRequest { ReviewedVersion = check.Version }, default)).Result).Value);
        }

        async Task<InvoiceAccrualReversalDto> PostAsync(Payment payment, PostTerminationReversalRequest request)
        {
            Assert.False(string.IsNullOrWhiteSpace(request.PostingVersion));
            return Assert.IsType<InvoiceAccrualReversalDto>(Assert.IsType<OkObjectResult>(
                (await contracts.PostTerminationReversal(contract.Id, payment.Id, request, default)).Result).Value);
        }

        Payment Source(Invoice invoice, DocumentKind kind, decimal amount, decimal paid) => new()
        {
            Invoice = invoice,
            Account = invoice.Number,
            ClientCaseId = clientCase.Id,
            ClientId = clientCase.ClientId,
            LegalEntityId = clientCase.LegalEntityId,
            DocumentKind = kind,
            Type = PaymentType.Income,
            Status = PaymentStatus.Processing,
            ContractId = contract.Id,
            Date = date,
            Amount = amount,
            PaidAmount = paid,
            SystemNotes = kind == DocumentKind.Payment ? InvoiceManagedPaymentRules.InstallmentPaymentMarker : string.Empty,
        };

        InvoiceAccrualReversal Header(Payment invoice, params InvoiceAccrualReversalLine[] lines) => new()
        {
            Id = Guid.NewGuid(),
            InvoiceId = invoice.InvoiceId!.Value,
            InvoicePaymentId = invoice.Id,
            TerminationProcessId = draft.Id,
            BasisDocumentId = document.Id,
            BasisDocumentVersion = document.Version,
            EffectiveDate = date,
            Reason = "Расторжение по соглашению",
            PostedAtUtc = now,
            ActorUserId = 1,
            Lines = lines,
        };

        static InvoiceAccrualReversalLine Line(Payment payment, long original, long paid) => new()
        {
            SourcePaymentId = payment.Id,
            OriginalAccrualMinor = original,
            RecordedPaymentsMinor = paid,
            AdjustmentMinor = paid - original,
        };

        static ControllerContext AdminContext() => new()
        {
            HttpContext = new DefaultHttpContext
            {
                User = new ClaimsPrincipal(new ClaimsIdentity(
                    [new Claim(ClaimTypes.NameIdentifier, "1"), new Claim(ClaimTypes.Role, "admin")], "Test")),
            },
        };

        async Task RejectAsync(InvoiceAccrualReversal reversal, string expectedMessage)
        {
            db.Add(reversal);
            var error = await Assert.ThrowsAsync<DbUpdateException>(() => db.SaveChangesAsync());
            if (postgres && expectedMessage.StartsWith("CK_", StringComparison.Ordinal))
                Assert.Contains(expectedMessage, Assert.IsType<PostgresException>(error.InnerException).ConstraintName, StringComparison.OrdinalIgnoreCase);
            else
                Assert.Contains(expectedMessage, error.InnerException!.Message, StringComparison.OrdinalIgnoreCase);
            db.ChangeTracker.Clear();
            Assert.Empty(await db.InvoiceAccrualReversals.ToArrayAsync());
        }

        async Task AssertDatabaseConstraintAsync(Func<Task> action, string expectedMessage)
        {
            if (postgres)
            {
                var error = await Assert.ThrowsAsync<PostgresException>(action);
                Assert.Equal(PostgresErrorCodes.CheckViolation, error.SqlState);
                Assert.Contains(expectedMessage, error.Message, StringComparison.OrdinalIgnoreCase);
            }
            else
            {
                var error = await Assert.ThrowsAsync<SqliteException>(action);
                Assert.Equal(19, error.SqliteErrorCode);
                Assert.Contains(expectedMessage, error.Message, StringComparison.OrdinalIgnoreCase);
            }
        }
    }
}
