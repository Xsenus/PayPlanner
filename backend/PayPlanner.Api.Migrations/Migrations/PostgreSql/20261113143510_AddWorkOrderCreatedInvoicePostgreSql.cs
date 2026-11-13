using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using PayPlanner.Api.Data;

namespace PayPlanner.Api.Migrations.PostgreSql;

[DbContext(typeof(PostgreSqlPaymentContext))]
[Migration("20261113143510_AddWorkOrderCreatedInvoicePostgreSql")]
public sealed class AddWorkOrderCreatedInvoicePostgreSql : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
        => migrationBuilder.AddColumn<int>(
            name: "CreatedInvoiceId", table: "ClientCaseWorkOrders", type: "integer", nullable: true);

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.Sql("""
            DO $$ BEGIN
                IF EXISTS (SELECT 1 FROM "ClientCaseWorkOrders" WHERE "CreatedInvoiceId" IS NOT NULL) THEN
                    RAISE EXCEPTION 'Saved work order invoice links require their schema' USING ERRCODE = '23514';
                END IF;
            END $$;
            """);
        migrationBuilder.DropColumn(name: "CreatedInvoiceId", table: "ClientCaseWorkOrders");
    }
}
