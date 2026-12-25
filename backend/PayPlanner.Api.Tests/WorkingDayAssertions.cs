using PayPlanner.Api.Services;
using Xunit;

namespace PayPlanner.Api.Tests;

internal static class WorkingDayAssertions
{
    // These fixtures use the default calendar without company overrides.
    internal static void DueAfter(DateTime startUtc, DateTime dueUtc, int workingDays, TimeZoneInfo zone)
    {
        var start = CalendarTimeZoneHelper.ToUserLocal(startUtc, zone);
        var due = CalendarTimeZoneHelper.ToUserLocal(dueUtc, zone);
        Assert.True(due.Date > start.Date);
        Assert.Equal(start.TimeOfDay, due.TimeOfDay);
        Assert.False(ProceduralDeadlineCalculator.IsRussianNonWorkingDay(due.Date));

        var actual = Enumerable.Range(1, (due.Date - start.Date).Days)
            .Count(offset => !ProceduralDeadlineCalculator.IsRussianNonWorkingDay(start.Date.AddDays(offset)));
        Assert.Equal(workingDays, actual);
    }
}
