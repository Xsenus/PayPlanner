using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PayPlanner.Api.Migrations.PostgreSql
{
    /// <inheritdoc />
    public partial class RecordTerminationContractOffsetPostgres : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<int>(
                name: "TargetContractId",
                table: "ContractTerminationBalanceCredits",
                type: "integer",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "TargetFingerprint",
                table: "ContractTerminationBalanceCredits",
                type: "character varying(64)",
                maxLength: 64,
                nullable: true);

            migrationBuilder.AddColumn<int>(
                name: "TargetInvoicePaymentId",
                table: "ContractTerminationBalanceCredits",
                type: "integer",
                nullable: true);

            migrationBuilder.CreateIndex(
                name: "IX_ContractTerminationBalanceCredits_TargetContractId",
                table: "ContractTerminationBalanceCredits",
                column: "TargetContractId");

            migrationBuilder.CreateIndex(
                name: "IX_ContractTerminationBalanceCredits_TargetInvoicePaymentId",
                table: "ContractTerminationBalanceCredits",
                column: "TargetInvoicePaymentId");

            migrationBuilder.AddCheckConstraint(
                name: "CK_ContractTerminationBalanceCredits_Target",
                table: "ContractTerminationBalanceCredits",
                sql: "(\"TargetContractId\" IS NULL AND \"TargetInvoicePaymentId\" IS NULL AND \"TargetFingerprint\" IS NULL)\nOR (\"TargetContractId\" IS NOT NULL AND \"TargetInvoicePaymentId\" IS NOT NULL AND \"TargetFingerprint\" IS NOT NULL)");

            migrationBuilder.AddForeignKey(
                name: "FK_ContractTerminationBalanceCredits_Contracts_TargetContractId",
                table: "ContractTerminationBalanceCredits",
                column: "TargetContractId",
                principalTable: "Contracts",
                principalColumn: "Id",
                onDelete: ReferentialAction.Restrict);

            migrationBuilder.AddForeignKey(
                name: "FK_ContractTerminationBalanceCredits_Payments_TargetInvoicePay~",
                table: "ContractTerminationBalanceCredits",
                column: "TargetInvoicePaymentId",
                principalTable: "Payments",
                principalColumn: "Id",
                onDelete: ReferentialAction.Restrict);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                LOCK TABLE "ContractTerminationBalanceCredits" IN ACCESS EXCLUSIVE MODE;
                DO $guard$
                BEGIN
                    IF EXISTS (SELECT 1 FROM "ContractTerminationBalanceCredits" WHERE "TargetContractId" IS NOT NULL) THEN
                        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Termination offset evidence cannot be removed by a migration rollback.';
                    END IF;
                END $guard$;
                """);
            migrationBuilder.DropForeignKey(
                name: "FK_ContractTerminationBalanceCredits_Contracts_TargetContractId",
                table: "ContractTerminationBalanceCredits");

            migrationBuilder.DropForeignKey(
                name: "FK_ContractTerminationBalanceCredits_Payments_TargetInvoicePay~",
                table: "ContractTerminationBalanceCredits");

            migrationBuilder.DropIndex(
                name: "IX_ContractTerminationBalanceCredits_TargetContractId",
                table: "ContractTerminationBalanceCredits");

            migrationBuilder.DropIndex(
                name: "IX_ContractTerminationBalanceCredits_TargetInvoicePaymentId",
                table: "ContractTerminationBalanceCredits");

            migrationBuilder.DropCheckConstraint(
                name: "CK_ContractTerminationBalanceCredits_Target",
                table: "ContractTerminationBalanceCredits");

            migrationBuilder.DropColumn(
                name: "TargetContractId",
                table: "ContractTerminationBalanceCredits");

            migrationBuilder.DropColumn(
                name: "TargetFingerprint",
                table: "ContractTerminationBalanceCredits");

            migrationBuilder.DropColumn(
                name: "TargetInvoicePaymentId",
                table: "ContractTerminationBalanceCredits");
        }
    }
}
