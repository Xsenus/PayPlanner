using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PayPlanner.Api.Migrations
{
    /// <inheritdoc />
    public partial class RecordTerminationRemainderInvoice : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "TerminationRemainderInvoices",
                columns: table => new
                {
                    InvoiceId = table.Column<int>(type: "INTEGER", nullable: false),
                    PaymentId = table.Column<int>(type: "INTEGER", nullable: false),
                    ProcessId = table.Column<Guid>(type: "TEXT", nullable: false),
                    BasisActId = table.Column<int>(type: "INTEGER", nullable: false),
                    ReconciliationVersionId = table.Column<Guid>(type: "TEXT", nullable: false),
                    AmountMinor = table.Column<long>(type: "INTEGER", nullable: false),
                    BasisAmountMinor = table.Column<long>(type: "INTEGER", nullable: false),
                    CreatedByUserId = table.Column<int>(type: "INTEGER", nullable: false),
                    CreatedAtUtc = table.Column<DateTime>(type: "TEXT", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_TerminationRemainderInvoices", x => x.InvoiceId);
                    table.CheckConstraint("CK_TerminationRemainderInvoices_Amounts", " \"AmountMinor\" BETWEEN 1 AND \"BasisAmountMinor\" AND \"CreatedByUserId\" > 0 ");
                    table.ForeignKey(
                        name: "FK_TerminationRemainderInvoices_Acts_BasisActId",
                        column: x => x.BasisActId,
                        principalTable: "Acts",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_TerminationRemainderInvoices_ContractTerminationProcesses_ProcessId",
                        column: x => x.ProcessId,
                        principalTable: "ContractTerminationProcesses",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_TerminationRemainderInvoices_ContractTerminationReconciliationVersions_ReconciliationVersionId",
                        column: x => x.ReconciliationVersionId,
                        principalTable: "ContractTerminationReconciliationVersions",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_TerminationRemainderInvoices_Invoices_InvoiceId",
                        column: x => x.InvoiceId,
                        principalTable: "Invoices",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_TerminationRemainderInvoices_Payments_PaymentId",
                        column: x => x.PaymentId,
                        principalTable: "Payments",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateIndex(
                name: "IX_TerminationRemainderInvoices_BasisActId",
                table: "TerminationRemainderInvoices",
                column: "BasisActId",
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_TerminationRemainderInvoices_PaymentId",
                table: "TerminationRemainderInvoices",
                column: "PaymentId",
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_TerminationRemainderInvoices_ProcessId",
                table: "TerminationRemainderInvoices",
                column: "ProcessId",
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_TerminationRemainderInvoices_ReconciliationVersionId",
                table: "TerminationRemainderInvoices",
                column: "ReconciliationVersionId");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                CREATE TEMP TABLE "TerminationRemainderInvoiceGuard" ("Count" INTEGER NOT NULL CHECK ("Count" = 0));
                INSERT INTO "TerminationRemainderInvoiceGuard" SELECT COUNT(*) FROM "TerminationRemainderInvoices";
                DROP TABLE "TerminationRemainderInvoiceGuard";
                """);
            migrationBuilder.DropTable(
                name: "TerminationRemainderInvoices");
        }
    }
}
