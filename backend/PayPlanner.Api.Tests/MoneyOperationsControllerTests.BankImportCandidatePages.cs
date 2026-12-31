using System.Data.Common;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Responses;
using Xunit;

namespace PayPlanner.Api.Tests;

public partial class MoneyOperationsControllerTests
{
    private sealed class BankImportPageRecorder : DbCommandInterceptor
    {
        public List<string> Pages { get; } = [];

        public override ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(DbCommand command,
            CommandEventData eventData, InterceptionResult<DbDataReader> result, CancellationToken cancellationToken = default)
        {
            if (command.CommandText.Contains("BankImport.InvoiceCandidatePage", StringComparison.Ordinal))
            {
                var sql = command.CommandText;
                Assert.Contains("ORDER BY", sql);
                Assert.DoesNotContain("OFFSET", sql);
                Assert.True(sql.Contains("LIMIT 100", StringComparison.Ordinal)
                    || command.Parameters.Cast<DbParameter>().Any(parameter =>
                        parameter.Value is 100 && sql.Contains($"LIMIT {parameter.ParameterName}", StringComparison.Ordinal)), sql);
                Pages.Add(sql);
            }
            return ValueTask.FromResult(result);
        }
    }

    private static Payment BankImportPageHeader(int position, string number, decimal amount,
        string payer, PaymentType type = PaymentType.Income) => new()
        {
            // Gaps distinguish a payment ID cursor from a running count of headers.
            Id = 1000 + position * 3,
            Invoice = new Invoice { Number = number, Date = new DateTime(2026, 4, 29) },
            Account = number,
            Date = new DateTime(2026, 4, 29),
            DocumentKind = DocumentKind.Invoice,
            Type = type,
            Status = PaymentStatus.Pending,
            Amount = amount,
            CounterpartyName = payer,
        };

    private static async Task<Payment> AddBankImportPageHeadersAsync(PaymentContext db,
        string firstNumber, PaymentType type = PaymentType.Income)
    {
        db.Payments.Add(BankImportPageHeader(1, firstNumber, 8_000m, "Другой получатель", type));
        for (var position = 2; position < 205; position++)
            db.Payments.Add(BankImportPageHeader(position, $"OTHER-{position}", 1_000m, "Прочие", type));
        var tail = BankImportPageHeader(205, "7504", 8_000m, "Синтетический плательщик", type);
        db.Payments.Add(tail);
        await db.SaveChangesAsync();
        return tail;
    }

    private const string BankImportPageColumns = "Дата;Сумма;Контрагент;Назначение;Номер\n";

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task BankImportCandidatePages_OnlyTailMatchesAcrossTwoUnrelatedPages(bool byNumber)
    {
        var recorder = new BankImportPageRecorder();
        await using var db = await SqliteTestContextFactory.CreateAsync(interceptor: recorder);
        var tail = await AddBankImportPageHeadersAsync(db, "OTHER-1");
        var controller = await CreateBankImportControllerAsync(db);
        db.ChangeTracker.Clear();
        var rows = byNumber
            ? "30.04.2026;3000;Синтетический плательщик;Оплата по счету №7504;A1\n"
                + "30.04.2026;5000;Синтетический плательщик;Оплата по счету №7504;A2\n"
                + "30.04.2026;100;Синтетический плательщик;Оплата по счету №7504;A3\n"
            : "30.04.2026;8000;Синтетический плательщик;Поступление;A1\n";

        var action = await controller.ImportBankStatement(CreateFormFile(BankImportPageColumns + rows, "tail.csv"), default);

        var report = Assert.IsType<BankStatementImportResultDto>(Assert.IsType<OkObjectResult>(action.Result).Value);
        Assert.Equal(3, recorder.Pages.Count);
        Assert.Equal(byNumber ? 3 : 1, report.Created);
        Assert.Empty(report.Errors);
        var operations = await db.MoneyOperations.AsNoTracking().OrderBy(op => op.PaymentOrderNumber).ToArrayAsync();
        Assert.Equal(report.Created, operations.Length);
        Assert.All(operations.Take(byNumber ? 2 : 1), op =>
        {
            Assert.Equal(tail.InvoiceId, op.LinkedInvoiceId);
            Assert.Equal(MoneyOperationMatchStatus.Matched, op.MatchStatus);
        });
        if (byNumber)
        {
            Assert.Equal(new[] { "A1", "A2", "A3" }, report.Operations.Select(op => op.PaymentOrderNumber));
            Assert.Null(operations[2].LinkedInvoiceId);
            Assert.Equal(MoneyOperationMatchStatus.ClarificationRequired, operations[2].MatchStatus);
        }
        var paid = Assert.Single(await db.Payments.AsNoTracking().Where(payment => payment.PaidAmount > 0m).ToArrayAsync());
        Assert.Equal(tail.Id, paid.Id);
        Assert.Equal(8_000m, paid.PaidAmount);
        Assert.Empty(await db.ClientBalanceTransactions.AsNoTracking().ToArrayAsync());
    }

    [Theory]
    [InlineData(PaymentType.Income, "8000")]
    [InlineData(PaymentType.Expense, "-8000")]
    public async Task BankImportCandidatePages_FirstAndLastNumbersRemainAmbiguous(PaymentType type, string amount)
    {
        var recorder = new BankImportPageRecorder();
        await using var db = await SqliteTestContextFactory.CreateAsync(interceptor: recorder);
        await AddBankImportPageHeadersAsync(db, "7504", type);
        var controller = await CreateBankImportControllerAsync(db);
        db.ChangeTracker.Clear();

        var action = await controller.ImportBankStatement(CreateFormFile(BankImportPageColumns
            + $"30.04.2026;{amount};Синтетический плательщик;Оплата по счету №7504;B1\n", "ambiguous.csv"), default);

        Assert.IsType<OkObjectResult>(action.Result);
        Assert.Equal(3, recorder.Pages.Count);
        var movement = await db.MoneyOperations.AsNoTracking().SingleAsync();
        Assert.Null(movement.LinkedInvoiceId);
        Assert.Equal(MoneyOperationMatchStatus.ClarificationRequired, movement.MatchStatus);
        Assert.False(await db.Payments.AnyAsync(payment => payment.PaidAmount != 0m));
        Assert.Empty(await db.ClientBalanceTransactions.AsNoTracking().ToArrayAsync());
    }

