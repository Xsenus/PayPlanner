using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PayPlanner.Api.Migrations
{
    /// <inheritdoc />
    public partial class AddTerminationConfirmationDelivery : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "ContractTerminationConfirmationRequests",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "TEXT", nullable: false),
                    ProcessId = table.Column<Guid>(type: "TEXT", nullable: false),
                    CaseId = table.Column<int>(type: "INTEGER", nullable: false),
                    TaskId = table.Column<int>(type: "INTEGER", nullable: true),
                    RequestedByUserId = table.Column<int>(type: "INTEGER", nullable: false),
                    RequestedAtUtc = table.Column<DateTime>(type: "TEXT", nullable: false),
                    ReplyDueAtUtc = table.Column<DateTime>(type: "TEXT", nullable: false),
                    DeliveryCheckedAtUtc = table.Column<DateTime>(type: "TEXT", nullable: true),
                    TerminationDate = table.Column<DateTime>(type: "date", nullable: false),
                    DeliveryState = table.Column<string>(type: "TEXT", maxLength: 16, nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_ContractTerminationConfirmationRequests", x => x.Id);
                    table.ForeignKey(
                        name: "FK_ContractTerminationConfirmationRequests_ContractTerminationProcesses_ProcessId",
                        column: x => x.ProcessId,
                        principalTable: "ContractTerminationProcesses",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                    table.ForeignKey(
                        name: "FK_ContractTerminationConfirmationRequests_TaskJournalItems_TaskId",
                        column: x => x.TaskId,
                        principalTable: "TaskJournalItems",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.SetNull);
                });

            migrationBuilder.CreateIndex(
                name: "IX_ContractTerminationConfirmationRequests_Active",
                table: "ContractTerminationConfirmationRequests",
                column: "ProcessId",
                unique: true,
                filter: "\"DeliveryState\" <> 'Unavailable'");

            migrationBuilder.CreateIndex(
                name: "IX_ContractTerminationConfirmationRequests_CaseId",
                table: "ContractTerminationConfirmationRequests",
                column: "CaseId");

            migrationBuilder.CreateIndex(
                name: "IX_ContractTerminationConfirmationRequests_TaskId",
                table: "ContractTerminationConfirmationRequests",
                column: "TaskId");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                CREATE TEMP TABLE "__TerminationConfirmationDeliveryDownGuard" ("Blocked" INTEGER NOT NULL CHECK ("Blocked" = 0));
                INSERT INTO "__TerminationConfirmationDeliveryDownGuard" ("Blocked")
                SELECT 1 WHERE EXISTS (SELECT 1 FROM "ContractTerminationProcesses");
                DROP TABLE "__TerminationConfirmationDeliveryDownGuard";
                """);
            migrationBuilder.DropTable(
                name: "ContractTerminationConfirmationRequests");
        }
    }
}
