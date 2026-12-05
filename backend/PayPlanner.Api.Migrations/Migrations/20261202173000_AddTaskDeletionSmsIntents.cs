using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using PayPlanner.Api.Data;

namespace PayPlanner.Api.Migrations;

[DbContext(typeof(PaymentContext))]
[Migration("20261202173000_AddTaskDeletionSmsIntents")]
public sealed class AddTaskDeletionSmsIntents : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.CreateTable(
            name: "TaskDeletionSmsIntents",
            columns: table => new
            {
                Id = table.Column<Guid>(type: "TEXT", nullable: false),
                BlockedAt = table.Column<DateTime>(type: "TEXT", nullable: true),
                CompletedAt = table.Column<DateTime>(type: "TEXT", nullable: true),
                CreatedAt = table.Column<DateTime>(type: "TEXT", nullable: false),
                EventKey = table.Column<string>(type: "TEXT", maxLength: 240, nullable: false),
                FailedAttempts = table.Column<int>(type: "INTEGER", nullable: false),
                FailureCode = table.Column<string>(type: "TEXT", maxLength: 32, nullable: true),
                LeaseToken = table.Column<string>(type: "TEXT", maxLength: 32, nullable: true),
                LeaseUntil = table.Column<DateTime>(type: "TEXT", nullable: true),
                NextAttemptAt = table.Column<DateTime>(type: "TEXT", nullable: false),
                NextSender = table.Column<int>(type: "INTEGER", nullable: false),
                ProtectedMessage = table.Column<string>(type: "TEXT", nullable: true),
                RecipientUserId = table.Column<int>(type: "INTEGER", nullable: false),
                SalesRequestId = table.Column<int>(type: "INTEGER", nullable: true),
                SenderIdsJson = table.Column<string>(type: "TEXT", nullable: true),
                TaskId = table.Column<int>(type: "INTEGER", nullable: false),
            },
            constraints: table => table.PrimaryKey("PK_TaskDeletionSmsIntents", item => item.Id));
        migrationBuilder.CreateIndex(
            name: "IX_TaskDeletionSmsIntents_Due",
            table: "TaskDeletionSmsIntents",
            columns: new[] { "CompletedAt", "BlockedAt", "NextAttemptAt", "Id" });
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.Sql("""
            CREATE TEMP TABLE "__TaskDeletionSmsDownGuard" ("Blocked" INTEGER NOT NULL CHECK ("Blocked" = 0));
            INSERT INTO "__TaskDeletionSmsDownGuard" ("Blocked")
            SELECT 1 WHERE EXISTS (SELECT 1 FROM "TaskDeletionSmsIntents" WHERE "CompletedAt" IS NULL);
            DROP TABLE "__TaskDeletionSmsDownGuard";
            """);
        migrationBuilder.DropTable(name: "TaskDeletionSmsIntents");
    }
}
