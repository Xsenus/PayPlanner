using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PayPlanner.Api.Migrations
{
    /// <inheritdoc />
    public partial class AddTerminationWrittenConfirmation : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<int>(
                name: "ConfirmationCaseId",
                table: "ContractTerminationProcesses",
                type: "INTEGER",
                nullable: true);

            migrationBuilder.AddColumn<int>(
                name: "ConfirmationDocumentId",
                table: "ContractTerminationProcesses",
                type: "INTEGER",
                nullable: true);

            migrationBuilder.AddColumn<int>(
                name: "ConfirmationDocumentVersion",
                table: "ContractTerminationProcesses",
                type: "INTEGER",
                nullable: true);

            migrationBuilder.CreateIndex(
                name: "IX_ContractTerminationProcesses_ConfirmationCaseId",
                table: "ContractTerminationProcesses",
                column: "ConfirmationCaseId");

            migrationBuilder.CreateIndex(
                name: "IX_ContractTerminationProcesses_ConfirmationDocumentId",
                table: "ContractTerminationProcesses",
                column: "ConfirmationDocumentId");

            migrationBuilder.AddForeignKey(
                name: "FK_ContractTerminationProcesses_ClientCaseDocuments_ConfirmationDocumentId",
                table: "ContractTerminationProcesses",
                column: "ConfirmationDocumentId",
                principalTable: "ClientCaseDocuments",
                principalColumn: "Id",
                onDelete: ReferentialAction.Restrict);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                CREATE TEMP TABLE "__TerminationEvidenceDownGuard" ("Blocked" INTEGER NOT NULL CHECK ("Blocked" = 0));
                INSERT INTO "__TerminationEvidenceDownGuard" ("Blocked")
                SELECT 1 WHERE EXISTS (
                    SELECT 1 FROM "ContractTerminationProcesses"
                );
                DROP TABLE "__TerminationEvidenceDownGuard";
                """);
            migrationBuilder.DropForeignKey(
                name: "FK_ContractTerminationProcesses_ClientCaseDocuments_ConfirmationDocumentId",
                table: "ContractTerminationProcesses");

            migrationBuilder.DropIndex(
                name: "IX_ContractTerminationProcesses_ConfirmationCaseId",
                table: "ContractTerminationProcesses");

            migrationBuilder.DropIndex(
                name: "IX_ContractTerminationProcesses_ConfirmationDocumentId",
                table: "ContractTerminationProcesses");

            migrationBuilder.DropColumn(
                name: "ConfirmationCaseId",
                table: "ContractTerminationProcesses");

            migrationBuilder.DropColumn(
                name: "ConfirmationDocumentId",
                table: "ContractTerminationProcesses");

            migrationBuilder.DropColumn(
                name: "ConfirmationDocumentVersion",
                table: "ContractTerminationProcesses");
        }
    }
}
