using System.Net;
using System.Net.Http.Json;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Storage;
using Xunit;
using static PayPlanner.Api.Controllers.V2.CasesV2Controller;

namespace PayPlanner.Api.Tests;

public partial class CasesV2ControllerTests
{
    private static readonly DateTime JournalDate = new(2026, 12, 10, 15, 30, 0, DateTimeKind.Utc);

    private static JournalCommand PostalCommand() => new()
    {
        OperationId = Guid.NewGuid(),
        OccurredAt = JournalDate,
        Direction = "outgoing",
        ItemType = "letter",
        Correspondent = "Районный суд",
        Subject = "Заявление о пересмотре",
        TrackingNumber = "ra 123456789 ru",
        Status = "sent"
    };

    private static JournalCommand EnforcementCommand() => new()
    {
        OperationId = Guid.NewGuid(),
        OccurredAt = JournalDate,
        ProceedingNumber = "123/26/54001-ИП",
        Department = "Районный отдел",
        Officer = "Иванов А.",
        Debtor = "Тестовый должник",
        Action = "Возбуждено производство",
        Amount = 2500.15m,
        Balance = 2500.15m,
        Status = "opened"
    };

    private static async Task<(User Owner, int Id)> JournalCaseAsync(PaymentContext db)
    {
        var owner = await CreateUserAsync(db, "journal-owner@example.test", "Юрист");
        var item = new ClientCase
        {
            Client = new Client { Name = "Клиент", ResponsibleUserId = owner.Id, IsActive = true },
            ResponsibleUserId = owner.Id,
            Title = "Дело с журналом",
            Status = ClientCaseStatus.Open
        };
        db.ClientCases.Add(item);
        await db.SaveChangesAsync();
        return (owner, item.Id);
    }

    private static JournalRow SavedRevision(IActionResult result)
        => Assert.IsType<JournalRow>(Assert.IsType<OkObjectResult>(result).Value);

    private static JournalPage ReadJournal(ActionResult<JournalPage> response)
        => Assert.IsType<JournalPage>(Assert.IsType<OkObjectResult>(response.Result).Value);

