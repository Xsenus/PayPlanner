using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using PayPlanner.Api.Data;

namespace PayPlanner.Api.Migrations;

[DbContext(typeof(PaymentContext))]
[Migration("20261202093129_AddSignatureSnapshotAttemptIndex")]
public sealed class AddSignatureSnapshotAttemptIndex : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.AddColumn<string>(
            name: "SignatureSnapshotAttemptHash",
            table: "StorageCapacityReservations",
            type: "TEXT",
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
