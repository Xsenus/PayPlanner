using System;
using Microsoft.EntityFrameworkCore.Infrastructure;
using PayPlanner.Api.Data;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PayPlanner.Api.Migrations
{
    [DbContext(typeof(PaymentContext))]
    [Migration("20261212093219_AddTerminationRefundDetailsRequests")]
    public sealed class AddTerminationRefundDetailsRequests : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "ContractTerminationRefundDetailsRequests",
                columns: table => new
                {
                    ProcessId = table.Column<Guid>(type: "TEXT", nullable: false),
                    ReconciliationVersionId = table.Column<Guid>(type: "TEXT", nullable: false),
                    TaskId = table.Column<int>(type: "INTEGER", nullable: false),
                    EscalationTaskId = table.Column<int>(type: "INTEGER", nullable: true),
                    RequestedAtUtc = table.Column<DateTime>(type: "TEXT", nullable: false),
                    ConfirmedDocumentId = table.Column<int>(type: "INTEGER", nullable: true),
                    ConfirmedDocumentVersion = table.Column<int>(type: "INTEGER", nullable: true),
                    ConfirmedAtUtc = table.Column<DateTime>(type: "TEXT", nullable: true),
                    ConfirmedByUserId = table.Column<int>(type: "INTEGER", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_ContractTerminationRefundDetailsRequests", x => x.ProcessId);
                    table.CheckConstraint("CK_ContractTerminationRefundDetailsRequests_Confirmation", "(\"ConfirmedDocumentId\" IS NULL AND \"ConfirmedDocumentVersion\" IS NULL\n    AND \"ConfirmedAtUtc\" IS NULL AND \"ConfirmedByUserId\" IS NULL)\nOR (\"ConfirmedDocumentId\" IS NOT NULL AND \"ConfirmedDocumentVersion\" IS NOT NULL\n    AND \"ConfirmedDocumentVersion\" > 0 AND \"ConfirmedAtUtc\" IS NOT NULL AND \"ConfirmedByUserId\" IS NOT NULL)");
                    table.ForeignKey(
                        name: "FK_ContractTerminationRefundDetailsRequests_ClientCaseDocuments_ConfirmedDocumentId",
                        column: x => x.ConfirmedDocumentId,
                        principalTable: "ClientCaseDocuments",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_ContractTerminationRefundDetailsRequests_ContractTerminationProcesses_ProcessId",
                        column: x => x.ProcessId,
                        principalTable: "ContractTerminationProcesses",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_ContractTerminationRefundDetailsRequests_ContractTerminationReconciliationVersions_ReconciliationVersionId",
                        column: x => x.ReconciliationVersionId,
                        principalTable: "ContractTerminationReconciliationVersions",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_ContractTerminationRefundDetailsRequests_TaskJournalItems_EscalationTaskId",
                        column: x => x.EscalationTaskId,
                        principalTable: "TaskJournalItems",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_ContractTerminationRefundDetailsRequests_TaskJournalItems_TaskId",
                        column: x => x.TaskId,
                        principalTable: "TaskJournalItems",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateIndex(
                name: "IX_ContractTerminationRefundDetailsRequests_ConfirmedDocumentId",
                table: "ContractTerminationRefundDetailsRequests",
                column: "ConfirmedDocumentId");

            migrationBuilder.CreateIndex(
                name: "IX_ContractTerminationRefundDetailsRequests_EscalationTaskId",
                table: "ContractTerminationRefundDetailsRequests",
                column: "EscalationTaskId",
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_ContractTerminationRefundDetailsRequests_ReconciliationVersionId",
                table: "ContractTerminationRefundDetailsRequests",
                column: "ReconciliationVersionId");

            migrationBuilder.CreateIndex(
                name: "IX_ContractTerminationRefundDetailsRequests_TaskId",
                table: "ContractTerminationRefundDetailsRequests",
                column: "TaskId",
                unique: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                CREATE TEMP TABLE "RefundDetailsRollbackGuard" ("HasRows" INTEGER NOT NULL CHECK ("HasRows" = 0));
                INSERT INTO "RefundDetailsRollbackGuard" SELECT EXISTS (SELECT 1 FROM "ContractTerminationRefundDetailsRequests");
                DROP TABLE "RefundDetailsRollbackGuard";
                """);
            migrationBuilder.DropTable(
                name: "ContractTerminationRefundDetailsRequests");
        }
    }
}
