using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PayPlanner.Api.Migrations
{
    /// <inheritdoc />
    public partial class AddContractTerminationProcesses : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "ContractTerminationProcesses",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "TEXT", nullable: false),
                    ContractId = table.Column<int>(type: "INTEGER", nullable: false),
                    Version = table.Column<Guid>(type: "TEXT", nullable: false),
                    Step = table.Column<string>(type: "TEXT", maxLength: 32, nullable: false),
                    TerminationDate = table.Column<DateTime>(type: "date", nullable: true),
                    Terms = table.Column<string>(type: "TEXT", maxLength: 2000, nullable: true),
                    Reason = table.Column<string>(type: "TEXT", maxLength: 1000, nullable: true),
                    FinancialTerms = table.Column<string>(type: "TEXT", maxLength: 2000, nullable: true),
                    SourceSnapshotJson = table.Column<string>(type: "TEXT", nullable: false),
                    ReviewedSourceFingerprint = table.Column<string>(type: "TEXT", maxLength: 64, nullable: true),
                    InitiatedByUserId = table.Column<int>(type: "INTEGER", nullable: true),
                    UpdatedByUserId = table.Column<int>(type: "INTEGER", nullable: true),
                    CreatedAtUtc = table.Column<DateTime>(type: "TEXT", nullable: false),
                    UpdatedAtUtc = table.Column<DateTime>(type: "TEXT", nullable: false),
                    CompletedAtUtc = table.Column<DateTime>(type: "TEXT", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_ContractTerminationProcesses", x => x.Id);
                    table.ForeignKey(
                        name: "FK_ContractTerminationProcesses_Contracts_ContractId",
                        column: x => x.ContractId,
                        principalTable: "Contracts",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                });

            migrationBuilder.CreateIndex(
                name: "IX_ContractTerminationProcesses_ActiveContract",
                table: "ContractTerminationProcesses",
                column: "ContractId",
                unique: true,
                filter: "\"CompletedAtUtc\" IS NULL");

            migrationBuilder.CreateIndex(
                name: "IX_ContractTerminationProcesses_ContractId_CompletedAtUtc",
                table: "ContractTerminationProcesses",
                columns: new[] { "ContractId", "CompletedAtUtc" });
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                CREATE TEMP TABLE "__ContractTerminationProcessDownGuard" ("Blocked" INTEGER NOT NULL CHECK ("Blocked" = 0));
                INSERT INTO "__ContractTerminationProcessDownGuard" ("Blocked")
                SELECT 1 WHERE EXISTS (SELECT 1 FROM "ContractTerminationProcesses");
                DROP TABLE "__ContractTerminationProcessDownGuard";
                """);
            migrationBuilder.DropTable(
                name: "ContractTerminationProcesses");
        }
    }
}
