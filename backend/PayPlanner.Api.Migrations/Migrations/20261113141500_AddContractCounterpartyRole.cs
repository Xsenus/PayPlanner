using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using PayPlanner.Api.Data;

namespace PayPlanner.Api.Migrations;

[DbContext(typeof(PaymentContext))]
[Migration("20261113141500_AddContractCounterpartyRole")]
public sealed class AddContractCounterpartyRole : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
        => migrationBuilder.AddColumn<string>(
            name: "CounterpartyRole", table: "Contracts", type: "TEXT", maxLength: 16, nullable: true);

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.Sql("""
            CREATE TEMP TABLE "__ContractCounterpartyRoleDownGuard" ("Blocked" INTEGER NOT NULL CHECK ("Blocked" = 0));
            INSERT INTO "__ContractCounterpartyRoleDownGuard" ("Blocked")
            SELECT 1 WHERE EXISTS (SELECT 1 FROM "Contracts" WHERE "CounterpartyRole" IS NOT NULL);
            DROP TABLE "__ContractCounterpartyRoleDownGuard";
            """);
        migrationBuilder.Sql("ALTER TABLE \"Contracts\" DROP COLUMN \"CounterpartyRole\";");
    }
}
