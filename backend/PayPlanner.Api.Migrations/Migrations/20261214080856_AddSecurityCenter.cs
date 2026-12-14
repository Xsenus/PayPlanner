using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PayPlanner.Api.Migrations
{
    /// <inheritdoc />
    [Microsoft.EntityFrameworkCore.Infrastructure.DbContext(typeof(PayPlanner.Api.Data.PaymentContext))]
    [Migration("20261214080856_AddSecurityCenter")]
    public sealed class AddSecurityCenter : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<string>(
                name: "SessionId",
                table: "ObjectAuditEvents",
                type: "TEXT",
                maxLength: 32,
                nullable: true);

            migrationBuilder.CreateTable(
                name: "SecurityChallenges",
                columns: table => new
                {
                    Digest = table.Column<string>(type: "TEXT", maxLength: 64, nullable: false),
                    UserId = table.Column<int>(type: "INTEGER", nullable: false),
                    TokenVersion = table.Column<int>(type: "INTEGER", nullable: false),
                    DeviceId = table.Column<string>(type: "TEXT", maxLength: 64, nullable: false),
                    Method = table.Column<string>(type: "TEXT", maxLength: 32, nullable: false),
                    ExpiresAt = table.Column<DateTime>(type: "TEXT", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_SecurityChallenges", x => x.Digest);
                    table.ForeignKey(
                        name: "FK_SecurityChallenges_Users_UserId",
                        column: x => x.UserId,
                        principalTable: "Users",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                });

            migrationBuilder.CreateTable(
                name: "SecurityDevices",
                columns: table => new
                {
                    DeviceId = table.Column<string>(type: "TEXT", maxLength: 64, nullable: false),
                    UserId = table.Column<int>(type: "INTEGER", nullable: false),
                    Name = table.Column<string>(type: "TEXT", maxLength: 80, nullable: false),
                    Trusted = table.Column<bool>(type: "INTEGER", nullable: false),
                    Blocked = table.Column<bool>(type: "INTEGER", nullable: false),
                    FirstSeenAt = table.Column<DateTime>(type: "TEXT", nullable: false),
                    LastSeenAt = table.Column<DateTime>(type: "TEXT", nullable: false),
                    Ip = table.Column<string>(type: "TEXT", maxLength: 64, nullable: true),
                    Browser = table.Column<string>(type: "TEXT", maxLength: 100, nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_SecurityDevices", x => new { x.UserId, x.DeviceId });
                    table.ForeignKey(
                        name: "FK_SecurityDevices_Users_UserId",
                        column: x => x.UserId,
                        principalTable: "Users",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                });

            migrationBuilder.CreateTable(
                name: "SecurityEvents",
                columns: table => new
                {
                    Id = table.Column<long>(type: "INTEGER", nullable: false)
                        .Annotation("Sqlite:Autoincrement", true),
                    At = table.Column<DateTime>(type: "TEXT", nullable: false),
                    UserId = table.Column<int>(type: "INTEGER", nullable: true),
                    Kind = table.Column<string>(type: "TEXT", maxLength: 32, nullable: false),
                    DeviceId = table.Column<string>(type: "TEXT", maxLength: 64, nullable: true),
                    SessionId = table.Column<string>(type: "TEXT", maxLength: 32, nullable: true),
                    Ip = table.Column<string>(type: "TEXT", maxLength: 64, nullable: true),
                    Browser = table.Column<string>(type: "TEXT", maxLength: 100, nullable: true),
                    Detail = table.Column<string>(type: "TEXT", maxLength: 400, nullable: true),
                    Alert = table.Column<bool>(type: "INTEGER", nullable: false),
                    ReviewedAt = table.Column<DateTime>(type: "TEXT", nullable: true),
                    ReviewerId = table.Column<int>(type: "INTEGER", nullable: true),
                    Comment = table.Column<string>(type: "TEXT", maxLength: 400, nullable: true),
                    Muted = table.Column<bool>(type: "INTEGER", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_SecurityEvents", x => x.Id);
                });

            migrationBuilder.CreateTable(
                name: "SecurityPolicies",
                columns: table => new
                {
                    Id = table.Column<int>(type: "INTEGER", nullable: false),
                    RetentionDays = table.Column<int>(type: "INTEGER", nullable: false),
                    WorkStart = table.Column<int>(type: "INTEGER", nullable: false),
                    WorkEnd = table.Column<int>(type: "INTEGER", nullable: false),
                    AlertAdmins = table.Column<bool>(type: "INTEGER", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_SecurityPolicies", x => x.Id);
                });

            migrationBuilder.CreateTable(
                name: "SecurityPreferences",
                columns: table => new
                {
                    UserId = table.Column<int>(type: "INTEGER", nullable: false),
                    IdleMinutes = table.Column<int>(type: "INTEGER", nullable: false),
                    RestrictHours = table.Column<bool>(type: "INTEGER", nullable: false),
                    AccessStart = table.Column<int>(type: "INTEGER", nullable: false),
                    AccessEnd = table.Column<int>(type: "INTEGER", nullable: false),
                    PinHash = table.Column<string>(type: "TEXT", maxLength: 512, nullable: true),
                    PinFailures = table.Column<int>(type: "INTEGER", nullable: false),
                    PinBlockedUntil = table.Column<DateTime>(type: "TEXT", nullable: true),
                    DailyReauth = table.Column<bool>(type: "INTEGER", nullable: false),
                    NotifyNewDevice = table.Column<bool>(type: "INTEGER", nullable: false),
                    NotifySwitch = table.Column<bool>(type: "INTEGER", nullable: false),
                    TrustedOnly = table.Column<bool>(type: "INTEGER", nullable: false),
                    SingleSession = table.Column<bool>(type: "INTEGER", nullable: false),
                    EnforcedTrustedOnly = table.Column<bool>(type: "INTEGER", nullable: false),
                    EnforcedSingleSession = table.Column<bool>(type: "INTEGER", nullable: false),
                    EnforcedTotp = table.Column<bool>(type: "INTEGER", nullable: false),
                    RequireSession = table.Column<bool>(type: "INTEGER", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_SecurityPreferences", x => x.UserId);
                    table.ForeignKey(
                        name: "FK_SecurityPreferences_Users_UserId",
                        column: x => x.UserId,
                        principalTable: "Users",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                });

            migrationBuilder.CreateTable(
                name: "SecuritySessions",
                columns: table => new
                {
                    Id = table.Column<string>(type: "TEXT", maxLength: 32, nullable: false),
                    UserId = table.Column<int>(type: "INTEGER", nullable: false),
                    TokenVersion = table.Column<int>(type: "INTEGER", nullable: false),
                    DeviceId = table.Column<string>(type: "TEXT", maxLength: 64, nullable: false),
                    Ip = table.Column<string>(type: "TEXT", maxLength: 64, nullable: true),
                    Browser = table.Column<string>(type: "TEXT", maxLength: 100, nullable: false),
                    Method = table.Column<string>(type: "TEXT", maxLength: 32, nullable: false),
                    FreshLogin = table.Column<bool>(type: "INTEGER", nullable: false),
                    StartedAt = table.Column<DateTime>(type: "TEXT", nullable: false),
                    LastSeenAt = table.Column<DateTime>(type: "TEXT", nullable: false),
                    ExpiresAt = table.Column<DateTime>(type: "TEXT", nullable: false),
                    LockedAt = table.Column<DateTime>(type: "TEXT", nullable: true),
                    PinUntil = table.Column<DateTime>(type: "TEXT", nullable: true),
                    EndedAt = table.Column<DateTime>(type: "TEXT", nullable: true),
                    Reason = table.Column<string>(type: "TEXT", maxLength: 40, nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_SecuritySessions", x => x.Id);
                    table.ForeignKey(
                        name: "FK_SecuritySessions_Users_UserId",
                        column: x => x.UserId,
                        principalTable: "Users",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                });

            migrationBuilder.CreateTable(
                name: "SecurityTotps",
                columns: table => new
                {
                    UserId = table.Column<int>(type: "INTEGER", nullable: false),
                    ProtectedSecret = table.Column<string>(type: "TEXT", maxLength: 1024, nullable: false),
                    RecoveryHashes = table.Column<string>(type: "TEXT", maxLength: 1024, nullable: false),
                    SetupExpiresAt = table.Column<DateTime>(type: "TEXT", nullable: true),
                    EnabledAt = table.Column<DateTime>(type: "TEXT", nullable: true),
                    LastAcceptedStep = table.Column<long>(type: "INTEGER", nullable: true),
                    FailedAttempts = table.Column<int>(type: "INTEGER", nullable: false),
                    LockedUntil = table.Column<DateTime>(type: "TEXT", nullable: true),
                    Version = table.Column<Guid>(type: "TEXT", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_SecurityTotps", x => x.UserId);
                    table.ForeignKey(
                        name: "FK_SecurityTotps_Users_UserId",
                        column: x => x.UserId,
                        principalTable: "Users",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                });

            migrationBuilder.CreateIndex(
                name: "IX_ObjectAuditEvents_SessionId",
                table: "ObjectAuditEvents",
                column: "SessionId",
                filter: "\"SessionId\" IS NOT NULL");

            migrationBuilder.CreateIndex(
                name: "IX_SecurityChallenges_ExpiresAt",
                table: "SecurityChallenges",
                column: "ExpiresAt");

            migrationBuilder.CreateIndex(
                name: "IX_SecurityChallenges_UserId",
                table: "SecurityChallenges",
                column: "UserId");

            migrationBuilder.CreateIndex(
                name: "IX_SecurityDevices_DeviceId_LastSeenAt",
                table: "SecurityDevices",
                columns: new[] { "DeviceId", "LastSeenAt" });

            migrationBuilder.CreateIndex(
                name: "IX_SecurityEvents_Alert_ReviewedAt_At",
                table: "SecurityEvents",
                columns: new[] { "Alert", "ReviewedAt", "At" });

            migrationBuilder.CreateIndex(
                name: "IX_SecurityEvents_At",
                table: "SecurityEvents",
                column: "At");

            migrationBuilder.CreateIndex(
                name: "IX_SecurityEvents_DeviceId_At",
                table: "SecurityEvents",
                columns: new[] { "DeviceId", "At" });

            migrationBuilder.CreateIndex(
                name: "IX_SecurityEvents_Kind_At",
                table: "SecurityEvents",
                columns: new[] { "Kind", "At" });

            migrationBuilder.CreateIndex(
                name: "IX_SecurityEvents_SessionId_At",
                table: "SecurityEvents",
                columns: new[] { "SessionId", "At" });

            migrationBuilder.CreateIndex(
                name: "IX_SecurityEvents_UserId_At",
                table: "SecurityEvents",
                columns: new[] { "UserId", "At" });

            migrationBuilder.CreateIndex(
                name: "IX_SecuritySessions_DeviceId_StartedAt",
                table: "SecuritySessions",
                columns: new[] { "DeviceId", "StartedAt" });

            migrationBuilder.CreateIndex(
                name: "IX_SecuritySessions_ExpiresAt",
                table: "SecuritySessions",
                column: "ExpiresAt");

            migrationBuilder.CreateIndex(
                name: "IX_SecuritySessions_UserId_EndedAt_ExpiresAt",
                table: "SecuritySessions",
                columns: new[] { "UserId", "EndedAt", "ExpiresAt" });
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            // A rollback is safe only before first use, including session attribution in the audit log.
            migrationBuilder.Sql("""
                CREATE TEMP TABLE "SecurityRollbackGuard" ("HasRows" INTEGER NOT NULL CHECK ("HasRows" = 0));
                INSERT INTO "SecurityRollbackGuard"
                    SELECT EXISTS (SELECT 1 FROM "SecurityChallenges")
                        OR EXISTS (SELECT 1 FROM "SecurityDevices")
                        OR EXISTS (SELECT 1 FROM "SecurityEvents")
                        OR EXISTS (SELECT 1 FROM "SecurityPolicies")
                        OR EXISTS (SELECT 1 FROM "SecurityPreferences")
                        OR EXISTS (SELECT 1 FROM "SecuritySessions")
                        OR EXISTS (SELECT 1 FROM "SecurityTotps")
                        OR EXISTS (SELECT 1 FROM "ObjectAuditEvents" WHERE "SessionId" IS NOT NULL);
                DROP TABLE "SecurityRollbackGuard";
                """);
            migrationBuilder.DropIndex(name: "IX_ObjectAuditEvents_SessionId", table: "ObjectAuditEvents");
            migrationBuilder.Sql("""ALTER TABLE "ObjectAuditEvents" DROP COLUMN "SessionId";""");
            migrationBuilder.DropTable(name: "SecurityChallenges");
            migrationBuilder.DropTable(name: "SecurityDevices");
            migrationBuilder.DropTable(name: "SecurityEvents");
            migrationBuilder.DropTable(name: "SecurityPolicies");
            migrationBuilder.DropTable(name: "SecurityPreferences");
            migrationBuilder.DropTable(name: "SecuritySessions");
            migrationBuilder.DropTable(name: "SecurityTotps");
        }
    }
}
