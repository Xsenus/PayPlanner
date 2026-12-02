using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PayPlanner.Api.Migrations.PostgreSql
{
    /// <inheritdoc />
    public partial class AllowScopedCancelledInvoiceAdvancePostgres : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropCheckConstraint(
                name: "CK_ClientBalanceTransactions_LateReceiptCompany",
                table: "ClientBalanceTransactions");

            migrationBuilder.AddCheckConstraint(
                name: "CK_ClientBalanceTransactions_LateReceiptCompany",
                table: "ClientBalanceTransactions",
                sql: "(\"Type\" NOT IN ('LateReceiptCredit', 'TerminationCredit') OR (\"SellerCompanyId\" IS NOT NULL AND \"Direction\" = 'Credit'))\nAND (\"SellerCompanyId\" IS NULL OR \"Type\" IN ('LateReceiptCredit', 'TerminationCredit', 'CreditApplied')\n    OR (\"Type\" = 'AdvanceFromCancelledInvoice' AND \"Direction\" = 'Credit'))");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropCheckConstraint(
                name: "CK_ClientBalanceTransactions_LateReceiptCompany",
                table: "ClientBalanceTransactions");

            migrationBuilder.AddCheckConstraint(
                name: "CK_ClientBalanceTransactions_LateReceiptCompany",
                table: "ClientBalanceTransactions",
                sql: "(\"Type\" NOT IN ('LateReceiptCredit', 'TerminationCredit') OR (\"SellerCompanyId\" IS NOT NULL AND \"Direction\" = 'Credit')) AND (\"SellerCompanyId\" IS NULL OR \"Type\" IN ('LateReceiptCredit', 'TerminationCredit', 'CreditApplied'))");
        }
    }
}
