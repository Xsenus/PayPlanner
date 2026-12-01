using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PayPlanner.Api.Migrations
{
    /// <inheritdoc />
    public partial class ArchiveClientReconciliationVersion : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "ClientReconciliationVersions",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "TEXT", nullable: false),
                    ClientId = table.Column<int>(type: "INTEGER", nullable: false),
                    CompanyId = table.Column<int>(type: "INTEGER", nullable: false),
                    ContractId = table.Column<int>(type: "INTEGER", nullable: false),
                    ReceiptId = table.Column<int>(type: "INTEGER", nullable: false),
                    RefundId = table.Column<int>(type: "INTEGER", nullable: false),
                    PeriodFrom = table.Column<DateOnly>(type: "TEXT", nullable: false),
                    PeriodTo = table.Column<DateOnly>(type: "TEXT", nullable: false),
                    ContentSha256 = table.Column<string>(type: "TEXT", maxLength: 64, nullable: false),
                    Pdf = table.Column<byte[]>(type: "BLOB", nullable: false),
                    PreparedByUserId = table.Column<int>(type: "INTEGER", nullable: false),
                    PreparedAtUtc = table.Column<DateTime>(type: "TEXT", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_ClientReconciliationVersions", x => x.Id);
                    table.ForeignKey(
                        name: "FK_ClientReconciliationVersions_BankLateInvoiceReceipts_ReceiptId",
                        column: x => x.ReceiptId,
                        principalTable: "BankLateInvoiceReceipts",
                        principalColumn: "MoneyOperationId",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_ClientReconciliationVersions_MoneyOperations_RefundId",
                        column: x => x.RefundId,
                        principalTable: "MoneyOperations",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateIndex(
                name: "IX_ClientReconciliationVersions_ClientId_CompanyId_ContractId_PreparedAtUtc",
                table: "ClientReconciliationVersions",
                columns: new[] { "ClientId", "CompanyId", "ContractId", "PreparedAtUtc" });

            migrationBuilder.CreateIndex(
                name: "IX_ClientReconciliationVersions_ReceiptId_ContentSha256",
                table: "ClientReconciliationVersions",
                columns: new[] { "ReceiptId", "ContentSha256" },
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_ClientReconciliationVersions_RefundId",
                table: "ClientReconciliationVersions",
                column: "RefundId");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                CREATE TEMP TABLE "ReconciliationVersionDowngradeGuard" ("Count" INTEGER NOT NULL CHECK ("Count" = 0));
                INSERT INTO "ReconciliationVersionDowngradeGuard" SELECT COUNT(*) FROM "ClientReconciliationVersions";
                DROP TABLE "ReconciliationVersionDowngradeGuard";
                """);
            migrationBuilder.DropTable(
                name: "ClientReconciliationVersions");
        }
    }
}
