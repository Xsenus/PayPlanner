using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using PayPlanner.Api.Data;

#nullable disable

namespace PayPlanner.Api.Migrations.PostgreSql;

[DbContext(typeof(PostgreSqlPaymentContext))]
[Migration("20261227010001_AddPaymentServiceCorrectionsPostgreSql")]
public sealed class AddPaymentServiceCorrectionsPostgreSql : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.CreateTable(
            name: "PaymentServiceCorrections",
            columns: table => new
            {
                Id = table.Column<Guid>(type: "uuid", nullable: false),
                Revision = table.Column<int>(type: "integer", nullable: false),
                OriginalServiceId = table.Column<int>(type: "integer", nullable: true),
                PaymentId = table.Column<int>(type: "integer", nullable: false),
                SourceServiceId = table.Column<int>(type: "integer", nullable: true),
                TargetServiceId = table.Column<int>(type: "integer", nullable: false),
                SourceVersion = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: false),
                SourceName = table.Column<string>(type: "character varying(2000)", maxLength: 2000, nullable: false),
                TargetName = table.Column<string>(type: "character varying(2000)", maxLength: 2000, nullable: false),
                Reason = table.Column<string>(type: "character varying(1000)", maxLength: 1000, nullable: false),
                RequestedByUserId = table.Column<int>(type: "integer", nullable: false),
                PaymentCreatedAt = table.Column<DateTime>(type: "timestamp without time zone", nullable: false),
                RequestedAt = table.Column<DateTime>(type: "timestamp without time zone", nullable: false),
                Status = table.Column<string>(type: "character varying(16)", maxLength: 16, nullable: false),
                DecisionByUserId = table.Column<int>(type: "integer", nullable: true),
                DecidedAt = table.Column<DateTime>(type: "timestamp without time zone", nullable: true),
                DecisionComment = table.Column<string>(type: "character varying(1000)", maxLength: 1000, nullable: true)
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
