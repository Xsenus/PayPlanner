using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.DependencyInjection;
using PayPlanner.Api.Controllers.V2;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services;
using Xunit;
using static PayPlanner.Api.Controllers.V2.CasesV2Controller;

namespace PayPlanner.Api.Tests;

public partial class CasesV2ControllerTests
{
    // At this UTC instant Novosibirsk is already on the following date.
    private sealed class TomorrowClock : TimeProvider
    {
        public DateTimeOffset Now { get; set; } = new(2026, 9, 22, 17, 30, 0, TimeSpan.Zero);
        public override DateTimeOffset GetUtcNow() => Now;
    }

    private static readonly DateTime TomorrowStartUtc = new(2026, 9, 23, 17, 0, 0, DateTimeKind.Utc);
    private static readonly DateTime TomorrowAllDay = new(2026, 9, 24);

    private static ServiceProvider TomorrowServices(TomorrowClock clock) => new ServiceCollection()
        .AddSingleton<TimeProvider>(clock)
        .AddSingleton<IDataProtectionProvider>(new EphemeralDataProtectionProvider())
        .BuildServiceProvider();

    private static CasesV2Controller TomorrowController(PaymentContext db, User actor, IServiceProvider services)
    {
        var controller = CreateController(db, actor);
        controller.HttpContext.RequestServices = services;
        return controller;
    }

    private static async Task<User> TomorrowActorAsync(PaymentContext db, string scope = DataVisibilityScope.Own)
    {
        var user = await CreateUserAsync(db, "hearings@example.test", "Юрист", scope);
        db.UserSettings.Add(new UserSetting
        {
            UserId = user.Id,
            Key = CalendarTimeZoneHelper.UserTimeZoneSettingKey,
            Value = "Asia/Novosibirsk",
        });
        await db.SaveChangesAsync();
        return user;
    }

    private static ClientCase TomorrowCase(User actor, string title, DateTime? next = null) => new()
    {
        Client = new Client { Name = "Учебный клиент", IsActive = true, ResponsibleUserId = actor.Id },
        Title = title,
        Status = ClientCaseStatus.Open,
        ResponsibleUserId = actor.Id,
        NextHearingAt = next,
    };

    private static async Task<CourtTomorrowHearingsPageDto> TomorrowPageAsync(
        PaymentContext db, User actor, IServiceProvider services, string? cursor = null)
    {
        var response = await TomorrowController(db, actor, services).GetTomorrowCourtHearingsPage(cursor);
        return Assert.IsType<CourtTomorrowHearingsPageDto>(Assert.IsType<OkObjectResult>(response.Result).Value);
    }

    [Fact]
    public async Task TomorrowCourtHearings_Page_MergesBothSourcesBeforeLimitAndResumesInsideTies()
    {
        await using var db = await CreateContextAsync();
        using var services = TomorrowServices(new TomorrowClock());
        var actor = await TomorrowActorAsync(db);
        var firstLegacy = TomorrowCase(actor, "Первое", TomorrowStartUtc);
        var allDay = TomorrowCase(actor, "Весь день");
        allDay.CourtEvents.Add(new ClientCaseCourtEvent { AllDay = true, ScheduledAt = TomorrowAllDay });
        db.ClientCases.AddRange(firstLegacy, allDay);
        await db.SaveChangesAsync();

        // More than six timed events precede the all-day value in raw timestamp order.
        // The later legacy date on this same case must stay hidden on every page.
        var tied = TomorrowCase(actor, "Несколько заседаний", TomorrowStartUtc.AddHours(2));
        for (var i = 0; i < 7; i++)
            tied.CourtEvents.Add(new ClientCaseCourtEvent { ScheduledAt = TomorrowStartUtc, Courtroom = $"Зал {i}" });
        db.ClientCases.Add(tied);
        await db.SaveChangesAsync();
        var events = tied.CourtEvents.OrderBy(item => item.Id).ToArray();
        var tail = Enumerable.Range(0, 6).Select(i => TomorrowCase(actor, $"Дело {i}", TomorrowStartUtc)).ToArray();
        db.ClientCases.AddRange(tail);
        db.ClientCases.AddRange(TomorrowCase(actor, "Вчера", TomorrowStartUtc.AddSeconds(-1)),
            TomorrowCase(actor, "Послезавтра", TomorrowStartUtc.AddDays(1)));
        db.TaskJournalItems.Add(new TaskJournalItem
        {
            ClientCaseId = tied.Id,
            Title = "Подготовиться",
            ObjectName = tied.Title,
            Type = "courtHearing",
            Status = "done",
            DueAt = TomorrowStartUtc.AddDays(-3),
            TagsJson = $"[\"case-deadline\",\"case-deadline:court-event-{events[3].Id}\"]",
        });
        await db.SaveChangesAsync();

        var first = await TomorrowPageAsync(db, actor, services);
        Assert.Equal("2026-09-24", first.Date);
        Assert.Equal(5, first.Items.Count);
        Assert.True(first.Items[0].AllDay);
        Assert.Equal(firstLegacy.Id, first.Items[1].CaseId);
        Assert.NotNull(first.NextCursor);
        var original = await TomorrowController(db, actor, services).GetTomorrowCourtHearings();
        var oldRows = Assert.IsAssignableFrom<IReadOnlyList<CourtTomorrowHearingDto>>(
            Assert.IsType<OkObjectResult>(original.Result).Value);
        Assert.Equal(first.Items.Select(Key), oldRows.Select(Key));

        var second = await TomorrowPageAsync(db, actor, services, first.NextCursor);
        Assert.Equal(5, second.Items.Count);
        Assert.True(second.Items[0].DocumentsPrepared);
        Assert.False(second.Items[1].DocumentsPrepared);
        Assert.NotNull(second.NextCursor);
        var repeat = await TomorrowPageAsync(db, actor, services, first.NextCursor);
        Assert.Equal(second.Items.Select(Key), repeat.Items.Select(Key));
        var third = await TomorrowPageAsync(db, actor, services, second.NextCursor);
        Assert.Equal(5, third.Items.Count);
        Assert.Null(third.NextCursor);
        var json = JsonSerializer.SerializeToElement(third, new JsonSerializerOptions(JsonSerializerDefaults.Web)
        {
            DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
        });
        Assert.Equal(JsonValueKind.Null, json.GetProperty("nextCursor").ValueKind);
        var expected = new[] { (allDay.Id, allDay.CourtEvents.Single().Id), (firstLegacy.Id, 0) }
            .Concat(events.Select(item => (tied.Id, item.Id)))
            .Concat(tail.OrderBy(item => item.Id).Select(item => (item.Id, 0)));
        Assert.Equal(expected, first.Items.Concat(second.Items).Concat(third.Items).Select(Key));

        static (int, int) Key(CourtTomorrowHearingDto row) => (row.CaseId, row.CourtEventId ?? 0);
    }

