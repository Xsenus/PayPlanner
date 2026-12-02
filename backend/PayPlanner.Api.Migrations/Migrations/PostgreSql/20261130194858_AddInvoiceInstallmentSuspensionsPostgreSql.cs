using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PayPlanner.Api.Migrations.PostgreSql
{
    /// <inheritdoc />
    public partial class AddInvoiceInstallmentSuspensionsPostgreSql : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<int>(
                name: "OverduePaymentId",
                table: "MaxOutboxMessages",
                type: "integer",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "OverdueTransitionToken",
                table: "MaxOutboxMessages",
                type: "character varying(32)",
                maxLength: 32,
                nullable: true);

            migrationBuilder.CreateTable(
                name: "InvoiceInstallmentSuspensions",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    InvoiceId = table.Column<int>(type: "integer", nullable: false),
                    RepresentativePaymentId = table.Column<int>(type: "integer", nullable: false),
                    ContractId = table.Column<int>(type: "integer", nullable: false),
                    ProcessId = table.Column<Guid>(type: "uuid", nullable: false),
                    SuspendedByUserId = table.Column<int>(type: "integer", nullable: false),
                    SuspendedAtUtc = table.Column<DateTime>(type: "timestamp without time zone", nullable: false),
                    ResumedByUserId = table.Column<int>(type: "integer", nullable: true),
                    ResumedAtUtc = table.Column<DateTime>(type: "timestamp without time zone", nullable: true)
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
                DO $$ BEGIN
                    IF EXISTS (SELECT 1 FROM "InvoiceInstallmentSuspensions")
                        OR EXISTS (SELECT 1 FROM "ContractTerminationProcesses") THEN
                        RAISE EXCEPTION 'Installment suspension history requires its workflow schema' USING ERRCODE = '23514';
                    END IF;
                END $$;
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
