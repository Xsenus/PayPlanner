using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using PayPlanner.Api.Data;

namespace PayPlanner.Api.Migrations;

[DbContext(typeof(PaymentContext))]
[Migration("20261116180000_AddCashOrderCreateReceipts")]
public sealed class AddCashOrderCreateReceipts : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
        => migrationBuilder.CreateTable(
            name: "CashOrderCreateReceipts",
            columns: table => new
            {
                ActorUserId = table.Column<int>(type: "INTEGER", nullable: false),
                RequestId = table.Column<Guid>(type: "TEXT", nullable: false),
                CashOrderId = table.Column<int>(type: "INTEGER", nullable: false),
                PayloadIdentity = table.Column<string>(type: "TEXT", maxLength: 64, nullable: false),
            },
            constraints: table => table.PrimaryKey("PK_CashOrderCreateReceipts", item => new { item.ActorUserId, item.RequestId }));

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.Sql("""
            CREATE TEMP TABLE "__CashOrderCreateReceiptsDownGuard" ("Blocked" INTEGER NOT NULL CHECK ("Blocked" = 0));
            INSERT INTO "__CashOrderCreateReceiptsDownGuard" ("Blocked")
            SELECT 1 WHERE EXISTS (SELECT 1 FROM "CashOrderCreateReceipts");
            DROP TABLE "__CashOrderCreateReceiptsDownGuard";
            """);
        migrationBuilder.DropTable(name: "CashOrderCreateReceipts");
    }
}
