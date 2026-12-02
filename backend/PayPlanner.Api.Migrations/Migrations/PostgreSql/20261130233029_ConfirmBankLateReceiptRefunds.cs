using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PayPlanner.Api.Migrations.PostgreSql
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
                type: "character varying(64)",
                maxLength: 64,
                nullable: true);

            migrationBuilder.AddColumn<int>(
                name: "RefundBankOperationId",
                table: "BankLateInvoiceReceipts",
                type: "integer",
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
                name: "FK_BankLateInvoiceReceipts_MoneyOperations_RefundBankOperation~",
                table: "BankLateInvoiceReceipts",
                column: "RefundBankOperationId",
                principalTable: "MoneyOperations",
                principalColumn: "Id",
                onDelete: ReferentialAction.Restrict);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                LOCK TABLE "BankLateInvoiceReceipts" IN ACCESS EXCLUSIVE MODE;
                DO $$
                BEGIN
                    IF EXISTS (SELECT 1 FROM "BankLateInvoiceReceipts"
                        WHERE "RefundBankOperationId" IS NOT NULL OR "CounterpartyAccountKey" IS NOT NULL) THEN
                        RAISE EXCEPTION 'Bank refund confirmation history must be preserved' USING ERRCODE = '23514';
                    END IF;
                END;
                $$;
                """);

            migrationBuilder.DropForeignKey(
                name: "FK_BankLateInvoiceReceipts_MoneyOperations_RefundBankOperation~",
                table: "BankLateInvoiceReceipts");

            migrationBuilder.DropIndex(
                name: "IX_BankLateInvoiceReceipts_RefundBankOperationId",
                table: "BankLateInvoiceReceipts");

            migrationBuilder.DropCheckConstraint(
                name: "CK_BankLateInvoiceReceipts_DebitRequiresRefund",
                table: "BankLateInvoiceReceipts");

            migrationBuilder.DropColumn(
                name: "CounterpartyAccountKey",
                table: "BankLateInvoiceReceipts");

            migrationBuilder.DropColumn(
                name: "RefundBankOperationId",
                table: "BankLateInvoiceReceipts");
        }
    }
}
