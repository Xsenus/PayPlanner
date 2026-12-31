using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Controllers.V2;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using Xunit;

namespace PayPlanner.Api.Tests;

public partial class CasesV2ControllerTests
{
    private const string EventCardUrl = "https://court.test/case/42";

    private static async Task<CourtRetentionSeed> SeedEventCardAsync(PaymentContext db, string url = "")
    {
        var seed = await SeedCourtRetentionAsync(db);
        var card = await db.ClientCases.SingleAsync(row => row.Id == seed.Cases[0]);
        card.CourtName = "Суд из карточки";
        card.CourtCaseNumber = "2-42/2026";
        card.Courtroom = "101";
        card.CourtUrl = url;
        // Neither a matching instance code nor a matching URL in another case is relevant.
        db.ClientCaseCourtInstances.Add(new ClientCaseCourtInstance
        {
            ClientCaseId = seed.Cases[1],
            Instance = "appeal",
            CourtUrl = EventCardUrl,
            CourtName = "Суд другого дела",
            CourtCaseNumber = "33-99/2026",
            Courtroom = "999",
        });
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        return seed;
    }

    private static CasesV2Controller.UpsertClientCaseCourtEventRequest EventInstanceRequest(string? instance)
        => new()
        {
            EventType = "hearing",
            Title = "Заседание по выбранной инстанции",
            ScheduledAt = DateTime.UnixEpoch.AddDays(15),
            CourtInstance = instance,
        };

    private static async Task<string> CourtEventSourcesAsync(PaymentContext db) => JsonSerializer.Serialize(new
    {
        Cards = await db.ClientCases.AsNoTracking().OrderBy(row => row.Id)
            .Select(row => new { row.Id, row.CourtName, row.CourtCaseNumber, row.Courtroom, row.CourtUrl }).ToArrayAsync(),
        Instances = await db.ClientCaseCourtInstances.AsNoTracking().OrderBy(row => row.Id)
            .Select(row => new { row.Id, row.ClientCaseId, row.Instance, row.CourtId, row.CourtName, row.CourtCaseNumber, row.Courtroom, row.CourtUrl }).ToArrayAsync(),
    });

    private static async Task<CasesV2Controller.ClientCaseCourtEventDto> SaveInstanceEventAsync(
        PaymentContext db, CourtRetentionSeed seed, bool update, CasesV2Controller.UpsertClientCaseCourtEventRequest request)
    {
        var id = seed.Cases[0];
        var sources = await CourtEventSourcesAsync(db);
        var controller = CreateController(db, seed.User,
            notificationService: NewCourtCoreNotifications(db), realtimePublisher: new CourtCoreRealtime(db));
        var action = update
            ? await controller.UpdateCourtEvent(id, seed.Event.Id, request, default)
            : await controller.CreateCourtEvent(id, request, default);
        var dto = Assert.IsType<CasesV2Controller.ClientCaseCourtEventDto>(update
            ? Assert.IsType<OkObjectResult>(action.Result).Value
            : Assert.IsType<CreatedResult>(action.Result).Value);

        if (update) Assert.Equal(seed.Event.Id, dto.Id);
        var stored = await db.ClientCaseCourtEvents.AsNoTracking().SingleAsync(row => row.Id == dto.Id && row.ClientCaseId == id);
        Assert.Equal((dto.CourtInstance, dto.CourtId, dto.CourtName, dto.CourtCaseNumber, dto.Courtroom),
            (stored.CourtInstance, stored.CourtId, stored.CourtName, stored.CourtCaseNumber, stored.Courtroom));
        Assert.Equal(sources, await CourtEventSourcesAsync(db));
        return dto;
    }

