using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PayPlanner.Api.Migrations
{
    /// <inheritdoc />
    public partial class RecordContractTerminationBalanceCredit : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("PRAGMA foreign_keys = OFF;", suppressTransaction: true);
            RebuildClientBalanceTransactions(migrationBuilder, allowTerminationCredit: true);

            migrationBuilder.CreateTable(
                name: "ContractTerminationBalanceCredits",
                columns: table => new
                {
                    ProcessId = table.Column<Guid>(type: "TEXT", nullable: false),
                    ReconciliationVersionId = table.Column<Guid>(type: "TEXT", nullable: false),
                    SignatureExceptionId = table.Column<Guid>(type: "TEXT", nullable: true),
                    ClosingDocumentId = table.Column<int>(type: "INTEGER", nullable: false),
                    ClosingDocumentVersion = table.Column<int>(type: "INTEGER", nullable: false),
                    ConsentDocumentId = table.Column<int>(type: "INTEGER", nullable: false),
                    ConsentDocumentVersion = table.Column<int>(type: "INTEGER", nullable: false),
                    CompanyId = table.Column<int>(type: "INTEGER", nullable: false),
                    AssigneeId = table.Column<int>(type: "INTEGER", nullable: false),
                    AmountMinor = table.Column<long>(type: "INTEGER", nullable: false),
                    BalanceTransactionId = table.Column<int>(type: "INTEGER", nullable: true),
                    FollowUpTaskId = table.Column<int>(type: "INTEGER", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_ContractTerminationBalanceCredits", x => x.ProcessId);
                    table.CheckConstraint("CK_ContractTerminationBalanceCredits_Proof", "\"AmountMinor\" > 0 AND \"ClosingDocumentVersion\" > 0 AND \"ConsentDocumentVersion\" > 0\nAND ((\"BalanceTransactionId\" IS NULL AND \"FollowUpTaskId\" IS NULL)\n    OR (\"BalanceTransactionId\" IS NOT NULL AND \"FollowUpTaskId\" IS NOT NULL))");
                    table.ForeignKey(
                        name: "FK_ContractTerminationBalanceCredits_ClientBalanceTransactions_BalanceTransactionId",
                        column: x => x.BalanceTransactionId,
                        principalTable: "ClientBalanceTransactions",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_ContractTerminationBalanceCredits_ClientCaseDocuments_ClosingDocumentId",
                        column: x => x.ClosingDocumentId,
                        principalTable: "ClientCaseDocuments",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_ContractTerminationBalanceCredits_ClientCaseDocuments_ConsentDocumentId",
                        column: x => x.ConsentDocumentId,
                        principalTable: "ClientCaseDocuments",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_ContractTerminationBalanceCredits_ContractTerminationProcesses_ProcessId",
                        column: x => x.ProcessId,
                        principalTable: "ContractTerminationProcesses",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_ContractTerminationBalanceCredits_ContractTerminationReconciliationVersions_ReconciliationVersionId",
                        column: x => x.ReconciliationVersionId,
                        principalTable: "ContractTerminationReconciliationVersions",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_ContractTerminationBalanceCredits_LegalEntities_CompanyId",
                        column: x => x.CompanyId,
                        principalTable: "LegalEntities",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_ContractTerminationBalanceCredits_TaskJournalItems_FollowUpTaskId",
                        column: x => x.FollowUpTaskId,
                        principalTable: "TaskJournalItems",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_ContractTerminationBalanceCredits_Users_AssigneeId",
                        column: x => x.AssigneeId,
                        principalTable: "Users",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateIndex(
                name: "IX_ContractTerminationBalanceCredits_AssigneeId",
                table: "ContractTerminationBalanceCredits",
                column: "AssigneeId");

            migrationBuilder.CreateIndex(
                name: "IX_ContractTerminationBalanceCredits_BalanceTransactionId",
                table: "ContractTerminationBalanceCredits",
                column: "BalanceTransactionId",
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_ContractTerminationBalanceCredits_ClosingDocumentId",
                table: "ContractTerminationBalanceCredits",
                column: "ClosingDocumentId");

            migrationBuilder.CreateIndex(
                name: "IX_ContractTerminationBalanceCredits_CompanyId",
                table: "ContractTerminationBalanceCredits",
                column: "CompanyId");

            migrationBuilder.CreateIndex(
                name: "IX_ContractTerminationBalanceCredits_ConsentDocumentId",
                table: "ContractTerminationBalanceCredits",
                column: "ConsentDocumentId");

            migrationBuilder.CreateIndex(
                name: "IX_ContractTerminationBalanceCredits_FollowUpTaskId",
                table: "ContractTerminationBalanceCredits",
                column: "FollowUpTaskId",
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_ContractTerminationBalanceCredits_ReconciliationVersionId",
                table: "ContractTerminationBalanceCredits",
                column: "ReconciliationVersionId");
            migrationBuilder.Sql("PRAGMA foreign_keys = ON;", suppressTransaction: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                CREATE TEMP TABLE "TerminationBalanceCreditRollbackGuard" ("Count" INTEGER NOT NULL CHECK ("Count" = 0));
                INSERT INTO "TerminationBalanceCreditRollbackGuard"
                SELECT (SELECT COUNT(*) FROM "ContractTerminationBalanceCredits")
                    + (SELECT COUNT(*) FROM "ClientBalanceTransactions" WHERE "Type" = 'TerminationCredit');
                DROP TABLE "TerminationBalanceCreditRollbackGuard";
                """);
            migrationBuilder.Sql("PRAGMA foreign_keys = OFF;", suppressTransaction: true);
            migrationBuilder.DropTable(name: "ContractTerminationBalanceCredits");
            RebuildClientBalanceTransactions(migrationBuilder, allowTerminationCredit: false);
            migrationBuilder.Sql("PRAGMA foreign_keys = ON;", suppressTransaction: true);
        }

        private static void RebuildClientBalanceTransactions(MigrationBuilder migrationBuilder, bool allowTerminationCredit)
        {
            // Keep the inline constraints so the original downgrade can remove SellerCompanyId.
            var creditTypes = allowTerminationCredit ? "'LateReceiptCredit', 'TerminationCredit'" : "'LateReceiptCredit'";
            migrationBuilder.Sql($$"""
                CREATE TABLE "RestoreClientBalanceTransactions" (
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
                            CHECK (("Type" NOT IN ({{creditTypes}}) OR ("SellerCompanyId" IS NOT NULL AND "Direction" = 'Credit'))
                                AND ("SellerCompanyId" IS NULL OR "Type" IN ({{creditTypes}}, 'CreditApplied'))),
                    CONSTRAINT "CK_ClientBalanceTransactions_Owner"
                        CHECK (("ClientId" IS NOT NULL AND "LegalEntityId" IS NULL) OR ("ClientId" IS NULL AND "LegalEntityId" IS NOT NULL)),
                    CONSTRAINT "FK_ClientBalanceTransactions_Clients_ClientId" FOREIGN KEY ("ClientId") REFERENCES "Clients" ("Id") ON DELETE CASCADE,
                    CONSTRAINT "FK_ClientBalanceTransactions_Invoices_InvoiceId" FOREIGN KEY ("InvoiceId") REFERENCES "Invoices" ("Id") ON DELETE SET NULL,
                    CONSTRAINT "FK_ClientBalanceTransactions_LegalEntities_LegalEntityId" FOREIGN KEY ("LegalEntityId") REFERENCES "LegalEntities" ("Id") ON DELETE CASCADE,
                    CONSTRAINT "FK_ClientBalanceTransactions_Payments_PaymentId" FOREIGN KEY ("PaymentId") REFERENCES "Payments" ("Id") ON DELETE SET NULL
                );
                INSERT INTO "RestoreClientBalanceTransactions"
                    ("Id", "Amount", "ClientId", "CreatedAt", "CreatedByUserId", "CreatedByUserName", "Description",
                     "Direction", "ExternalKey", "InvoiceId", "LegalEntityId", "PaymentId", "Type", "SellerCompanyId")
                SELECT "Id", "Amount", "ClientId", "CreatedAt", "CreatedByUserId", "CreatedByUserName", "Description",
                       "Direction", "ExternalKey", "InvoiceId", "LegalEntityId", "PaymentId", "Type", "SellerCompanyId"
                FROM "ClientBalanceTransactions";
                INSERT INTO sqlite_sequence ("name", "seq")
                    SELECT 'RestoreClientBalanceTransactions', "seq" FROM sqlite_sequence
                    WHERE "name" = 'ClientBalanceTransactions'
                        AND NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE "name" = 'RestoreClientBalanceTransactions');
                UPDATE sqlite_sequence
                    SET "seq" = MAX("seq", COALESCE((SELECT "seq" FROM sqlite_sequence WHERE "name" = 'ClientBalanceTransactions'), 0))
                    WHERE "name" = 'RestoreClientBalanceTransactions';
                DROP TABLE "ClientBalanceTransactions";
                ALTER TABLE "RestoreClientBalanceTransactions" RENAME TO "ClientBalanceTransactions";
                CREATE INDEX "IX_ClientBalanceTransactions_ClientId_CreatedAt" ON "ClientBalanceTransactions" ("ClientId", "CreatedAt");
                CREATE UNIQUE INDEX "IX_ClientBalanceTransactions_ExternalKey" ON "ClientBalanceTransactions" ("ExternalKey");
                CREATE INDEX "IX_ClientBalanceTransactions_InvoiceId" ON "ClientBalanceTransactions" ("InvoiceId");
                CREATE INDEX "IX_ClientBalanceTransactions_LegalEntityId_CreatedAt" ON "ClientBalanceTransactions" ("LegalEntityId", "CreatedAt");
                CREATE INDEX "IX_ClientBalanceTransactions_PaymentId" ON "ClientBalanceTransactions" ("PaymentId");
                CREATE INDEX "IX_ClientBalanceTransactions_SellerCounterparty" ON "ClientBalanceTransactions" ("SellerCompanyId", "ClientId", "LegalEntityId");
                """);
        }
    }
}
