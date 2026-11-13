using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using PayPlanner.Api.Data;

namespace PayPlanner.Api.Migrations;

[DbContext(typeof(PaymentContext))]
[Migration("20261113142500_AddInvoiceCreateReceipts")]
public sealed class AddInvoiceCreateReceipts : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
        => migrationBuilder.CreateTable(
            name: "InvoiceCreateReceipts",
            columns: table => new
            {
                ActorUserId = table.Column<int>(type: "INTEGER", nullable: false),
                RequestId = table.Column<Guid>(type: "TEXT", nullable: false),
                PaymentId = table.Column<int>(type: "INTEGER", nullable: false),
                PayloadIdentity = table.Column<string>(type: "TEXT", maxLength: 64, nullable: false),
            },
            constraints: table => table.PrimaryKey("PK_InvoiceCreateReceipts", item => new { item.ActorUserId, item.RequestId }));

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.Sql("""
            CREATE TEMP TABLE "__InvoiceCreateReceiptsDownGuard" ("Blocked" INTEGER NOT NULL CHECK ("Blocked" = 0));
            INSERT INTO "__InvoiceCreateReceiptsDownGuard" ("Blocked")
            SELECT 1 WHERE EXISTS (SELECT 1 FROM "InvoiceCreateReceipts");
            DROP TABLE "__InvoiceCreateReceiptsDownGuard";
            """);
        migrationBuilder.DropTable(name: "InvoiceCreateReceipts");
    }
}
