using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Npgsql.EntityFrameworkCore.PostgreSQL.Metadata;
using PayPlanner.Api.Data;

namespace PayPlanner.Api.Migrations.PostgreSql;

[DbContext(typeof(PostgreSqlPaymentContext))]
[Migration("20261113122510_AddContractAttachmentsPostgreSql")]
public sealed class AddContractAttachmentsPostgreSql : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.CreateTable(
            name: "ContractAttachments",
            columns: table => new
            {
                Id = table.Column<int>(type: "integer", nullable: false).Annotation("Npgsql:ValueGenerationStrategy", NpgsqlValueGenerationStrategy.IdentityByDefaultColumn),
                ContractId = table.Column<int>(type: "integer", nullable: false),
                UploadKey = table.Column<Guid>(type: "uuid", nullable: false),
                FileName = table.Column<string>(type: "character varying(255)", maxLength: 255, nullable: false),
                Sha256 = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: false),
                UploadedBy = table.Column<string>(type: "character varying(256)", maxLength: 256, nullable: false),
                UploadedByUserId = table.Column<int>(type: "integer", nullable: false),
                UploadedAt = table.Column<DateTime>(type: "timestamp without time zone", nullable: false),
                SizeBytes = table.Column<int>(type: "integer", nullable: false),
                Bytes = table.Column<byte[]>(type: "bytea", nullable: false),
            },
            constraints: table =>
            {
                table.PrimaryKey("PK_ContractAttachments", item => item.Id);
                table.CheckConstraint("CK_ContractAttachments_Size", "length(\"Bytes\") = \"SizeBytes\" AND \"SizeBytes\" BETWEEN 1 AND 26214400");
                table.ForeignKey(
                    name: "FK_ContractAttachments_Contracts_ContractId",
                    column: item => item.ContractId,
                    principalTable: "Contracts",
                    principalColumn: "Id",
                    onDelete: ReferentialAction.Cascade);
            });
        migrationBuilder.CreateIndex("IX_ContractAttachments_ContractId_Id", "ContractAttachments", new[] { "ContractId", "Id" });
        migrationBuilder.CreateIndex("IX_ContractAttachments_ContractId_UploadKey", "ContractAttachments", new[] { "ContractId", "UploadKey" }, unique: true);
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.Sql("""
            DO $$ BEGIN
                IF EXISTS (SELECT 1 FROM "ContractAttachments") THEN
                    RAISE EXCEPTION 'Saved contract attachments require their schema' USING ERRCODE = '23514';
                END IF;
            END $$;
            """);
        migrationBuilder.DropTable(name: "ContractAttachments");
    }
}
