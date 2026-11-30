using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PayPlanner.Api.Migrations
{
    /// <inheritdoc />
    public partial class AddTerminationInstallmentDecisionPlan : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<string>(
                name: "InstallmentDecisionPlanJson",
                table: "ContractTerminationProcesses",
                type: "TEXT",
                nullable: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                CREATE TEMP TABLE "__TerminationInstallmentPlanDownGuard" ("Blocked" INTEGER NOT NULL CHECK ("Blocked" = 0));
                INSERT INTO "__TerminationInstallmentPlanDownGuard" ("Blocked")
                SELECT 1 WHERE EXISTS (SELECT 1 FROM "ContractTerminationProcesses");
                DROP TABLE "__TerminationInstallmentPlanDownGuard";
                """);
            migrationBuilder.DropColumn(
                name: "InstallmentDecisionPlanJson",
                table: "ContractTerminationProcesses");
        }
    }
}
