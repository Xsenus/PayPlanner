using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services.Postal;
using Xunit;
using static PayPlanner.Api.Controllers.V2.CasesV2Controller;

namespace PayPlanner.Api.Tests;

public partial class CasesV2ControllerTests
{
    private static JournalCommand TrackingRequest() => PostalCommand() with
    {
        Direction = "unspecified",
        ItemType = "unspecified",
        Subject = null,
        Correspondent = null,
        Status = "tracking"
    };

    private sealed class PostalClock : TimeProvider
    {
        public DateTimeOffset Now { get; set; } = JournalDate.AddDays(1);
        public override DateTimeOffset GetUtcNow() => Now;
    }

    private sealed class PostalStub(Func<string, Task<IReadOnlyList<PostalOperation>>> get) : IRussianPostClient
    {
        public List<string> Numbers { get; } = [];
        public Task<IReadOnlyList<PostalOperation>> GetHistoryAsync(string number, CancellationToken ct)
        {
            Numbers.Add(number);
            return get(number);
        }
    }

    private static PostalTrackingOptions PostalOptions() => new() { Enabled = true, Login = "test", Password = "test" };

    [Fact]
    public async Task PostalTracking_RequiresValidNumberAndRejectsSpoofedStatusesWithoutWeakeningManualEntries()
    {
        await using var db = await CreateContextAsync();
        var (owner, id) = await JournalCaseAsync(db);
        var controller = CreateController(db, owner);
        var command = TrackingRequest();
        foreach (var invalid in new[]
        {
            command with { TrackingNumber = null },
            command with { TrackingNumber = "ſA123456789RU" },
            command with { TrackingNumber = "https://example.org/tracking#12345678901234" },
            command with { Direction = "unknown" },
            command with { Status = "delivered" },
            command with { Status = "accepted" },
            command with { Status = "received", Note = "Попытка" },
            command with { Subject = new string('а', 501) },
            command with { Correspondent = new string('б', 251) }
        })
            Assert.IsType<BadRequestObjectResult>(await controller.SaveCaseJournal(id, "postal", invalid));
        Assert.False(await db.CaseJournalEntries.AnyAsync());
        var saved = SavedRevision(await controller.SaveCaseJournal(id, "postal", command));
        Assert.Equal("RA123456789RU", saved.TrackingNumber);
        Assert.Equal("", saved.Correspondent);
        Assert.Equal("", saved.Subject);
        var page = ReadJournal(await controller.GetCaseJournal(id, "postal", status: "tracking", direction: "unspecified"));
        Assert.False(page.TrackingAvailable);
        Assert.Equal(saved.Id, Assert.Single(page.Items).Id);
        Assert.Equal(saved.Id, SavedRevision(await controller.SaveCaseJournal(id, "postal", command)).Id);
        var update = command with { OperationId = Guid.NewGuid(), EntryId = saved.EntryId, ExpectedVersion = 1, Subject = "Повестка" };
        Assert.IsType<BadRequestObjectResult>(await controller.SaveCaseJournal(id, "postal", update with { Status = "delivered" }));
        Assert.IsType<BadRequestObjectResult>(await controller.SaveCaseJournal(id, "postal", update with { TrackingNumber = "12345678901234" }));
        var changed = SavedRevision(await controller.SaveCaseJournal(id, "postal", update));
        Assert.Equal("Повестка", changed.Subject);
        Assert.Equal(2, changed.Version);
        Assert.Equal("tracking", changed.Status);
    }

