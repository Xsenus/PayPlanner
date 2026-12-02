using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PayPlanner.Api.Migrations.PostgreSql
{
    /// <inheritdoc />
    public partial class TrackTerminationRefundEscalationPostgres : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<int>(
                name: "EscalationTaskId",
                table: "ContractTerminationRefunds",
                type: "integer",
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
                DO $$
                BEGIN
                    IF EXISTS (SELECT 1 FROM "ContractTerminationRefunds" WHERE "EscalationTaskId" IS NOT NULL) THEN
                        RAISE check_violation USING MESSAGE = 'Cannot remove links to registered refund escalation tasks.';
                    END IF;
                END $$;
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
