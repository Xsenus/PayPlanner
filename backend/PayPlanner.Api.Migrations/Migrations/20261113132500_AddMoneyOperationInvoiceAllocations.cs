using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using PayPlanner.Api.Data;

namespace PayPlanner.Api.Migrations;

[DbContext(typeof(PaymentContext))]
[Migration("20261113132500_AddMoneyOperationInvoiceAllocations")]
public sealed class AddMoneyOperationInvoiceAllocations : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.CreateTable(
            name: "MoneyOperationInvoiceAllocations",
            columns: table => new
            {
                MoneyOperationId = table.Column<int>(type: "INTEGER", nullable: false),
                PaymentId = table.Column<int>(type: "INTEGER", nullable: false),
                InvoiceId = table.Column<int>(type: "INTEGER", nullable: false),
                CompanyId = table.Column<int>(type: "INTEGER", nullable: false),
                ActorUserId = table.Column<int>(type: "INTEGER", nullable: true),
                AmountInKopecks = table.Column<long>(type: "INTEGER", nullable: false),
                Currency = table.Column<string>(type: "TEXT", maxLength: 3, nullable: false),
                CreatedAtUtc = table.Column<DateTime>(type: "TEXT", nullable: false),
            },
            constraints: table =>
            {
                table.PrimaryKey("PK_MoneyOperationInvoiceAllocations", row => new { row.MoneyOperationId, row.PaymentId });
                table.CheckConstraint("CK_MoneyOperationInvoiceAllocations_ValidEntry",
                    "\"MoneyOperationId\" > 0 AND \"PaymentId\" > 0 AND \"InvoiceId\" > 0 AND \"CompanyId\" > 0 AND \"AmountInKopecks\" > 0 AND \"Currency\" = 'RUB' AND (\"ActorUserId\" IS NULL OR \"ActorUserId\" > 0)");
            });

        migrationBuilder.CreateIndex("IX_MoneyOperationInvoiceAllocations_InvoiceId_CreatedAtUtc",
            "MoneyOperationInvoiceAllocations", new[] { "InvoiceId", "CreatedAtUtc" });
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.Sql("""
            CREATE TEMP TABLE "__MoneyAllocationDownGuard" ("Blocked" INTEGER NOT NULL CHECK ("Blocked" = 0));
            INSERT INTO "__MoneyAllocationDownGuard" ("Blocked")
            SELECT 1 WHERE EXISTS (SELECT 1 FROM "MoneyOperationInvoiceAllocations");
            DROP TABLE "__MoneyAllocationDownGuard";
            """);
        migrationBuilder.DropTable("MoneyOperationInvoiceAllocations");
    }
}
