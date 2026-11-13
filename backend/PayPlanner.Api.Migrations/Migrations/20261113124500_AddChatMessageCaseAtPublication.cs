using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using PayPlanner.Api.Data;

namespace PayPlanner.Api.Migrations;

[DbContext(typeof(PaymentContext))]
[Migration("20261113124500_AddChatMessageCaseAtPublication")]
public sealed class AddChatMessageCaseAtPublication : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.AddColumn<int>(
            name: "CaseIdAtPublication",
            table: "InternalChatMessages",
            type: "INTEGER",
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
        migrationBuilder.Sql("ALTER TABLE \"InternalChatMessages\" DROP COLUMN \"CaseIdAtPublication\";");
    }
}
