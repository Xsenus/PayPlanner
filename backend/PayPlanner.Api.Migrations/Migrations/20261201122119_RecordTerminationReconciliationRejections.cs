using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PayPlanner.Api.Migrations
{
    /// <inheritdoc />
    public partial class RecordTerminationReconciliationRejections : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "ContractTerminationReconciliationRejections",
                columns: table => new
                {
                    VersionId = table.Column<Guid>(type: "TEXT", nullable: false),
                    Reason = table.Column<string>(type: "TEXT", maxLength: 2000, nullable: false),
                    Subject = table.Column<string>(type: "TEXT", maxLength: 350, nullable: false),
                    Body = table.Column<string>(type: "TEXT", nullable: false),
                    RecordedAtUtc = table.Column<DateTime>(type: "TEXT", nullable: false),
                    RecordedByUserId = table.Column<int>(type: "INTEGER", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_ContractTerminationReconciliationRejections", x => x.VersionId);
                    table.ForeignKey(
                        name: "FK_ContractTerminationReconciliationRejections_ContractTerminationReconciliationObjections_VersionId",
                        column: x => x.VersionId,
                        principalTable: "ContractTerminationReconciliationObjections",
                        principalColumn: "VersionId",
                        onDelete: ReferentialAction.Restrict);
                });
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                CREATE TEMP TABLE "TerminationRejectionLetterGuard" ("Count" INTEGER NOT NULL CHECK ("Count" = 0));
                INSERT INTO "TerminationRejectionLetterGuard"
                SELECT COUNT(*) FROM "ContractTerminationReconciliationRejections";
                DROP TABLE "TerminationRejectionLetterGuard";
                """);
            migrationBuilder.DropTable(
                name: "ContractTerminationReconciliationRejections");
        }
    }
}
