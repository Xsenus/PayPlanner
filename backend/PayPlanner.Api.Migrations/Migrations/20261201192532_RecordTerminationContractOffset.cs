using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PayPlanner.Api.Migrations
{
    /// <inheritdoc />
    public partial class RecordTerminationContractOffset : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                ALTER TABLE "ContractTerminationBalanceCredits" ADD COLUMN "TargetContractId" INTEGER NULL
                    CONSTRAINT "FK_ContractTerminationBalanceCredits_Contracts_TargetContractId" REFERENCES "Contracts" ("Id") ON DELETE RESTRICT;
                ALTER TABLE "ContractTerminationBalanceCredits" ADD COLUMN "TargetInvoicePaymentId" INTEGER NULL
                    CONSTRAINT "FK_ContractTerminationBalanceCredits_Payments_TargetInvoicePaymentId" REFERENCES "Payments" ("Id") ON DELETE RESTRICT;
                ALTER TABLE "ContractTerminationBalanceCredits" ADD COLUMN "TargetFingerprint" TEXT NULL
                    CONSTRAINT "CK_ContractTerminationBalanceCredits_Target"
                        CHECK (("TargetContractId" IS NULL AND "TargetInvoicePaymentId" IS NULL AND "TargetFingerprint" IS NULL)
                            OR ("TargetContractId" IS NOT NULL AND "TargetInvoicePaymentId" IS NOT NULL AND "TargetFingerprint" IS NOT NULL));
                CREATE INDEX "IX_ContractTerminationBalanceCredits_TargetContractId"
                    ON "ContractTerminationBalanceCredits" ("TargetContractId");
                CREATE INDEX "IX_ContractTerminationBalanceCredits_TargetInvoicePaymentId"
                    ON "ContractTerminationBalanceCredits" ("TargetInvoicePaymentId");
                """);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                CREATE TEMP TABLE "TerminationContractOffsetRollbackGuard" ("Count" INTEGER NOT NULL CHECK ("Count" = 0));
                INSERT INTO "TerminationContractOffsetRollbackGuard"
                    SELECT COUNT(*) FROM "ContractTerminationBalanceCredits" WHERE "TargetContractId" IS NOT NULL;
                DROP TABLE "TerminationContractOffsetRollbackGuard";

                DROP INDEX "IX_ContractTerminationBalanceCredits_TargetInvoicePaymentId";
                DROP INDEX "IX_ContractTerminationBalanceCredits_TargetContractId";
                ALTER TABLE "ContractTerminationBalanceCredits" DROP COLUMN "TargetFingerprint";
                ALTER TABLE "ContractTerminationBalanceCredits" DROP COLUMN "TargetInvoicePaymentId";
                ALTER TABLE "ContractTerminationBalanceCredits" DROP COLUMN "TargetContractId";
                """);
        }
    }
}
