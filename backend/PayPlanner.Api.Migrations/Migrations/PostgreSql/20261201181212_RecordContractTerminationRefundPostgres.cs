using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PayPlanner.Api.Migrations.PostgreSql
{
    /// <inheritdoc />
    public partial class RecordContractTerminationRefundPostgres : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "ContractTerminationRefunds",
                columns: table => new
                {
                    ProcessId = table.Column<Guid>(type: "uuid", nullable: false),
                    ReconciliationVersionId = table.Column<Guid>(type: "uuid", nullable: false),
                    SignatureExceptionId = table.Column<Guid>(type: "uuid", nullable: true),
                    ClosingDocumentId = table.Column<int>(type: "integer", nullable: false),
                    ClosingDocumentVersion = table.Column<int>(type: "integer", nullable: false),
                    DetailsDocumentId = table.Column<int>(type: "integer", nullable: false),
                    DetailsDocumentVersion = table.Column<int>(type: "integer", nullable: false),
                    CompanyId = table.Column<int>(type: "integer", nullable: false),
                    MoneyAccountId = table.Column<int>(type: "integer", nullable: false),
                    RecipientAccountKey = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: false),
                    RecipientAccountTail = table.Column<string>(type: "character varying(4)", maxLength: 4, nullable: false),
                    RecipientName = table.Column<string>(type: "character varying(160)", maxLength: 160, nullable: false),
                    AmountMinor = table.Column<long>(type: "bigint", nullable: false),
                    Purpose = table.Column<string>(type: "character varying(1000)", maxLength: 1000, nullable: false),
                    RefundTaskId = table.Column<int>(type: "integer", nullable: false),
                    RequestedAtUtc = table.Column<DateTime>(type: "timestamp without time zone", nullable: false),
                    DebitOperationId = table.Column<int>(type: "integer", nullable: true),
                    ConfirmedAtUtc = table.Column<DateTime>(type: "timestamp without time zone", nullable: true),
                    FollowUpTaskId = table.Column<int>(type: "integer", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_ContractTerminationRefunds", x => x.ProcessId);
                    table.CheckConstraint("CK_ContractTerminationRefunds_Proof", "\"AmountMinor\" > 0 AND \"ClosingDocumentVersion\" > 0 AND \"DetailsDocumentVersion\" > 0\nAND ((\"DebitOperationId\" IS NULL AND \"ConfirmedAtUtc\" IS NULL)\n    OR (\"DebitOperationId\" IS NOT NULL AND \"ConfirmedAtUtc\" IS NOT NULL))");
                    table.ForeignKey(
                        name: "FK_ContractTerminationRefunds_ClientCaseDocuments_ClosingDocum~",
                        column: x => x.ClosingDocumentId,
                        principalTable: "ClientCaseDocuments",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_ContractTerminationRefunds_ClientCaseDocuments_DetailsDocum~",
                        column: x => x.DetailsDocumentId,
                        principalTable: "ClientCaseDocuments",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_ContractTerminationRefunds_ContractTerminationProcesses_Pro~",
                        column: x => x.ProcessId,
                        principalTable: "ContractTerminationProcesses",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_ContractTerminationRefunds_ContractTerminationReconciliatio~",
                        column: x => x.ReconciliationVersionId,
                        principalTable: "ContractTerminationReconciliationVersions",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_ContractTerminationRefunds_LegalEntities_CompanyId",
                        column: x => x.CompanyId,
                        principalTable: "LegalEntities",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_ContractTerminationRefunds_MoneyAccounts_MoneyAccountId",
                        column: x => x.MoneyAccountId,
                        principalTable: "MoneyAccounts",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_ContractTerminationRefunds_MoneyOperations_DebitOperationId",
                        column: x => x.DebitOperationId,
                        principalTable: "MoneyOperations",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_ContractTerminationRefunds_TaskJournalItems_FollowUpTaskId",
                        column: x => x.FollowUpTaskId,
                        principalTable: "TaskJournalItems",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_ContractTerminationRefunds_TaskJournalItems_RefundTaskId",
                        column: x => x.RefundTaskId,
                        principalTable: "TaskJournalItems",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateIndex(
                name: "IX_ContractTerminationRefunds_ClosingDocumentId",
                table: "ContractTerminationRefunds",
                column: "ClosingDocumentId");

            migrationBuilder.CreateIndex(
                name: "IX_ContractTerminationRefunds_CompanyId",
                table: "ContractTerminationRefunds",
                column: "CompanyId");

            migrationBuilder.CreateIndex(
                name: "IX_ContractTerminationRefunds_DebitOperationId",
                table: "ContractTerminationRefunds",
                column: "DebitOperationId",
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_ContractTerminationRefunds_DetailsDocumentId",
                table: "ContractTerminationRefunds",
                column: "DetailsDocumentId");

            migrationBuilder.CreateIndex(
                name: "IX_ContractTerminationRefunds_FollowUpTaskId",
                table: "ContractTerminationRefunds",
                column: "FollowUpTaskId",
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_ContractTerminationRefunds_MoneyAccountId",
                table: "ContractTerminationRefunds",
                column: "MoneyAccountId");

            migrationBuilder.CreateIndex(
                name: "IX_ContractTerminationRefunds_ReconciliationVersionId",
                table: "ContractTerminationRefunds",
                column: "ReconciliationVersionId");

            migrationBuilder.CreateIndex(
                name: "IX_ContractTerminationRefunds_RefundTaskId",
                table: "ContractTerminationRefunds",
                column: "RefundTaskId",
                unique: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                LOCK TABLE "ContractTerminationRefunds" IN ACCESS EXCLUSIVE MODE;
                DO $guard$
                BEGIN
                    IF EXISTS (SELECT 1 FROM "ContractTerminationRefunds") THEN
                        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Termination refund evidence cannot be removed by a migration rollback.';
                    END IF;
                END $guard$;
                """);
            migrationBuilder.DropTable(
                name: "ContractTerminationRefunds");
        }
    }
}
