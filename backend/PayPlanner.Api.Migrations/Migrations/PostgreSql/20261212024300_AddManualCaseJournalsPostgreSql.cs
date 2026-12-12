using System;
using Microsoft.EntityFrameworkCore.Infrastructure;
using PayPlanner.Api.Data;
using Microsoft.EntityFrameworkCore.Migrations;
using Npgsql.EntityFrameworkCore.PostgreSQL.Metadata;

#nullable disable

namespace PayPlanner.Api.Migrations.PostgreSql
{
    [DbContext(typeof(PostgreSqlPaymentContext))]
    [Migration("20261212024300_AddManualCaseJournalsPostgreSql")]
    public sealed class AddManualCaseJournalsPostgreSql : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "CaseJournalEntries",
                columns: table => new
                {
                    Id = table.Column<int>(type: "integer", nullable: false)
                        .Annotation("Npgsql:ValueGenerationStrategy", NpgsqlValueGenerationStrategy.IdentityByDefaultColumn),
                    ClientCaseId = table.Column<int>(type: "integer", nullable: false),
                    Kind = table.Column<string>(type: "character varying(16)", maxLength: 16, nullable: false),
                    NumberKey = table.Column<string>(type: "character varying(80)", maxLength: 80, nullable: true),
                    CurrentVersion = table.Column<int>(type: "integer", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_CaseJournalEntries", x => x.Id);
                    table.ForeignKey(
                        name: "FK_CaseJournalEntries_ClientCases_ClientCaseId",
                        column: x => x.ClientCaseId,
                        principalTable: "ClientCases",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                });

            migrationBuilder.CreateTable(
                name: "CaseJournalRevisions",
                columns: table => new
                {
                    Id = table.Column<int>(type: "integer", nullable: false)
                        .Annotation("Npgsql:ValueGenerationStrategy", NpgsqlValueGenerationStrategy.IdentityByDefaultColumn),
                    EntryId = table.Column<int>(type: "integer", nullable: false),
                    Version = table.Column<int>(type: "integer", nullable: false),
                    OperationId = table.Column<Guid>(type: "uuid", nullable: false),
                    RequestHash = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: false),
                    OccurredAt = table.Column<DateTime>(type: "timestamp without time zone", nullable: false),
                    CreatedAt = table.Column<DateTime>(type: "timestamp without time zone", nullable: false),
                    AuthorId = table.Column<int>(type: "integer", nullable: false),
                    AuthorName = table.Column<string>(type: "character varying(256)", maxLength: 256, nullable: false),
                    Status = table.Column<string>(type: "character varying(16)", maxLength: 16, nullable: false),
                    Note = table.Column<string>(type: "character varying(1000)", maxLength: 1000, nullable: true),
                    DocumentId = table.Column<int>(type: "integer", nullable: true),
                    Direction = table.Column<string>(type: "character varying(12)", maxLength: 12, nullable: true),
                    ItemType = table.Column<string>(type: "character varying(12)", maxLength: 12, nullable: true),
                    Correspondent = table.Column<string>(type: "character varying(250)", maxLength: 250, nullable: true),
                    TrackingNumber = table.Column<string>(type: "character varying(14)", maxLength: 14, nullable: true),
                    Subject = table.Column<string>(type: "character varying(500)", maxLength: 500, nullable: true),
                    ProceedingNumber = table.Column<string>(type: "character varying(80)", maxLength: 80, nullable: true),
                    Department = table.Column<string>(type: "character varying(300)", maxLength: 300, nullable: true),
                    Debtor = table.Column<string>(type: "character varying(250)", maxLength: 250, nullable: true),
                    Officer = table.Column<string>(type: "character varying(250)", maxLength: 250, nullable: true),
                    Amount = table.Column<decimal>(type: "numeric(14,2)", precision: 14, scale: 2, nullable: true),
                    Balance = table.Column<decimal>(type: "numeric(14,2)", precision: 14, scale: 2, nullable: true),
                    Action = table.Column<string>(type: "character varying(300)", maxLength: 300, nullable: true),
                    SearchText = table.Column<string>(type: "text", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_CaseJournalRevisions", x => x.Id);
                    table.ForeignKey(
                        name: "FK_CaseJournalRevisions_CaseJournalEntries_EntryId",
                        column: x => x.EntryId,
                        principalTable: "CaseJournalEntries",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                    table.ForeignKey(
                        name: "FK_CaseJournalRevisions_ClientCaseDocuments_DocumentId",
                        column: x => x.DocumentId,
                        principalTable: "ClientCaseDocuments",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.SetNull);
                });

            migrationBuilder.CreateIndex(
                name: "UX_CaseJournalEntries_Case_Kind_Number",
                table: "CaseJournalEntries",
                columns: new[] { "ClientCaseId", "Kind", "NumberKey" },
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_CaseJournalRevisions_DocumentId",
                table: "CaseJournalRevisions",
                column: "DocumentId");

            migrationBuilder.CreateIndex(
                name: "IX_CaseJournalRevisions_EntryId_Version",
                table: "CaseJournalRevisions",
                columns: new[] { "EntryId", "Version" },
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_CaseJournalRevisions_OperationId",
                table: "CaseJournalRevisions",
                column: "OperationId",
                unique: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                LOCK TABLE "CaseJournalEntries", "CaseJournalRevisions" IN ACCESS EXCLUSIVE MODE;
                DO $$
                BEGIN
                    IF EXISTS (SELECT 1 FROM "CaseJournalEntries") OR EXISTS (SELECT 1 FROM "CaseJournalRevisions") THEN
                        RAISE check_violation USING MESSAGE = 'Cannot remove case journals with existing entries or revisions.';
                    END IF;
                END $$;
                """);
            migrationBuilder.DropTable(
                name: "CaseJournalRevisions");

            migrationBuilder.DropTable(
                name: "CaseJournalEntries");
        }
    }
}
