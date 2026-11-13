using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using PayPlanner.Api.Data;

namespace PayPlanner.Api.Migrations.PostgreSql;

[DbContext(typeof(PostgreSqlPaymentContext))]
[Migration("20261113124510_AddChatMessageCaseAtPublicationPostgreSql")]
public sealed class AddChatMessageCaseAtPublicationPostgreSql : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.AddColumn<int>(
            name: "CaseIdAtPublication",
            table: "InternalChatMessages",
            type: "integer",
            nullable: true);
        migrationBuilder.CreateIndex(
            name: "IX_InternalChatMessages_CaseAtPublication_Id",
            table: "InternalChatMessages",
            columns: new[] { "CaseIdAtPublication", "Id" },
            filter: "\"CaseIdAtPublication\" IS NOT NULL");
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.DropIndex("IX_InternalChatMessages_CaseAtPublication_Id", "InternalChatMessages");
        migrationBuilder.DropColumn("CaseIdAtPublication", "InternalChatMessages");
    }
}
