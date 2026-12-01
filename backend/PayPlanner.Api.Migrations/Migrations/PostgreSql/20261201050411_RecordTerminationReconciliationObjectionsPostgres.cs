using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PayPlanner.Api.Migrations.PostgreSql
{
    /// <inheritdoc />
    public partial class RecordTerminationReconciliationObjectionsPostgres : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "ContractTerminationReconciliationObjections",
                columns: table => new
                {
                    VersionId = table.Column<Guid>(type: "uuid", nullable: false),
                    Details = table.Column<string>(type: "character varying(2000)", maxLength: 2000, nullable: false),
                    RecordedAtUtc = table.Column<DateTime>(type: "timestamp without time zone", nullable: false),
                    RecordedByUserId = table.Column<int>(type: "integer", nullable: false),
                    ResolvedAtUtc = table.Column<DateTime>(type: "timestamp without time zone", nullable: true),
                    ResolvedByUserId = table.Column<int>(type: "integer", nullable: true),
                    ResolutionVersionId = table.Column<Guid>(type: "uuid", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_ContractTerminationReconciliationObjections", x => x.VersionId);
                    table.CheckConstraint("CK_TerminationReconciliationObjections_Resolution", " (\"ResolvedAtUtc\" IS NULL AND \"ResolvedByUserId\" IS NULL AND \"ResolutionVersionId\" IS NULL) OR (\"ResolvedAtUtc\" IS NOT NULL AND \"ResolvedByUserId\" IS NOT NULL AND \"ResolutionVersionId\" IS NOT NULL) ");
                    table.ForeignKey(
                        name: "FK_ContractTerminationReconciliationObjections_ContractTermina~",
                        column: x => x.ResolutionVersionId,
                        principalTable: "ContractTerminationReconciliationSignatures",
                        principalColumn: "VersionId",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_ContractTerminationReconciliationObjections_ContractTermin~1",
                        column: x => x.VersionId,
                        principalTable: "ContractTerminationReconciliationVersions",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateIndex(
                name: "IX_ContractTerminationReconciliationObjections_ResolutionVersi~",
                table: "ContractTerminationReconciliationObjections",
                column: "ResolutionVersionId");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                LOCK TABLE "ContractTerminationReconciliationObjections" IN ACCESS EXCLUSIVE MODE;
                DO $$
                BEGIN
                    IF EXISTS (SELECT 1 FROM "ContractTerminationReconciliationObjections") THEN
                        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Termination reconciliation objections cannot be discarded by migration rollback.';
                    END IF;
                END $$;
                """);
            migrationBuilder.DropTable(
                name: "ContractTerminationReconciliationObjections");
        }
    }
}
