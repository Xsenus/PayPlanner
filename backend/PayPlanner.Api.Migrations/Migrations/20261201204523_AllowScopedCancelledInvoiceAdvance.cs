using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PayPlanner.Api.Migrations
{
    /// <inheritdoc />
    public partial class AllowScopedCancelledInvoiceAdvance : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            RebuildLedger(migrationBuilder, allowScopedCancellation: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                CREATE TEMP TABLE "ScopedCancellationRollbackGuard" ("Count" INTEGER NOT NULL CHECK ("Count" = 0));
                INSERT INTO "ScopedCancellationRollbackGuard" SELECT COUNT(*) FROM "ClientBalanceTransactions"
                    WHERE "Type" = 'AdvanceFromCancelledInvoice' AND "SellerCompanyId" IS NOT NULL;
                DROP TABLE "ScopedCancellationRollbackGuard";
                """);
            RebuildLedger(migrationBuilder, allowScopedCancellation: false);
        }

        private static void RebuildLedger(MigrationBuilder migrationBuilder, bool allowScopedCancellation)
        {
            // Keep invoice/bank/termination references and the last allocated journal ID.
            var advanceCheck = allowScopedCancellation ? """ OR ("Type" = 'AdvanceFromCancelledInvoice' AND "Direction" = 'Credit')""" : "";
            migrationBuilder.Sql("PRAGMA foreign_keys = OFF;", suppressTransaction: true);
            migrationBuilder.Sql($$"""
                CREATE TABLE "RebuildScopedCancellationLedger" (
                    "Id" INTEGER NOT NULL CONSTRAINT "PK_ClientBalanceTransactions" PRIMARY KEY AUTOINCREMENT,
                    "Amount" decimal(18,2) NOT NULL,
                    "ClientId" INTEGER NULL,
                    "CreatedAt" TEXT NOT NULL,
                    "CreatedByUserId" INTEGER NULL,
                    "CreatedByUserName" TEXT NULL,
                    "Description" TEXT NOT NULL,
                    "Direction" TEXT NOT NULL,
                    "ExternalKey" TEXT NULL,
                    "InvoiceId" INTEGER NULL,
                    "LegalEntityId" INTEGER NULL,
                    "PaymentId" INTEGER NULL,
                    "Type" TEXT NOT NULL,
                    "SellerCompanyId" INTEGER NULL
                        CONSTRAINT "FK_ClientBalanceTransactions_LegalEntities_SellerCompanyId" REFERENCES "LegalEntities" ("Id") ON DELETE RESTRICT
                        CONSTRAINT "CK_ClientBalanceTransactions_LateReceiptCompany"
                            CHECK (("Type" NOT IN ('LateReceiptCredit', 'TerminationCredit') OR ("SellerCompanyId" IS NOT NULL AND "Direction" = 'Credit'))
                                AND ("SellerCompanyId" IS NULL OR "Type" IN ('LateReceiptCredit', 'TerminationCredit', 'CreditApplied'){{advanceCheck}})),
                    CONSTRAINT "CK_ClientBalanceTransactions_Owner"
                        CHECK (("ClientId" IS NOT NULL AND "LegalEntityId" IS NULL) OR ("ClientId" IS NULL AND "LegalEntityId" IS NOT NULL)),
                    CONSTRAINT "FK_ClientBalanceTransactions_Clients_ClientId" FOREIGN KEY ("ClientId") REFERENCES "Clients" ("Id") ON DELETE CASCADE,
                    CONSTRAINT "FK_ClientBalanceTransactions_Invoices_InvoiceId" FOREIGN KEY ("InvoiceId") REFERENCES "Invoices" ("Id") ON DELETE SET NULL,
                    CONSTRAINT "FK_ClientBalanceTransactions_LegalEntities_LegalEntityId" FOREIGN KEY ("LegalEntityId") REFERENCES "LegalEntities" ("Id") ON DELETE CASCADE,
                    CONSTRAINT "FK_ClientBalanceTransactions_Payments_PaymentId" FOREIGN KEY ("PaymentId") REFERENCES "Payments" ("Id") ON DELETE SET NULL
                );
                INSERT INTO "RebuildScopedCancellationLedger"
                    ("Id", "Amount", "ClientId", "CreatedAt", "CreatedByUserId", "CreatedByUserName", "Description",
                     "Direction", "ExternalKey", "InvoiceId", "LegalEntityId", "PaymentId", "Type", "SellerCompanyId")
                SELECT "Id", "Amount", "ClientId", "CreatedAt", "CreatedByUserId", "CreatedByUserName", "Description",
                       "Direction", "ExternalKey", "InvoiceId", "LegalEntityId", "PaymentId", "Type", "SellerCompanyId"
                FROM "ClientBalanceTransactions";
                INSERT INTO sqlite_sequence ("name", "seq")
                    SELECT 'RebuildScopedCancellationLedger', "seq" FROM sqlite_sequence
                    WHERE "name" = 'ClientBalanceTransactions'
                        AND NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE "name" = 'RebuildScopedCancellationLedger');
                UPDATE sqlite_sequence
                    SET "seq" = MAX("seq", COALESCE((SELECT "seq" FROM sqlite_sequence WHERE "name" = 'ClientBalanceTransactions'), 0))
                    WHERE "name" = 'RebuildScopedCancellationLedger';
                DROP TABLE "ClientBalanceTransactions";
                ALTER TABLE "RebuildScopedCancellationLedger" RENAME TO "ClientBalanceTransactions";
                CREATE INDEX "IX_ClientBalanceTransactions_ClientId_CreatedAt" ON "ClientBalanceTransactions" ("ClientId", "CreatedAt");
                CREATE UNIQUE INDEX "IX_ClientBalanceTransactions_ExternalKey" ON "ClientBalanceTransactions" ("ExternalKey");
                CREATE INDEX "IX_ClientBalanceTransactions_InvoiceId" ON "ClientBalanceTransactions" ("InvoiceId");
                CREATE INDEX "IX_ClientBalanceTransactions_LegalEntityId_CreatedAt" ON "ClientBalanceTransactions" ("LegalEntityId", "CreatedAt");
                CREATE INDEX "IX_ClientBalanceTransactions_PaymentId" ON "ClientBalanceTransactions" ("PaymentId");
                CREATE INDEX "IX_ClientBalanceTransactions_SellerCounterparty" ON "ClientBalanceTransactions" ("SellerCompanyId", "ClientId", "LegalEntityId");
                """);
            migrationBuilder.Sql("PRAGMA foreign_keys = ON;", suppressTransaction: true);
        }
    }
}
