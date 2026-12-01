using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PayPlanner.Api.Migrations
{
    /// <inheritdoc />
    public partial class RecordTerminationReconciliationObjections : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "ContractTerminationReconciliationObjections",
                columns: table => new
                {
                    VersionId = table.Column<Guid>(type: "TEXT", nullable: false),
                    Details = table.Column<string>(type: "TEXT", maxLength: 2000, nullable: false),
                    RecordedAtUtc = table.Column<DateTime>(type: "TEXT", nullable: false),
                    RecordedByUserId = table.Column<int>(type: "INTEGER", nullable: false),
                    ResolvedAtUtc = table.Column<DateTime>(type: "TEXT", nullable: true),
                    ResolvedByUserId = table.Column<int>(type: "INTEGER", nullable: true),
                    ResolutionVersionId = table.Column<Guid>(type: "TEXT", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_ContractTerminationReconciliationObjections", x => x.VersionId);
                    table.CheckConstraint("CK_TerminationReconciliationObjections_Resolution", " (\"ResolvedAtUtc\" IS NULL AND \"ResolvedByUserId\" IS NULL AND \"ResolutionVersionId\" IS NULL) OR (\"ResolvedAtUtc\" IS NOT NULL AND \"ResolvedByUserId\" IS NOT NULL AND \"ResolutionVersionId\" IS NOT NULL) ");
                    table.ForeignKey(
                        name: "FK_ContractTerminationReconciliationObjections_ContractTerminationReconciliationSignatures_ResolutionVersionId",
                        column: x => x.ResolutionVersionId,
                        principalTable: "ContractTerminationReconciliationSignatures",
                        principalColumn: "VersionId",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_ContractTerminationReconciliationObjections_ContractTerminationReconciliationVersions_VersionId",
                        column: x => x.VersionId,
                        principalTable: "ContractTerminationReconciliationVersions",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateIndex(
                name: "IX_ContractTerminationReconciliationObjections_ResolutionVersionId",
                table: "ContractTerminationReconciliationObjections",
                column: "ResolutionVersionId");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                CREATE TEMP TABLE "TerminationActObjectionDowngradeGuard" ("Count" INTEGER NOT NULL CHECK ("Count" = 0));
                INSERT INTO "TerminationActObjectionDowngradeGuard" SELECT COUNT(*) FROM "ContractTerminationReconciliationObjections";
                DROP TABLE "TerminationActObjectionDowngradeGuard";
                """);
            migrationBuilder.DropTable(
                name: "ContractTerminationReconciliationObjections");
        }
    }
}
