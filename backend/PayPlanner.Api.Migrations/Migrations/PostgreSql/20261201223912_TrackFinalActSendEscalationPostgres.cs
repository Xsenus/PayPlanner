using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PayPlanner.Api.Migrations.PostgreSql
{
    /// <inheritdoc />
    public partial class TrackFinalActSendEscalationPostgres : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "ContractTerminationFinalActSendEscalations",
                columns: table => new
                {
                    ProcessId = table.Column<Guid>(type: "uuid", nullable: false),
                    SendTaskId = table.Column<int>(type: "integer", nullable: false),
                    ReviewTaskId = table.Column<int>(type: "integer", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_ContractTerminationFinalActSendEscalations", x => x.ProcessId);
                    table.ForeignKey(
                        name: "FK_ContractTerminationFinalActSendEscalations_ContractTerminat~",
                        column: x => x.ProcessId,
                        principalTable: "ContractTerminationProcesses",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_ContractTerminationFinalActSendEscalations_TaskJournalItems~",
                        column: x => x.ReviewTaskId,
                        principalTable: "TaskJournalItems",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_ContractTerminationFinalActSendEscalations_TaskJournalItem~1",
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
                DO $$
                BEGIN
                    IF EXISTS (SELECT 1 FROM "ContractTerminationFinalActSendEscalations") THEN
                        RAISE check_violation USING MESSAGE = 'Cannot remove recorded final act send escalations.';
                    END IF;
                END $$;
                """);
            migrationBuilder.DropTable(
                name: "ContractTerminationFinalActSendEscalations");
        }
    }
}
