using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using PayPlanner.Api.Data;

namespace PayPlanner.Api.Migrations.PostgreSql;

[DbContext(typeof(PostgreSqlPaymentContext))]
[Migration("20261113144510_AddMaxDeliveryTaskIdPostgreSql")]
public sealed class AddMaxDeliveryTaskIdPostgreSql : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.AddColumn<int>(name: "TaskId", table: "MaxOutboxMessages", type: "integer", nullable: true);
        migrationBuilder.CreateIndex(name: "IX_MaxOutboxMessages_TaskId_CreatedAt_Id", table: "MaxOutboxMessages",
            columns: new[] { "TaskId", "CreatedAt", "Id" });
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.DropIndex(name: "IX_MaxOutboxMessages_TaskId_CreatedAt_Id", table: "MaxOutboxMessages");
        migrationBuilder.DropColumn(name: "TaskId", table: "MaxOutboxMessages");
    }
}
