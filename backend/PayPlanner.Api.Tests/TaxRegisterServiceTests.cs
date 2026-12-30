using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services.Tax;
using Xunit;

namespace PayPlanner.Api.Tests;

public class TaxRegisterServiceTests
{
    private static async Task<(PaymentContext Db, TaxRegisterService Service, int CompanyId)> CreateAsync(params IInterceptor[] interceptors)
    {
        var db = new PaymentContext(new DbContextOptionsBuilder<PaymentContext>().UseSqlite("Data Source=:memory:").AddInterceptors(interceptors).Options);
        await db.Database.OpenConnectionAsync();
        await db.Database.EnsureCreatedAsync();
        var company = new LegalEntity { ShortName = "Своя", Inn = "7707083893" };
        db.LegalEntities.Add(company);
        await db.SaveChangesAsync();
        return (db, new TaxRegisterService(db), company.Id);
    }

    private static TaxRegisterEntryInput Input(int companyId, string type = "Income", decimal amount = 1000m, string? doc = "Счёт № 1", int year = 2025, int? bankOp = null)
        => new(companyId, type, new DateTime(year, 3, 15), amount, doc, null, "Оплата", null, null, false, bankOp);

    private sealed class RejectHistorySave : SaveChangesInterceptor
    {
        public bool Enabled { get; set; }
        public override ValueTask<InterceptionResult<int>> SavingChangesAsync(DbContextEventData eventData, InterceptionResult<int> result, CancellationToken cancellationToken = default)
        {
            if (Enabled && eventData.Context!.ChangeTracker.Entries<TaxRegisterEvent>().Any(e => e.State == EntityState.Added))
                throw new InvalidOperationException("history storage failure");
            return ValueTask.FromResult(result);
        }
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task FailedHistorySave_RollsBackEntryAndCorrection(bool correction)
    {
        var failure = new RejectHistorySave();
        var (db, service, company) = await CreateAsync(failure);
        await using var _ = db;
        var original = correction ? (await service.CreateAsync(Input(company), 1, default)).Value! : null;
        if (original is not null) await service.ApproveAsync(original.Id, 1, default);
        failure.Enabled = true;
        await Assert.ThrowsAsync<InvalidOperationException>(async () =>
        {
            if (original is null) await service.CreateAsync(Input(company), 1, default);
            else await service.CorrectAsync(original.Id, "Ошибка", 1, default);
        });
        db.ChangeTracker.Clear();
        Assert.Equal(correction ? 1 : 0, await db.TaxRegisterEntries.CountAsync());
        if (original is not null)
            Assert.Null((await db.TaxRegisterEntries.SingleAsync()).CorrectedByEntryId);
    }

    private static async IAsyncEnumerable<TaxRegisterEntry> Rows(params TaxRegisterEntry[] entries)
    {
        foreach (var entry in entries)
        {
            yield return entry;
        }

        await Task.CompletedTask;
    }

    private static async Task<string> CsvAsync(params TaxRegisterEntry[] entries)
    {
        using var stream = new MemoryStream();
        await TaxRegisterExport.WriteCsvAsync(stream, Rows(entries), default);
        return System.Text.Encoding.UTF8.GetString(stream.ToArray());
    }

    [Fact]
    public async Task BankDraft_OmittedSourceCannotOverrideStatementValues()
    {
        var (db, service, company) = await CreateAsync();
        await using var _ = db;
        var operation = new BankStatementOperation
        {
            BankConnectionAccount = new BankConnectionAccount
            {
                BankConnection = new BankConnection { LegalEntityId = company, Provider = "sber" },
                ExternalAccountId = "source",
            },
            ExternalOperationId = "source-operation",
            OperationDate = new DateTime(2025, 5, 2),
            Amount = 250m,
            IsIncome = false,
        };
        db.BankStatementOperations.Add(operation);
        await db.SaveChangesAsync();
        var draft = (await service.CreateAsync(Input(company, bankOp: operation.Id), 1, default)).Value!;
        var edited = await service.UpdateDraftAsync(draft.Id, Input(company, amount: 999m), 1, default);
        Assert.True(edited.Ok);
        Assert.Equal(operation.Id, edited.Value!.BankStatementOperationId);
        Assert.Equal(250m, edited.Value.Amount);
        Assert.Equal("Expense", edited.Value.Direction);
        Assert.Equal(operation.OperationDate, edited.Value.OperationDate);
    }

