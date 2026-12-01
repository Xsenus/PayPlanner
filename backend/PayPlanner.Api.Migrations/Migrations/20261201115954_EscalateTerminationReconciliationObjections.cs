using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PayPlanner.Api.Migrations
{
    /// <inheritdoc />
    public partial class EscalateTerminationReconciliationObjections : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<DateTime>(
                name: "EscalatedAtUtc",
                table: "ContractTerminationReconciliationObjections",
                type: "TEXT",
                nullable: true);

            migrationBuilder.Sql("""
                ALTER TABLE "ContractTerminationReconciliationObjections" ADD COLUMN "EscalationTaskId"
                INTEGER REFERENCES "TaskJournalItems" ("Id") ON DELETE SET NULL;
                """);

            migrationBuilder.CreateIndex(
                name: "IX_ContractTerminationReconciliationObjections_EscalationTaskId",
                table: "ContractTerminationReconciliationObjections",
                column: "EscalationTaskId",
                unique: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                CREATE TEMP TABLE "TerminationObjectionEscalationGuard" ("Count" INTEGER NOT NULL CHECK ("Count" = 0));
                INSERT INTO "TerminationObjectionEscalationGuard"
                SELECT COUNT(*) FROM "ContractTerminationReconciliationObjections"
                WHERE "EscalatedAtUtc" IS NOT NULL OR "EscalationTaskId" IS NOT NULL;
                DROP TABLE "TerminationObjectionEscalationGuard";
                """);
            migrationBuilder.DropForeignKey(
                name: "FK_ContractTerminationReconciliationObjections_TaskJournalItems_EscalationTaskId",
                table: "ContractTerminationReconciliationObjections");

            migrationBuilder.DropIndex(
                name: "IX_ContractTerminationReconciliationObjections_EscalationTaskId",
                table: "ContractTerminationReconciliationObjections");

            migrationBuilder.DropColumn(
                name: "EscalatedAtUtc",
                table: "ContractTerminationReconciliationObjections");

            migrationBuilder.DropColumn(
                name: "EscalationTaskId",
                table: "ContractTerminationReconciliationObjections");
        }
    }
}
