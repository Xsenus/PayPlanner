using System.Globalization;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using NpgsqlTypes;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Responses;

namespace PayPlanner.Api.Services.Banking;

internal static class BankStatementPendingQueue
{
    private const string KeyPrefix = "money.bankStatement.pending.";
    private const string ClaimPrefix = "claim:";
    private const string SeenPrefix = "seen:";
    private static readonly TimeSpan Lease = TimeSpan.FromMinutes(2);

    internal static bool IsReservedUserSetting(string? key)
        => key?.StartsWith(KeyPrefix, StringComparison.OrdinalIgnoreCase) == true;

    private static string Key(int batchId) => KeyPrefix + batchId.ToString(CultureInfo.InvariantCulture);

    // Keep unattributed administrator history out of automatic delivery. A reprocess can
    // inherit Source, and an interrupted native run can have errors before completion.
    internal static IQueryable<BankStatementImportBatch> Eligible(PaymentContext db, BankStatementImportAccessContext access)
        => BankStatementImportAccess.ScopeBatches(db, db.BankStatementImportBatches.AsNoTracking(), access, forMutation: true)
            .Where(batch => batch.Source == BankStatementImportSources.BackgroundBank
                && batch.Trigger == BankStatementImportTriggers.Background
                && batch.ParentBatchId == null && batch.CompletedAt != null
                && (batch.Status == BankStatementImportBatchStatus.Applied
                    || batch.Status == BankStatementImportBatchStatus.AppliedWithErrors));

    internal static Task<int[]> PendingIdsAsync(PaymentContext db, BankStatementImportAccessContext access, CancellationToken ct)
    {
        var cutoff = DateTime.UtcNow - Lease;
        var markers = db.UserSettings.AsNoTracking().Where(item => item.UserId == access.Visibility.UserId
            && (!item.Value.StartsWith(ClaimPrefix) || item.UpdatedAt > cutoff));

        return Eligible(db, access)
            .Where(batch => !markers.Any(item => item.Key == KeyPrefix + batch.Id.ToString()))
            .OrderBy(batch => batch.CompletedAt).ThenBy(batch => batch.Id)
            .Select(batch => batch.Id).Take(5).ToArrayAsync(ct);
    }

    internal static async Task<BankStatementClaimDto?> TryClaimAsync(PaymentContext db, int userId, int batchId, CancellationToken ct)
    {
        var now = DateTime.UtcNow;
        var key = Key(batchId);
        var token = Guid.NewGuid().ToString("N");
        var value = ClaimPrefix + token;
        var pattern = ClaimPrefix + "%";
        var created = Timestamp(db, "created", now);
        var updated = Timestamp(db, "updated", now);
        var cutoff = Timestamp(db, "cutoff", now - Lease);

        // The unique (UserId, Key) and this conditional write arbitrate simultaneous
        // sessions. Only an expired lease can be replaced, never a completed receipt.
        var changed = await db.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO "UserSettings" ("UserId", "Key", "Value", "CreatedAt", "UpdatedAt")
            VALUES ({userId}, {key}, {value}, {created}, {updated})
            ON CONFLICT ("UserId", "Key") DO UPDATE
            SET "Value" = excluded."Value", "UpdatedAt" = excluded."UpdatedAt"
            WHERE "UserSettings"."Value" LIKE {pattern} AND "UserSettings"."UpdatedAt" <= {cutoff}
            """, ct);
        return changed == 1 ? new BankStatementClaimDto(token, now + Lease) : null;
    }

    internal static async Task<bool> MarkSeenAsync(PaymentContext db, int userId, int batchId, Guid claimId, CancellationToken ct)
    {
        var now = DateTime.UtcNow;
        var cutoff = now - Lease;
        var key = Key(batchId);
        var token = claimId.ToString("N");
        var claim = ClaimPrefix + token;
        var receipt = SeenPrefix + token;
        var marker = db.UserSettings.Where(item => item.UserId == userId && item.Key == key);
        var changed = await marker.Where(item => item.Value == claim && item.UpdatedAt > cutoff)
            .ExecuteUpdateAsync(update => update
                .SetProperty(item => item.Value, receipt)
                .SetProperty(item => item.UpdatedAt, now), ct);

        // A retry after a lost response succeeds only for the original claim.
        return changed == 1 || await marker.AnyAsync(item => item.Value == receipt, ct);
    }

    // UserSettings stores UTC by convention in timestamp without time zone.
    private static object Timestamp(PaymentContext db, string name, DateTime utc)
    {
        var value = DateTime.SpecifyKind(utc, DateTimeKind.Unspecified);
        return db.Database.IsNpgsql() ? new NpgsqlParameter(name, NpgsqlDbType.Timestamp) { Value = value } : value;
    }
}
