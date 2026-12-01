using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PayPlanner.Api.Migrations.PostgreSql
{
    /// <inheritdoc />
    public partial class RecordTerminationScheduleReplacementPostgres : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "TerminationScheduleReplacements",
                columns: table => new
                {
                    ProcessId = table.Column<Guid>(type: "uuid", nullable: false),
                    InvoiceId = table.Column<int>(type: "integer", nullable: false),
                    RepresentativePaymentId = table.Column<int>(type: "integer", nullable: false),
                    ReplacementPaymentId = table.Column<int>(type: "integer", nullable: false),
                    ReconciliationVersionId = table.Column<Guid>(type: "uuid", nullable: false),
                    AmountMinor = table.Column<long>(type: "bigint", nullable: false),
                    DueDate = table.Column<DateOnly>(type: "date", nullable: false),
                    CreatedByUserId = table.Column<int>(type: "integer", nullable: false),
                    CreatedAtUtc = table.Column<DateTime>(type: "timestamp without time zone", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_TerminationScheduleReplacements", x => x.ProcessId);
                    table.CheckConstraint("CK_TerminationScheduleReplacements_Amounts", " \"AmountMinor\" > 0 AND \"CreatedByUserId\" > 0 AND \"ReplacementPaymentId\" <> \"RepresentativePaymentId\" ");
                    table.ForeignKey(
                        name: "FK_TerminationScheduleReplacements_ContractTerminationProcesse~",
                        column: x => x.ProcessId,
                        principalTable: "ContractTerminationProcesses",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_TerminationScheduleReplacements_ContractTerminationReconcil~",
                        column: x => x.ReconciliationVersionId,
                        principalTable: "ContractTerminationReconciliationVersions",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_TerminationScheduleReplacements_Invoices_InvoiceId",
                        column: x => x.InvoiceId,
                        principalTable: "Invoices",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_TerminationScheduleReplacements_Payments_ReplacementPayment~",
                        column: x => x.ReplacementPaymentId,
                        principalTable: "Payments",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_TerminationScheduleReplacements_Payments_RepresentativePaym~",
                        column: x => x.RepresentativePaymentId,
                        principalTable: "Payments",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateTable(
                name: "TerminationRetiredInstallments",
                columns: table => new
                {
                    PaymentId = table.Column<int>(type: "integer", nullable: false),
                    ProcessId = table.Column<Guid>(type: "uuid", nullable: false),
                    AmountMinor = table.Column<long>(type: "bigint", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_TerminationRetiredInstallments", x => x.PaymentId);
                    table.CheckConstraint("CK_TerminationRetiredInstallments_Amount", " \"AmountMinor\" > 0 ");
                    table.ForeignKey(
                        name: "FK_TerminationRetiredInstallments_Payments_PaymentId",
                        column: x => x.PaymentId,
                        principalTable: "Payments",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_TerminationRetiredInstallments_TerminationScheduleReplaceme~",
                        column: x => x.ProcessId,
                        principalTable: "TerminationScheduleReplacements",
                        principalColumn: "ProcessId",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateIndex(
                name: "IX_TerminationRetiredInstallments_ProcessId",
                table: "TerminationRetiredInstallments",
                column: "ProcessId");

            migrationBuilder.CreateIndex(
                name: "IX_TerminationScheduleReplacements_InvoiceId",
                table: "TerminationScheduleReplacements",
                column: "InvoiceId",
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_TerminationScheduleReplacements_ReconciliationVersionId",
                table: "TerminationScheduleReplacements",
                column: "ReconciliationVersionId");

            migrationBuilder.CreateIndex(
                name: "IX_TerminationScheduleReplacements_ReplacementPaymentId",
                table: "TerminationScheduleReplacements",
                column: "ReplacementPaymentId",
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_TerminationScheduleReplacements_RepresentativePaymentId",
                table: "TerminationScheduleReplacements",
                column: "RepresentativePaymentId");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                LOCK TABLE "TerminationScheduleReplacements", "TerminationRetiredInstallments" IN ACCESS EXCLUSIVE MODE;
                DO $guard$
                BEGIN
                    IF EXISTS (SELECT 1 FROM "TerminationScheduleReplacements") THEN
                        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Active or historical replacement schedules cannot lose their original payment links.';
                    END IF;
                END $guard$;
                """);
            migrationBuilder.DropTable(
                name: "TerminationRetiredInstallments");

            migrationBuilder.DropTable(
                name: "TerminationScheduleReplacements");
        }
    }
}
