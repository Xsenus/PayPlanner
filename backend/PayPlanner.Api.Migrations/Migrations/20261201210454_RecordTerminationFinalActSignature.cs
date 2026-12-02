using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PayPlanner.Api.Migrations
{
    /// <inheritdoc />
    public partial class RecordTerminationFinalActSignature : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "ContractTerminationFinalActSignatures",
                columns: table => new
                {
                    ProcessId = table.Column<Guid>(type: "TEXT", nullable: false),
                    CompanyId = table.Column<int>(type: "INTEGER", nullable: false),
                    ClientId = table.Column<int>(type: "INTEGER", nullable: true),
                    LegalEntityId = table.Column<int>(type: "INTEGER", nullable: true),
                    ContentSha256 = table.Column<string>(type: "TEXT", maxLength: 64, nullable: false),
                    CaseId = table.Column<int>(type: "INTEGER", nullable: false),
                    SignedDocumentId = table.Column<int>(type: "INTEGER", nullable: false),
                    SignedDocumentVersion = table.Column<int>(type: "INTEGER", nullable: false),
                    RecordedAtUtc = table.Column<DateTime>(type: "TEXT", nullable: false),
                    RecordedByUserId = table.Column<int>(type: "INTEGER", nullable: false),
                    ReviewTaskId = table.Column<int>(type: "INTEGER", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_ContractTerminationFinalActSignatures", x => x.ProcessId);
                    table.ForeignKey(
                        name: "FK_ContractTerminationFinalActSignatures_ClientCaseDocuments_SignedDocumentId",
                        column: x => x.SignedDocumentId,
                        principalTable: "ClientCaseDocuments",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_ContractTerminationFinalActSignatures_ContractTerminationProcesses_ProcessId",
                        column: x => x.ProcessId,
                        principalTable: "ContractTerminationProcesses",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_ContractTerminationFinalActSignatures_TaskJournalItems_ReviewTaskId",
                        column: x => x.ReviewTaskId,
                        principalTable: "TaskJournalItems",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.SetNull);
                });

            migrationBuilder.CreateIndex(
                name: "IX_ContractTerminationFinalActSignatures_ReviewTaskId",
                table: "ContractTerminationFinalActSignatures",
                column: "ReviewTaskId",
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_ContractTerminationFinalActSignatures_SignedDocumentId",
                table: "ContractTerminationFinalActSignatures",
                column: "SignedDocumentId",
                unique: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                CREATE TEMP TABLE "FinalActSignatureRollbackGuard" ("Count" INTEGER NOT NULL CHECK ("Count" = 0));
                INSERT INTO "FinalActSignatureRollbackGuard" SELECT COUNT(*) FROM "ContractTerminationFinalActSignatures";
                DROP TABLE "FinalActSignatureRollbackGuard";
                """);
            migrationBuilder.DropTable(
                name: "ContractTerminationFinalActSignatures");
        }
    }
}
