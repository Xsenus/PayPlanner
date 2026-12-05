using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using PayPlanner.Api.Data;

namespace PayPlanner.Api.Migrations.PostgreSql;

[DbContext(typeof(PostgreSqlPaymentContext))]
[Migration("20261202173010_AddTaskDeletionSmsIntentsPostgreSql")]
public sealed class AddTaskDeletionSmsIntentsPostgreSql : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.CreateTable(
            name: "TaskDeletionSmsIntents",
            columns: table => new
            {
                Id = table.Column<Guid>(type: "uuid", nullable: false),
                BlockedAt = table.Column<DateTime>(type: "timestamp without time zone", nullable: true),
                CompletedAt = table.Column<DateTime>(type: "timestamp without time zone", nullable: true),
                CreatedAt = table.Column<DateTime>(type: "timestamp without time zone", nullable: false),
                EventKey = table.Column<string>(type: "character varying(240)", maxLength: 240, nullable: false),
                FailedAttempts = table.Column<int>(type: "integer", nullable: false),
                FailureCode = table.Column<string>(type: "character varying(32)", maxLength: 32, nullable: true),
                LeaseToken = table.Column<string>(type: "character varying(32)", maxLength: 32, nullable: true),
                LeaseUntil = table.Column<DateTime>(type: "timestamp without time zone", nullable: true),
                NextAttemptAt = table.Column<DateTime>(type: "timestamp without time zone", nullable: false),
                NextSender = table.Column<int>(type: "integer", nullable: false),
                ProtectedMessage = table.Column<string>(type: "text", nullable: true),
                RecipientUserId = table.Column<int>(type: "integer", nullable: false),
                SalesRequestId = table.Column<int>(type: "integer", nullable: true),
                SenderIdsJson = table.Column<string>(type: "text", nullable: true),
                TaskId = table.Column<int>(type: "integer", nullable: false),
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
            DO $$ BEGIN
                IF EXISTS (SELECT 1 FROM "TaskDeletionSmsIntents" WHERE "CompletedAt" IS NULL) THEN
                    RAISE EXCEPTION 'Committed task deletion SMS intents require their recovery schema' USING ERRCODE = '23514';
                END IF;
            END $$;
            """);
        migrationBuilder.DropTable(name: "TaskDeletionSmsIntents");
    }
}
