using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PayPlanner.Api.Migrations.PostgreSql
{
    /// <inheritdoc />
    public partial class TrackClientReconciliationSignaturePostgres : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "ClientReconciliationSignatures",
                columns: table => new
                {
                    VersionId = table.Column<Guid>(type: "uuid", nullable: false),
                    TaskId = table.Column<int>(type: "integer", nullable: true),
                    SignedDocumentId = table.Column<int>(type: "integer", nullable: true),
                    SignedDocumentVersion = table.Column<int>(type: "integer", nullable: true),
                    RecordedByUserId = table.Column<int>(type: "integer", nullable: true),
                    RecordedAtUtc = table.Column<DateTime>(type: "timestamp without time zone", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_ClientReconciliationSignatures", x => x.VersionId);
                    table.ForeignKey(
                        name: "FK_ClientReconciliationSignatures_ClientCaseDocuments_SignedDo~",
                        column: x => x.SignedDocumentId,
                        principalTable: "ClientCaseDocuments",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_ClientReconciliationSignatures_ClientReconciliationVersions~",
                        column: x => x.VersionId,
                        principalTable: "ClientReconciliationVersions",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_ClientReconciliationSignatures_TaskJournalItems_TaskId",
                        column: x => x.TaskId,
                        principalTable: "TaskJournalItems",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.SetNull);
                });

            migrationBuilder.CreateIndex(
                name: "IX_ClientReconciliationSignatures_SignedDocumentId",
                table: "ClientReconciliationSignatures",
                column: "SignedDocumentId",
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_ClientReconciliationSignatures_TaskId",
                table: "ClientReconciliationSignatures",
                column: "TaskId",
                unique: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                LOCK TABLE "ClientReconciliationSignatures" IN ACCESS EXCLUSIVE MODE;
                DO $$
                BEGIN
                    IF EXISTS (SELECT 1 FROM "ClientReconciliationSignatures") THEN
                        RAISE EXCEPTION 'Reconciliation signature history cannot be discarded by migration rollback.';
                    END IF;
                END $$;
                """);
            migrationBuilder.DropTable(
                name: "ClientReconciliationSignatures");
        }
    }
}
