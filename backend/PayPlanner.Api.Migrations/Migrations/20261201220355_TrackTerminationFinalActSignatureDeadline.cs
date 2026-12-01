using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PayPlanner.Api.Migrations
{
    /// <inheritdoc />
    public partial class TrackTerminationFinalActSignatureDeadline : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<DateTime>(
                name: "FinalActSendDueAtUtc",
                table: "ContractTerminationProcesses",
                type: "TEXT",
                nullable: true);

            migrationBuilder.AddColumn<DateTime>(
                name: "SignatureDueAtUtc",
                table: "ContractTerminationFinalActDeliveries",
                type: "TEXT",
                nullable: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                ALTER TABLE "ContractTerminationFinalActDeliveries" DROP COLUMN "SignatureDueAtUtc";
                ALTER TABLE "ContractTerminationProcesses" DROP COLUMN "FinalActSendDueAtUtc";
                """);
        }
    }
}
