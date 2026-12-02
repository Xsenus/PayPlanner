using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PayPlanner.Api.Migrations
{
    /// <inheritdoc />
    public partial class PrepareTerminationRefundOrder : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "ContractTerminationRefundOrders",
                columns: table => new
                {
                    ProcessId = table.Column<Guid>(type: "TEXT", nullable: false),
                    TaskId = table.Column<int>(type: "INTEGER", nullable: false),
                    Number = table.Column<string>(type: "TEXT", maxLength: 32, nullable: true),
                    OrderDate = table.Column<DateOnly>(type: "TEXT", nullable: true),
                    RecordedAtUtc = table.Column<DateTime>(type: "TEXT", nullable: true),
                    RecordedByUserId = table.Column<int>(type: "INTEGER", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_ContractTerminationRefundOrders", x => x.ProcessId);
                    table.CheckConstraint("CK_ContractTerminationRefundOrders_Registration", "(\"Number\" IS NULL AND \"OrderDate\" IS NULL AND \"RecordedAtUtc\" IS NULL AND \"RecordedByUserId\" IS NULL)\nOR (\"Number\" IS NOT NULL AND length(trim(\"Number\")) BETWEEN 1 AND 32\n    AND \"OrderDate\" IS NOT NULL AND \"RecordedAtUtc\" IS NOT NULL AND \"RecordedByUserId\" IS NOT NULL)");
                    table.ForeignKey(
                        name: "FK_ContractTerminationRefundOrders_ContractTerminationRefunds_ProcessId",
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
                CREATE TEMP TABLE "__RefundOrderRollbackGuard" ("RecordCount" INTEGER NOT NULL CHECK ("RecordCount" = 0));
                INSERT INTO "__RefundOrderRollbackGuard" ("RecordCount") SELECT count(*) FROM "ContractTerminationRefundOrders";
                DROP TABLE "__RefundOrderRollbackGuard";
                """);
            migrationBuilder.DropTable(
                name: "ContractTerminationRefundOrders");
        }
    }
}
