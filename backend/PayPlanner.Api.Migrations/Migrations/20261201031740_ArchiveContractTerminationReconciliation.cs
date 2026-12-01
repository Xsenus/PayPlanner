using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PayPlanner.Api.Migrations
{
    /// <inheritdoc />
    public partial class ArchiveContractTerminationReconciliation : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "ContractTerminationReconciliationVersions",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "TEXT", nullable: false),
                    ProcessId = table.Column<Guid>(type: "TEXT", nullable: false),
                    CompanyId = table.Column<int>(type: "INTEGER", nullable: false),
                    ClientId = table.Column<int>(type: "INTEGER", nullable: true),
                    LegalEntityId = table.Column<int>(type: "INTEGER", nullable: true),
                    PeriodFrom = table.Column<DateOnly>(type: "TEXT", nullable: false),
                    PeriodTo = table.Column<DateOnly>(type: "TEXT", nullable: false),
                    ContentSha256 = table.Column<string>(type: "TEXT", maxLength: 64, nullable: false),
                    SnapshotJson = table.Column<string>(type: "TEXT", nullable: false),
                    Pdf = table.Column<byte[]>(type: "BLOB", nullable: false),
                    PreparedByUserId = table.Column<int>(type: "INTEGER", nullable: false),
                    PreparedAtUtc = table.Column<DateTime>(type: "TEXT", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_ContractTerminationReconciliationVersions", x => x.Id);
                    table.CheckConstraint("CK_ContractTerminationReconciliationVersions_Party", " \"CompanyId\" > 0 AND (\"ClientId\" > 0 AND \"LegalEntityId\" IS NULL OR \"ClientId\" IS NULL AND \"LegalEntityId\" > 0) AND (\"ClientId\" IS NOT NULL OR \"LegalEntityId\" IS NOT NULL) ");
                    table.ForeignKey(
                        name: "FK_ContractTerminationReconciliationVersions_ContractTerminationProcesses_ProcessId",
                        column: x => x.ProcessId,
                        principalTable: "ContractTerminationProcesses",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateIndex(
                name: "IX_ContractTerminationReconciliationVersions_ProcessId_ContentSha256",
                table: "ContractTerminationReconciliationVersions",
                columns: new[] { "ProcessId", "ContentSha256" },
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_ContractTerminationReconciliationVersions_ProcessId_PreparedAtUtc",
                table: "ContractTerminationReconciliationVersions",
                columns: new[] { "ProcessId", "PreparedAtUtc" });
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                CREATE TEMP TABLE "TerminationReconciliationDowngradeGuard" ("Count" INTEGER NOT NULL CHECK ("Count" = 0));
                INSERT INTO "TerminationReconciliationDowngradeGuard" SELECT COUNT(*) FROM "ContractTerminationReconciliationVersions";
                DROP TABLE "TerminationReconciliationDowngradeGuard";
                """);
            migrationBuilder.DropTable(
                name: "ContractTerminationReconciliationVersions");
        }
    }
}
