using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using PayPlanner.Api.Data;

namespace PayPlanner.Api.Migrations.PostgreSql;

[DbContext(typeof(PostgreSqlPaymentContext))]
[Migration("20261202093137_AddSignatureSnapshotAttemptIndexPostgreSql")]
public sealed class AddSignatureSnapshotAttemptIndexPostgreSql : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.AddColumn<string>(
            name: "SignatureSnapshotAttemptHash",
            table: "StorageCapacityReservations",
            type: "character varying(64)",
            maxLength: 64,
            nullable: true);

        migrationBuilder.CreateIndex(
            name: "IX_StorageCapacityReservations_SignatureSnapshotAttempt",
            table: "StorageCapacityReservations",
            column: "SignatureSnapshotAttemptHash",
            unique: true,
            filter: "\"SignatureSnapshotAttemptHash\" IS NOT NULL");
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.DropIndex(
            name: "IX_StorageCapacityReservations_SignatureSnapshotAttempt",
            table: "StorageCapacityReservations");

        migrationBuilder.DropColumn(
            name: "SignatureSnapshotAttemptHash",
            table: "StorageCapacityReservations");
    }
}
