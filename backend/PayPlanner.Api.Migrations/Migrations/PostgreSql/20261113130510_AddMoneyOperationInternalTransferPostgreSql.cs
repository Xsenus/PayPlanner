using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using PayPlanner.Api.Data;

namespace PayPlanner.Api.Migrations.PostgreSql;

[DbContext(typeof(PostgreSqlPaymentContext))]
[Migration("20261113130510_AddMoneyOperationInternalTransferPostgreSql")]
public sealed class AddMoneyOperationInternalTransferPostgreSql : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.AddColumn<Guid>("InternalTransferId", "MoneyOperations", type: "uuid", nullable: true);
        migrationBuilder.CreateIndex("IX_MoneyOperations_InternalTransferId_Direction", "MoneyOperations",
            new[] { "InternalTransferId", "Direction" }, unique: true, filter: "\"InternalTransferId\" IS NOT NULL");
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.DropIndex("IX_MoneyOperations_InternalTransferId_Direction", "MoneyOperations");
        migrationBuilder.DropColumn("InternalTransferId", "MoneyOperations");
    }
}
