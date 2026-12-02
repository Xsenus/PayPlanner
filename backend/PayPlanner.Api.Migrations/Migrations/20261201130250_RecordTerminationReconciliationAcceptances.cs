using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PayPlanner.Api.Migrations
{
    /// <inheritdoc />
    public partial class RecordTerminationReconciliationAcceptances : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "ContractTerminationReconciliationAcceptances",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "TEXT", nullable: false),
                    ObjectionVersionId = table.Column<Guid>(type: "TEXT", nullable: false),
                    ContentSha256 = table.Column<string>(type: "TEXT", maxLength: 64, nullable: false),
                    SnapshotJson = table.Column<string>(type: "TEXT", nullable: false),
                    ArchivedBalance = table.Column<decimal>(type: "TEXT", precision: 18, scale: 2, nullable: false),
                    ProposedBalance = table.Column<decimal>(type: "TEXT", precision: 18, scale: 2, nullable: false),
                    Reason = table.Column<string>(type: "TEXT", maxLength: 2000, nullable: false),
                    RequestedByUserId = table.Column<int>(type: "INTEGER", nullable: false),
                    RequestedAtUtc = table.Column<DateTime>(type: "TEXT", nullable: false),
                    SupersededAtUtc = table.Column<DateTime>(type: "TEXT", nullable: true),
                    Decision = table.Column<string>(type: "TEXT", maxLength: 16, nullable: true),
                    DecisionComment = table.Column<string>(type: "TEXT", maxLength: 2000, nullable: true),
                    DecidedByUserId = table.Column<int>(type: "INTEGER", nullable: true),
                    DecidedAtUtc = table.Column<DateTime>(type: "TEXT", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_ContractTerminationReconciliationAcceptances", x => x.Id);
                    table.CheckConstraint("CK_TerminationReconciliationAcceptance_Decision", " (\"Decision\" IS NULL AND \"DecidedAtUtc\" IS NULL AND \"DecidedByUserId\" IS NULL) OR (\"Decision\" IS NOT NULL AND \"Decision\" IN ('approved', 'returned') AND \"DecidedAtUtc\" IS NOT NULL AND \"DecidedByUserId\" IS NOT NULL AND \"DecidedByUserId\" <> \"RequestedByUserId\") ");
                    table.ForeignKey(
                        name: "FK_ContractTerminationReconciliationAcceptances_ContractTerminationReconciliationObjections_ObjectionVersionId",
                        column: x => x.ObjectionVersionId,
                        principalTable: "ContractTerminationReconciliationObjections",
                        principalColumn: "VersionId",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateIndex(
                name: "IX_TerminationReconciliationAcceptance_Current",
                table: "ContractTerminationReconciliationAcceptances",
                column: "ObjectionVersionId",
                unique: true,
                filter: "\"SupersededAtUtc\" IS NULL");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                CREATE TEMP TABLE "TerminationAcceptanceGuard" ("Count" INTEGER NOT NULL CHECK ("Count" = 0));
                INSERT INTO "TerminationAcceptanceGuard" SELECT COUNT(*) FROM "ContractTerminationReconciliationAcceptances";
                DROP TABLE "TerminationAcceptanceGuard";
                """);
            migrationBuilder.DropTable(
                name: "ContractTerminationReconciliationAcceptances");
        }
    }
}
