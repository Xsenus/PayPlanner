using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PayPlanner.Api.Migrations.PostgreSql
{
    /// <inheritdoc />
    public partial class RecordContractTerminationWorkReviewPostgres : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<string>(
                name: "WorkReviewJson",
                table: "ContractTerminationProcesses",
                type: "text",
                nullable: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                LOCK TABLE "ContractTerminationProcesses" IN ACCESS EXCLUSIVE MODE;
                DO $$
                BEGIN
                    IF EXISTS (SELECT 1 FROM "ContractTerminationProcesses" WHERE "WorkReviewJson" IS NOT NULL) THEN
                        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Confirmed termination work reviews cannot be discarded by migration rollback.';
                    END IF;
                END $$;
                """);
            migrationBuilder.DropColumn(
                name: "WorkReviewJson",
                table: "ContractTerminationProcesses");
        }
    }
}
