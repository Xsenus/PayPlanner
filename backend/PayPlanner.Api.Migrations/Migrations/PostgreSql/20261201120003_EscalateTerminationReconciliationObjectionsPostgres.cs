using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PayPlanner.Api.Migrations.PostgreSql
{
    /// <inheritdoc />
    public partial class EscalateTerminationReconciliationObjectionsPostgres : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<DateTime>(
                name: "EscalatedAtUtc",
                table: "ContractTerminationReconciliationObjections",
                type: "timestamp without time zone",
                nullable: true);

            migrationBuilder.AddColumn<int>(
                name: "EscalationTaskId",
                table: "ContractTerminationReconciliationObjections",
                type: "integer",
                nullable: true);

            migrationBuilder.CreateIndex(
                name: "IX_ContractTerminationReconciliationObjections_EscalationTaskId",
                table: "ContractTerminationReconciliationObjections",
                column: "EscalationTaskId",
                unique: true);

            migrationBuilder.AddForeignKey(
                name: "FK_ContractTerminationReconciliationObjections_TaskJournalItem~",
                table: "ContractTerminationReconciliationObjections",
                column: "EscalationTaskId",
                principalTable: "TaskJournalItems",
                principalColumn: "Id",
                onDelete: ReferentialAction.SetNull);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                LOCK TABLE "ContractTerminationReconciliationObjections" IN ACCESS EXCLUSIVE MODE;
                DO $$
                BEGIN
                    IF EXISTS (SELECT 1 FROM "ContractTerminationReconciliationObjections"
                        WHERE "EscalatedAtUtc" IS NOT NULL OR "EscalationTaskId" IS NOT NULL) THEN
                        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Termination reconciliation objection escalation cannot be discarded by migration rollback.';
                    END IF;
                END $$;
                """);
            migrationBuilder.DropForeignKey(
                name: "FK_ContractTerminationReconciliationObjections_TaskJournalItem~",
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
