using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed class ContractTerminationProcessMigrationTests(PostgreSqlMigratedTemplate template) : IClassFixture<PostgreSqlMigratedTemplate>
{
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task FinalActDeadlineUpgradeAndRollbackRetainArchivedDelivery(bool postgres)
    {
        await using var database = postgres ? await template.CreateDatabaseAsync("pp_term_final_deadline_") : null;
        await using var sqlite = postgres ? null : new SqliteConnection("Data Source=:memory:");
        if (sqlite is not null) await sqlite.OpenAsync();
        await using PaymentContext db = postgres
            ? new PostgreSqlPaymentContext(new DbContextOptionsBuilder<PostgreSqlPaymentContext>().UseNpgsql(database!.ConnectionString).Options)
            : new PaymentContext(new DbContextOptionsBuilder<PaymentContext>().UseSqlite(sqlite!).UsePayPlannerSqliteMigrations().Options);
        var previous = postgres ? "20261201214502_TrackTerminationRefundEscalationPostgres" : "20261201214455_TrackTerminationRefundEscalation";
        await db.Database.MigrateAsync(previous);
        var contract = new Contract { Number = "SYN-TERM-FINAL-DEADLINE", Date = DateTime.UnixEpoch, Status = ContractStatus.Terminated };
        await HistoricalAuditSeed.InsertAsync(db, contract);
        var draft = Draft(contract.Id, "Синтетическое закрытие");
        draft.CompletedAtUtc = DateTime.UnixEpoch.AddDays(1);
        await TerminationEvidenceTestData.InsertLegacyProcessAsync(db, draft);
        var attemptId = Guid.NewGuid();
        var pdf = "%PDF-1.4 synthetic"u8.ToArray();
        var sentAt = DateTime.UnixEpoch.AddDays(2);
        await db.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO "ContractTerminationFinalActDeliveries"
                ("ProcessId", "AttemptId", "Recipient", "State", "ContentSha256", "Pdf", "RequestedByUserId", "RequestedAtUtc", "CheckedAtUtc")
            VALUES ({draft.Id}, {attemptId}, {"synthetic@example.test"}, {ContractTerminationReconciliationEmail.Sent},
                {new string('A', 64)}, {pdf}, {1}, {TerminationEvidenceTestData.LegacyUtcTimestamp(db, sentAt)},
                {TerminationEvidenceTestData.LegacyUtcTimestamp(db, sentAt)})
            """);
        await db.Database.MigrateAsync();
        Assert.False(db.Database.HasPendingModelChanges());
        var current = await db.ContractTerminationFinalActDeliveries.SingleAsync();
        Assert.Equal(attemptId, current.AttemptId);
        Assert.Equal(pdf, current.Pdf);
        Assert.Null(current.SignatureDueAtUtc);
        Assert.Null(await db.ContractTerminationProcesses.Select(item => item.FinalActSendDueAtUtc).SingleAsync());
        current.SignatureDueAtUtc = sentAt.AddDays(7);
        (await db.ContractTerminationProcesses.SingleAsync()).FinalActSendDueAtUtc = sentAt.AddDays(1);
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        await db.Database.MigrateAsync(previous);
        await db.Database.MigrateAsync();
        var restored = await db.ContractTerminationFinalActDeliveries.SingleAsync();
        Assert.Equal(attemptId, restored.AttemptId);
        Assert.Equal(pdf, restored.Pdf);
        Assert.Equal(sentAt, restored.CheckedAtUtc);
        Assert.Null(restored.SignatureDueAtUtc);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task FinalActDeliveryUpgradeRetainsClosedDraftAndPreventsLossOfSentPdf(bool postgres)
    {
        await using var database = postgres ? await template.CreateDatabaseAsync("pp_term_final_delivery_") : null;
        await using var sqlite = postgres ? null : new SqliteConnection("Data Source=:memory:");
        if (sqlite is not null) await sqlite.OpenAsync();
        await using PaymentContext db = postgres
            ? new PostgreSqlPaymentContext(new DbContextOptionsBuilder<PostgreSqlPaymentContext>().UseNpgsql(database!.ConnectionString).Options)
            : new PaymentContext(new DbContextOptionsBuilder<PaymentContext>().UseSqlite(sqlite!).UsePayPlannerSqliteMigrations().Options);
        var previous = postgres ? "20261201192539_RecordTerminationContractOffsetPostgres" : "20261201192532_RecordTerminationContractOffset";
        await db.Database.MigrateAsync(previous);
        var contract = new Contract { Number = "SYN-TERM-FINAL-EMAIL", Date = new DateTime(2026, 5, 1), Status = ContractStatus.Terminated };
        await HistoricalAuditSeed.InsertAsync(db, contract);
        var draft = Draft(contract.Id, "Синтетическое закрытие");
        draft.CompletedAtUtc = DateTime.UnixEpoch.AddDays(1);
        await TerminationEvidenceTestData.InsertLegacyProcessAsync(db, draft);
        await db.Database.MigrateAsync();
        Assert.False(db.Database.HasPendingModelChanges());
        Assert.Equal(draft.Id, await db.ContractTerminationProcesses.Select(item => item.Id).SingleAsync());
        Assert.Empty(await db.ContractTerminationFinalActDeliveries.ToArrayAsync());

        var pdf = "%PDF-1.4 synthetic"u8.ToArray();
        db.Add(new ContractTerminationFinalActDelivery
        {
            ProcessId = draft.Id,
            AttemptId = Guid.NewGuid(),
            Recipient = "final@example.test",
            State = ContractTerminationReconciliationEmail.Sent,
            ContentSha256 = new string('A', 64),
            Pdf = pdf,
            RequestedByUserId = 1,
            RequestedAtUtc = DateTime.UnixEpoch.AddDays(2),
            CheckedAtUtc = DateTime.UnixEpoch.AddDays(2).AddSeconds(1),
        });
        await db.SaveChangesAsync();
        if (postgres)
        {
            var rollback = await Assert.ThrowsAsync<PostgresException>(() => db.Database.MigrateAsync(previous));
            Assert.Equal(PostgresErrorCodes.CheckViolation, rollback.SqlState);
        }
        else
        {
            var rollback = await Assert.ThrowsAsync<SqliteException>(() => db.Database.MigrateAsync(previous));
            Assert.Equal(19, rollback.SqliteErrorCode);
        }
        Assert.Equal(pdf, await db.ContractTerminationFinalActDeliveries.Select(item => item.Pdf).SingleAsync());
    }

    [Theory]
    [InlineData(false, false)]
    [InlineData(false, true)]
    [InlineData(true, false)]
    [InlineData(true, true)]
    public async Task CleanAndUpgradeEnforceOneActiveDraftAndPreserveHistory(bool postgres, bool upgrade)
    {
        await using var database = postgres ? await template.CreateDatabaseAsync("pp_term_process_migration_") : null;
        await using var sqlite = postgres ? null : new SqliteConnection("Data Source=:memory:");
        if (sqlite is not null) await sqlite.OpenAsync();
        await using PaymentContext db = postgres
            ? new PostgreSqlPaymentContext(new DbContextOptionsBuilder<PostgreSqlPaymentContext>().UseNpgsql(database!.ConnectionString).Options)
            : new PaymentContext(new DbContextOptionsBuilder<PaymentContext>().UseSqlite(sqlite!).UsePayPlannerSqliteMigrations().Options);
        var previous = postgres ? "20261111140010_AddActAnnualNumberingPostgreSql" : "20261111140000_AddActAnnualNumbering";
        if (upgrade) await db.Database.MigrateAsync(previous);
        else await db.Database.MigrateAsync();

        var contract = new Contract
        {
            Number = "SYN-TERM-PROCESS",
            Date = new DateTime(2026, 5, 1),
            Status = ContractStatus.Concluded,
            Amount = 100_000m,
        };
        await using var previousSchema = upgrade ? HistoricalAuditSeed.Open(db) : null;
        var seed = previousSchema ?? db;
        seed.Contracts.Add(contract);
        await seed.SaveChangesAsync();
        seed.ChangeTracker.Clear();
        if (upgrade) await db.Database.MigrateAsync();

        Assert.False(db.Database.HasPendingModelChanges());
        var preserved = await db.Contracts.AsNoTracking().SingleAsync(item => item.Id == contract.Id);
        Assert.Equal(ContractStatus.Concluded, preserved.Status);
        Assert.Equal(100_000m, preserved.Amount);
        Assert.Empty(await db.ContractTerminationProcesses.ToArrayAsync());

        var first = Draft(contract.Id, "Условия первого черновика");
        db.Add(first);
        await db.SaveChangesAsync();
        db.Add(Draft(contract.Id, "Дубликат активного черновика"));
        await Assert.ThrowsAsync<DbUpdateException>(() => db.SaveChangesAsync());
        db.ChangeTracker.Clear();

        var completed = await db.ContractTerminationProcesses.SingleAsync();
        completed.CompletedAtUtc = DateTime.UnixEpoch.AddDays(1);
        await db.SaveChangesAsync();
        db.Add(Draft(contract.Id, "Новый черновик после завершения"));
        await db.SaveChangesAsync();
        if (postgres)
        {
            var error = await Assert.ThrowsAsync<PostgresException>(() => db.Database.MigrateAsync(previous));
            Assert.Equal(PostgresErrorCodes.CheckViolation, error.SqlState);
        }
        else
        {
            var error = await Assert.ThrowsAsync<SqliteException>(() => db.Database.MigrateAsync(previous));
            Assert.Equal(19, error.SqliteErrorCode);
        }
        db.ChangeTracker.Clear();
        await db.Database.MigrateAsync();
        Assert.False(db.Database.HasPendingModelChanges());
        var rows = await db.ContractTerminationProcesses.AsNoTracking().ToArrayAsync();
        Assert.Equal(2, rows.Length);
        Assert.Equal(first.Id, Assert.Single(rows, row => row.CompletedAtUtc.HasValue).Id);
        Assert.Equal("Новый черновик после завершения", Assert.Single(rows, row => row.CompletedAtUtc == null).Terms);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task WrittenConfirmationUpgradeRetainsExistingDraftAndProtectsItsDocument(bool postgres)
    {
        await using var database = postgres ? await template.CreateDatabaseAsync("pp_term_evidence_migration_") : null;
        await using var sqlite = postgres ? null : new SqliteConnection("Data Source=:memory:");
        if (sqlite is not null) await sqlite.OpenAsync();
        await using PaymentContext db = postgres
            ? new PostgreSqlPaymentContext(new DbContextOptionsBuilder<PostgreSqlPaymentContext>().UseNpgsql(database!.ConnectionString).Options)
            : new PaymentContext(new DbContextOptionsBuilder<PaymentContext>().UseSqlite(sqlite!).UsePayPlannerSqliteMigrations().Options);
        var previous = postgres ? "20261130180407_AddContractTerminationProcessesPostgreSql" : "20261130180400_AddContractTerminationProcesses";
        // Seed a real previous-schema draft without referencing the new columns.
        await db.Database.MigrateAsync(previous);
        var contract = new Contract { Number = "SYN-EVIDENCE-MIGRATION", Date = new DateTime(2026, 5, 1) };
        await HistoricalAuditSeed.InsertAsync(db, contract);
        var draftId = Guid.NewGuid();
        await db.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO "ContractTerminationProcesses"
                ("Id", "ContractId", "Version", "Step", "Terms", "SourceSnapshotJson", "CreatedAtUtc", "UpdatedAtUtc")
            VALUES ({draftId}, {contract.Id}, {Guid.NewGuid()}, {"Conditions"}, {"Прежние условия"}, {"{}"}, '1970-01-01 00:00:00', '1970-01-01 00:00:00')
            """);
        await db.Database.MigrateAsync();
        var draft = await db.ContractTerminationProcesses.SingleAsync(item => item.Id == draftId);
        Assert.Equal("Прежние условия", draft.Terms);
        Assert.Null(draft.ConfirmationDocumentId);
        Assert.Null(draft.InstallmentDecisionPlanJson);
        var evidence = await TerminationEvidenceTestData.AddDocumentAsync(db, contract.Id);
        draft.ConfirmationDocumentId = evidence.Id;
        draft.ConfirmationCaseId = evidence.ClientCaseId;
        draft.ConfirmationDocumentVersion = evidence.Version;
        const string plan = """{"Source":"synthetic","Decisions":[{"PaymentId":42,"Action":"Suspend"}]}""";
        draft.InstallmentDecisionPlanJson = plan;
        var pause = new InvoiceInstallmentSuspension
        {
            Id = Guid.NewGuid(),
            InvoiceId = 72,
            RepresentativePaymentId = 42,
            ContractId = contract.Id,
            ProcessId = draft.Id,
            SuspendedAtUtc = DateTime.UnixEpoch,
        };
        db.InvoiceInstallmentSuspensions.Add(pause);
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        if (postgres)
        {
            var deletion = await Assert.ThrowsAsync<PostgresException>(() =>
                db.ClientCaseDocuments.Where(item => item.Id == evidence.Id).ExecuteDeleteAsync());
            Assert.Equal(PostgresErrorCodes.ForeignKeyViolation, deletion.SqlState);
            var revert = await Assert.ThrowsAsync<PostgresException>(() => db.Database.MigrateAsync(previous));
            Assert.Equal(PostgresErrorCodes.CheckViolation, revert.SqlState);
        }
        else
        {
            var deletion = await Assert.ThrowsAsync<SqliteException>(() =>
                db.ClientCaseDocuments.Where(item => item.Id == evidence.Id).ExecuteDeleteAsync());
            Assert.Equal(19, deletion.SqliteErrorCode);
            var revert = await Assert.ThrowsAsync<SqliteException>(() => db.Database.MigrateAsync(previous));
            Assert.Equal(19, revert.SqliteErrorCode);
        }
        await db.Database.MigrateAsync();
        Assert.False(db.Database.HasPendingModelChanges());
        var retained = await db.ContractTerminationProcesses.AsNoTracking().SingleAsync();
        Assert.Equal(evidence.Id, retained.ConfirmationDocumentId);
        Assert.Equal(plan, retained.InstallmentDecisionPlanJson);
        Assert.Equal(pause.Id, (await db.InvoiceInstallmentSuspensions.AsNoTracking().SingleAsync()).Id);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ReconciliationEscalationUpgradePreservesSignatureAndProtectsEscalationHistory(bool postgres)
    {
        await using var database = postgres ? await template.CreateDatabaseAsync("pp_term_escalation_migration_") : null;
        await using var sqlite = postgres ? null : new SqliteConnection("Data Source=:memory:");
        if (sqlite is not null) await sqlite.OpenAsync();
        await using PaymentContext db = postgres
            ? new PostgreSqlPaymentContext(new DbContextOptionsBuilder<PostgreSqlPaymentContext>().UseNpgsql(database!.ConnectionString).Options)
            : new PaymentContext(new DbContextOptionsBuilder<PaymentContext>().UseSqlite(sqlite!).UsePayPlannerSqliteMigrations().Options);
        var previous = postgres ? "20261201014009_TrackClientReconciliationSignaturePostgres" : "20261201014000_TrackClientReconciliationSignature";
        await db.Database.MigrateAsync(previous);
        var stamp = DateTime.UnixEpoch.AddDays(3);
        var receipt = new MoneyOperation
        {
            Source = MoneyOperationSource.Bank,
            Direction = MoneyOperationDirection.Income,
            Date = stamp,
            Amount = 100m,
            LateInvoiceReceipt = new BankLateInvoiceReceipt(),
        };
        var refund = new MoneyOperation
        {
            Source = MoneyOperationSource.Bank,
            Direction = MoneyOperationDirection.Expense,
            Date = stamp,
            Amount = 100m,
        };
        var task = new TaskJournalItem { Title = "Ожидается подпись", ObjectName = "Тестовый акт", DueAt = stamp };
        await HistoricalAuditSeed.InsertAsync(db, receipt, refund);
        await TaskMigrationTestData.InsertHistoricalTaskAsync(db, task);
        var archive = new ClientReconciliationVersion
        {
            Id = Guid.NewGuid(),
            ClientId = 1,
            CompanyId = 1,
            ContractId = 1,
            ReceiptId = receipt.Id,
            RefundId = refund.Id,
            PeriodFrom = DateOnly.FromDateTime(stamp),
            PeriodTo = DateOnly.FromDateTime(stamp),
            ContentSha256 = new string('A', 64),
            Pdf = [1],
            PreparedByUserId = 1,
            PreparedAtUtc = stamp,
        };
        db.Add(archive);
        await db.SaveChangesAsync();
        await db.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO "ClientReconciliationSignatures" ("VersionId", "TaskId") VALUES ({archive.Id}, {task.Id})
            """);

        await db.Database.MigrateAsync();
        Assert.False(db.Database.HasPendingModelChanges());
        var signature = await db.ClientReconciliationSignatures.SingleAsync();
        Assert.Equal(task.Id, signature.TaskId);
        Assert.Null(signature.EscalatedAtUtc);
        Assert.Null(signature.EscalationTaskId);
        signature.EscalatedAtUtc = stamp;
        signature.EscalationTask = new TaskJournalItem { Title = "Проверить просрочку", ObjectName = task.ObjectName, DueAt = stamp };
        await db.SaveChangesAsync();
        await db.TaskJournalItems.Where(item => item.Id == signature.EscalationTaskId).ExecuteDeleteAsync();
        db.ChangeTracker.Clear();
        var retained = await db.ClientReconciliationSignatures.AsNoTracking().SingleAsync();
        Assert.Null(retained.EscalationTaskId);
        Assert.Equal(stamp, retained.EscalatedAtUtc);
        if (postgres)
        {
            var revert = await Assert.ThrowsAsync<PostgresException>(() => db.Database.MigrateAsync(previous));
            Assert.Equal(PostgresErrorCodes.CheckViolation, revert.SqlState);
        }
        else
        {
            var revert = await Assert.ThrowsAsync<SqliteException>(() => db.Database.MigrateAsync(previous));
            Assert.Equal(19, revert.SqliteErrorCode);
        }
        Assert.Equal(stamp, (await db.ClientReconciliationSignatures.AsNoTracking().SingleAsync()).EscalatedAtUtc);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task TerminationReconciliationArchiveUpgradeRetainsDraftAndProtectsSavedPdf(bool postgres)
    {
        await using var database = postgres ? await template.CreateDatabaseAsync("pp_term_archive_migration_") : null;
        await using var sqlite = postgres ? null : new SqliteConnection("Data Source=:memory:");
        if (sqlite is not null) await sqlite.OpenAsync();
        await using PaymentContext db = postgres
            ? new PostgreSqlPaymentContext(new DbContextOptionsBuilder<PostgreSqlPaymentContext>().UseNpgsql(database!.ConnectionString).Options)
            : new PaymentContext(new DbContextOptionsBuilder<PaymentContext>().UseSqlite(sqlite!).UsePayPlannerSqliteMigrations().Options);
        var previous = postgres ? "20261201022156_EscalateClientReconciliationSignaturePostgres" : "20261201022148_EscalateClientReconciliationSignature";
        await db.Database.MigrateAsync(previous);
        var contract = new Contract { Number = "ТЕСТ-АРХИВ-МИГРАЦИЯ", Date = new DateTime(2026, 5, 1) };
        await HistoricalAuditSeed.InsertAsync(db, contract);
        var draft = Draft(contract.Id, "Условия до обновления");
        await SeedPreviousDraftAsync(db, draft);
        db.ChangeTracker.Clear();

        await db.Database.MigrateAsync();
        Assert.False(db.Database.HasPendingModelChanges());
        Assert.Equal(draft.Terms, (await db.ContractTerminationProcesses.AsNoTracking().SingleAsync(item => item.Id == draft.Id)).Terms);
        var version = new ContractTerminationReconciliationVersion
        {
            Id = Guid.NewGuid(),
            ProcessId = draft.Id,
            CompanyId = 1,
            ClientId = 2,
            PeriodFrom = new DateOnly(2026, 5, 1),
            PeriodTo = new DateOnly(2026, 5, 31),
            ContentSha256 = new string('A', 64),
            SnapshotJson = "{}",
            Pdf = "%PDF-1.4 test"u8.ToArray(),
            PreparedByUserId = 3,
            PreparedAtUtc = DateTime.UnixEpoch,
        };
        db.Add(version);
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        await Assert.ThrowsAnyAsync<System.Data.Common.DbException>(() => db.ContractTerminationProcesses
            .Where(item => item.Id == draft.Id).ExecuteDeleteAsync());
        if (postgres)
        {
            var blocked = await Assert.ThrowsAsync<PostgresException>(() => db.Database.MigrateAsync(previous));
            Assert.Equal(PostgresErrorCodes.CheckViolation, blocked.SqlState);
        }
        else
        {
            var blocked = await Assert.ThrowsAsync<SqliteException>(() => db.Database.MigrateAsync(previous));
            Assert.Equal(19, blocked.SqliteErrorCode);
        }
        Assert.Equal(version.Pdf, (await db.ContractTerminationReconciliationVersions.AsNoTracking()
            .SingleAsync(item => item.Id == version.Id)).Pdf);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task TerminationReconciliationEmailUpgradePreservesArchivedPdfAndPreventsLosingSendHistory(bool postgres)
    {
        await using var database = postgres ? await template.CreateDatabaseAsync("pp_term_mail_migration_") : null;
        await using var sqlite = postgres ? null : new SqliteConnection("Data Source=:memory:");
        if (sqlite is not null) await sqlite.OpenAsync();
        await using PaymentContext db = postgres
            ? new PostgreSqlPaymentContext(new DbContextOptionsBuilder<PostgreSqlPaymentContext>().UseNpgsql(database!.ConnectionString).Options)
            : new PaymentContext(new DbContextOptionsBuilder<PaymentContext>().UseSqlite(sqlite!).UsePayPlannerSqliteMigrations().Options);

        var previous = postgres ? "20261201031749_ArchiveContractTerminationReconciliationPostgres" : "20261201031740_ArchiveContractTerminationReconciliation";
        await db.Database.MigrateAsync(previous);
        var contract = new Contract { Number = "ТЕСТ-ПОЧТА-СВЕРКИ", Date = new DateTime(2026, 5, 1) };
        await HistoricalAuditSeed.InsertAsync(db, contract);
        var draft = Draft(contract.Id, "Условия до добавления почты");
        await SeedPreviousDraftAsync(db, draft);
        var version = new ContractTerminationReconciliationVersion
        {
            Id = Guid.NewGuid(),
            ProcessId = draft.Id,
            CompanyId = 1,
            ClientId = 2,
            PeriodFrom = new DateOnly(2026, 5, 1),
            PeriodTo = new DateOnly(2026, 5, 31),
            ContentSha256 = new string('B', 64),
            SnapshotJson = "{}",
            Pdf = "%PDF-1.4 before email"u8.ToArray(),
            PreparedByUserId = 3,
            PreparedAtUtc = DateTime.UnixEpoch,
        };
        db.Add(version);
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        await db.Database.MigrateAsync();
        Assert.False(db.Database.HasPendingModelChanges());
        var existing = await db.ContractTerminationReconciliationVersions.AsNoTracking().Include(item => item.EmailDelivery)
            .SingleAsync(item => item.Id == version.Id);
        Assert.Null(existing.EmailDelivery);
        Assert.Equal(version.Pdf, existing.Pdf);
        var delivery = new ContractTerminationReconciliationEmail
        {
            VersionId = version.Id,
            AttemptId = Guid.NewGuid(),
            Recipient = "migration@example.test",
            State = "Sent",
            RequestedByUserId = 3,
            RequestedAtUtc = DateTime.UnixEpoch,
            CheckedAtUtc = DateTime.UnixEpoch,
        };
        db.Add(delivery);
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        await Assert.ThrowsAnyAsync<System.Data.Common.DbException>(() => db.ContractTerminationReconciliationVersions
            .Where(item => item.Id == version.Id).ExecuteDeleteAsync());
        if (postgres)
        {
            var blocked = await Assert.ThrowsAsync<PostgresException>(() => db.Database.MigrateAsync(previous));
            Assert.Equal(PostgresErrorCodes.CheckViolation, blocked.SqlState);
        }
        else
        {
            var blocked = await Assert.ThrowsAsync<SqliteException>(() => db.Database.MigrateAsync(previous));
            Assert.Equal(19, blocked.SqliteErrorCode);
        }
        var retainedPdf = await db.ContractTerminationReconciliationVersions.AsNoTracking()
            .Where(item => item.Id == version.Id).Select(item => item.Pdf).SingleAsync();
        var retainedDelivery = await db.ContractTerminationReconciliationEmails.AsNoTracking()
            .Where(item => item.VersionId == version.Id).Select(item => new { item.AttemptId, item.State }).SingleAsync();
        Assert.Equal(version.Pdf, retainedPdf);
        Assert.Equal(delivery.AttemptId, retainedDelivery.AttemptId);
        Assert.Equal("Sent", retainedDelivery.State);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task TerminationReconciliationSignatureUpgradePreservesExistingActAndRetainsSignedEvidence(bool postgres)
    {
        await using var database = postgres ? await template.CreateDatabaseAsync("pp_term_sig_migration_") : null;
        await using var sqlite = postgres ? null : new SqliteConnection("Data Source=:memory:");
        if (sqlite is not null) await sqlite.OpenAsync();
        await using PaymentContext db = postgres
            ? new PostgreSqlPaymentContext(new DbContextOptionsBuilder<PostgreSqlPaymentContext>().UseNpgsql(database!.ConnectionString).Options)
            : new PaymentContext(new DbContextOptionsBuilder<PaymentContext>().UseSqlite(sqlite!).UsePayPlannerSqliteMigrations().Options);
        var previous = postgres ? "20261201035012_SaveTerminationReconciliationEmailPostgres" : "20261201035004_SaveTerminationReconciliationEmail";
        await db.Database.MigrateAsync(previous);

        var contract = new Contract { Number = "ТЕСТ-ПОДПИСАННЫЙ-АКТ", Date = new DateTime(2026, 5, 1) };
        await HistoricalAuditSeed.InsertAsync(db, contract);
        var draft = Draft(contract.Id, "Черновик до появления подписей");
        await SeedPreviousDraftAsync(db, draft);
        var version = new ContractTerminationReconciliationVersion
        {
            Id = Guid.NewGuid(),
            ProcessId = draft.Id,
            CompanyId = 1,
            ClientId = 2,
            PeriodFrom = new DateOnly(2026, 5, 1),
            PeriodTo = new DateOnly(2026, 5, 31),
            ContentSha256 = new string('E', 64),
            SnapshotJson = "{}",
            Pdf = "%PDF-1.4 before signature"u8.ToArray(),
            PreparedByUserId = 3,
            PreparedAtUtc = DateTime.UnixEpoch,
        };
        db.Add(version);
        await db.SaveChangesAsync();
        await SeedUntrackedDeliveryAsync(db, version.Id, "signature-migration@example.test");
        db.ChangeTracker.Clear();

        await db.Database.MigrateAsync();
        Assert.False(db.Database.HasPendingModelChanges());
        var unchanged = await db.ContractTerminationReconciliationVersions.AsNoTracking().Include(item => item.Signature)
            .Include(item => item.EmailDelivery).SingleAsync(item => item.Id == version.Id);
        Assert.Equal(version.Pdf, unchanged.Pdf);
        Assert.Equal("Sent", unchanged.EmailDelivery?.State);
        Assert.Null(unchanged.Signature);

        var file = await TerminationEvidenceTestData.AddDocumentAsync(db, contract.Id);
        var recorded = new ContractTerminationReconciliationSignature
        {
            VersionId = version.Id,
            CaseId = file.ClientCaseId,
            SignedDocumentId = file.Id,
            SignedDocumentVersion = file.Version,
            RecordedByUserId = 3,
            RecordedAtUtc = DateTime.UnixEpoch,
        };
        db.Add(recorded);
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        await Assert.ThrowsAnyAsync<System.Data.Common.DbException>(() => db.ClientCaseDocuments
            .Where(item => item.Id == file.Id).ExecuteDeleteAsync());
        if (postgres)
        {
            var blocked = await Assert.ThrowsAsync<PostgresException>(() => db.Database.MigrateAsync(previous));
            Assert.Equal(PostgresErrorCodes.CheckViolation, blocked.SqlState);
        }
        else
        {
            var blocked = await Assert.ThrowsAsync<SqliteException>(() => db.Database.MigrateAsync(previous));
            Assert.Equal(19, blocked.SqliteErrorCode);
        }
        var retained = await db.ContractTerminationReconciliationVersions.AsNoTracking().Include(item => item.Signature)
            .ThenInclude(item => item!.SignedDocument).SingleAsync(item => item.Id == version.Id);
        var retainedDeliveryState = await db.ContractTerminationReconciliationEmails.AsNoTracking()
            .Where(item => item.VersionId == version.Id).Select(item => item.State).SingleAsync();
        Assert.Equal(version.Pdf, retained.Pdf);
        Assert.Equal("Sent", retainedDeliveryState);
        Assert.Equal(file.Version, retained.Signature?.SignedDocumentVersion);
        Assert.Equal(file.Id, retained.Signature?.SignedDocument.Id);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task TerminationReconciliationObjectionUpgradePreservesExistingActAndResolutionHistory(bool postgres)
    {
        await using var database = postgres ? await template.CreateDatabaseAsync("pp_term_obj_migration_") : null;
        await using var sqlite = postgres ? null : new SqliteConnection("Data Source=:memory:");
        if (sqlite is not null) await sqlite.OpenAsync();
        await using PaymentContext db = postgres
            ? new PostgreSqlPaymentContext(new DbContextOptionsBuilder<PostgreSqlPaymentContext>().UseNpgsql(database!.ConnectionString).Options)
            : new PaymentContext(new DbContextOptionsBuilder<PaymentContext>().UseSqlite(sqlite!).UsePayPlannerSqliteMigrations().Options);
        var previous = postgres ? "20261201041602_RecordTerminationReconciliationSignaturePostgres" : "20261201041552_RecordTerminationReconciliationSignature";
        await db.Database.MigrateAsync(previous);

        var contract = new Contract { Number = "ТЕСТ-РАЗНОГЛАСИЯ", Date = new DateTime(2026, 5, 1) };
        await using var seed = HistoricalAuditSeed.Open(db);
        seed.Add(contract);
        await seed.SaveChangesAsync();
        var draft = Draft(contract.Id, "Черновик до появления разногласий");
        await SeedPreviousDraftAsync(seed, draft);
        var version = new ContractTerminationReconciliationVersion
        {
            Id = Guid.NewGuid(),
            ProcessId = draft.Id,
            CompanyId = 1,
            ClientId = 2,
            PeriodFrom = new DateOnly(2026, 5, 1),
            PeriodTo = new DateOnly(2026, 5, 31),
            ContentSha256 = new string('F', 64),
            SnapshotJson = "{}",
            Pdf = "%PDF-1.4 before objections"u8.ToArray(),
            PreparedByUserId = 3,
            PreparedAtUtc = DateTime.UnixEpoch,
        };
        var file = await TerminationEvidenceTestData.AddDocumentAsync(seed, contract.Id);
        var signature = new ContractTerminationReconciliationSignature
        {
            Version = version,
            CaseId = file.ClientCaseId,
            SignedDocumentId = file.Id,
            SignedDocumentVersion = file.Version,
            RecordedByUserId = 3,
            RecordedAtUtc = DateTime.UnixEpoch.AddDays(2),
        };
        seed.AddRange(version, signature);
        await seed.SaveChangesAsync();
        seed.ChangeTracker.Clear();

        var beforeEscalation = postgres
            ? "20261201060128_TrackTerminationReconciliationSignaturePostgres"
            : "20261201060117_TrackTerminationReconciliationSignature";
        await db.Database.MigrateAsync(beforeEscalation);
        var recordedAt = DateTime.UnixEpoch.AddDays(1);
        const string objectionDetails = "Спорная строка сверки";
        await db.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO "ContractTerminationReconciliationObjections" ("VersionId", "Details", "RecordedByUserId", "RecordedAtUtc")
            VALUES ({version.Id}, {objectionDetails}, {4}, {recordedAt})
            """);
        await db.Database.MigrateAsync();
        Assert.False(db.Database.HasPendingModelChanges());
        await db.Database.MigrateAsync(beforeEscalation);
        await db.Database.MigrateAsync();
        var upgraded = await db.ContractTerminationReconciliationObjections.SingleAsync(item => item.VersionId == version.Id);
        Assert.Equal(objectionDetails, upgraded.Details);
        Assert.Null(upgraded.EscalatedAtUtc);
        var task = new TaskJournalItem
        {
            ObjectName = contract.Number,
            Title = "Рассмотреть разногласия",
            DueAt = recordedAt.AddMinutes(10),
        };
        upgraded.EscalatedAtUtc = task.DueAt;
        upgraded.EscalationTask = task;
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        await db.TaskJournalItems.Where(item => item.Id == task.Id).ExecuteDeleteAsync();
        var stillEscalated = await db.ContractTerminationReconciliationObjections.AsNoTracking().SingleAsync(item => item.VersionId == version.Id);
        Assert.Null(stillEscalated.EscalationTaskId);
        Assert.Equal(task.DueAt, stillEscalated.EscalatedAtUtc);

        await Assert.ThrowsAnyAsync<System.Data.Common.DbException>(() => db.ContractTerminationReconciliationObjections
            .Where(item => item.VersionId == version.Id).ExecuteUpdateAsync(setters => setters.SetProperty(item => item.ResolutionVersionId, version.Id)));
        await db.ContractTerminationReconciliationObjections.Where(item => item.VersionId == version.Id).ExecuteUpdateAsync(setters => setters
            .SetProperty(item => item.ResolvedAtUtc, DateTime.UnixEpoch.AddDays(3))
            .SetProperty(item => item.ResolvedByUserId, 5)
            .SetProperty(item => item.ResolutionVersionId, version.Id));
        await Assert.ThrowsAnyAsync<System.Data.Common.DbException>(() => db.ContractTerminationReconciliationSignatures
            .Where(item => item.VersionId == version.Id).ExecuteDeleteAsync());
        await AssertRollbackBlocked(beforeEscalation);
        // A downgrade may remove earlier empty additions before hitting the protected history.
        await db.Database.MigrateAsync();
        var retained = await db.ContractTerminationReconciliationVersions.AsNoTracking().Include(item => item.Objection)
            .ThenInclude(item => item!.ResolutionSignature).SingleAsync(item => item.Id == version.Id);
        Assert.Equal(version.Pdf, retained.Pdf);
        Assert.Equal("Спорная строка сверки", retained.Objection?.Details);
        Assert.Equal(5, retained.Objection?.ResolvedByUserId);
        Assert.Equal(file.Id, retained.Objection?.ResolutionSignature?.SignedDocumentId);

        var savedLetter = new ContractTerminationReconciliationRejection
        {
            VersionId = version.Id,
            Reason = "Расчёт подтверждён документами",
            Subject = "Ответ по акту сверки",
            Body = "Обоснование сохранено в письме клиенту.",
            RecordedAtUtc = recordedAt.AddMinutes(20),
            RecordedByUserId = 4,
        };
        db.ContractTerminationReconciliationRejections.Add(savedLetter);
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        var beforeRejection = postgres
            ? "20261201120003_EscalateTerminationReconciliationObjectionsPostgres"
            : "20261201115954_EscalateTerminationReconciliationObjections";
        await AssertRollbackBlocked(beforeRejection);
        Assert.Equal(savedLetter.Body, await db.ContractTerminationReconciliationRejections.AsNoTracking()
            .Where(item => item.VersionId == version.Id).Select(item => item.Body).SingleAsync());
        await db.Database.MigrateAsync();
        var disputed = await db.ContractTerminationReconciliationObjections.SingleAsync(item => item.VersionId == version.Id);
        disputed.DisputedAmount = 18.75m;
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        var beforeProtocol = postgres
            ? "20261201122128_RecordTerminationReconciliationRejectionsPostgres"
            : "20261201122119_RecordTerminationReconciliationRejections";
        await AssertRollbackBlocked(beforeProtocol);
        Assert.Equal(18.75m, await db.ContractTerminationReconciliationObjections.AsNoTracking()
            .Where(item => item.VersionId == version.Id).Select(item => item.DisputedAmount).SingleAsync());

        await db.Database.MigrateAsync();
        var acceptanceId = Guid.NewGuid();
        db.ContractTerminationReconciliationAcceptances.Add(new()
        {
            Id = acceptanceId,
            ObjectionVersionId = version.Id,
            ContentSha256 = new string('B', 64),
            SnapshotJson = "{}",
            ArchivedBalance = 98m,
            ProposedBalance = 100m,
            Reason = "Проверка сохранения истории",
            RequestedAtUtc = recordedAt,
            RequestedByUserId = 4,
            Decision = ContractTerminationReconciliationAcceptance.Approved,
            DecidedAtUtc = recordedAt.AddMinutes(10),
            DecidedByUserId = 5,
        });
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        var beforeAcceptance = postgres
            ? "20261201123557_RecordTerminationReconciliationDisputeProtocolsPostgres"
            : "20261201123549_RecordTerminationReconciliationDisputeProtocols";
        await AssertRollbackBlocked(beforeAcceptance);
        Assert.Equal(100m, await db.ContractTerminationReconciliationAcceptances.AsNoTracking()
            .Where(item => item.Id == acceptanceId).Select(item => item.ProposedBalance).SingleAsync());
        await db.Database.MigrateAsync();
        var correspondence = await TerminationEvidenceTestData.AddDocumentAsync(db, contract.Id);
        var approvalId = Guid.NewGuid();
        db.ContractTerminationReconciliationSignatureExceptions.Add(new()
        {
            Id = approvalId,
            VersionId = version.Id,
            DraftVersion = Guid.NewGuid(),
            SentAttemptId = Guid.NewGuid(),
            CaseId = correspondence.ClientCaseId,
            DocumentId = correspondence.Id,
            DocumentVersion = correspondence.Version,
            ApprovedAtUtc = recordedAt,
            ApprovedByUserId = 5,
        });
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        var beforeException = postgres
            ? "20261201130259_RecordTerminationReconciliationAcceptancesPostgres"
            : "20261201130250_RecordTerminationReconciliationAcceptances";
        await AssertRollbackBlocked(beforeException);
        Assert.Equal(correspondence.Id, await db.ContractTerminationReconciliationSignatureExceptions.AsNoTracking()
            .Where(item => item.Id == approvalId).Select(item => item.DocumentId).SingleAsync());

        await db.Database.MigrateAsync();
        var reviewedDraft = await db.ContractTerminationProcesses.SingleAsync(item => item.Id == version.ProcessId);
        Assert.Null(reviewedDraft.WorkReviewJson);
        const string workReview = "{\"Result\":{\"WorkTotal\":0,\"Mode\":\"none\"}}";
        reviewedDraft.WorkReviewJson = workReview;
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        var beforeWorkReview = postgres
            ? "20261201133514_ContractTerminationSignatureExceptionPostgres"
            : "20261201133506_ContractTerminationSignatureException";
        await AssertRollbackBlocked(beforeWorkReview);
        Assert.Equal(workReview, await db.ContractTerminationProcesses.AsNoTracking()
            .Where(item => item.Id == version.ProcessId).Select(item => item.WorkReviewJson).SingleAsync());

        async Task AssertRollbackBlocked(string target)
        {
            if (postgres)
            {
                var blocked = await Assert.ThrowsAsync<PostgresException>(() => db.Database.MigrateAsync(target));
                Assert.Equal(PostgresErrorCodes.CheckViolation, blocked.SqlState);
            }
            else
            {
                var blocked = await Assert.ThrowsAsync<SqliteException>(() => db.Database.MigrateAsync(target));
                Assert.Equal(19, blocked.SqliteErrorCode);
            }
        }
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task TerminationReconciliationSignatureTrackingUpgradeKeepsExistingDeliveryAndTheFollowUpDeadline(bool postgres)
    {
        await using var database = postgres ? await template.CreateDatabaseAsync("pp_term_wait_migration_") : null;
        await using var sqlite = postgres ? null : new SqliteConnection("Data Source=:memory:");
        if (sqlite is not null) await sqlite.OpenAsync();
        await using PaymentContext db = postgres
            ? new PostgreSqlPaymentContext(new DbContextOptionsBuilder<PostgreSqlPaymentContext>().UseNpgsql(database!.ConnectionString).Options)
            : new PaymentContext(new DbContextOptionsBuilder<PaymentContext>().UseSqlite(sqlite!).UsePayPlannerSqliteMigrations().Options);
        var previous = postgres ? "20261201050411_RecordTerminationReconciliationObjectionsPostgres" : "20261201050400_RecordTerminationReconciliationObjections";
        await db.Database.MigrateAsync(previous);
        var contract = new Contract { Number = "СИН-ПРОВЕРКА-СРОКА", Date = new DateTime(2026, 5, 1) };
        await HistoricalAuditSeed.InsertAsync(db, contract);
        var draft = Draft(contract.Id, "До постановки задачи");
        await SeedPreviousDraftAsync(db, draft);
        var version = new ContractTerminationReconciliationVersion
        {
            Id = Guid.NewGuid(),
            ProcessId = draft.Id,
            CompanyId = 1,
            ClientId = 2,
            PeriodFrom = new DateOnly(2026, 5, 1),
            PeriodTo = new DateOnly(2026, 5, 31),
            ContentSha256 = new string('F', 64),
            SnapshotJson = "{}",
            Pdf = "%PDF-1.7 previous delivery"u8.ToArray(),
            PreparedByUserId = 3,
            PreparedAtUtc = DateTime.UnixEpoch,
        };
        db.Add(version);
        await db.SaveChangesAsync();
        await SeedUntrackedDeliveryAsync(db, version.Id, "tracking-migration@example.test");
        db.ChangeTracker.Clear();

        await db.Database.MigrateAsync();
        Assert.False(db.Database.HasPendingModelChanges());
        var current = await db.ContractTerminationReconciliationEmails.AsNoTracking().Include(item => item.Version)
            .SingleAsync(item => item.VersionId == version.Id);
        Assert.Equal(version.Pdf, current.Version.Pdf);
        Assert.Equal(ContractTerminationReconciliationEmail.Sent, current.State);
        Assert.Null(current.SignatureDueAtUtc);
        await db.Database.MigrateAsync(previous);
        await db.Database.MigrateAsync();

        var delivery = await db.ContractTerminationReconciliationEmails.SingleAsync(item => item.VersionId == version.Id);
        var task = new TaskJournalItem { ObjectName = contract.Number, Title = "Синтетическая задача", DueAt = DateTime.UnixEpoch.AddDays(5) };
        delivery.SignatureTask = task;
        delivery.SignatureDueAtUtc = task.DueAt;
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        await Assert.ThrowsAnyAsync<System.Data.Common.DbException>(() => db.ContractTerminationReconciliationEmails
            .Where(item => item.VersionId == version.Id).ExecuteUpdateAsync(update => update.SetProperty(item => item.EscalationTaskId, -1)));
        await db.TaskJournalItems.Where(item => item.Id == task.Id).ExecuteDeleteAsync();
        var afterDeletion = await db.ContractTerminationReconciliationEmails.AsNoTracking().SingleAsync(item => item.VersionId == version.Id);
        Assert.Null(afterDeletion.SignatureTaskId);
        Assert.Equal(task.DueAt, afterDeletion.SignatureDueAtUtc);
        if (postgres)
        {
            var error = await Assert.ThrowsAsync<PostgresException>(() => db.Database.MigrateAsync(previous));
            Assert.Equal(PostgresErrorCodes.CheckViolation, error.SqlState);
        }
        else
        {
            var error = await Assert.ThrowsAsync<SqliteException>(() => db.Database.MigrateAsync(previous));
            Assert.Equal(19, error.SqliteErrorCode);
        }
        Assert.Equal(task.DueAt, await db.ContractTerminationReconciliationEmails.Where(item => item.VersionId == version.Id)
            .Select(item => item.SignatureDueAtUtc).SingleAsync());
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task RemainderInvoiceMigrationKeepsTheOriginalAccrualAndRejectsLossOfBasisOnRollback(bool postgres)
    {
        await using var database = postgres ? await template.CreateDatabaseAsync("pp_term_remainder_migration_") : null;
        await using var sqlite = postgres ? null : new SqliteConnection("Data Source=:memory:");
        if (sqlite is not null) await sqlite.OpenAsync();
        await using PaymentContext db = postgres
            ? new PostgreSqlPaymentContext(new DbContextOptionsBuilder<PostgreSqlPaymentContext>().UseNpgsql(database!.ConnectionString).Options)
            : new PaymentContext(new DbContextOptionsBuilder<PaymentContext>().UseSqlite(sqlite!).UsePayPlannerSqliteMigrations().Options);
        var previous = postgres ? "20261201150303_RecordContractTerminationWorkReviewPostgres" : "20261201150253_RecordContractTerminationWorkReview";
        await db.Database.MigrateAsync(previous);
        var date = new DateTime(2026, 5, 1);
        var contract = new Contract { Number = "СИН-ОСТАТОК", Date = date };
        var act = new Act { Number = "СИН-АКТ", Date = date, Amount = 100m };
        await HistoricalAuditSeed.InsertAsync(db, contract, act);
        var draft = Draft(contract.Id, "Сумма к оплате");
        await SeedPreviousDraftAsync(db, draft);
        var version = new ContractTerminationReconciliationVersion
        {
            Id = Guid.NewGuid(),
            ProcessId = draft.Id,
            CompanyId = 1,
            ClientId = 2,
            PeriodFrom = DateOnly.FromDateTime(date),
            PeriodTo = DateOnly.FromDateTime(date),
            ContentSha256 = new string('F', 64),
            SnapshotJson = "{}",
            Pdf = "%PDF-1.7"u8.ToArray(),
            PreparedByUserId = 3,
            PreparedAtUtc = DateTime.UnixEpoch,
        };
        db.Add(version);
        await db.SaveChangesAsync();
        await db.Database.MigrateAsync();
        Assert.False(db.Database.HasPendingModelChanges());
        Assert.Empty(await db.TerminationRemainderInvoices.ToArrayAsync());
        await db.Database.MigrateAsync(previous);
        await db.Database.MigrateAsync();
        var payment = new Payment { Amount = 60m, Date = date, ContractId = contract.Id, Invoice = new() { Number = "СИН-СЧЁТ", Date = date } };
        db.TerminationRemainderInvoices.Add(new()
        {
            Invoice = payment.Invoice,
            Payment = payment,
            ProcessId = draft.Id,
            ReconciliationVersionId = version.Id,
            BasisActId = act.Id,
            AmountMinor = 6000,
            BasisAmountMinor = 10000,
            CreatedAtUtc = DateTime.UnixEpoch,
            CreatedByUserId = 3,
        });
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        await Assert.ThrowsAnyAsync<System.Data.Common.DbException>(() => db.TerminationRemainderInvoices
            .ExecuteUpdateAsync(update => update.SetProperty(item => item.AmountMinor, 10001L)));
        if (postgres)
        {
            var error = await Assert.ThrowsAsync<PostgresException>(() => db.Database.MigrateAsync(previous));
            Assert.Equal(PostgresErrorCodes.CheckViolation, error.SqlState);
        }
        else
        {
            var error = await Assert.ThrowsAsync<SqliteException>(() => db.Database.MigrateAsync(previous));
            Assert.Equal(19, error.SqliteErrorCode);
        }
        Assert.Equal(6000L, (await db.TerminationRemainderInvoices.AsNoTracking().SingleAsync()).AmountMinor);
        Assert.Equal(100m, await db.Acts.Where(item => item.Id == act.Id).Select(item => item.Amount).SingleAsync());
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ReplacementScheduleMigrationPreservesPaymentHistoryOnRollback(bool postgres)
    {
        await using var database = postgres ? await template.CreateDatabaseAsync("pp_term_schedule_migration_") : null;
        await using var sqlite = postgres ? null : new SqliteConnection("Data Source=:memory:");
        if (sqlite is not null) await sqlite.OpenAsync();
        await using PaymentContext db = postgres
            ? new PostgreSqlPaymentContext(new DbContextOptionsBuilder<PostgreSqlPaymentContext>().UseNpgsql(database!.ConnectionString).Options)
            : new PaymentContext(new DbContextOptionsBuilder<PaymentContext>().UseSqlite(sqlite!).UsePayPlannerSqliteMigrations().Options);
        var previous = postgres ? "20261201170821_RecordTerminationRemainderInvoicePostgres" : "20261201170813_RecordTerminationRemainderInvoice";
        await db.Database.MigrateAsync(previous);
        var date = new DateTime(2026, 5, 1);
        var contract = new Contract { Number = "СИН-ГРАФИК", Date = date };
        var invoice = new Invoice { Number = "СИН-СЧЁТ-ГРАФИК", Date = date };
        var representative = new Payment { Invoice = invoice, Date = date, Amount = 100m, DocumentKind = DocumentKind.Invoice };
        var retired = new Payment { Invoice = invoice, Date = date.AddDays(4), Amount = 100m, DocumentKind = DocumentKind.Payment };
        await HistoricalAuditSeed.InsertAsync(db, contract, representative, retired);
        var draft = Draft(contract.Id, "Замена оставшихся взносов");
        await SeedPreviousDraftAsync(db, draft);
        var version = new ContractTerminationReconciliationVersion
        {
            Id = Guid.NewGuid(),
            ProcessId = draft.Id,
            CompanyId = 1,
            ClientId = 2,
            PeriodFrom = DateOnly.FromDateTime(date),
            PeriodTo = DateOnly.FromDateTime(date),
            ContentSha256 = new string('A', 64),
            SnapshotJson = "{}",
            Pdf = "%PDF-1.7"u8.ToArray(),
            PreparedByUserId = 3,
            PreparedAtUtc = DateTime.UnixEpoch,
        };
        db.Add(version);
        await db.SaveChangesAsync();
        await db.Database.MigrateAsync();
        Assert.False(db.Database.HasPendingModelChanges());
        Assert.Empty(await db.TerminationScheduleReplacements.ToArrayAsync());
        await db.Database.MigrateAsync(previous);
        await db.Database.MigrateAsync();
        var due = date.AddDays(10);
        var replacement = new Payment { InvoiceId = invoice.Id, Date = due, Amount = 100m, DocumentKind = DocumentKind.Payment };
        db.TerminationScheduleReplacements.Add(new()
        {
            ProcessId = draft.Id,
            RepresentativePaymentId = representative.Id,
            ReplacementPayment = replacement,
            ReconciliationVersionId = version.Id,
            InvoiceId = invoice.Id,
            AmountMinor = 10000L,
            DueDate = DateOnly.FromDateTime(due),
            CreatedAtUtc = DateTime.UnixEpoch,
            CreatedByUserId = 3,
            RetiredInstallments = { new() { PaymentId = retired.Id, AmountMinor = 10000L } },
        });
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        await Assert.ThrowsAnyAsync<System.Data.Common.DbException>(() => db.TerminationRetiredInstallments
            .ExecuteUpdateAsync(update => update.SetProperty(item => item.AmountMinor, 0L)));
        if (postgres)
        {
            var error = await Assert.ThrowsAsync<PostgresException>(() => db.Database.MigrateAsync(previous));
            Assert.Equal(PostgresErrorCodes.CheckViolation, error.SqlState);
        }
        else
        {
            var error = await Assert.ThrowsAsync<SqliteException>(() => db.Database.MigrateAsync(previous));
            Assert.Equal(19, error.SqliteErrorCode);
        }
        var saved = await db.TerminationScheduleReplacements.AsNoTracking().Include(item => item.RetiredInstallments).SingleAsync();
        Assert.Equal(replacement.Id, saved.ReplacementPaymentId);
        Assert.Equal(retired.Id, Assert.Single(saved.RetiredInstallments).PaymentId);
        Assert.Equal(100m, await db.Payments.Where(item => item.Id == retired.Id).Select(item => item.Amount).SingleAsync());
    }

    [Theory]
    [InlineData(false, false)]
    [InlineData(true, false)]
    [InlineData(false, true)]
    [InlineData(true, true)]
    public async Task TerminationOverpaymentMigrationProtectsRecordedRequestsOnRollback(bool postgres, bool balanceCredit)
    {
        await using var database = postgres ? await template.CreateDatabaseAsync("pp_term_refund_migration_") : null;
        await using var sqlite = postgres ? null : new SqliteConnection("Data Source=:memory:");
        if (sqlite is not null) await sqlite.OpenAsync();
        await using PaymentContext db = postgres
            ? new PostgreSqlPaymentContext(new DbContextOptionsBuilder<PostgreSqlPaymentContext>().UseNpgsql(database!.ConnectionString).Options)
            : new PaymentContext(new DbContextOptionsBuilder<PaymentContext>().UseSqlite(sqlite!).UsePayPlannerSqliteMigrations().Options);
        var previous = balanceCredit
            ? postgres ? "20261201181212_RecordContractTerminationRefundPostgres" : "20261201181205_RecordContractTerminationRefund"
            : postgres ? "20261201174839_RecordTerminationScheduleReplacementPostgres" : "20261201174832_RecordTerminationScheduleReplacement";
        await db.Database.MigrateAsync(previous);
        var date = new DateTime(2026, 6, 1);
        var contract = new Contract { Number = "СИН-ВОЗВРАТ", Date = date };
        var company = new LegalEntity { ShortName = "Синтетическая фирма" };
        var account = new MoneyAccount { Company = company, Name = "Синтетический счёт", Source = MoneyOperationSource.Bank };
        var task = new TaskJournalItem { Title = "Вернуть переплату", ObjectName = contract.Number, DueAt = DateTime.UnixEpoch.AddDays(5) };
        await using var seed = HistoricalAuditSeed.Open(db);
        seed.AddRange(contract, account);
        await seed.SaveChangesAsync();
        await TaskMigrationTestData.InsertHistoricalTaskAsync(seed, task);
        var draft = Draft(contract.Id, "Возврат");
        await SeedPreviousDraftAsync(seed, draft);
        var proof = await TerminationEvidenceTestData.AddDocumentAsync(seed, contract.Id);
        var version = new ContractTerminationReconciliationVersion
        {
            Id = Guid.NewGuid(),
            ProcessId = draft.Id,
            CompanyId = company.Id,
            ClientId = proof.ClientCase.ClientId,
            PeriodFrom = DateOnly.FromDateTime(date),
            PeriodTo = DateOnly.FromDateTime(date),
            ContentSha256 = new string('A', 64),
            SnapshotJson = "{}",
            Pdf = "%PDF-1.7"u8.ToArray(),
            PreparedByUserId = 3,
            PreparedAtUtc = DateTime.UnixEpoch,
        };
        seed.Add(version);
        await seed.SaveChangesAsync();
        if (balanceCredit)
        {
            await TestBalanceCreditMigrationAsync();
            return;
        }
        await db.Database.MigrateAsync();
        Assert.False(db.Database.HasPendingModelChanges());
        Assert.Empty(await db.ContractTerminationRefunds.ToArrayAsync());
        await db.Database.MigrateAsync(previous);
        await db.Database.MigrateAsync();
        db.ContractTerminationRefunds.Add(new()
        {
            ProcessId = draft.Id,
            ReconciliationVersionId = version.Id,
            ClosingDocumentId = proof.Id,
            ClosingDocumentVersion = proof.Version,
            DetailsDocumentId = proof.Id,
            DetailsDocumentVersion = proof.Version,
            CompanyId = company.Id,
            MoneyAccountId = account.Id,
            RecipientAccountKey = new string('F', 64),
            RecipientAccountTail = "0001",
            RecipientName = "Тестовый получатель",
            AmountMinor = 3_000_000,
            Purpose = ContractTerminationRefund.Reference(draft.Id),
            RefundTaskId = task.Id,
            RequestedAtUtc = DateTime.UnixEpoch,
        });
        await db.SaveChangesAsync();

        await Assert.ThrowsAnyAsync<System.Data.Common.DbException>(() => db.ContractTerminationRefunds
            .ExecuteUpdateAsync(update => update.SetProperty(item => item.ConfirmedAtUtc, (DateTime?)DateTime.UnixEpoch)));
        if (postgres)
        {
            var error = await Assert.ThrowsAsync<PostgresException>(() => db.Database.MigrateAsync(previous));
            Assert.Equal(PostgresErrorCodes.CheckViolation, error.SqlState);
        }
        else
        {
            var error = await Assert.ThrowsAsync<SqliteException>(() => db.Database.MigrateAsync(previous));
            Assert.Equal(19, error.SqliteErrorCode);
        }
        var retained = await db.ContractTerminationRefunds.AsNoTracking()
            .Select(item => new { item.ProcessId, item.RefundTaskId, item.AmountMinor }).SingleAsync();
        Assert.Equal(draft.Id, retained.ProcessId);
        Assert.Equal(task.Id, retained.RefundTaskId);
        Assert.Equal(3_000_000L, retained.AmountMinor);

        async Task TestBalanceCreditMigrationAsync()
        {
            const int assignee = 31;
            await TerminationEvidenceTestData.EnableCaseAccessAsync(seed, assignee);
            var old = new ClientBalanceTransaction
            {
                ClientId = proof.ClientCase.ClientId,
                SellerCompanyId = company.Id,
                Amount = 500m,
                Type = ClientBalanceTransactionType.LateReceiptCredit,
                Direction = ClientBalanceDirection.Credit,
            };
            db.Add(old);
            await db.SaveChangesAsync();
            await db.Database.MigrateAsync();
            Assert.False(db.Database.HasPendingModelChanges());
            await db.Database.MigrateAsync(previous);
            await db.Database.MigrateAsync();
            Assert.Equal(500m, (await db.ClientBalanceTransactions.AsNoTracking().SingleAsync()).Amount);
            var credit = new ContractTerminationBalanceCredit
            {
                ProcessId = draft.Id,
                ReconciliationVersionId = version.Id,
                ClosingDocumentId = proof.Id,
                ClosingDocumentVersion = proof.Version,
                ConsentDocumentId = proof.Id,
                ConsentDocumentVersion = proof.Version,
                CompanyId = company.Id,
                AssigneeId = assignee,
                AmountMinor = 3_000_000,
            };
            db.Add(credit);
            await db.SaveChangesAsync();
            await Assert.ThrowsAnyAsync<System.Data.Common.DbException>(() => db.ContractTerminationBalanceCredits
                .ExecuteUpdateAsync(update => update.SetProperty(item => item.BalanceTransactionId, old.Id)));
            await Assert.ThrowsAnyAsync<System.Data.Common.DbException>(() => db.Database.MigrateAsync(previous));
            Assert.Equal(credit.AmountMinor, (await db.ContractTerminationBalanceCredits.AsNoTracking().SingleAsync()).AmountMinor);
            Assert.Equal(500m, (await db.ClientBalanceTransactions.AsNoTracking().SingleAsync()).Amount);

            var beforeOffset = postgres ? "20261201190122_RecordContractTerminationBalanceCreditPostgres"
                : "20261201190115_RecordContractTerminationBalanceCredit";
            await db.Database.MigrateAsync(beforeOffset);
            await db.Database.MigrateAsync();
            Assert.Null((await db.ContractTerminationBalanceCredits.AsNoTracking().SingleAsync()).TargetContractId);
            await Assert.ThrowsAnyAsync<System.Data.Common.DbException>(() => db.ContractTerminationBalanceCredits
                .ExecuteUpdateAsync(set => set.SetProperty(item => item.TargetContractId, contract.Id)));
            var target = new Contract { Number = "СИН-ЗАЧЁТ", Date = date };
            var payment = new Payment { Contract = target, Date = date, Amount = 30_000m };
            db.Add(payment);
            await db.SaveChangesAsync();
            await db.ContractTerminationBalanceCredits.ExecuteUpdateAsync(set => set
                .SetProperty(item => item.TargetContractId, target.Id)
                .SetProperty(item => item.TargetInvoicePaymentId, payment.Id)
                .SetProperty(item => item.TargetFingerprint, new string('F', 64)));
            await Assert.ThrowsAnyAsync<System.Data.Common.DbException>(() => db.Database.MigrateAsync(beforeOffset));
            Assert.Equal(payment.Id, (await db.ContractTerminationBalanceCredits.AsNoTracking().SingleAsync()).TargetInvoicePaymentId);
        }
    }

    private static Task SeedPreviousDraftAsync(PaymentContext db, ContractTerminationProcess draft) =>
        db.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO "ContractTerminationProcesses"
                ("Id", "ContractId", "Version", "Step", "Terms", "SourceSnapshotJson", "CreatedAtUtc", "UpdatedAtUtc")
            VALUES ({draft.Id}, {draft.ContractId}, {draft.Version}, {draft.Step}, {draft.Terms},
                {draft.SourceSnapshotJson}, {draft.CreatedAtUtc}, {draft.UpdatedAtUtc})
            """);

    private static Task SeedUntrackedDeliveryAsync(PaymentContext db, Guid versionId, string recipient) =>
        db.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO "ContractTerminationReconciliationEmails"
                ("VersionId", "AttemptId", "Recipient", "State", "RequestedByUserId", "RequestedAtUtc", "CheckedAtUtc")
            VALUES ({versionId}, {Guid.NewGuid()}, {recipient}, {ContractTerminationReconciliationEmail.Sent}, {3},
                {DateTime.UnixEpoch}, {DateTime.UnixEpoch})
            """);

    private static ContractTerminationProcess Draft(int contractId, string terms)
        => new()
        {
            Id = Guid.NewGuid(),
            Version = Guid.NewGuid(),
            ContractId = contractId,
            Terms = terms,
            SourceSnapshotJson = "{}",
            CreatedAtUtc = DateTime.UnixEpoch,
            UpdatedAtUtc = DateTime.UnixEpoch,
        };
}
