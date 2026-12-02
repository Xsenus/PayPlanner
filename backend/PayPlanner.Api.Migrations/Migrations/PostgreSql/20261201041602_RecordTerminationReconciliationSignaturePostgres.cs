using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PayPlanner.Api.Migrations.PostgreSql
{
    /// <inheritdoc />
    public partial class RecordTerminationReconciliationSignaturePostgres : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "ContractTerminationReconciliationSignatures",
                columns: table => new
                {
                    VersionId = table.Column<Guid>(type: "uuid", nullable: false),
                    CaseId = table.Column<int>(type: "integer", nullable: false),
                    SignedDocumentId = table.Column<int>(type: "integer", nullable: false),
                    SignedDocumentVersion = table.Column<int>(type: "integer", nullable: false),
                    RecordedByUserId = table.Column<int>(type: "integer", nullable: false),
                    RecordedAtUtc = table.Column<DateTime>(type: "timestamp without time zone", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_ContractTerminationReconciliationSignatures", x => x.VersionId);
                    table.ForeignKey(
                        name: "FK_ContractTerminationReconciliationSignatures_ClientCaseDocum~",
                        column: x => x.SignedDocumentId,
                        principalTable: "ClientCaseDocuments",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_ContractTerminationReconciliationSignatures_ContractTermina~",
                        column: x => x.VersionId,
                        principalTable: "ContractTerminationReconciliationVersions",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateIndex(
                name: "IX_ContractTerminationReconciliationSignatures_SignedDocumentId",
                table: "ContractTerminationReconciliationSignatures",
                column: "SignedDocumentId",
                unique: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                LOCK TABLE "ContractTerminationReconciliationSignatures" IN ACCESS EXCLUSIVE MODE;
                DO $$
                BEGIN
                    IF EXISTS (SELECT 1 FROM "ContractTerminationReconciliationSignatures") THEN
                        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Termination reconciliation signatures cannot be discarded by migration rollback.';
                    END IF;
                END $$;
                """);
            migrationBuilder.DropTable(
                name: "ContractTerminationReconciliationSignatures");
        }
    }
}
