using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PayPlanner.Api.Migrations
{
    /// <inheritdoc />
    public partial class TrackTerminationRefundEscalation : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<int>(
                name: "EscalationTaskId",
                table: "ContractTerminationRefunds",
                type: "INTEGER",
                nullable: true);

            migrationBuilder.CreateIndex(
                name: "IX_ContractTerminationRefunds_EscalationTaskId",
                table: "ContractTerminationRefunds",
                column: "EscalationTaskId",
                unique: true);

            migrationBuilder.AddForeignKey(
                name: "FK_ContractTerminationRefunds_TaskJournalItems_EscalationTaskId",
                table: "ContractTerminationRefunds",
                column: "EscalationTaskId",
                principalTable: "TaskJournalItems",
                principalColumn: "Id",
                onDelete: ReferentialAction.Restrict);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                CREATE TEMP TABLE "RefundEscalationRollbackGuard" ("Count" INTEGER NOT NULL CHECK ("Count" = 0));
                INSERT INTO "RefundEscalationRollbackGuard" SELECT COUNT(*) FROM "ContractTerminationRefunds" WHERE "EscalationTaskId" IS NOT NULL;
                DROP TABLE "RefundEscalationRollbackGuard";
                """);
            migrationBuilder.DropForeignKey(
                name: "FK_ContractTerminationRefunds_TaskJournalItems_EscalationTaskId",
                table: "ContractTerminationRefunds");

            migrationBuilder.DropIndex(
                name: "IX_ContractTerminationRefunds_EscalationTaskId",
                table: "ContractTerminationRefunds");

            migrationBuilder.DropColumn(
                name: "EscalationTaskId",
                table: "ContractTerminationRefunds");
        }
    }
}
