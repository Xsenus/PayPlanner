using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using PayPlanner.Api.Data;

namespace PayPlanner.Api.Migrations;

[DbContext(typeof(PaymentContext))]
[Migration("20261203095500_AddTaskOverdueEscalation")]
public sealed class AddTaskOverdueEscalation : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.AddColumn<string>("OverdueEscalationCycleToken", "TaskJournalItems",
            type: "TEXT", maxLength: 32, nullable: true);
        migrationBuilder.AddColumn<string>("OverdueEscalationRouteToken", "TaskStatusNotificationOutboxes",
            type: "TEXT", maxLength: 32, nullable: true);
        migrationBuilder.AddColumn<DateTime>("OverdueEscalationDeliveredAt", "TaskStatusNotificationOutboxes",
            type: "TEXT", nullable: true);
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        // SQLite can drop these additive columns directly; they have no index or constraint.
        migrationBuilder.Sql("""
            ALTER TABLE "TaskStatusNotificationOutboxes" DROP COLUMN "OverdueEscalationDeliveredAt";
            ALTER TABLE "TaskStatusNotificationOutboxes" DROP COLUMN "OverdueEscalationRouteToken";
            ALTER TABLE "TaskJournalItems" DROP COLUMN "OverdueEscalationCycleToken";
            """);
    }
}