    [Theory]
    [InlineData("unchanged")]
    [InlineData("account")]
    [InlineData("company")]
    [InlineData("amount")]
    [InlineData("unbooked")]
    [InlineData("date")]
    [InlineData("direction")]
    public async Task BankDraft_ApprovalRequiresTheSameBookedSourceAndFinancialFacts(string change)
    {
        var (db, service, company) = await CreateAsync();
        await using var _ = db;
        var other = new LegalEntity { ShortName = "Другая компания" };
        var connection = new BankConnection { LegalEntityId = company, Provider = "sber" };
        var account = new BankConnectionAccount { BankConnection = connection, ExternalAccountId = "source" };
        var second = new BankConnectionAccount { BankConnection = connection, ExternalAccountId = "same-company-other-account" };
        var date = new DateTime(2025, 5, 2, 16, 45, 0, DateTimeKind.Utc);
        var operation = new BankStatementOperation
        {
            BankConnectionAccount = account,
            ExternalOperationId = "approval-source",
            OperationDate = date,
            Amount = 250.25m,
            IsIncome = false,
            IsBooked = true,
        };
        db.LegalEntities.Add(other);
        db.BankConnectionAccounts.Add(second);
        db.BankStatementOperations.Add(operation);
        await db.SaveChangesAsync();
        var created = await service.CreateAsync(Input(company, bankOp: operation.Id), 1, default);
        Assert.True(created.Ok, created.Error);
        var draftId = created.Value!.Id;

        // Change persisted data without refreshing the tracked bank objects.
        var rows = db.BankStatementOperations.Where(item => item.Id == operation.Id);
        if (change != "unchanged")
        {
            var count = change switch
            {
                "account" => await rows.ExecuteUpdateAsync(set => set.SetProperty(item => item.BankConnectionAccountId, second.Id)),
                "company" => await db.BankConnections.Where(item => item.Id == connection.Id)
                    .ExecuteUpdateAsync(set => set.SetProperty(item => item.LegalEntityId, other.Id)),
                "amount" => await rows.ExecuteUpdateAsync(set => set.SetProperty(item => item.Amount, 250.26m)),
                "unbooked" => await rows.ExecuteUpdateAsync(set => set.SetProperty(item => item.IsBooked, false)),
                "date" => await rows.ExecuteUpdateAsync(set => set.SetProperty(item => item.OperationDate, date.AddDays(1))),
                "direction" => await rows.ExecuteUpdateAsync(set => set.SetProperty(item => item.IsIncome, true)),
                _ => throw new ArgumentOutOfRangeException(nameof(change)),
            };
            Assert.Equal(1, count);
        }
        var source = rows.AsNoTracking().Select(item => new
        {
            item.BankConnectionAccountId,
            item.BankConnectionAccount.BankConnection.LegalEntityId,
            item.OperationDate,
            item.Amount,
            item.IsIncome,
            item.IsBooked,
        });
        var beforeApproval = await source.SingleAsync();

        var result = await service.ApproveAsync(draftId, 7, default);

        Assert.Equal(beforeApproval, await source.SingleAsync());
        var stored = await db.TaxRegisterEntries.AsNoTracking().SingleAsync();
        Assert.Equal(draftId, stored.Id);
        Assert.Equal(company, stored.LegalEntityId);
        Assert.Equal(account.Id, stored.BankConnectionAccountId);
        Assert.Equal(operation.Id, stored.BankStatementOperationId);
        Assert.Equal(250.25m, stored.Amount);
        Assert.Equal(date.Date, stored.OperationDate);
        Assert.Equal(TaxRegisterTypes.Expense, stored.Type);
        Assert.Equal(TaxRegisterTypes.Expense, stored.Direction);
        var history = await db.TaxRegisterEvents.AsNoTracking().OrderBy(item => item.Id).Select(item => item.Action).ToArrayAsync();
        if (change == "unchanged")
        {
            Assert.True(result.Ok, result.Error);
            Assert.Equal(TaxRegisterStatuses.Approved, stored.Status);
            Assert.Equal(7, stored.ApprovedByUserId);
            Assert.NotNull(stored.ApprovedAt);
            Assert.Equal(new[] { TaxRegisterActions.Created, TaxRegisterActions.Approved }, history);
        }
        else
        {
            Assert.False(result.Ok);
            Assert.InRange(result.Status, 400, 499);
            Assert.Equal(TaxRegisterStatuses.Draft, stored.Status);
            Assert.Null(stored.ApprovedByUserId);
            Assert.Null(stored.ApprovedAt);
            Assert.Equal(new[] { TaxRegisterActions.Created }, history);
        }
    }

