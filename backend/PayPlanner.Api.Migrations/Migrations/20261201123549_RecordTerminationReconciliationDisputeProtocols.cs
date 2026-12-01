using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PayPlanner.Api.Migrations
{
    /// <inheritdoc />
    public partial class RecordTerminationReconciliationDisputeProtocols : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<decimal>(
                name: "DisputedAmount",
                table: "ContractTerminationReconciliationObjections",
                type: "TEXT",
                precision: 18,
                scale: 2,
                nullable: true);

            migrationBuilder.CreateTable(
                name: "ContractTerminationReconciliationDisputeProtocols",
                columns: table => new
                {
                    VersionId = table.Column<Guid>(type: "TEXT", nullable: false),
                    SignedCaseId = table.Column<int>(type: "INTEGER", nullable: false),
                    SignedDocumentId = table.Column<int>(type: "INTEGER", nullable: false),
                    SignedDocumentVersion = table.Column<int>(type: "INTEGER", nullable: false),
                    ProtocolCaseId = table.Column<int>(type: "INTEGER", nullable: false),
                    ProtocolDocumentId = table.Column<int>(type: "INTEGER", nullable: false),
                    ProtocolDocumentVersion = table.Column<int>(type: "INTEGER", nullable: false),
                    RecordedAtUtc = table.Column<DateTime>(type: "TEXT", nullable: false),
                    RecordedByUserId = table.Column<int>(type: "INTEGER", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_ContractTerminationReconciliationDisputeProtocols", x => x.VersionId);
                    table.ForeignKey(
                        name: "FK_ContractTerminationReconciliationDisputeProtocols_ClientCaseDocuments_ProtocolDocumentId",
                        column: x => x.ProtocolDocumentId,
                        principalTable: "ClientCaseDocuments",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_ContractTerminationReconciliationDisputeProtocols_ClientCaseDocuments_SignedDocumentId",
                        column: x => x.SignedDocumentId,
                        principalTable: "ClientCaseDocuments",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_ContractTerminationReconciliationDisputeProtocols_ContractTerminationReconciliationObjections_VersionId",
                        column: x => x.VersionId,
                        principalTable: "ContractTerminationReconciliationObjections",
                        principalColumn: "VersionId",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateIndex(
                name: "IX_ContractTerminationReconciliationDisputeProtocols_ProtocolCaseId",
                table: "ContractTerminationReconciliationDisputeProtocols",
                column: "ProtocolCaseId");

            migrationBuilder.CreateIndex(
                name: "IX_ContractTerminationReconciliationDisputeProtocols_ProtocolDocumentId",
                table: "ContractTerminationReconciliationDisputeProtocols",
                column: "ProtocolDocumentId",
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_ContractTerminationReconciliationDisputeProtocols_SignedCaseId",
                table: "ContractTerminationReconciliationDisputeProtocols",
                column: "SignedCaseId");

            migrationBuilder.CreateIndex(
                name: "IX_ContractTerminationReconciliationDisputeProtocols_SignedDocumentId",
                table: "ContractTerminationReconciliationDisputeProtocols",
                column: "SignedDocumentId",
                unique: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                CREATE TEMP TABLE "TerminationDisputeProtocolGuard" ("Count" INTEGER NOT NULL CHECK ("Count" = 0));
                INSERT INTO "TerminationDisputeProtocolGuard"
                SELECT (SELECT COUNT(*) FROM "ContractTerminationReconciliationDisputeProtocols")
                     + (SELECT COUNT(*) FROM "ContractTerminationReconciliationObjections" WHERE "DisputedAmount" IS NOT NULL);
                DROP TABLE "TerminationDisputeProtocolGuard";
                """);
            migrationBuilder.DropTable(
                name: "ContractTerminationReconciliationDisputeProtocols");

            migrationBuilder.DropColumn(
                name: "DisputedAmount",
                table: "ContractTerminationReconciliationObjections");
        }
    }
}
