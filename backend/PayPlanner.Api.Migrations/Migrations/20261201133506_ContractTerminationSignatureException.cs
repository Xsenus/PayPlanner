using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PayPlanner.Api.Migrations
{
    /// <inheritdoc />
    public partial class ContractTerminationSignatureException : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "ContractTerminationReconciliationSignatureExceptions",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "TEXT", nullable: false),
                    VersionId = table.Column<Guid>(type: "TEXT", nullable: false),
                    DraftVersion = table.Column<Guid>(type: "TEXT", nullable: false),
                    SentAttemptId = table.Column<Guid>(type: "TEXT", nullable: false),
                    CaseId = table.Column<int>(type: "INTEGER", nullable: false),
                    DocumentId = table.Column<int>(type: "INTEGER", nullable: false),
                    DocumentVersion = table.Column<int>(type: "INTEGER", nullable: false),
                    ApprovedAtUtc = table.Column<DateTime>(type: "TEXT", nullable: false),
                    ApprovedByUserId = table.Column<int>(type: "INTEGER", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_ContractTerminationReconciliationSignatureExceptions", x => x.Id);
                    table.ForeignKey(
                        name: "FK_ContractTerminationReconciliationSignatureExceptions_ClientCaseDocuments_DocumentId",
                        column: x => x.DocumentId,
                        principalTable: "ClientCaseDocuments",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_ContractTerminationReconciliationSignatureExceptions_ContractTerminationReconciliationVersions_VersionId",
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
                name: "IX_ContractTerminationReconciliationSignatureExceptions_DocumentId",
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
                CREATE TEMP TABLE "TerminationSignatureExceptionGuard" ("Count" INTEGER NOT NULL CHECK ("Count" = 0));
                INSERT INTO "TerminationSignatureExceptionGuard" SELECT COUNT(*) FROM "ContractTerminationReconciliationSignatureExceptions";
                DROP TABLE "TerminationSignatureExceptionGuard";
                """);
            migrationBuilder.DropTable(
                name: "ContractTerminationReconciliationSignatureExceptions");
        }
    }
}
