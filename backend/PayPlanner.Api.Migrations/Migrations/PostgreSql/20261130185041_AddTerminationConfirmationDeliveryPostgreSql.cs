using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PayPlanner.Api.Migrations.PostgreSql
{
    /// <inheritdoc />
    public partial class AddTerminationConfirmationDeliveryPostgreSql : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "ContractTerminationConfirmationRequests",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    ProcessId = table.Column<Guid>(type: "uuid", nullable: false),
                    CaseId = table.Column<int>(type: "integer", nullable: false),
                    TaskId = table.Column<int>(type: "integer", nullable: true),
                    RequestedByUserId = table.Column<int>(type: "integer", nullable: false),
                    RequestedAtUtc = table.Column<DateTime>(type: "timestamp without time zone", nullable: false),
                    ReplyDueAtUtc = table.Column<DateTime>(type: "timestamp without time zone", nullable: false),
                    DeliveryCheckedAtUtc = table.Column<DateTime>(type: "timestamp without time zone", nullable: true),
                    TerminationDate = table.Column<DateTime>(type: "date", nullable: false),
                    DeliveryState = table.Column<string>(type: "character varying(16)", maxLength: 16, nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_ContractTerminationConfirmationRequests", x => x.Id);
                    table.ForeignKey(
                        name: "FK_ContractTerminationConfirmationRequests_ContractTermination~",
                        column: x => x.ProcessId,
                        principalTable: "ContractTerminationProcesses",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                    table.ForeignKey(
                        name: "FK_ContractTerminationConfirmationRequests_TaskJournalItems_Ta~",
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
                DO $$ BEGIN
                    IF EXISTS (SELECT 1 FROM "ContractTerminationProcesses") THEN
                        RAISE EXCEPTION 'Contract termination records require their workflow schema' USING ERRCODE = '23514';
                    END IF;
                END $$;
                """);
            migrationBuilder.DropTable(
                name: "ContractTerminationConfirmationRequests");
        }
    }
}
