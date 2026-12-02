using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PayPlanner.Api.Migrations.PostgreSql
{
    /// <inheritdoc />
    public partial class RecordTerminationFinalActSignaturePostgres : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "ContractTerminationFinalActSignatures",
                columns: table => new
                {
                    ProcessId = table.Column<Guid>(type: "uuid", nullable: false),
                    CompanyId = table.Column<int>(type: "integer", nullable: false),
                    ClientId = table.Column<int>(type: "integer", nullable: true),
                    LegalEntityId = table.Column<int>(type: "integer", nullable: true),
                    ContentSha256 = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: false),
                    CaseId = table.Column<int>(type: "integer", nullable: false),
                    SignedDocumentId = table.Column<int>(type: "integer", nullable: false),
                    SignedDocumentVersion = table.Column<int>(type: "integer", nullable: false),
                    RecordedAtUtc = table.Column<DateTime>(type: "timestamp without time zone", nullable: false),
                    RecordedByUserId = table.Column<int>(type: "integer", nullable: false),
                    ReviewTaskId = table.Column<int>(type: "integer", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_ContractTerminationFinalActSignatures", x => x.ProcessId);
                    table.ForeignKey(
                        name: "FK_ContractTerminationFinalActSignatures_ClientCaseDocuments_S~",
                        column: x => x.SignedDocumentId,
                        principalTable: "ClientCaseDocuments",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_ContractTerminationFinalActSignatures_ContractTerminationPr~",
                        column: x => x.ProcessId,
                        principalTable: "ContractTerminationProcesses",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_ContractTerminationFinalActSignatures_TaskJournalItems_Revi~",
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
                DO $$
                BEGIN
                    IF EXISTS (SELECT 1 FROM "ContractTerminationFinalActSignatures") THEN
                        RAISE check_violation USING MESSAGE = 'Cannot remove registered final act signatures.';
                    END IF;
                END $$;
                """);
            migrationBuilder.DropTable(
                name: "ContractTerminationFinalActSignatures");
        }
    }
}
