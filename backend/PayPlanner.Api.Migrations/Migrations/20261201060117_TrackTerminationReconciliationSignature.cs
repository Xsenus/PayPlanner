using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PayPlanner.Api.Migrations
{
    /// <inheritdoc />
    public partial class TrackTerminationReconciliationSignature : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<DateTime>(
                name: "EscalatedAtUtc",
                table: "ContractTerminationReconciliationEmails",
                type: "TEXT",
                nullable: true);

            migrationBuilder.Sql("""
                ALTER TABLE "ContractTerminationReconciliationEmails" ADD COLUMN "EscalationTaskId"
                INTEGER REFERENCES "TaskJournalItems" ("Id") ON DELETE SET NULL;
                """);

            migrationBuilder.AddColumn<DateTime>(
                name: "SignatureDueAtUtc",
                table: "ContractTerminationReconciliationEmails",
                type: "TEXT",
                nullable: true);

            migrationBuilder.Sql("""
                ALTER TABLE "ContractTerminationReconciliationEmails" ADD COLUMN "SignatureTaskId"
                INTEGER REFERENCES "TaskJournalItems" ("Id") ON DELETE SET NULL;
                """);

            migrationBuilder.CreateIndex(
                name: "IX_ContractTerminationReconciliationEmails_EscalationTaskId",
                table: "ContractTerminationReconciliationEmails",
                column: "EscalationTaskId",
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_ContractTerminationReconciliationEmails_SignatureTaskId",
                table: "ContractTerminationReconciliationEmails",
                column: "SignatureTaskId",
                unique: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                CREATE TEMP TABLE "TerminationSignatureFollowUpGuard" ("Count" INTEGER NOT NULL CHECK ("Count" = 0));
                INSERT INTO "TerminationSignatureFollowUpGuard"
                SELECT COUNT(*) FROM "ContractTerminationReconciliationEmails"
                WHERE "SignatureDueAtUtc" IS NOT NULL OR "SignatureTaskId" IS NOT NULL
                    OR "EscalatedAtUtc" IS NOT NULL OR "EscalationTaskId" IS NOT NULL;
                DROP TABLE "TerminationSignatureFollowUpGuard";
                """);
            migrationBuilder.DropForeignKey(
                name: "FK_ContractTerminationReconciliationEmails_TaskJournalItems_EscalationTaskId",
                table: "ContractTerminationReconciliationEmails");

            migrationBuilder.DropForeignKey(
                name: "FK_ContractTerminationReconciliationEmails_TaskJournalItems_SignatureTaskId",
                table: "ContractTerminationReconciliationEmails");

            migrationBuilder.DropIndex(
                name: "IX_ContractTerminationReconciliationEmails_EscalationTaskId",
                table: "ContractTerminationReconciliationEmails");

            migrationBuilder.DropIndex(
                name: "IX_ContractTerminationReconciliationEmails_SignatureTaskId",
                table: "ContractTerminationReconciliationEmails");

            migrationBuilder.DropColumn(
                name: "EscalatedAtUtc",
                table: "ContractTerminationReconciliationEmails");

            migrationBuilder.DropColumn(
                name: "EscalationTaskId",
                table: "ContractTerminationReconciliationEmails");

            migrationBuilder.DropColumn(
                name: "SignatureDueAtUtc",
                table: "ContractTerminationReconciliationEmails");

            migrationBuilder.DropColumn(
                name: "SignatureTaskId",
                table: "ContractTerminationReconciliationEmails");
        }
    }
}
