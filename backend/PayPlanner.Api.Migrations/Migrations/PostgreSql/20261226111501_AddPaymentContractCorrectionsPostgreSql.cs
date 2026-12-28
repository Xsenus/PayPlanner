using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using PayPlanner.Api.Data;

#nullable disable

namespace PayPlanner.Api.Migrations.PostgreSql;

[DbContext(typeof(PostgreSqlPaymentContext))]
[Migration("20261226111501_AddPaymentContractCorrectionsPostgreSql")]
public sealed class AddPaymentContractCorrectionsPostgreSql : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.CreateTable(
            name: "PaymentContractCorrections",
            columns: table => new
            {
                Id = table.Column<Guid>(type: "uuid", nullable: false),
                InvoicePaymentId = table.Column<int>(type: "integer", nullable: false),
                InvoiceId = table.Column<int>(type: "integer", nullable: false),
                PaymentId = table.Column<int>(type: "integer", nullable: false),
                SourceContractId = table.Column<int>(type: "integer", nullable: true),
                TargetContractId = table.Column<int>(type: "integer", nullable: false),
                SourceVersion = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: false),
                TargetVersion = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: false),
                SourceContractNumber = table.Column<string>(type: "character varying(160)", maxLength: 160, nullable: true),
                TargetContractNumber = table.Column<string>(type: "character varying(160)", maxLength: 160, nullable: false),
                Reason = table.Column<string>(type: "character varying(1000)", maxLength: 1000, nullable: false),
                RequestedByUserId = table.Column<int>(type: "integer", nullable: false),
                RequestedAt = table.Column<DateTime>(type: "timestamp without time zone", nullable: false),
                Status = table.Column<string>(type: "character varying(16)", maxLength: 16, nullable: false),
                DecisionByUserId = table.Column<int>(type: "integer", nullable: true),
                DecidedAt = table.Column<DateTime>(type: "timestamp without time zone", nullable: true),
                DecisionComment = table.Column<string>(type: "character varying(1000)", maxLength: 1000, nullable: true)
            },
            constraints: table =>
            {
                table.PrimaryKey("PK_PaymentContractCorrections", row => row.Id);
                table.CheckConstraint("CK_PaymentContractCorrections_Decision", "\"RequestedByUserId\" > 0 AND (\"SourceContractId\" IS NULL OR \"SourceContractId\" <> \"TargetContractId\") AND ((\"Status\" = 'pending' AND \"DecisionByUserId\" IS NULL AND \"DecidedAt\" IS NULL) OR (\"DecidedAt\" IS NOT NULL AND \"DecisionByUserId\" IS NOT NULL AND \"DecisionByUserId\" > 0 AND ((\"Status\" IN ('approved', 'rejected') AND \"DecisionByUserId\" <> \"RequestedByUserId\") OR (\"Status\" = 'withdrawn' AND \"DecisionByUserId\" = \"RequestedByUserId\"))))");
            });

        migrationBuilder.CreateIndex(
            name: "IX_PaymentContractCorrections_PaymentId",
            table: "PaymentContractCorrections",
            column: "PaymentId",
            unique: true,
            filter: "\"Status\" IN ('pending', 'approved')");

        migrationBuilder.CreateIndex(
            name: "IX_PaymentContractCorrections_PaymentId_RequestedAt",
            table: "PaymentContractCorrections",
            columns: new[] { "PaymentId", "RequestedAt" });
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.DropTable(name: "PaymentContractCorrections");
    }
}
