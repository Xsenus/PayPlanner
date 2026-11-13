using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using PayPlanner.Api.Data;

namespace PayPlanner.Api.Migrations;

[DbContext(typeof(PaymentContext))]
[Migration("20261113140500_AddCashOrderBasisDocumentsSnapshot")]
public sealed class AddCashOrderBasisDocumentsSnapshot : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
        => migrationBuilder.AddColumn<string>("BasisDocumentsSnapshotJson", "CashOrders", type: "TEXT", nullable: true);

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.Sql("""
            CREATE TEMP TABLE "__CashOrderBasisSnapshotDownGuard" ("Blocked" INTEGER NOT NULL CHECK ("Blocked" = 0));
            INSERT INTO "__CashOrderBasisSnapshotDownGuard" ("Blocked")
            SELECT 1 WHERE EXISTS (SELECT 1 FROM "CashOrders" WHERE "BasisDocumentsSnapshotJson" IS NOT NULL);
            DROP TABLE "__CashOrderBasisSnapshotDownGuard";
            """);
        migrationBuilder.Sql("ALTER TABLE \"CashOrders\" DROP COLUMN \"BasisDocumentsSnapshotJson\";");
    }
}