    [Fact]
    public async Task PostalTracking_CarrierHistoryPreservesCaseDetailsNotifiesOnceAndStopsAfterDelivery()
    {
        await using var db = await CreateContextAsync();
        var (owner, id) = await JournalCaseAsync(db);
        var controller = CreateController(db, owner);
        var saved = SavedRevision(await controller.SaveCaseJournal(id, "postal", TrackingRequest() with { Subject = "Доверенность" }));
        var history = new List<PostalOperation>
        {
            new(JournalDate.AddDays(-1), "accepted", "Принято"),
            new(JournalDate.AddHours(-2), "transit", "В пути"),
            new(JournalDate.AddHours(-1), "transit", "В пути"),
            new(JournalDate, "ready", "В отделении")
        };
        var clock = new PostalClock();
        var carrier = new PostalStub(number =>
        {
            Assert.Null(db.Database.CurrentTransaction);
            return Task.FromResult<IReadOnlyList<PostalOperation>>(history);
        });
        var processor = new PostalTrackingProcessor(db, carrier, Options.Create(PostalOptions()), CreateNotificationService(db), clock);
        await processor.PollAsync(default);
        await processor.PollAsync(default);
        Assert.Single(carrier.Numbers);
        var rows = ReadJournal(await controller.GetCaseJournal(id, "postal", entryId: saved.EntryId)).Items;
        Assert.Equal(new[] { "ready", "transit", "accepted", "tracking" }, rows.Select(x => x.Status));
        Assert.All(rows, row => Assert.Equal("Доверенность", row.Subject));
        Assert.Equal("Почта России", rows[0].AuthorName);
        Assert.Equal(JournalDate.AddDays(-1), rows[2].OccurredAt);
        Assert.Equal(1, await db.UserNotifications.CountAsync(x => x.RecipientUserId == owner.Id));
        var update = TrackingRequest() with
        {
            EntryId = saved.EntryId,
            ExpectedVersion = 4,
            Subject = "Доверенность",
            OccurredAt = JournalDate.AddMinutes(10)
        };
        Assert.IsType<BadRequestObjectResult>(await controller.SaveCaseJournal(id, "postal", update));
        var edited = SavedRevision(await controller.SaveCaseJournal(id, "postal", update with { Status = "ready" }));
        Assert.Equal(rows[0].OccurredAt, edited.OccurredAt);
        clock.Now = clock.Now.AddMinutes(16);
        await processor.PollAsync(default);
        Assert.Equal(5, await db.CaseJournalRevisions.CountAsync());
        history.Add(new(JournalDate.AddHours(4), "delivered", "Вручено"));
        clock.Now = clock.Now.AddMinutes(16);
        await processor.PollAsync(default);
        Assert.Equal("delivered", Assert.Single(ReadJournal(await controller.GetCaseJournal(id, "postal")).Items).Status);
        Assert.Equal(2, await db.UserNotifications.CountAsync(x => x.RecipientUserId == owner.Id));
        clock.Now = clock.Now.AddMinutes(16);
        await processor.PollAsync(default);
        Assert.Equal(3, carrier.Numbers.Count);
    }

    [Fact]
    public async Task PostalTracking_DisabledConfigurationManualAndStaleEntriesNeverReceiveAutomaticEvents()
    {
        await using var db = await CreateContextAsync();
        var (owner, id) = await JournalCaseAsync(db);
        var controller = CreateController(db, owner);
        var manual = SavedRevision(await controller.SaveCaseJournal(id, "postal", PostalCommand()));
        var options = PostalOptions();
        var clock = new PostalClock();
        var enrollment = TrackingRequest() with { TrackingNumber = "12345678901234" };
        var carrier = new PostalStub(async number =>
        {
            Assert.Equal(enrollment.TrackingNumber, number);
            var entry = await db.CaseJournalEntries.SingleAsync(x => x.NumberKey == number);
            SavedRevision(await controller.SaveCaseJournal(id, "postal", PostalCommand() with
            {
                EntryId = entry.Id,
                ExpectedVersion = 1,
                TrackingNumber = number,
                OccurredAt = JournalDate.AddMinutes(1)
            }));
            return [new PostalOperation(JournalDate, "delivered", "Вручено")];
        });
        var processor = new PostalTrackingProcessor(db, carrier, Options.Create(options), CreateNotificationService(db), clock);
        await processor.PollAsync(default);
        var tracked = SavedRevision(await controller.SaveCaseJournal(id, "postal", enrollment));
        options.Enabled = false;
        await processor.PollAsync(default);
        options.Enabled = true;
        options.Password = "";
        await processor.PollAsync(default);
        Assert.Empty(carrier.Numbers);
        options.Password = "test";
        await processor.PollAsync(default);
        clock.Now = clock.Now.AddHours(1);
        await processor.PollAsync(default);
        Assert.Single(carrier.Numbers);
        Assert.Equal(1, await db.CaseJournalRevisions.CountAsync(x => x.EntryId == manual.EntryId));
        Assert.Equal(2, await db.CaseJournalRevisions.CountAsync(x => x.EntryId == tracked.EntryId));
        Assert.False(await db.CaseJournalRevisions.AnyAsync(x => x.Status == "delivered"));
        Assert.False(await db.UserNotifications.AnyAsync());
    }

