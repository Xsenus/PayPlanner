using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using PayPlanner.Api.Data;

namespace PayPlanner.Api.Migrations.PostgreSql;

[DbContext(typeof(PostgreSqlPaymentContext))]
[Migration("20261203153001_AddTaskObserverSubscriptionsPostgres")]
public sealed class AddTaskObserverSubscriptionsPostgres : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.AddColumn<bool>("IsObserverSubscription", "TaskJournalParticipants",
            type: "boolean", nullable: false, defaultValue: false);
        migrationBuilder.AddColumn<int>("ObserverTaskId", "NotificationDeliveries", type: "integer", nullable: true);
        migrationBuilder.AddColumn<int>("ObserverTaskId", "MaxOutboxMessages", type: "integer", nullable: true);
        migrationBuilder.AddColumn<int>("ObserverTaskId", "UserNotifications", type: "integer", nullable: true);
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.Sql("""
            ALTER TABLE "MaxOutboxMessages" DROP COLUMN "ObserverTaskId";
            ALTER TABLE "UserNotifications" DROP COLUMN "ObserverTaskId";
            ALTER TABLE "NotificationDeliveries" DROP COLUMN "ObserverTaskId";
            ALTER TABLE "TaskJournalParticipants" DROP COLUMN "IsObserverSubscription";
            """);
    }
}
