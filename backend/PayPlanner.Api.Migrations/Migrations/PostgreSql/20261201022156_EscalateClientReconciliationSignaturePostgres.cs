using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PayPlanner.Api.Migrations.PostgreSql
{
    /// <inheritdoc />
    public partial class EscalateClientReconciliationSignaturePostgres : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<DateTime>(
                name: "EscalatedAtUtc",
                table: "ClientReconciliationSignatures",
                type: "timestamp without time zone",
                nullable: true);

            migrationBuilder.AddColumn<int>(
                name: "EscalationTaskId",
                table: "ClientReconciliationSignatures",
                type: "integer",
                nullable: true);

            migrationBuilder.CreateIndex(
                name: "IX_ClientReconciliationSignatures_EscalationTaskId",
                table: "ClientReconciliationSignatures",
                column: "EscalationTaskId",
                unique: true);

            migrationBuilder.AddForeignKey(
                name: "FK_ClientReconciliationSignatures_TaskJournalItems_EscalationT~",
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
                LOCK TABLE "ClientReconciliationSignatures" IN ACCESS EXCLUSIVE MODE;
                DO $$
                BEGIN
                    IF EXISTS (SELECT 1 FROM "ClientReconciliationSignatures" WHERE "EscalatedAtUtc" IS NOT NULL OR "EscalationTaskId" IS NOT NULL) THEN
                        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Reconciliation escalation history cannot be discarded by migration rollback.';
                    END IF;
                END $$;
                """);
            migrationBuilder.DropForeignKey(
                name: "FK_ClientReconciliationSignatures_TaskJournalItems_EscalationT~",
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
