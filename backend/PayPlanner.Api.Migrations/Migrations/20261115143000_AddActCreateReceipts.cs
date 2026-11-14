using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using PayPlanner.Api.Data;

namespace PayPlanner.Api.Migrations;

[DbContext(typeof(PaymentContext))]
[Migration("20261115143000_AddActCreateReceipts")]
public sealed class AddActCreateReceipts : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
        => migrationBuilder.CreateTable(
            name: "ActCreateReceipts",
            columns: table => new
            {
                ActorUserId = table.Column<int>(type: "INTEGER", nullable: false),
                RequestId = table.Column<Guid>(type: "TEXT", nullable: false),
                ActId = table.Column<int>(type: "INTEGER", nullable: false),
                PayloadIdentity = table.Column<string>(type: "TEXT", maxLength: 64, nullable: false),
            },
            constraints: table => table.PrimaryKey("PK_ActCreateReceipts", item => new { item.ActorUserId, item.RequestId }));

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.Sql("""
            CREATE TEMP TABLE "__ActCreateReceiptsDownGuard" ("Blocked" INTEGER NOT NULL CHECK ("Blocked" = 0));
            INSERT INTO "__ActCreateReceiptsDownGuard" ("Blocked")
            SELECT 1 WHERE EXISTS (SELECT 1 FROM "ActCreateReceipts");
            DROP TABLE "__ActCreateReceiptsDownGuard";
            """);
        migrationBuilder.DropTable(name: "ActCreateReceipts");
    }
}