    [Fact]
    public async Task PostalTracking_PauseRetainsNumberHistoryAndStatusUntilExplicitResume()
    {
        await using var db = await CreateContextAsync();
        var (owner, id) = await JournalCaseAsync(db);
        var controller = CreateController(db, owner);
        var initial = TrackingRequest();
        Assert.IsType<BadRequestObjectResult>(await controller.SaveCaseJournal(id, "postal", initial with { TrackingPaused = true }));
        var first = SavedRevision(await controller.SaveCaseJournal(id, "postal", initial));
        var pause = TrackingRequest() with { EntryId = first.EntryId, ExpectedVersion = 1, TrackingPaused = true };
        var paused = SavedRevision(await controller.SaveCaseJournal(id, "postal", pause));
        Assert.True(paused.TrackingPaused);
        Assert.Equal(first.OccurredAt, paused.OccurredAt);
        Assert.Equal(first.TrackingNumber, paused.TrackingNumber);
        Assert.Equal("tracking", paused.Status);
        Assert.Equal("", paused.Subject);
        Assert.Equal(paused, SavedRevision(await controller.SaveCaseJournal(id, "postal", pause)));
        Assert.IsType<ConflictObjectResult>(await controller.SaveCaseJournal(id, "postal", pause with { TrackingPaused = false }));

        var clock = new PostalClock();
        var carrier = new PostalStub(_ => Task.FromResult<IReadOnlyList<PostalOperation>>([
            new(JournalDate.AddHours(2), "failedAttempt", "Неудачная попытка вручения")]));
        var processor = new PostalTrackingProcessor(db, carrier, Options.Create(PostalOptions()), CreateNotificationService(db), clock);
        await processor.PollAsync(default);
        var edit = TrackingRequest() with { EntryId = first.EntryId, ExpectedVersion = 2, Subject = "Уточнённая тема" };
        var edited = SavedRevision(await controller.SaveCaseJournal(id, "postal", edit));
        Assert.True(edited.TrackingPaused);
        await processor.PollAsync(default);
        Assert.Empty(carrier.Numbers);
        Assert.Empty(await db.UserNotifications.ToListAsync());
        var resume = edit with { OperationId = Guid.NewGuid(), ExpectedVersion = 3, TrackingPaused = false };
        Assert.IsType<BadRequestObjectResult>(await controller.SaveCaseJournal(id, "postal", resume with { Status = "ready" }));
        var active = SavedRevision(await controller.SaveCaseJournal(id, "postal", resume));
        Assert.False(active.TrackingPaused);
        await processor.PollAsync(default);
        Assert.Single(carrier.Numbers);
        var current = Assert.Single(ReadJournal(await controller.GetCaseJournal(id, "postal")).Items);
        Assert.Equal("failedAttempt", current.Status);
        var stop = resume with
        {
            OperationId = Guid.NewGuid(),
            ExpectedVersion = current.Version,
            TrackingPaused = true,
            Status = current.Status,
            Note = current.Note
        };
        var stopped = SavedRevision(await controller.SaveCaseJournal(id, "postal", stop));
        Assert.Equal(current.Status, stopped.Status);
        Assert.Equal(current.Note, stopped.Note);
        Assert.Equal(current.OccurredAt, stopped.OccurredAt);
        Assert.Equal(edit.Subject, stopped.Subject);
        Assert.True(stopped.TrackingPaused);
        Assert.Equal(stopped, Assert.Single(ReadJournal(await controller.GetCaseJournal(id, "postal", status: current.Status)).Items));
        var history = ReadJournal(await controller.GetCaseJournal(id, "postal", entryId: first.EntryId));
        Assert.Equal(6, history.Total);
        Assert.Equal(3, history.Items.Count(x => x.TrackingPaused));
        clock.Now = clock.Now.AddDays(1);
        await processor.PollAsync(default);
        Assert.Single(carrier.Numbers);
        Assert.Single(await db.UserNotifications.Where(x => x.RecipientUserId == owner.Id).ToListAsync());
        Assert.All(PostalStatuses.Active, status => Assert.InRange(PostalStatuses.PausedCode(status).Length, 1, 16));
    }