    [Theory]
    [InlineData("0.001")]
    [InlineData("0.004")]
    public async Task RoundedZeroAmount_IsRejected(string amount)
    {
        var (db, service, company) = await CreateAsync();
        await using var _ = db;
        var result = await service.CreateAsync(Input(company, amount: decimal.Parse(amount, System.Globalization.CultureInfo.InvariantCulture)), 1, default);
        Assert.Equal(400, result.Status);
        Assert.Empty(await db.TaxRegisterEntries.ToListAsync());
    }

    [Fact]
    public async Task Approve_RequiresDocument_AndMovesToApprovedWithHistory()
    {
        var (db, service, company) = await CreateAsync();
        await using var _ = db;
        var created = (await service.CreateAsync(Input(company, doc: null), 1, default)).Value!;

        var denied = await service.ApproveAsync(created.Id, 1, default);
        Assert.False(denied.Ok);

        await service.UpdateDraftAsync(created.Id, Input(company), 1, default);
        var approved = await service.ApproveAsync(created.Id, 7, default);

        Assert.True(approved.Ok);
        Assert.Equal(TaxRegisterStatuses.Approved, approved.Value!.Status);
        Assert.Equal(7, approved.Value.ApprovedByUserId);
        Assert.Equal(["Created", "Approved"], db.TaxRegisterEvents.OrderBy(e => e.Id).Select(e => e.Action).ToList());
    }

    [Fact]
    public async Task ApprovedEntry_CannotBeEditedOrArchived_ButCanBeCorrectedOnce()
    {
        var (db, service, company) = await CreateAsync();
        await using var _ = db;
        var entry = (await service.CreateAsync(Input(company), 1, default)).Value!;
        await service.ApproveAsync(entry.Id, 1, default);

        Assert.Equal(409, (await service.UpdateDraftAsync(entry.Id, Input(company, amount: 5m), 1, default)).Status);
        Assert.Equal(409, (await service.ArchiveAsync(entry.Id, 1, null, default)).Status);
        Assert.False((await service.CorrectAsync(entry.Id, " ", 1, default)).Ok);

        var correction = (await service.CorrectAsync(entry.Id, "Ошибка суммы", 1, default)).Value!;
        Assert.Equal(-1, correction.Sign);
        Assert.Equal(entry.Id, correction.CorrectsEntryId);
        Assert.Equal(TaxRegisterStatuses.Approved, correction.Status);
        Assert.Equal(409, (await service.CorrectAsync(entry.Id, "ещё раз", 1, default)).Status);
        Assert.Equal(409, (await service.CorrectAsync(correction.Id, "корректировку не исправить", 1, default)).Status);

        var book = await service.BuildBookAsync(company, 2025, default);
        Assert.Equal(0m, book.Totals.Income);
        Assert.Equal(2, book.Totals.Entries);
        Assert.Equal(1000m, (await db.TaxRegisterEntries.FindAsync(entry.Id))!.Amount);
    }

    [Fact]
    public async Task Book_CountsOnlyApprovedEntriesOfYear_WithSignedTotals()
    {
        var (db, service, company) = await CreateAsync();
        await using var _ = db;
        var income = (await service.CreateAsync(Input(company, "Income", 1000m), 1, default)).Value!;
        var expense = (await service.CreateAsync(Input(company, "Expense", 300.555m), 1, default)).Value!;
        await service.CreateAsync(Input(company, "Income", 999m), 1, default); // черновик
        await service.CreateAsync(Input(company, "Income", 777m, year: 2024), 1, default);
        await service.ApproveAsync(income.Id, 1, default);
        await service.ApproveAsync(expense.Id, 1, default);

        var book = await service.BuildBookAsync(company, 2025, default);

        Assert.Equal(1000m, book.Totals.Income);
        Assert.Equal(300.56m, book.Totals.Expense);
        Assert.Equal(699.44m, book.Totals.TaxBase);
        Assert.Equal(2, book.Entries.Count);
        var streamed = new List<TaxRegisterEntry>();
        await foreach (var row in service.StreamBookEntriesAsync(company, 2025, default)) streamed.Add(row);
        Assert.Equal(book.Entries.Select(e => e.Id), streamed.Select(e => e.Id));
        var csv = await CsvAsync(streamed.ToArray());
        Assert.Contains("Итого доходов;1000.00", csv);
        var page = await service.GetBookPageAsync(company, 2025, 1, 1, default);
        Assert.Equal(book.Totals, page.Totals);
        Assert.Single(page.Entries);
    }

