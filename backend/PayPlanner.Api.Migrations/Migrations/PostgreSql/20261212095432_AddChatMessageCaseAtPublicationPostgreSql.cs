using Microsoft.EntityFrameworkCore.Migrations;
using Microsoft.EntityFrameworkCore.Infrastructure;
using PayPlanner.Api.Data;

#nullable disable

namespace PayPlanner.Api.Migrations.PostgreSql
{
    [DbContext(typeof(PostgreSqlPaymentContext))]
    [Migration("20261212095432_AddChatMessageCaseAtPublicationPostgreSql")]
    public sealed class AddChatMessageCaseAtPublicationPostgreSql : Migration
    {
        /// <inheritdoc />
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

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                LOCK TABLE "InternalChatMessages" IN ACCESS EXCLUSIVE MODE;
                DO $$
                BEGIN
                    IF EXISTS (SELECT 1 FROM "InternalChatMessages" WHERE "CaseIdAtPublication" IS NOT NULL) THEN
                        RAISE EXCEPTION 'Cannot remove recorded case attribution';
                    END IF;
                END; $$;
                """);
            migrationBuilder.DropIndex(
                name: "IX_InternalChatMessages_CaseAtPublication_Id",
                table: "InternalChatMessages");

            migrationBuilder.DropColumn(
                name: "CaseIdAtPublication",
                table: "InternalChatMessages");
        }
    }
}
