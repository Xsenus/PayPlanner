using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using PayPlanner.Api.Data;

namespace PayPlanner.Api.Migrations;

[DbContext(typeof(PaymentContext))]
[Migration("20261113134500_AddMoneyAllocationReversalSnapshot")]
public sealed class AddMoneyAllocationReversalSnapshot : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
        => migrationBuilder.AddColumn<string>("ReversalSnapshotJson", "MoneyOperationInvoiceAllocations", type: "TEXT", nullable: true);

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.Sql("""
            CREATE TEMP TABLE "__MoneyAllocationSnapshotDownGuard" ("Blocked" INTEGER NOT NULL CHECK ("Blocked" = 0));
            INSERT INTO "__MoneyAllocationSnapshotDownGuard" ("Blocked")
            SELECT 1 WHERE EXISTS (SELECT 1 FROM "MoneyOperationInvoiceAllocations" WHERE "ReversalSnapshotJson" IS NOT NULL);
            DROP TABLE "__MoneyAllocationSnapshotDownGuard";
            """);
        migrationBuilder.Sql("ALTER TABLE \"MoneyOperationInvoiceAllocations\" DROP COLUMN \"ReversalSnapshotJson\";");
    }
}
