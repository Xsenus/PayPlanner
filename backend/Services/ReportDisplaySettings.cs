using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;

namespace PayPlanner.Api.Services;

// These switches affect presentation only. Missing settings keep the previous output.
internal static class ReportDisplaySettings
{
    internal const string CashBookVat = "cashBook.showVatSummary";
    internal const string TaskPlanningGeneratedAt = "tasks.planning.showGeneratedAt";
    internal const string RegistryGeneratedAt = "cases.registry.showGeneratedAt";

    internal static IQueryable<SystemSetting> Hidden(PaymentContext db, string key)
        => db.SystemSettings.AsNoTracking().Where(item => item.Key == key && item.Value != "true");

    internal static async Task SetAsync(PaymentContext db, string key, bool enabled, CancellationToken ct)
    {
        var value = enabled ? "true" : "false";
        await db.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO "SystemSettings" ("Key", "Value", "CreatedAt", "UpdatedAt")
            VALUES ({key}, {value}, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
            ON CONFLICT ("Key") DO UPDATE SET "Value" = excluded."Value", "UpdatedAt" = CURRENT_TIMESTAMP
            """, ct);
    }
}
