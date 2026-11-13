using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using PayPlanner.Api.Data;

namespace PayPlanner.Api.Migrations.PostgreSql;

[DbContext(typeof(PostgreSqlPaymentContext))]
[Migration("20261113134510_AddMoneyAllocationReversalSnapshotPostgreSql")]
public sealed class AddMoneyAllocationReversalSnapshotPostgreSql : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
        => migrationBuilder.AddColumn<string>("ReversalSnapshotJson", "MoneyOperationInvoiceAllocations", type: "text", nullable: true);

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.Sql("""
            DO $$ BEGIN
                IF EXISTS (SELECT 1 FROM "MoneyOperationInvoiceAllocations" WHERE "ReversalSnapshotJson" IS NOT NULL) THEN
                    RAISE EXCEPTION 'Saved allocation snapshots require their schema' USING ERRCODE = '23514';
                END IF;
            END $$;
            """);
        migrationBuilder.DropColumn("ReversalSnapshotJson", "MoneyOperationInvoiceAllocations");
    }
}
