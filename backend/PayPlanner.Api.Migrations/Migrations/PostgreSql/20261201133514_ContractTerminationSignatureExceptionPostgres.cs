using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PayPlanner.Api.Migrations.PostgreSql
{
    /// <inheritdoc />
    public partial class ContractTerminationSignatureExceptionPostgres : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "ContractTerminationReconciliationSignatureExceptions",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    VersionId = table.Column<Guid>(type: "uuid", nullable: false),
                    DraftVersion = table.Column<Guid>(type: "uuid", nullable: false),
                    SentAttemptId = table.Column<Guid>(type: "uuid", nullable: false),
                    CaseId = table.Column<int>(type: "integer", nullable: false),
                    DocumentId = table.Column<int>(type: "integer", nullable: false),
                    DocumentVersion = table.Column<int>(type: "integer", nullable: false),
                    ApprovedAtUtc = table.Column<DateTime>(type: "timestamp without time zone", nullable: false),
                    ApprovedByUserId = table.Column<int>(type: "integer", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_ContractTerminationReconciliationSignatureExceptions", x => x.Id);
                    table.ForeignKey(
                        name: "FK_ContractTerminationReconciliationSignatureExceptions_Client~",
                        column: x => x.DocumentId,
                        principalTable: "ClientCaseDocuments",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_ContractTerminationReconciliationSignatureExceptions_Contra~",
                        column: x => x.VersionId,
                        principalTable: "ContractTerminationReconciliationVersions",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateIndex(
                name: "IX_ContractTerminationReconciliationSignatureExceptions_CaseId",
                table: "ContractTerminationReconciliationSignatureExceptions",
                column: "CaseId");

            migrationBuilder.CreateIndex(
                name: "IX_ContractTerminationReconciliationSignatureExceptions_Docume~",
                table: "ContractTerminationReconciliationSignatureExceptions",
                column: "DocumentId");

            migrationBuilder.CreateIndex(
                name: "IX_TerminationReconciliationSignatureException_Approval",
                table: "ContractTerminationReconciliationSignatureExceptions",
                columns: new[] { "VersionId", "DraftVersion", "SentAttemptId" },
                unique: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                LOCK TABLE "ContractTerminationReconciliationSignatureExceptions" IN ACCESS EXCLUSIVE MODE;
                DO $$
                BEGIN
                    IF EXISTS (SELECT 1 FROM "ContractTerminationReconciliationSignatureExceptions") THEN
                        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Termination signature exceptions cannot be discarded by migration rollback.';
                    END IF;
                END $$;
                """);
            migrationBuilder.DropTable(
                name: "ContractTerminationReconciliationSignatureExceptions");
        }
    }
}
