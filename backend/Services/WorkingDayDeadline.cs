using System.Globalization;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;

namespace PayPlanner.Api.Services;

internal static class WorkingDayDeadline
{
    public static async Task<DateTime> CalculateAsync(PaymentContext db, DateTime now, int actorId, int days, CancellationToken ct)
    {
        var zone = await CalendarTimeZoneHelper.ResolveUserTimeZoneAsync(db, actorId, ct);
        var localStart = CalendarTimeZoneHelper.ToUserLocal(now, zone);
        var calendar = await ReadCalendarAsync(db, ct);
        var date = ProceduralDeadlineCalculator.Calculate(new ProceduralDeadlineCalculationRequest
        {
            StartAt = localStart,
            Rule = "workingDays",
            DaysToAdd = days,
            WorkingDates = calendar.WorkingDates,
            AdditionalNonWorkingDates = calendar.NonWorkingDates,
        }).DeadlineAt!.Value;
        return CalendarTimeZoneHelper.FromUserLocalToUtc(date.Date.Add(localStart.TimeOfDay), zone);
    }

    private static async Task<(List<DateTime> WorkingDates, List<DateTime> NonWorkingDates)> ReadCalendarAsync(
        PaymentContext db, CancellationToken ct)
    {
        var raw = await db.SystemSettings.AsNoTracking().Where(item => item.Key == "cases.productionCalendar")
            .Select(item => item.Value).SingleOrDefaultAsync(ct);
        if (string.IsNullOrWhiteSpace(raw)) return ([], []);
        try
        {
            using var document = JsonDocument.Parse(raw);
            return (ReadDates("workingDates"), ReadDates("nonWorkingDates"));

            List<DateTime> ReadDates(string name)
                => document.RootElement.ValueKind == JsonValueKind.Object
                    && document.RootElement.TryGetProperty(name, out var array) && array.ValueKind == JsonValueKind.Array
                    ? array.EnumerateArray()
                        .Where(value => value.ValueKind == JsonValueKind.Object)
                        .Select(value => value.TryGetProperty("date", out var date) && date.ValueKind == JsonValueKind.String
                            && DateTime.TryParseExact(date.GetString(), "yyyy-MM-dd", CultureInfo.InvariantCulture,
                                DateTimeStyles.None, out var result) ? (DateTime?)result : null)
                        .OfType<DateTime>().ToList()
                    : [];
        }
        catch (JsonException) { return ([], []); }
    }
}