    [Fact]
    public async Task BankOperation_GivesAtMostOneEntry_AndTakesValuesFromStatement()
    {
        var (db, service, company) = await CreateAsync();
        await using var _ = db;
        var connection = new BankConnection { LegalEntityId = company, Provider = "sber" };
        var account = new BankConnectionAccount { BankConnection = connection, ExternalAccountId = "a", AccountNumber = "40702810200000000001" };
        var operation = new BankStatementOperation { BankConnectionAccount = account, ExternalOperationId = "op1", OperationDate = new DateTime(2025, 5, 2), Amount = 250m, IsIncome = false };
        var pending = new BankStatementOperation { BankConnectionAccount = account, ExternalOperationId = "op2", OperationDate = new DateTime(2025, 5, 3), Amount = 10m, IsIncome = true, IsBooked = false };
        db.BankStatementOperations.AddRange(operation, pending);
        await db.SaveChangesAsync();

        var first = await service.CreateAsync(Input(company, "Income", 1m, bankOp: operation.Id), 1, default);
        var second = await service.CreateAsync(Input(company, bankOp: operation.Id), 1, default);
        var notBooked = await service.CreateAsync(Input(company, bankOp: pending.Id), 1, default);

        Assert.True(first.Ok);
        Assert.Equal("Expense", first.Value!.Type);
        Assert.Equal(250m, first.Value.Amount);
        Assert.Equal(new DateTime(2025, 5, 2), first.Value.OperationDate);
        Assert.Equal(409, second.Status);
        Assert.Equal(409, notBooked.Status);
    }

    [Fact]
    public async Task ClosedYear_BlocksApprovalCreationAndCorrection_AndRequiresNoDrafts()
    {
        var (db, service, company) = await CreateAsync();
        await using var _ = db;
        var approved = (await service.CreateAsync(Input(company), 1, default)).Value!;
        await service.ApproveAsync(approved.Id, 1, default);
        var draft = (await service.CreateAsync(Input(company), 1, default)).Value!;

        Assert.Equal(409, (await service.CloseYearAsync(company, 2025, 1, default)).Status);
        await service.ArchiveAsync(draft.Id, 1, "лишняя", default);
        var closed = await service.CloseYearAsync(company, 2025, 1, default);

        Assert.True(closed.Ok);
        Assert.Equal(64, closed.Value!.DataHash.Length);
        Assert.Equal(409, (await service.CreateAsync(Input(company), 1, default)).Status);
        Assert.Equal(409, (await service.CorrectAsync(approved.Id, "поздно", 1, default)).Status);
        Assert.Equal(409, (await service.CloseYearAsync(company, 2025, 1, default)).Status);
        Assert.True((await service.BuildBookAsync(company, 2025, default)).IsClosed);
    }

    [Fact]
    public async Task Create_RejectsBadInput()
    {
        var (db, service, company) = await CreateAsync();
        await using var _ = db;

        Assert.False((await service.CreateAsync(Input(company, "Transfer"), 1, default)).Ok);
        Assert.False((await service.CreateAsync(Input(company, amount: 0m), 1, default)).Ok);
        Assert.Equal(404, (await service.CreateAsync(Input(999), 1, default)).Status);
    }

    [Fact]
    public async Task Csv_NeutralisesFormulaInjection()
    {
        var entry = new TaxRegisterEntry { Id = 1, OperationDate = new DateTime(2025, 1, 1), Direction = "Income", Amount = 1m, Sign = 1, DocumentRef = "=HYPERLINK(\"x\")", Description = "a;b" };
        var csv = await CsvAsync(entry);

        Assert.Contains("\"'=HYPERLINK(\"\"x\"\")\"", csv);
        Assert.Contains("\"a;b\"", csv);
    }

    [Fact]
    public async Task Journal_ListsEventsOfCompanyWithFiltersAndPaging()
    {
        var (db, service, company) = await CreateAsync();
        await using var _ = db;
        var first = (await service.CreateAsync(Input(company), 1, default)).Value!;
        await service.ApproveAsync(first.Id, 1, default);
        await service.CreateAsync(Input(company, "Expense", 50m), 1, default);

        var all = await service.GetJournalAsync(company, null, null, null, 1, 50, default);
        var approvals = await service.GetJournalAsync(company, null, null, "Approved", 1, 50, default);
        var paged = await service.GetJournalAsync(company, null, null, null, 2, 2, default);
        var foreign = await service.GetJournalAsync(company + 1, null, null, null, 1, 50, default);

        Assert.Equal(3, all.Total);
        Assert.Single(approvals.Items);
        Assert.Equal(1000m, approvals.Items[0].SignedAmount);
        Assert.Single(paged.Items);
        Assert.Equal(3, paged.Total);
        Assert.Equal(0, foreign.Total);
    }

