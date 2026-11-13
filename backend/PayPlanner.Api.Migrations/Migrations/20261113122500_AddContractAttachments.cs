using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using PayPlanner.Api.Data;

namespace PayPlanner.Api.Migrations;

[DbContext(typeof(PaymentContext))]
[Migration("20261113122500_AddContractAttachments")]
public sealed class AddContractAttachments : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.CreateTable(
            name: "ContractAttachments",
            columns: table => new
            {
                Id = table.Column<int>(type: "INTEGER", nullable: false).Annotation("Sqlite:Autoincrement", true),
                ContractId = table.Column<int>(type: "INTEGER", nullable: false),
                UploadKey = table.Column<Guid>(type: "TEXT", nullable: false),
                FileName = table.Column<string>(type: "TEXT", maxLength: 255, nullable: false),
                Sha256 = table.Column<string>(type: "TEXT", maxLength: 64, nullable: false),
                UploadedBy = table.Column<string>(type: "TEXT", maxLength: 256, nullable: false),
                UploadedByUserId = table.Column<int>(type: "INTEGER", nullable: false),
                UploadedAt = table.Column<DateTime>(type: "TEXT", nullable: false),
                SizeBytes = table.Column<int>(type: "INTEGER", nullable: false),
                Bytes = table.Column<byte[]>(type: "BLOB", nullable: false),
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
            CREATE TEMP TABLE "__ContractAttachmentsDownGuard" ("Blocked" INTEGER NOT NULL CHECK ("Blocked" = 0));
            INSERT INTO "__ContractAttachmentsDownGuard" ("Blocked")
            SELECT 1 WHERE EXISTS (SELECT 1 FROM "ContractAttachments");
            DROP TABLE "__ContractAttachmentsDownGuard";
            """);
        migrationBuilder.DropTable(name: "ContractAttachments");
    }
}