    [Theory]
    [InlineData(false, "first")]
    [InlineData(true, "first")]
    [InlineData(false, "appeal")]
    [InlineData(true, "appeal")]
    [InlineData(false, "cassation")]
    [InlineData(true, "cassation")]
    public async Task CourtEventInstance_UsesOnlyTheRequestedInstanceOfThisCase(bool update, string instance)
    {
        await using var db = await CreateContextAsync();
        var seed = await SeedEventCardAsync(db);
        var id = seed.Cases[0];
        db.ClientCaseCourtInstances.AddRange(
            new ClientCaseCourtInstance { ClientCaseId = id, Instance = "first", CourtName = "Районный суд", CourtCaseNumber = "2-11/2026", Courtroom = "11" },
            new ClientCaseCourtInstance { ClientCaseId = id, Instance = "appeal", CourtName = "Областной суд", CourtCaseNumber = "33-22/2026", Courtroom = "22" },
            new ClientCaseCourtInstance { ClientCaseId = id, Instance = "cassation", CourtName = "Кассационный суд", CourtCaseNumber = "88-33/2026", Courtroom = "33" });
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        var dto = await SaveInstanceEventAsync(db, seed, update, EventInstanceRequest(instance));

        Assert.Equal(instance, dto.CourtInstance);
        var expected = instance switch
        {
            "first" => ("Районный суд", "2-11/2026", "11"),
            "appeal" => ("Областной суд", "33-22/2026", "22"),
            _ => ("Кассационный суд", "88-33/2026", "33"),
        };
        Assert.Equal(expected, (dto.CourtName, dto.CourtCaseNumber, dto.Courtroom));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task CourtEventInstance_ExplicitEventValuesWinWithoutEditingTheInstance(bool update)
    {
        await using var db = await CreateContextAsync();
        var seed = await SeedEventCardAsync(db, EventCardUrl);
        db.ClientCaseCourtInstances.Add(new ClientCaseCourtInstance
        {
            ClientCaseId = seed.Cases[0],
            Instance = "appeal",
            CourtUrl = EventCardUrl,
            CourtName = "Областной суд",
            CourtCaseNumber = "33-22/2026",
            Courtroom = "22",
        });
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        var request = EventInstanceRequest("appeal");
        request.CourtName = "  Другой корпус  ";
        request.CourtCaseNumber = "  33-45/2026  ";
        request.Courtroom = "  45  ";

        var dto = await SaveInstanceEventAsync(db, seed, update, request);

        Assert.Equal(("appeal", "Другой корпус", "33-45/2026", "45"),
            (dto.CourtInstance, dto.CourtName, dto.CourtCaseNumber, dto.Courtroom));
    }

    private static async Task<CasesV2Controller.CaseCalendarEventDto> ReadInstanceCalendarAsync(
        PaymentContext db, CourtRetentionSeed seed, int eventId, DateTime scheduledAt)
    {
        var action = await CreateController(db, seed.User).GetCaseCalendarEvents(
            scheduledAt.AddDays(-1), scheduledAt.AddDays(1), clientCaseId: seed.Cases[0],
            responsibleUserId: null, includeTasks: false, ct: default, timeZoneId: "UTC");
        var events = Assert.IsAssignableFrom<IReadOnlyList<CasesV2Controller.CaseCalendarEventDto>>(
            Assert.IsType<OkObjectResult>(action.Result).Value);
        return Assert.Single(events, row => row.Kind == "court" && row.SourceId == eventId && row.ClientCaseId == seed.Cases[0]);
    }

    [Theory]
    [InlineData(false, "unique")]
    [InlineData(true, "unique")]
    [InlineData(false, "duplicate")]
    [InlineData(true, "duplicate")]
    [InlineData(false, "different")]
    [InlineData(true, "empty")]
    [InlineData(false, "missing")]
    [InlineData(true, "missing")]
    public async Task CourtEventInstance_OnlyUniqueNonemptySourceCanSupplyMissingAppealFields(bool update, string source)
    {
        await using var db = await CreateContextAsync();
        var seed = await SeedEventCardAsync(db, source == "empty" ? "" : EventCardUrl);
        db.ClientCaseCourtInstances.Add(new ClientCaseCourtInstance
        {
            ClientCaseId = seed.Cases[0],
            Instance = "first",
            CourtName = "Районный суд",
            CourtCaseNumber = "2-11/2026",
            Courtroom = "11",
            CourtUrl = source == "unique" ? "https://court.test/case/11" : EventCardUrl,
        });
        if (source != "missing")
            db.ClientCaseCourtInstances.Add(new ClientCaseCourtInstance
            {
                ClientCaseId = seed.Cases[0],
                Instance = "appeal",
                CourtUrl = source switch
                {
                    "empty" => "",
                    "different" => "https://court.test/case/22",
                    _ => EventCardUrl,
                },
            });
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        var dto = await SaveInstanceEventAsync(db, seed, update, EventInstanceRequest("appeal"));

        Assert.Equal("appeal", dto.CourtInstance);
        var expected = source == "unique" ? ("Суд из карточки", "2-42/2026", "101") : ("", "", "");
        Assert.Equal(expected, (dto.CourtName, dto.CourtCaseNumber, dto.Courtroom));
        var calendar = await ReadInstanceCalendarAsync(db, seed, dto.Id, dto.ScheduledAt);
        Assert.Equal(dto.CourtName, calendar.CourtName ?? "");
        Assert.Equal(dto.CourtCaseNumber, calendar.CourtCaseNumber ?? "");
    }

    [Fact]
    public async Task CourtEventInstance_CalendarFillsOnlyMissingFieldsOfHistoricalAppealFromItsOwnInstance()
    {
        await using var db = await CreateContextAsync();
        var seed = await SeedEventCardAsync(db);
        var existing = await db.ClientCaseCourtEvents.SingleAsync(row => row.Id == seed.Event.Id);
        existing.CourtInstance = "appeal";
        existing.CourtName = "Суд из события";
        existing.ScheduledAt = DateTime.UnixEpoch.AddDays(15);
        db.ClientCaseCourtInstances.Add(new ClientCaseCourtInstance
        {
            ClientCaseId = seed.Cases[0],
            Instance = "appeal",
            CourtName = "Областной суд",
            CourtCaseNumber = "33-22/2026",
        });
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        var calendar = await ReadInstanceCalendarAsync(db, seed, existing.Id, existing.ScheduledAt);

        Assert.Equal("Суд из события", calendar.CourtName);
        Assert.Equal("33-22/2026", calendar.CourtCaseNumber);
        Assert.Empty(await db.ClientCaseCourtEvents.Where(row => row.Id == existing.Id).Select(row => row.CourtCaseNumber).SingleAsync());
    }

    [Theory]
    [InlineData(false, "first")]
    [InlineData(true, "first")]
    [InlineData(false, "appeal")]
    [InlineData(true, "cassation")]
    public async Task CourtEventInstance_OnlyFirstCanUseLegacyCardWithoutStoredInstances(bool update, string instance)
    {
        await using var db = await CreateContextAsync();
        var seed = await SeedEventCardAsync(db);

        var dto = await SaveInstanceEventAsync(db, seed, update, EventInstanceRequest(instance));

        Assert.Equal(instance, dto.CourtInstance);
        var expected = instance == "first" ? ("Суд из карточки", "2-42/2026", "101") : ("", "", "");
        Assert.Equal(expected, (dto.CourtName, dto.CourtCaseNumber, dto.Courtroom));
    }

    [Fact]
    public async Task CourtEventInstance_UpdateWithoutCourtOrCodeKeepsExistingAppeal()
    {
        await using var db = await CreateContextAsync();
        var seed = await SeedEventCardAsync(db);
        var existing = await db.ClientCaseCourtEvents.SingleAsync(row => row.Id == seed.Event.Id);
        existing.CourtInstance = "appeal";
        db.ClientCaseCourtInstances.Add(new ClientCaseCourtInstance
        {
            ClientCaseId = seed.Cases[0],
            Instance = "appeal",
            CourtName = "Областной суд",
            CourtCaseNumber = "33-22/2026",
            Courtroom = "22",
        });
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        var dto = await SaveInstanceEventAsync(db, seed, true, EventInstanceRequest(null));

        Assert.Equal(("appeal", "Областной суд", "33-22/2026", "22"),
            (dto.CourtInstance, dto.CourtName, dto.CourtCaseNumber, dto.Courtroom));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task CourtEventInstance_UpdateOmittingBothSelectorsRetainsDirectoryCourtUntilExplicitDetach(bool detach)
    {
        await using var db = await CreateContextAsync();
        var seed = await SeedEventCardAsync(db, EventCardUrl);
        var original = new ClientCaseCourt { Name = "Суд заседания", Instance = "appeal" };
        var another = new ClientCaseCourt { Name = "Другой суд апелляции", Instance = "appeal" };
        db.ClientCaseCourts.AddRange(original, another);
        await db.SaveChangesAsync();
        var existing = await db.ClientCaseCourtEvents.SingleAsync(row => row.Id == seed.Event.Id);
        existing.CourtInstance = "appeal";
        existing.CourtId = original.Id;
        existing.CourtName = original.Name;
        db.ClientCaseCourtInstances.Add(new ClientCaseCourtInstance
        {
            ClientCaseId = seed.Cases[0],
            Instance = "appeal",
            CourtUrl = EventCardUrl,
            CourtId = another.Id,
            CourtName = another.Name,
            CourtCaseNumber = "33-22/2026",
            Courtroom = "22",
        });
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        var request = EventInstanceRequest(detach ? "appeal" : null);

        var dto = await SaveInstanceEventAsync(db, seed, true, request);

        Assert.Equal("appeal", dto.CourtInstance);
        if (detach)
        {
            Assert.Null(dto.CourtId);
            return;
        }
        Assert.Equal(original.Id, dto.CourtId);
        Assert.Equal(original.Name, dto.CourtName);
        Assert.Empty(dto.CourtCaseNumber);
        Assert.Empty(dto.Courtroom);
        var calendar = await ReadInstanceCalendarAsync(db, seed, dto.Id, dto.ScheduledAt);
        Assert.Equal(original.Name, calendar.CourtName);
        Assert.True(string.IsNullOrEmpty(calendar.CourtCaseNumber));
    }

    [Fact]
    public async Task CourtEventInstance_CreateInfersCodeFromDirectoryWithoutCopyingAnotherInstance()
    {
        await using var db = await CreateContextAsync();
        var seed = await SeedEventCardAsync(db, EventCardUrl);
        var court = new ClientCaseCourt { Name = "Суд из справочника", Instance = "appeal", IsActive = true };
        db.ClientCaseCourts.Add(court);
        db.ClientCaseCourtInstances.Add(new ClientCaseCourtInstance
        {
            ClientCaseId = seed.Cases[0],
            Instance = "first",
            CourtUrl = EventCardUrl,
            CourtName = "Районный суд",
            CourtCaseNumber = "2-11/2026",
            Courtroom = "11",
        });
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        var request = EventInstanceRequest(null);
        request.CourtId = court.Id;

        var dto = await SaveInstanceEventAsync(db, seed, false, request);

        Assert.Equal(court.Id, dto.CourtId);
        Assert.Equal(("appeal", court.Name, "", ""), (dto.CourtInstance, dto.CourtName, dto.CourtCaseNumber, dto.Courtroom));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task CourtEventInstance_MismatchedDirectoryCourtRejectsEntireWrite(bool update)
    {
        await using var db = await CreateContextAsync();
        var graph = await SeedCourtGraphAsync(db);
        var seed = graph.Base.Base;
        var request = CourtGraphEventRequest(graph);
        request.CourtInstance = "appeal";
        var before = await CourtGraphSnapshotAsync(db);
        var notifications = NewCourtCoreNotifications(db);
        var realtime = new CourtCoreRealtime(db);
        var controller = CreateController(db, seed.User, notificationService: notifications, realtimePublisher: realtime);

        var action = update
            ? await controller.UpdateCourtEvent(seed.Cases[0], seed.Event.Id, request, default)
            : await controller.CreateCourtEvent(seed.Cases[0], request, default);

        Assert.IsType<BadRequestObjectResult>(action.Result);
        Assert.Null(db.Database.CurrentTransaction);
        Assert.Equal(before, await CourtGraphSnapshotAsync(db));
        Assert.Equal(0, ((CourtCoreNotifications)(object)notifications).Calls);
        Assert.Equal(0, realtime.Calls);
    }
}
