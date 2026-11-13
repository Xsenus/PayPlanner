using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using PayPlanner.Api.Data;

namespace PayPlanner.Api.Migrations;

[DbContext(typeof(PaymentContext))]
[Migration("20261113121000_AddContractComments")]
public sealed class AddContractComments : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.CreateTable(
            name: "ContractComments",
            columns: table => new
            {
                Id = table.Column<int>(type: "INTEGER", nullable: false).Annotation("Sqlite:Autoincrement", true),
                ContractId = table.Column<int>(type: "INTEGER", nullable: false),
                AuthorUserId = table.Column<int>(type: "INTEGER", nullable: true),
                AuthorName = table.Column<string>(type: "TEXT", maxLength: 256, nullable: false),
                Text = table.Column<string>(type: "TEXT", maxLength: 4000, nullable: false),
                CreatedAt = table.Column<DateTime>(type: "TEXT", nullable: false),
            },
            constraints: table =>
            {
                table.PrimaryKey("PK_ContractComments", comment => comment.Id);
                table.ForeignKey(
                    name: "FK_ContractComments_Contracts_ContractId",
                    column: comment => comment.ContractId,
                    principalTable: "Contracts",
                    principalColumn: "Id",
                    onDelete: ReferentialAction.Cascade);
                table.ForeignKey(
                    name: "FK_ContractComments_Users_AuthorUserId",
                    column: comment => comment.AuthorUserId,
                    principalTable: "Users",
                    principalColumn: "Id",
                    onDelete: ReferentialAction.SetNull);
            });

        migrationBuilder.CreateIndex(
            name: "IX_ContractComments_AuthorUserId",
            table: "ContractComments",
            column: "AuthorUserId");
        migrationBuilder.CreateIndex(
            name: "IX_ContractComments_ContractId_CreatedAt_Id",
            table: "ContractComments",
            columns: new[] { "ContractId", "CreatedAt", "Id" });
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.Sql("""
            CREATE TEMP TABLE "__ContractCommentDownGuard" ("Blocked" INTEGER NOT NULL CHECK ("Blocked" = 0));
            INSERT INTO "__ContractCommentDownGuard" ("Blocked")
            SELECT 1 WHERE EXISTS (SELECT 1 FROM "ContractComments");
            DROP TABLE "__ContractCommentDownGuard";
            """);
        migrationBuilder.DropTable(name: "ContractComments");
    }
}
