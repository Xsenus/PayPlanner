using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PayPlanner.Api.Migrations.PostgreSql
{
    /// <inheritdoc />
    public partial class RecordTerminationRemainderInvoicePostgres : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "TerminationRemainderInvoices",
                columns: table => new
                {
                    InvoiceId = table.Column<int>(type: "integer", nullable: false),
                    PaymentId = table.Column<int>(type: "integer", nullable: false),
                    ProcessId = table.Column<Guid>(type: "uuid", nullable: false),
                    BasisActId = table.Column<int>(type: "integer", nullable: false),
                    ReconciliationVersionId = table.Column<Guid>(type: "uuid", nullable: false),
                    AmountMinor = table.Column<long>(type: "bigint", nullable: false),
                    BasisAmountMinor = table.Column<long>(type: "bigint", nullable: false),
                    CreatedByUserId = table.Column<int>(type: "integer", nullable: false),
                    CreatedAtUtc = table.Column<DateTime>(type: "timestamp without time zone", nullable: false)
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
                        name: "FK_TerminationRemainderInvoices_ContractTerminationProcesses_P~",
                        column: x => x.ProcessId,
                        principalTable: "ContractTerminationProcesses",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_TerminationRemainderInvoices_ContractTerminationReconciliat~",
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
                LOCK TABLE "TerminationRemainderInvoices" IN ACCESS EXCLUSIVE MODE;
                DO $guard$
                BEGIN
                    IF EXISTS (SELECT 1 FROM "TerminationRemainderInvoices") THEN
                        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Issued termination remainder invoices cannot lose their accounting basis.';
                    END IF;
                END $guard$;
                """);
            migrationBuilder.DropTable(
                name: "TerminationRemainderInvoices");
        }
    }
}
