using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using PayPlanner.Api.Data;

namespace PayPlanner.Api.Migrations.PostgreSql;

[DbContext(typeof(PostgreSqlPaymentContext))]
[Migration("20261203095501_AddTaskOverdueEscalationPostgres")]
public sealed class AddTaskOverdueEscalationPostgres : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.AddColumn<string>("OverdueEscalationCycleToken", "TaskJournalItems",
            type: "character varying(32)", maxLength: 32, nullable: true);
        migrationBuilder.AddColumn<string>("OverdueEscalationRouteToken", "TaskStatusNotificationOutboxes",
            type: "character varying(32)", maxLength: 32, nullable: true);
        migrationBuilder.AddColumn<DateTime>("OverdueEscalationDeliveredAt", "TaskStatusNotificationOutboxes",
            type: "timestamp without time zone", nullable: true);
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
