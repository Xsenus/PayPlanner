using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PayPlanner.Api.Migrations.PostgreSql
{
    /// <inheritdoc />
    public partial class RecordContractTerminationBalanceCreditPostgres : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropCheckConstraint(
                name: "CK_ClientBalanceTransactions_LateReceiptCompany",
                table: "ClientBalanceTransactions");

            migrationBuilder.CreateTable(
                name: "ContractTerminationBalanceCredits",
                columns: table => new
                {
                    ProcessId = table.Column<Guid>(type: "uuid", nullable: false),
                    ReconciliationVersionId = table.Column<Guid>(type: "uuid", nullable: false),
                    SignatureExceptionId = table.Column<Guid>(type: "uuid", nullable: true),
                    ClosingDocumentId = table.Column<int>(type: "integer", nullable: false),
                    ClosingDocumentVersion = table.Column<int>(type: "integer", nullable: false),
                    ConsentDocumentId = table.Column<int>(type: "integer", nullable: false),
                    ConsentDocumentVersion = table.Column<int>(type: "integer", nullable: false),
                    CompanyId = table.Column<int>(type: "integer", nullable: false),
                    AssigneeId = table.Column<int>(type: "integer", nullable: false),
                    AmountMinor = table.Column<long>(type: "bigint", nullable: false),
                    BalanceTransactionId = table.Column<int>(type: "integer", nullable: true),
                    FollowUpTaskId = table.Column<int>(type: "integer", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_ContractTerminationBalanceCredits", x => x.ProcessId);
                    table.CheckConstraint("CK_ContractTerminationBalanceCredits_Proof", "\"AmountMinor\" > 0 AND \"ClosingDocumentVersion\" > 0 AND \"ConsentDocumentVersion\" > 0\nAND ((\"BalanceTransactionId\" IS NULL AND \"FollowUpTaskId\" IS NULL)\n    OR (\"BalanceTransactionId\" IS NOT NULL AND \"FollowUpTaskId\" IS NOT NULL))");
                    table.ForeignKey(
                        name: "FK_ContractTerminationBalanceCredits_ClientBalanceTransactions~",
                        column: x => x.BalanceTransactionId,
                        principalTable: "ClientBalanceTransactions",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_ContractTerminationBalanceCredits_ClientCaseDocuments_Closi~",
                        column: x => x.ClosingDocumentId,
                        principalTable: "ClientCaseDocuments",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_ContractTerminationBalanceCredits_ClientCaseDocuments_Conse~",
                        column: x => x.ConsentDocumentId,
                        principalTable: "ClientCaseDocuments",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_ContractTerminationBalanceCredits_ContractTerminationProces~",
                        column: x => x.ProcessId,
                        principalTable: "ContractTerminationProcesses",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_ContractTerminationBalanceCredits_ContractTerminationReconc~",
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
                        name: "FK_ContractTerminationBalanceCredits_TaskJournalItems_FollowUp~",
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

            migrationBuilder.AddCheckConstraint(
                name: "CK_ClientBalanceTransactions_LateReceiptCompany",
                table: "ClientBalanceTransactions",
                sql: "(\"Type\" NOT IN ('LateReceiptCredit', 'TerminationCredit') OR (\"SellerCompanyId\" IS NOT NULL AND \"Direction\" = 'Credit')) AND (\"SellerCompanyId\" IS NULL OR \"Type\" IN ('LateReceiptCredit', 'TerminationCredit', 'CreditApplied'))");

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
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                LOCK TABLE "ContractTerminationBalanceCredits", "ClientBalanceTransactions" IN ACCESS EXCLUSIVE MODE;
                DO $guard$
                BEGIN
                    IF EXISTS (SELECT 1 FROM "ContractTerminationBalanceCredits")
                        OR EXISTS (SELECT 1 FROM "ClientBalanceTransactions" WHERE "Type" = 'TerminationCredit') THEN
                        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Termination balance credit evidence cannot be removed by a migration rollback.';
                    END IF;
                END $guard$;
                """);
            migrationBuilder.DropTable(
                name: "ContractTerminationBalanceCredits");

            migrationBuilder.DropCheckConstraint(
                name: "CK_ClientBalanceTransactions_LateReceiptCompany",
                table: "ClientBalanceTransactions");

            migrationBuilder.AddCheckConstraint(
                name: "CK_ClientBalanceTransactions_LateReceiptCompany",
                table: "ClientBalanceTransactions",
                sql: "(\"Type\" <> 'LateReceiptCredit' OR (\"SellerCompanyId\" IS NOT NULL AND \"Direction\" = 'Credit')) AND (\"SellerCompanyId\" IS NULL OR \"Type\" IN ('LateReceiptCredit', 'CreditApplied'))");
        }
    }
}