    [Fact]
    public async Task TomorrowCourtHearings_Page_AllDayCursorRechecksVisibilityAndSkipsWithdrawnEvents()
    {
        await using var db = await CreateContextAsync();
        using var services = TomorrowServices(new TomorrowClock());
        var actor = await TomorrowActorAsync(db, DataVisibilityScope.All);
        var colleague = await CreateUserAsync(db, "other@example.test", "Коллега");
        var own = TomorrowCase(actor, "Весь день");
        for (var i = 0; i < 6; i++)
            own.CourtEvents.Add(new ClientCaseCourtEvent { AllDay = true, ScheduledAt = TomorrowAllDay });
        db.ClientCases.Add(own);
        await db.SaveChangesAsync();
        var foreign = TomorrowCase(colleague, "Чужое");
        foreign.CourtEvents.Add(new ClientCaseCourtEvent { AllDay = true, ScheduledAt = TomorrowAllDay });
        var timed = TomorrowCase(actor, "Точное время", TomorrowStartUtc);
        db.ClientCases.AddRange(foreign, timed);
        await db.SaveChangesAsync();

        var first = await TomorrowPageAsync(db, actor, services);
        Assert.NotNull(first.NextCursor);
        var full = await TomorrowPageAsync(db, actor, services, first.NextCursor);
        Assert.Equal(new[] { own.Id, foreign.Id, timed.Id }, full.Items.Select(item => item.CaseId));
        own.CourtEvents.MinBy(item => item.Id)!.MovementStatus = "cancelled";
        await GrantSectionPermissionAsync(db, actor, RolePermissionCatalog.Cases, viewScope: DataVisibilityScope.Own);
        var restricted = await TomorrowPageAsync(db, actor, services, first.NextCursor);
        Assert.Equal(new[] { own.Id, timed.Id }, restricted.Items.Select(item => item.CaseId));
        Assert.Null(restricted.NextCursor);
        own.CourtEvents.MaxBy(item => item.Id)!.MovementStatus = "archived";
        timed.Status = ClientCaseStatus.Closed;
        await db.SaveChangesAsync();
        var empty = await TomorrowPageAsync(db, actor, services, first.NextCursor);
        Assert.Empty(empty.Items);
        Assert.Null(empty.NextCursor);
        await GrantSectionPermissionAsync(db, actor, RolePermissionCatalog.Cases, canView: false);
        var denied = await TomorrowController(db, actor, services).GetTomorrowCourtHearingsPage(first.NextCursor);
        Assert.IsType<ForbidResult>(denied.Result);
    }

    [Fact]
    public async Task TomorrowCourtHearings_Page_RejectsInvalidForeignAndExpiredCursors()
    {
        await using var db = await CreateContextAsync();
        var clock = new TomorrowClock();
        using var services = TomorrowServices(clock);
        var actor = await TomorrowActorAsync(db);
        var other = await CreateUserAsync(db, "different@example.test", "Другой юрист");
        db.UserSettings.Add(new UserSetting
        {
            UserId = other.Id,
            Key = CalendarTimeZoneHelper.UserTimeZoneSettingKey,
            Value = "Asia/Novosibirsk",
        });
        db.ClientCases.AddRange(Enumerable.Range(0, 6).Select(i => TomorrowCase(actor, $"Дело {i}", TomorrowStartUtc)));
        await db.SaveChangesAsync();
        var cursor = Assert.IsType<string>((await TomorrowPageAsync(db, actor, services)).NextCursor);
        foreach (var invalid in new[] { "", "%", new string('x', 513), cursor[..^6] })
        {
            var result = await TomorrowController(db, actor, services).GetTomorrowCourtHearingsPage(invalid);
            Assert.IsType<BadRequestObjectResult>(result.Result);
        }
        var duplicate = TomorrowController(db, actor, services);
        duplicate.Request.QueryString = new QueryString("?cursor=a&cursor=b");
        Assert.IsType<BadRequestObjectResult>((await duplicate.GetTomorrowCourtHearingsPage(cursor)).Result);
        var foreign = await TomorrowController(db, other, services).GetTomorrowCourtHearingsPage(cursor);
        Assert.IsType<BadRequestObjectResult>(foreign.Result);
        clock.Now = clock.Now.AddDays(1);
        var expired = await TomorrowController(db, actor, services).GetTomorrowCourtHearingsPage(cursor);
        Assert.IsType<BadRequestObjectResult>(expired.Result);
    }
}
