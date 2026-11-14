using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using PayPlanner.Api.Data;

namespace PayPlanner.Api.Migrations;

[DbContext(typeof(PaymentContext))]
[Migration("20261113145500_AddContractCreateReceipts")]
public sealed class AddContractCreateReceipts : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
        => migrationBuilder.CreateTable(
            name: "ContractCreateReceipts",
            columns: table => new
            {
                ActorUserId = table.Column<int>(type: "INTEGER", nullable: false),
                RequestId = table.Column<Guid>(type: "TEXT", nullable: false),
                ContractId = table.Column<int>(type: "INTEGER", nullable: false),
                PayloadIdentity = table.Column<string>(type: "TEXT", maxLength: 64, nullable: false),
            },
            constraints: table => table.PrimaryKey("PK_ContractCreateReceipts", item => new { item.ActorUserId, item.RequestId }));

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.Sql("""
            CREATE TEMP TABLE "__ContractCreateReceiptsDownGuard" ("Blocked" INTEGER NOT NULL CHECK ("Blocked" = 0));
            INSERT INTO "__ContractCreateReceiptsDownGuard" ("Blocked")
            SELECT 1 WHERE EXISTS (SELECT 1 FROM "ContractCreateReceipts");
            DROP TABLE "__ContractCreateReceiptsDownGuard";
            """);
        migrationBuilder.DropTable(name: "ContractCreateReceipts");
    }
}
