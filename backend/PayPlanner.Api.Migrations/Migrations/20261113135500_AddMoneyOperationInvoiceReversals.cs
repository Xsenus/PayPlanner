using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using PayPlanner.Api.Data;

namespace PayPlanner.Api.Migrations;

[DbContext(typeof(PaymentContext))]
[Migration("20261113135500_AddMoneyOperationInvoiceReversals")]
public sealed class AddMoneyOperationInvoiceReversals : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.CreateTable(
            name: "MoneyOperationInvoiceReversals",
            columns: table => new
            {
                RequestId = table.Column<Guid>(type: "TEXT", nullable: false),
                MoneyOperationId = table.Column<int>(type: "INTEGER", nullable: false),
                CompanyId = table.Column<int>(type: "INTEGER", nullable: false),
                ActorUserId = table.Column<int>(type: "INTEGER", nullable: false),
                ExpectedUpdatedAt = table.Column<DateTime>(type: "TEXT", nullable: false),
                ReversedAtUtc = table.Column<DateTime>(type: "TEXT", nullable: false),
                Reason = table.Column<string>(type: "TEXT", maxLength: 500, nullable: false),
                AllocationsJson = table.Column<string>(type: "TEXT", nullable: false),
            },
            constraints: table => table.PrimaryKey("PK_MoneyOperationInvoiceReversals", row => new { row.MoneyOperationId, row.RequestId }));

        migrationBuilder.CreateIndex("IX_MoneyOperationInvoiceReversals_MoneyOperationId_ReversedAtUtc",
            "MoneyOperationInvoiceReversals", new[] { "MoneyOperationId", "ReversedAtUtc" });
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.Sql("""
            CREATE TEMP TABLE "__MoneyAllocationReversalDownGuard" ("Blocked" INTEGER NOT NULL CHECK ("Blocked" = 0));
            INSERT INTO "__MoneyAllocationReversalDownGuard" ("Blocked")
            SELECT 1 WHERE EXISTS (SELECT 1 FROM "MoneyOperationInvoiceReversals");
            DROP TABLE "__MoneyAllocationReversalDownGuard";
            """);
        migrationBuilder.DropTable("MoneyOperationInvoiceReversals");
    }
}
