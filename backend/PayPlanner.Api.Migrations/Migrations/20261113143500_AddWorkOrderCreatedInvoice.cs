using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using PayPlanner.Api.Data;

namespace PayPlanner.Api.Migrations;

[DbContext(typeof(PaymentContext))]
[Migration("20261113143500_AddWorkOrderCreatedInvoice")]
public sealed class AddWorkOrderCreatedInvoice : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
        => migrationBuilder.AddColumn<int>(
            name: "CreatedInvoiceId", table: "ClientCaseWorkOrders", type: "INTEGER", nullable: true);

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.Sql("""
            CREATE TEMP TABLE "__WorkOrderCreatedInvoiceDownGuard" ("Blocked" INTEGER NOT NULL CHECK ("Blocked" = 0));
            INSERT INTO "__WorkOrderCreatedInvoiceDownGuard" ("Blocked")
            SELECT 1 WHERE EXISTS (SELECT 1 FROM "ClientCaseWorkOrders" WHERE "CreatedInvoiceId" IS NOT NULL);
            DROP TABLE "__WorkOrderCreatedInvoiceDownGuard";
            ALTER TABLE "ClientCaseWorkOrders" DROP COLUMN "CreatedInvoiceId";
            """);
    }
}