    [Fact]
    public async Task PostalTracking_PauseWhileRequestIsInFlightDiscardsLateDeliveryAndDoesNotNotify()
    {
        await using var db = await CreateContextAsync();
        var (owner, id) = await JournalCaseAsync(db);
        var controller = CreateController(db, owner);
        var first = SavedRevision(await controller.SaveCaseJournal(id, "postal", TrackingRequest()));
        var pause = TrackingRequest() with { EntryId = first.EntryId, ExpectedVersion = 1, TrackingPaused = true };
        var clock = new PostalClock();
        var carrier = new PostalStub(async _ =>
        {
            Assert.True(SavedRevision(await controller.SaveCaseJournal(id, "postal", pause)).TrackingPaused);
            return [new PostalOperation(JournalDate.AddHours(3), "delivered", "Вручено")];
        });
        var processor = new PostalTrackingProcessor(db, carrier, Options.Create(PostalOptions()), CreateNotificationService(db), clock);
        await processor.PollAsync(default);
        clock.Now = clock.Now.AddDays(1);
        await processor.PollAsync(default);
        Assert.Single(carrier.Numbers);
        Assert.Equal(2, await db.CaseJournalRevisions.CountAsync());
        Assert.False(await db.UserNotifications.AnyAsync());
        Assert.True(Assert.Single(ReadJournal(await controller.GetCaseJournal(id, "postal")).Items).TrackingPaused);
        Assert.IsType<ConflictObjectResult>(await controller.SaveCaseJournal(id, "postal", pause with { OperationId = Guid.NewGuid() }));
    }

    [Fact]
    public async Task PostalTracking_FailedCallConsumesSlotAndReturnDoesNotMarkAddresseeAsDelivered()
    {
        await using var db = await CreateContextAsync();
        var (owner, id) = await JournalCaseAsync(db);
        var controller = CreateController(db, owner);
        SavedRevision(await controller.SaveCaseJournal(id, "postal", TrackingRequest()));
        var other = SavedRevision(await controller.SaveCaseJournal(id, "postal", TrackingRequest() with { TrackingNumber = "12345678901234" }));
        var clock = new PostalClock();
        var carrier = new PostalStub(number => number == other.TrackingNumber
            ? Task.FromResult<IReadOnlyList<PostalOperation>>([
                new(JournalDate, "returning", "Возврат"),
                new(JournalDate.AddHours(1), "transit", "В пути"),
                new(JournalDate.AddHours(2), "delivered", "Вручено"),
                new(JournalDate.AddHours(3), "returned", "Возвращено")])
            : throw new TimeoutException());
        var processor = new PostalTrackingProcessor(db, carrier, Options.Create(PostalOptions()), CreateNotificationService(db), clock);
        await Assert.ThrowsAsync<TimeoutException>(() => processor.PollAsync(default));
        await processor.PollAsync(default);
        Assert.Single(carrier.Numbers);
        Assert.Equal(2, await db.CaseJournalRevisions.CountAsync());
        clock.Now = clock.Now.AddMinutes(15);
        await processor.PollAsync(default);
        Assert.Equal(2, carrier.Numbers.Count);
        var rows = ReadJournal(await controller.GetCaseJournal(id, "postal", entryId: other.EntryId));
        Assert.Equal(new[] { "returned", "returning", "tracking" }, rows.Items.Select(x => x.Status));
    }
}
