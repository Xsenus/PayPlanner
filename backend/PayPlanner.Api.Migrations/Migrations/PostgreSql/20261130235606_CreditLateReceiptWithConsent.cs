using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PayPlanner.Api.Migrations.PostgreSql
{
    /// <inheritdoc />
    public partial class CreditLateReceiptWithConsent : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<int>(
                name: "SellerCompanyId",
                table: "ClientBalanceTransactions",
                type: "integer",
                nullable: true);

            migrationBuilder.AddColumn<int>(
                name: "BalanceTransactionId",
                table: "BankLateInvoiceReceipts",
                type: "integer",
                nullable: true);

            migrationBuilder.AddColumn<int>(
                name: "ConsentDocumentId",
                table: "BankLateInvoiceReceipts",
                type: "integer",
                nullable: true);

            migrationBuilder.AddColumn<int>(
                name: "ConsentDocumentVersion",
                table: "BankLateInvoiceReceipts",
                type: "integer",
                nullable: true);

            migrationBuilder.CreateIndex(
                name: "IX_ClientBalanceTransactions_SellerCounterparty",
                table: "ClientBalanceTransactions",
                columns: new[] { "SellerCompanyId", "ClientId", "LegalEntityId" });

            migrationBuilder.AddCheckConstraint(
                name: "CK_ClientBalanceTransactions_LateReceiptCompany",
                table: "ClientBalanceTransactions",
                sql: "(\"Type\" <> 'LateReceiptCredit' OR (\"SellerCompanyId\" IS NOT NULL AND \"Direction\" = 'Credit')) AND (\"SellerCompanyId\" IS NULL OR \"Type\" IN ('LateReceiptCredit', 'CreditApplied'))");

            migrationBuilder.CreateIndex(
                name: "IX_BankLateInvoiceReceipts_BalanceTransactionId",
                table: "BankLateInvoiceReceipts",
                column: "BalanceTransactionId",
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_BankLateInvoiceReceipts_ConsentDocumentId",
                table: "BankLateInvoiceReceipts",
                column: "ConsentDocumentId");

            migrationBuilder.AddCheckConstraint(
                name: "CK_BankLateInvoiceReceipts_CreditNeedsConsent",
                table: "BankLateInvoiceReceipts",
                sql: "(\"BalanceTransactionId\" IS NULL AND \"ConsentDocumentId\" IS NULL AND \"ConsentDocumentVersion\" IS NULL) OR (\"BalanceTransactionId\" IS NOT NULL AND \"ConsentDocumentId\" IS NOT NULL AND \"ConsentDocumentVersion\" IS NOT NULL AND \"ConsentDocumentVersion\" > 0 AND \"RefundTaskId\" IS NULL AND \"InvoiceId\" IS NOT NULL)");

            migrationBuilder.AddForeignKey(
                name: "FK_BankLateInvoiceReceipts_ClientBalanceTransactions_BalanceTr~",
                table: "BankLateInvoiceReceipts",
                column: "BalanceTransactionId",
                principalTable: "ClientBalanceTransactions",
                principalColumn: "Id",
                onDelete: ReferentialAction.Restrict);

            migrationBuilder.AddForeignKey(
                name: "FK_BankLateInvoiceReceipts_ClientCaseDocuments_ConsentDocument~",
                table: "BankLateInvoiceReceipts",
                column: "ConsentDocumentId",
                principalTable: "ClientCaseDocuments",
                principalColumn: "Id",
                onDelete: ReferentialAction.Restrict);

            migrationBuilder.AddForeignKey(
                name: "FK_ClientBalanceTransactions_LegalEntities_SellerCompanyId",
                table: "ClientBalanceTransactions",
                column: "SellerCompanyId",
                principalTable: "LegalEntities",
                principalColumn: "Id",
                onDelete: ReferentialAction.Restrict);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                LOCK TABLE "ClientBalanceTransactions", "BankLateInvoiceReceipts" IN ACCESS EXCLUSIVE MODE;
                DO $$
                BEGIN
                    IF EXISTS (SELECT 1 FROM "ClientBalanceTransactions" WHERE "SellerCompanyId" IS NOT NULL)
                        OR EXISTS (SELECT 1 FROM "BankLateInvoiceReceipts" WHERE "BalanceTransactionId" IS NOT NULL) THEN
                        RAISE EXCEPTION 'Company balance and consent history must be preserved' USING ERRCODE = '23514';
                    END IF;
                END;
                $$;
                """);

            migrationBuilder.DropForeignKey(
                name: "FK_BankLateInvoiceReceipts_ClientBalanceTransactions_BalanceTr~",
                table: "BankLateInvoiceReceipts");

            migrationBuilder.DropForeignKey(
                name: "FK_BankLateInvoiceReceipts_ClientCaseDocuments_ConsentDocument~",
                table: "BankLateInvoiceReceipts");

            migrationBuilder.DropForeignKey(
                name: "FK_ClientBalanceTransactions_LegalEntities_SellerCompanyId",
                table: "ClientBalanceTransactions");

            migrationBuilder.DropIndex(
                name: "IX_ClientBalanceTransactions_SellerCounterparty",
                table: "ClientBalanceTransactions");

            migrationBuilder.DropCheckConstraint(
                name: "CK_ClientBalanceTransactions_LateReceiptCompany",
                table: "ClientBalanceTransactions");

            migrationBuilder.DropIndex(
                name: "IX_BankLateInvoiceReceipts_BalanceTransactionId",
                table: "BankLateInvoiceReceipts");

            migrationBuilder.DropIndex(
                name: "IX_BankLateInvoiceReceipts_ConsentDocumentId",
                table: "BankLateInvoiceReceipts");

            migrationBuilder.DropCheckConstraint(
                name: "CK_BankLateInvoiceReceipts_CreditNeedsConsent",
                table: "BankLateInvoiceReceipts");

            migrationBuilder.DropColumn(
                name: "SellerCompanyId",
                table: "ClientBalanceTransactions");

            migrationBuilder.DropColumn(
                name: "BalanceTransactionId",
                table: "BankLateInvoiceReceipts");

            migrationBuilder.DropColumn(
                name: "ConsentDocumentId",
                table: "BankLateInvoiceReceipts");

            migrationBuilder.DropColumn(
                name: "ConsentDocumentVersion",
                table: "BankLateInvoiceReceipts");
        }
    }
}
