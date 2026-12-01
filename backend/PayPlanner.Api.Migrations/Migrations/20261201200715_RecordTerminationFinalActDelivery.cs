using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PayPlanner.Api.Migrations
{
    /// <inheritdoc />
    public partial class RecordTerminationFinalActDelivery : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "ContractTerminationFinalActDeliveries",
                columns: table => new
                {
                    ProcessId = table.Column<Guid>(type: "TEXT", nullable: false),
                    AttemptId = table.Column<Guid>(type: "TEXT", nullable: false),
                    Recipient = table.Column<string>(type: "TEXT", maxLength: 320, nullable: false),
                    State = table.Column<string>(type: "TEXT", maxLength: 16, nullable: false),
                    ContentSha256 = table.Column<string>(type: "TEXT", maxLength: 64, nullable: false),
                    Pdf = table.Column<byte[]>(type: "BLOB", nullable: false),
                    RequestedByUserId = table.Column<int>(type: "INTEGER", nullable: false),
                    RequestedAtUtc = table.Column<DateTime>(type: "TEXT", nullable: false),
                    CheckedAtUtc = table.Column<DateTime>(type: "TEXT", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_ContractTerminationFinalActDeliveries", x => x.ProcessId);
                    table.ForeignKey(
                        name: "FK_ContractTerminationFinalActDeliveries_ContractTerminationProcesses_ProcessId",
                        column: x => x.ProcessId,
                        principalTable: "ContractTerminationProcesses",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                });
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                CREATE TEMP TABLE "TerminationFinalActDeliveryRollbackGuard" ("Count" INTEGER NOT NULL CHECK ("Count" = 0));
                INSERT INTO "TerminationFinalActDeliveryRollbackGuard" SELECT COUNT(*) FROM "ContractTerminationFinalActDeliveries";
                DROP TABLE "TerminationFinalActDeliveryRollbackGuard";
                """);
            migrationBuilder.DropTable(
                name: "ContractTerminationFinalActDeliveries");
        }
    }
}
