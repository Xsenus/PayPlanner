using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PayPlanner.Api.Migrations
{
    /// <inheritdoc />
    public partial class AddInvoiceInstallmentSuspensions : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<int>(
                name: "OverduePaymentId",
                table: "MaxOutboxMessages",
                type: "INTEGER",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "OverdueTransitionToken",
                table: "MaxOutboxMessages",
                type: "TEXT",
                maxLength: 32,
                nullable: true);

            migrationBuilder.CreateTable(
                name: "InvoiceInstallmentSuspensions",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "TEXT", nullable: false),
                    InvoiceId = table.Column<int>(type: "INTEGER", nullable: false),
                    RepresentativePaymentId = table.Column<int>(type: "INTEGER", nullable: false),
                    ContractId = table.Column<int>(type: "INTEGER", nullable: false),
                    ProcessId = table.Column<Guid>(type: "TEXT", nullable: false),
                    SuspendedByUserId = table.Column<int>(type: "INTEGER", nullable: false),
                    SuspendedAtUtc = table.Column<DateTime>(type: "TEXT", nullable: false),
                    ResumedByUserId = table.Column<int>(type: "INTEGER", nullable: true),
                    ResumedAtUtc = table.Column<DateTime>(type: "TEXT", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_InvoiceInstallmentSuspensions", x => x.Id);
                });

            migrationBuilder.CreateIndex(
                name: "IX_InvoiceInstallmentSuspensions_ContractId_ResumedAtUtc",
                table: "InvoiceInstallmentSuspensions",
                columns: new[] { "ContractId", "ResumedAtUtc" });

            migrationBuilder.CreateIndex(
                name: "IX_InvoiceInstallmentSuspensions_InvoiceId",
                table: "InvoiceInstallmentSuspensions",
                column: "InvoiceId",
                unique: true,
                filter: "\"ResumedAtUtc\" IS NULL");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                CREATE TEMP TABLE "__InvoiceInstallmentSuspensionDownGuard" ("Blocked" INTEGER NOT NULL CHECK ("Blocked" = 0));
                INSERT INTO "__InvoiceInstallmentSuspensionDownGuard" ("Blocked")
                SELECT 1 WHERE EXISTS (SELECT 1 FROM "InvoiceInstallmentSuspensions")
                    OR EXISTS (SELECT 1 FROM "ContractTerminationProcesses");
                DROP TABLE "__InvoiceInstallmentSuspensionDownGuard";
                """);
            migrationBuilder.DropTable(
                name: "InvoiceInstallmentSuspensions");

            migrationBuilder.DropColumn(
                name: "OverduePaymentId",
                table: "MaxOutboxMessages");

            migrationBuilder.DropColumn(
                name: "OverdueTransitionToken",
                table: "MaxOutboxMessages");
        }
    }
}
