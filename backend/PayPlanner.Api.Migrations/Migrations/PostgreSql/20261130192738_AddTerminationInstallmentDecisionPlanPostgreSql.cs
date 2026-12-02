using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PayPlanner.Api.Migrations.PostgreSql
{
    /// <inheritdoc />
    public partial class AddTerminationInstallmentDecisionPlanPostgreSql : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<string>(
                name: "InstallmentDecisionPlanJson",
                table: "ContractTerminationProcesses",
                type: "text",
                nullable: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                DO $$ BEGIN
                    IF EXISTS (SELECT 1 FROM "ContractTerminationProcesses") THEN
                        RAISE EXCEPTION 'Contract termination decisions require their workflow schema' USING ERRCODE = '23514';
                    END IF;
                END $$;
                """);
            migrationBuilder.DropColumn(
                name: "InstallmentDecisionPlanJson",
                table: "ContractTerminationProcesses");
        }
    }
}
