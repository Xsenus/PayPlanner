using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PayPlanner.Api.Migrations
{
    /// <inheritdoc />
    public partial class EscalateClientReconciliationSignature : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<DateTime>(
                name: "EscalatedAtUtc",
                table: "ClientReconciliationSignatures",
                type: "TEXT",
                nullable: true);

            migrationBuilder.AddColumn<int>(
                name: "EscalationTaskId",
                table: "ClientReconciliationSignatures",
                type: "INTEGER",
                nullable: true);

            migrationBuilder.CreateIndex(
                name: "IX_ClientReconciliationSignatures_EscalationTaskId",
                table: "ClientReconciliationSignatures",
                column: "EscalationTaskId",
                unique: true);

            migrationBuilder.AddForeignKey(
                name: "FK_ClientReconciliationSignatures_TaskJournalItems_EscalationTaskId",
                table: "ClientReconciliationSignatures",
                column: "EscalationTaskId",
                principalTable: "TaskJournalItems",
                principalColumn: "Id",
                onDelete: ReferentialAction.SetNull);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                CREATE TEMP TABLE "ReconciliationEscalationDowngradeGuard" ("Count" INTEGER NOT NULL CHECK ("Count" = 0));
                INSERT INTO "ReconciliationEscalationDowngradeGuard"
                    SELECT COUNT(*) FROM "ClientReconciliationSignatures" WHERE "EscalatedAtUtc" IS NOT NULL OR "EscalationTaskId" IS NOT NULL;
                DROP TABLE "ReconciliationEscalationDowngradeGuard";
                """);
            migrationBuilder.DropForeignKey(
                name: "FK_ClientReconciliationSignatures_TaskJournalItems_EscalationTaskId",
                table: "ClientReconciliationSignatures");

            migrationBuilder.DropIndex(
                name: "IX_ClientReconciliationSignatures_EscalationTaskId",
                table: "ClientReconciliationSignatures");

            migrationBuilder.DropColumn(
                name: "EscalatedAtUtc",
                table: "ClientReconciliationSignatures");

            migrationBuilder.DropColumn(
                name: "EscalationTaskId",
                table: "ClientReconciliationSignatures");
        }
    }
}
