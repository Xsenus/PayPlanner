using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using PayPlanner.Api.Data;

namespace PayPlanner.Api.Migrations;

[DbContext(typeof(PaymentContext))]
[Migration("20261202174500_AddCaseYandexFolderBindings")]
public sealed class AddCaseYandexFolderBindings : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.CreateTable(
            name: "CaseYandexFolderBindings",
            columns: table => new
            {
                ClientCaseId = table.Column<int>(type: "INTEGER", nullable: false),
                AccountUid = table.Column<string>(type: "TEXT", maxLength: 128, nullable: false),
                ConnectionId = table.Column<string>(type: "TEXT", maxLength: 80, nullable: false),
                FolderPath = table.Column<string>(type: "TEXT", maxLength: 2048, nullable: false),
                Version = table.Column<Guid>(type: "TEXT", nullable: false),
            },
            constraints: table =>
            {
                table.PrimaryKey("PK_CaseYandexFolderBindings", binding => binding.ClientCaseId);
                table.ForeignKey("FK_CaseYandexFolderBindings_ClientCases_ClientCaseId", binding => binding.ClientCaseId,
                    "ClientCases", "Id", onDelete: ReferentialAction.Cascade);
            });
    }

    protected override void Down(MigrationBuilder migrationBuilder)
        => migrationBuilder.DropTable(name: "CaseYandexFolderBindings");
}
