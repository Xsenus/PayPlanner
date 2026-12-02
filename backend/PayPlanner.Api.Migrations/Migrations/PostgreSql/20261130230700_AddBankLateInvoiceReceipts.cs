using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PayPlanner.Api.Migrations.PostgreSql
{
    /// <inheritdoc />
    public partial class AddBankLateInvoiceReceipts : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "BankLateInvoiceReceipts",
                columns: table => new
                {
                    MoneyOperationId = table.Column<int>(type: "integer", nullable: false),
                    InvoiceId = table.Column<int>(type: "integer", nullable: true),
                    RefundTaskId = table.Column<int>(type: "integer", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_BankLateInvoiceReceipts", x => x.MoneyOperationId);
                    table.CheckConstraint("CK_BankLateInvoiceReceipts_RefundRequiresInvoice", "\"RefundTaskId\" IS NULL OR \"InvoiceId\" IS NOT NULL");
                    table.ForeignKey(
                        name: "FK_BankLateInvoiceReceipts_Invoices_InvoiceId",
                        column: x => x.InvoiceId,
                        principalTable: "Invoices",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_BankLateInvoiceReceipts_MoneyOperations_MoneyOperationId",
                        column: x => x.MoneyOperationId,
                        principalTable: "MoneyOperations",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                    table.ForeignKey(
                        name: "FK_BankLateInvoiceReceipts_TaskJournalItems_RefundTaskId",
                        column: x => x.RefundTaskId,
                        principalTable: "TaskJournalItems",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateIndex(
                name: "IX_BankLateInvoiceReceipts_InvoiceId",
                table: "BankLateInvoiceReceipts",
                column: "InvoiceId");

            migrationBuilder.CreateIndex(
                name: "IX_BankLateInvoiceReceipts_RefundTaskId",
                table: "BankLateInvoiceReceipts",
                column: "RefundTaskId",
                unique: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                LOCK TABLE "BankLateInvoiceReceipts" IN ACCESS EXCLUSIVE MODE;
                DO $$
                BEGIN
                    IF EXISTS (SELECT 1 FROM "BankLateInvoiceReceipts") THEN
                        RAISE EXCEPTION 'Bank late receipt review history must be preserved' USING ERRCODE = '23514';
                    END IF;
                END;
                $$;
                """);
            migrationBuilder.DropTable(
                name: "BankLateInvoiceReceipts");
        }
    }
}
