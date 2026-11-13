using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using PayPlanner.Api.Data;

namespace PayPlanner.Api.Migrations;

[DbContext(typeof(PaymentContext))]
[Migration("20261113130500_AddMoneyOperationInternalTransfer")]
public sealed class AddMoneyOperationInternalTransfer : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.AddColumn<Guid>("InternalTransferId", "MoneyOperations", type: "TEXT", nullable: true);
        migrationBuilder.CreateIndex("IX_MoneyOperations_InternalTransferId_Direction", "MoneyOperations",
            new[] { "InternalTransferId", "Direction" }, unique: true, filter: "\"InternalTransferId\" IS NOT NULL");
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.DropIndex("IX_MoneyOperations_InternalTransferId_Direction", "MoneyOperations");
        migrationBuilder.Sql("ALTER TABLE \"MoneyOperations\" DROP COLUMN \"InternalTransferId\";");
    }
}
