using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PayPlanner.Api.Migrations
{
    /// <inheritdoc />
    public partial class RecordContractTerminationWorkReview : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<string>(
                name: "WorkReviewJson",
                table: "ContractTerminationProcesses",
                type: "TEXT",
                nullable: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                CREATE TEMP TABLE "TerminationWorkReviewGuard" ("Count" INTEGER NOT NULL CHECK ("Count" = 0));
                INSERT INTO "TerminationWorkReviewGuard" SELECT COUNT(*) FROM "ContractTerminationProcesses" WHERE "WorkReviewJson" IS NOT NULL;
                DROP TABLE "TerminationWorkReviewGuard";
                ALTER TABLE "ContractTerminationProcesses" DROP COLUMN "WorkReviewJson";
                """);
        }
    }
}
