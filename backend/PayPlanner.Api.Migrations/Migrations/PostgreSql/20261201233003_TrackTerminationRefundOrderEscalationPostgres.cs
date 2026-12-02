using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PayPlanner.Api.Migrations.PostgreSql
{
    /// <inheritdoc />
    public partial class TrackTerminationRefundOrderEscalationPostgres : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<int>(
                name: "EscalationTaskId",
                table: "ContractTerminationRefundOrders",
                type: "integer",
                nullable: true);

            migrationBuilder.CreateIndex(
                name: "IX_ContractTerminationRefundOrders_EscalationTaskId",
                table: "ContractTerminationRefundOrders",
                column: "EscalationTaskId",
                unique: true);

            migrationBuilder.AddForeignKey(
                name: "FK_ContractTerminationRefundOrders_TaskJournalItems_Escalation~",
                table: "ContractTerminationRefundOrders",
                column: "EscalationTaskId",
                principalTable: "TaskJournalItems",
                principalColumn: "Id",
                onDelete: ReferentialAction.Restrict);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                DO $$
                BEGIN
                    IF EXISTS (SELECT 1 FROM "ContractTerminationRefundOrders" WHERE "EscalationTaskId" IS NOT NULL) THEN
                        RAISE EXCEPTION 'Refund order review tasks would lose their original association'
                            USING ERRCODE = 'check_violation';
                    END IF;
                END $$;
                """);
            migrationBuilder.DropForeignKey(
                name: "FK_ContractTerminationRefundOrders_TaskJournalItems_Escalation~",
                table: "ContractTerminationRefundOrders");

            migrationBuilder.DropIndex(
                name: "IX_ContractTerminationRefundOrders_EscalationTaskId",
                table: "ContractTerminationRefundOrders");

            migrationBuilder.DropColumn(
                name: "EscalationTaskId",
                table: "ContractTerminationRefundOrders");
        }
    }
}
