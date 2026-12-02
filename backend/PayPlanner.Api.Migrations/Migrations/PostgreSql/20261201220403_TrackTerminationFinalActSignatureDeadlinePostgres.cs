using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PayPlanner.Api.Migrations.PostgreSql
{
    /// <inheritdoc />
    public partial class TrackTerminationFinalActSignatureDeadlinePostgres : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<DateTime>(
                name: "FinalActSendDueAtUtc",
                table: "ContractTerminationProcesses",
                type: "timestamp without time zone",
                nullable: true);

            migrationBuilder.AddColumn<DateTime>(
                name: "SignatureDueAtUtc",
                table: "ContractTerminationFinalActDeliveries",
                type: "timestamp without time zone",
                nullable: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "FinalActSendDueAtUtc",
                table: "ContractTerminationProcesses");

            migrationBuilder.DropColumn(
                name: "SignatureDueAtUtc",
                table: "ContractTerminationFinalActDeliveries");
        }
    }
}