    [Fact]
    public async Task BankImportCandidatePages_TailReversalPreventsFallbackToOpenInvoice()
    {
        var recorder = new BankImportPageRecorder();
        await using var db = await SqliteTestContextFactory.CreateAsync(interceptor: recorder);
        var tail = await AddBankImportPageHeadersAsync(db, "OTHER-1");
        var open = await db.Payments.OrderBy(payment => payment.Id).FirstAsync();
        open.CounterpartyName = tail.CounterpartyName;
        var contract = new Contract { Number = "SYN-REV", Date = tail.Date, Status = ContractStatus.Concluded };
        db.Contracts.Add(contract);
        await db.SaveChangesAsync();
        tail.ContractId = contract.Id;
        var document = await TerminationEvidenceTestData.AddDocumentAsync(db, contract.Id);
        var process = new ContractTerminationProcess
        {
            Id = Guid.NewGuid(),
            Version = Guid.NewGuid(),
            ContractId = contract.Id,
            TerminationDate = tail.Date,
            ConfirmationCaseId = document.ClientCaseId,
            ConfirmationDocumentId = document.Id,
            ConfirmationDocumentVersion = document.Version,
            CreatedAtUtc = DateTime.UtcNow,
            UpdatedAtUtc = DateTime.UtcNow,
        };
        db.Add(process);
        await db.SaveChangesAsync();
        db.Add(new InvoiceAccrualReversal
        {
            Id = Guid.NewGuid(),
            InvoiceId = tail.InvoiceId!.Value,
            InvoicePaymentId = tail.Id,
            TerminationProcessId = process.Id,
            BasisDocumentId = document.Id,
            BasisDocumentVersion = document.Version,
            EffectiveDate = tail.Date,
            Reason = "Расторжение",
            ActorUserId = 1,
            PostedAtUtc = DateTime.UtcNow,
            Lines = [new InvoiceAccrualReversalLine
            {
                SourcePaymentId = tail.Id, OriginalAccrualMinor = 800_000, AdjustmentMinor = -800_000,
            }],
        });
        await db.SaveChangesAsync();
        var controller = await CreateBankImportControllerAsync(db);
        db.ChangeTracker.Clear();

        var action = await controller.ImportBankStatement(CreateFormFile(BankImportPageColumns
            + "30.04.2026;8000;Синтетический плательщик;Оплата по счету №7504;C1\n", "reversal.csv"), default);

        Assert.IsType<OkObjectResult>(action.Result);
        Assert.Equal(3, recorder.Pages.Count);
        var movement = await db.MoneyOperations.AsNoTracking().SingleAsync();
        Assert.Null(movement.LinkedInvoiceId);
        Assert.Equal(MoneyOperationMatchStatus.ClarificationRequired, movement.MatchStatus);
        var late = await db.BankLateInvoiceReceipts.AsNoTracking().SingleAsync();
        Assert.Equal(movement.Id, late.MoneyOperationId);
        Assert.Equal(tail.InvoiceId, late.InvoiceId);
        Assert.False(await db.Payments.AnyAsync(payment => payment.PaidAmount != 0m));
    }

    [Theory]
    [InlineData("USD", null)]
    [InlineData("RUB", RolePermissionCatalog.Accounts)]
    [InlineData("RUB", RolePermissionCatalog.Payments)]
    public async Task BankImportCandidatePages_SkipsReadingInvoicesWhenMatchingIsUnavailable(
        string currency, string? deniedSection)
    {
        var recorder = new BankImportPageRecorder();
        await using var db = await SqliteTestContextFactory.CreateAsync(interceptor: recorder);
        db.Payments.Add(BankImportPageHeader(1, "7504", 8_000m, "Синтетический плательщик"));
        db.MoneyAccounts.Add(new MoneyAccount
        {
            Name = "Синтетический счёт",
            Source = MoneyOperationSource.Bank,
            Currency = currency,
            IsActive = true,
        });
        await db.SaveChangesAsync();
        var controller = await CreateBankImportControllerAsync(db);
        if (deniedSection is not null)
        {
            var roleId = await db.Users.Select(user => user.RoleId).SingleAsync();
            Assert.Equal(1, await db.RolePermissions.Where(role => role.RoleId == roleId && role.Section == deniedSection)
                .ExecuteUpdateAsync(set => set.SetProperty(role => role.CanEdit, false)));
        }
        db.ChangeTracker.Clear();

        var action = await controller.ImportBankStatement(CreateFormFile(BankImportPageColumns
            + "30.04.2026;8000;Синтетический плательщик;Оплата по счету №7504;D1\n", "unavailable.csv"), default);

        Assert.IsType<OkObjectResult>(action.Result);
        Assert.Empty(recorder.Pages);
        var movement = await db.MoneyOperations.AsNoTracking().SingleAsync();
        Assert.Equal(currency, movement.Currency);
        Assert.Equal(8_000m, movement.Amount);
        Assert.Null(movement.LinkedInvoiceId);
        Assert.Equal(MoneyOperationMatchStatus.ClarificationRequired, movement.MatchStatus);
        Assert.Equal(0m, (await db.Payments.AsNoTracking().SingleAsync()).PaidAmount);
    }
}
