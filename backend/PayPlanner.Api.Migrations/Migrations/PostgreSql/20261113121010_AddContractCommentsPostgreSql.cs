using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Npgsql.EntityFrameworkCore.PostgreSQL.Metadata;
using PayPlanner.Api.Data;

namespace PayPlanner.Api.Migrations.PostgreSql;

[DbContext(typeof(PostgreSqlPaymentContext))]
[Migration("20261113121010_AddContractCommentsPostgreSql")]
public sealed class AddContractCommentsPostgreSql : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.CreateTable(
            name: "ContractComments",
            columns: table => new
            {
                Id = table.Column<int>(type: "integer", nullable: false).Annotation("Npgsql:ValueGenerationStrategy", NpgsqlValueGenerationStrategy.IdentityByDefaultColumn),
                ContractId = table.Column<int>(type: "integer", nullable: false),
                AuthorUserId = table.Column<int>(type: "integer", nullable: true),
                AuthorName = table.Column<string>(type: "character varying(256)", maxLength: 256, nullable: false),
                Text = table.Column<string>(type: "character varying(4000)", maxLength: 4000, nullable: false),
                CreatedAt = table.Column<DateTime>(type: "timestamp without time zone", nullable: false),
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
            DO $$ BEGIN
                IF EXISTS (SELECT 1 FROM "ContractComments") THEN
                    RAISE EXCEPTION 'Saved contract comments require their schema' USING ERRCODE = '23514';
                END IF;
            END $$;
            """);
        migrationBuilder.DropTable(name: "ContractComments");
    }
}
