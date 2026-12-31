using PayPlanner.Api.Services;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed class CaseInactivityAutomationSchedulePolicyTests
{
    private static readonly TimeZoneInfo Moscow =
        CalendarTimeZoneHelper.ResolveTimeZone("Europe/Moscow");

    [Theory]
    [InlineData(true, "Ошибка чтения", true)]
    [InlineData(true, "", true)]
    [InlineData(false, null, true)]
    [InlineData(true, null, false)]
    public void Evaluate_OnlyCompletedRunsCloseTheCurrentWindow(bool enabled, string? error, bool retry)
    {
        var now = new DateTime(2026, 7, 30, 6, 5, 0, DateTimeKind.Utc);
        var start = new TimeOnly(9, 0);
        var yesterday = new DateOnly(2026, 7, 29);
        var first = CaseInactivityAutomationSchedulePolicy.Evaluate(now, start, Moscow, yesterday);
        Assert.True(first.ShouldRun);
        var result = new TaskJournalAutomationSchedulerResult(0, 0, enabled, error);
        var completedOn = result.Completed ? first.LocalDate : yesterday;
        Assert.Equal(retry, CaseInactivityAutomationSchedulePolicy.Evaluate(now.AddMinutes(5), start, Moscow, completedOn).ShouldRun);
        Assert.False(CaseInactivityAutomationSchedulePolicy.Evaluate(now.AddMinutes(15), start, Moscow, completedOn).ShouldRun);
    }

    [Fact]
    public void Evaluate_RunsInsideConfiguredLocalWindow()
    {
        var nowUtc = new DateTime(2026, 7, 30, 6, 5, 0, DateTimeKind.Utc);

        var decision = CaseInactivityAutomationSchedulePolicy.Evaluate(
            nowUtc,
            new TimeOnly(9, 0),
            Moscow,
            lastRunLocalDate: null);

        Assert.True(decision.ShouldRun);
        Assert.Equal(new DateOnly(2026, 7, 30), decision.LocalDate);
    }

    [Fact]
    public void Evaluate_DoesNotRepeatWithinSameLocalDay()
    {
        var nowUtc = new DateTime(2026, 7, 30, 6, 10, 0, DateTimeKind.Utc);

        var decision = CaseInactivityAutomationSchedulePolicy.Evaluate(
            nowUtc,
            new TimeOnly(9, 0),
            Moscow,
            new DateOnly(2026, 7, 30));

        Assert.False(decision.ShouldRun);
    }

    [Fact]
    public void Evaluate_DoesNotCatchUpMissedWindowAfterRestart()
    {
        var nowUtc = new DateTime(2026, 7, 30, 8, 0, 0, DateTimeKind.Utc);

        var decision = CaseInactivityAutomationSchedulePolicy.Evaluate(
            nowUtc,
            new TimeOnly(9, 0),
            Moscow,
            lastRunLocalDate: null);

        Assert.False(decision.ShouldRun);
        Assert.Equal(
            new DateTime(2026, 7, 31, 6, 0, 0, DateTimeKind.Utc),
            decision.NextRunAtUtc);
    }

    [Fact]
    public void Evaluate_UsesConfiguredTimeZone()
    {
        var novosibirsk = CalendarTimeZoneHelper.ResolveTimeZone("Asia/Novosibirsk");
        var nowUtc = new DateTime(2026, 7, 30, 2, 5, 0, DateTimeKind.Utc);

        var novosibirskDecision = CaseInactivityAutomationSchedulePolicy.Evaluate(
            nowUtc,
            new TimeOnly(9, 0),
            novosibirsk,
            lastRunLocalDate: null);
        var moscowDecision = CaseInactivityAutomationSchedulePolicy.Evaluate(
            nowUtc,
            new TimeOnly(9, 0),
            Moscow,
            lastRunLocalDate: null);

        Assert.True(novosibirskDecision.ShouldRun);
        Assert.False(moscowDecision.ShouldRun);
    }

    [Fact]
    public void ResolveLastRunLocalDate_UsesConfiguredLocalDateAcrossUtcBoundary()
    {
        var timeZone = CalendarTimeZoneHelper.ResolveTimeZone("Asia/Novosibirsk");
        var lastSuccessAtUtc = new DateTime(2026, 7, 29, 18, 30, 0, DateTimeKind.Utc);

        var localDate = CaseInactivityAutomationSchedulePolicy.ResolveLastRunLocalDate(
            lastSuccessAtUtc,
            timeZone);

        Assert.Equal(new DateOnly(2026, 7, 30), localDate);
    }
}
