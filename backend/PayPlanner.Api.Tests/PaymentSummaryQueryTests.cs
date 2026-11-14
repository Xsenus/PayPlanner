using System.Data.Common;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using PayPlanner.Api.Controllers.V2;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Responses;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed class PaymentSummaryQueryTests
{
    [Fact]
    public async Task Get_UsesSummaryTotalWithoutSeparatePaymentCountQuery()
    {
        var recorder = new RecordingCommandInterceptor();
        await using var connection = new SqliteConnection("Data Source=:memory:");
        await connection.OpenAsync();
        var options = new DbContextOptionsBuilder<PaymentContext>()
            .UseSqlite(connection)
            .AddInterceptors(recorder)
            .Options;
        await using var db = new PaymentContext(options);
        await db.Database.EnsureCreatedAsync();

        db.Payments.AddRange(
            CreatePayment(1, PaymentType.Income, 12_000m),
            CreatePayment(2, PaymentType.Expense, 4_500m));
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        recorder.Commands.Clear();

        var controller = new PaymentsV2Controller(db);
        var result = await controller.Get(
            from: null,
            to: null,
            clientId: null,
            caseId: null,
            excludeInstallmentParents: false,
            sortBy: "date",
            sortDir: "desc",
            page: 1,
            pageSize: 50,
            ct: CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(result.Result);
        var response = Assert.IsType<PaymentsPageResponse>(ok.Value);
        Assert.Equal(2, response.Total);
        Assert.Equal(response.Summary.Total, response.Total);
        Assert.Equal(12_000m, response.Summary.Income);
        Assert.Equal(4_500m, response.Summary.Expense);
        Assert.Equal(7_500m, response.Summary.Balance);

        var paymentCommands = recorder.Commands
            .Where(sql => sql.Contains("FROM \"Payments\"", StringComparison.Ordinal))
            .ToArray();
        Assert.Equal(2, paymentCommands.Length);
        Assert.DoesNotContain(
            recorder.Commands,
            sql => sql.Contains("FROM \"TaskJournalItems\"", StringComparison.Ordinal)
                && !sql.Contains("FROM \"Payments\"", StringComparison.Ordinal));
    }

    [Fact]
    public async Task StandaloneContractSettlement_ExcludesInvoiceReferencesAndUsesRecordedPaymentAmounts()
    {
        await using var connection = new SqliteConnection("Data Source=:memory:");
        await connection.OpenAsync();
        await using var db = new PaymentContext(new DbContextOptionsBuilder<PaymentContext>().UseSqlite(connection).Options);
        await db.Database.EnsureCreatedAsync();
        var contract = new Contract { Number = "CONTRACT-SETTLEMENT", Date = new DateTime(2026, 7, 1) };
        var invoice = new Invoice { Number = "SETTLEMENT-INVOICE", Date = contract.Date };
        db.AddRange(contract, invoice);
        await db.SaveChangesAsync();

        Payment Add(int day, PaymentType type, PaymentStatus status = PaymentStatus.Processing)
        {
            var payment = CreatePayment(day, type, 100m);
            payment.ContractId = contract.Id;
            payment.Status = status;
            payment.PaidAmount = status == PaymentStatus.Completed ? 0m : 30m;
            payment.PaidDate = payment.Date;
            db.Payments.Add(payment);
            return payment;
        }

        var partial = Add(1, PaymentType.Income);
        partial.LastPaymentDate = new DateTime(2026, 7, 3);
        var completed = Add(2, PaymentType.Income, PaymentStatus.Completed);
        var expense = Add(3, PaymentType.Expense);
        expense.LastPaymentDate = new DateTime(2026, 7, 4);
        var laterIdExpense = Add(4, PaymentType.Expense);
        laterIdExpense.LastPaymentDate = expense.LastPaymentDate;
        Add(5, PaymentType.Income).InvoiceId = invoice.Id;
        Add(6, PaymentType.Income).Account = invoice.Number;
        Add(7, PaymentType.Income).LegacyAccountNumber = invoice.Number;
        Add(8, PaymentType.Income, PaymentStatus.Cancelled);
        Add(9, PaymentType.Income).DocumentKind = DocumentKind.Accrual;
        Add(10, PaymentType.Income).ContractId = null;
        await db.SaveChangesAsync();

        var controller = new PaymentsV2Controller(db);
        var result = await controller.GetStandaloneContractSettlement(contract.Id, CancellationToken.None);
        var totals = Assert.IsAssignableFrom<IReadOnlyList<StandaloneContractPaymentSummaryDto>>(
            Assert.IsType<OkObjectResult>(result.Result).Value);
        Assert.Equal(2, totals.Count);
        Assert.Contains(new StandaloneContractPaymentSummaryDto(PaymentType.Income, 130m, new DateTime(2026, 7, 3), partial.Id), totals);
        Assert.Contains(new StandaloneContractPaymentSummaryDto(PaymentType.Expense, 60m, new DateTime(2026, 7, 4), laterIdExpense.Id), totals);

        async Task<PaymentsPageResponse> ReadPage(int page)
        {
            var action = await controller.Get(null, null, null, null, contractId: contract.Id, type: PaymentType.Income,
                sortBy: "date", sortDir: "desc", page: page, pageSize: 1, standalonePaidOnly: true);
            return Assert.IsType<PaymentsPageResponse>(Assert.IsType<OkObjectResult>(action.Result).Value);
        }

        var firstPage = await ReadPage(1);
        Assert.Equal(partial.Id, Assert.Single(firstPage.Items).Id);
        Assert.Equal(2, firstPage.Total);
        Assert.Equal(130m, firstPage.Summary.Income);
        Assert.Equal(completed.Id, Assert.Single((await ReadPage(2)).Items).Id);
    }

    private static Payment CreatePayment(int day, PaymentType type, decimal amount)
    {
        var date = new DateTime(2026, 7, day);
        return new Payment
        {
            Date = date,
            PlannedDate = date,
            Amount = amount,
            PaidAmount = 0m,
            Type = type,
            Status = PaymentStatus.Pending,
            Description = $"Платёж {day}",
            Notes = string.Empty,
            SystemNotes = string.Empty,
            CreatedAt = DateTime.UtcNow,
        };
    }

    private sealed class RecordingCommandInterceptor : DbCommandInterceptor
    {
        public List<string> Commands { get; } = [];

        public override ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(
            DbCommand command,
            CommandEventData eventData,
            InterceptionResult<DbDataReader> result,
            CancellationToken cancellationToken = default)
        {
            Commands.Add(command.CommandText);
            return base.ReaderExecutingAsync(command, eventData, result, cancellationToken);
        }
    }
}
