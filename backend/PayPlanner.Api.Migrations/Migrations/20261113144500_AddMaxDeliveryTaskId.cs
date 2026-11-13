using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using PayPlanner.Api.Data;

namespace PayPlanner.Api.Migrations;

[DbContext(typeof(PaymentContext))]
[Migration("20261113144500_AddMaxDeliveryTaskId")]
public sealed class AddMaxDeliveryTaskId : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.AddColumn<int>(name: "TaskId", table: "MaxOutboxMessages", type: "INTEGER", nullable: true);
        migrationBuilder.CreateIndex(name: "IX_MaxOutboxMessages_TaskId_CreatedAt_Id", table: "MaxOutboxMessages",
            columns: new[] { "TaskId", "CreatedAt", "Id" });
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.DropIndex(name: "IX_MaxOutboxMessages_TaskId_CreatedAt_Id", table: "MaxOutboxMessages");
        migrationBuilder.Sql("""ALTER TABLE "MaxOutboxMessages" DROP COLUMN "TaskId";""");
    }
}
