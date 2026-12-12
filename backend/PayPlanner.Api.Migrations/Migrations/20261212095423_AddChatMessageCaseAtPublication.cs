using Microsoft.EntityFrameworkCore.Migrations;
using Microsoft.EntityFrameworkCore.Infrastructure;
using PayPlanner.Api.Data;

#nullable disable

namespace PayPlanner.Api.Migrations
{
    [DbContext(typeof(PaymentContext))]
    [Migration("20261212095423_AddChatMessageCaseAtPublication")]
    public sealed class AddChatMessageCaseAtPublication : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<int>(
                name: "CaseIdAtPublication",
                table: "InternalChatMessages",
                type: "INTEGER",
                nullable: true);

            migrationBuilder.CreateIndex(
                name: "IX_InternalChatMessages_CaseAtPublication_Id",
                table: "InternalChatMessages",
                columns: new[] { "CaseIdAtPublication", "Id" },
                filter: "\"CaseIdAtPublication\" IS NOT NULL");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                CREATE TEMP TABLE "MessageCaseRollbackGuard" ("HasRows" INTEGER NOT NULL CHECK ("HasRows" = 0));
                INSERT INTO "MessageCaseRollbackGuard" SELECT EXISTS (SELECT 1 FROM "InternalChatMessages" WHERE "CaseIdAtPublication" IS NOT NULL);
                DROP TABLE "MessageCaseRollbackGuard";
                """);
            migrationBuilder.DropIndex(
                name: "IX_InternalChatMessages_CaseAtPublication_Id",
                table: "InternalChatMessages");

            // This guarded, hand-authored migration has no generated target model
            // for the SQLite provider to rebuild. Use the native SQLite operation.
            migrationBuilder.Sql("""ALTER TABLE "InternalChatMessages" DROP COLUMN "CaseIdAtPublication";""");
        }
    }
}
