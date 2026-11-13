using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using PayPlanner.Api.Data;

namespace PayPlanner.Api.Migrations.PostgreSql;

[DbContext(typeof(PostgreSqlPaymentContext))]
[Migration("20261113140510_AddCashOrderBasisDocumentsSnapshotPostgreSql")]
public sealed class AddCashOrderBasisDocumentsSnapshotPostgreSql : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
        => migrationBuilder.AddColumn<string>("BasisDocumentsSnapshotJson", "CashOrders", type: "text", nullable: true);

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.Sql("""
            DO $$ BEGIN
                IF EXISTS (SELECT 1 FROM "CashOrders" WHERE "BasisDocumentsSnapshotJson" IS NOT NULL) THEN
                    RAISE EXCEPTION 'Saved cash order basis snapshots require their schema' USING ERRCODE = '23514';
                END IF;
            END $$;
            """);
        migrationBuilder.DropColumn("BasisDocumentsSnapshotJson", "CashOrders");
    }
}
