using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using PayPlanner.Api.Data;

#nullable disable

namespace PayPlanner.Api.Migrations;

[DbContext(typeof(PaymentContext))]
[Migration("20261227010000_AddPaymentServiceCorrections")]
public sealed class AddPaymentServiceCorrections : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.CreateTable(
            name: "PaymentServiceCorrections",
            columns: table => new
            {
                Id = table.Column<Guid>(type: "TEXT", nullable: false),
                Revision = table.Column<int>(type: "INTEGER", nullable: false),
                OriginalServiceId = table.Column<int>(type: "INTEGER", nullable: true),
                PaymentId = table.Column<int>(type: "INTEGER", nullable: false),
                SourceServiceId = table.Column<int>(type: "INTEGER", nullable: true),
                TargetServiceId = table.Column<int>(type: "INTEGER", nullable: false),
                SourceVersion = table.Column<string>(type: "TEXT", maxLength: 64, nullable: false),
                SourceName = table.Column<string>(type: "TEXT", maxLength: 2000, nullable: false),
                TargetName = table.Column<string>(type: "TEXT", maxLength: 2000, nullable: false),
                Reason = table.Column<string>(type: "TEXT", maxLength: 1000, nullable: false),
                RequestedByUserId = table.Column<int>(type: "INTEGER", nullable: false),
                PaymentCreatedAt = table.Column<DateTime>(type: "TEXT", nullable: false),
                RequestedAt = table.Column<DateTime>(type: "TEXT", nullable: false),
                Status = table.Column<string>(type: "TEXT", maxLength: 16, nullable: false),
                DecisionByUserId = table.Column<int>(type: "INTEGER", nullable: true),
                DecidedAt = table.Column<DateTime>(type: "TEXT", nullable: true),
                DecisionComment = table.Column<string>(type: "TEXT", maxLength: 1000, nullable: true)
            },
            constraints: table =>
            {
                table.PrimaryKey("PK_PaymentServiceCorrections", row => row.Id);
                table.CheckConstraint("CK_PaymentServiceCorrections_Decision", "\"RequestedByUserId\" > 0 AND \"PaymentId\" > 0 AND \"Revision\" > 0 AND \"TargetServiceId\" > 0 AND (\"SourceServiceId\" IS NULL OR \"SourceServiceId\" <> \"TargetServiceId\") AND ((\"Status\" = 'pending' AND \"DecisionByUserId\" IS NULL AND \"DecidedAt\" IS NULL) OR (\"DecidedAt\" IS NOT NULL AND \"DecisionByUserId\" IS NOT NULL AND \"DecisionByUserId\" > 0 AND ((\"Status\" IN ('approved', 'rejected') AND \"DecisionByUserId\" <> \"RequestedByUserId\") OR (\"Status\" = 'withdrawn' AND \"DecisionByUserId\" = \"RequestedByUserId\"))))");
            });

        migrationBuilder.CreateIndex(
            name: "IX_PaymentServiceCorrections_PaymentId",
            table: "PaymentServiceCorrections",
            column: "PaymentId",
            unique: true,
            filter: "\"Status\" = 'pending'");

        migrationBuilder.CreateIndex(
            name: "IX_PaymentServiceCorrections_PaymentId_Revision",
            table: "PaymentServiceCorrections",
            columns: new[] { "PaymentId", "Revision" },
            unique: true);
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.DropTable(name: "PaymentServiceCorrections");
    }
}
