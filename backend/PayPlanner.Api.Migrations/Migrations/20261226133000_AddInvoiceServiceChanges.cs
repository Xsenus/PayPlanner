using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using PayPlanner.Api.Data;

#nullable disable

namespace PayPlanner.Api.Migrations;

[DbContext(typeof(PaymentContext))]
[Migration("20261226133000_AddInvoiceServiceChanges")]
public sealed class AddInvoiceServiceChanges : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.CreateIndex("IX_ActLineItem_InvoiceLineItemId", "ActLineItem", "InvoiceLineItemId");
        migrationBuilder.CreateIndex("IX_ActLineItem_SourceKey", "ActLineItem", "SourceKey");

        migrationBuilder.CreateTable(
            name: "InvoiceServiceChanges",
            columns: table => new
            {
                Id = table.Column<Guid>(type: "TEXT", nullable: false),
                InvoicePaymentId = table.Column<int>(type: "INTEGER", nullable: false),
                InvoiceId = table.Column<int>(type: "INTEGER", nullable: false),
                LineId = table.Column<int>(type: "INTEGER", nullable: false),
                SourceServiceId = table.Column<int>(type: "INTEGER", nullable: true),
                TargetServiceId = table.Column<int>(type: "INTEGER", nullable: true),
                SourceVersion = table.Column<string>(type: "TEXT", maxLength: 64, nullable: false),
                SourceName = table.Column<string>(type: "TEXT", maxLength: 2000, nullable: false),
                TargetName = table.Column<string>(type: "TEXT", maxLength: 2000, nullable: false),
                Reason = table.Column<string>(type: "TEXT", maxLength: 1000, nullable: false),
                RequestedByUserId = table.Column<int>(type: "INTEGER", nullable: false),
                RequestedAt = table.Column<DateTime>(type: "TEXT", nullable: false),
                Status = table.Column<string>(type: "TEXT", maxLength: 16, nullable: false),
                DecisionByUserId = table.Column<int>(type: "INTEGER", nullable: true),
                DecidedAt = table.Column<DateTime>(type: "TEXT", nullable: true),
                DecisionComment = table.Column<string>(type: "TEXT", maxLength: 1000, nullable: true)
            },
            constraints: table =>
            {
                table.PrimaryKey("PK_InvoiceServiceChanges", row => row.Id);
                table.CheckConstraint("CK_InvoiceServiceChanges_Decision", "\"RequestedByUserId\" > 0 AND \"LineId\" > 0 AND \"InvoiceId\" > 0 AND \"InvoicePaymentId\" > 0 AND ((\"Status\" = 'pending' AND \"DecisionByUserId\" IS NULL AND \"DecidedAt\" IS NULL) OR (\"DecidedAt\" IS NOT NULL AND \"DecisionByUserId\" IS NOT NULL AND \"DecisionByUserId\" > 0 AND ((\"Status\" IN ('approved', 'rejected') AND \"DecisionByUserId\" <> \"RequestedByUserId\") OR (\"Status\" = 'withdrawn' AND \"DecisionByUserId\" = \"RequestedByUserId\"))))");
            });

        migrationBuilder.CreateIndex(
            name: "IX_InvoiceServiceChanges_LineId",
            table: "InvoiceServiceChanges",
            column: "LineId",
            unique: true,
            filter: "\"Status\" = 'pending'");

        migrationBuilder.CreateIndex(
            name: "IX_InvoiceServiceChanges_LineId_RequestedAt",
            table: "InvoiceServiceChanges",
            columns: new[] { "LineId", "RequestedAt" });
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.DropIndex("IX_ActLineItem_InvoiceLineItemId", "ActLineItem");
        migrationBuilder.DropIndex("IX_ActLineItem_SourceKey", "ActLineItem");
        migrationBuilder.DropTable(name: "InvoiceServiceChanges");
    }
}
