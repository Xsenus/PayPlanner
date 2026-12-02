using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PayPlanner.Api.Migrations
{
    /// <inheritdoc />
    public partial class ConfirmBankLateReceiptRefunds : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<string>(
                name: "CounterpartyAccountKey",
                table: "BankLateInvoiceReceipts",
                type: "TEXT",
                maxLength: 64,
                nullable: true);

            migrationBuilder.AddColumn<int>(
                name: "RefundBankOperationId",
                table: "BankLateInvoiceReceipts",
                type: "INTEGER",
                nullable: true);

            migrationBuilder.CreateIndex(
                name: "IX_BankLateInvoiceReceipts_RefundBankOperationId",
                table: "BankLateInvoiceReceipts",
                column: "RefundBankOperationId",
                unique: true);

            migrationBuilder.AddCheckConstraint(
                name: "CK_BankLateInvoiceReceipts_DebitRequiresRefund",
                table: "BankLateInvoiceReceipts",
                sql: "\"RefundBankOperationId\" IS NULL OR (\"RefundTaskId\" IS NOT NULL AND \"RefundBankOperationId\" <> \"MoneyOperationId\")");

            migrationBuilder.AddForeignKey(
                name: "FK_BankLateInvoiceReceipts_MoneyOperations_RefundBankOperationId",
                table: "BankLateInvoiceReceipts",
                column: "RefundBankOperationId",
                principalTable: "MoneyOperations",
                principalColumn: "Id",
                onDelete: ReferentialAction.Restrict);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            // Keep the table rebuild in the migration transaction so an older downgrade guard can roll back this step.
            migrationBuilder.Sql("""
                CREATE TEMP TABLE "BankLateReceiptRefundDowngradeGuard" ("Count" INTEGER NOT NULL CHECK ("Count" = 0));
                INSERT INTO "BankLateReceiptRefundDowngradeGuard" SELECT COUNT(*) FROM "BankLateInvoiceReceipts"
                    WHERE "RefundBankOperationId" IS NOT NULL OR "CounterpartyAccountKey" IS NOT NULL;
                DROP TABLE "BankLateReceiptRefundDowngradeGuard";

                CREATE TABLE "BankLateInvoiceReceipts_Previous" (
                    "MoneyOperationId" INTEGER NOT NULL CONSTRAINT "PK_BankLateInvoiceReceipts" PRIMARY KEY,
                    "InvoiceId" INTEGER NULL,
                    "RefundTaskId" INTEGER NULL,
                    CONSTRAINT "CK_BankLateInvoiceReceipts_RefundRequiresInvoice" CHECK ("RefundTaskId" IS NULL OR "InvoiceId" IS NOT NULL),
                    CONSTRAINT "FK_BankLateInvoiceReceipts_Invoices_InvoiceId"
                        FOREIGN KEY ("InvoiceId") REFERENCES "Invoices" ("Id") ON DELETE RESTRICT,
                    CONSTRAINT "FK_BankLateInvoiceReceipts_MoneyOperations_MoneyOperationId"
                        FOREIGN KEY ("MoneyOperationId") REFERENCES "MoneyOperations" ("Id") ON DELETE CASCADE,
                    CONSTRAINT "FK_BankLateInvoiceReceipts_TaskJournalItems_RefundTaskId"
                        FOREIGN KEY ("RefundTaskId") REFERENCES "TaskJournalItems" ("Id") ON DELETE RESTRICT
                );
                INSERT INTO "BankLateInvoiceReceipts_Previous" ("MoneyOperationId", "InvoiceId", "RefundTaskId")
                    SELECT "MoneyOperationId", "InvoiceId", "RefundTaskId" FROM "BankLateInvoiceReceipts";
                DROP TABLE "BankLateInvoiceReceipts";
                ALTER TABLE "BankLateInvoiceReceipts_Previous" RENAME TO "BankLateInvoiceReceipts";
                CREATE INDEX "IX_BankLateInvoiceReceipts_InvoiceId" ON "BankLateInvoiceReceipts" ("InvoiceId");
                CREATE UNIQUE INDEX "IX_BankLateInvoiceReceipts_RefundTaskId" ON "BankLateInvoiceReceipts" ("RefundTaskId");
                """);
        }
    }
}
