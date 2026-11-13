using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using PayPlanner.Api.Data;

namespace PayPlanner.Api.Migrations.PostgreSql;

[DbContext(typeof(PostgreSqlPaymentContext))]
[Migration("20261113141510_AddContractCounterpartyRolePostgreSql")]
public sealed class AddContractCounterpartyRolePostgreSql : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
        => migrationBuilder.AddColumn<string>(
            name: "CounterpartyRole", table: "Contracts", type: "character varying(16)", maxLength: 16, nullable: true);

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.Sql("""
            DO $$ BEGIN
                IF EXISTS (SELECT 1 FROM "Contracts" WHERE "CounterpartyRole" IS NOT NULL) THEN
                    RAISE EXCEPTION 'Saved contract counterparty roles require their schema' USING ERRCODE = '23514';
                END IF;
            END $$;
            """);
        migrationBuilder.DropColumn(name: "CounterpartyRole", table: "Contracts");
    }
}