    [Fact]
    public async Task DatabaseRefusesSecondCorrectionOfSameEntry()
    {
        var (db, service, company) = await CreateAsync();
        await using var _ = db;
        var entry = (await service.CreateAsync(Input(company), 1, default)).Value!;
        await service.ApproveAsync(entry.Id, 1, default);
        await service.CorrectAsync(entry.Id, "первая", 1, default);

        db.TaxRegisterEntries.Add(new TaxRegisterEntry { LegalEntityId = company, OperationDate = new DateTime(2025, 3, 15), Amount = 1m, Type = "Correction", Direction = "Income", Sign = -1, Status = "Approved", CorrectsEntryId = entry.Id });

        await Assert.ThrowsAsync<DbUpdateException>(() => db.SaveChangesAsync());
    }

    [Fact]
    public async Task Xlsx_ContainsRowsTotalsAndEscapesText()
    {
        System.Text.Encoding.RegisterProvider(System.Text.CodePagesEncodingProvider.Instance);
        var entry = new TaxRegisterEntry { Id = 1, OperationDate = new DateTime(2025, 1, 1), Direction = "Income", Amount = 12.5m, Sign = 1, DocumentRef = "=A1 & <b>", Description = "x\u0001y 📄" };
        using var stream = new MemoryStream();
        await TaxRegisterExport.WriteXlsxAsync(stream, 2025, Rows(entry), default);
        var bytes = stream.ToArray();

        using var reader = ExcelDataReader.ExcelReaderFactory.CreateReader(new MemoryStream(bytes));
        var rows = new List<string?[]>();
        while (reader.Read())
        {
            rows.Add(Enumerable.Range(0, reader.FieldCount).Select(i => Convert.ToString(reader.GetValue(i), System.Globalization.CultureInfo.InvariantCulture)).ToArray());
        }

        Assert.Equal("Книга доходов и расходов, 2025 год", rows[0][0]);
        Assert.Equal("12.5", rows[2][4]);
        Assert.Equal("=A1 & <b>", rows[2][5]);
        Assert.Equal("xy 📄", rows[2][6]);
        Assert.Equal("Разность", rows[^1][3]);
    }
}

public class TaxRegisterStreamingTests
{
    [Fact]
    public async Task LargeYear_IsReadInBatches_TotalsMatchAndYearHashIsStableAcrossBatches()
    {
        var sqlite = new Microsoft.Data.Sqlite.SqliteConnection("Data Source=:memory:");
        await sqlite.OpenAsync();
        await using var db = new PaymentContext(new DbContextOptionsBuilder<PaymentContext>().UseSqlite(sqlite).Options);
        await db.Database.EnsureCreatedAsync();
        var company = new LegalEntity { ShortName = "Своя", Inn = "7707083893" };
        db.LegalEntities.Add(company);
        await db.SaveChangesAsync();
        for (var i = 0; i < 2300; i++)
        {
            db.TaxRegisterEntries.Add(new TaxRegisterEntry
            {
                LegalEntityId = company.Id,
                OperationDate = new DateTime(2025, 1, 1).AddDays(i % 300),
                Type = i % 3 == 0 ? "Expense" : "Income",
                Direction = i % 3 == 0 ? "Expense" : "Income",
                Amount = 10.01m,
                Sign = 1,
                DocumentRef = "Док " + i,
                Status = "Approved",
            });
        }

        await db.SaveChangesAsync();
        var service = new TaxRegisterService(db);

        var ids = new List<int>();
        await foreach (var entry in service.StreamBookEntriesAsync(company.Id, 2025, default)) ids.Add(entry.Id);
        var page = await service.GetBookPageAsync(company.Id, 2025, 3, 1000, default);
        var closed = await service.CloseYearAsync(company.Id, 2025, 1, default);

        Assert.Equal(2300, ids.Count);
        Assert.Equal(ids.Count, ids.Distinct().Count());
        Assert.Equal(2300, page.Totals.Entries);
        Assert.Equal(1533 * 10.01m, page.Totals.Income);
        Assert.Equal(767 * 10.01m, page.Totals.Expense);
        Assert.Equal(300, page.Entries.Count);
        var all = await db.TaxRegisterEntries.AsNoTracking().Where(e => e.Status == "Approved").ToListAsync();
        var inv = System.Globalization.CultureInfo.InvariantCulture;
        var expected = Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(string.Join('\n',
            all.OrderBy(e => e.Id).Select(e => string.Join('|', e.Id.ToString(inv), e.OperationDate.ToString("yyyy-MM-dd", inv), e.Direction,
                e.Sign.ToString(inv), e.Amount.ToString("0.00", inv), e.DocumentRef ?? string.Empty))))));
        Assert.Equal(expected, closed.Value!.DataHash);
    }
}
