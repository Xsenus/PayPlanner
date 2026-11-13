using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using PayPlanner.Api.Data;

namespace PayPlanner.Api.Migrations.PostgreSql;

[DbContext(typeof(PostgreSqlPaymentContext))]
[Migration("20261113142510_AddInvoiceCreateReceiptsPostgreSql")]
public sealed class AddInvoiceCreateReceiptsPostgreSql : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
        => migrationBuilder.CreateTable(
            name: "InvoiceCreateReceipts",
            columns: table => new
            {
                ActorUserId = table.Column<int>(type: "integer", nullable: false),
                RequestId = table.Column<Guid>(type: "uuid", nullable: false),
                PaymentId = table.Column<int>(type: "integer", nullable: false),
                PayloadIdentity = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: false),
            },
            constraints: table => table.PrimaryKey("PK_InvoiceCreateReceipts", item => new { item.ActorUserId, item.RequestId }));

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.Sql("""
            DO $$ BEGIN
                IF EXISTS (SELECT 1 FROM "InvoiceCreateReceipts") THEN
                    RAISE EXCEPTION 'Saved invoice creation receipts require their schema' USING ERRCODE = '23514';
                END IF;
            END $$;
            """);
        migrationBuilder.DropTable(name: "InvoiceCreateReceipts");
    }
}
