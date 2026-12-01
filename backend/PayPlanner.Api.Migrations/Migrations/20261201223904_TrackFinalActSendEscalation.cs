using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PayPlanner.Api.Migrations
{
    /// <inheritdoc />
    public partial class TrackFinalActSendEscalation : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "ContractTerminationFinalActSendEscalations",
                columns: table => new
                {
                    ProcessId = table.Column<Guid>(type: "TEXT", nullable: false),
                    SendTaskId = table.Column<int>(type: "INTEGER", nullable: false),
                    ReviewTaskId = table.Column<int>(type: "INTEGER", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_ContractTerminationFinalActSendEscalations", x => x.ProcessId);
                    table.ForeignKey(
                        name: "FK_ContractTerminationFinalActSendEscalations_ContractTerminationProcesses_ProcessId",
                        column: x => x.ProcessId,
                        principalTable: "ContractTerminationProcesses",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_ContractTerminationFinalActSendEscalations_TaskJournalItems_ReviewTaskId",
                        column: x => x.ReviewTaskId,
                        principalTable: "TaskJournalItems",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_ContractTerminationFinalActSendEscalations_TaskJournalItems_SendTaskId",
                        column: x => x.SendTaskId,
                        principalTable: "TaskJournalItems",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateIndex(
                name: "IX_ContractTerminationFinalActSendEscalations_ReviewTaskId",
                table: "ContractTerminationFinalActSendEscalations",
                column: "ReviewTaskId",
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_ContractTerminationFinalActSendEscalations_SendTaskId",
                table: "ContractTerminationFinalActSendEscalations",
                column: "SendTaskId",
                unique: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                CREATE TEMP TABLE "FinalActSendEscalationRollbackGuard" ("Count" INTEGER NOT NULL CHECK ("Count" = 0));
                INSERT INTO "FinalActSendEscalationRollbackGuard" SELECT COUNT(*) FROM "ContractTerminationFinalActSendEscalations";
                DROP TABLE "FinalActSendEscalationRollbackGuard";
                """);
            migrationBuilder.DropTable(
                name: "ContractTerminationFinalActSendEscalations");
        }
    }
}
