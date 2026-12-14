using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Npgsql;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed class CaseJournalMigrationTests
{
    private const string SqlitePrevious = "20261203153000_AddTaskObserverSubscriptions";
    private const string SqliteCurrent = "20261212024253_AddManualCaseJournals";
    private const string PostgresPrevious = "20261203153001_AddTaskObserverSubscriptionsPostgres";
    private const string PostgresCurrent = "20261212024300_AddManualCaseJournalsPostgreSql";

    [Fact]
    public async Task SqliteUpgradeAndRollback()
    {
        await using var connection = new SqliteConnection("Data Source=:memory:;Foreign Keys=True");
        await connection.OpenAsync();
        await using var db = new PaymentContext(new DbContextOptionsBuilder<PaymentContext>()
            .UseSqlite(connection).UsePayPlannerSqliteMigrations().Options);
        await VerifyUpgradeAndRollbackAsync(db, SqlitePrevious, SqliteCurrent);
    }

    [Fact]
    public void PostgreSqlSnapshotAndSql()
    {
        using var db = new PostgreSqlPaymentContext(new DbContextOptionsBuilder<PostgreSqlPaymentContext>()
            .UseNpgsql("Host=127.0.0.1;Database=unused_case_journal_schema_check").Options);
        Assert.False(db.Database.HasPendingModelChanges());
        var migrator = db.GetService<IMigrator>();
        var up = migrator.GenerateScript(PostgresPrevious, PostgresCurrent);
        var down = migrator.GenerateScript(PostgresCurrent, PostgresPrevious);
        Assert.Contains("CREATE TABLE \"CaseJournalEntries\"", up);
        Assert.Contains("CREATE TABLE \"CaseJournalRevisions\"", up);
        Assert.Contains("\"OperationId\" uuid NOT NULL", up);
        Assert.Contains("\"Amount\" numeric(14,2)", up);
        Assert.Contains("\"Balance\" numeric(14,2)", up);
        Assert.Contains("CREATE UNIQUE INDEX \"UX_CaseJournalEntries_Case_Kind_Number\"", up);
        Assert.Contains("CREATE UNIQUE INDEX \"IX_CaseJournalRevisions_EntryId_Version\"", up);
        Assert.Contains("CREATE UNIQUE INDEX \"IX_CaseJournalRevisions_OperationId\"", up);
        Assert.Contains("ON DELETE SET NULL", up);
        Assert.Contains("RAISE check_violation", down);
        Assert.Contains("DROP TABLE \"CaseJournalRevisions\"", down);
        Assert.Contains("DROP TABLE \"CaseJournalEntries\"", down);
        Assert.DoesNotContain("DROP TABLE \"ClientCases\"", down);
    }

    [Fact]
    public async Task PostgreSqlLiveUpgradeAndRollback()
    {
        await using var template = new PostgreSqlMigratedTemplate();
        await using var lease = await template.CreateDatabaseAsync("pp_case_journal_upgrade_");
        await using var db = new PostgreSqlPaymentContext(new DbContextOptionsBuilder<PostgreSqlPaymentContext>()
            .UseNpgsql(lease.ConnectionString).Options);
        await VerifyUpgradeAndRollbackAsync(db, PostgresPrevious, PostgresCurrent);
    }

    private static async Task VerifyUpgradeAndRollbackAsync(PaymentContext db, string previous, string current)
    {
        Assert.False(db.Database.HasPendingModelChanges());
        var migrator = db.GetService<IMigrator>();
        await migrator.MigrateAsync(previous);
        Assert.DoesNotContain(current, await db.Database.GetAppliedMigrationsAsync());
        var original = new ClientCase
        {
            Title = "Прежнее дело",
            Client = new Client { Name = "Прежний клиент" },
            ExecutiveWritSubmittedTo = "fssp",
            ExecutiveWritSubmittedAt = DateTime.UnixEpoch
        };
        var historical = Document(original, "original");
        ObjectAuditEvent created;
        await using (var seed = HistoricalAuditSeed.Open(db))
        {
            Assert.Equal(db.Database.GetMigrations(), seed.Database.GetMigrations());
            Assert.Null(seed.Model.FindEntityType(typeof(ObjectAuditEvent))!.FindProperty(nameof(ObjectAuditEvent.SessionId)));
            seed.Add(historical);
            await seed.SaveChangesAsync();
            created = await seed.ObjectAuditEvents.AsNoTracking().SingleAsync(item =>
                item.ObjectType == "client-case" && item.ObjectId == original.Id && item.Action == "Created");
        }
        await migrator.MigrateAsync();
        Assert.NotNull(db.Model.FindEntityType(typeof(ObjectAuditEvent))!.FindProperty(nameof(ObjectAuditEvent.SessionId)));
        var retained = await db.ObjectAuditEvents.AsNoTracking().SingleAsync(item => item.Id == created.Id);
        Assert.Null(retained.SessionId);
        Assert.Equivalent(created, retained, strict: true);
        Assert.Contains(current, await db.Database.GetAppliedMigrationsAsync());
        Assert.Empty(await db.Database.GetPendingMigrationsAsync());
        Assert.Empty(await db.CaseJournalEntries.IgnoreQueryFilters().ToArrayAsync());
        Assert.Empty(await db.CaseJournalRevisions.IgnoreQueryFilters().ToArrayAsync());
        await AssertHistoricalCaseAsync();

        var indexes = db.Database.IsSqlite()
            ? await db.Database.SqlQueryRaw<string>("""
                SELECT name AS "Value" FROM sqlite_master
                WHERE type = 'index' AND tbl_name IN ('CaseJournalEntries', 'CaseJournalRevisions')
                """).ToArrayAsync()
            : await db.Database.SqlQueryRaw<string>("""
                SELECT indexname::text AS "Value" FROM pg_indexes
                WHERE schemaname = current_schema() AND tablename IN ('CaseJournalEntries', 'CaseJournalRevisions')
                """).ToArrayAsync();
        Assert.Contains("UX_CaseJournalEntries_Case_Kind_Number", indexes);
        Assert.Contains("IX_CaseJournalRevisions_EntryId_Version", indexes);
        Assert.Contains("IX_CaseJournalRevisions_OperationId", indexes);
        Assert.Contains("IX_CaseJournalRevisions_DocumentId", indexes);

        var other = new ClientCase { Title = "Другое дело", Client = new Client { Name = "Другой клиент" } };
        var attachment = Document(other, "notice");
        db.Add(attachment);
        await db.SaveChangesAsync();
        const string number = "12345678901234";
        var tracked = Entry(other.Id, number);
        var enforcement = Entry(original.Id, number, "enforcement");
        db.AddRange(tracked, enforcement, Entry(original.Id, number), Entry(original.Id, null), Entry(original.Id, null));
        await db.SaveChangesAsync();
        tracked.CurrentVersion = 2;
        var first = Revision(tracked.Id, 1);
        first.DocumentId = attachment.Id;
        var second = Revision(tracked.Id, 2);
        var amount = Revision(enforcement.Id, 1);
        amount.Status = "partial";
        amount.Amount = 999999999999.99m;
        amount.Balance = 0.01m;
        db.AddRange(first, second, amount);
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        Assert.Equal(2, await db.CaseJournalEntries.CountAsync(item => item.NumberKey == null));
        await RejectAsync(db, Entry(other.Id, number), unique: true);
        await RejectAsync(db, Revision(tracked.Id, 2), unique: true);
        var replay = Revision(enforcement.Id, 2);
        replay.OperationId = first.OperationId;
        await RejectAsync(db, replay, unique: true);
        await RejectAsync(db, Entry(int.MaxValue, null), unique: false);
        await RejectAsync(db, Revision(int.MaxValue, 1), unique: false);
        var invalidDocument = Revision(tracked.Id, 3);
        invalidDocument.DocumentId = int.MaxValue;
        await RejectAsync(db, invalidDocument, unique: false);

        if (db.Database.IsSqlite())
        {
            var error = await Assert.ThrowsAsync<SqliteException>(() => migrator.MigrateAsync(previous));
            Assert.Equal(275, error.SqliteExtendedErrorCode); // SQLITE_CONSTRAINT_CHECK
        }
        else
        {
            var error = await Assert.ThrowsAsync<PostgresException>(() => migrator.MigrateAsync(previous));
            Assert.Equal(PostgresErrorCodes.CheckViolation, error.SqlState);
        }
        Assert.Contains(current, await db.Database.GetAppliedMigrationsAsync());
        Assert.Equal(attachment.Id, (await db.CaseJournalRevisions.AsNoTracking().SingleAsync(item => item.Id == first.Id)).DocumentId);
        var saved = await db.CaseJournalRevisions.AsNoTracking().SingleAsync(item => item.Id == amount.Id);
        Assert.Equal(amount.Amount, saved.Amount);
        Assert.Equal(amount.Balance, saved.Balance);

        await db.ClientCaseDocuments.Where(item => item.Id == attachment.Id).ExecuteDeleteAsync();
        Assert.Null((await db.CaseJournalRevisions.AsNoTracking().SingleAsync(item => item.Id == first.Id)).DocumentId);
        await db.ClientCases.Where(item => item.Id == other.Id).ExecuteDeleteAsync();
        Assert.False(await db.CaseJournalEntries.IgnoreQueryFilters().AnyAsync(item => item.Id == tracked.Id));
        Assert.False(await db.CaseJournalRevisions.IgnoreQueryFilters().AnyAsync(item => item.EntryId == tracked.Id));
        Assert.Equal(amount.Id, (await db.CaseJournalRevisions.SingleAsync()).Id);
        db.ChangeTracker.Clear();
        await db.CaseJournalEntries.IgnoreQueryFilters().ExecuteDeleteAsync();
        Assert.Empty(await db.CaseJournalRevisions.IgnoreQueryFilters().ToArrayAsync());
        await migrator.MigrateAsync(previous);
        Assert.DoesNotContain(current, await db.Database.GetAppliedMigrationsAsync());
        await AssertHistoricalCaseAsync();
        await migrator.MigrateAsync();
        Assert.Empty(await db.Database.GetPendingMigrationsAsync());
        Assert.Empty(await db.CaseJournalEntries.IgnoreQueryFilters().ToArrayAsync());
        Assert.Empty(await db.CaseJournalRevisions.IgnoreQueryFilters().ToArrayAsync());
        await AssertHistoricalCaseAsync();

        async Task AssertHistoricalCaseAsync()
        {
            var persisted = await db.ClientCases.AsNoTracking().SingleAsync(item => item.Id == original.Id);
            Assert.Equal(original.Title, persisted.Title);
            Assert.Equal(original.ClientId, persisted.ClientId);
            Assert.Equal(original.ExecutiveWritSubmittedAt, persisted.ExecutiveWritSubmittedAt);
            Assert.Equal(original.ExecutiveWritSubmittedTo, persisted.ExecutiveWritSubmittedTo);
            var document = await db.ClientCaseDocuments.AsNoTracking().SingleAsync(item => item.Id == historical.Id);
            Assert.Equal(original.Id, document.ClientCaseId);
            Assert.Equal(historical.OriginalFileName, document.OriginalFileName);
        }
    }

    private static async Task RejectAsync(PaymentContext db, object row, bool unique)
    {
        db.Add(row);
        var error = await Assert.ThrowsAsync<DbUpdateException>(() => db.SaveChangesAsync());
        db.ChangeTracker.Clear();
        if (db.Database.IsSqlite())
        {
            Assert.Equal(unique ? 2067 : 787, Assert.IsType<SqliteException>(error.InnerException).SqliteExtendedErrorCode);
        }
        else
        {
            Assert.Equal(unique ? PostgresErrorCodes.UniqueViolation : PostgresErrorCodes.ForeignKeyViolation,
                Assert.IsType<PostgresException>(error.InnerException).SqlState);
        }
    }

    private static ClientCaseDocument Document(ClientCase owner, string key) => new()
    {
        ClientCase = owner,
        DocumentKey = key,
        DocumentType = "Уведомление",
        Status = "Получен",
        OriginalFileName = $"{key}.pdf",
        StoredFileName = $"{key}.pdf",
        StoragePath = $"test/{key}.pdf"
    };

    private static CaseJournalEntry Entry(int caseId, string? number, string kind = "postal") =>
        new() { ClientCaseId = caseId, Kind = kind, NumberKey = number, CurrentVersion = 1 };

    private static CaseJournalRevision Revision(int entryId, int version) => new()
    {
        EntryId = entryId,
        Version = version,
        OperationId = Guid.NewGuid(),
        RequestHash = new string('A', 64),
        CreatedAt = DateTime.UnixEpoch,
        OccurredAt = DateTime.UnixEpoch,
        AuthorId = 1,
        AuthorName = "Автор",
        Status = "registered",
        SearchText = "УВЕДОМЛЕНИЕ"
    };
}
