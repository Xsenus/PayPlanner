using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PayPlanner.Api.Migrations.PostgreSql
{
    /// <inheritdoc />
    public partial class PrepareTerminationRefundOrderPostgres : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "ContractTerminationRefundOrders",
                columns: table => new
                {
                    ProcessId = table.Column<Guid>(type: "uuid", nullable: false),
                    TaskId = table.Column<int>(type: "integer", nullable: false),
                    Number = table.Column<string>(type: "character varying(32)", maxLength: 32, nullable: true),
                    OrderDate = table.Column<DateOnly>(type: "date", nullable: true),
                    RecordedAtUtc = table.Column<DateTime>(type: "timestamp without time zone", nullable: true),
                    RecordedByUserId = table.Column<int>(type: "integer", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_ContractTerminationRefundOrders", x => x.ProcessId);
                    table.CheckConstraint("CK_ContractTerminationRefundOrders_Registration", "(\"Number\" IS NULL AND \"OrderDate\" IS NULL AND \"RecordedAtUtc\" IS NULL AND \"RecordedByUserId\" IS NULL)\nOR (\"Number\" IS NOT NULL AND length(trim(\"Number\")) BETWEEN 1 AND 32\n    AND \"OrderDate\" IS NOT NULL AND \"RecordedAtUtc\" IS NOT NULL AND \"RecordedByUserId\" IS NOT NULL)");
                    table.ForeignKey(
                        name: "FK_ContractTerminationRefundOrders_ContractTerminationRefunds_~",
                        column: x => x.ProcessId,
                        principalTable: "ContractTerminationRefunds",
                        principalColumn: "ProcessId",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_ContractTerminationRefundOrders_TaskJournalItems_TaskId",
                        column: x => x.TaskId,
                        principalTable: "TaskJournalItems",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateIndex(
                name: "IX_ContractTerminationRefundOrders_TaskId",
                table: "ContractTerminationRefundOrders",
                column: "TaskId",
                unique: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                DO $$
                BEGIN
                    IF EXISTS (SELECT 1 FROM "ContractTerminationRefundOrders") THEN
                        RAISE EXCEPTION 'Refund payment order tasks or registrations would be lost'
                            USING ERRCODE = 'check_violation';
                    END IF;
                END $$;
                """);
            migrationBuilder.DropTable(
                name: "ContractTerminationRefundOrders");
        }
    }
}
