using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PayPlanner.Api.Migrations.PostgreSql
{
    /// <inheritdoc />
    public partial class ArchiveClientReconciliationVersionPostgres : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "ClientReconciliationVersions",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    ClientId = table.Column<int>(type: "integer", nullable: false),
                    CompanyId = table.Column<int>(type: "integer", nullable: false),
                    ContractId = table.Column<int>(type: "integer", nullable: false),
                    ReceiptId = table.Column<int>(type: "integer", nullable: false),
                    RefundId = table.Column<int>(type: "integer", nullable: false),
                    PeriodFrom = table.Column<DateOnly>(type: "date", nullable: false),
                    PeriodTo = table.Column<DateOnly>(type: "date", nullable: false),
                    ContentSha256 = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: false),
                    Pdf = table.Column<byte[]>(type: "bytea", nullable: false),
                    PreparedByUserId = table.Column<int>(type: "integer", nullable: false),
                    PreparedAtUtc = table.Column<DateTime>(type: "timestamp without time zone", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_ClientReconciliationVersions", x => x.Id);
                    table.ForeignKey(
                        name: "FK_ClientReconciliationVersions_BankLateInvoiceReceipts_Receip~",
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
                name: "IX_ClientReconciliationVersions_ClientId_CompanyId_ContractId_~",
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
                LOCK TABLE "ClientReconciliationVersions" IN ACCESS EXCLUSIVE MODE;
                DO $$
                BEGIN
                    IF EXISTS (SELECT 1 FROM "ClientReconciliationVersions") THEN
                        RAISE EXCEPTION 'Saved reconciliation versions cannot be discarded by migration rollback.';
                    END IF;
                END $$;
                """);
            migrationBuilder.DropTable(
                name: "ClientReconciliationVersions");
        }
    }
}
