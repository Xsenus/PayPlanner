using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using PayPlanner.Api.Data;
using PayPlanner.Api.Migrations;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed class ChatMessageCaseMigrationTests
{
    [Fact]
    public async Task SqliteRollbackPreservesOldMessagesAndRefusesToErasePublishedCase()
    {
        await using var connection = new SqliteConnection("Data Source=:memory:");
        await connection.OpenAsync();
        await using var db = new PaymentContext(new DbContextOptionsBuilder<PaymentContext>()
            .UseSqlite(connection).UsePayPlannerSqliteMigrations().Options);
        await db.Database.ExecuteSqlRawAsync("""
            CREATE TABLE "InternalChatMessages" ("Id" INTEGER PRIMARY KEY, "Text" TEXT NOT NULL);
            INSERT INTO "InternalChatMessages" VALUES (17, 'Сообщение до обновления');
            """);

        var migration = new AddChatMessageCaseAtPublication();
        var generator = db.GetService<IMigrationsSqlGenerator>();
        async Task ApplyAsync(bool upgrade)
        {
            await using var transaction = await db.Database.BeginTransactionAsync();
            var operations = upgrade ? migration.UpOperations : migration.DownOperations;
            foreach (var command in generator.Generate(operations))
            {
                await db.Database.ExecuteSqlRawAsync(command.CommandText);
            }
            await transaction.CommitAsync();
        }

        await ApplyAsync(true);
        Assert.Null(await db.Database.SqlQueryRaw<int?>("""SELECT "CaseIdAtPublication" AS "Value" FROM "InternalChatMessages" """).SingleAsync());
        await ApplyAsync(false);
        Assert.Equal("Сообщение до обновления", await db.Database.SqlQueryRaw<string>(
            """SELECT "Text" AS "Value" FROM "InternalChatMessages" WHERE "Id" = 17""").SingleAsync());

        await ApplyAsync(true);
        await db.Database.ExecuteSqlRawAsync("""UPDATE "InternalChatMessages" SET "CaseIdAtPublication" = 42 WHERE "Id" = 17""");
        var error = await Assert.ThrowsAsync<SqliteException>(() => ApplyAsync(false));
        Assert.Equal(275, error.SqliteExtendedErrorCode); // SQLITE_CONSTRAINT_CHECK
        Assert.Equal(42, await db.Database.SqlQueryRaw<int>(
            """SELECT "CaseIdAtPublication" AS "Value" FROM "InternalChatMessages" WHERE "Id" = 17""").SingleAsync());
    }
}
