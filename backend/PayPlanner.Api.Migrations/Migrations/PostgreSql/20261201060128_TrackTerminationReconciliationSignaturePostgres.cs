using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PayPlanner.Api.Migrations.PostgreSql
{
    /// <inheritdoc />
    public partial class TrackTerminationReconciliationSignaturePostgres : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<DateTime>(
                name: "EscalatedAtUtc",
                table: "ContractTerminationReconciliationEmails",
                type: "timestamp without time zone",
                nullable: true);

            migrationBuilder.AddColumn<int>(
                name: "EscalationTaskId",
                table: "ContractTerminationReconciliationEmails",
                type: "integer",
                nullable: true);

            migrationBuilder.AddColumn<DateTime>(
                name: "SignatureDueAtUtc",
                table: "ContractTerminationReconciliationEmails",
                type: "timestamp without time zone",
                nullable: true);

            migrationBuilder.AddColumn<int>(
                name: "SignatureTaskId",
                table: "ContractTerminationReconciliationEmails",
                type: "integer",
                nullable: true);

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

            migrationBuilder.AddForeignKey(
                name: "FK_ContractTerminationReconciliationEmails_TaskJournalItems_Es~",
                table: "ContractTerminationReconciliationEmails",
                column: "EscalationTaskId",
                principalTable: "TaskJournalItems",
                principalColumn: "Id",
                onDelete: ReferentialAction.SetNull);

            migrationBuilder.AddForeignKey(
                name: "FK_ContractTerminationReconciliationEmails_TaskJournalItems_Si~",
                table: "ContractTerminationReconciliationEmails",
                column: "SignatureTaskId",
                principalTable: "TaskJournalItems",
                principalColumn: "Id",
                onDelete: ReferentialAction.SetNull);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                LOCK TABLE "ContractTerminationReconciliationEmails" IN ACCESS EXCLUSIVE MODE;
                DO $$
                BEGIN
                    IF EXISTS (SELECT 1 FROM "ContractTerminationReconciliationEmails"
                        WHERE "SignatureDueAtUtc" IS NOT NULL OR "SignatureTaskId" IS NOT NULL
                            OR "EscalatedAtUtc" IS NOT NULL OR "EscalationTaskId" IS NOT NULL) THEN
                        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Termination reconciliation signature follow-up cannot be discarded by migration rollback.';
                    END IF;
                END $$;
                """);
            migrationBuilder.DropForeignKey(
                name: "FK_ContractTerminationReconciliationEmails_TaskJournalItems_Es~",
                table: "ContractTerminationReconciliationEmails");

            migrationBuilder.DropForeignKey(
                name: "FK_ContractTerminationReconciliationEmails_TaskJournalItems_Si~",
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
