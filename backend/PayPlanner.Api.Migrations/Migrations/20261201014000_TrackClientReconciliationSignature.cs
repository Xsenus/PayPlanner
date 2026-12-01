using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PayPlanner.Api.Migrations
{
    /// <inheritdoc />
    public partial class TrackClientReconciliationSignature : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "ClientReconciliationSignatures",
                columns: table => new
                {
                    VersionId = table.Column<Guid>(type: "TEXT", nullable: false),
                    TaskId = table.Column<int>(type: "INTEGER", nullable: true),
                    SignedDocumentId = table.Column<int>(type: "INTEGER", nullable: true),
                    SignedDocumentVersion = table.Column<int>(type: "INTEGER", nullable: true),
                    RecordedByUserId = table.Column<int>(type: "INTEGER", nullable: true),
                    RecordedAtUtc = table.Column<DateTime>(type: "TEXT", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_ClientReconciliationSignatures", x => x.VersionId);
                    table.ForeignKey(
                        name: "FK_ClientReconciliationSignatures_ClientCaseDocuments_SignedDocumentId",
                        column: x => x.SignedDocumentId,
                        principalTable: "ClientCaseDocuments",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_ClientReconciliationSignatures_ClientReconciliationVersions_VersionId",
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
                CREATE TEMP TABLE "ReconciliationSignatureDowngradeGuard" ("Count" INTEGER NOT NULL CHECK ("Count" = 0));
                INSERT INTO "ReconciliationSignatureDowngradeGuard" SELECT COUNT(*) FROM "ClientReconciliationSignatures";
                DROP TABLE "ReconciliationSignatureDowngradeGuard";
                """);
            migrationBuilder.DropTable(
                name: "ClientReconciliationSignatures");
        }
    }
}
