using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PayPlanner.Api.Migrations
{
    /// <inheritdoc />
    public partial class TrackTerminationRefundOrderEscalation : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                ALTER TABLE "ContractTerminationRefundOrders" ADD COLUMN "EscalationTaskId" INTEGER
                    CONSTRAINT "FK_ContractTerminationRefundOrders_TaskJournalItems_EscalationTaskId"
                    REFERENCES "TaskJournalItems" ("Id") ON DELETE RESTRICT;
                """);

            migrationBuilder.CreateIndex(
                name: "IX_ContractTerminationRefundOrders_EscalationTaskId",
                table: "ContractTerminationRefundOrders",
                column: "EscalationTaskId",
                unique: true);

        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                CREATE TEMP TABLE "__RefundOrderEscalationRollbackGuard" ("RecordCount" INTEGER NOT NULL CHECK ("RecordCount" = 0));
                INSERT INTO "__RefundOrderEscalationRollbackGuard" ("RecordCount")
                    SELECT count(*) FROM "ContractTerminationRefundOrders" WHERE "EscalationTaskId" IS NOT NULL;
                DROP TABLE "__RefundOrderEscalationRollbackGuard";
                """);

            migrationBuilder.DropIndex(
                name: "IX_ContractTerminationRefundOrders_EscalationTaskId",
                table: "ContractTerminationRefundOrders");

            migrationBuilder.Sql("""ALTER TABLE "ContractTerminationRefundOrders" DROP COLUMN "EscalationTaskId";""");
        }
    }
}
