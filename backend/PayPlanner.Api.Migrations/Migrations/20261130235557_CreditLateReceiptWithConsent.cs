using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PayPlanner.Api.Migrations
{
    /// <inheritdoc />
    public partial class CreditLateReceiptWithConsent : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            // Column constraints avoid rebuilding either money table and keep schema changes transactional.
            migrationBuilder.Sql("""
                ALTER TABLE "ClientBalanceTransactions" ADD COLUMN "SellerCompanyId" INTEGER NULL
                    CONSTRAINT "FK_ClientBalanceTransactions_LegalEntities_SellerCompanyId" REFERENCES "LegalEntities" ("Id") ON DELETE RESTRICT
                    CONSTRAINT "CK_ClientBalanceTransactions_LateReceiptCompany"
                        CHECK (("Type" <> 'LateReceiptCredit' OR ("SellerCompanyId" IS NOT NULL AND "Direction" = 'Credit'))
                            AND ("SellerCompanyId" IS NULL OR "Type" IN ('LateReceiptCredit', 'CreditApplied')));
                CREATE INDEX "IX_ClientBalanceTransactions_SellerCounterparty"
                    ON "ClientBalanceTransactions" ("SellerCompanyId", "ClientId", "LegalEntityId");

                ALTER TABLE "BankLateInvoiceReceipts" ADD COLUMN "ConsentDocumentId" INTEGER NULL
                    CONSTRAINT "FK_BankLateInvoiceReceipts_ClientCaseDocuments_ConsentDocumentId" REFERENCES "ClientCaseDocuments" ("Id") ON DELETE RESTRICT;
                ALTER TABLE "BankLateInvoiceReceipts" ADD COLUMN "ConsentDocumentVersion" INTEGER NULL;
                ALTER TABLE "BankLateInvoiceReceipts" ADD COLUMN "BalanceTransactionId" INTEGER NULL
                    CONSTRAINT "FK_BankLateInvoiceReceipts_ClientBalanceTransactions_BalanceTransactionId" REFERENCES "ClientBalanceTransactions" ("Id") ON DELETE RESTRICT
                    CONSTRAINT "CK_BankLateInvoiceReceipts_CreditNeedsConsent"
                        CHECK (("BalanceTransactionId" IS NULL AND "ConsentDocumentId" IS NULL AND "ConsentDocumentVersion" IS NULL)
                            OR ("BalanceTransactionId" IS NOT NULL AND "ConsentDocumentId" IS NOT NULL AND "ConsentDocumentVersion" IS NOT NULL
                                AND "ConsentDocumentVersion" > 0 AND "RefundTaskId" IS NULL AND "InvoiceId" IS NOT NULL));
                CREATE UNIQUE INDEX "IX_BankLateInvoiceReceipts_BalanceTransactionId" ON "BankLateInvoiceReceipts" ("BalanceTransactionId");
                CREATE INDEX "IX_BankLateInvoiceReceipts_ConsentDocumentId" ON "BankLateInvoiceReceipts" ("ConsentDocumentId");
                """);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                CREATE TEMP TABLE "LateReceiptCreditDowngradeGuard" ("Count" INTEGER NOT NULL CHECK ("Count" = 0));
                INSERT INTO "LateReceiptCreditDowngradeGuard"
                    SELECT (SELECT COUNT(*) FROM "ClientBalanceTransactions" WHERE "SellerCompanyId" IS NOT NULL)
                         + (SELECT COUNT(*) FROM "BankLateInvoiceReceipts" WHERE "BalanceTransactionId" IS NOT NULL);
                DROP TABLE "LateReceiptCreditDowngradeGuard";

                DROP INDEX "IX_BankLateInvoiceReceipts_BalanceTransactionId";
                DROP INDEX "IX_BankLateInvoiceReceipts_ConsentDocumentId";
                ALTER TABLE "BankLateInvoiceReceipts" DROP COLUMN "BalanceTransactionId";
                ALTER TABLE "BankLateInvoiceReceipts" DROP COLUMN "ConsentDocumentVersion";
                ALTER TABLE "BankLateInvoiceReceipts" DROP COLUMN "ConsentDocumentId";
                DROP INDEX "IX_ClientBalanceTransactions_SellerCounterparty";
                ALTER TABLE "ClientBalanceTransactions" DROP COLUMN "SellerCompanyId";
                """);
        }
    }
}
