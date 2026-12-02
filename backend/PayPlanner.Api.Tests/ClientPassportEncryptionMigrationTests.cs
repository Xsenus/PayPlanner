using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Npgsql;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed class ClientPassportEncryptionMigrationTests
{
    private const string PreviousMigration = "20260731200157_AddSmsProviderDeliveryStatus";
    private const string EncryptionMigration = "20260731201628_AddClientPassportEncryptionColumns";

    [Fact]
    public async Task Migration_AddsNullableEncryptionColumnsWithoutChangingPlaintext()
    {
        var directory = Path.Combine(Path.GetTempPath(), "payplanner-passport-encryption-migrations");
        var databasePath = Path.Combine(directory, $"passport-encryption-{Guid.NewGuid():N}.db");
        Directory.CreateDirectory(directory);

        try
        {
            await using var connection = new SqliteConnection($"Data Source={databasePath};Pooling=False");
            await connection.OpenAsync();
            var options = new DbContextOptionsBuilder<PaymentContext>()
                .UseSqlite(connection)
                .UsePayPlannerSqliteMigrations()
                .ConfigureWarnings(warnings => warnings.Ignore(RelationalEventId.PendingModelChangesWarning))
                .Options;

            long clientId;
            await using (var legacyContext = new PaymentContext(options))
            {
                await legacyContext.Database.MigrateAsync(PreviousMigration);
                await legacyContext.Database.ExecuteSqlRawAsync(
                    """
                    INSERT INTO Clients
                        (Address, Company, CreatedAt, Email, IsActive, IsClientAndSupplier, Name, Notes, Phone)
                    VALUES
                        ('', '', CURRENT_TIMESTAMP, 'passport-encryption@example.test', 1, 0, 'Тест шифрования паспорта', '', '+79990000000');
                    """);
                await using var idCommand = connection.CreateCommand();
                idCommand.CommandText = "SELECT last_insert_rowid();";
                clientId = (long)(await idCommand.ExecuteScalarAsync())!;
            }

            await using (var insert = connection.CreateCommand())
            {
                insert.CommandText =
                    """
                    INSERT INTO ClientPassports
                        (ClientId, Series, Number, IssuedBy, IssuedAt, DepartmentCode,
                         BirthPlacePassport, BirthPlaceFias, ValidFrom, ValidTo, IsPrimary, CreatedAt)
                    VALUES
                        ($clientId, '4510', '123456', 'ОВД Тестового района', '2020-01-02 00:00:00', '540-001',
                         'г. Новосибирск', 'Новосибирск', NULL, NULL, 1, '2026-08-01 00:00:00');
                    """;
                insert.Parameters.AddWithValue("$clientId", clientId);
                await insert.ExecuteNonQueryAsync();
            }

            await using (var upgradedContext = new PaymentContext(options))
            {
                await upgradedContext.Database.MigrateAsync();
                var appliedMigrations = await upgradedContext.Database.GetAppliedMigrationsAsync();
                Assert.Contains(EncryptionMigration, appliedMigrations);

                var passport = await upgradedContext.ClientPassports.AsNoTracking().SingleAsync();
                Assert.Equal("4510", passport.Series);
                Assert.Equal("123456", passport.Number);
                Assert.Equal("ОВД Тестового района", passport.IssuedBy);
                Assert.Equal("540-001", passport.DepartmentCode);
                Assert.Equal("г. Новосибирск", passport.BirthPlacePassport);
                Assert.Equal("Новосибирск", passport.BirthPlaceFias);
                Assert.Null(passport.SeriesEncrypted);
                Assert.Null(passport.SeriesBlindIndex);
                Assert.Null(passport.NumberEncrypted);
                Assert.Null(passport.NumberBlindIndex);
                Assert.Null(passport.IssuedByEncrypted);
                Assert.Null(passport.IssuedAtEncrypted);
                Assert.Null(passport.DepartmentCodeEncrypted);
                Assert.Null(passport.BirthPlacePassportEncrypted);
                Assert.Null(passport.BirthPlaceFiasEncrypted);
            }

            await using var indexCommand = connection.CreateCommand();
            indexCommand.CommandText =
                """
                SELECT COUNT(*)
                FROM pragma_index_list('ClientPassports')
                WHERE name = 'IX_ClientPassports_ClientId_SeriesBlind_NumberBlind';
                """;
            Assert.Equal(1L, (long)(await indexCommand.ExecuteScalarAsync())!);
        }
        finally
        {
            SqliteConnection.ClearAllPools();
            DeleteIfExists(databasePath);
            DeleteIfExists(databasePath + "-shm");
            DeleteIfExists(databasePath + "-wal");
        }
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task PostgreSqlPassportsSupportCleanMigrationAndPreserveLegacyValues(bool upgrade)
    {
        var configured = Environment.GetEnvironmentVariable("PAYPLANNER_TEST_POSTGRES");
        Assert.False(string.IsNullOrWhiteSpace(configured));
        var settings = new NpgsqlConnectionStringBuilder(configured) { Database = "postgres", Pooling = false };
        Assert.Contains(settings.Host, new[] { "127.0.0.1", "localhost", "::1" });
        Assert.Equal("payplanner_ci", settings.Username);

        const string previous = "20260731200204_AddSmsProviderDeliveryStatusPostgres";
        const string encryption = "20260731201635_AddClientPassportEncryptionColumnsPostgres";
        var database = "pp_passport_migration_" + Guid.NewGuid().ToString("N");
        await using var admin = new NpgsqlConnection(settings.ConnectionString);
        await admin.OpenAsync();
        await using (var role = new NpgsqlCommand("""
            SELECT rolcreatedb AND NOT rolsuper AND NOT rolcreaterole
            FROM pg_roles WHERE rolname = current_user;
            """, admin))
        {
            Assert.Equal(true, await role.ExecuteScalarAsync());
        }

        await using (var create = new NpgsqlCommand($"CREATE DATABASE \"{database}\"", admin))
            await create.ExecuteNonQueryAsync();
        try
        {
            settings.Database = database;
            var options = new DbContextOptionsBuilder<PostgreSqlPaymentContext>()
                .UseNpgsql(settings.ConnectionString)
                .ConfigureWarnings(warnings => warnings.Ignore(RelationalEventId.PendingModelChangesWarning))
                .Options;
            await using var context = new PostgreSqlPaymentContext(options);
            if (upgrade)
            {
                await context.Database.MigrateAsync(previous);
                await context.Database.ExecuteSqlRawAsync("""
                    INSERT INTO "Clients"
                        ("Address", "Company", "CreatedAt", "Email", "IsActive", "IsClientAndSupplier", "Name", "Notes", "Phone")
                    VALUES
                        ('', '', CURRENT_TIMESTAMP, 'passport-encryption@example.test', true, false, 'Тест шифрования паспорта', '', '');
                    INSERT INTO "ClientPassports"
                        ("ClientId", "Series", "Number", "IssuedBy", "IsPrimary", "CreatedAt")
                    SELECT "Id", '4510', '123456', 'ОВД Тестового района', true, CURRENT_TIMESTAMP
                    FROM "Clients" WHERE "Email" = 'passport-encryption@example.test';
                    """);
            }

            await context.Database.MigrateAsync();
            Assert.Contains(encryption, await context.Database.GetAppliedMigrationsAsync());
            Assert.Empty(await context.Database.GetPendingMigrationsAsync());
            var indexes = await context.Database.SqlQueryRaw<long>("""
                SELECT count(*) AS "Value"
                FROM pg_indexes WHERE schemaname = current_schema() AND tablename = 'ClientPassports'
                AND indexname = 'IX_ClientPassports_ClientId_SeriesBlind_NumberBlind'
                """).SingleAsync();
            Assert.Equal(1L, indexes);

            if (upgrade)
            {
                var passport = await context.ClientPassports.AsNoTracking().SingleAsync();
                Assert.Equal("4510", passport.Series);
                Assert.Equal("123456", passport.Number);
                Assert.Equal("ОВД Тестового района", passport.IssuedBy);
                Assert.Null(passport.SeriesEncrypted);
                Assert.Null(passport.SeriesBlindIndex);
                Assert.Null(passport.NumberEncrypted);
                Assert.Null(passport.NumberBlindIndex);
                Assert.Null(passport.IssuedByEncrypted);
                Assert.Null(passport.IssuedAtEncrypted);
                Assert.Null(passport.DepartmentCodeEncrypted);
                Assert.Null(passport.BirthPlacePassportEncrypted);
                Assert.Null(passport.BirthPlaceFiasEncrypted);
            }
            else
            {
                Assert.Empty(await context.ClientPassports.AsNoTracking().ToListAsync());
            }
        }
        finally
        {
            await using var drop = new NpgsqlCommand($"DROP DATABASE \"{database}\"", admin);
            await drop.ExecuteNonQueryAsync();
        }
    }

    private static void DeleteIfExists(string path)
    {
        if (File.Exists(path))
        {
            File.Delete(path);
        }
    }
}
