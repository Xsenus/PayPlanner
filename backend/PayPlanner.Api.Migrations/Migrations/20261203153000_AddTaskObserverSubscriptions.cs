using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using PayPlanner.Api.Data;

namespace PayPlanner.Api.Migrations;

[DbContext(typeof(PaymentContext))]
[Migration("20261203153000_AddTaskObserverSubscriptions")]
public sealed class AddTaskObserverSubscriptions : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.AddColumn<bool>("IsObserverSubscription", "TaskJournalParticipants",
            type: "INTEGER", nullable: false, defaultValue: false);
        migrationBuilder.AddColumn<int>("ObserverTaskId", "NotificationDeliveries", type: "INTEGER", nullable: true);
        migrationBuilder.AddColumn<int>("ObserverTaskId", "MaxOutboxMessages", type: "INTEGER", nullable: true);
        migrationBuilder.AddColumn<int>("ObserverTaskId", "UserNotifications", type: "INTEGER", nullable: true);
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
