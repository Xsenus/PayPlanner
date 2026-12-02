using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PayPlanner.Api.Migrations.PostgreSql
{
    /// <inheritdoc />
    public partial class AddTerminationWrittenConfirmationPostgreSql : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<int>(
                name: "ConfirmationCaseId",
                table: "ContractTerminationProcesses",
                type: "integer",
                nullable: true);

            migrationBuilder.AddColumn<int>(
                name: "ConfirmationDocumentId",
                table: "ContractTerminationProcesses",
                type: "integer",
                nullable: true);

            migrationBuilder.AddColumn<int>(
                name: "ConfirmationDocumentVersion",
                table: "ContractTerminationProcesses",
                type: "integer",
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
                name: "FK_ContractTerminationProcesses_ClientCaseDocuments_Confirmati~",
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
                DO $$ BEGIN
                    IF EXISTS (
                        SELECT 1 FROM "ContractTerminationProcesses"
                    ) THEN
                        RAISE EXCEPTION 'Contract termination records require their schema' USING ERRCODE = '23514';
                    END IF;
                END $$;
                """);
            migrationBuilder.DropForeignKey(
                name: "FK_ContractTerminationProcesses_ClientCaseDocuments_Confirmati~",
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
