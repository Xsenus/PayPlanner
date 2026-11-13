using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using PayPlanner.Api.Data;

namespace PayPlanner.Api.Migrations.PostgreSql;

[DbContext(typeof(PostgreSqlPaymentContext))]
[Migration("20261113135510_AddMoneyOperationInvoiceReversalsPostgreSql")]
public sealed class AddMoneyOperationInvoiceReversalsPostgreSql : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.CreateTable(
            name: "MoneyOperationInvoiceReversals",
            columns: table => new
            {
                RequestId = table.Column<Guid>(type: "uuid", nullable: false),
                MoneyOperationId = table.Column<int>(type: "integer", nullable: false),
                CompanyId = table.Column<int>(type: "integer", nullable: false),
                ActorUserId = table.Column<int>(type: "integer", nullable: false),
                ExpectedUpdatedAt = table.Column<DateTime>(type: "timestamp without time zone", nullable: false),
                ReversedAtUtc = table.Column<DateTime>(type: "timestamp without time zone", nullable: false),
                Reason = table.Column<string>(type: "character varying(500)", maxLength: 500, nullable: false),
                AllocationsJson = table.Column<string>(type: "text", nullable: false),
            },
            constraints: table => table.PrimaryKey("PK_MoneyOperationInvoiceReversals", row => new { row.MoneyOperationId, row.RequestId }));

        migrationBuilder.CreateIndex("IX_MoneyOperationInvoiceReversals_MoneyOperationId_ReversedAtUtc",
            "MoneyOperationInvoiceReversals", new[] { "MoneyOperationId", "ReversedAtUtc" });
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.Sql("""
            DO $$ BEGIN
                IF EXISTS (SELECT 1 FROM "MoneyOperationInvoiceReversals") THEN
                    RAISE EXCEPTION 'Saved allocation reversals require their schema' USING ERRCODE = '23514';
                END IF;
            END $$;
            """);
        migrationBuilder.DropTable("MoneyOperationInvoiceReversals");
    }
}