    [Fact]
    public async Task CaseJournal_HttpContractRequiresAuthenticationAndRejectsForgedServerFields()
    {
        await using var db = await CreateContextAsync();
        var (owner, id) = await JournalCaseAsync(db);
        using var server = ConfirmationServer(db, owner);
        using var browser = server.CreateClient();
        var path = $"/api/v2/cases/{id}/journals/postal";
        using var anonymous = await browser.GetAsync(path);
        Assert.Equal(HttpStatusCode.Unauthorized, anonymous.StatusCode);
        browser.DefaultRequestHeaders.Add("X-Confirmation-User", owner.Id.ToString());
        var mail = new
        {
            operationId = Guid.NewGuid(),
            occurredAt = "2026-12-11T11:30:00.000Z",
            status = "registered",
            direction = "incoming",
            itemType = "letter",
            subject = "Опись",
            correspondent = "Канцелярия"
        };
        using var spoofed = await browser.PostAsJsonAsync(path, new
        {
            mail.operationId,
            mail.occurredAt,
            mail.status,
            mail.direction,
            mail.itemType,
            mail.subject,
            mail.correspondent,
            authorName = "Чужой пользователь"
        });
        Assert.Equal(HttpStatusCode.BadRequest, spoofed.StatusCode);
        using var response = await browser.PostAsJsonAsync(path, mail);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var stored = await response.Content.ReadFromJsonAsync<JournalRow>();
        Assert.NotNull(stored);
        Assert.Equal(owner.FullName, stored.AuthorName);
        Assert.Equal(1, stored.Version);
        Assert.Equal(DateTimeKind.Utc, stored.OccurredAt.Kind);
        using var read = await browser.GetAsync($"{path}?page=1&pageSize=20&order=desc&entryId={stored.EntryId}");
        Assert.Equal(HttpStatusCode.OK, read.StatusCode);
        Assert.True(read.Headers.CacheControl?.NoStore);
        var content = await read.Content.ReadAsStringAsync();
        Assert.DoesNotContain("requestHash", content, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("searchText", content, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain(mail.operationId.ToString(), content, StringComparison.OrdinalIgnoreCase);
        var history = await read.Content.ReadFromJsonAsync<JournalPage>();
        Assert.NotNull(history);
        Assert.Equal(stored, Assert.Single(history.Items));
    }

    [Fact]
    public async Task CaseJournal_RejectsIncompleteOrMisleadingEventsBeforeWriting()
    {
        await using var db = await CreateContextAsync();
        var (owner, id) = await JournalCaseAsync(db);
        await GrantSectionPermissionAsync(db, owner, RolePermissionCatalog.Payments);
        var controller = CreateController(db, owner);
        var postal = PostalCommand();
        JournalCommand[] invalidMail =
        [
            postal with { TrackingNumber = "1234" },
            postal with { TrackingNumber = "РА123456789RU" },
            postal with { Direction = "unknown" },
            postal with { ItemType = "unknown" },
            postal with { Status = "received" },
            postal with { Status = "error", Note = " " },
            postal with { OperationId = Guid.Empty },
            postal with { OccurredAt = DateTime.SpecifyKind(JournalDate, DateTimeKind.Unspecified) },
            postal with { ExpectedVersion = 2 },
            postal with { Correspondent = " " },
            postal with { Subject = new string('x', 501) },
            postal with { Note = "bad\0note" },
            postal with { Amount = 50 }
        ];
        foreach (var invalid in invalidMail)
            Assert.IsType<BadRequestObjectResult>(await controller.SaveCaseJournal(id, "postal", invalid));

        var enforcement = EnforcementCommand();
        JournalCommand[] invalidProceedings =
        [
            enforcement with { ProceedingNumber = " " },
            enforcement with { Status = "sent" },
            enforcement with { Amount = null },
            enforcement with { Balance = -0.01m },
            enforcement with { Amount = 1000000000000m },
            enforcement with { Balance = 0.123m },
            enforcement with { Balance = 2500.16m },
            enforcement with { Status = "partial", Balance = 0m },
            enforcement with { Status = "partial" },
            enforcement with { TrackingNumber = "12345678901234" }
        ];
        foreach (var invalid in invalidProceedings)
            Assert.IsType<BadRequestObjectResult>(await controller.SaveCaseJournal(id, "enforcement", invalid));
        Assert.Empty(await db.CaseJournalEntries.ToListAsync());
        Assert.Empty(await db.CaseJournalRevisions.ToListAsync());
    }

    [Fact]
    public async Task CaseJournal_LinksOnlyVerifiedDocumentsFromThisCaseAndKeepsHistoryOnDeletion()
    {
        await using var db = await CreateContextAsync();
        var (owner, id) = await JournalCaseAsync(db);
        var other = new ClientCase
        {
            Title = "Второе дело",
            ResponsibleUserId = owner.Id,
            ClientId = await db.ClientCases.Where(item => item.Id == id).Select(item => item.ClientId).SingleAsync()
        };
        db.ClientCases.Add(other);
        await db.SaveChangesAsync();
        ClientCaseDocument FileFor(int caseId) => new()
        {
            ClientCaseId = caseId,
            OriginalFileName = "Опись.pdf",
            StoredFileName = "inventory.pdf",
            DocumentKey = "inventory",
            DocumentType = "Опись",
            UploadedByName = owner.FullName,
            Status = "ready",
            StoragePath = $"cases/{caseId}/inventory.pdf"
        };
        var own = FileFor(id);
        var foreign = FileFor(other.Id);
        db.ClientCaseDocuments.AddRange(own, foreign);
        await db.SaveChangesAsync();
        var storage = new RecordingCaseProductReader(ProductStorageReadStatus.Available);
        var controller = CreateController(db, owner, productStorageReader: storage);
        var request = PostalCommand() with { Status = "registered", DocumentId = own.Id };
        Assert.IsType<BadRequestObjectResult>(await controller.SaveCaseJournal(id, "postal", request with { DocumentId = foreign.Id }));
        Assert.Equal(0, storage.Calls);
        var deleted = CreateController(db, owner, productStorageReader: new RecordingCaseProductReader(ProductStorageReadStatus.Deleted));
        Assert.IsType<BadRequestObjectResult>(await deleted.SaveCaseJournal(id, "postal", request));
        var first = SavedRevision(await controller.SaveCaseJournal(id, "postal", request));
        Assert.Equal(own.OriginalFileName, first.DocumentName);
        Assert.Equal("registered", first.Status);
        Assert.Equal(own.Id, first.DocumentId);
        Assert.Equal(first, SavedRevision(await controller.SaveCaseJournal(id, "postal", request)));
        Assert.Equal(1, storage.Calls);
        Assert.Equal(first, Assert.Single(ReadJournal(await controller.GetCaseJournal(id, "postal")).Items));
        Assert.Equal(1, storage.Calls);
        await db.ClientCaseDocuments.Where(document => document.Id == own.Id).ExecuteDeleteAsync();
        var after = Assert.Single(ReadJournal(await controller.GetCaseJournal(id, "postal")).Items);
        Assert.Null(after.DocumentName);
        Assert.Null(after.DocumentId);
        Assert.Equal(after, SavedRevision(await controller.SaveCaseJournal(id, "postal", request)));
        Assert.Equal(1, storage.Calls);
    }

    private sealed class JournalDocumentReader(Func<Task> beforeReady) : IProductStorageReader
    {
        public async Task<ProductStorageReadResult> OpenReadAsync(string source, long fileId, string logicalName,
            string contentType, CancellationToken cancellationToken)
        {
            await beforeReady();
            return await new RecordingCaseProductReader(ProductStorageReadStatus.Available)
                .OpenReadAsync(source, fileId, logicalName, contentType, cancellationToken);
        }
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task CaseJournal_VerifiesDocumentAndCurrentRightsAfterStorageRead(bool revokeEdit)
    {
        await using var db = await CreateContextAsync();
        var (owner, id) = await JournalCaseAsync(db);
        var document = new ClientCaseDocument
        {
            ClientCaseId = id,
            DocumentKey = "proof",
            Status = "ready",
            DocumentType = "Уведомление",
            OriginalFileName = "proof.pdf",
            StoredFileName = "proof.pdf",
            StoragePath = "proof.pdf",
            UploadedByName = owner.FullName
        };
        db.ClientCaseDocuments.Add(document);
        await db.SaveChangesAsync();
        var storage = new JournalDocumentReader(async () =>
        {
            Assert.Null(db.Database.CurrentTransaction);
            if (revokeEdit)
                await GrantSectionPermissionAsync(db, owner, RolePermissionCatalog.Cases, canEdit: false);
            else
                await db.ClientCaseDocuments.Where(d => d.Id == document.Id)
                    .ExecuteUpdateAsync(set => set.SetProperty(d => d.Version, d => d.Version + 1));
        });
        var controller = CreateController(db, owner, productStorageReader: storage);
        var response = await controller.SaveCaseJournal(id, "postal", PostalCommand() with { DocumentId = document.Id });
        if (revokeEdit) Assert.IsType<ForbidResult>(response);
        else Assert.IsType<ConflictObjectResult>(response);
        Assert.Empty(await db.CaseJournalEntries.ToArrayAsync());
        Assert.Empty(await db.CaseJournalRevisions.ToArrayAsync());
    }

    [Fact]
    public async Task CaseJournal_TrackingAssignedOnceCannotMoveAcrossCasesOrBackdateHistory()
    {
        await using var db = await CreateContextAsync();
        var (owner, id) = await JournalCaseAsync(db);
        var other = new ClientCase
        {
            Title = "Второе дело",
            ResponsibleUserId = owner.Id,
            ClientId = await db.ClientCases.Where(item => item.Id == id).Select(item => item.ClientId).SingleAsync()
        };
        db.ClientCases.Add(other);
        await db.SaveChangesAsync();
        await GrantSectionPermissionAsync(db, owner, RolePermissionCatalog.Payments);
        var controller = CreateController(db, owner);
        var first = SavedRevision(await controller.SaveCaseJournal(id, "postal", PostalCommand() with
        {
            TrackingNumber = null,
            ItemType = "packet",
            Direction = "incoming",
            Status = "registered"
        }));
        var numbered = PostalCommand() with
        {
            EntryId = first.EntryId,
            ExpectedVersion = 1,
            TrackingNumber = "123456 78901234",
            Direction = "incoming",
            ItemType = "packet"
        };
        Assert.IsType<NotFoundResult>(await controller.SaveCaseJournal(other.Id, "postal", numbered));
        Assert.IsType<NotFoundResult>(await controller.SaveCaseJournal(id, "enforcement",
            EnforcementCommand() with { EntryId = first.EntryId, ExpectedVersion = 1 }));
        Assert.Empty(ReadJournal(await controller.GetCaseJournal(other.Id, "postal", entryId: first.EntryId)).Items);
        var latest = SavedRevision(await controller.SaveCaseJournal(id, "postal", numbered));
        Assert.Equal("12345678901234", latest.TrackingNumber);
        var matched = ReadJournal(await controller.GetCaseJournal(id, "postal",
            search: "123 456 7890 1234", entryId: first.EntryId));
        Assert.Equal(latest, Assert.Single(matched.Items));
        var next = numbered with { ExpectedVersion = 2, OperationId = Guid.NewGuid() };
        Assert.IsType<BadRequestObjectResult>(await controller.SaveCaseJournal(id, "postal", next with { TrackingNumber = null }));
        Assert.IsType<BadRequestObjectResult>(await controller.SaveCaseJournal(id, "postal", next with { OccurredAt = JournalDate.AddMinutes(-1) }));
        Assert.IsType<BadRequestObjectResult>(await controller.SaveCaseJournal(id, "postal", next with { TrackingNumber = "98765432101234" }));
        var otherRow = SavedRevision(await controller.SaveCaseJournal(other.Id, "postal",
            PostalCommand() with { TrackingNumber = latest.TrackingNumber }));
        Assert.NotEqual(latest.EntryId, otherRow.EntryId);
        Assert.Equal(2, ReadJournal(await controller.GetCaseJournal(id, "postal", entryId: first.EntryId)).Total);
    }

    [Fact]
    public async Task CaseJournal_PostalReplayIsImmutableAndPreservesOnlyOneCurrentVersion()
    {
        await using var db = await CreateContextAsync();
        var (owner, id) = await JournalCaseAsync(db);
        var controller = CreateController(db, owner);
        var first = PostalCommand();
        var sent = SavedRevision(await controller.SaveCaseJournal(id, "postal", first));
        Assert.Equal("RA123456789RU", sent.TrackingNumber);
        Assert.Equal(sent, Assert.Single(ReadJournal(await controller.GetCaseJournal(id, "postal", search: "ra 123456789 ru")).Items));
        Assert.Equal("Юрист", sent.AuthorName);
        Assert.Equal(1, sent.Version);
        Assert.Equal(sent, SavedRevision(await controller.SaveCaseJournal(id, "postal", first)));
        Assert.IsType<ConflictObjectResult>(await controller.SaveCaseJournal(id, "postal", first with { Subject = "Другое" }));
        Assert.IsType<ConflictObjectResult>(await controller.SaveCaseJournal(id, "postal", PostalCommand()));
        var received = PostalCommand() with
        {
            EntryId = sent.EntryId,
            ExpectedVersion = 1,
            Status = "received",
            Note = "Есть уведомление о вручении",
            OccurredAt = JournalDate.AddDays(1)
        };
        var updated = SavedRevision(await controller.SaveCaseJournal(id, "postal", received));
        Assert.Equal(2, updated.Version);
        Assert.Equal(sent.EntryId, updated.EntryId);
        Assert.Equal(sent, SavedRevision(await controller.SaveCaseJournal(id, "postal", first)));
        Assert.Equal(updated, SavedRevision(await controller.SaveCaseJournal(id, "postal", received)));
        Assert.IsType<ConflictObjectResult>(await controller.SaveCaseJournal(id, "postal",
            received with { OperationId = Guid.NewGuid(), Note = "Из другой вкладки" }));
        Assert.Empty(ReadJournal(await controller.GetCaseJournal(id, "postal", status: "sent")).Items);
        Assert.Equal(updated, Assert.Single(ReadJournal(await controller.GetCaseJournal(id, "postal", search: "вручени")).Items));
        var history = ReadJournal(await controller.GetCaseJournal(id, "postal", entryId: sent.EntryId));
        Assert.Equal(2, history.Total);
        Assert.Equal(new[] { updated, sent }, history.Items);
        Assert.All(history.Items, item => Assert.Equal(DateTimeKind.Utc, item.OccurredAt.Kind));
        Assert.Equal(2, await db.CaseJournalRevisions.CountAsync());
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task CaseJournal_PastedNumbersMatchOlderAndNewProceedingsWithoutRewritingHistory(bool legacy)
    {
        await using var db = await CreateContextAsync();
        var (owner, id) = await JournalCaseAsync(db);
        await GrantSectionPermissionAsync(db, owner, RolePermissionCatalog.Payments, canEdit: false);
        var controller = CreateController(db, owner);
        var pasted = EnforcementCommand() with { ProceedingNumber = "№ 123 / 26 / 54001–ип" };
        var saved = SavedRevision(await controller.SaveCaseJournal(id, "enforcement", pasted));
        const string canonical = "123/26/54001-ИП";
        var originalKey = legacy ? "№123/26/54001–ИП" : canonical;
        var parent = await db.CaseJournalEntries.SingleAsync();
        Assert.Equal(canonical, parent.NumberKey);
        if (legacy)
        {
            parent.NumberKey = originalKey;
            await db.SaveChangesAsync();
        }

        foreach (var term in new[] { canonical, "№123/26/54001‑ип", "123 / 26 / 54001—ИП" })
        {
            Assert.Equal(saved, Assert.Single(ReadJournal(await controller.GetCaseJournal(id, "enforcement", search: term)).Items));
            Assert.IsType<ConflictObjectResult>(await controller.SaveCaseJournal(id, "enforcement",
                EnforcementCommand() with { ProceedingNumber = term }));
        }

        Assert.Equal(saved, SavedRevision(await controller.SaveCaseJournal(id, "enforcement", pasted)));
        var followUp = pasted with { EntryId = saved.EntryId, ExpectedVersion = 1, OperationId = Guid.NewGuid(), Action = "Запрос" };
        var updated = SavedRevision(await controller.SaveCaseJournal(id, "enforcement", followUp));
        Assert.Equal(2, updated.Version);
        Assert.Equal(pasted.ProceedingNumber, updated.ProceedingNumber);
        Assert.Equal(originalKey, (await db.CaseJournalEntries.AsNoTracking().SingleAsync()).NumberKey);
        Assert.Equal(2, await db.CaseJournalRevisions.CountAsync());
        Assert.Empty(await db.Payments.ToArrayAsync());
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task CaseJournal_ExactProceedingNumberFiltersBeforeCountingAndPaging(bool legacy)
    {
        await using var db = await CreateContextAsync();
        var (owner, id) = await JournalCaseAsync(db);
        await GrantSectionPermissionAsync(db, owner, RolePermissionCatalog.Payments, canEdit: false);
        var controller = CreateController(db, owner);
        const string number = "123/26/54001-ИП";
        const string pasted = "№ 123 / 26 / 54001–ип";
        var longer = SavedRevision(await controller.SaveCaseJournal(id, "enforcement",
            EnforcementCommand() with { ProceedingNumber = "9123/26/54001-ИП" }));
        var mention = SavedRevision(await controller.SaveCaseJournal(id, "enforcement",
            EnforcementCommand() with { ProceedingNumber = "456/26/54001-ИП", Note = $"Смежное производство {number}" }));
        foreach (var term in new[] { number, pasted })
        {
            var none = ReadJournal(await controller.GetCaseJournal(id, "enforcement", search: term));
            Assert.Equal(0, none.Total);
            Assert.Empty(none.Items);
        }

        var command = EnforcementCommand() with { ProceedingNumber = pasted };
        var opened = SavedRevision(await controller.SaveCaseJournal(id, "enforcement", command));
        if (legacy)
        {
            var entry = await db.CaseJournalEntries.SingleAsync(row => row.Id == opened.EntryId);
            entry.NumberKey = "№123/26/54001–ИП";
            await db.SaveChangesAsync();
        }
        var partial = SavedRevision(await controller.SaveCaseJournal(id, "enforcement", command with
        {
            OperationId = Guid.NewGuid(),
            EntryId = opened.EntryId,
            ExpectedVersion = 1,
            Status = "partial",
            Action = "Частичное исполнение",
            Balance = 950.70m,
        }));
        var closed = SavedRevision(await controller.SaveCaseJournal(id, "enforcement", command with
        {
            OperationId = Guid.NewGuid(),
            EntryId = opened.EntryId,
            ExpectedVersion = 2,
            Status = "terminated",
            Action = "Прекращение",
            Balance = 125.40m,
        }));

        Assert.Equal(closed, Assert.Single(ReadJournal(await controller.GetCaseJournal(id, "enforcement", search: number)).Items));
        var page = ReadJournal(await controller.GetCaseJournal(id, "enforcement", search: pasted, pageSize: 2, allEvents: true));
        Assert.Equal(3, page.Total);
        Assert.Equal(new[] { closed, partial }, page.Items);
        var next = ReadJournal(await controller.GetCaseJournal(id, "enforcement", search: number, page: 2, pageSize: 2, allEvents: true));
        Assert.Equal(3, next.Total);
        Assert.Equal(opened, Assert.Single(next.Items));
        var ascending = ReadJournal(await controller.GetCaseJournal(id, "enforcement", search: "123/26/54001‑ИП", order: "asc", allEvents: true));
        Assert.Equal(new decimal?[] { 2500.15m, 950.70m, 125.40m }, ascending.Items.Select(row => row.Balance));
        var byStatus = ReadJournal(await controller.GetCaseJournal(id, "enforcement", search: number, status: "partial", allEvents: true));
        Assert.Equal(partial, Assert.Single(byStatus.Items));
        Assert.Empty(ReadJournal(await controller.GetCaseJournal(id, "enforcement", search: number, status: "partial")).Items);

        var fragment = ReadJournal(await controller.GetCaseJournal(id, "enforcement", search: "123 / 26 / 54001"));
        Assert.Equal(new[] { closed, longer }, fragment.Items);
        Assert.Equal(mention, Assert.Single(ReadJournal(await controller.GetCaseJournal(id, "enforcement", search: "смежное")).Items));
        var letter = SavedRevision(await controller.SaveCaseJournal(id, "postal", PostalCommand() with { Subject = number }));
        Assert.Equal(letter, Assert.Single(ReadJournal(await controller.GetCaseJournal(id, "postal", search: number)).Items));

        // Simulate a historical snapshot without its own number, despite the entry's present key.
        var incomplete = await db.CaseJournalRevisions.SingleAsync(row => row.Id == opened.Id);
        incomplete.ProceedingNumber = null;
        await db.SaveChangesAsync();
        var history = ReadJournal(await controller.GetCaseJournal(id, "enforcement", search: number, entryId: opened.EntryId));
        Assert.Equal(new[] { closed, partial }, history.Items);
    }

    [Fact]
    public async Task CaseJournal_FinancialAccessAndSeveralProceedingsDoNotPostPayments()
    {
        await using var db = await CreateContextAsync();
        var (owner, id) = await JournalCaseAsync(db);
        var controller = CreateController(db, owner);
        Assert.IsType<ForbidResult>((await controller.GetCaseJournal(id, "enforcement")).Result);
        Assert.IsType<ForbidResult>(await controller.SaveCaseJournal(id, "enforcement", EnforcementCommand()));
        await GrantSectionPermissionAsync(db, owner, RolePermissionCatalog.Payments, canEdit: false);
        var opened = SavedRevision(await controller.SaveCaseJournal(id, "enforcement", EnforcementCommand()));
        var other = SavedRevision(await controller.SaveCaseJournal(id, "enforcement",
            EnforcementCommand() with { ProceedingNumber = "345/26/54001-ИП" }));
        Assert.NotEqual(opened.EntryId, other.EntryId);
        Assert.IsType<ConflictObjectResult>(await controller.SaveCaseJournal(id, "enforcement",
            EnforcementCommand() with { ProceedingNumber = "123/26/54001-\u00a0ип" }));
        var partial = EnforcementCommand() with
        {
            EntryId = opened.EntryId,
            ExpectedVersion = 1,
            Status = "partial",
            Action = "Частичное исполнение",
            Balance = 100.27m
        };
        var second = SavedRevision(await controller.SaveCaseJournal(id, "enforcement", partial));
        Assert.Equal(100.27m, second.Balance);
        var closed = SavedRevision(await controller.SaveCaseJournal(id, "enforcement", partial with
        {
            OperationId = Guid.NewGuid(),
            ExpectedVersion = 2,
            Status = "terminated",
            Action = "Прекращено"
        }));
        Assert.Equal(100.27m, closed.Balance);
        var byNumber = ReadJournal(await controller.GetCaseJournal(id, "enforcement", search: "123 / 26 / 54001- ип"));
        Assert.Equal(closed, Assert.Single(byNumber.Items));
        var pasted = ReadJournal(await controller.GetCaseJournal(id, "enforcement", search: "№ 123 / 26 / 54001–ип"));
        Assert.Equal(closed, Assert.Single(pasted.Items));
        Assert.Empty(ReadJournal(await controller.GetCaseJournal(id, "enforcement", search: "№")).Items);
        Assert.Empty(ReadJournal(await controller.GetCaseJournal(id, "enforcement", search: "№ 123/26/54002-ИП")).Items);
        var current = ReadJournal(await controller.GetCaseJournal(id, "enforcement", search: "ДоЛЖНиК"));
        Assert.Equal(2, current.Total);
        Assert.Equal(closed, Assert.Single(ReadJournal(await controller.GetCaseJournal(id, "enforcement", status: "terminated")).Items));
        var history = ReadJournal(await controller.GetCaseJournal(id, "enforcement", entryId: opened.EntryId));
        Assert.Equal(new[] { closed, second, opened }, history.Items);
        Assert.False(history.AllEvents);
        Assert.False(current.AllEvents);
        Assert.IsType<BadRequestObjectResult>((await controller.GetCaseJournal(id, "postal", allEvents: true)).Result);
        Assert.IsType<BadRequestObjectResult>((await controller.GetCaseJournal(id, "enforcement", entryId: opened.EntryId, allEvents: true)).Result);
        var events = ReadJournal(await controller.GetCaseJournal(id, "enforcement", pageSize: 2, allEvents: true));
        Assert.True(events.AllEvents);
        Assert.Equal(4, events.Total);
        Assert.Equal(new[] { closed, second }, events.Items);
        var earlier = ReadJournal(await controller.GetCaseJournal(id, "enforcement", page: 2, pageSize: 2, allEvents: true));
        Assert.Equal(new[] { other, opened }, earlier.Items);
        var oldest = ReadJournal(await controller.GetCaseJournal(id, "enforcement", order: "asc", pageSize: 1, allEvents: true));
        Assert.Equal(opened, Assert.Single(oldest.Items));
        var earlierMatch = ReadJournal(await controller.GetCaseJournal(id, "enforcement", search: "ЧастИчное", status: "partial", allEvents: true));
        Assert.Equal(second, Assert.Single(earlierMatch.Items));
        Assert.Empty(ReadJournal(await controller.GetCaseJournal(id, "enforcement", search: "ЧастИчное")).Items);
        Assert.Empty(await db.Payments.ToListAsync());
        Assert.Empty(await db.MoneyOperations.ToListAsync());
        await GrantSectionPermissionAsync(db, owner, RolePermissionCatalog.Payments, canView: false, canEdit: false);
        Assert.IsType<ForbidResult>(await controller.SaveCaseJournal(id, "enforcement", partial));
        Assert.IsType<ForbidResult>((await controller.GetCaseJournal(id, "enforcement", entryId: opened.EntryId)).Result);
        Assert.IsType<ForbidResult>((await controller.GetCaseJournal(id, "enforcement", allEvents: true)).Result);
    }

    [Fact]
    public async Task CaseJournal_OwnerScopeRejectsForeignCaseReadWriteReplayAndDisallowedActor()
    {
        await using var db = await CreateContextAsync();
        var (owner, id) = await JournalCaseAsync(db);
        var viewer = await CreateUserAsync(db, "viewer@example.test", "Наблюдатель", DataVisibilityScope.All);
        await GrantSectionPermissionAsync(db, viewer, RolePermissionCatalog.Cases, canEdit: false);
        var outsider = await CreateUserAsync(db, "other@example.test", "Сотрудник");
        var request = PostalCommand();
        var row = SavedRevision(await CreateController(db, owner).SaveCaseJournal(id, "postal", request));
        var readOnly = CreateController(db, viewer);
        Assert.Equal(row, Assert.Single(ReadJournal(await readOnly.GetCaseJournal(id, "postal")).Items));
        Assert.IsType<ForbidResult>(await readOnly.SaveCaseJournal(id, "postal", request));
        var hidden = CreateController(db, outsider);
        Assert.IsType<NotFoundResult>((await hidden.GetCaseJournal(id, "postal", entryId: row.EntryId)).Result);
        await GrantSectionPermissionAsync(db, outsider, RolePermissionCatalog.Payments, canEdit: false);
        Assert.IsType<NotFoundResult>((await hidden.GetCaseJournal(id, "enforcement", allEvents: true)).Result);
        Assert.IsType<NotFoundResult>(await hidden.SaveCaseJournal(id, "postal", request));
        var revoked = await db.Users.SingleAsync(user => user.Id == owner.Id);
        revoked.IsApproved = false;
        await db.SaveChangesAsync();
        Assert.IsType<UnauthorizedResult>(await CreateController(db, owner).SaveCaseJournal(id, "postal", request));
        Assert.IsType<ForbidResult>((await CreateController(db, owner).GetCaseJournal(id, "postal")).Result);
        Assert.Single(await db.CaseJournalRevisions.ToListAsync());
    }

    [Fact]
    public async Task CaseJournal_BoundedPagesUseTheSameFiltersAndStableTieBreaks()
    {
        var recorder = new RecordingCommandInterceptor();
        await using var db = await CreateContextAsync(recorder);
        var (owner, id) = await JournalCaseAsync(db);
        var controller = CreateController(db, owner);
        for (var i = 0; i < 55; i++)
        {
            var command = PostalCommand() with
            {
                TrackingNumber = null,
                Subject = $"Договор {i}",
                Direction = i < 52 ? "incoming" : "outgoing"
            };
            SavedRevision(await controller.SaveCaseJournal(id, "postal", command));
        }
        recorder.Commands.Clear();
        var first = ReadJournal(await controller.GetCaseJournal(id, "postal", pageSize: 50, direction: "incoming", search: "ДОГОВОР"));
        Assert.InRange(recorder.Commands.Count, 1, 6);
        var rest = ReadJournal(await controller.GetCaseJournal(id, "postal", page: 2, pageSize: 50, direction: "incoming", search: "договор"));
        Assert.Equal(52, first.Total);
        Assert.Equal(52, rest.Total);
        Assert.Equal(50, first.Items.Count);
        Assert.Equal(2, rest.Items.Count);
        var ids = first.Items.Concat(rest.Items).Select(item => item.Id).ToArray();
        Assert.Equal(ids.OrderDescending().Distinct(), ids);
        Assert.Equal(ids.Last(), ReadJournal(await controller.GetCaseJournal(id, "postal", direction: "incoming", order: "asc")).Items[0].Id);
        Assert.IsType<BadRequestObjectResult>((await controller.GetCaseJournal(id, "postal", pageSize: 51)).Result);
        Assert.IsType<BadRequestObjectResult>((await controller.GetCaseJournal(id, "postal", page: int.MaxValue)).Result);
        Assert.IsType<BadRequestObjectResult>((await controller.GetCaseJournal(id, "postal", status: "terminated")).Result);
        Assert.IsType<NotFoundResult>((await controller.GetCaseJournal(id, "unknown")).Result);
    }
}
