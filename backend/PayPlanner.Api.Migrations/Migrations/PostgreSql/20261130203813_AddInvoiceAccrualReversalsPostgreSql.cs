using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PayPlanner.Api.Migrations.PostgreSql
{
    /// <inheritdoc />
    public partial class AddInvoiceAccrualReversalsPostgreSql : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "InvoiceAccrualReversals",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    InvoiceId = table.Column<int>(type: "integer", nullable: false),
                    InvoicePaymentId = table.Column<int>(type: "integer", nullable: false),
                    TerminationProcessId = table.Column<Guid>(type: "uuid", nullable: false),
                    BasisDocumentId = table.Column<int>(type: "integer", nullable: false),
                    BasisDocumentVersion = table.Column<int>(type: "integer", nullable: false),
                    EffectiveDate = table.Column<DateTime>(type: "date", nullable: false),
                    Reason = table.Column<string>(type: "character varying(1000)", maxLength: 1000, nullable: false),
                    ActorUserId = table.Column<int>(type: "integer", nullable: false),
                    PostedAtUtc = table.Column<DateTime>(type: "timestamp without time zone", nullable: false)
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
                        name: "FK_InvoiceAccrualReversals_ContractTerminationProcesses_Termin~",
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
                    SourcePaymentId = table.Column<int>(type: "integer", nullable: false),
                    ReversalId = table.Column<Guid>(type: "uuid", nullable: false),
                    OriginalAccrualMinor = table.Column<long>(type: "bigint", nullable: false),
                    RecordedPaymentsMinor = table.Column<long>(type: "bigint", nullable: false),
                    AdjustmentMinor = table.Column<long>(type: "bigint", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_InvoiceAccrualReversalLines", x => x.SourcePaymentId);
                    table.CheckConstraint("CK_InvoiceAccrualReversalLines_Amounts", " \"OriginalAccrualMinor\" BETWEEN 1 AND 999999999999999999 AND \"RecordedPaymentsMinor\" BETWEEN 0 AND \"OriginalAccrualMinor\" - 1 AND \"AdjustmentMinor\" = \"RecordedPaymentsMinor\" - \"OriginalAccrualMinor\" ");
                    table.ForeignKey(
                        name: "FK_InvoiceAccrualReversalLines_InvoiceAccrualReversals_Reversa~",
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

            migrationBuilder.Sql("""
                CREATE FUNCTION "RequireInvoiceAccrualReversalBasis"() RETURNS trigger LANGUAGE plpgsql AS $$
                BEGIN
                    IF NOT EXISTS (
                        SELECT 1
                        FROM "ContractTerminationProcesses" AS process
                        JOIN "ClientCaseDocuments" AS document ON document."Id" = process."ConfirmationDocumentId"
                        JOIN "Payments" AS invoice ON invoice."Id" = NEW."InvoicePaymentId"
                        WHERE process."Id" = NEW."TerminationProcessId"
                            AND process."CompletedAtUtc" IS NULL AND process."TerminationDate" = NEW."EffectiveDate"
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
                    ) THEN
                        RAISE EXCEPTION 'An accrual reversal requires the reviewed contract and confirmation version' USING ERRCODE = '23514';
                    END IF;
                    RETURN NEW;
                END;
                $$;
                CREATE TRIGGER "InvoiceAccrualReversals_RequireBasis" BEFORE INSERT ON "InvoiceAccrualReversals"
                FOR EACH ROW EXECUTE FUNCTION "RequireInvoiceAccrualReversalBasis"();

                CREATE FUNCTION "RequireInvoiceAccrualReversalSource"() RETURNS trigger LANGUAGE plpgsql AS $$
                BEGIN
                    IF NOT EXISTS (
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
                            AND source."Amount" * 100 = NEW."OriginalAccrualMinor"
                            AND (
                                (source."Id" = invoice."Id" AND source."PaidAmount" >= 0
                                    AND source."PaidAmount" * 100 <= NEW."RecordedPaymentsMinor"
                                    AND NOT EXISTS (
                                        SELECT 1 FROM "Payments" AS installment
                                        WHERE installment."InvoiceId" = posting."InvoiceId"
                                            AND position('[pp:installment-payment]' IN coalesce(installment."SystemNotes", '')) > 0
                                    ))
                                OR (source."Id" <> invoice."Id" AND source."DocumentKind" = 'Payment'
                                    AND position('[pp:installment-payment]' IN coalesce(source."SystemNotes", '')) > 0
                                    AND source."PaidAmount" * 100 = NEW."RecordedPaymentsMinor")
                            )
                    ) THEN
                        RAISE EXCEPTION 'An accrual reversal line requires the original unpaid accrual' USING ERRCODE = '23514';
                    END IF;
                    RETURN NEW;
                END;
                $$;
                CREATE TRIGGER "InvoiceAccrualReversalLines_RequireSource" BEFORE INSERT ON "InvoiceAccrualReversalLines"
                FOR EACH ROW EXECUTE FUNCTION "RequireInvoiceAccrualReversalSource"();

                CREATE FUNCTION "BlockPostedInvoiceAccrualReversalChanges"() RETURNS trigger LANGUAGE plpgsql AS $$
                BEGIN
                    RAISE EXCEPTION 'Posted accrual reversal history is immutable' USING ERRCODE = '23514';
                END;
                $$;
                CREATE TRIGGER "InvoiceAccrualReversals_BlockChanges" BEFORE UPDATE OR DELETE ON "InvoiceAccrualReversals"
                FOR EACH ROW EXECUTE FUNCTION "BlockPostedInvoiceAccrualReversalChanges"();
                CREATE TRIGGER "InvoiceAccrualReversalLines_BlockChanges" BEFORE UPDATE OR DELETE ON "InvoiceAccrualReversalLines"
                FOR EACH ROW EXECUTE FUNCTION "BlockPostedInvoiceAccrualReversalChanges"();
                """);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                DO $$ BEGIN
                    IF EXISTS (SELECT 1 FROM "InvoiceAccrualReversals") THEN
                        RAISE EXCEPTION 'Posted accrual reversal history requires its schema' USING ERRCODE = '23514';
                    END IF;
                END $$;
                """);
            migrationBuilder.DropTable(
                name: "InvoiceAccrualReversalLines");

            migrationBuilder.DropTable(
                name: "InvoiceAccrualReversals");

            migrationBuilder.Sql("""
                DROP FUNCTION "BlockPostedInvoiceAccrualReversalChanges"();
                DROP FUNCTION "RequireInvoiceAccrualReversalSource"();
                DROP FUNCTION "RequireInvoiceAccrualReversalBasis"();
                """);
        }
    }
}
