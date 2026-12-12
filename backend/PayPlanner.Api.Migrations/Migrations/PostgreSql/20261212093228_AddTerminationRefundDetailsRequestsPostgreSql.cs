using System;
using Microsoft.EntityFrameworkCore.Infrastructure;
using PayPlanner.Api.Data;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PayPlanner.Api.Migrations.PostgreSql
{
    [DbContext(typeof(PostgreSqlPaymentContext))]
    [Migration("20261212093228_AddTerminationRefundDetailsRequestsPostgreSql")]
    public sealed class AddTerminationRefundDetailsRequestsPostgreSql : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "ContractTerminationRefundDetailsRequests",
                columns: table => new
                {
                    ProcessId = table.Column<Guid>(type: "uuid", nullable: false),
                    ReconciliationVersionId = table.Column<Guid>(type: "uuid", nullable: false),
                    TaskId = table.Column<int>(type: "integer", nullable: false),
                    EscalationTaskId = table.Column<int>(type: "integer", nullable: true),
                    RequestedAtUtc = table.Column<DateTime>(type: "timestamp without time zone", nullable: false),
                    ConfirmedDocumentId = table.Column<int>(type: "integer", nullable: true),
                    ConfirmedDocumentVersion = table.Column<int>(type: "integer", nullable: true),
                    ConfirmedAtUtc = table.Column<DateTime>(type: "timestamp without time zone", nullable: true),
                    ConfirmedByUserId = table.Column<int>(type: "integer", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_ContractTerminationRefundDetailsRequests", x => x.ProcessId);
                    table.CheckConstraint("CK_ContractTerminationRefundDetailsRequests_Confirmation", "(\"ConfirmedDocumentId\" IS NULL AND \"ConfirmedDocumentVersion\" IS NULL\n    AND \"ConfirmedAtUtc\" IS NULL AND \"ConfirmedByUserId\" IS NULL)\nOR (\"ConfirmedDocumentId\" IS NOT NULL AND \"ConfirmedDocumentVersion\" IS NOT NULL\n    AND \"ConfirmedDocumentVersion\" > 0 AND \"ConfirmedAtUtc\" IS NOT NULL AND \"ConfirmedByUserId\" IS NOT NULL)");
                    table.ForeignKey(
                        name: "FK_ContractTerminationRefundDetailsRequests_ClientCaseDocument~",
                        column: x => x.ConfirmedDocumentId,
                        principalTable: "ClientCaseDocuments",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_ContractTerminationRefundDetailsRequests_ContractTerminatio~",
                        column: x => x.ProcessId,
                        principalTable: "ContractTerminationProcesses",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_ContractTerminationRefundDetailsRequests_ContractTerminati~1",
                        column: x => x.ReconciliationVersionId,
                        principalTable: "ContractTerminationReconciliationVersions",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_ContractTerminationRefundDetailsRequests_TaskJournalItems_E~",
                        column: x => x.EscalationTaskId,
                        principalTable: "TaskJournalItems",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_ContractTerminationRefundDetailsRequests_TaskJournalItems_T~",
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
                name: "IX_ContractTerminationRefundDetailsRequests_ReconciliationVers~",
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
                LOCK TABLE "ContractTerminationRefundDetailsRequests" IN ACCESS EXCLUSIVE MODE;
                DO $$
                BEGIN
                    IF EXISTS (SELECT 1 FROM "ContractTerminationRefundDetailsRequests") THEN
                        RAISE EXCEPTION 'Cannot remove recorded refund detail requests';
                    END IF;
                END; $$;
                """);
            migrationBuilder.DropTable(
                name: "ContractTerminationRefundDetailsRequests");
        }
    }
}
