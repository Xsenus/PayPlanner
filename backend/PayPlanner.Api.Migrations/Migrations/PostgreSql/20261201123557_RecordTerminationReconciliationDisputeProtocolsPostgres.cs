using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PayPlanner.Api.Migrations.PostgreSql
{
    /// <inheritdoc />
    public partial class RecordTerminationReconciliationDisputeProtocolsPostgres : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<decimal>(
                name: "DisputedAmount",
                table: "ContractTerminationReconciliationObjections",
                type: "numeric(18,2)",
                precision: 18,
                scale: 2,
                nullable: true);

            migrationBuilder.CreateTable(
                name: "ContractTerminationReconciliationDisputeProtocols",
                columns: table => new
                {
                    VersionId = table.Column<Guid>(type: "uuid", nullable: false),
                    SignedCaseId = table.Column<int>(type: "integer", nullable: false),
                    SignedDocumentId = table.Column<int>(type: "integer", nullable: false),
                    SignedDocumentVersion = table.Column<int>(type: "integer", nullable: false),
                    ProtocolCaseId = table.Column<int>(type: "integer", nullable: false),
                    ProtocolDocumentId = table.Column<int>(type: "integer", nullable: false),
                    ProtocolDocumentVersion = table.Column<int>(type: "integer", nullable: false),
                    RecordedAtUtc = table.Column<DateTime>(type: "timestamp without time zone", nullable: false),
                    RecordedByUserId = table.Column<int>(type: "integer", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_ContractTerminationReconciliationDisputeProtocols", x => x.VersionId);
                    table.ForeignKey(
                        name: "FK_ContractTerminationReconciliationDisputeProtocols_ClientCas~",
                        column: x => x.ProtocolDocumentId,
                        principalTable: "ClientCaseDocuments",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_ContractTerminationReconciliationDisputeProtocols_ClientCa~1",
                        column: x => x.SignedDocumentId,
                        principalTable: "ClientCaseDocuments",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_ContractTerminationReconciliationDisputeProtocols_ContractT~",
                        column: x => x.VersionId,
                        principalTable: "ContractTerminationReconciliationObjections",
                        principalColumn: "VersionId",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateIndex(
                name: "IX_ContractTerminationReconciliationDisputeProtocols_ProtocolC~",
                table: "ContractTerminationReconciliationDisputeProtocols",
                column: "ProtocolCaseId");

            migrationBuilder.CreateIndex(
                name: "IX_ContractTerminationReconciliationDisputeProtocols_ProtocolD~",
                table: "ContractTerminationReconciliationDisputeProtocols",
                column: "ProtocolDocumentId",
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_ContractTerminationReconciliationDisputeProtocols_SignedCas~",
                table: "ContractTerminationReconciliationDisputeProtocols",
                column: "SignedCaseId");

            migrationBuilder.CreateIndex(
                name: "IX_ContractTerminationReconciliationDisputeProtocols_SignedDoc~",
                table: "ContractTerminationReconciliationDisputeProtocols",
                column: "SignedDocumentId",
                unique: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                LOCK TABLE "ContractTerminationReconciliationObjections", "ContractTerminationReconciliationDisputeProtocols" IN ACCESS EXCLUSIVE MODE;
                DO $$
                BEGIN
                    IF EXISTS (SELECT 1 FROM "ContractTerminationReconciliationDisputeProtocols")
                        OR EXISTS (SELECT 1 FROM "ContractTerminationReconciliationObjections" WHERE "DisputedAmount" IS NOT NULL) THEN
                        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Termination reconciliation dispute files and amounts cannot be discarded by migration rollback.';
                    END IF;
                END $$;
                """);
            migrationBuilder.DropTable(
                name: "ContractTerminationReconciliationDisputeProtocols");

            migrationBuilder.DropColumn(
                name: "DisputedAmount",
                table: "ContractTerminationReconciliationObjections");
        }
    }
}
