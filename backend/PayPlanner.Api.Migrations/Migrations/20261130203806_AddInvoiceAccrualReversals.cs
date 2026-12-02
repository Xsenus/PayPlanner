using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PayPlanner.Api.Migrations
{
    /// <inheritdoc />
    public partial class AddInvoiceAccrualReversals : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "InvoiceAccrualReversals",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "TEXT", nullable: false),
                    InvoiceId = table.Column<int>(type: "INTEGER", nullable: false),
                    InvoicePaymentId = table.Column<int>(type: "INTEGER", nullable: false),
                    TerminationProcessId = table.Column<Guid>(type: "TEXT", nullable: false),
                    BasisDocumentId = table.Column<int>(type: "INTEGER", nullable: false),
                    BasisDocumentVersion = table.Column<int>(type: "INTEGER", nullable: false),
                    EffectiveDate = table.Column<DateTime>(type: "date", nullable: false),
                    Reason = table.Column<string>(type: "TEXT", maxLength: 1000, nullable: false),
                    ActorUserId = table.Column<int>(type: "INTEGER", nullable: false),
                    PostedAtUtc = table.Column<DateTime>(type: "TEXT", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_InvoiceAccrualReversals", x => x.Id);
                    table.CheckConstraint("CK_InvoiceAccrualReversals_Basis", " \"BasisDocumentVersion\" > 0 AND \"ActorUserId\" > 0 AND length(trim(\"Reason\")) BETWEEN 1 AND 1000 ");
                    table.ForeignKey(
                        name: "FK_InvoiceAccrualReversals_ClientCaseDocuments_BasisDocumentId",
                        column: x => x.BasisDocumentId,
                        principalTable: "ClientCaseDocuments",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_InvoiceAccrualReversals_ContractTerminationProcesses_TerminationProcessId",
                        column: x => x.TerminationProcessId,
                        principalTable: "ContractTerminationProcesses",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_InvoiceAccrualReversals_Invoices_InvoiceId",
                        column: x => x.InvoiceId,
                        principalTable: "Invoices",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_InvoiceAccrualReversals_Payments_InvoicePaymentId",
                        column: x => x.InvoicePaymentId,
                        principalTable: "Payments",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateTable(
                name: "InvoiceAccrualReversalLines",
                columns: table => new
                {
                    SourcePaymentId = table.Column<int>(type: "INTEGER", nullable: false),
                    ReversalId = table.Column<Guid>(type: "TEXT", nullable: false),
                    OriginalAccrualMinor = table.Column<long>(type: "INTEGER", nullable: false),
                    RecordedPaymentsMinor = table.Column<long>(type: "INTEGER", nullable: false),
                    AdjustmentMinor = table.Column<long>(type: "INTEGER", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_InvoiceAccrualReversalLines", x => x.SourcePaymentId);
                    table.CheckConstraint("CK_InvoiceAccrualReversalLines_Amounts", " \"OriginalAccrualMinor\" BETWEEN 1 AND 999999999999999999 AND \"RecordedPaymentsMinor\" BETWEEN 0 AND \"OriginalAccrualMinor\" - 1 AND \"AdjustmentMinor\" = \"RecordedPaymentsMinor\" - \"OriginalAccrualMinor\" ");
                    table.ForeignKey(
                        name: "FK_InvoiceAccrualReversalLines_InvoiceAccrualReversals_ReversalId",
                        column: x => x.ReversalId,
                        principalTable: "InvoiceAccrualReversals",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_InvoiceAccrualReversalLines_Payments_SourcePaymentId",
                        column: x => x.SourcePaymentId,
                        principalTable: "Payments",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateIndex(
                name: "IX_InvoiceAccrualReversalLines_ReversalId",
                table: "InvoiceAccrualReversalLines",
                column: "ReversalId");

            migrationBuilder.CreateIndex(
                name: "IX_InvoiceAccrualReversals_BasisDocumentId",
                table: "InvoiceAccrualReversals",
                column: "BasisDocumentId");

            migrationBuilder.CreateIndex(
                name: "IX_InvoiceAccrualReversals_InvoiceId",
                table: "InvoiceAccrualReversals",
                column: "InvoiceId",
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_InvoiceAccrualReversals_InvoicePaymentId",
                table: "InvoiceAccrualReversals",
                column: "InvoicePaymentId");

            migrationBuilder.CreateIndex(
                name: "IX_InvoiceAccrualReversals_TerminationProcessId",
                table: "InvoiceAccrualReversals",
                column: "TerminationProcessId");

            // SQLite stores existing invoice amounts as numeric values. The cents
            // bound keeps conversion to an integer precise even for REAL values.
            migrationBuilder.Sql("""
                CREATE TRIGGER "InvoiceAccrualReversals_RequireBasis"
                BEFORE INSERT ON "InvoiceAccrualReversals"
                WHEN NOT EXISTS (
                    SELECT 1
                    FROM "ContractTerminationProcesses" AS process
                    JOIN "ClientCaseDocuments" AS document ON document."Id" = process."ConfirmationDocumentId"
                    JOIN "Payments" AS invoice ON invoice."Id" = NEW."InvoicePaymentId"
                    WHERE process."Id" = NEW."TerminationProcessId"
                        AND process."CompletedAtUtc" IS NULL
                        AND date(process."TerminationDate") = date(NEW."EffectiveDate")
                        AND document."Id" = NEW."BasisDocumentId"
                        AND document."ClientCaseId" = process."ConfirmationCaseId"
                        AND document."Version" = NEW."BasisDocumentVersion"
                        AND process."ConfirmationDocumentVersion" = NEW."BasisDocumentVersion"
                        AND invoice."DocumentKind" = 'Invoice' AND invoice."InvoiceId" = NEW."InvoiceId"
                        AND invoice."Status" NOT IN ('Cancelled', 'Completed')
                        AND coalesce(invoice."InvoiceWorkflowStatus", '') <> 'Cancelled'
                        AND (invoice."ContractId" = process."ContractId" OR EXISTS (
                            SELECT 1 FROM "ContractInvoices" AS link
                            WHERE link."InvoiceId" = invoice."Id" AND link."ContractId" = process."ContractId"
                        ))
                )
                BEGIN SELECT RAISE(ABORT, 'An accrual reversal requires the reviewed contract and confirmation version'); END;

                CREATE TRIGGER "InvoiceAccrualReversalLines_RequireSource"
                BEFORE INSERT ON "InvoiceAccrualReversalLines"
                WHEN NOT EXISTS (
                    SELECT 1
                    FROM "InvoiceAccrualReversals" AS posting
                    JOIN "Payments" AS invoice ON invoice."Id" = posting."InvoicePaymentId"
                    JOIN "Payments" AS source ON source."Id" = NEW."SourcePaymentId"
                    WHERE posting."Id" = NEW."ReversalId"
                        AND source."InvoiceId" = posting."InvoiceId" AND source."Type" = invoice."Type"
                        AND (source."ClientId" IS NULL OR source."ClientId" = invoice."ClientId")
                        AND (source."LegalEntityId" IS NULL OR source."LegalEntityId" = invoice."LegalEntityId")
                        AND (source."SellerCompanyId" IS NULL OR source."SellerCompanyId" = invoice."SellerCompanyId")
                        AND (source."SellerBranchId" IS NULL OR source."SellerBranchId" = invoice."SellerBranchId")
                        AND source."Status" NOT IN ('Cancelled', 'Completed') AND NOT source."IsPaid"
                        AND NEW."OriginalAccrualMinor" <= 2251799813685247
                        AND CAST(round(source."Amount" * 100) AS INTEGER) = NEW."OriginalAccrualMinor"
                        AND (
                            (source."Id" = invoice."Id" AND source."PaidAmount" >= 0
                                AND CAST(round(source."PaidAmount" * 100) AS INTEGER) <= NEW."RecordedPaymentsMinor"
                                AND NOT EXISTS (
                                    SELECT 1 FROM "Payments" AS installment
                                    WHERE installment."InvoiceId" = posting."InvoiceId"
                                        AND instr(coalesce(installment."SystemNotes", ''), '[pp:installment-payment]') > 0
                                ))
                            OR (source."Id" <> invoice."Id" AND source."DocumentKind" = 'Payment'
                                AND instr(coalesce(source."SystemNotes", ''), '[pp:installment-payment]') > 0
                                AND CAST(round(source."PaidAmount" * 100) AS INTEGER) = NEW."RecordedPaymentsMinor")
                        )
                )
                BEGIN SELECT RAISE(ABORT, 'An accrual reversal line requires the original unpaid accrual'); END;

                CREATE TRIGGER "InvoiceAccrualReversals_BlockUpdate" BEFORE UPDATE ON "InvoiceAccrualReversals"
                BEGIN SELECT RAISE(ABORT, 'Posted accrual reversal history is immutable'); END;
                CREATE TRIGGER "InvoiceAccrualReversals_BlockDelete" BEFORE DELETE ON "InvoiceAccrualReversals"
                BEGIN SELECT RAISE(ABORT, 'Posted accrual reversal history is immutable'); END;
                CREATE TRIGGER "InvoiceAccrualReversalLines_BlockUpdate" BEFORE UPDATE ON "InvoiceAccrualReversalLines"
                BEGIN SELECT RAISE(ABORT, 'Posted accrual reversal history is immutable'); END;
                CREATE TRIGGER "InvoiceAccrualReversalLines_BlockDelete" BEFORE DELETE ON "InvoiceAccrualReversalLines"
                BEGIN SELECT RAISE(ABORT, 'Posted accrual reversal history is immutable'); END;
                """);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                CREATE TEMP TABLE "__InvoiceAccrualReversalDownGuard" ("Blocked" INTEGER NOT NULL CHECK ("Blocked" = 0));
                INSERT INTO "__InvoiceAccrualReversalDownGuard" ("Blocked")
                SELECT 1 WHERE EXISTS (SELECT 1 FROM "InvoiceAccrualReversals");
                DROP TABLE "__InvoiceAccrualReversalDownGuard";
                """);
            migrationBuilder.DropTable(
                name: "InvoiceAccrualReversalLines");

            migrationBuilder.DropTable(
                name: "InvoiceAccrualReversals");
        }
    }
}
