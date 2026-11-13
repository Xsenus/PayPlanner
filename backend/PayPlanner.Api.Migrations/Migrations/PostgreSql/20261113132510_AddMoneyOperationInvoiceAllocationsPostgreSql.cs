using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using PayPlanner.Api.Data;

namespace PayPlanner.Api.Migrations.PostgreSql;

[DbContext(typeof(PostgreSqlPaymentContext))]
[Migration("20261113132510_AddMoneyOperationInvoiceAllocationsPostgreSql")]
public sealed class AddMoneyOperationInvoiceAllocationsPostgreSql : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.CreateTable(
            name: "MoneyOperationInvoiceAllocations",
            columns: table => new
            {
                MoneyOperationId = table.Column<int>(type: "integer", nullable: false),
                PaymentId = table.Column<int>(type: "integer", nullable: false),
                InvoiceId = table.Column<int>(type: "integer", nullable: false),
                CompanyId = table.Column<int>(type: "integer", nullable: false),
                ActorUserId = table.Column<int>(type: "integer", nullable: true),
                AmountInKopecks = table.Column<long>(type: "bigint", nullable: false),
                Currency = table.Column<string>(type: "character varying(3)", maxLength: 3, nullable: false),
                CreatedAtUtc = table.Column<DateTime>(type: "timestamp without time zone", nullable: false),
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
            DO $$ BEGIN
                IF EXISTS (SELECT 1 FROM "MoneyOperationInvoiceAllocations") THEN
                    RAISE EXCEPTION 'Saved invoice allocations require their schema' USING ERRCODE = '23514';
                END IF;
            END $$;
            """);
        migrationBuilder.DropTable("MoneyOperationInvoiceAllocations");
    }
}
